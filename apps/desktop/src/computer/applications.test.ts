import { describe, expect, it } from "vite-plus/test";
import type { DesktopComputerUseState, DesktopNativeCommand } from "@t3tools/contracts";
import type { NativeContext } from "./native.ts";
import { executeAppCommand, type ProcessRunOptions, type ProcessRunner } from "./applications.ts";
import { parseMacApplications } from "./macApplications.ts";
import { parseWindowsApplications } from "./windowsApplications.ts";

type HandlerResult = {
  stdout?: string;
  stderr?: string;
  error?: { code?: string; message?: string };
};
type Handler = (file: string, args: string[], options: ProcessRunOptions) => string | HandlerResult;

function createRunner(handler: Handler) {
  const calls: Array<{ file: string; args: string[]; options: ProcessRunOptions }> = [];
  const runner: ProcessRunner = async (file, args, options) => {
    const copiedArgs = [...args];
    calls.push({ file, args: copiedArgs, options });
    const result = handler(file, copiedArgs, options);
    if (typeof result === "string") return { stdout: result, stderr: "", error: null };
    const failure = result.error
      ? {
          message: result.error.message ?? "failed",
          ...(result.error.code === undefined ? {} : { code: result.error.code }),
        }
      : null;
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: failure };
  };
  return { runner, calls };
}

const state: DesktopComputerUseState = {
  supported: true,
  enabled: true,
  engine: "ready",
  engineMessage: null,
  permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
  appName: "Cox",
  appPath: "/Applications/Cox.app",
  macosVersion: "15.0",
  restartRequired: false,
  stopped: false,
  ready: true,
};

const windowRecord = (overrides: Record<string, unknown> = {}) => {
  const base = {
    id: "win-1",
    app: "TextEdit",
    title: "Draft",
    pid: 4242,
    x: 10,
    y: 20,
    width: 800,
    height: 600,
    focused: true,
    ...overrides,
  };
  return {
    ...base,
    identity: overrides.identity ?? { windowNumber: base.id, pid: base.pid, processStart: 9001 },
  };
};

function createCtx(
  options: {
    platform?: NodeJS.Platform;
    windows?: () => Promise<unknown[]>;
    confirm?: boolean;
    rpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  } = {},
) {
  const events: string[] = [];
  const calls = {
    guard: 0,
    verify: 0,
    requireForeground: 0,
    windows: 0,
    confirm: [] as string[],
    rpc: [] as Array<{ method: string; params: Record<string, unknown> }>,
  };
  const windows = options.windows ?? (async () => [windowRecord()]);
  const ctx: NativeContext = {
    threadId: "thread-1",
    platform: options.platform ?? "darwin",
    guard: () => {
      calls.guard += 1;
      events.push("guard");
    },
    verify: async () => {
      calls.verify += 1;
      events.push("verify");
    },
    requireForeground: async () => {
      calls.requireForeground += 1;
      events.push("foreground");
    },
    rpc: async (method: string, params: Record<string, unknown>) => {
      calls.rpc.push({ method, params });
      events.push(`rpc:${method}`);
      return options.rpc ? options.rpc(method, params) : null;
    },
    confirm: async (detail: string) => {
      calls.confirm.push(detail);
      events.push(`confirm:${detail}`);
      return options.confirm ?? true;
    },
    state: () => state,
    windows: async () => {
      calls.windows += 1;
      events.push("windows");
      return windows();
    },
  };
  return { ctx, events, calls };
}

const macApps = JSON.stringify([
  { id: "com.apple.TextEdit", name: "TextEdit", path: "/System/Applications/TextEdit.app" },
  { id: "com.example.Other", name: "Other", path: "/Applications/Other.app" },
]);

const winApps = JSON.stringify({
  id: "c:\\program files\\editor\\editor.exe",
  name: "Editor",
  path: "C:\\Program Files\\Editor\\Editor.exe",
});

