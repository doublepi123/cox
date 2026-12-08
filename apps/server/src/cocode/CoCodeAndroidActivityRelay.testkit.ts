import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  RunAttemptId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  commit,
  now,
  run,
  thread,
  threadId,
} from "../notifications/AgentAttentionNotifier.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Relay from "./CoCodeAndroidActivityRelay.ts";

const database = Sqlite.layerMemory;
const registry = ProviderAdapterRegistry.layerFromAdapters([]);
const runtime = ProviderReplayHarness.layerWithRegistry({ name: "cocode-relay" }, registry, {
  databaseLayer: database,
  runEffectWorker: false,
});
const orchestration = Layer.unwrap(
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    return Layer.mock(ThreadManagementService)({ dispatch: orchestrator.dispatch });
  }),
).pipe(Layer.provideMerge(runtime));
const environment = Layer.mock(ServerEnvironment)({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("phone environment")),
});

export const layers = (addressFile?: string) =>
  Relay.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(orchestration, ProjectionStore.layer, environment)),
    Layer.provideMerge(database),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig,
        Effect.gen(function* () {
          const config = yield* ServerConfig;
          return { ...config, cocodeAndroidBridgeAddressFile: addressFile };
        }),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-relay-" }))),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

export const listener = (answer = '{"ok":true,"version":1}\n') =>
  Effect.gen(function* () {
    const lines = yield* Queue.unbounded<unknown>();
    const closed = yield* Queue.unbounded<void>();
    const opened = yield* Deferred.make<void>();
    const sockets = new Set<Socket>();
    const name = "cocode-ui-" + uuidV4Unsafe();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        Queue.offerUnsafe(closed, undefined);
      });
      const input = createInterface({ input: socket });
      input.once("line", () => socket.write(answer));
      input.on("line", (line) => Queue.offerUnsafe(lines, JSON.parse(line)));
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => server.listen("\0" + name, () => Deferred.doneUnsafe(opened, Effect.void))),
      () =>
        Effect.sync(() => {
          for (const socket of sockets) socket.destroy();
          server.close();
        }),
    );
    yield* Deferred.await(opened);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* fs.makeTempFileScoped();
    yield* fs.writeFileString(path, name + "\n");
    return {
      name,
      path,
      take: Queue.take(lines),
      drain: Queue.clear(lines),
      closed: Queue.take(closed),
      disconnect: Effect.sync(() => {
        for (const socket of sockets) socket.destroy();
      }),
      send: (text: string) =>
        Effect.sync(() => {
          for (const socket of sockets) socket.write(text);
        }),
    };
  });

export const seed = Effect.gen(function* () {
  yield* commit({ type: "thread.created", payload: thread });
  yield* commit({ type: "run.created", payload: run("run-1") });
});

export const seedInterruptibleRun = Effect.gen(function* () {
  yield* commit({ type: "thread.created", payload: thread });
  const active = {
    ...run("run-1"),
    rootNodeId: NodeId.make("root-run-1"),
    providerThreadId: ProviderThreadId.make("phone-provider-thread"),
    activeAttemptId: RunAttemptId.make("phone-attempt"),
  };
  yield* commit({
    type: "provider-thread.updated",
    payload: {
      id: active.providerThreadId,
      driver: ProviderDriverKind.make("omo"),
      providerInstanceId: active.providerInstanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* commit({ type: "run.created", payload: active });
  yield* commit({
    type: "run-attempt.created",
    payload: {
      id: active.activeAttemptId,
      runId: active.id,
      attemptOrdinal: 1,
      rootNodeId: active.rootNodeId,
      providerInstanceId: active.providerInstanceId,
      providerThreadId: active.providerThreadId,
      providerTurnId: null,
      reason: "initial",
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  yield* commit({
    type: "node.updated",
    payload: {
      id: active.rootNodeId,
      threadId,
      runId: active.id,
      parentNodeId: null,
      rootNodeId: active.rootNodeId,
      kind: "root_turn",
      status: "running",
      countsForRun: true,
      providerThreadId: active.providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    },
  });
});

export const item = {
  threadId,
  runId: run("run-1").id,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  title: null,
  status: "completed",
  startedAt: now,
  updatedAt: now,
  completedAt: now,
} as const;

export const phone = (
  toolName = "android_tap",
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
) =>
  commit({
    type: "turn-item.updated",
    payload: {
      ...item,
      id: TurnItemId.make("tool"),
      type: "dynamic_tool",
      toolName,
      input: {},
      ...fields,
    },
  });

export const message = (text: string) =>
  commit({
    type: "turn-item.updated",
    payload: {
      ...item,
      id: TurnItemId.make("assistant"),
      type: "assistant_message",
      messageId: MessageId.make("assistant"),
      text,
      streaming: true,
    },
  });
