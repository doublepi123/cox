import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { DesktopComputerAction } from "@t3tools/contracts";
import { EngineClient } from "./engine.ts";
import {
  ComputerExecutor,
  initialComputerState,
  USER_PAUSE_LIMIT_MS,
  USER_PAUSE_MS,
} from "./executor.ts";

const caller = { threadId: "t", threadTitle: "Thread", agent: "Agent" };
const cleanups: Array<() => Promise<unknown>> = [];
const readyState = initialComputerState(
  true,
  true,
  "ready",
  { screenRecording: "granted", accessibility: "granted", input: "granted" },
  null,
  null,
);
const foregroundMethodNames: Record<string, true> = {
  "control.grant": true,
  raiseWindow: true,
  click: true,
  keyChord: true,
  typeText: true,
  scroll: true,
};
const foregroundMethods = (methods: readonly string[]) =>
  methods.filter((method) => foregroundMethodNames[method] === true);

async function fakeEngine(sheetOpen = false) {
  const directory = await mkdtemp(join(tmpdir(), "cox-approval-order-"));
  const file = join(directory, "engine.cjs");
  await writeFile(
    file,
    `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      let focused = ${sheetOpen ? '"3486"' : '"w"'};
      const windows = () => [
        {
          id: "w",
          app: "Fixture",
          title: "Doc",
          pid: 10,
          focused: focused === "w",
          identity: { windowNumber: "w", pid: 10, processStart: 123 },
        },
        {
          id: "o",
          app: "Other",
          title: "Notes",
          pid: 20,
          focused: focused === "o",
          identity: { windowNumber: "o", pid: 20, processStart: 9 },
        },
        ...(${sheetOpen} ? [{
          id: "3486", app: "Fixture", title: "", pid: 10, focused: true,
          identity: { windowNumber: "3486", pid: 10, processStart: 123 },
        }] : []),
      ];
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "test.methods") return write(m.id, methods);
        methods.push(m.method);
        if (m.method === "windows") return write(m.id, windows());
        if (m.method === "raiseWindow") {
          if (!${sheetOpen}) focused = m.params.windowId;
          return write(m.id, { method: m.method, params: m.params });
        }
        if (
          m.method === "control.grant" ||
          m.method === "click" ||
          m.method === "keyChord" ||
          m.method === "typeText" ||
          m.method === "scroll"
        )
          return write(m.id, { method: m.method, params: m.params });
        write(m.id, null);
      });
    `,
  );
  const client = new EngineClient(process.execPath, [file]);
  cleanups.push(async () => {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { client, methods: () => client.request<string[]>("test.methods") };
}

function controlledPause(methods: () => Promise<string[]>) {
  const state = { idle: 0, polls: 0, duringPause: undefined as string[] | undefined };
  const wait = async () => {
    state.polls += 1;
    if (state.polls === 1) return;
    state.duringPause = await methods();
    state.idle = USER_PAUSE_MS;
  };
  return { state, wait };
}

type FixtureOptions = {
  sheetOpen?: boolean;
  platform?: "darwin" | "linux";
  wait?: () => Promise<void>;
  userIdleMs?: () => number;
};

async function fixture(options: FixtureOptions = {}) {
  const { client, methods } = await fakeEngine(options.sheetOpen);
  const pause = controlledPause(methods);
  const operations: string[] = [];
  const executor = new ComputerExecutor(client, "resume", {
    platform: options.platform ?? "linux",
    state: () => readyState,
    showOperation: (input) => {
      operations.push(input.state);
    },
    refreshState: async () => readyState,
    userIdleMs: options.userIdleMs ?? (() => pause.state.idle),
    wait: async () => {
      await (options.wait ?? pause.wait)();
    },
  });
  return {
    methods,
    pause,
    operations,
    executor,
    run: (action: DesktopComputerAction, signal?: AbortSignal) =>
      executor.execute({ ...caller, action }, signal),
  };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("computer direct foreground and idle ordering", () => {
  const foregroundInputs: Array<
    [string, Extract<DesktopComputerAction, { kind: "click" | "press" }>]
  > = [
    ["click", { kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" }],
    ["press", { kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }],
  ];

  it.each(foregroundInputs)(
    "acquires foreground control after the user becomes idle and dispatches %s once",
    async (kind, action) => {
      const fx = await fixture();
      const method = kind === "click" ? "click" : "keyChord";
      const result = await fx.run(action);
      expect(result).toMatchObject({
        method,
        params: { target: "w", opts: { deliveryMode: "foreground" } },
      });
      expect(fx.pause.state.polls).toBe(2);
      expect(foregroundMethods(fx.pause.state.duringPause ?? [])).toEqual([]);
      const methods = await fx.methods();
      expect(foregroundMethods(methods)).toEqual(["control.grant", "raiseWindow", method]);
      expect(methods.filter((entry) => entry === method)).toHaveLength(1);
      expect(fx.operations).not.toContain("waiting-confirmation");
    },
  );

  it("dispatches direct foreground input without waiting when the user is already idle", async () => {
    let polls = 0;
    const fx = await fixture({
      userIdleMs: () => USER_PAUSE_MS,
      wait: async () => {
        polls += 1;
      },
    });
    const result = await fx.run({
      kind: "type",
      windowId: "w",
      text: "x",
      delivery: "foreground",
    });
    expect(result).toMatchObject({
      method: "typeText",
      params: { target: "w", opts: { deliveryMode: "foreground" } },
    });
    expect(polls).toBe(0);
    expect(foregroundMethods(await fx.methods())).toEqual([
      "control.grant",
      "raiseWindow",
      "typeText",
    ]);
  });

  it("keeps background input as the default and waits for the user before dispatching", async () => {
    const fx = await fixture();
    const result = await fx.run({ kind: "click", windowId: "w", x: 1, y: 2 });
    expect(result).toMatchObject({
      method: "click",
      params: { target: "w", opts: { deliveryMode: "background" } },
    });
    expect(fx.pause.state.polls).toBe(2);
    expect(foregroundMethods(fx.pause.state.duringPause ?? [])).toEqual([]);
    expect(foregroundMethods(await fx.methods())).toEqual(["click"]);
  });

  it("reports the focused sheet and never redirects a parent key automatically", async () => {
    const fx = await fixture({
      platform: "darwin",
      sheetOpen: true,
      userIdleMs: () => USER_PAUSE_MS,
    });
    const key = { kind: "press", keys: ["return"], delivery: "foreground" } as const;
    await expect(fx.run({ ...key, windowId: "w" })).rejects.toMatchObject({
      code: "control-required",
      message: expect.stringContaining("Focused window IDs: 3486"),
    });
    expect(await fx.methods()).not.toContain("keyChord");
    await expect(fx.run({ ...key, windowId: "3486" })).resolves.toMatchObject({
      method: "keyChord",
      params: { target: "3486" },
    });
    expect((await fx.methods()).filter((method) => method === "keyChord")).toHaveLength(1);
  });

  it("grants consecutive macOS foreground actions without raising the focused window or prompting", async () => {
    const fx = await fixture({ platform: "darwin", userIdleMs: () => USER_PAUSE_MS });
    await fx.run({ kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" });
    await fx.run({ kind: "type", windowId: "w", text: "x", delivery: "foreground" });
    await fx.run({ kind: "press", windowId: "w", keys: ["tab"], delivery: "foreground" });
    expect(foregroundMethods(await fx.methods())).toEqual([
      "control.grant",
      "click",
      "typeText",
      "keyChord",
    ]);
    expect(fx.operations).not.toContain("waiting-confirmation");
  });

  it("reuses an active foreground lease for the same focused window", async () => {
    const fx = await fixture({ userIdleMs: () => USER_PAUSE_MS });
    await fx.run({ kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" });
    await fx.run({ kind: "type", windowId: "w", text: "x", delivery: "foreground" });
    const methods = await fx.methods();
    expect(methods.filter((method) => method === "control.grant")).toHaveLength(1);
    expect(methods.filter((method) => method === "raiseWindow")).toHaveLength(1);
    expect(methods.filter((method) => method === "keyChord")).toHaveLength(1);
    expect(methods.filter((method) => method === "typeText")).toHaveLength(1);
    expect(methods.lastIndexOf("raiseWindow")).toBeLessThan(methods.indexOf("keyChord"));
    expect(methods.indexOf("keyChord")).toBeLessThan(methods.lastIndexOf("typeText"));
  });

  it("does not acquire control or dispatch when the user stays active through the pause limit", async () => {
    let polls = 0;
    const fx = await fixture({
      userIdleMs: () => 0,
      wait: async () => {
        polls += 1;
      },
    });
    await expect(
      fx.run({ kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/^(?:background-unavailable|user-intervened)$/),
    });
    expect(polls).toBe(USER_PAUSE_LIMIT_MS / 250);
    expect(foregroundMethods(await fx.methods())).toEqual([]);
  });

  it("does not acquire control or dispatch when stopped while waiting", async () => {
    const entered = Promise.withResolvers<void>();
    const fx = await fixture({
      userIdleMs: () => 0,
      wait: () => {
        entered.resolve();
        return new Promise<void>(() => {});
      },
    });
    const running = fx.run({
      kind: "click",
      windowId: "w",
      x: 5,
      y: 6,
      delivery: "foreground",
    });
    const rejected = expect(running).rejects.toMatchObject({ code: "stopped" });
    await entered.promise;
    await fx.executor.controlPanel("t", { kind: "stop" });
    await rejected;
    expect(foregroundMethods(await fx.methods())).toEqual([]);
  });

  it("does not acquire control or dispatch when cancelled while waiting", async () => {
    const entered = Promise.withResolvers<void>();
    const fx = await fixture({
      userIdleMs: () => 0,
      wait: () => {
        entered.resolve();
        return new Promise<void>(() => {});
      },
    });
    const controller = new AbortController();
    const running = fx.run(
      { kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" },
      controller.signal,
    );
    const rejected = expect(running).rejects.toMatchObject({ code: "cancelled" });
    await entered.promise;
    controller.abort();
    await rejected;
    expect(foregroundMethods(await fx.methods())).toEqual([]);
  });
});