describe("application discovery", () => {
  it("discovers macOS apps via a fixed script and joins running windows without injecting the query", async () => {
    const { runner, calls } = createRunner(() => macApps);
    const { ctx, calls: ctxCalls } = createCtx({ windows: async () => [windowRecord()] });
    const result = (await executeAppCommand({ op: "apps", query: "TextEdit" }, ctx, {
      runner,
    })) as {
      apps: Array<{ id: string; name: string; path: string; running: boolean; pids: number[] }>;
      windows: unknown[];
    };
    expect(result.apps).toEqual([
      {
        id: "com.apple.TextEdit",
        name: "TextEdit",
        path: "/System/Applications/TextEdit.app",
        running: true,
        pids: [4242],
      },
    ]);
    expect(result.windows).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.file).toBe("/usr/bin/osascript");
    expect(call.args.slice(0, 2)).toEqual(["-l", "JavaScript"]);
    expect(call.args.join("\n")).not.toContain("TextEdit");
    expect(call.options.env.COX_APP_QUERY).toBeUndefined();
    expect(ctxCalls.guard).toBeGreaterThan(0);
  });

  it("discovers Windows shortcuts with data kept out of the fixed script", async () => {
    const { runner, calls } = createRunner(() => winApps);
    const { ctx } = createCtx({ platform: "win32", windows: async () => [] });
    const result = (await executeAppCommand({ op: "apps", query: "editor" }, ctx, {
      runner,
    })) as {
      apps: Array<{ id: string; name: string; path: string; running: boolean; pids: number[] }>;
    };
    expect(result.apps).toEqual([
      {
        id: "c:\\program files\\editor\\editor.exe",
        name: "Editor",
        path: "C:\\Program Files\\Editor\\Editor.exe",
        running: false,
        pids: [],
      },
    ]);
    const call = calls[0]!;
    expect(call.file.toLowerCase()).toContain("powershell.exe");
    expect(call.args.join("\n")).not.toContain("editor");
    expect(call.args.join("\n")).not.toContain("Program Files");
  });

  it("rejects unsafe discovery records", () => {
    expect(
      parseMacApplications(
        JSON.stringify([
          { id: "com.ok.App", name: "App", path: "/Applications/App.app" },
          { id: "com.bad.App", name: "Bad", path: "/Applications/../Bad.app" },
          { id: "com.dup.App", name: "App", path: "/Applications/App.app" },
          { id: "com.tool.App", name: "Tool", path: "/usr/bin/tool" },
        ]),
      ),
    ).toEqual([{ id: "com.ok.App", name: "App", path: "/Applications/App.app" }]);
    expect(
      parseWindowsApplications(
        JSON.stringify([
          { id: "c:\\ok.exe", name: "Ok", path: "C:\\Program Files\\Ok.exe" },
          { id: "cmd.exe", name: "Cmd", path: "cmd.exe" },
          { id: "bad.exe", name: "Bad\nName", path: "C:\\Bad.exe" },
        ]),
      ),
    ).toEqual([{ id: "c:\\ok.exe", name: "Ok", path: "C:\\Program Files\\Ok.exe" }]);
  });
});

