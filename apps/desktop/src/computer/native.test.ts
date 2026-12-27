import { describe, expect, it, vi } from "vite-plus/test";
import type { DesktopComputerUseState, DesktopNativeCommand } from "@t3tools/contracts";
import { executeNative, type NativeContext } from "./native.ts";
import { prepareComputerActionReply } from "./reply.ts";

const readyState: DesktopComputerUseState = {
  supported: true,
  enabled: true,
  engine: "ready",
  engineMessage: null,
  permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
  appName: "Cox",
  appPath: null,
  macosVersion: null,
  restartRequired: false,
  stopped: false,
  ready: true,
};

const capabilities = {
  backend: "quartz",
  displayServer: "Quartz Window Server",
  capture: true,
  input: true,
  ax: true,
  backgroundWindowInput: true,
  cursorOverlay: false,
  deliveryModes: ["background", "foreground"],
  capturePermission: "granted",
  inputPermission: "granted",
  axPermission: "granted",
  displayCount: 1,
  focusGuard: true,
  stopPath: "global",
  screenLocked: false,
};

const windowOne = {
  id: "win-1",
  app: "TextEdit",
  title: "Draft",
  pid: 4242,
  x: 10,
  y: 20,
  width: 800,
  height: 600,
  focused: false,
};

type RpcHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

function createContext(
  options: {
    platform?: NodeJS.Platform;
    state?: DesktopComputerUseState;
    windows?: () => Promise<unknown[]>;
    rpc?: RpcHandler;
    guard?: () => void;
    verify?: () => Promise<void>;
    requireForeground?: () => Promise<void>;
  } = {},
) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const events: string[] = [];
  const state = options.state ?? readyState;
  const rpcDefault: RpcHandler = async (method) => {
    if (method === "capabilities") return capabilities;
    if (method === "displays") return [];
    return null;
  };
  const ctx: NativeContext = {
    threadId: "thread-1",
    platform: options.platform ?? "darwin",
    guard: vi.fn(
      options.guard ??
        (() => {
          events.push("guard");
        }),
    ),
    verify: vi.fn(
      options.verify ??
        (async () => {
          events.push("verify");
        }),
    ),
    requireForeground: vi.fn(
      options.requireForeground ??
        (async () => {
          events.push("foreground");
        }),
    ),
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      events.push(`rpc:${method}`);
      return (options.rpc ?? rpcDefault)(method, params);
    }),
    state: () => state,
    windows: vi.fn(
      options.windows ??
        (async () => {
          events.push("windows");
          return [windowOne];
        }),
    ),
  };
  return { ctx, calls, events };
}

const run = (ctx: NativeContext, command: DesktopNativeCommand) => executeNative(command, ctx);
const callMethods = (calls: Array<{ method: string }>) => calls.map((call) => call.method);

