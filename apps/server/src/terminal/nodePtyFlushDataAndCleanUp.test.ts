import * as NodeModule from "node:module";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const requireCjs = NodeModule.createRequire(import.meta.url);
const { WindowsPtyAgent }: { WindowsPtyAgent: { prototype: object } } = requireCjs(
  "node-pty/lib/windowsPtyAgent.js",
);
const { ConoutConnection }: { ConoutConnection: { prototype: object } } = requireCjs(
  "node-pty/lib/windowsConoutConnection.js",
);

interface Agent {
  _flushDataAndCleanUp(): void;
  _$onProcessExit(exitCode: number): void;
  kill(): void;
}

const makeAgent = () => {
  const worker = { terminate: vi.fn(() => Promise.resolve(0)) };
  const inSocket = { readable: true, destroy: vi.fn() };
  const outSocket = { readable: true, destroy: vi.fn(), on: vi.fn() };
  const native = { kill: vi.fn() };
  const agent: Agent = Object.assign(Object.create(WindowsPtyAgent.prototype), {
    _useConptyDll: false,
    _innerPid: 0,
    _pty: 1,
    _ptyNative: native,
    _inSocket: inSocket,
    _outSocket: outSocket,
    _conoutSocketWorker: Object.assign(Object.create(ConoutConnection.prototype), {
      _useConptyDll: false,
      _isDisposed: false,
      _worker: worker,
    }),
  });
  return { agent, worker, inSocket, outSocket, native };
};

const flush = (agent: Agent) => agent._flushDataAndCleanUp();

interface Timer {
  readonly id: number;
  readonly dueAt: number;
  readonly run: () => void;
}
let now = 0;
let nextId = 0;
let timers: Timer[] = [];
let immediates: Array<() => void> = [];

const runExpiredTimers = () => {
  for (const timer of timers.filter((t) => t.dueAt <= now).toSorted((a, b) => a.dueAt - b.dueAt)) {
    timers = timers.filter((t) => t.id !== timer.id);
    timer.run();
  }
};
const runImmediates = () => {
  const batch = immediates;
  immediates = [];
  for (const run of batch) run();
};
const loopIteration = (ms: number, poll?: () => void) => {
  now += ms;
  runExpiredTimers();
  poll?.();
  runImmediates();
};

describe("node-pty Windows exit flush", () => {
  beforeEach(() => {
    now = 0;
    nextId = 0;
    timers = [];
    immediates = [];
    vi.stubGlobal("setTimeout", (run: () => void, ms: number) => {
      const id = ++nextId;
      timers.push({ id, dueAt: now + ms, run });
      return id;
    });
    vi.stubGlobal("clearTimeout", (id: number) => {
      timers = timers.filter((t) => t.id !== id);
    });
    vi.stubGlobal("setImmediate", (run: () => void) => {
      immediates.push(run);
      return ++nextId;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("closes the output socket 100 ms after the exit, not a second later", () => {
    const { agent, inSocket, outSocket } = makeAgent();
    flush(agent);

    loopIteration(99);
    expect(outSocket.destroy).not.toHaveBeenCalled();

    loopIteration(1);
    expect(outSocket.destroy).toHaveBeenCalledTimes(1);
    expect(outSocket.readable).toBe(false);
    expect(inSocket.readable).toBe(false);
  });

  it("keeps the socket open when buffered output is read right after a stalled timer expires", () => {
    const { agent, outSocket } = makeAgent();
    flush(agent);

    loopIteration(150, () => flush(agent));
    expect(outSocket.destroy).not.toHaveBeenCalled();

    loopIteration(99);
    expect(outSocket.destroy).not.toHaveBeenCalled();

    loopIteration(1);
    expect(outSocket.destroy).toHaveBeenCalledTimes(1);
  });

  it("closes after a stall when no output was buffered", () => {
    const { agent, outSocket } = makeAgent();
    flush(agent);

    loopIteration(150);
    expect(outSocket.destroy).toHaveBeenCalledTimes(1);
  });

  it("releases the output worker and input pipe after the shell exits on its own", () => {
    const { agent, worker, inSocket, outSocket } = makeAgent();
    agent._$onProcessExit(0);

    loopIteration(100);
    expect(outSocket.destroy).toHaveBeenCalledTimes(1);
    expect(inSocket.destroy).toHaveBeenCalledTimes(1);
    expect(worker.terminate).not.toHaveBeenCalled();

    loopIteration(1000);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("closes input on kill without waiting for an exit and keeps the original worker drain", () => {
    const { agent, worker, inSocket, native } = makeAgent();
    agent.kill();
    expect(native.kill).toHaveBeenCalledTimes(1);
    expect(inSocket.destroy).toHaveBeenCalledTimes(1);

    agent._$onProcessExit(1);
    loopIteration(100);
    loopIteration(900);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});
