import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { OmpAdapterDriver } from "@t3tools/provider-omp/server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { AgentScope, type AgentScopeShape } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { expect, it } from "vite-plus/test";
import * as Orchestrator from "./Orchestrator.ts";
import { layerFromAdaptersEffect } from "./ProviderAdapterRegistry.ts";
import { layerWithRegistry } from "./testkit/ProviderReplayHarness.ts";

type RpcRecord = Record<string, unknown>;

interface FixtureSubagent {
  readonly id: string;
  readonly agent: string;
  readonly status: "pending" | "running" | "completed" | "failed" | "aborted";
  readonly description?: string;
  readonly task?: string;
  readonly sessionFile?: string;
  readonly progress?: Record<string, unknown>;
}

const decodeRpcRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeRpcRecord = (record: unknown) =>
  new TextEncoder().encode(`${JSON.stringify(record)}\n`);

const makeOmpRpcFixture = Effect.fnUntraced(function* (input: { readonly sessionFile: string }) {
  const records: Array<RpcRecord> = [];
  const spawns: Array<{
    readonly args: ReadonlyArray<string>;
    readonly env: NodeJS.ProcessEnv;
  }> = [];
  const roster = new Map<string, FixtureSubagent>();
  const promptReceived = yield* Deferred.make<void>();
  const cancelled = yield* Deferred.make<string>();
  const spawned = yield* Deferred.make<Queue.Queue<Uint8Array>>();
  const models = [
    {
      provider: "fixture",
      id: "fixture",
      name: "Fixture",
      contextWindow: 32000,
      maxTokens: 1024,
      reasoning: false,
    },
    {
      provider: "fixture",
      id: "worker",
      name: "Worker",
      contextWindow: 32000,
      maxTokens: 1024,
      reasoning: false,
    },
    {
      provider: "fixture",
      id: "task",
      name: "Task",
      contextWindow: 32000,
      maxTokens: 1024,
      reasoning: false,
    },
  ];
  const state = {
    sessionId: "omp-stop-fixture-session",
    sessionFile: input.sessionFile,
    thinkingLevel: "off",
    isStreaming: false,
    isCompacting: false,
    queuedMessageCount: 0,
    pendingMessageCount: 0,
    hasPendingAsyncWork: false,
    isSettled: true,
    planModeEnabled: false,
    todoPhases: [],
    autoCompactionEnabled: false,
    fastModeEnabled: false,
    fastModeActive: false,
    fastModeSupported: false,
    extendedContextEnabled: false,
    advisorEnabled: false,
    advisors: [],
    model: { provider: "fixture", id: "fixture" },
  };
  const emitTo = (queue: Queue.Queue<Uint8Array>, record: unknown) =>
    Queue.offer(queue, encodeRpcRecord(record)).pipe(Effect.asVoid);
  const emit = (record: unknown) =>
    Deferred.await(spawned).pipe(Effect.flatMap((queue) => emitTo(queue, record)));
  const respond = (
    queue: Queue.Queue<Uint8Array>,
    id: unknown,
    command: string,
    data: unknown = {},
  ) => emitTo(queue, { type: "response", id, command, success: true, data });
  const handleRecord = (record: RpcRecord, queue: Queue.Queue<Uint8Array>) =>
    Effect.gen(function* () {
      records.push(record);
      const type = record.type;
      if (typeof type !== "string")
        return yield* Effect.die(new Error("OMP RPC record without a type"));
      const id = record.id;
      switch (type) {
        case "negotiate_protocol":
          if (record.protocolVersion !== 2)
            return yield* Effect.die(new Error("OMP fixture requires protocol v2"));
          yield* respond(queue, id, type, { protocolVersion: 2 });
          return;
        case "set_subagent_subscription":
          yield* respond(queue, id, type, {});
          return;
        case "get_state":
          yield* respond(queue, id, type, state);
          return;
        case "get_available_models":
          yield* respond(queue, id, type, { models });
          return;
        case "set_model": {
          const provider = record.provider;
          const modelId = record.modelId;
          if (typeof provider !== "string" || typeof modelId !== "string")
            return yield* Effect.die(new Error("Invalid OMP set_model request"));
          state.model = { provider, id: modelId };
          const model = models.find(
            (candidate) => candidate.provider === provider && candidate.id === modelId,
          );
          yield* respond(queue, id, type, model ?? { provider, id: modelId });
          return;
        }
        case "set_thinking_level": {
          if (typeof record.level !== "string")
            return yield* Effect.die(new Error("Invalid OMP set_thinking_level request"));
          state.thinkingLevel = record.level;
          yield* respond(queue, id, type, { level: record.level });
          return;
        }
        case "get_entries":
          yield* respond(queue, id, type, { entries: [], leafId: null });
          return;
        case "get_subagents":
          yield* respond(queue, id, type, { subagents: [...roster.values()] });
          return;
        case "get_subagent_messages": {
          const subagentId = record.subagentId;
          const agent = typeof subagentId === "string" ? roster.get(subagentId) : undefined;
          const sessionFile = agent?.sessionFile;
          if (sessionFile === undefined)
            return yield* Effect.die(new Error("Unexpected OMP subagent transcript request"));
          const fromByte = typeof record.fromByte === "number" ? record.fromByte : 0;
          yield* respond(queue, id, type, {
            sessionFile,
            fromByte,
            nextByte: fromByte,
            reset: false,
            entries: [],
            messages: [],
          });
          return;
        }
        case "set_session_name":
          yield* respond(queue, id, type, {});
          return;
        case "prompt":
          yield* respond(queue, id, type, { agentInvoked: true });
          yield* Deferred.succeed(promptReceived, undefined).pipe(Effect.ignore);
          return;
        case "cancel_subagent": {
          const subagentId = record.subagentId;
          if (typeof subagentId !== "string")
            return yield* Effect.die(new Error("Invalid OMP cancel_subagent request"));
          const agent = roster.get(subagentId);
          if (agent === undefined)
            return yield* Effect.die(new Error(`Unknown OMP subagent ${subagentId}`));
          roster.set(subagentId, { ...agent, status: "aborted" });
          yield* respond(queue, id, type, { cancelled: true });
          yield* emitTo(queue, {
            type: "subagent_lifecycle",
            payload: {
              id: agent.id,
              agent: agent.agent,
              status: "aborted",
              ...(agent.description === undefined ? {} : { description: agent.description }),
              ...(agent.task === undefined ? {} : { task: agent.task }),
              ...(agent.sessionFile === undefined ? {} : { sessionFile: agent.sessionFile }),
            },
          });
          yield* Deferred.succeed(cancelled, subagentId).pipe(Effect.ignore);
          return;
        }
        default:
          return yield* Effect.die(new Error(`Unexpected OMP RPC request type: ${type}`));
      }
    });
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (!ChildProcess.isStandardCommand(command))
        return yield* Effect.die(new Error("OMP must be spawned as a standard subprocess"));
      const args = command.args.map(String);
      if (args.includes("--version"))
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(999_999_999),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach(() => Effect.void),
          stdout: Stream.succeed(new TextEncoder().encode("omp 19.8.6\n")),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      if (spawns.length > 0)
        return yield* Effect.die(new Error("Unexpected second OMP subprocess spawn"));
      spawns.push({
        args,
        env: Object.fromEntries(
          Object.entries(command.options.env ?? {}).map(([name, value]) => [
            name,
            Redacted.isRedacted(value) ? Redacted.value(value) : value,
          ]),
        ),
      });
      const queue = yield* Queue.unbounded<Uint8Array>();
      yield* Deferred.succeed(spawned, queue).pipe(Effect.ignore);
      yield* emitTo(queue, {
        type: "ready",
        protocolVersion: 1,
        supportedProtocolVersions: [1, 2],
        maxFrameBytes: 1048576,
        maxReassembledFrameBytes: 67108864,
      });
      let buffer = "";
      const handleChunk = (chunk: Uint8Array) =>
        Effect.gen(function* () {
          buffer += new TextDecoder().decode(chunk);
          while (true) {
            const newline = buffer.indexOf("\n");
            if (newline < 0) return;
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line.length === 0) continue;
            yield* handleRecord(decodeRpcRecord(line), queue);
          }
        });
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach(handleChunk),
        stdout: Stream.fromQueue(queue),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const emitStarted = (subagent: {
    readonly id: string;
    readonly agent: string;
    readonly description: string;
    readonly task: string;
    readonly sessionFile: string;
  }) =>
    Effect.gen(function* () {
      roster.set(subagent.id, {
        id: subagent.id,
        agent: subagent.agent,
        status: "running",
        description: subagent.description,
        task: subagent.task,
        sessionFile: subagent.sessionFile,
      });
      yield* emit({
        type: "subagent_lifecycle",
        payload: { ...subagent, status: "started" },
      });
    });
  const emitProgress = (progress: {
    readonly id: string;
    readonly model: string;
    readonly thinkingLevel: string;
  }) =>
    Effect.gen(function* () {
      const agent = roster.get(progress.id);
      if (agent === undefined)
        return yield* Effect.die(new Error(`Unknown OMP subagent ${progress.id}`));
      const update = {
        id: progress.id,
        status: "running",
        resolvedModelIdentity: progress.model,
        resolvedThinkingLevel: progress.thinkingLevel,
        stage: `${progress.model} working`,
        tokens: 12,
      };
      roster.set(progress.id, { ...agent, progress: update });
      yield* emit({
        type: "subagent_progress",
        payload: {
          id: progress.id,
          agent: agent.agent,
          ...(agent.sessionFile === undefined ? {} : { sessionFile: agent.sessionFile }),
          progress: update,
        },
      });
    });
  return { spawner, records, spawns, promptReceived, cancelled, emitStarted, emitProgress };
});

