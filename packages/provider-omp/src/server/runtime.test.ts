import { assert, describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { makeOmpRpcConnection } from "./runtime.ts";
import { makeOmpControlCommand, ompTypedPromptRefusal } from "./controlCommand.ts";
import { ompRecord } from "./framing.ts";
import { ompTodoSnapshot } from "./todo.ts";

const harness = Effect.fnUntraced(function* (options?: {
  readonly respond?: (
    record: PiRpcRecord,
  ) => { readonly success?: boolean; readonly data?: unknown; readonly error?: string } | undefined;
  readonly btwInjectSupported?: Effect.Effect<boolean>;
  readonly todoUpdatedSupported?: Effect.Effect<boolean>;
  readonly env?: NodeJS.ProcessEnv;
  readonly args?: ReadonlyArray<string>;
}) {
  const stdout = yield* Queue.unbounded<Uint8Array>();
  const writes = yield* Queue.unbounded<PiRpcRecord>();
  const records: PiRpcRecord[] = [];
  let state: PiRpcRecord = {
    sessionId: "parent-1",
    sessionFile: "/parent-1",
    isStreaming: false,
    isCompacting: false,
    queuedMessageCount: 0,
    hasPendingAsyncWork: false,
    isSettled: true,
    todoPhases: [],
  };
  const emit = (record: PiRpcRecord) =>
    Queue.offer(stdout, Buffer.from(`${JSON.stringify(record)}\n`));
  yield* emit({
    type: "ready",
    protocolVersion: 1,
    supportedProtocolVersions: [1, 2],
    maxFrameBytes: 1048576,
    maxReassembledFrameBytes: 67108864,
  });
  const spawner = ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(98765432),
        exitCode: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((bytes: Uint8Array) =>
          Effect.gen(function* () {
            const record = ompRecord(JSON.parse(Buffer.from(bytes).toString()));
            records.push(record);
            yield* Queue.offer(writes, record);
            if (record.type === "prompt" || record.type === "extension_ui_response") return;
            if (record.type === "negotiate_protocol" && record.protocolVersion !== 2) {
              yield* emit({
                type: "response",
                id: record.id,
                command: record.type,
                success: false,
                error: `Unsupported RPC protocol version: ${String(record.protocolVersion)}`,
              });
              return;
            }
            if (record.type === "get_messages") {
              const payload = Buffer.from(
                JSON.stringify({
                  type: "response",
                  command: "get_messages",
                  id: record.id,
                  success: true,
                  data: { text: "native".repeat(200_000) },
                }),
              );
              const count = Math.ceil(payload.length / (256 * 1024));
              for (let index = 0; index < count; index++)
                yield* emit({
                  type: "rpc_chunk",
                  chunkId: "native-wire",
                  index,
                  count,
                  byteLength: payload.length,
                  data: payload
                    .subarray(index * 256 * 1024, (index + 1) * 256 * 1024)
                    .toString("base64"),
                });
              return;
            }
            const custom = options?.respond?.(record);
            if (custom !== undefined) {
              yield* emit({
                type: "response",
                id: record.id,
                command: record.type,
                success: custom.success ?? true,
                ...(custom.error === undefined ? {} : { error: custom.error }),
                data: custom.data,
              });
              return;
            }
            const data =
              record.type === "negotiate_protocol"
                ? { protocolVersion: 2 }
                : record.type === "get_state"
                  ? state
                  : record.type === "get_subagents"
                    ? { subagents: [] }
                    : record.type === "get_available_commands"
                      ? { commands: [{ name: "native-command" }] }
                      : record.type === "get_available_thinking_levels"
                        ? { levels: ["off", "high"] }
                        : record.type === "set_model"
                          ? { provider: record.provider, id: record.modelId, contextWindow: 200000 }
                          : record.type === "abort_and_restore_queue"
                            ? { steering: [{ text: "withdrawn" }], followUp: [] }
                            : {};
            yield* emit({
              type: "response",
              id: record.id,
              command: record.type,
              success: true,
              data,
            });
          }),
        ),
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    ),
  );
  const connection = yield* makeOmpRpcConnection(
    {
      command: "omp",
      args: options?.args ?? [],
      cwd: undefined,
      env: options?.env ?? {},
    },
    options?.btwInjectSupported === undefined && options?.todoUpdatedSupported === undefined
      ? undefined
      : {
          ...(options?.btwInjectSupported === undefined
            ? {}
            : { btwInjectSupported: options.btwInjectSupported }),
          ...(options?.todoUpdatedSupported === undefined
            ? {}
            : { todoUpdatedSupported: options.todoUpdatedSupported }),
        },
  ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  const takeWrite = (type: string) =>
    Effect.gen(function* () {
      while (true) {
        const record = yield* Queue.take(writes);
        if (record.type === type) return record;
      }
    });
  const takeEvent = (type: string) =>
    Effect.gen(function* () {
      while (true) {
        const event = yield* Queue.take(connection.events);
        if (event.type === type) return event;
      }
    });
  return {
    connection,
    emit,
    takeWrite,
    takeEvent,
    records,
    setState: (next: PiRpcRecord) => {
      state = { ...state, ...next };
    },
  };
});

