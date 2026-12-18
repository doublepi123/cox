// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Tests drive the checkpoint worker in a VM with deterministic timers.
import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { checkpointWorkerSource, readCheckpointFrames } from "./nodeSqliteClient.ts";

type FramesState = { log: number; checkpointed: number; busy: number };

function fakeWorker(input: {
  readonly initial: FramesState;
  readonly checkpoint: (state: FramesState) => FramesState;
}) {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<
    number,
    { readonly callback: () => void; readonly due: number; readonly delay: number }
  >();
  const messages: Array<Record<string, unknown>> = [];
  let onMessage: ((message: unknown) => void) | undefined;
  let state = { ...input.initial };
  let checkpointCalls = 0;
  let truncateCalls = 0;
  NodeVM.runInNewContext(checkpointWorkerSource, {
    require: (name: string) => {
      if (name === "node:worker_threads") {
        return {
          parentPort: {
            postMessage: (message: Record<string, unknown>) => messages.push(message),
            on: (_event: string, handler: (message: unknown) => void) => {
              onMessage = handler;
            },
          },
          workerData: {
            filename: "/tmp/cox-checkpoint-vm.sqlite",
            frames: 4_000,
            backpressureFrames: 32_768,
            maxAgeMs: 30_000,
            retryMs: 100,
          },
        };
      }
      if (name === "node:sqlite") {
        return {
          DatabaseSync: class {
            exec() {}
            prepare(sql: string) {
              if (sql.includes("journal_mode")) return { get: () => ({ journal_mode: "wal" }) };
              if (sql.includes("NOOP")) return { get: () => ({ ...state }) };
              if (sql.includes("PASSIVE")) {
                return {
                  get: () => {
                    checkpointCalls++;
                    state = input.checkpoint(state);
                    return { log: state.log, checkpointed: state.checkpointed, busy: state.busy };
                  },
                };
              }
              if (sql.includes("TRUNCATE")) {
                return {
                  get: () => {
                    truncateCalls++;
                    return { log: state.log, checkpointed: state.checkpointed, busy: state.busy };
                  },
                };
              }
              return { get: () => ({}) };
            }
          },
        };
      }
      if (name === "node:fs") return { statSync: () => ({ size: 0 }) };
      throw new Error(`unexpected require ${name}`);
    },
    setTimeout: (callback: () => void, delay: number) => {
      const id = nextTimer++;
      timers.set(id, { callback, delay, due: now + delay });
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
    Number,
    Math,
    Boolean,
    String,
  });
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const next = [...timers.entries()]
        .filter(([, timer]) => timer.due <= target)
        .sort((left, right) => left[1].due - right[1].due)[0];
      if (next === undefined) break;
      timers.delete(next[0]);
      now = next[1].due;
      next[1].callback();
    }
    now = target;
  };
  return {
    send: (message: unknown) => onMessage?.(message),
    advance,
    timers: () => [...timers.values()],
    messages: () => messages,
    checkpointCalls: () => checkpointCalls,
    truncateCalls: () => truncateCalls,
    setState: (next: FramesState) => {
      state = next;
    },
    now: () => now,
  };
}

describe("checkpoint worker deadline and throttling", () => {
  it("arms a non-resetting 30 second deadline for any unsynced WAL", () => {
    for (const log of [1, 3_999]) {
      const worker = fakeWorker({
        initial: { log, checkpointed: 0, busy: 0 },
        checkpoint: (state) => ({ ...state, checkpointed: state.log }),
      });
      worker.send({ type: "watch" });
      expect(worker.timers().map((timer) => timer.delay)).toEqual([30_000]);
      const due = worker.timers()[0]!.due;
      worker.advance(15_000);
      worker.send({ type: "check", id: 1, generation: 1, journalSizeLimit: -1, force: false });
      worker.send({ type: "check", id: 2, generation: 2, journalSizeLimit: -1, force: false });
      expect(worker.checkpointCalls()).toBe(0);
      expect(worker.timers().find((timer) => timer.delay === 30_000)?.due).toBe(due);
      worker.advance(14_999);
      expect(worker.checkpointCalls()).toBe(0);
      worker.advance(1);
      expect(worker.checkpointCalls()).toBe(1);
      expect(worker.timers().filter((timer) => timer.delay === 30_000)).toEqual([]);
      expect(worker.messages().at(-1)).toMatchObject({
        type: "checkpoint",
        log,
        checkpointed: log,
      });
    }
  });

  it("does not let ordinary notifications bypass the frame throttle", () => {
    const worker = fakeWorker({
      initial: { log: 4_000, checkpointed: 0, busy: 0 },
      checkpoint: (state) => ({ ...state, checkpointed: 0 }),
    });
    worker.send({ type: "check", id: 1, generation: 1, journalSizeLimit: -1, force: false });
    expect(worker.checkpointCalls()).toBe(1);
    worker.send({ type: "watch" });
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toHaveLength(1);
    for (let id = 2; id < 20; id++) {
      worker.send({ type: "check", id, generation: id, journalSizeLimit: -1, force: false });
    }
    expect(worker.checkpointCalls()).toBe(1);
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toHaveLength(1);
  });

  it("re-arms the deadline after a pinned attempt and clears it once released", () => {
    let pinned = true;
    const worker = fakeWorker({
      initial: { log: 1, checkpointed: 0, busy: 0 },
      checkpoint: (state) => ({ ...state, checkpointed: pinned ? 0 : state.log }),
    });
    worker.send({ type: "watch" });
    worker.advance(30_000);
    expect(worker.checkpointCalls()).toBe(1);
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toHaveLength(1);
    pinned = false;
    worker.advance(30_000);
    expect(worker.checkpointCalls()).toBe(2);
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toEqual([]);
  });

  it("keeps retrying when SQLite reports busy without frame counts", () => {
    let blocked = true;
    const worker = fakeWorker({
      initial: { log: 1, checkpointed: 0, busy: 0 },
      checkpoint: () =>
        blocked ? { busy: 1, log: -1, checkpointed: -1 } : { busy: 0, log: 1, checkpointed: 1 },
    });
    worker.send({ type: "watch" });
    worker.advance(30_000);
    expect(worker.checkpointCalls()).toBe(1);
    expect(worker.messages().at(-1)).toMatchObject({
      type: "checkpoint",
      busy: 1,
      log: -1,
      checkpointed: -1,
      blocked: false,
    });
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toHaveLength(1);
    blocked = false;
    worker.advance(30_000);
    expect(worker.checkpointCalls()).toBe(2);
    expect(worker.messages().at(-1)).toMatchObject({
      type: "checkpoint",
      busy: 0,
      log: 1,
      checkpointed: 1,
    });
    expect(worker.timers().filter((timer) => timer.delay === 30_000)).toEqual([]);
  });

  it("writer observe treats a busy checkpoint probe as pending without frame counts", () => {
    expect(readCheckpointFrames({ busy: 1, log: -1, checkpointed: -1 })).toEqual({
      log: -1,
      checkpointed: -1,
      busy: true,
    });
    expect(readCheckpointFrames({ busy: 0, log: 2, checkpointed: 0 })).toEqual({
      log: 2,
      checkpointed: 0,
      busy: false,
    });
    expect(readCheckpointFrames({ busy: 0, log: "invalid", checkpointed: 0 })).toBeUndefined();
  });
});