describe("application launch", () => {
  it("refuses an application that was not discovered", async () => {
    const { runner, calls } = createRunner(() => macApps);
    const { ctx, calls: ctxCalls } = createCtx();
    await expect(
      executeAppCommand({ op: "launch", app: "NotInstalled" }, ctx, { runner }),
    ).rejects.toMatchObject({
      code: "not-found",
    });
    expect(ctxCalls.confirm).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("launches only the confirmed discovered app path and waits for its window", async () => {
    const { runner, calls } = createRunner((file, args) => {
      if (file === "/usr/bin/open") return {};
      if (args[1] === "JavaScript") return macApps;
      return {};
    });
    const { ctx, events, calls: ctxCalls } = createCtx({ windows: async () => [windowRecord()] });
    const result = await executeAppCommand({ op: "launch", app: "com.apple.TextEdit" }, ctx, {
      runner,
    });
    expect(result).toMatchObject({
      app: {
        id: "com.apple.TextEdit",
        name: "TextEdit",
        path: "/System/Applications/TextEdit.app",
      },
      window: { id: "win-1", pid: 4242 },
    });
    expect(ctxCalls.confirm).toEqual(["Open TextEdit (/System/Applications/TextEdit.app)?"]);
    const openCall = calls.find((call) => call.file === "/usr/bin/open");
    expect(openCall?.args).toEqual(["-a", "/System/Applications/TextEdit.app"]);
    expect(events).toContain("verify");
    expect(ctxCalls.verify).toBeGreaterThan(0);
  });

  it("does not launch when confirmation is declined", async () => {
    const { runner, calls } = createRunner((_file, args) =>
      args[1] === "JavaScript" ? macApps : {},
    );
    const { ctx } = createCtx({ confirm: false });
    await expect(
      executeAppCommand({ op: "launch", app: "TextEdit" }, ctx, { runner }),
    ).rejects.toMatchObject({
      code: "declined",
    });
    expect(calls.some((call) => call.file === "/usr/bin/open")).toBe(false);
  });

  it("launches a discovered Windows executable by exact path and reports its pid", async () => {
    const { runner, calls } = createRunner((_file, args) => {
      const script = args[3] ?? "";
      if (script.includes("WScript.Shell")) return winApps;
      if (script.includes("Start-Process")) return "5151\n";
      return {};
    });
    const { ctx } = createCtx({
      platform: "win32",
      windows: async () => [
        windowRecord({ id: "hwnd-7", app: "Editor", pid: 5151, focused: false }),
      ],
    });
    const result = await executeAppCommand({ op: "launch", app: "editor" }, ctx, { runner });
    expect(result).toMatchObject({ app: { name: "Editor" }, window: { id: "hwnd-7", pid: 5151 } });
    const launchCall = calls.find((call) => call.args[3]?.includes("Start-Process") === true);
    expect(launchCall).toBeDefined();
    expect(launchCall!.args[3]).not.toContain("Program Files");
    expect(launchCall!.options.env.COX_APP_PATH).toBe("C:\\Program Files\\Editor\\Editor.exe");
  });

  it("requires the launched Windows window to match the reported pid", async () => {
    const { runner } = createRunner((_file, args) => {
      const script = args[3] ?? "";
      if (script.includes("WScript.Shell")) return winApps;
      if (script.includes("Start-Process")) return "5151\n";
      return {};
    });
    const { ctx } = createCtx({
      platform: "win32",
      windows: async () => [
        windowRecord({ id: "hwnd-8", app: "Editor", pid: 6262, focused: false }),
      ],
    });
    let current = 0;
    await expect(
      executeAppCommand({ op: "launch", app: "editor" }, ctx, {
        runner,
        now: () => current,
        delay: async () => {
          current += 10_001;
        },
      }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("selects the exact discovered application when display names collide", async () => {
    const duplicateApps = JSON.stringify([
      { id: "com.example.EditorA", name: "Editor", path: "/Applications/EditorA.app" },
      { id: "com.example.EditorB", name: "Editor", path: "/Applications/EditorB.app" },
    ]);
    const { runner, calls } = createRunner((file) =>
      file === "/usr/bin/open" ? {} : duplicateApps,
    );
    const { ctx, calls: ctxCalls } = createCtx({
      windows: async () => [windowRecord({ app: "Editor" })],
    });
    const result = await executeAppCommand({ op: "launch", app: "com.example.EditorB" }, ctx, {
      runner,
    });
    expect(result).toMatchObject({
      app: { id: "com.example.EditorB", path: "/Applications/EditorB.app" },
    });
    expect(ctxCalls.confirm[0]).toContain("/Applications/EditorB.app");
    expect(calls.find((call) => call.file === "/usr/bin/open")?.args).toEqual([
      "-a",
      "/Applications/EditorB.app",
    ]);
  });

  it("rejects an ambiguous application name and an application that changes after approval", async () => {
    const duplicateApps = JSON.stringify([
      { id: "com.example.EditorA", name: "Editor", path: "/Applications/EditorA.app" },
      { id: "com.example.EditorB", name: "Editor", path: "/Applications/EditorB.app" },
    ]);
    const ambiguous = createRunner(() => duplicateApps);
    const ambiguousCtx = createCtx();
    await expect(
      executeAppCommand({ op: "launch", app: "Editor" }, ambiguousCtx.ctx, {
        runner: ambiguous.runner,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(ambiguousCtx.calls.confirm).toHaveLength(0);
    expect(ambiguous.calls.some((call) => call.file === "/usr/bin/open")).toBe(false);

    let discoveries = 0;
    const changed = createRunner((file, args) => {
      if (file === "/usr/bin/open") return {};
      if (args[1] === "JavaScript") {
        discoveries += 1;
        return discoveries === 1
          ? macApps
          : JSON.stringify([
              { id: "com.example.Other", name: "Other", path: "/Applications/Other.app" },
            ]);
      }
      return {};
    });
    const rechecked = createCtx();
    await expect(
      executeAppCommand({ op: "launch", app: "com.apple.TextEdit" }, rechecked.ctx, {
        runner: changed.runner,
      }),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(changed.calls.some((call) => call.file === "/usr/bin/open")).toBe(false);
  });
});

describe("window actions", () => {
  it("moves a verified focused window after foreground approval with data passed through env", async () => {
    let moved = false;
    const { runner, calls } = createRunner((_file, _args, options) => {
      if (options.env.COX_WINDOW_ACTION === "move") moved = true;
      return "ok\n";
    });
    const {
      ctx,
      events,
      calls: ctxCalls,
    } = createCtx({
      windows: async () => (moved ? [windowRecord({ x: 1234, y: 2345 })] : [windowRecord()]),
    });
    const result = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "move", x: 1234, y: 2345 },
      ctx,
      { runner },
    );
    expect(result).toMatchObject({
      windowId: "win-1",
      action: "move",
      window: { x: 1234, y: 2345 },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.file).toBe("/usr/bin/osascript");
    expect(call.args[0]).toBe("-e");
    expect(call.args.join("\n")).not.toContain("Draft");
    expect(call.args.join("\n")).not.toContain("1234");
    expect(call.args.join("\n")).not.toContain("2345");
    expect(call.options.env.COX_WINDOW_ACTION).toBe("move");
    expect(call.options.env.COX_WINDOW_PID).toBe("4242");
    expect(call.options.env.COX_WINDOW_TARGET_X).toBe("1234");
    expect(call.options.env.COX_WINDOW_TARGET_Y).toBe("2345");
    expect(events.indexOf("foreground")).toBeLessThan(events.length);
    expect(ctxCalls.confirm).toHaveLength(1);
    expect(ctxCalls.confirm[0]).toContain("Allow move of window win-1");
  });

  it("rejects a window whose identity changes after approval without running a script", async () => {
    let count = 0;
    const { runner, calls } = createRunner(() => "ok");
    const { ctx } = createCtx({
      windows: async () => {
        count += 1;
        return count === 1
          ? [windowRecord()]
          : [
              windowRecord({
                identity: { windowNumber: "win-1", pid: 4242, processStart: 9999 },
              }),
            ];
      },
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "minimize" }, ctx, { runner }),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(calls).toHaveLength(0);
  });

  it("requires the approved window to be the foreground owner", async () => {
    const { runner, calls } = createRunner(() => "ok");
    const { ctx } = createCtx({ windows: async () => [windowRecord({ focused: false })] });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "minimize" }, ctx, { runner }),
    ).rejects.toMatchObject({ code: "control-required" });
    expect(calls).toHaveLength(0);
  });

  it("does not perform a window action when confirmation is declined", async () => {
    const { runner, calls } = createRunner(() => "ok");
    const { ctx } = createCtx({ confirm: false });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "minimize" }, ctx, { runner }),
    ).rejects.toMatchObject({ code: "declined" });
    expect(calls).toHaveLength(0);
  });

  it("treats repeated activation of the exact verified focused window as a no-op", async () => {
    const { runner, calls } = createRunner(() => "unexpected");
    const { ctx, calls: ctxCalls } = createCtx({ windows: async () => [windowRecord()] });
    const result = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      ctx,
      { runner },
    );
    expect(result).toMatchObject({
      windowId: "win-1",
      action: "activate",
      window: { id: "win-1", pid: 4242, focused: true },
    });
    expect(ctxCalls.requireForeground).toBeGreaterThan(0);
    expect(ctxCalls.guard).toBeGreaterThan(0);
    expect(ctxCalls.verify).toBeGreaterThan(1);
    expect(ctxCalls.confirm).toHaveLength(0);
    expect(ctxCalls.rpc).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("separately confirms activation of a nonfocused window via raiseWindow and verifies focus", async () => {
    const { runner, calls } = createRunner(() => "unexpected");
    let raised = false;
    const { ctx, calls: ctxCalls } = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") raised = true;
        return null;
      },
      windows: async () => [windowRecord({ focused: raised })],
    });
    const result = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      ctx,
      { runner },
    );
    expect(result).toMatchObject({ action: "activate", window: { id: "win-1", focused: true } });
    expect(ctxCalls.confirm).toHaveLength(1);
    expect(ctxCalls.rpc).toEqual([{ method: "raiseWindow", params: { windowId: "win-1" } }]);
    expect(ctxCalls.requireForeground).toBeGreaterThan(0);
    expect(calls).toHaveLength(0);
  });

  it("requires exact verified focused identity for the activation no-op", async () => {
    const { runner, calls } = createRunner(() => "unexpected");
    let unverifiedRaised = false;
    const unverified = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") unverifiedRaised = true;
        return null;
      },
      windows: async () => [
        windowRecord({
          focused: unverifiedRaised,
          identity: { windowNumber: "win-1", pid: 4242 },
        }),
      ],
    });
    const unverifiedResult = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      unverified.ctx,
      { runner },
    );
    expect(unverifiedResult).toMatchObject({
      action: "activate",
      window: { id: "win-1", focused: true },
    });
    expect(unverified.calls.confirm).toHaveLength(1);
    expect(unverified.calls.rpc).toEqual([
      { method: "raiseWindow", params: { windowId: "win-1" } },
    ]);

    let mismatchedRaised = false;
    const mismatched = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") mismatchedRaised = true;
        return null;
      },
      windows: async () => [
        windowRecord({
          focused: mismatchedRaised,
          identity: { windowNumber: "win-other", pid: 4242, processStart: 9001 },
        }),
      ],
    });
    const mismatchedResult = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      mismatched.ctx,
      { runner },
    );
    expect(mismatchedResult).toMatchObject({
      action: "activate",
      window: { id: "win-1", focused: true },
    });
    expect(mismatched.calls.confirm).toHaveLength(1);
    expect(mismatched.calls.rpc).toEqual([
      { method: "raiseWindow", params: { windowId: "win-1" } },
    ]);

    const duplicate = createCtx({ windows: async () => [windowRecord(), windowRecord()] });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "activate" }, duplicate.ctx, {
        runner,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(duplicate.calls.confirm).toHaveLength(0);
    expect(duplicate.calls.rpc).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("confirms and raises when focused ownership is ambiguous", async () => {
    const { runner, calls } = createRunner(() => "unexpected");
    let raised = false;
    const { ctx, calls: ctxCalls } = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") raised = true;
        return null;
      },
      windows: async () =>
        raised ? [windowRecord()] : [windowRecord(), windowRecord({ id: "win-2", focused: true })],
    });
    const result = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      ctx,
      { runner },
    );
    expect(result).toMatchObject({ action: "activate", window: { id: "win-1", focused: true } });
    expect(ctxCalls.confirm).toHaveLength(1);
    expect(ctxCalls.rpc).toEqual([{ method: "raiseWindow", params: { windowId: "win-1" } }]);
    expect(calls).toHaveLength(0);
  });

  it("rejects activation when the exact focused identity changes", async () => {
    let count = 0;
    const { runner, calls } = createRunner(() => "unexpected");
    const { ctx, calls: ctxCalls } = createCtx({
      windows: async () => {
        count += 1;
        return count <= 2
          ? [windowRecord()]
          : [
              windowRecord({
                identity: { windowNumber: "win-1", pid: 4242, processStart: 9999 },
              }),
            ];
      },
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "activate" }, ctx, { runner }),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(ctxCalls.confirm).toHaveLength(0);
    expect(ctxCalls.rpc).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("rechecks focus and identity after approval and before the window action", async () => {
    const other = windowRecord({ id: "win-2", focused: true });
    let focusCalls = 0;
    const focusRunner = createRunner(() => "ok");
    const focusCtx = createCtx({
      windows: async () => {
        focusCalls += 1;
        return focusCalls >= 5 ? [windowRecord({ focused: false }), other] : [windowRecord()];
      },
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "minimize" }, focusCtx.ctx, {
        runner: focusRunner.runner,
      }),
    ).rejects.toMatchObject({ code: "control-required" });
    expect(focusRunner.calls).toHaveLength(0);

    let identityCalls = 0;
    const identityRunner = createRunner(() => "ok");
    const identityCtx = createCtx({
      windows: async () => {
        identityCalls += 1;
        return identityCalls >= 4
          ? [
              windowRecord({
                identity: { windowNumber: "win-1", pid: 4242, processStart: 9999 },
              }),
            ]
          : [windowRecord()];
      },
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "minimize" }, identityCtx.ctx, {
        runner: identityRunner.runner,
      }),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(identityRunner.calls).toHaveLength(0);
  });

  it("waits for exact focus after activation and rejects closed or ambiguous targets", async () => {
    let raised = false;
    let polls = 0;
    let clock = 0;
    const { runner, calls } = createRunner(() => "unexpected");
    const waiting = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") raised = true;
        return null;
      },
      windows: async () => {
        if (!raised) return [windowRecord({ focused: false })];
        polls += 1;
        return polls === 1
          ? [windowRecord({ focused: false }), windowRecord({ id: "win-2", focused: true })]
          : [windowRecord({ focused: true })];
      },
    });
    const activated = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "activate" },
      waiting.ctx,
      {
        runner,
        now: () => clock,
        delay: async () => {
          clock += 100;
        },
      },
    );
    expect(activated).toMatchObject({
      action: "activate",
      window: { id: "win-1", focused: true },
    });
    expect(polls).toBe(2);
    expect(waiting.calls.rpc).toEqual([{ method: "raiseWindow", params: { windowId: "win-1" } }]);

    let closedRaised = false;
    const closed = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") closedRaised = true;
        return null;
      },
      windows: async () => (closedRaised ? [] : [windowRecord({ focused: false })]),
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "activate" }, closed.ctx, {
        runner,
      }),
    ).rejects.toMatchObject({ code: "not-found" });

    let ambiguousRaised = false;
    let ambiguousClock = 0;
    const ambiguous = createCtx({
      rpc: async (method) => {
        if (method === "raiseWindow") ambiguousRaised = true;
        return null;
      },
      windows: async () =>
        ambiguousRaised
          ? [windowRecord({ focused: true }), windowRecord({ id: "win-2", focused: true })]
          : [windowRecord({ focused: false })],
    });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "activate" }, ambiguous.ctx, {
        runner,
        now: () => ambiguousClock,
        delay: async () => {
          ambiguousClock += 1_000;
        },
      }),
    ).rejects.toMatchObject({ code: "failed", message: expect.stringContaining("ambiguous") });
    expect(calls).toHaveLength(0);
  });

  it("gracefully closes and verifies the exact window disappeared", async () => {
    let closed = false;
    const { runner, calls } = createRunner((_file, _args, options) => {
      if (options.env.COX_WINDOW_ACTION === "close") closed = true;
      return "ok";
    });
    const { ctx, calls: ctxCalls } = createCtx({
      windows: async () => (closed ? [] : [windowRecord()]),
    });
    const result = await executeAppCommand(
      { op: "window", windowId: "win-1", action: "close" },
      ctx,
      { runner },
    );
    expect(result).toEqual({ windowId: "win-1", action: "close", window: null });
    expect(calls[0]!.options.env.COX_WINDOW_ACTION).toBe("close");
    expect(ctxCalls.confirm).toHaveLength(1);
    expect(ctxCalls.confirm[0]).toContain("Allow close of window win-1");
    expect(ctxCalls.verify).toBeGreaterThan(0);
  });

  it("rejects an unchanged window after close", async () => {
    const { runner } = createRunner(() => "ok");
    const { ctx } = createCtx();
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "close" }, ctx, { runner }),
    ).rejects.toMatchObject({ code: "failed" });
  });

  it("runs Windows window actions with the fixed script and env data", async () => {
    let resized = false;
    const { runner, calls } = createRunner((_file, _args, options) => {
      if (options.env.COX_WINDOW_ACTION === "resize") resized = true;
      return "ok\n";
    });
    const { ctx } = createCtx({
      platform: "win32",
      windows: async () =>
        resized ? [windowRecord({ width: 640, height: 480 })] : [windowRecord()],
    });
    await executeAppCommand(
      { op: "window", windowId: "win-1", action: "resize", width: 640, height: 480 },
      ctx,
      { runner },
    );
    const call = calls[0]!;
    expect(call.file.toLowerCase()).toContain("powershell.exe");
    expect(call.options.windowsHide).toBe(true);
    expect(call.args[3]).toContain("GetWindowThreadProcessId");
    expect(call.args[3]).not.toContain("win-1");
    expect(call.args[3]).not.toContain("4242");
    expect(call.options.env.COX_WINDOW_ID).toBe("win-1");
    expect(call.options.env.COX_WINDOW_PID).toBe("4242");
    expect(call.options.env.COX_WINDOW_WIDTH).toBe("640");
    expect(call.options.env.COX_WINDOW_HEIGHT).toBe("480");
  });

  it("validates window action arguments before touching the desktop", async () => {
    const { runner, calls } = createRunner(() => "ok");
    const { ctx, calls: ctxCalls } = createCtx();
    await expect(
      executeAppCommand(
        { op: "window", windowId: "win-1", action: "resize", width: 0, height: 10 },
        ctx,
        { runner },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      executeAppCommand({ op: "window", windowId: "win-1", action: "move", x: 1 }, ctx, {
        runner,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(ctxCalls.windows).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("file dialogs", () => {
  it("opens the native picker only after confirmation and passes the approved name through env", async () => {
    const { runner, calls } = createRunner(() => "/tmp/report.txt\n");
    const { ctx, calls: ctxCalls } = createCtx();
    const result = await executeAppCommand(
      { op: "file_dialog", windowId: "win-1", mode: "save", name: "report.txt" },
      ctx,
      { runner },
    );
    expect(result).toEqual({ cancelled: false, path: "/tmp/report.txt" });
    expect(ctxCalls.requireForeground).toBeGreaterThan(0);
    expect(ctxCalls.confirm[0]).toContain('"report.txt"');
    const call = calls[0]!;
    expect(call.file).toBe("/usr/bin/osascript");
    expect(call.args.join("\n")).not.toContain("report.txt");
    expect(call.options.env.COX_FILE_MODE).toBe("save");
    expect(call.options.env.COX_FILE_NAME).toBe("report.txt");
    expect(ctxCalls.verify).toBeGreaterThan(0);
  });

  it("reports a cancelled picker", async () => {
    const { runner } = createRunner(() => "\n");
    const { ctx } = createCtx();
    await expect(
      executeAppCommand({ op: "file_dialog", windowId: "win-1", mode: "open" }, ctx, { runner }),
    ).resolves.toEqual({ cancelled: true, path: null });
  });

  it("rejects a target that closes or changes identity while the modal picker is open", async () => {
    let closed = false;
    let closedPick = 0;
    const closePicker = createRunner(() => {
      closed = true;
      closedPick += 1;
      return "/tmp/report.txt\n";
    });
    const closing = createCtx({ windows: async () => (closed ? [] : [windowRecord()]) });
    await expect(
      executeAppCommand(
        { op: "file_dialog", windowId: "win-1", mode: "save", name: "report.txt" },
        closing.ctx,
        { runner: closePicker.runner },
      ),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(closedPick).toBe(1);

    let swapped = false;
    let swappedPick = 0;
    const swapPicker = createRunner(() => {
      swapped = true;
      swappedPick += 1;
      return "/tmp/report.txt\n";
    });
    const swapping = createCtx({
      windows: async () => [
        swapped
          ? windowRecord({
              identity: { windowNumber: "win-1", pid: 4242, processStart: 9999 },
            })
          : windowRecord(),
      ],
    });
    await expect(
      executeAppCommand(
        { op: "file_dialog", windowId: "win-1", mode: "save", name: "report.txt" },
        swapping.ctx,
        { runner: swapPicker.runner },
      ),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(swappedPick).toBe(1);
  });

  it("declines without opening the picker or accepting unsafe names", async () => {
    const { runner, calls } = createRunner(() => "/tmp/never\n");
    const declined = createCtx({ confirm: false });
    await expect(
      executeAppCommand({ op: "file_dialog", windowId: "win-1", mode: "open" }, declined.ctx, {
        runner,
      }),
    ).rejects.toMatchObject({ code: "declined" });
    expect(calls).toHaveLength(0);
    const unsafe = createCtx();
    await expect(
      executeAppCommand(
        { op: "file_dialog", windowId: "win-1", mode: "save", name: "../escape" },
        unsafe.ctx,
        { runner },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it("attaches a Windows picker to the verified approved window", async () => {
    const { runner, calls } = createRunner(() => "C:\\Users\\me\\file.txt\r\n");
    const { ctx } = createCtx({ platform: "win32" });
    const result = await executeAppCommand(
      { op: "file_dialog", windowId: "win-1", mode: "open" },
      ctx,
      { runner },
    );
    expect(result).toEqual({ cancelled: false, path: "C:\\Users\\me\\file.txt" });
    const call = calls[0]!;
    expect(call.args[3]).toContain("CoxDialogOwner");
    expect(call.args[3]).not.toContain("win-1");
    expect(call.options.env.COX_WINDOW_ID).toBe("win-1");
    expect(call.options.env.COX_WINDOW_PID).toBe("4242");
  });
});

describe("native application errors", () => {
  it("returns typed errors for unsupported platforms, foreign ops, and unknown windows", async () => {
    const { runner } = createRunner(() => "[]");
    const linux = createCtx({ platform: "linux" });
    await expect(executeAppCommand({ op: "apps" }, linux.ctx, { runner })).rejects.toMatchObject({
      code: "unsupported",
    });
    const { ctx } = createCtx({ windows: async () => [] });
    await expect(
      executeAppCommand({ op: "window", windowId: "missing", action: "minimize" }, ctx, {
        runner,
      }),
    ).rejects.toMatchObject({
      code: "not-found",
      recovery: expect.any(String),
    });
    await expect(
      executeAppCommand({ op: "displays" } as unknown as DesktopNativeCommand, ctx, { runner }),
    ).rejects.toMatchObject({ code: "unsupported" });
  });

  it("keeps script failures typed and recoverable", async () => {
    const { runner } = createRunner(() => ({
      error: { code: "ETIMEDOUT", message: "Command timed out" },
    }));
    const { ctx } = createCtx();
    await expect(executeAppCommand({ op: "apps" }, ctx, { runner })).rejects.toMatchObject({
      code: "timeout",
      recovery: expect.any(String),
    });
  });
});
