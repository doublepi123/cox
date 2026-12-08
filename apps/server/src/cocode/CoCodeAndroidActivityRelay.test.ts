import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { describe, vi } from "vite-plus/test";
import { TurnItemId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import {
  commit,
  request,
  run,
  secret,
  threadId,
} from "../notifications/AgentAttentionNotifier.testkit.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { CoCodeAndroidActivityRelay } from "./CoCodeAndroidActivityRelay.ts";
import {
  item,
  layers,
  listener,
  message,
  phone,
  seed,
  seedInterruptibleRun,
} from "./CoCodeAndroidActivityRelay.testkit.ts";

const hello = { op: "cox_link", version: 1 };
const activity = {
  type: "thread",
  threadId,
  title: "Attention",
  path: "/phone%20environment/attention-thread",
  state: "running",
  tool: null,
  message: null,
};
const start = Effect.flatMap(CoCodeAndroidActivityRelay, (relay) => relay.start);
describe.skipIf(process.platform !== "linux")("CoCode Android activity socket", () => {
  it.effect.each([
    {
      name: "source metadata",
      toolName: "native_alias",
      source: { key: "mcp:cocode-android", kind: "integration", name: "CoCode" } as const,
    },
    { name: "Claude MCP name", toolName: "mcp__cocode-android__native_alias" },
    { name: "underscore server name", toolName: "mcp__cocode_android__native_alias" },
    { name: "bare Pi/OMO name", toolName: "android_inspect" },
    { name: "segmented name", toolName: "adapter__native.test/tools:android_scroll" },
  ])("begins tracking on a phone tool named by $name", ({ toolName, source }) =>
    Effect.gen(function* () {
      const fake = yield* listener();
      yield* Effect.gen(function* () {
        yield* seed;
        yield* phone("android_inspect_other");
        yield* start;
        assert.deepEqual(yield* fake.take, hello);
        yield* phone(toolName, source ? { toolSource: source } : {});
        assert.deepEqual(yield* fake.take, activity);
      }).pipe(Effect.provide(layers(fake.path)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("sends a snapshot, exposes approval and secret waits, and labels other tools", () =>
    Effect.gen(function* () {
      const fake = yield* listener();
      yield* Effect.gen(function* () {
        yield* seed;
        yield* phone();
        yield* start;
        assert.deepEqual(yield* fake.take, hello);
        assert.deepEqual(yield* fake.take, activity);
        const approval = request("approval", "command");
        yield* commit({ type: "runtime-request.updated", payload: approval });
        assert.deepEqual(yield* fake.take, { ...activity, state: "waiting" });
        yield* commit({
          type: "runtime-request.updated",
          payload: { ...approval, status: "resolved" },
        });
        assert.deepEqual(yield* fake.take, activity);
        const privateInput = secret("private-input");
        yield* commit({ type: "turn-item.updated", payload: privateInput });
        assert.deepEqual(yield* fake.take, { ...activity, state: "waiting" });
        yield* commit({
          type: "turn-item.updated",
          payload: { ...privateInput, secretStatus: "saved", status: "completed" },
        });
        assert.deepEqual(yield* fake.take, activity);
        yield* commit({
          type: "turn-item.updated",
          payload: {
            ...item,
            id: TurnItemId.make("command"),
            type: "command_execution",
            input: "echo hello",
            title: "Shell task",
            status: "running",
          },
        });
        yield* TestClock.adjust(250);
        assert.deepEqual(yield* fake.take, { ...activity, tool: "Shell task" });
        yield* phone("android_tap", { status: "running" });
        yield* TestClock.adjust(250);
        assert.deepEqual(yield* fake.take, activity);
      }).pipe(Effect.provide(layers(fake.path)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("recomputes once on the trailing edge of a burst of message deltas", () =>
    Effect.gen(function* () {
      const fake = yield* listener();
      yield* Effect.gen(function* () {
        const projections = yield* ProjectionStoreV2;
        using shellReads = vi.spyOn(projections, "getThreadShell");
        yield* seed;
        yield* phone();
        yield* start;
        assert.deepEqual(yield* fake.take, hello);
        assert.deepEqual(yield* fake.take, activity);
        shellReads.mockClear();

        for (let index = 1; index <= 20; index++) yield* message("delta " + index);
        yield* TestClock.adjust(249);
        assert.equal(shellReads.mock.calls.length, 0);
        yield* TestClock.adjust(1);
        assert.equal(shellReads.mock.calls.length, 1);
        yield* TestClock.adjust(750);
        assert.deepEqual(yield* fake.take, { ...activity, message: "delta 20" });
      }).pipe(Effect.provide(layers(fake.path)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("coalesces streaming messages, then sends terminal state and forgets the run", () =>
    Effect.gen(function* () {
      const fake = yield* listener();
      yield* Effect.gen(function* () {
        yield* seed;
        yield* phone();
        yield* start;
        assert.deepEqual(yield* fake.take, hello);
        assert.deepEqual(yield* fake.take, activity);
        yield* message("intermediate");
        yield* message("  latest  \n value " + "x".repeat(300));
        yield* TestClock.adjust(999);
        assert.deepEqual(yield* fake.drain, []);
        yield* TestClock.adjust(1);
        const text = "latest value " + "x".repeat(266) + "…";
        assert.deepEqual(yield* fake.take, { ...activity, message: text });
        yield* commit({ type: "run.updated", payload: run("run-1", "completed") });
        assert.deepEqual(yield* fake.take, { ...activity, message: text, state: "completed" });
        yield* commit({ type: "run.created", payload: run("run-2") });
        yield* phone("android_tap", { id: TurnItemId.make("next-tool"), runId: run("run-2").id });
        assert.deepEqual(yield* fake.take, activity);
      }).pipe(Effect.provide(layers(fake.path)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "ignores invalid stop frames and interrupts the tracked run through orchestration",
    () =>
      Effect.gen(function* () {
        const fake = yield* listener();
        yield* Effect.gen(function* () {
          yield* seedInterruptibleRun;
          yield* phone();
          yield* start;
          assert.deepEqual(yield* fake.take, hello);
          assert.deepEqual(yield* fake.take, activity);
          yield* fake.send('nonsense\n{"type":"stop"}\n{"type":"stop","threadId":"unknown"}\n');
          yield* fake.send('{"type":"stop","threadId":"attention-');
          yield* fake.send('thread"}\n');
          assert.deepEqual(yield* fake.take, { ...activity, state: "interrupted" });
          const projections = yield* ProjectionStoreV2;
          const { runs, turnItems } = yield* projections.getThreadRecords(threadId, [
            "runs",
            "turnItems",
          ]);
          assert.equal(runs[0]?.status, "interrupted");
          assert.isTrue(turnItems.some((record) => record.type === "run_interrupt_request"));
        }).pipe(Effect.provide(layers(fake.path)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves the socket unopened when the address file is unset", () =>
    Effect.gen(function* () {
      const fake = yield* listener();
      yield* Effect.gen(function* () {
        yield* seed;
        yield* phone();
        yield* start;
        yield* TestClock.adjust("2 minutes");
        assert.deepEqual(yield* fake.drain, []);
      }).pipe(Effect.provide(layers()));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "backs off after an old bridge rejects the handshake, then rereads the address on reconnect",
    () =>
      Effect.gen(function* () {
        const old = yield* listener('{"ok":false,"error":"unknown_operation"}\n');
        const replacement = yield* listener();
        const fs = yield* FileSystem.FileSystem;
        yield* Effect.gen(function* () {
          yield* seed;
          yield* phone();
          yield* start;
          assert.deepEqual(yield* old.take, hello);
          yield* old.closed;
          yield* fs.writeFileString(old.path, replacement.name);
          yield* TestClock.adjust(999);
          assert.deepEqual(yield* replacement.drain, []);
          yield* TestClock.adjust(1);
          assert.deepEqual(yield* replacement.take, hello);
          assert.deepEqual(yield* replacement.take, activity);
          yield* replacement.disconnect;
          yield* replacement.closed;
          yield* TestClock.adjust(1_000);
          assert.deepEqual(yield* replacement.take, hello);
          assert.deepEqual(yield* replacement.take, activity);
        }).pipe(Effect.provide(layers(old.path)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
