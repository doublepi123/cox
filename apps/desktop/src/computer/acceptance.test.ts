import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { DesktopComputerAction, DesktopComputerUseState } from "@t3tools/contracts";
import { ComputerEngineExitError, EngineClient, openEngine } from "./engine.ts";
import { ComputerExecutor } from "./executor.ts";
import { parseWindowsProcessStarts, readWindowsProcessStarts } from "./app-identity.ts";
import { computerOverlayBounds, selectComputerOverlayDisplay } from "./panel.ts";

const directories: string[] = [];

async function engineSource(source: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "cox-computer-acceptance-"));
  directories.push(directory);
  const file = join(directory, "engine.cjs");
  await writeFile(file, source);
  return file;
}

function engineEvents(client: EngineClient, method: string) {
  let count = 0;
  const waiters = new Set<() => void>();
  client.onNotification((name) => {
    if (name !== method) return;
    count += 1;
    for (const wake of waiters) wake();
    waiters.clear();
  });
  return async (expected: number) => {
    for (;;) {
      if (count >= expected) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      waiters.add(resolve);
      await promise;
    }
  };
}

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

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("computer acceptance edges", () => {
  it("anchors the overlay and keeps exact frame coordinates on negative-origin mixed-DPI displays", async () => {
    const displays = [
      {
        bounds: { x: 0, y: 0, width: 1728, height: 1117 },
        workArea: { x: 0, y: 25, width: 1728, height: 1092 },
      },
      {
        bounds: { x: -1440, y: -180, width: 2560, height: 1440 },
        workArea: { x: -1440, y: -155, width: 2560, height: 1415 },
      },
    ];
    const target = { x: -1200, y: -100, width: 800, height: 600 };
    expect(selectComputerOverlayDisplay(target, displays)).toBe(displays[1]);
    expect(computerOverlayBounds({ target, displays, width: 320, height: 206 })).toEqual({
      x: 782,
      y: -137,
      width: 320,
      height: 206,
    });

    const client = new EngineClient(process.execPath, [
      await engineSource(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const window = {
        id: "w",
        app: "Fixture",
        title: "Doc",
        pid: 10,
        identity: { windowNumber: "w", pid: 10, processStart: 123 },
        x: -1200,
        y: -100,
        width: 800,
        height: 600,
        focused: true,
      };
      const node = {
        ref: "e1",
        role: "AXTextField",
        nativeRole: "AXTextField",
        title: "Field",
        value: "before",
        bounds: { x: -1000, y: -25, width: 400, height: 150 },
      };
      const peer = {...window,id:"other-window",identity:{...window.identity, windowNumber:"other-window"}};
      let open = true;
      let clickParams = null;
      let captureRegionParams = null;
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "test.replace") {window.identity.processStart++;return write(m.id,null);}
        if (m.method === "test.close") {open=false;return write(m.id,null);}
        if (m.method === "windows") return write(m.id, open?[window,peer]:[peer]);
        if (m.method === "capture")
          return write(m.id, {
            mimeType: "image/png",
            width: 1600,
            height: 1200,
            frameId: "frame-1",
            data: "frame",
          });
        if (m.method === "click") {
          clickParams = m.params;
          return write(m.id, null);
        }
        if (m.method === "captureRegion") {
          captureRegionParams = m.params;
          return write(m.id, {
            mimeType: "image/png",
            width: 1600,
            height: 1200,
            data: "preview",
          });
        }
        if (m.method === "ax.query") return write(m.id, [node]);
        if (m.method === "ax.node") return write(m.id, node);
        if (m.method === "ax.setValue") {
          node.value = m.params.value;
          return write(m.id, null);
        }
        if (m.method === "test.clickParams") return write(m.id, clickParams);
        if (m.method === "test.captureRegionParams") return write(m.id, captureRegionParams);
        write(m.id, null);
      });
    `),
    ]);
    const executor = new ComputerExecutor(client, "resume", {
      state: () => readyState,
      showOperation: () => {},
      refreshState: async () => readyState,
      platform: "linux",
    });
    const run = (action: DesktopComputerAction) =>
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action,
      });
    try {
      await run({ kind: "screenshot", windowId: "w" });
      await run({
        kind: "click",
        windowId: "w",
        x: 1200,
        y: 300,
        frameId: "frame-1",
      });
      expect(await client.request("test.clickParams")).toEqual({
        target: "w",
        x: 1200,
        y: 300,
        frameId: "frame-1",
        opts: { deliveryMode: "background" },
      });
      expect(await executor.panel("t", false)).toMatchObject({
        windowId: "w",
        point: { x: 0.75, y: 0.25, kind: "click" },
      });

      await run({
        kind: "click",
        windowId: "w",
        x: 1600,
        y: 1200,
        frameId: "frame-1",
      });
      expect((await executor.panel("t", false)).point).toMatchObject({ x: 1, y: 1 });
      await run({
        kind: "click",
        windowId: "w",
        x: 10,
        y: 10,
        frameId: "stale-frame",
      });
      expect((await executor.panel("t", false)).point).toMatchObject({ x: 1, y: 1 });

      await run({ kind: "uiTree", windowId: "w" });
      await run({
        kind: "element",
        ref: "e1",
        action: "setValue",
        value: "after",
      });
      expect(await executor.panel("t", false)).toMatchObject({
        bounds: { x: 0.25, y: 0.125, width: 0.5, height: 0.25 },
        point: { x: 0.5, y: 0.25, kind: "select" },
      });

      expect(await executor.panel("t", true)).toMatchObject({
        image: "data:image/png;base64,preview",
      });
      expect(await client.request("test.captureRegionParams")).toMatchObject({
        target: "w",
        region: { x: 0, y: 0, width: 1600, height: 1200 },
        frameId: "frame-1",
        caps: { maxWidth: 640, maxHeight: 480 },
      });
      const peerRun = (action: DesktopComputerAction) =>
        executor.execute({ threadId: "other", threadTitle: "Another", agent: "Agent", action });
      await peerRun({ kind: "screenshot", windowId: "other-window" });
      await peerRun({ kind: "click", windowId: "other-window", frameId: "frame-1", x: 20, y: 20 });
      expect((await executor.panel("other", false)).point).toBeDefined();
      await executor.threadEvent("other", "completed");
      expect((await executor.panel("other", false)).point).toBeUndefined();
      expect((await executor.panel("t", false)).point).toBeDefined();
      await client.request("test.replace");
      expect((await executor.panel("t", true)).point).toBeUndefined();
      expect((await executor.panel("t", false)).point).toBeUndefined();
      await executor.threadEvent("t", "completed");
      for (const state of ["completed", "failed", "cancelled", "stopped"]) {
        await run({ kind: "screenshot", windowId: "w" });
        await run({ kind: "click", windowId: "w", x: 20, y: 20, frameId: "frame-1" });
        expect((await executor.panel("t", false)).point).toBeDefined();
        await executor.threadEvent("t", state);
        const ended = await executor.panel("t", false);
        expect(ended.point).toBeUndefined();
        expect(ended.bounds).toBeUndefined();
        expect(ended.owner).toBeNull();
      }
      await run({ kind: "screenshot", windowId: "w" });
      await run({ kind: "click", windowId: "w", x: 12, y: 12, frameId: "frame-1" });
      expect((await executor.panel("t", false)).point).toBeDefined();
      await client.request("test.close");
      expect((await executor.panel("t", true)).point).toBeUndefined();
      expect((await executor.panel("t", false)).point).toBeUndefined();
      await peerRun({ kind: "screenshot", windowId: "other-window" });
      await peerRun({ kind: "click", windowId: "other-window", frameId: "frame-1", x: 20, y: 20 });
      expect((await executor.panel("other", false)).point).toBeDefined();
      executor.latchFromEngine();
      expect((await executor.panel("other", false)).point).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("invalidates stale engine requests on crash before reconnecting a new engine", async () => {
    const source = await engineSource(`
      const mode = process.argv[2] || "crash";
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const window = {
        id: "w",
        app: "Fixture",
        title: "Doc",
        pid: 10,
        identity: { windowNumber: "w", pid: 10, processStart: 123 },
        x: -1200,
        y: -100,
        width: 800,
        height: 600,
        focused: true,
      };
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "engine.hello")
          return write(m.id, { abi: "senpi-desktop/1", protocolVersion: "1" });
        if (m.method === "session.open")
          return write(m.id, {
            resumeToken: "token-" + mode,
            capabilities: {
              capturePermission: "granted",
              axPermission: "granted",
              inputPermission: "granted",
              input: true,
              backgroundWindowInput: true,
              deliveryModes: ["background", "foreground"],
              displayCount: 1,
            },
          });
        if (m.method === "windows") return write(m.id, [window]);
        if (m.method === "capture") {
          if (mode === "crash") {
            process.stdout.write(
              JSON.stringify({ jsonrpc: "2.0", method: "test.captureHeld" }) + "\\n",
            );
            return;
          }
          return write(m.id, {
            mimeType: "image/png",
            width: 1600,
            height: 1200,
            frameId: "frame-b",
            data: "reconnected",
          });
        }
        if (m.method === "test.crash") {
          process.stderr.write("engine backend crashed\\n");
          process.exit(9);
        }
        write(m.id, null);
      });
    `);
    const first = await openEngine(process.execPath, [source, "crash"], {
      onStderr: () => {},
    });
    let secondClient: EngineClient | undefined;
    try {
      const executor = new ComputerExecutor(first.client, first.resumeToken, {
        state: () => readyState,
        showOperation: () => {},
        refreshState: async () => readyState,
        platform: "linux",
      });
      const held = engineEvents(first.client, "test.captureHeld");
      const stale = executor
        .execute({
          threadId: "t",
          threadTitle: "Thread",
          agent: "Agent",
          action: { kind: "screenshot", windowId: "w" },
        })
        .catch((error: unknown) => error);
      await held(1);

      const { promise: closedEvent, resolve: resolveClosed } = Promise.withResolvers<Error>();
      first.client.onClose(resolveClosed);
      const crash = first.client.request("test.crash").catch((error: unknown) => error);
      const closed = await closedEvent;
      const staleError = await stale;
      const crashError = await crash;

      expect(closed).toBeInstanceOf(ComputerEngineExitError);
      expect(closed.message).toContain("Computer engine exited (9)");
      expect(crashError).toBeInstanceOf(ComputerEngineExitError);
      expect(staleError).toMatchObject({
        code: "engine",
        message: expect.stringContaining("Computer engine exited (9)"),
      });
      await expect(first.client.request("windows")).rejects.toThrow("Computer engine is closed.");

      const second = await openEngine(process.execPath, [source, "live"], {
        onStderr: () => {},
      });
      secondClient = second.client;
      const reconnected = new ComputerExecutor(second.client, second.resumeToken, {
        state: () => readyState,
        showOperation: () => {},
        refreshState: async () => readyState,
        platform: "linux",
      });
      await expect(
        reconnected.execute({
          threadId: "t",
          threadTitle: "Thread",
          agent: "Agent",
          action: { kind: "screenshot", windowId: "w" },
        }),
      ).resolves.toEqual({
        mimeType: "image/png",
        width: 1600,
        height: 1200,
        frameId: "frame-b",
        data: "reconnected",
      });
    } finally {
      await first.client.close();
      await secondClient?.close();
    }
  });

  it("suppresses foreground input when paused while rechecking the grant target", async () => {
    const client = new EngineClient(process.execPath, [
      await engineSource(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const window = {
        id: "w",
        app: "Fixture",
        title: "Doc",
        pid: 10,
        identity: { windowNumber: "w", pid: 10, processStart: 123 },
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        focused: true,
      };
      const methods = [];
      const held = [];
      let windowsCalls = 0;
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "test.methods") return write(m.id, methods);
        if (m.method === "test.releaseWindows") {
          const release = held.splice(0);
          for (const resolve of release) resolve();
          return write(m.id, null);
        }
        methods.push(m.method);
        if (m.method === "windows") {
          windowsCalls += 1;
          if (windowsCalls === 5) {
            held.push(() => write(m.id, [window]));
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.windowsHeld" }) + "\\n");
            return;
          }
          return write(m.id, [window]);
        }
        if (m.method === "control.grant" || m.method === "raiseWindow" || m.method === "typeText")
          return write(m.id, { method: m.method, params: m.params });
        write(m.id, null);
      });
    `),
    ]);
    const windowsHeld = engineEvents(client, "test.windowsHeld");
    const executor = new ComputerExecutor(client, "resume", {
      state: () => readyState,
      showOperation: () => {},
      refreshState: async () => readyState,
      platform: "linux",
    });
    const foreground = executor
      .execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "type", windowId: "w", text: "blocked", delivery: "foreground" },
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    try {
      await windowsHeld(1);
      await executor.controlPanel("t", { kind: "pause" });
      const paused = await client.request<string[]>("test.methods");
      expect(paused).not.toContain("control.grant");
      expect(paused).not.toContain("raiseWindow");
      expect(paused).not.toContain("typeText");
      await client.request("test.releaseWindows");
      const outcome = await foreground;
      expect(outcome).toMatchObject({ ok: false, error: { code: "user-intervened" } });
      await executor.controlPanel("t", { kind: "resume" });
      const methods = await client.request<string[]>("test.methods");
      expect(methods).not.toContain("control.grant");
      expect(methods).not.toContain("raiseWindow");
      expect(methods).not.toContain("typeText");
    } finally {
      await client.close();
    }
  });

  it("keeps Windows process-start identity checks tied to the requested pids", async () => {
    const starts = parseWindowsProcessStarts(
      "4242:9001\n4242:9001\n5151:700\n5151:701\n6262:500\n99:1\nbad\n",
      [4242, 5151, 6262],
    );
    expect([...starts.entries()]).toEqual([
      [4242, 9001],
      [6262, 500],
    ]);
    await expect(readWindowsProcessStarts([])).resolves.toEqual(new Map());
  });
});
