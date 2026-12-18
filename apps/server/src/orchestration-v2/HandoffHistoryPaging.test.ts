import { assert, it } from "@effect/vitest";
import type { OrchestrationV2AppThread, OrchestrationV2TurnItem } from "@t3tools/contracts";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { limitCommandOutput } from "@t3tools/provider-core/server/handoffBudget";

const layerDatabase = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(SqlitePersistence.layerMemory),
  ),
);

const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
const providerInstanceId = ProviderInstanceId.make("codex");
const thread = (threadId: ThreadId): OrchestrationV2AppThread => ({
  id: threadId,
  projectId: ProjectId.make("project:handoff-paging"),
  title: "Handoff paging",
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "test" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const baseItem = (threadId: ThreadId, runId: RunId, id: string, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const commandItem = (
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  output: string,
): OrchestrationV2TurnItem => ({
  ...baseItem(threadId, runId, id, ordinal),
  type: "command_execution",
  input: "echo history",
  output,
});

const messageItem = (
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  role: "user_message" | "assistant_message",
  text: string,
): OrchestrationV2TurnItem => {
  if (role === "user_message") {
    return {
      ...baseItem(threadId, runId, id, ordinal),
      type: "user_message",
      messageId: MessageId.make(`message:${id}`),
      text,
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      attachments: [],
    };
  }
  return {
    ...baseItem(threadId, runId, id, ordinal),
    type: "assistant_message",
    messageId: MessageId.make(`message:${id}`),
    text,
    streaming: false,
  };
};

const reasoningItem = (
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  text: string,
): OrchestrationV2TurnItem => ({
  ...baseItem(threadId, runId, id, ordinal),
  type: "reasoning",
  text,
  streaming: false,
});

const seedThread = Effect.fnUntraced(function* (
  store: ProjectionStore.ProjectionStoreV2Shape,
  suffix: string,
) {
  const threadId = ThreadId.make(`thread:${suffix}`);
  const runId = RunId.make(`run:${suffix}`);
  yield* store.apply({
    id: EventId.make(`event:${suffix}:thread`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: thread(threadId),
  });
  yield* store.apply({
    id: EventId.make(`event:${suffix}:run`),
    type: "run.updated",
    threadId,
    runId,
    occurredAt: now,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "test" },
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${suffix}`),
      rootNodeId: NodeId.make(`root:${suffix}`),
      activeAttemptId: null,
      status: "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  return { threadId, runId };
});

const putItem = Effect.fnUntraced(function* (
  store: ProjectionStore.ProjectionStoreV2Shape,
  item: OrchestrationV2TurnItem,
) {
  yield* store.apply({
    id: EventId.make(`event:${item.threadId}:${item.id}`),
    type: "turn-item.updated",
    threadId: item.threadId,
    runId: item.runId ?? RunId.make("run:missing"),
    occurredAt: now,
    payload: item,
  });
});

it.effect(
  "pages oversized and same-ordinal history items while preserving skipped identities",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { threadId, runId } = yield* seedThread(store, "handoff-pages");
      const firstOutput = `first:${"a".repeat(2_500_000)}:first-tail`;
      const secondOutput = `second:${"b".repeat(2_500_000)}:second-tail`;
      const first = commandItem(threadId, runId, "item:01-large", 1, firstOutput);
      const second = commandItem(threadId, runId, "item:02-large", 1, secondOutput);
      const skipped = reasoningItem(threadId, runId, "item:03-skipped", 1, "r".repeat(10_000));
      const longMessage = messageItem(
        threadId,
        runId,
        "item:04-message",
        2,
        "user_message",
        `user:${"c".repeat(2_500_000)}`,
      );
      for (const item of [first, second, skipped, longMessage]) yield* putItem(store, item);

      const history = yield* store.getTurnStartHistory(threadId);
      assert.deepEqual(
        history.map((item) => item.id),
        [first.id, second.id, longMessage.id],
      );
      assert.equal(history[0]?.type, "command_execution");
      assert.equal(history[1]?.type, "command_execution");
      assert.isBelow(
        (history[0]?.type === "command_execution" ? history[0].output?.length : 0) ?? 0,
        3_000,
      );
      assert.isBelow(
        (history[1]?.type === "command_execution" ? history[1].output?.length : 0) ?? 0,
        3_000,
      );
      assert.deepEqual(limitCommandOutput(history[0]!), limitCommandOutput(first));
      assert.deepEqual(limitCommandOutput(history[1]!), limitCommandOutput(second));
      assert.equal(history[2]?.type === "user_message" ? history[2].text.length : 0, 2_500_005);

      const switchHistory = yield* store.getProviderSwitchHistory(threadId);
      assert.deepEqual(
        switchHistory.map((item) => ("skipped" in item ? `${item.id}:skipped` : item.id)),
        [`${first.id}`, `${second.id}`, `${skipped.id}:skipped`, `${longMessage.id}`],
      );

      assert.equal(
        yield* store.sumTurnStartHistory(threadId, (item) =>
          item.type === "command_execution" ? (item.output?.length ?? 0) : 0,
        ),
        firstOutput.length + secondOutput.length,
      );
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect("reads history across the 1024-key page boundary in key order", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, runId } = yield* seedThread(store, "handoff-key-pages");
    const ids = Array.from({ length: 1025 }, (_, index) =>
      TurnItemId.make(`item:${String(index).padStart(4, "0")}`),
    );
    for (const [index, id] of ids.entries()) {
      yield* store.apply({
        id: EventId.make(`event:key-page:${id}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: commandItem(threadId, runId, id, 1, `output-${index}`),
      });
    }
    const history = yield* store.getTurnStartHistory(threadId);
    assert.lengthOf(history, 1025);
    assert.deepEqual(
      history.map((item) => item.id),
      ids,
    );
    assert.deepEqual(
      (yield* store.getProviderSwitchHistory(threadId)).map((item) => item.id),
      ids,
    );
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "compacts a single item larger than 4 MiB and keeps multi-page long messages intact",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { threadId, runId } = yield* seedThread(store, "handoff-oversized");
      const hugeOutput = `head:${"x".repeat(4_500_000)}:tail`;
      const huge = commandItem(threadId, runId, "item:huge-command", 1, hugeOutput);
      const firstUser = messageItem(
        threadId,
        runId,
        "item:user-a",
        2,
        "user_message",
        `A:${"y".repeat(2_500_000)}`,
      );
      const secondUser = messageItem(
        threadId,
        runId,
        "item:user-b",
        3,
        "user_message",
        `B:${"z".repeat(2_500_000)}`,
      );
      for (const item of [huge, firstUser, secondUser]) yield* putItem(store, item);

      const history = yield* store.getTurnStartHistory(threadId);
      assert.deepEqual(
        history.map((item) => item.id),
        [huge.id, firstUser.id, secondUser.id],
      );
      const compacted = history[0]!;
      assert.equal(compacted.type, "command_execution");
      const compactedLength =
        compacted.type === "command_execution"
          ? (compacted.output?.length ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY;
      assert.isBelow(compactedLength, 3_000);
      assert.deepEqual(limitCommandOutput(compacted), limitCommandOutput(huge));
      assert.equal(history[1]?.type === "user_message" ? history[1].text.length : 0, 2_500_002);
      assert.equal(history[2]?.type === "user_message" ? history[2].text.length : 0, 2_500_002);
      assert.equal(
        yield* store.sumTurnStartHistory(threadId, (item) =>
          item.type === "command_execution" ? (item.output?.length ?? 0) : 0,
        ),
        hugeOutput.length,
      );
    }).pipe(Effect.provide(layerDatabase)),
);