describe("native gestures", () => {
  it("routes hover, drag, hold mouse and hold keys through the pinned protocol shapes", async () => {
    const { ctx, calls, events } = createContext();

    await run(ctx, { op: "move", windowId: "win-1", x: 10, y: 20, frameId: "f1" });
    expect(calls.find((call) => call.method === "capabilities")).toBeDefined();
    expect(calls.find((call) => call.method === "moveMouse")?.params).toEqual({
      target: "win-1",
      x: 10,
      y: 20,
      frameId: "f1",
      opts: { deliveryMode: "background" },
    });
    expect(events).toContain("verify");

    await run(ctx, {
      op: "drag",
      windowId: "win-1",
      x: 10,
      y: 20,
      toX: 40,
      toY: 50,
      frameId: "f1",
      button: "right",
      delivery: "foreground",
    });
    expect(calls.find((call) => call.method === "drag")?.params).toEqual({
      target: "win-1",
      path: [
        { x: 10, y: 20 },
        { x: 40, y: 50 },
      ],
      frameId: "f1",
      opts: { deliveryMode: "foreground", button: "right" },
    });
    expect(ctx.requireForeground).toHaveBeenCalled();

    await run(ctx, {
      op: "hold_mouse",
      windowId: "win-1",
      x: 15,
      y: 25,
      frameId: "f1",
      durationMs: 500,
      button: "left",
    });
    expect(calls.find((call) => call.method === "holdMouse")?.params).toEqual({
      target: "win-1",
      x: 15,
      y: 25,
      frameId: "f1",
      duration: 0.5,
      button: "left",
      opts: { deliveryMode: "background" },
    });

    await run(ctx, {
      op: "hold_keys",
      windowId: "win-1",
      keys: ["shift", "a"],
      durationMs: 250,
    });
    expect(calls.find((call) => call.method === "holdKeys")?.params).toEqual({
      target: "win-1",
      keys: ["shift", "a"],
      duration: 0.25,
      opts: { deliveryMode: "background" },
    });
  });

  it("acquires foreground control on demand and refuses unproven background input", async () => {
    const refused = { code: "control-required", message: "Foreground required." };
    const foreground = createContext({
      requireForeground: async () => Promise.reject(refused),
    });
    await expect(
      run(foreground.ctx, {
        op: "move",
        windowId: "win-1",
        x: 10,
        y: 20,
        frameId: "f1",
        delivery: "foreground",
      }),
    ).rejects.toBe(refused);
    expect(callMethods(foreground.calls)).not.toContain("moveMouse");
    expect(foreground.ctx.verify).not.toHaveBeenCalled();

    const denied = createContext({
      rpc: async (method) =>
        method === "capabilities"
          ? { ...capabilities, backgroundWindowInput: false, deliveryModes: ["foreground"] }
          : null,
    });
    await expect(
      run(denied.ctx, { op: "move", windowId: "win-1", x: 10, y: 20, frameId: "f1" }),
    ).rejects.toMatchObject({ code: "background-unavailable" });
    expect(callMethods(denied.calls)).not.toContain("moveMouse");

    const wayland = createContext({
      platform: "linux",
      rpc: async (method) =>
        method === "capabilities"
          ? {
              ...capabilities,
              backgroundWindowInput: false,
              deliveryModes: ["background"],
              windowInput: { available: false, reason: "kwin_dbus_missing" },
            }
          : null,
    });
    await expect(
      run(wayland.ctx, { op: "hold_keys", windowId: "win-1", keys: ["shift"], durationMs: 50 }),
    ).rejects.toMatchObject({ code: "background-unavailable" });
    expect(callMethods(wayland.calls)).not.toContain("holdKeys");
  });

  it("rejects invalid gestures before any engine call", async () => {
    const { ctx, calls } = createContext();
    const invalid: unknown[] = [
      { op: "drag", windowId: "win-1", x: 10, y: 20, frameId: "f1" },
      { op: "move", windowId: "win-1", x: 10, y: 20, toX: 30, frameId: "f1" },
      { op: "hold_mouse", windowId: "win-1", x: 10, y: 20, frameId: "f1" },
      {
        op: "hold_mouse",
        windowId: "win-1",
        x: 10,
        y: 20,
        frameId: "f1",
        durationMs: 100_001,
      },
      { op: "hold_keys", windowId: "win-1", keys: [], durationMs: 100 },
      {
        op: "hold_mouse",
        windowId: "win-1",
        x: 10,
        y: 20,
        frameId: "f1",
        durationMs: 100,
        button: "side",
      },
      { op: "move", windowId: "desktop", x: 10, y: 20, frameId: "f1" },
      { op: "move", windowId: "display:1", x: 10, y: 20, frameId: "f1" },
      { op: "move", windowId: "win-1", x: 1.5, y: 20, frameId: "f1" },
    ];
    for (const command of invalid)
      await expect(run(ctx, command as DesktopNativeCommand)).rejects.toMatchObject({
        code: "invalid",
      });
    expect(calls).toHaveLength(0);
  });
});