describe("OMP native wire normalization", () => {
  it.effect(
    "correlates prompt outcomes and waits for session settlement across a background wake",
    () =>
      Effect.gen(function* () {
        const fake = yield* harness();
        yield* fake.connection.request({ type: "get_state" });
        yield* fake.connection.send({ type: "prompt", message: "work" });
        const prompt = yield* fake.takeWrite("prompt");
        yield* fake.emit({ type: "response", command: "prompt", id: prompt.id, success: true });
        const ack = yield* fake.takeEvent("response");
        assert.isUndefined(ack.id);
        yield* fake.emit({ type: "agent_end", messages: [] });
        assert.equal((yield* fake.takeEvent("agent_end")).type, "agent_end");
        yield* fake.emit({
          type: "prompt_result",
          id: prompt.id,
          status: "error",
          error: { message: "native failure" },
          agentInvoked: true,
          sessionSettled: false,
        });
        yield* fake.emit({
          type: "prompt_result",
          id: "unowned",
          status: "error",
          error: { message: "wrong owner" },
          agentInvoked: true,
          sessionSettled: false,
        });
        yield* fake.emit({ type: "agent_start" });
        assert.equal((yield* fake.takeEvent("agent_start")).type, "agent_start");
        yield* fake.emit({
          type: "message_end",
          message: { role: "assistant", content: [], stopReason: "stop" },
        });
        expect(yield* fake.takeEvent("message_end")).toMatchObject({
          message: { stopReason: "stop" },
        });
        yield* fake.emit({ type: "session_settled" });
        const settlement: PiRpcRecord[] = [];
        while (true) {
          const event = yield* Queue.take(fake.connection.events);
          settlement.push(event);
          if (event.type === "agent_settled") break;
        }
        expect(settlement.filter((event) => event.type === "message_end")).toMatchObject([
          {
            message: { stopReason: "error", errorMessage: "native failure" },
          },
        ]);
        expect(settlement.at(-1)).toMatchObject({ type: "agent_settled", aborted: false });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves admission errors and native approval labels", () =>
    Effect.gen(function* () {
      const fake = yield* harness();
      yield* fake.connection.send({ type: "prompt", message: "rejected" });
      const prompt = yield* fake.takeWrite("prompt");
      yield* fake.emit({
        type: "response",
        command: "prompt",
        id: prompt.id,
        success: false,
        error: "Admission denied",
      });
      expect(yield* fake.takeEvent("response")).toMatchObject({
        success: false,
        error: "Admission denied",
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "approval-1",
        method: "select",
        title: "Approve write?",
        options: ["Approve Once", "Approve for Session", "Deny"],
      });
      expect(yield* fake.takeEvent("extension_ui_request")).toMatchObject({ method: "confirm" });
      yield* fake.connection.send({
        type: "extension_ui_response",
        id: "approval-1",
        confirmed: true,
      });
      expect(yield* fake.takeWrite("extension_ui_response")).toMatchObject({
        value: "Approve Once",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "withdraws queued input atomically and retains native commands, models and thinking",
    () =>
      Effect.gen(function* () {
        const fake = yield* harness();
        yield* fake.connection.send({
          type: "prompt",
          message: "withdrawn",
          streamingBehavior: "steer",
        });
        const queued = yield* fake.takeWrite("prompt");
        yield* fake.emit({
          type: "queue_update",
          steering: ["withdrawn"],
          followUp: [],
          liveSteered: 0,
        });
        yield* fake.emit({ type: "response", command: "prompt", id: queued.id, success: true });
        expect(yield* fake.takeEvent("response")).toMatchObject({
          data: { disposition: "queued" },
        });
        assert.deepEqual(yield* fake.connection.request({ type: "clear_queue" }), {
          steering: ["withdrawn"],
          followUp: [],
        });
        yield* fake.connection.send({ type: "abort" });
        assert.equal(
          (yield* fake.takeWrite("abort_and_restore_queue")).type,
          "abort_and_restore_queue",
        );
        expect(yield* fake.connection.request({ type: "get_commands" })).toEqual({
          commands: [{ name: "native-command" }],
        });
        expect(
          yield* fake.connection.request({
            type: "set_model",
            provider: "native",
            modelId: "exact/id",
          }),
        ).toEqual({ provider: "native", id: "exact/id", contextWindow: 200000 });
        expect(yield* fake.connection.request({ type: "get_available_thinking_levels" })).toEqual({
          levels: ["off", "high"],
        });
        assert.deepEqual(
          fake.records
            .filter((record) =>
              ["clear_queue", "abort", "abort_and_restore_queue"].includes(String(record.type)),
            )
            .map((record) => record.type),
          ["abort_and_restore_queue"],
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "uses conservative idle fields and refreshes native todos on settlement and session switch",
    () =>
      Effect.gen(function* () {
        const fake = yield* harness();
        fake.setState({ queuedMessageCount: 2, hasPendingAsyncWork: true, isSettled: false });
        expect(yield* fake.connection.request({ type: "get_state" })).toMatchObject({
          pendingMessageCount: 3,
        });
        fake.setState({
          queuedMessageCount: 0,
          hasPendingAsyncWork: false,
          isSettled: true,
          todoPhases: [
            { name: "Native", tasks: [{ content: "Eval todo", status: "in_progress" }] },
          ],
        });
        yield* fake.emit({ type: "session_settled" });
        const update = yield* fake.takeEvent("extension_event");
        expect(ompTodoSnapshot(update.data)?.steps).toMatchObject([
          { text: "Native: Eval todo", status: "running" },
        ]);
        const old = yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.todo",
          data: { nativeThreadId: "/parent-1" },
        });
        fake.setState({ sessionId: "parent-2", sessionFile: "/parent-2", todoPhases: [] });
        yield* fake.connection.request({ type: "switch_session", sessionPath: "/parent-2" });
        const next = yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.todo",
          data: { nativeThreadId: "/parent-2" },
        });
        assert.notEqual(ompRecord(old).generation, ompRecord(next).generation);
        assert.isUndefined(
          yield* fake.connection.request({
            type: "extension_request",
            name: "cox.omp.todo",
            data: { nativeThreadId: "/parent-1" },
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "refreshes native todos on todo_updated and keeps the settlement fallback for older versions",
    () =>
      Effect.gen(function* () {
        const fake = yield* harness();
        yield* fake.connection.request({ type: "get_state" });
        fake.setState({
          todoPhases: [
            { name: "Eval", tasks: [{ content: "Outside tool", status: "in_progress" }] },
          ],
        });
        yield* fake.emit({
          type: "todo_updated",
          phases: [{ name: "Eval", tasks: [{ content: "Outside tool", status: "in_progress" }] }],
        });
        const update = yield* fake.takeEvent("extension_event");
        expect(update.name).toBe("cox.omp.todo.updated");
        expect(ompTodoSnapshot(update.data)?.steps).toMatchObject([
          { text: "Eval: Outside tool", status: "running" },
        ]);
        fake.setState({
          todoPhases: [{ name: "Fallback", tasks: [{ content: "Settled", status: "completed" }] }],
        });
        yield* fake.emit({ type: "session_settled" });
        const fallback = yield* fake.takeEvent("extension_event");
        expect(fallback.name).toBe("cox.omp.todo.updated");
        expect(ompTodoSnapshot(fallback.data)?.steps).toMatchObject([
          { text: "Fallback: Settled", status: "completed" },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores todo_updated when the version gate is off and refreshes on settlement", () =>
    Effect.gen(function* () {
      const fake = yield* harness({ todoUpdatedSupported: Effect.succeed(false) });
      yield* fake.connection.request({ type: "get_state" });
      fake.setState({
        todoPhases: [{ name: "Old", tasks: [{ content: "Fallback", status: "pending" }] }],
      });
      yield* fake.emit({
        type: "todo_updated",
        phases: [{ name: "Old", tasks: [{ content: "Fallback", status: "pending" }] }],
      });
      expect(yield* fake.takeEvent("todo_updated")).toMatchObject({ type: "todo_updated" });
      yield* fake.emit({ type: "session_settled" });
      const fallback = yield* fake.takeEvent("extension_event");
      expect(ompTodoSnapshot(fallback.data)?.steps).toMatchObject([
        { text: "Old: Fallback", status: "pending" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("routes a negotiated chunked response to its pending native request", () =>
    Effect.gen(function* () {
      const fake = yield* harness();
      expect(yield* fake.connection.request({ type: "get_messages" })).toEqual({
        text: "native".repeat(200_000),
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps request prompt ownership when its abort result precedes admission acknowledgement",
    () =>
      Effect.gen(function* () {
        const fake = yield* harness();
        yield* fake.connection.request({ type: "get_state" });
        const requesting = yield* fake.connection
          .request({ type: "prompt", message: "cancelled" })
          .pipe(Effect.forkChild);
        const prompt = yield* fake.takeWrite("prompt");
        yield* fake.emit({
          type: "prompt_result",
          id: prompt.id,
          status: "aborted",
          agentInvoked: true,
          sessionSettled: true,
        });
        yield* fake.emit({
          type: "response",
          id: prompt.id,
          command: "prompt",
          success: true,
          data: { agentInvoked: true },
        });
        expect(yield* Fiber.join(requesting)).toEqual({ agentInvoked: true });
        yield* fake.emit({ type: "session_settled" });
        expect(yield* fake.takeEvent("agent_settled")).toMatchObject({ aborted: true });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails the normalized event stream on malformed native chunks", () =>
    Effect.gen(function* () {
      const fake = yield* harness();
      yield* fake.emit({
        type: "rpc_chunk",
        chunkId: "invalid",
        index: 1,
        count: 5,
        byteLength: 1048576,
        data: "YQ==",
      });
      const error = yield* fake.takeEvent("never").pipe(Effect.flip);
      assert.equal(error._tag, "PiRpcError");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("OMP native subagent console and handoff", () => {
  it.effect("inspects completed children without enabling controls after OMP prunes them", () =>
    Effect.gen(function* () {
      const child = { id: "worker", agent: "worker", sessionFile: "/worker" };
      const fake = yield* harness({
        respond: (record) => {
          if (record.type !== "get_subagent_messages") return undefined;
          return {
            data: {
              sessionFile: child.sessionFile,
              reset: false,
              fromByte: record.fromByte,
              nextByte: 10,
              messages:
                record.fromByte === 0
                  ? [{ role: "assistant", content: "done", usage: { totalTokens: 12, output: 0 } }]
                  : [],
            },
          };
        },
      });
      for (const status of ["started", "completed"]) {
        yield* fake.emit({ type: "subagent_lifecycle", payload: { ...child, status } });
        yield* fake.takeEvent("t3.native_subagents");
      }
      const request = {
        type: "extension_request",
        name: "cox.omp.task-console",
        data: { nativeThreadId: "/parent-1", taskId: child.id, action: "inspect" },
      };
      expect(yield* fake.connection.request(request)).toMatchObject({
        canSend: false,
        canStop: false,
        totalTokens: 12,
        outputTokens: 0,
        transcript: { entries: [{ kind: "assistant", text: "done" }] },
      });
      const stopped = yield* Effect.exit(
        fake.connection.request({ ...request, data: { ...request.data, action: "stop" } }),
      );
      expect(stopped._tag).toBe("Failure");
      expect(fake.records.some((record) => record.type === "cancel_subagent")).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("inspects a listed subagent and pages its bounded transcript", () =>
    Effect.gen(function* () {
      const pageRequests: PiRpcRecord[] = [];
      const pageMessages = (start: number, count: number) =>
        Array.from({ length: count }, (_, offset) => {
          const index = start + offset;
          return index % 2 === 0
            ? {
                role: "assistant",
                content: [{ type: "text", text: `line ${index}` }],
              }
            : {
                role: "toolResult",
                toolName: "Read",
                content: `tool ${index}`,
              };
        });
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_subagents")
            return {
              data: {
                subagents: [
                  {
                    id: "child-1",
                    agent: "worker",
                    status: "running",
                    sessionFile: "/child-1",
                  },
                ],
              },
            };
          if (record.type === "get_subagent_messages") {
            pageRequests.push(record);
            const fromByte = typeof record.fromByte === "number" ? record.fromByte : 0;
            return {
              data:
                fromByte === 0
                  ? {
                      sessionFile: "/child-1",
                      fromByte,
                      nextByte: 300,
                      reset: false,
                      messages: pageMessages(0, 120),
                    }
                  : fromByte === 300
                    ? {
                        sessionFile: "/child-1",
                        fromByte,
                        nextByte: 600,
                        reset: false,
                        messages: pageMessages(120, 120),
                      }
                    : {
                        sessionFile: "/child-1",
                        fromByte,
                        nextByte: fromByte,
                        reset: false,
                        messages: [],
                      },
            };
          }
          return undefined;
        },
      });
      const first = ompRecord(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.task-console",
          data: {
            nativeThreadId: "/parent-1",
            taskId: "child-1",
            action: "inspect",
            requestedAt: 1,
          },
        }),
      );
      expect(first).toMatchObject({ canSend: true, canStop: true, transcriptNextByte: 300 });
      expect(ompRecord(first.transcript)).toMatchObject({ truncated: true });
      expect(ompRecord(first.transcript).entries).toHaveLength(120);
      const second = ompRecord(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.task-console",
          data: {
            nativeThreadId: "/parent-1",
            taskId: "child-1",
            action: "inspect",
            requestedAt: 1,
            transcriptFromByte: 300,
          },
        }),
      );
      expect(second.transcriptNextByte).toBeUndefined();
      const secondEntries = ompRecord(second.transcript).entries;
      expect(secondEntries).toHaveLength(120);
      expect(secondEntries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ index: 0, kind: "assistant", text: "line 120" }),
          expect.objectContaining({ index: 119, kind: "tool", text: "tool 239" }),
        ]),
      );
      expect(ompRecord(second.transcript).truncated).toBe(false);
      expect(pageRequests.map((record) => record.fromByte)).toEqual([0, 300, 300, 600]);
      expect(fake.records.filter((record) => record.type === "get_subagents")).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("steers and cancels a listed running subagent", () =>
    Effect.gen(function* () {
      const actions: PiRpcRecord[] = [];
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_subagents")
            return {
              data: {
                subagents: [
                  {
                    id: "child-1",
                    agent: "worker",
                    status: "running",
                    sessionFile: "/child-1",
                  },
                ],
              },
            };
          if (record.type === "steer_subagent" || record.type === "cancel_subagent") {
            actions.push(record);
            return { data: record.type === "cancel_subagent" ? { cancelled: true } : {} };
          }
          return undefined;
        },
      });
      const sent = yield* fake.connection.request({
        type: "extension_request",
        name: "cox.omp.task-console",
        data: {
          nativeThreadId: "/parent-1",
          taskId: "child-1",
          action: "send",
          requestedAt: 1,
          message: "check cache",
        },
      });
      expect(sent).toMatchObject({ canSend: true, canStop: true });
      const stopped = yield* fake.connection.request({
        type: "extension_request",
        name: "cox.omp.task-console",
        data: {
          nativeThreadId: "/parent-1",
          taskId: "child-1",
          action: "stop",
          requestedAt: 1,
        },
      });
      expect(stopped).toMatchObject({ canSend: false, canStop: false });
      expect(actions).toMatchObject([
        { type: "steer_subagent", subagentId: "child-1", message: "check cache" },
        { type: "cancel_subagent", subagentId: "child-1" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses subagent actions when the same task id was reused after the request", () =>
    Effect.gen(function* () {
      const actions: PiRpcRecord[] = [];
      const child = {
        id: "reused-worker",
        agent: "worker",
        status: "running",
      };
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_subagents") return { data: { subagents: [child] } };
          if (record.type === "steer_subagent" || record.type === "cancel_subagent") {
            actions.push(record);
            return { data: record.type === "cancel_subagent" ? { cancelled: true } : {} };
          }
          return undefined;
        },
      });
      yield* TestClock.setTime(1_000);
      yield* fake.emit({ type: "subagent_lifecycle", payload: { ...child, status: "started" } });
      yield* fake.takeEvent("t3.native_subagents");
      yield* TestClock.setTime(2_000);
      yield* fake.emit({ type: "subagent_lifecycle", payload: { ...child, status: "started" } });
      yield* fake.takeEvent("t3.native_subagents");
      const request = (action: "inspect" | "send" | "stop", requestedAt: number) => ({
        type: "extension_request",
        name: "cox.omp.task-console",
        data: {
          nativeThreadId: "/parent-1",
          taskId: child.id,
          action,
          requestedAt,
          ...(action === "send" ? { message: "stale steer" } : {}),
        },
      });
      const staleInspect = ompRecord(yield* fake.connection.request(request("inspect", 1_500)));
      expect(staleInspect).toMatchObject({ canSend: false, canStop: false });
      for (const action of ["send", "stop"] as const) {
        const failed = yield* Effect.exit(fake.connection.request(request(action, 1_500)));
        expect(failed._tag).toBe("Failure");
      }
      expect(actions).toEqual([]);
      const currentSend = yield* fake.connection.request(request("send", 2_000));
      expect(currentSend).toMatchObject({ canSend: true, canStop: true });
      const currentStop = yield* fake.connection.request(request("stop", 2_000));
      expect(currentStop).toMatchObject({ canSend: false, canStop: false });
      expect(actions).toMatchObject([
        { type: "steer_subagent", subagentId: child.id, message: "stale steer" },
        { type: "cancel_subagent", subagentId: child.id },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses console actions for a subagent missing from the session roster", () =>
    Effect.gen(function* () {
      const fake = yield* harness({
        respond: (record) =>
          record.type === "get_subagents" ? { data: { subagents: [] } } : undefined,
      });
      const result = yield* fake.connection
        .request({
          type: "extension_request",
          name: "cox.omp.task-console",
          data: {
            nativeThreadId: "/parent-1",
            taskId: "gone",
            action: "send",
            requestedAt: 1,
            message: "hello",
          },
        })
        .pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "PiRpcError",
          detail: expect.stringContaining("no longer listed"),
        },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("generates a model handoff and saves a local brief when the version supports it", () =>
    Effect.gen(function* () {
      const handoffs: PiRpcRecord[] = [];
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_available_commands")
            return {
              data: {
                commands: [
                  {
                    name: "handoff",
                    description:
                      "Compact with a handoff summary, or export a model-free continuation brief with --local",
                  },
                ],
              },
            };
          if (record.type === "handoff") {
            handoffs.push(record);
            return {
              data: record.local === true ? { savedPath: "/tmp/handoff.json" } : null,
            };
          }
          return undefined;
        },
      });
      const model = yield* fake.connection.request({
        type: "extension_request",
        name: "cox.omp.handoff",
        data: { nativeThreadId: "/parent-1", customInstructions: "Focus on tests" },
      });
      expect(model).toEqual({});
      const local = yield* fake.connection.request({
        type: "extension_request",
        name: "cox.omp.handoff",
        data: { nativeThreadId: "/parent-1", local: true },
      });
      expect(local).toEqual({ savedPath: "/tmp/handoff.json" });
      expect(
        handoffs.map(({ type, local: isLocal, customInstructions }) => ({
          type,
          local: isLocal,
          customInstructions,
        })),
      ).toEqual([
        { type: "handoff", local: undefined, customInstructions: "Focus on tests" },
        { type: "handoff", local: true, customInstructions: undefined },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("handles native side questions and forwards their frames", () =>
    Effect.gen(function* () {
      const record = {
        id: "btw-1",
        leafId: "/parent-1",
        question: "Why?",
        answer: "",
        status: "running",
        createdAt: 1,
        updatedAt: 1,
      };
      const fake = yield* harness({
        btwInjectSupported: Effect.succeed(true),
        respond: (request) => {
          if (request.type === "btw")
            return { data: { record: { ...record, question: request.question } } };
          if (request.type === "btw_cancel") return { data: { cancelled: true } };
          if (request.type === "get_btw_history")
            return {
              data: {
                records: [
                  {
                    ...record,
                    answer: "Because <inject>Do the thing</inject>",
                    status: "complete",
                    updatedAt: 2,
                  },
                ],
              },
            };
          return undefined;
        },
      });
      const asked = ompRecord(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.btw",
          data: { action: "ask", question: "Why?", inject: true },
        }),
      );
      expect(ompRecord(asked.record)).toMatchObject({ id: "btw-1", question: "Why?" });
      expect(yield* fake.takeWrite("btw")).toMatchObject({
        type: "btw",
        question: "Why?",
        inject: true,
      });
      expect(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.btw",
          data: { action: "cancel", recordId: "btw-1" },
        }),
      ).toEqual({ cancelled: true });
      expect(yield* fake.takeWrite("btw_cancel")).toMatchObject({
        type: "btw_cancel",
        recordId: "btw-1",
      });
      expect(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.btw",
          data: { action: "history" },
        }),
      ).toEqual({
        records: [
          {
            ...record,
            answer: "Because <inject>Do the thing</inject>",
            status: "complete",
            updatedAt: 2,
            inject: "Do the thing",
          },
        ],
      });
      yield* fake.emit({
        type: "btw_record",
        record: { ...record, answer: "Done", status: "complete", updatedAt: 3 },
        inject: "Ship it",
      });
      expect(yield* fake.takeEvent("extension_event")).toMatchObject({
        type: "extension_event",
        name: "cox.omp.btw.updated",
        data: {
          type: "btw_record",
          record: { id: "btw-1", inject: "Ship it" },
          inject: "Ship it",
        },
      });
      yield* fake.emit({ type: "btw_delta", recordId: "btw-1", delta: " more" });
      expect(yield* fake.takeEvent("extension_event")).toMatchObject({
        type: "extension_event",
        name: "cox.omp.btw.updated",
        data: { type: "btw_delta", recordId: "btw-1", delta: " more" },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("omits inject for OMP versions before 19.8.6", () =>
    Effect.gen(function* () {
      const fake = yield* harness({
        btwInjectSupported: Effect.succeed(false),
        respond: (request) =>
          request.type === "btw"
            ? {
                data: {
                  record: {
                    id: "btw-1",
                    leafId: "/parent-1",
                    question: request.question,
                    answer: "",
                    status: "running",
                    createdAt: 1,
                    updatedAt: 1,
                  },
                },
              }
            : request.type === "get_btw_history"
              ? {
                  data: {
                    records: [
                      {
                        id: "btw-1",
                        leafId: "/parent-1",
                        question: "Why?",
                        answer: "Because <inject>Do the thing</inject>",
                        status: "complete",
                        createdAt: 1,
                        updatedAt: 2,
                      },
                    ],
                  },
                }
              : undefined,
      });
      yield* fake.connection.request({
        type: "extension_request",
        name: "cox.omp.btw",
        data: { action: "ask", question: "Why?", inject: true },
      });
      const written = yield* fake.takeWrite("btw");
      expect(written).toMatchObject({ type: "btw", question: "Why?" });
      expect("inject" in written).toBe(false);
      const history = ompRecord(
        yield* fake.connection.request({
          type: "extension_request",
          name: "cox.omp.btw",
          data: { action: "history" },
        }),
      );
      expect(Array.isArray(history.records) && history.records[0]).not.toHaveProperty("inject");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a local handoff brief on versions without local handoff support", () =>
    Effect.gen(function* () {
      const handoffs: PiRpcRecord[] = [];
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_available_commands")
            return {
              data: {
                commands: [
                  {
                    name: "handoff",
                    description:
                      "Summarize the session into a handoff document and compact in place",
                  },
                ],
              },
            };
          if (record.type === "handoff") {
            handoffs.push(record);
            return { data: null };
          }
          return undefined;
        },
      });
      const result = yield* fake.connection
        .request({
          type: "extension_request",
          name: "cox.omp.handoff",
          data: { nativeThreadId: "/parent-1", local: true },
        })
        .pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "PiRpcError",
          detail: expect.stringContaining("cannot save a local handoff brief"),
        },
      });
      expect(handoffs).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a null local handoff result as nothing to hand off", () =>
    Effect.gen(function* () {
      const fake = yield* harness({
        respond: (record) => {
          if (record.type === "get_available_commands")
            return {
              data: {
                commands: [
                  {
                    name: "handoff",
                    description:
                      "Compact with a handoff summary, or export a model-free continuation brief with --local",
                  },
                ],
              },
            };
          if (record.type === "handoff") return { data: null };
          return undefined;
        },
      });
      const result = yield* fake.connection
        .request({
          type: "extension_request",
          name: "cox.omp.handoff",
          data: { nativeThreadId: "/parent-1", local: true },
        })
        .pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "PiRpcError", detail: "Nothing to hand off yet." },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("OMP control commands and typed prompt guards", () => {
  it("classifies guarded typed slash commands", () => {
    expect(ompTypedPromptRefusal("/loop --while 'bun test'")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop --until=check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop 5 --until 'bun test'")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop 10m --while=check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop:--until check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop\t10M  --WHILE=check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop 5 SECONDS --until check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/LOOP --until check")).toContain("loop controls");
    expect(ompTypedPromptRefusal("/loop off")).toBeUndefined();
    expect(ompTypedPromptRefusal("/loop OFF")).toBeUndefined();
    expect(ompTypedPromptRefusal("/loop")).toBeUndefined();
    expect(ompTypedPromptRefusal("/loop 5 fix --until flag")).toBeUndefined();
    expect(ompTypedPromptRefusal("/text-tools on")).toContain("text tools controls");
    expect(ompTypedPromptRefusal("/text-tools off")).toContain("text tools controls");
    expect(ompTypedPromptRefusal("/text-tools reset")).toContain("text tools controls");
    expect(ompTypedPromptRefusal("/text-tools:ON")).toContain("text tools controls");
    expect(ompTypedPromptRefusal("/TEXT-TOOLS\treset")).toContain("text tools controls");
    expect(ompTypedPromptRefusal("/text-tools status")).toBeUndefined();
    expect(ompTypedPromptRefusal("hello /loop --until x")).toBeUndefined();
  });

  it.effect("blocks raw shell loop conditions and text-tool changes", () =>
    Effect.gen(function* () {
      const fake = yield* harness();
      for (const message of [
        "/loop 5 --until 'bun test'",
        "/loop --while check",
        "/text-tools on",
      ]) {
        const result = yield* fake.connection.send({ type: "prompt", message }).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "PiRpcError",
            operation: "prompt",
            detail: expect.stringContaining("controls"),
          },
        });
      }
      yield* fake.connection.send({ type: "prompt", message: "/loop off" });
      expect((yield* fake.takeWrite("prompt")).message).toBe("/loop off");
      yield* fake.connection.send({ type: "prompt", message: "/text-tools status" });
      expect((yield* fake.takeWrite("prompt")).message).toBe("/text-tools status");
      expect(
        fake.records.filter((record) => record.type === "prompt").map((record) => record.message),
      ).toEqual(["/loop off", "/text-tools status"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("blocks raw guarded commands even in full access", () =>
    Effect.gen(function* () {
      const fake = yield* harness({
        env: { COX_OMP_APPROVAL_MODE: "yolo" },
        args: ["--yolo"],
      });
      for (const message of ["/loop --while check", "/text-tools on"]) {
        const result = yield* fake.connection.send({ type: "prompt", message }).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "PiRpcError",
            operation: "prompt",
            detail: expect.stringContaining("controls"),
          },
        });
      }
      yield* fake.connection.send({ type: "prompt", message: "/loop off" });
      expect((yield* fake.takeWrite("prompt")).message).toBe("/loop off");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "routes a private text-tools status command without bleeding frames into the main turn",
    () =>
      Effect.gen(function* () {
        const state = {
          sessionId: "parent-1",
          sessionFile: "/parent-1",
          isStreaming: false,
          isCompacting: false,
          queuedMessageCount: 0,
          hasPendingAsyncWork: false,
          isSettled: true,
          todoPhases: [],
          queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
          loop: null,
          model: { provider: "native", id: "model-1" },
        };
        const fake = yield* harness({
          respond: (record) => {
            if (record.type === "get_state") return { data: state };
            if (record.type === "get_available_commands")
              return { data: { commands: [{ name: "text-tools" }] } };
            return undefined;
          },
        });
        const ready = yield* Queue.take(fake.connection.events);
        expect(ready.type).toBe("ready");
        const pending = yield* fake.connection
          .request({
            type: "extension_request",
            name: "cox.omp.control",
            data: {
              nativeThreadId: "/parent-1",
              action: { type: "textTools", op: "status", expectedModel: "native/model-1" },
            },
          })
          .pipe(Effect.forkChild);
        const prompt = yield* fake.takeWrite("prompt");
        expect(prompt).toMatchObject({ type: "prompt", message: "/text-tools status" });
        yield* fake.emit({ type: "command_output", text: "Text tools: off" });
        yield* fake.emit({
          type: "response",
          id: prompt.id,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        });
        const result = ompRecord(yield* Fiber.join(pending));
        expect(result).toMatchObject({
          textToolsModel: "native/model-1",
          textToolsStatus: "Text tools: off",
        });
        yield* fake.emit({ type: "agent_end", messages: [] });
        const next = yield* Queue.take(fake.connection.events);
        expect(next.type).toBe("agent_end");
        expect(yield* Queue.size(fake.connection.events)).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  const makeTransport = Effect.fnUntraced(function* (managedPrompts?: () => ReadonlySet<string>) {
    const sent = yield* Queue.unbounded<PiRpcRecord>();
    const transport = makeOmpControlCommand({
      send: (record) => Queue.offer(sent, record).pipe(Effect.asVoid),
      ...(managedPrompts === undefined ? {} : { managedPrompts }),
    });
    return { transport, sent };
  });

  it.effect("resolves a local builtin from its correlated response without prompt_result", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const running = yield* fake.transport
        .command("/text-tools status", 5_000)
        .pipe(Effect.forkChild);
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt).toMatchObject({ type: "prompt", message: "/text-tools status" });
      const id = String(prompt.id);
      expect(fake.transport.observe({ type: "command_output", text: "Text tools: off" })).toBe(
        true,
      );
      expect(
        fake.transport.observe({
          type: "response",
          id,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(yield* Fiber.join(running)).toBe("Text tools: off");
      expect(
        fake.transport.observe({
          type: "prompt_result",
          id,
          status: "completed",
          agentInvoked: false,
          sessionSettled: false,
        }),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for prompt_result on agent turns and fails closed on command rejection", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const waiting = yield* fake.transport
        .command("/loop 2", 5_000)
        .pipe(Effect.flip, Effect.forkChild);
      const first = yield* Queue.take(fake.sent);
      const firstId = String(first.id);
      expect(
        fake.transport.observe({
          type: "response",
          id: firstId,
          command: "prompt",
          success: true,
          data: { agentInvoked: true },
        }),
      ).toBe(true);
      expect(
        fake.transport.observe({
          type: "prompt_result",
          id: firstId,
          status: "error",
          error: { message: "turn failed" },
          agentInvoked: true,
          sessionSettled: false,
        }),
      ).toBe(true);
      expect(yield* Fiber.join(waiting)).toMatchObject({
        _tag: "PiRpcError",
        operation: "omp-command",
        detail: "turn failed",
      });
      const rejected = yield* fake.transport
        .command("/loop off", 5_000)
        .pipe(Effect.flip, Effect.forkChild);
      const second = yield* Queue.take(fake.sent);
      expect(
        fake.transport.observe({
          type: "response",
          id: String(second.id),
          command: "prompt",
          success: false,
          error: "not supported",
        }),
      ).toBe(true);
      expect(yield* Fiber.join(rejected)).toMatchObject({
        _tag: "PiRpcError",
        operation: "omp-command",
        detail: "not supported",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("fails closed on prompt_result before response and on reset", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const aborted = yield* fake.transport
        .command("/loop off", 5_000)
        .pipe(Effect.flip, Effect.forkChild);
      const first = yield* Queue.take(fake.sent);
      const firstId = String(first.id);
      expect(
        fake.transport.observe({
          type: "prompt_result",
          id: firstId,
          status: "aborted",
          agentInvoked: true,
          sessionSettled: true,
        }),
      ).toBe(true);
      expect(yield* Fiber.join(aborted)).toMatchObject({
        _tag: "PiRpcError",
        operation: "omp-command",
        detail: "Oh My Pi aborted the command.",
      });
      expect(
        fake.transport.observe({ type: "response", id: firstId, command: "prompt", success: true }),
      ).toBe(true);
      const reset = yield* fake.transport
        .command("/loop off", 5_000)
        .pipe(Effect.flip, Effect.forkChild);
      const second = yield* Queue.take(fake.sent);
      fake.transport.reset();
      expect(yield* Fiber.join(reset)).toMatchObject({
        _tag: "PiRpcError",
        operation: "omp-command",
        detail: "The Oh My Pi session changed.",
      });
      expect(fake.transport.observe({ type: "command_output", text: "late reset output" })).toBe(
        false,
      );
      expect(
        fake.transport.observe({
          type: "response",
          id: String(second.id),
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("times out without waiting for session_settled", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const running = yield* fake.transport
        .command("/loop off", 250)
        .pipe(Effect.flip, Effect.forkChild);
      const prompt = yield* Queue.take(fake.sent);
      const id = String(prompt.id);
      yield* TestClock.adjust(Duration.millis(250));
      expect(yield* Fiber.join(running)).toMatchObject({
        _tag: "PiRpcTimeoutError",
        operation: "omp-command",
        timeoutMs: 250,
      });
      expect(fake.transport.observe({ type: "command_output", text: "late output" })).toBe(false);
      expect(
        fake.transport.observe({
          type: "response",
          id,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(fake.transport.observe({ type: "command_output", text: "main output" })).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("does not capture output across reset or a late response", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const first = yield* fake.transport
        .command("/loop off", 5_000)
        .pipe(Effect.flip, Effect.forkChild);
      const firstPrompt = yield* Queue.take(fake.sent);
      const firstId = String(firstPrompt.id);
      fake.transport.reset();
      expect(yield* Fiber.join(first)).toMatchObject({
        _tag: "PiRpcError",
        operation: "omp-command",
        detail: "The Oh My Pi session changed.",
      });
      expect(fake.transport.observe({ type: "command_output", text: "old output" })).toBe(false);
      const second = yield* fake.transport
        .command("/text-tools status", 5_000)
        .pipe(Effect.forkChild);
      const secondPrompt = yield* Queue.take(fake.sent);
      const secondId = String(secondPrompt.id);
      expect(fake.transport.observe({ type: "command_output", text: "old turn output" })).toBe(
        true,
      );
      expect(
        fake.transport.observe({
          type: "response",
          id: firstId,
          command: "prompt",
          success: true,
          data: { agentInvoked: true },
        }),
      ).toBe(true);
      expect(fake.transport.observe({ type: "command_output", text: "still old" })).toBe(true);
      expect(
        fake.transport.observe({
          type: "prompt_result",
          id: firstId,
          status: "completed",
          agentInvoked: true,
          sessionSettled: true,
        }),
      ).toBe(true);
      expect(fake.transport.observe({ type: "command_output", text: "new output" })).toBe(true);
      expect(
        fake.transport.observe({
          type: "response",
          id: secondId,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(yield* Fiber.join(second)).toBe("new output");
    }).pipe(Effect.scoped),
  );

  it.effect("holds capture after a timed-out agent command until prompt_result", () =>
    Effect.gen(function* () {
      const fake = yield* makeTransport();
      const timed = yield* fake.transport
        .command("/loop 2", 250)
        .pipe(Effect.flip, Effect.forkChild);
      const firstPrompt = yield* Queue.take(fake.sent);
      const firstId = String(firstPrompt.id);
      expect(
        fake.transport.observe({
          type: "response",
          id: firstId,
          command: "prompt",
          success: true,
          data: { agentInvoked: true },
        }),
      ).toBe(true);
      yield* TestClock.adjust(Duration.millis(250));
      expect(yield* Fiber.join(timed)).toMatchObject({
        _tag: "PiRpcTimeoutError",
        timeoutMs: 250,
      });
      const second = yield* fake.transport
        .command("/text-tools status", 5_000)
        .pipe(Effect.forkChild);
      const secondPrompt = yield* Queue.take(fake.sent);
      const secondId = String(secondPrompt.id);
      expect(fake.transport.observe({ type: "command_output", text: "loop output" })).toBe(true);
      expect(
        fake.transport.observe({
          type: "prompt_result",
          id: firstId,
          status: "completed",
          agentInvoked: true,
          sessionSettled: true,
        }),
      ).toBe(true);
      expect(fake.transport.observe({ type: "command_output", text: "Text tools: off" })).toBe(
        true,
      );
      expect(
        fake.transport.observe({
          type: "response",
          id: secondId,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(yield* Fiber.join(second)).toBe("Text tools: off");
    }).pipe(Effect.scoped),
  );

  it.effect("does not let a timed-out command suppress a later managed prompt reply", () =>
    Effect.gen(function* () {
      let managed = new Set<string>();
      const fake = yield* makeTransport(() => managed);
      const running = yield* fake.transport
        .command("/loop off", 250)
        .pipe(Effect.flip, Effect.forkChild);
      const prompt = yield* Queue.take(fake.sent);
      yield* TestClock.adjust(Duration.millis(250));
      expect(yield* Fiber.join(running)).toMatchObject({ _tag: "PiRpcTimeoutError" });
      managed = new Set(["cox-omp-main"]);
      expect(fake.transport.observe({ type: "command_output", text: "main reply" })).toBe(false);
      const next = yield* fake.transport
        .command("/text-tools status", 5_000)
        .pipe(Effect.forkChild);
      const nextPrompt = yield* Queue.take(fake.sent);
      expect(fake.transport.observe({ type: "command_output", text: "main turn output" })).toBe(
        false,
      );
      managed = new Set();
      expect(
        fake.transport.observe({
          type: "response",
          id: String(prompt.id),
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(fake.transport.observe({ type: "command_output", text: "Text tools: on" })).toBe(true);
      expect(
        fake.transport.observe({
          type: "response",
          id: String(nextPrompt.id),
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(yield* Fiber.join(next)).toBe("Text tools: on");
    }).pipe(Effect.scoped),
  );

  it.effect("captures only command_output that belongs to the private command", () =>
    Effect.gen(function* () {
      let managed = new Set<string>(["cox-omp-7"]);
      const fake = yield* makeTransport(() => managed);
      const running = yield* fake.transport
        .command("/text-tools status", 5_000)
        .pipe(Effect.forkChild);
      const prompt = yield* Queue.take(fake.sent);
      const id = String(prompt.id);
      expect(fake.transport.observe({ type: "command_output", text: "other turn" })).toBe(false);
      managed = new Set();
      expect(fake.transport.observe({ type: "command_output", text: "Text tools: on" })).toBe(true);
      expect(
        fake.transport.observe({
          type: "response",
          id,
          command: "prompt",
          success: true,
          data: { agentInvoked: false },
        }),
      ).toBe(true);
      expect(yield* Fiber.join(running)).toBe("Text tools: on");
      expect(fake.transport.observe({ type: "command_output", text: "late output" })).toBe(false);
    }).pipe(Effect.scoped),
  );
});
