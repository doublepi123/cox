import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { DesktopComputerAction } from "@t3tools/contracts";
import { createComputerAppApprovals, type ComputerAppTarget } from "./app-approval.ts";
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
const contested = (methods: readonly string[]) => methods.filter((method) => method !== "windows");
type Snapshot = { polls: number; methods: string[] };
type Prompt = Snapshot & { foreground: boolean; reason: string | undefined };

async function fakeEngine() {
  const directory = await mkdtemp(join(tmpdir(), "cox-approval-order-"));
  const file = join(directory, "engine.cjs");
  await writeFile(
    file,
    `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      const windows = [{ id: "w", app: "Fixture", title: "Doc", pid: 10, focused: true, identity: { windowNumber: "w", pid: 10, processStart: 123 } }];
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const writes = ["control.grant", "raiseWindow", "click", "keyChord", "typeText"];
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "test.methods") return write(m.id, methods);
        methods.push(m.method);
        if (m.method === "windows") return write(m.id, windows);
        write(m.id, writes.includes(m.method) ? { method: m.method, params: m.params } : null);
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

function firstSignal<T>(signal: Promise<T>, running: Promise<unknown>) {
  return Promise.race([
    signal,
    running.then(
      () => undefined,
      () => undefined,
    ),
  ]);
}

function expectApprovedBeforePause(
  before: Snapshot | undefined,
  state: { polls: number; duringPause: string[] | undefined },
) {
  expect(before?.polls).toBe(0);
  expect(contested(before?.methods ?? [])).toEqual([]);
  expect(contested(state.duringPause ?? [])).toEqual([]);
  expect(state.polls).toBe(2);
}

function expectInputs(
  methods: readonly string[],
  expected: readonly string[],
  absent: readonly string[] = [],
) {
  for (const method of expected)
    expect(methods.filter((entry) => entry === method)).toHaveLength(1);
  for (const method of absent) expect(methods.filter((entry) => entry === method)).toEqual([]);
}

type FixtureOptions = {
  decide?: (target: ComputerAppTarget, prompt: Prompt) => boolean | Promise<boolean>;
  authorize?: (target: ComputerAppTarget) => Promise<boolean>;
  confirmForeground?: (at: () => Promise<Snapshot>) => Promise<boolean>;
  wait?: () => Promise<void>;
  onWait?: () => void;
  userIdleMs?: () => number;
};

async function fixture(options: FixtureOptions = {}) {
  const { client, methods } = await fakeEngine();
  const pause = controlledPause(methods);
  const prompts: Prompt[] = [];
  const authorizeTargets: ComputerAppTarget[] = [];
  const counts = { separate: 0 };
  const at = async (): Promise<Snapshot> => {
    const methodsAt = await methods();
    return { polls: pause.state.polls, methods: methodsAt };
  };
  const approvals = createComputerAppApprovals(async (target) => {
    const prompt = {
      foreground: target.foreground !== undefined,
      reason: target.foreground?.reason,
      ...(await at()),
    };
    prompts.push(prompt);
    return options.decide ? options.decide(target, prompt) : true;
  });
  const executor = new ComputerExecutor(client, "resume", {
    platform: "linux",
    state: () => readyState,
    authorizeTarget: async (target) => {
      authorizeTargets.push(target);
      return options.authorize ? options.authorize(target) : approvals.authorize(target);
    },
    confirmForeground: async () => {
      counts.separate += 1;
      return options.confirmForeground ? options.confirmForeground(at) : true;
    },
    showOperation: () => {},
    refreshState: async () => readyState,
    userIdleMs: options.userIdleMs ?? (() => pause.state.idle),
    wait: async () => {
      options.onWait?.();
      await (options.wait ?? pause.wait)();
    },
  });
  return {
    methods,
    pause,
    prompts,
    authorizeTargets,
    counts,
    approvals,
    run: (action: DesktopComputerAction, signal?: AbortSignal) =>
      executor.execute({ ...caller, action }, signal),
  };
}

async function gatedFixture(options: Omit<FixtureOptions, "decide"> = {}) {
  const gate = Promise.withResolvers<boolean>();
  const seen = Promise.withResolvers<Prompt>();
  const fx = await fixture({
    ...options,
    decide: async (_target, prompt) => {
      seen.resolve(prompt);
      return gate.promise;
    },
  });
  return { fx, gate, seen: seen.promise };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("computer approval and idle ordering", () => {
  const foregroundInputs: Array<
    [string, Extract<DesktopComputerAction, { kind: "click" | "press" }>]
  > = [
    ["click", { kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" }],
    ["press", { kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }],
  ];

  it.each(foregroundInputs)(
    "prompts combined foreground approval before waiting while active (%s)",
    async (kind, action) => {
      const { fx, gate, seen } = await gatedFixture();
      const method = kind === "click" ? "click" : "keyChord";
      const running = fx.run(action);
      const before = await firstSignal(seen, running);
      gate.resolve(true);
      const result = await running;
      expectApprovedBeforePause(before, fx.pause.state);
      expect(before?.foreground).toBe(true);
      expect(before?.reason).toContain("foreground");
      expect(fx.prompts).toHaveLength(1);
      expect(fx.counts.separate).toBe(0);
      expect(result).toMatchObject({
        method,
        params: { target: "w", opts: { deliveryMode: "foreground" } },
      });
      expectInputs(await fx.methods(), ["control.grant", "raiseWindow", method]);
    },
  );

  it("uses a separate foreground confirmation for an existing app grant before waiting", async () => {
    const gate = Promise.withResolvers<boolean>();
    const seen = Promise.withResolvers<Snapshot>();
    const fx = await fixture({
      confirmForeground: async (at) => {
        seen.resolve(await at());
        return gate.promise;
      },
    });
    await expect(
      fx.approvals.authorize({
        ...caller,
        windowId: "w",
        app: "Fixture",
        title: "Doc",
        pid: 10,
        processStart: 123,
        write: true,
      }),
    ).resolves.toBe(true);
    expect(fx.prompts).toMatchObject([{ foreground: false }]);
    const running = fx.run({
      kind: "press",
      windowId: "w",
      keys: ["cmd", "s"],
      delivery: "foreground",
    });
    const before = await firstSignal(seen.promise, running);
    gate.resolve(true);
    const result = await running;
    expectApprovedBeforePause(before, fx.pause.state);
    expect(fx.prompts).toMatchObject([{ foreground: false }]);
    expect(fx.authorizeTargets.map((target) => target.foreground !== undefined)).toEqual([true]);
    expect(fx.counts.separate).toBe(1);
    expect(result).toMatchObject({
      method: "keyChord",
      params: { target: "w", opts: { deliveryMode: "foreground" } },
    });
    expectInputs(await fx.methods(), ["control.grant", "raiseWindow", "keyChord"]);
  });

  it("prompts standalone foreground control while active and raises only after pause", async () => {
    const { fx, gate, seen } = await gatedFixture();
    const running = fx.run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
    const before = await firstSignal(seen, running);
    gate.resolve(true);
    const result = await running;
    expectApprovedBeforePause(before, fx.pause.state);
    expect(before?.foreground).toBe(true);
    expect(before?.reason).toBe("Needs keys");
    expect(fx.prompts).toHaveLength(1);
    expect(fx.counts.separate).toBe(0);
    expect(result).toMatchObject({ method: "raiseWindow", params: { windowId: "w" } });
    expectInputs(
      await fx.methods(),
      ["control.grant", "raiseWindow"],
      ["click", "keyChord", "typeText", "scroll"],
    );
  });

  it("authorizes background input before waiting for the user to pause", async () => {
    const order: string[] = [];
    const fx = await fixture({
      authorize: async (target) => {
        order.push(target.foreground ? "foreground-authorize" : "authorize");
        return true;
      },
      onWait: () => {
        order.push("wait");
      },
    });
    const result = await fx.run({ kind: "click", windowId: "w", x: 1, y: 2 });
    expect(result).toMatchObject({
      method: "click",
      params: { target: "w", opts: { deliveryMode: "background" } },
    });
    expect(order).toEqual(["authorize", "wait", "wait"]);
    expect(fx.pause.state.polls).toBe(2);
    expect(fx.pause.state.duringPause).toBeDefined();
    expect(contested(fx.pause.state.duringPause ?? [])).toEqual([]);
    expect(fx.prompts).toHaveLength(0);
    expect(fx.counts.separate).toBe(0);
    expectInputs(await fx.methods(), ["click"], ["control.grant", "raiseWindow"]);
  });

  it("does not wait or dispatch when foreground approval is denied", async () => {
    const fx = await fixture({ decide: () => false });
    await expect(
      fx.run({ kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" }),
    ).rejects.toMatchObject({ code: "declined" });
    expect(fx.prompts).toHaveLength(1);
    expect(fx.prompts[0]?.foreground).toBe(true);
    expect(fx.prompts[0]?.polls).toBe(0);
    expect(contested(fx.prompts[0]?.methods ?? [])).toEqual([]);
    expect(fx.pause.state.polls).toBe(0);
    expect(fx.counts.separate).toBe(0);
    expect(contested(await fx.methods())).toEqual([]);
  });

  it("does not wait or dispatch when the separate foreground confirmation is denied", async () => {
    const fx = await fixture({ authorize: async () => true, confirmForeground: async () => false });
    await expect(
      fx.run({ kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }),
    ).rejects.toMatchObject({ code: "declined" });
    expect(fx.authorizeTargets.map((target) => target.foreground !== undefined)).toEqual([true]);
    expect(fx.counts.separate).toBe(1);
    expect(fx.pause.state.polls).toBe(0);
    expect(contested(await fx.methods())).toEqual([]);
  });

  it("does not dispatch when the user stays active through the pause limit", async () => {
    let polls = 0;
    const fx = await fixture({
      decide: (target) => target.foreground !== undefined,
      wait: async () => {
        polls += 1;
      },
      userIdleMs: () => 0,
    });
    await expect(
      fx.run({ kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/^(?:background-unavailable|user-intervened)$/),
    });
    expect(fx.prompts).toMatchObject([{ foreground: true, polls: 0 }]);
    expect(fx.counts.separate).toBe(0);
    expect(polls).toBe(USER_PAUSE_LIMIT_MS / 250);
    expect(contested(await fx.methods())).toEqual([]);
  });

  it("does not dispatch when foreground approval is cancelled while active", async () => {
    const { fx, gate, seen } = await gatedFixture();
    const controller = new AbortController();
    const running = fx.run(
      { kind: "click", windowId: "w", x: 5, y: 6, delivery: "foreground" },
      controller.signal,
    );
    const prompt = await firstSignal(seen, running);
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    gate.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(prompt?.polls).toBe(0);
    expect(contested(prompt?.methods ?? [])).toEqual([]);
    expect(fx.prompts).toHaveLength(1);
    expect(fx.counts.separate).toBe(0);
    expect(fx.pause.state.polls).toBe(0);
    expect(contested(await fx.methods())).toEqual([]);
  });
});