it("subagent.stop cancels one live OMP leaf without stopping its sibling or parent", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omp-stop-" });
        const agentDir = path.join(temporary, "agent");
        const cacheDir = path.join(temporary, "cache");
        yield* fs.makeDirectory(agentDir, { recursive: true });
        yield* fs.makeDirectory(cacheDir, { recursive: true });
        const workspace = yield* checkpointWorkspace("omp-subagent-stop");
        const fixture = yield* makeOmpRpcFixture({
          sessionFile: path.join(temporary, "omp-stop-fixture.jsonl"),
        });
        const environment: NodeJS.ProcessEnv = {
          HOME: temporary,
          USERPROFILE: temporary,
          PATH: process.env.PATH,
          TMPDIR: temporary,
          XDG_CONFIG_HOME: temporary,
          XDG_CACHE_HOME: cacheDir,
          CI: "1",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
        };
        const instanceId = ProviderInstanceId.make("omp-fixture");
        const supervised: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
        }> = [];
        const agentScope: AgentScopeShape = {
          ...AgentScope.defaultValue(),
          wrap: (launch) =>
            Effect.sync(() => {
              supervised.push({ command: launch.command, args: [...launch.args] });
              return { command: launch.command, args: launch.args };
            }),
        };
        const adapterLayer = Layer.mergeAll(
          IdAllocator.layer,
          TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
          NodeServices.layer,
          Layer.succeed(HostProcess.Environment, environment),
          Layer.succeed(AgentScope, agentScope),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fixture.spawner),
        );
        const registry = layerFromAdaptersEffect(
          OmpAdapterDriver.create({
            instanceId,
            displayName: undefined,
            enabled: true,
            environment: [],
            config: {
              ...OmpAdapterDriver.defaultConfig(),
              binaryPath: "omp-fixture",
              agentDir,
              provider: "fixture",
              model: "fixture",
              roleModels: {
                default: "fixture/fixture",
                task: "fixture/worker",
              },
              agentModels: {
                worker: "fixture/worker",
              },
            },
          }).pipe(Effect.map((adapter) => [adapter])),
        ).pipe(Layer.provide(adapterLayer));
        const continuationRequests = ProviderContinuationRequests.layer;
        const layer = Layer.merge(
          layerWithRegistry({ name: "omp-subagent-stop" }, registry, { continuationRequests }),
          Layer.mergeAll(
            Layer.succeed(HostProcess.Environment, environment),
            Layer.succeed(AgentScope, agentScope),
          ),
        );
        yield* Effect.gen(function* () {
          const api = yield* Orchestrator.OrchestratorV2;
          const threadId = ThreadId.make("thread:omp-subagent-stop");
          const modelSelection = { instanceId, model: "fixture/fixture" };
          yield* api.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-omp-stop"),
            threadId,
            projectId: ProjectId.make("omp-stop-project"),
            title: "OMP stop fixture",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: workspace,
            createdBy: "user",
            creationSource: "web",
          });
          const seenLeaves = new Set<string>();
          const ready = yield* Deferred.make<void>();
          yield* api.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "subagent.updated" &&
                event.threadId === threadId &&
                event.payload.origin === "provider_native" &&
                event.payload.nativeTaskRef?.driver === "omp" &&
                (event.payload.nativeTaskRef?.nativeId === "child-a" ||
                  event.payload.nativeTaskRef?.nativeId === "child-b"),
            ),
            Stream.runForEach(({ event }) =>
              Effect.gen(function* () {
                if (event.type !== "subagent.updated") return;
                const nativeId = event.payload.nativeTaskRef?.nativeId;
                if (
                  nativeId === "child-a" &&
                  event.payload.status === "running" &&
                  event.payload.model === "fixture/worker"
                )
                  seenLeaves.add(nativeId);
                if (
                  nativeId === "child-b" &&
                  event.payload.status === "running" &&
                  event.payload.model === "fixture/task"
                )
                  seenLeaves.add(nativeId);
                if (seenLeaves.size === 2)
                  yield* Deferred.succeed(ready, undefined).pipe(Effect.ignore);
              }),
            ),
            Effect.forkScoped,
          );
          yield* api.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("message-omp-stop"),
            threadId,
            messageId: MessageId.make("message-omp-stop"),
            text: "Start fixture workers.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* Deferred.await(fixture.promptReceived).pipe(Effect.timeout("15 seconds"));
          expect(fixture.records).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ type: "negotiate_protocol", protocolVersion: 2 }),
              expect.objectContaining({ type: "set_subagent_subscription" }),
              expect.objectContaining({ type: "get_available_models" }),
              expect.objectContaining({
                type: "set_model",
                provider: "fixture",
                modelId: "fixture",
              }),
              expect.objectContaining({ type: "prompt" }),
            ]),
          );
          expect(fixture.spawns).toHaveLength(1);
          const spawned = fixture.spawns[0]!;
          expect(spawned.env.HOME).toBe(temporary);
          expect(spawned.env.PI_CODING_AGENT_DIR).toBe(agentDir);
          expect(spawned.args).toEqual(
            expect.arrayContaining([
              "--mode",
              "rpc-ui",
              "--provider",
              "fixture",
              "--model",
              "fixture",
              "--approval-mode",
              "yolo",
              "--extension",
            ]),
          );
          const configIndex = spawned.args.indexOf("--config");
          expect(configIndex).toBeGreaterThanOrEqual(0);
          const overlayPath = spawned.args[configIndex + 1];
          if (overlayPath === undefined)
            throw new Error("Expected the OMP config overlay argument");
          const overlay = yield* fs.readFileString(overlayPath);
          expect(overlay).toContain("modelRoles");
          expect(overlay).toContain("fixture/worker");
          expect(fixture.records.find((record) => record.type === "set_model")).toMatchObject({
            provider: "fixture",
            modelId: "fixture",
          });
          expect(supervised).toHaveLength(1);
          expect(supervised[0]?.command).toBe("omp-fixture");
          yield* fixture.emitStarted({
            id: "child-a",
            agent: "worker",
            description: "Worker A",
            task: "Do A",
            sessionFile: path.join(temporary, "child-a.jsonl"),
          });
          yield* fixture.emitStarted({
            id: "child-b",
            agent: "task",
            description: "Worker B",
            task: "Do B",
            sessionFile: path.join(temporary, "child-b.jsonl"),
          });
          yield* fixture.emitProgress({
            id: "child-a",
            model: "fixture/worker",
            thinkingLevel: "high",
          });
          yield* fixture.emitProgress({
            id: "child-b",
            model: "fixture/task",
            thinkingLevel: "low",
          });
          yield* Deferred.await(ready).pipe(Effect.timeout("15 seconds"));
          const before = yield* api.getThreadProjection(threadId);
          const parentRun = before.runs.at(-1)!;
          const target = before.subagents.find(
            (subagent) => subagent.nativeTaskRef?.nativeId === "child-a",
          )!;
          const sibling = before.subagents.find(
            (subagent) => subagent.nativeTaskRef?.nativeId === "child-b",
          )!;
          const assertLeaf = (subagent: OrchestrationV2Subagent) => {
            expect(subagent.origin).toBe("provider_native");
            expect(subagent.driver).toBe("omp");
            expect(subagent.providerInstanceId).toBe(instanceId);
            expect(subagent.providerThreadId).toBe(parentRun.providerThreadId);
            expect(subagent.runId).toBe(parentRun.id);
            expect(subagent.nativeTaskRef).toMatchObject({
              driver: "omp",
              strength: "strong",
            });
            expect(subagent.workflow).toBeUndefined();
          };
          assertLeaf(target);
          assertLeaf(sibling);
          expect(target.status).toBe("running");
          expect(sibling.status).toBe("running");
          expect(target.title).toBe("worker · Worker A");
          expect(target.model).toBe("fixture/worker");
          expect(target.modelSelection).toEqual({
            instanceId,
            model: "fixture/worker",
            options: [{ id: "thinking", value: "high" }],
          });
          expect(target.execution?.thinkingLevel).toBe("high");
          expect(sibling.title).toBe("Worker B");
          expect(sibling.model).toBe("fixture/task");
          expect(sibling.modelSelection).toEqual({
            instanceId,
            model: "fixture/task",
            options: [{ id: "thinking", value: "low" }],
          });
          expect(sibling.execution?.thinkingLevel).toBe("low");
          const cancelledSeen = yield* Deferred.make<void>();
          yield* api.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "subagent.updated" &&
                event.threadId === threadId &&
                event.payload.id === target.id &&
                event.payload.status === "cancelled",
            ),
            Stream.runForEach(({ event }) =>
              event.type === "subagent.updated"
                ? Deferred.succeed(cancelledSeen, undefined).pipe(Effect.ignore)
                : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* api.dispatch({
            type: "subagent.stop",
            commandId: CommandId.make("stop-omp-child-a"),
            threadId,
            runId: target.runId!,
            subagentId: target.id,
          });
          const cancelledTaskId = yield* Deferred.await(fixture.cancelled).pipe(
            Effect.timeout("15 seconds"),
          );
          expect(cancelledTaskId).toBe("child-a");
          yield* Deferred.await(cancelledSeen).pipe(Effect.timeout("15 seconds"));
          expect(
            fixture.records
              .filter((record) => record.type === "cancel_subagent")
              .map((record) => record.subagentId),
          ).toEqual(["child-a"]);
          expect(
            fixture.records.some(
              (record) => record.type === "abort" || record.type === "abort_and_restore_queue",
            ),
          ).toBe(false);
          const after = yield* api.getThreadProjection(threadId);
          expect(after.subagents.find((task) => task.id === target.id)?.status).toBe("cancelled");
          expect(after.subagents.find((task) => task.id === sibling.id)?.status).toBe("running");
          expect(after.runs.find((run) => run.id === parentRun.id)?.status).toBe("running");
          expect(after.providerTurns.at(-1)?.status).toBe("running");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer), Effect.timeout("90 seconds")),
  );
});
