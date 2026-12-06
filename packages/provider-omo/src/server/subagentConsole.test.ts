import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { makeOmoRpcConnection, omoConsoleUsage } from "./runtime.ts";

const A = "st_11111111";
const B = "st_22222222";
const started = "2026-12-05T00:00:00.000Z";
const now = Date.parse("2026-12-05T01:00:00.000Z");
const capabilities = ["session_lifecycle", "set_permission_preset_v1"];

const harness = (options?: {
  readonly old?: boolean;
  readonly rebound?: boolean;
  readonly newerAttempt?: boolean;
  readonly uncertain?: boolean;
  readonly endedAtRead?: boolean;
}) =>
  Effect.gen(function* () {
    const calls: Array<{ type: string; name?: string; data: Record<string, unknown> }> = [];
    const status: Record<string, string> = { [A]: "running", [B]: "running" };
    const stdout = yield* Queue.unbounded<Uint8Array>();
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(98765433),
          exitCode: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach((bytes: Uint8Array) => {
            const request = JSON.parse(Buffer.from(bytes).toString());
            calls.push(request);
            let success = true;
            let data: unknown = {};
            if (request.type === "get_protocol_info") data = { capabilities };
            if (request.type === "get_state") {
              data = {
                sessionId: options?.rebound ? "different" : "parent",
                sessionFile: options?.rebound ? "/different.jsonl" : "/parent.jsonl",
              };
            }
            if (request.name === "omo.task.list") {
              data = {
                parent_session_id: "parent",
                tasks: [A, B].map((task_id) => ({
                  task_id,
                  status: status[task_id],
                  created_at: started,
                  ...(options?.newerAttempt
                    ? { execution_started_at: "2026-12-05T02:00:00.000Z" }
                    : {}),
                  live_progress: { total_tokens: 42, output_tokens: 7 },
                })),
              };
            }
            if (request.name === "omo.task.output") {
              success = options?.old !== true;
              data = {
                kind: "transcript",
                snapshot: {
                  task_id: request.data.task_id,
                  parent_session_id: "parent",
                  status: options?.endedAtRead ? "completed" : status[request.data.task_id],
                },
                transcript: "assistant: child progress",
                truncated: true,
              };
            }
            if (request.name === "omo.task.send") {
              data = {
                kind: options?.uncertain
                  ? "delivery_uncertain"
                  : request.data.redispatch
                    ? "redispatched"
                    : "steered",
                task_id: request.data.to,
              };
            }
            if (request.name === "omo.task.cancel") {
              status[request.data.task_id] = "cancelled";
              data = { kind: "cancelled", task_id: request.data.task_id };
            }
            return Queue.offer(
              stdout,
              Buffer.from(
                JSON.stringify({
                  type: "response",
                  id: request.id,
                  success,
                  data,
                  ...(success ? {} : { error: "Unsupported extension request" }),
                }) + "\n",
              ),
            ).pipe(Effect.asVoid);
          }),
          stdout: Stream.fromQueue(stdout),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    const connection = yield* makeOmoRpcConnection({
      command: "omo",
      args: [],
      cwd: undefined,
      env: {},
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    const act = (
      taskId: string,
      action: "inspect" | "send" | "stop" | "redispatch",
      message?: string,
    ) =>
      connection.request({
        type: "extension_request",
        name: "cox.omo.task-console",
        data: { nativeThreadId: "/parent.jsonl", taskId, action, requestedAt: now, message },
      });
    return { act, calls, status };
  });

describe("OmO native subagent console", () => {
  it.effect("loads bounded details on demand and sends/stops only the selected task", () =>
    Effect.gen(function* () {
      const { act, calls, status } = yield* harness();
      const result = yield* act(A, "inspect");
      assert.deepEqual(result, {
        canSend: true,
        canStop: true,
        canRedispatch: false,
        totalTokens: 42,
        outputTokens: 7,
        transcript: {
          entries: [{ kind: "assistant", index: 0, text: "assistant: child progress" }],
          truncated: true,
        },
      });
      yield* act(A, "send", "Only to A");
      yield* act(A, "stop");
      assert.deepEqual(
        calls.filter((call) => call.name === "omo.task.send").map((call) => call.data),
        [{ to: A, message: "Only to A" }],
      );
      assert.deepEqual(
        calls.filter((call) => call.name === "omo.task.cancel").map((call) => call.data),
        [{ task_id: A, reason: "Stopped by the user in Cox." }],
      );
      assert.equal(status[A], "cancelled");
      assert.equal(status[B], "running");
      assert.isFalse(calls.some((call) => call.type === "abort"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("redispatches a paused owned child after confirming its task record", () =>
    Effect.gen(function* () {
      const { act, calls, status } = yield* harness();
      status[A] = "paused";
      const inspection = yield* act(A, "inspect");
      assert.deepEqual(inspection, {
        canSend: true,
        canStop: true,
        canRedispatch: true,
        totalTokens: 42,
        outputTokens: 7,
        transcript: {
          entries: [{ index: 0, kind: "assistant", text: "assistant: child progress" }],
          truncated: true,
        },
      });
      const result = yield* act(A, "redispatch");
      assert.deepEqual(result, { canSend: true, canStop: true, canRedispatch: true });
      assert.deepEqual(
        calls.filter((call) => call.name === "omo.task.send").map((call) => call.data),
        [{ to: A, redispatch: true }],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "refuses a foreign task, a rebound parent, and an attempt started after the request",
    () =>
      Effect.gen(function* () {
        for (const fixture of [
          { options: {}, task: "st_33333333" },
          { options: { rebound: true }, task: A },
          { options: { newerAttempt: true }, task: A },
        ]) {
          const { act, calls } = yield* harness(fixture.options);
          yield* act(fixture.task, "send", "Never deliver").pipe(Effect.asVoid, Effect.flip);
          yield* act(fixture.task, "stop").pipe(Effect.asVoid, Effect.flip);
          assert.isFalse(
            calls.some((call) => call.name === "omo.task.send" || call.name === "omo.task.cancel"),
          );
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to send or stop when the child ends before the second validation", () =>
    Effect.gen(function* () {
      const { act, calls } = yield* harness({ endedAtRead: true });
      assert.match(
        JSON.stringify(yield* act(A, "inspect")),
        /"canSend":false,"canStop":false,"canRedispatch":false/,
      );
      yield* act(A, "send", "Do not revive").pipe(Effect.asVoid, Effect.flip);
      yield* act(A, "stop").pipe(Effect.asVoid, Effect.flip);
      assert.isFalse(
        calls.some((call) => call.name === "omo.task.send" || call.name === "omo.task.cancel"),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("an old runtime remains read-only and an uncertain send is never replayed", () =>
    Effect.gen(function* () {
      const old = yield* harness({ old: true });
      assert.deepEqual(yield* old.act(A, "inspect"), {
        canSend: false,
        canStop: false,
        canRedispatch: false,
        totalTokens: 42,
        outputTokens: 7,
      });
      yield* old.act(A, "send", "Never deliver").pipe(Effect.asVoid, Effect.flip);
      yield* old.act(A, "stop").pipe(Effect.asVoid, Effect.flip);
      assert.isFalse(
        old.calls.some((call) => call.name === "omo.task.send" || call.name === "omo.task.cancel"),
      );
      const uncertain = yield* harness({ uncertain: true });
      yield* uncertain.act(A, "send", "Do not replay").pipe(Effect.asVoid, Effect.flip);
      assert.equal(uncertain.calls.filter((call) => call.name === "omo.task.send").length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("keeps missing usage unknown, including for old engines", () => {
    assert.deepEqual(omoConsoleUsage({ live_progress: { total_tokens: -1, output_tokens: 0 } }), {
      outputTokens: 0,
    });
  });
});