describe("native menus, displays and capture", () => {
  it("blocks implicit native activation before any RPC or clipboard access", async () => {
    const commands: DesktopNativeCommand[] = [
      { op: "menu", windowId: "win-1", path: ["File", "Save"] },
      { op: "window", windowId: "win-1", action: "activate" },
      { op: "launch", app: "Fixture" },
      { op: "paste", windowId: "win-1", text: "test" },
      { op: "file_dialog", windowId: "win-1", mode: "folder" },
    ];
    for (const command of commands)
      for (const choice of [{}, { delivery: "background" }]) {
        const { ctx, calls } = createContext();
        await expect(
          run(ctx, { ...command, ...choice } as DesktopNativeCommand),
        ).rejects.toMatchObject({ code: "background-unavailable" });
        expect(ctx.requireForeground).not.toHaveBeenCalled();
        expect(calls).toHaveLength(0);
      }
  });
  it("requires foreground control and selects menus through menus.select", async () => {
    const { ctx, calls } = createContext();
    await run(ctx, {
      op: "menu",
      delivery: "foreground",
      windowId: "win-1",
      path: ["File", "Save"],
    });
    expect(ctx.requireForeground).toHaveBeenCalledOnce();
    expect(calls.find((call) => call.method === "menus.select")?.params).toEqual({
      windowId: "win-1",
      path: ["File", "Save"],
      deliveryMode: "foreground",
    });
    expect(ctx.verify).toHaveBeenCalled();

    const refused = { code: "control-required", message: "No foreground grant." };
    const noGrant = createContext({ requireForeground: async () => Promise.reject(refused) });
    await expect(
      run(noGrant.ctx, {
        op: "menu",
        delivery: "foreground",
        windowId: "win-1",
        path: ["File", "Save"],
      }),
    ).rejects.toBe(refused);
    expect(callMethods(noGrant.calls)).not.toContain("menus.select");

    const invalid = createContext();
    await expect(
      run(invalid.ctx, { op: "menu", delivery: "foreground", windowId: "win-1", path: [""] }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(invalid.calls).toHaveLength(0);
  });

  it("lists displays and captures a display after verification", async () => {
    const displays = [{ id: "2", name: "Main", x: 0, y: 0, width: 1920, height: 1080 }];
    const listing = createContext({
      rpc: async (method) => (method === "displays" ? displays : null),
    });
    await expect(run(listing.ctx, { op: "displays" })).resolves.toEqual(displays);
    expect(listing.calls).toEqual([{ method: "displays", params: {} }]);

    const capture = { mimeType: "image/png", data: "png", width: 100, height: 80, frameId: "f2" };
    const captured = createContext({
      rpc: async (method) => (method === "capture" ? capture : null),
    });
    await expect(run(captured.ctx, { op: "display_capture", displayId: "2" })).resolves.toEqual(
      capture,
    );
    expect(captured.events.indexOf("rpc:capture")).toBeGreaterThan(
      captured.events.indexOf("verify"),
    );
    expect(captured.calls.find((call) => call.method === "capture")?.params).toEqual({
      target: "display:2",
    });
    expect(captured.ctx.verify).toHaveBeenCalledTimes(2);

    const cancelled = { code: "cancelled", message: "Cancelled." };
    const aborted = createContext({
      guard: () => {
        throw cancelled;
      },
    });
    await expect(run(aborted.ctx, { op: "display_capture", displayId: "2" })).rejects.toBe(
      cancelled,
    );
    expect(aborted.ctx.verify).not.toHaveBeenCalled();
    expect(callMethods(aborted.calls)).not.toContain("capture");

    const stale = { code: "cancelled", message: "Cancelled before capture." };
    const reverified = createContext({ verify: async () => Promise.reject(stale) });
    await expect(run(reverified.ctx, { op: "display_capture", displayId: "2" })).rejects.toBe(
      stale,
    );
    expect(callMethods(reverified.calls)).not.toContain("capture");
  });

  it("returns a display capture as an ordinary image reply", () => {
    const capture = { mimeType: "image/png", data: "cG5n", width: 120, height: 90, frameId: "f9" };
    expect(prepareComputerActionReply("native", capture)).toEqual({
      result: { frameId: "f9", width: 120, height: 90 },
      image: capture,
      state: "waiting-model",
      step: "native",
    });
    expect(prepareComputerActionReply("native", { windowId: "win-1" })).toMatchObject({
      result: { windowId: "win-1" },
      image: undefined,
    });
  });
});

describe("native waits and delivery inspection", () => {
  it("waits bounded for a matching window and cancels when guarded", async () => {
    let calls = 0;
    const matched = { ...windowOne, id: "win-2", title: "Saved", focused: true };
    const waiting = createContext({
      windows: async () => {
        calls += 1;
        return calls === 1 ? [windowOne] : [windowOne, matched];
      },
    });
    await expect(
      run(waiting.ctx, {
        op: "wait_window",
        app: "TextEdit",
        title: "Saved",
        timeoutMs: 1_000,
      }),
    ).resolves.toEqual({ window: matched });
    expect(waiting.ctx.windows).toHaveBeenCalledTimes(2);
    expect(waiting.ctx.verify).toHaveBeenCalled();

    const timeout = createContext({ windows: async () => [windowOne] });
    await expect(
      run(timeout.ctx, { op: "wait_window", app: "Missing", timeoutMs: 5 }),
    ).rejects.toMatchObject({ code: "timeout" });

    const cancelled = { code: "cancelled", message: "Cancelled." };
    let guardCalls = 0;
    const aborted = createContext({
      windows: async () => [windowOne],
      guard: () => {
        guardCalls += 1;
        if (guardCalls >= 2) throw cancelled;
      },
    });
    await expect(
      run(aborted.ctx, { op: "wait_window", app: "Missing", timeoutMs: 1_000 }),
    ).rejects.toBe(cancelled);
    expect(aborted.ctx.windows).not.toHaveBeenCalled();
  });

  it("waits for a scoped accessibility change and honors timeout and cancellation", async () => {
    let poll = 0;
    const before = {
      ref: "e1",
      role: "AXStaticText",
      nativeRole: "AXStaticText",
      title: "Status",
      value: "Working",
      enabled: true,
    };
    const after = { ...before, ref: "e2", value: "Done" };
    const changed = createContext({
      rpc: async (method, params) => {
        if (method !== "ax.query") return null;
        expect(params.target).toBe("win-1");
        poll += 1;
        return poll === 1 ? [before] : [after];
      },
    });
    await expect(
      run(changed.ctx, {
        op: "wait_change",
        windowId: "win-1",
        timeoutMs: 1_000,
        role: "AXStaticText",
        title: "Status",
        value: "Done",
      }),
    ).resolves.toEqual({ windowId: "win-1", nodes: [after] });
    const query = changed.calls.find((call) => call.method === "ax.query");
    expect(query?.params).toEqual({
      target: "win-1",
      query: { role: "AXStaticText", title: "Status", value: "Done", limit: 60 },
    });
    expect(changed.ctx.verify).toHaveBeenCalled();

    let unfilteredPoll = 0;
    const unfiltered = createContext({
      rpc: async (method) => {
        if (method !== "ax.query") return null;
        unfilteredPoll += 1;
        return [{ ...before, value: unfilteredPoll === 1 ? "one" : "two" }];
      },
    });
    await expect(
      run(unfiltered.ctx, { op: "wait_change", windowId: "win-1", timeoutMs: 1_000 }),
    ).resolves.toEqual({
      windowId: "win-1",
      nodes: [expect.objectContaining({ value: "two" })],
    });

    const timeout = createContext({
      rpc: async (method) => (method === "ax.query" ? [before] : null),
    });
    await expect(
      run(timeout.ctx, {
        op: "wait_change",
        windowId: "win-1",
        timeoutMs: 5,
        role: "AXStaticText",
        title: "Status",
        value: "Never",
      }),
    ).rejects.toMatchObject({ code: "timeout" });

    const invalid = createContext();
    await expect(
      run(invalid.ctx, { op: "wait_change", windowId: "desktop", timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(invalid.calls).toHaveLength(0);
  });

  it("inspects delivery from capabilities, platform and selected window focus", async () => {
    const { ctx, calls } = createContext({
      platform: "win32",
      windows: async () => [windowOne, { ...windowOne, id: "win-2", focused: true }],
    });
    await expect(run(ctx, { op: "inspect_delivery", windowId: "win-1" })).resolves.toMatchObject({
      platform: "win32",
      windowId: "win-1",
      window: { id: "win-1" },
      focused: false,
      capabilities: { backend: "quartz", deliveryModes: ["background", "foreground"] },
      delivery: { background: true, foreground: true },
    });
    expect(callMethods(calls)).toContain("capabilities");

    const denied = createContext({
      platform: "linux",
      rpc: async (method) =>
        method === "capabilities"
          ? {
              ...capabilities,
              backgroundWindowInput: false,
              deliveryModes: ["background"],
              windowInput: { available: false, reason: "kwin_dbus_missing" },
            }
          : null,
    });
    const deniedResult = (await run(denied.ctx, {
      op: "inspect_delivery",
      windowId: "win-1",
    })) as { delivery: { background: boolean; foreground: boolean; backgroundReason?: string } };
    expect(deniedResult.delivery.background).toBe(false);
    expect(deniedResult.delivery.foreground).toBe(false);
    expect(deniedResult.delivery.backgroundReason).toContain("kwin_dbus_missing");

    const stopped = createContext({
      state: { ...readyState, stopped: true, ready: false },
    });
    const stoppedResult = (await run(stopped.ctx, {
      op: "inspect_delivery",
      windowId: "win-1",
    })) as { delivery: { background: boolean; foreground: boolean } };
    expect(stoppedResult.delivery).toMatchObject({ background: false, foreground: false });

    const missing = createContext({ windows: async () => [] });
    await expect(
      run(missing.ctx, { op: "inspect_delivery", windowId: "win-1" }),
    ).rejects.toMatchObject({ code: "not-found" });

    const unavailable = createContext({ rpc: async () => null });
    await expect(
      run(unavailable.ctx, { op: "inspect_delivery", windowId: "win-1" }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("forwards exact frame-pixel coordinates without DPI rescaling and rejects out-of-range points", async () => {
    const { ctx, calls } = createContext();
    await run(ctx, { op: "move", windowId: "win-1", x: 0, y: 0, frameId: "frame-retina" });
    await run(ctx, { op: "move", windowId: "win-1", x: 1599, y: 899, frameId: "frame-retina" });
    await run(ctx, {
      op: "drag",
      windowId: "win-1",
      x: 1599,
      y: 899,
      toX: 32768,
      toY: 32767,
      frameId: "frame-retina",
    });
    const moves = calls.filter((call) => call.method === "moveMouse").map((call) => call.params);
    expect(moves).toEqual([
      {
        target: "win-1",
        x: 0,
        y: 0,
        frameId: "frame-retina",
        opts: { deliveryMode: "background" },
      },
      {
        target: "win-1",
        x: 1599,
        y: 899,
        frameId: "frame-retina",
        opts: { deliveryMode: "background" },
      },
    ]);
    expect(calls.find((call) => call.method === "drag")?.params).toEqual({
      target: "win-1",
      path: [
        { x: 1599, y: 899 },
        { x: 32768, y: 32767 },
      ],
      frameId: "frame-retina",
      opts: { deliveryMode: "background" },
    });

    const rejected = createContext();
    for (const command of [
      { op: "move", windowId: "win-1", x: -1, y: 0, frameId: "f" },
      { op: "move", windowId: "win-1", x: 0, y: 32769, frameId: "f" },
      { op: "move", windowId: "win-1", x: Number.NaN, y: 0, frameId: "f" },
      { op: "move", windowId: "win-1", x: Infinity, y: 0, frameId: "f" },
      { op: "move", windowId: "win-1", x: 0, y: 0, frameId: "" },
      { op: "move", windowId: "win-1", x: 0, y: 0, frameId: "bad\u0007" },
    ])
      await expect(run(rejected.ctx, command as DesktopNativeCommand)).rejects.toMatchObject({
        code: "invalid",
      });
    expect(rejected.calls).toHaveLength(0);
  });

  it("preserves negative-origin display and window coordinates and matches bundle identifiers", async () => {
    const displays = [
      {
        id: "left",
        name: "Left",
        x: -1920,
        y: -200,
        width: 1920,
        height: 1080,
        scaleFactor: 2,
      },
    ];
    const scaledWindow = {
      ...windowOne,
      id: "win-left",
      app: "Editor",
      bundleId: "com.example.Editor",
      bundleName: "Editor",
      x: -1440,
      y: -180,
      width: 800,
      height: 600,
      focused: true,
    };
    const listing = createContext({
      rpc: async (method) => (method === "displays" ? displays : null),
    });
    await expect(run(listing.ctx, { op: "displays" })).resolves.toEqual(displays);

    const inspecting = createContext({ windows: async () => [scaledWindow] });
    await expect(
      run(inspecting.ctx, { op: "inspect_delivery", windowId: "win-left" }),
    ).resolves.toMatchObject({
      windowId: "win-left",
      window: { id: "win-left", x: -1440, y: -180, width: 800, height: 600 },
      focused: true,
    });

    const waiting = createContext({ windows: async () => [scaledWindow] });
    await expect(
      run(waiting.ctx, {
        op: "wait_window",
        app: "com.example.editor",
        title: "draft",
        timeoutMs: 1_000,
      }),
    ).resolves.toEqual({ window: scaledWindow });
  });
});
