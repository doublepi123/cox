import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  ThreadId,
  type OrchestrationV2AppThread,
  type ServerSettings,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { maintainProject } from "./MemoryMaintenance.ts";
import { makeMaintenanceReporter } from "./MemoryMaintenanceThread.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";
import {
  readKnowledge,
  readMaintenance,
  writeKnowledge,
  writeMaintenance,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";

const timestamp = "2026-09-01T10:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const start = Date.parse(timestamp);
const day = 86_400_000;
const endpoint = "https://example.test";
const model = { serviceId: "fixture", modelId: "small" };
const agent = testMemoryAgent(model);
const decodeConfig = Schema.decodeUnknownSync(ModelServiceConfig);
const services: ServerSettings["modelServices"] = {
  [ModelServiceId.make("fixture")]: decodeConfig({
    name: "Offline",
    baseUrl: endpoint,
    protocol: "openai-chat",
    models: [{ id: "small" }],
  }),
};
const markers = [
  "SECRET_MEMORY_TITLE",
  "SECRET_MEMORY_BODY",
  "SECRET_MEMORY_BODY_TWO",
  "SECRET_SUGGESTION_TITLE",
  "SECRET_SUGGESTION_BODY",
  "SECRET_SUGGESTION_REASON",
  endpoint,
] as const;

const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const testLayer = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  NodeServices.layer,
);

const addMemory = async (scope: KnowledgeScope, title: string, body: string) =>
  writeKnowledge(
    scope,
    (await readKnowledge(scope)).revision,
    { type: "create", fields: { kind: "memory", title, body } },
    "user",
  );

const fixture = (name: string, maintenanceAgent: typeof agent | null = agent) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: `cox-memory-${name}-` });
    yield* Effect.addFinalizer(() =>
      fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.orDie),
    );
    const scope: KnowledgeScope = {
      stateDir,
      workspaceRoot: stateDir,
      projectId: ProjectId.make(`memory-${name}`),
    };
    const ids = yield* Effect.promise(async () => {
      await addMemory(scope, "Alpha SECRET_MEMORY_TITLE", "SECRET_MEMORY_BODY");
      await addMemory(scope, "Beta", "SECRET_MEMORY_BODY_TWO");
      const entries = (await readKnowledge(scope)).entries;
      await writeMaintenance(scope, (await readMaintenance(scope)).state.revision, {
        type: "settings",
        settings: { schedule: "daily", autoApply: false, agent: maintenanceAgent },
        ...(maintenanceAgent === null ? {} : { endpoint }),
      });
      return entries.map((entry) => entry.id);
    });
    const reporter = yield* makeMaintenanceReporter;
    return {
      scope,
      ids,
      projections: yield* ProjectionStore.ProjectionStoreV2,
      events: yield* EventStore.EventStoreV2,
      sink: yield* EventSink.EventSinkV2,
      runtime: { ...testMemoryRuntime(services), reportMaintenance: reporter },
      run: Effect.runPromiseWith(yield* Effect.context<never>()),
    };
  });

const maintenanceThreadId = async (scope: KnowledgeScope) => {
  const { state } = await readMaintenance(scope);
  expect(state.lastRunId).toEqual(expect.any(String));
  return ThreadId.make(`memory-maintenance:${state.lastRunId!}`);
};

const visibleText = (projection: {
  readonly messages: ReadonlyArray<{ readonly text: string }>;
  readonly visibleTurnItems: ReadonlyArray<{
    readonly item: { readonly type: string; readonly status: string; readonly text?: unknown };
  }>;
}) => {
  expect(projection.messages.length).toBeGreaterThan(0);
  expect(projection.visibleTurnItems.length).toBeGreaterThan(0);
  for (const { item } of projection.visibleTurnItems) expect(item.status).toBe("completed");
  return [
    ...projection.messages.map((message) => message.text),
    ...projection.visibleTurnItems.flatMap(({ item }) =>
      item.type === "assistant_message" && typeof item.text === "string" ? [item.text] : [],
    ),
  ].join("\n");
};

const expectNoLeak = (value: unknown) => {
  const serialized = JSON.stringify(value);
  for (const secret of markers) expect(serialized).not.toContain(secret);
};

const suggestionFor = (ids: ReadonlyArray<string>) => ({
  kind: "merge" as const,
  ids,
  title: "SECRET_SUGGESTION_TITLE",
  body: "SECRET_SUGGESTION_BODY",
  reason: "SECRET_SUGGESTION_REASON",
});

describe("memory maintenance threads", () => {
  it.effect("shows one active root thread during manual analysis and a safe terminal result", () =>
    Effect.gen(function* () {
      const { scope, ids, projections, events, sink, runtime, run } = yield* fixture("manual");
      const ordinaryThreadId = ThreadId.make("ordinary-thread");
      const ordinaryThread: OrchestrationV2AppThread = {
        id: ordinaryThreadId,
        projectId: scope.projectId,
        title: "Ordinary thread",
        providerInstanceId: agent.modelSelection.instanceId,
        modelSelection: agent.modelSelection,
        createdBy: "user",
        creationSource: "web",
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ordinaryThreadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      yield* sink.write({
        events: [
          {
            id: EventId.make("ordinary-thread:created"),
            type: "thread.created",
            threadId: ordinaryThreadId,
            occurredAt: now,
            payload: ordinaryThread,
          },
        ],
      });
      let threadId: ThreadId | undefined;
      const analyze = async () => {
        const id = await maintenanceThreadId(scope);
        threadId = id;
        const active = await run(projections.listActiveThreads(scope.projectId));
        expect(active.map((thread) => thread.id)).toEqual(
          expect.arrayContaining([ordinaryThreadId, id]),
        );
        const shell = await run(
          projections.getShellSnapshot({ location: "active", projectId: scope.projectId }),
        );
        const shellThread = shell.threads.find((thread) => thread.id === id);
        expect(shellThread?.title.startsWith("Memory maintenance")).toBe(true);
        expect(shellThread?.archivedAt).toBeNull();
        expect(shellThread?.deletedAt).toBeNull();
        expect(visibleText(await run(projections.getThreadProjection(id)))).toContain(
          "Memory maintenance started (manual)",
        );
        return [suggestionFor(ids)];
      };
      const revision = (yield* Effect.promise(() => readMaintenance(scope))).state.revision;
      const finalState = yield* maintainProject(
        scope,
        { projectId: scope.projectId, revision, action: { type: "run" } },
        runtime,
        start,
        analyze,
      );
      expect(finalState.suggestions).toHaveLength(1);
      expect(threadId).toBeDefined();
      const projection = yield* projections.getThreadProjection(threadId!);
      const text = visibleText(projection);
      expect(text).toContain("Memory maintenance completed (manual)");
      expect(text).toContain("pending review");
      const records = yield* projections.getThreadRecords(threadId!, [
        "providerThreads",
        "providerSessions",
      ]);
      expect(records.providerThreads).toEqual([]);
      expect(records.providerSessions).toEqual([]);
      const activeAfter = yield* projections.listActiveThreads(scope.projectId);
      expect(activeAfter.map((thread) => thread.id)).toEqual(
        expect.arrayContaining([ordinaryThreadId, threadId!]),
      );
      expect(
        activeAfter.filter((thread) => thread.title.startsWith("Memory maintenance")),
      ).toHaveLength(1);
      const shellAfter = yield* projections.getShellSnapshot({
        location: "active",
        projectId: scope.projectId,
      });
      const shellThreadAfter = shellAfter.threads.find((thread) => thread.id === threadId);
      expect(shellThreadAfter?.title.startsWith("Memory maintenance")).toBe(true);
      expect(shellThreadAfter?.archivedAt).toBeNull();
      expect(shellThreadAfter?.deletedAt).toBeNull();
      expect(shellThreadAfter?.activityRunStatus ?? null).toBeNull();
      const ordinary = yield* projections.getThreadRecords(ordinaryThreadId, ["messages"]);
      expect(ordinary.thread.title).toBe("Ordinary thread");
      expect(ordinary.messages).toEqual([]);
      const storedEvents = yield* events.read({ threadId: threadId! }).pipe(Stream.runCollect);
      expectNoLeak(projection);
      expectNoLeak(storedEvents);
      expectNoLeak(shellAfter.threads);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("scheduled maintenance failure shows only its safe error code", () =>
    Effect.gen(function* () {
      const { scope, projections, events, runtime } = yield* fixture("failure");
      const state = yield* maintainProject(
        scope,
        null,
        runtime,
        start,
        async (): Promise<never> => {
          throw new MemoryAnalysisError("source_changed");
        },
      );
      expect(state.error).toContain("source_changed");
      const threadId = yield* Effect.promise(() => maintenanceThreadId(scope));
      const projection = yield* projections.getThreadProjection(threadId);
      const text = visibleText(projection);
      expect(text).toContain("Memory maintenance failed (scheduled; code: source_changed)");
      expect(text).not.toContain("Memory analysis failed");
      const active = yield* projections.listActiveThreads(scope.projectId);
      expect(active.map((thread) => thread.id)).toContain(threadId);
      expect(active.filter((thread) => thread.title.startsWith("Memory maintenance"))).toHaveLength(
        1,
      );
      const shell = yield* projections.getShellSnapshot({
        location: "active",
        projectId: scope.projectId,
      });
      expect(
        shell.threads
          .find((thread) => thread.id === threadId)
          ?.title.startsWith("Memory maintenance"),
      ).toBe(true);
      const storedEvents = yield* events.read({ threadId }).pipe(Stream.runCollect);
      expectNoLeak(projection);
      expectNoLeak(storedEvents);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("does not open a thread for concurrent, skipped, read or agentless maintenance", () =>
    Effect.gen(function* () {
      const { scope, projections, runtime, run } = yield* fixture("skips");
      let analyzeCalls = 0;
      let threadId: ThreadId | undefined;
      const duplicate = async (): Promise<readonly never[]> => {
        throw new Error("unexpected analysis");
      };
      const analyze = async () => {
        analyzeCalls++;
        const id = await maintenanceThreadId(scope);
        threadId = id;
        const reserved = (await readMaintenance(scope)).state.revision;
        const read = await run(
          maintainProject(
            scope,
            { projectId: scope.projectId, revision: reserved, action: { type: "read" } },
            runtime,
            start,
            duplicate,
          ),
        );
        expect(read.running).toBe(true);
        const concurrent = await run(
          maintainProject(
            scope,
            { projectId: scope.projectId, revision: reserved, action: { type: "run" } },
            runtime,
            start,
            duplicate,
          ),
        );
        expect(concurrent.running).toBe(true);
        const scheduled = await run(maintainProject(scope, null, runtime, start + 1, duplicate));
        expect(scheduled.running).toBe(true);
        const active = await run(projections.listActiveThreads(scope.projectId));
        expect(
          active.filter((thread) => thread.title.startsWith("Memory maintenance")),
        ).toHaveLength(1);
        return [];
      };
      const revision = (yield* Effect.promise(() => readMaintenance(scope))).state.revision;
      yield* maintainProject(
        scope,
        { projectId: scope.projectId, revision, action: { type: "run" } },
        runtime,
        start,
        analyze,
      );
      expect(analyzeCalls).toBe(1);
      expect(threadId).toBeDefined();
      let skippedCalls = 0;
      const skippedAnalyze = async () => {
        skippedCalls++;
        return [];
      };
      const skipped = yield* maintainProject(scope, null, runtime, start + day - 1, skippedAnalyze);
      expect(skipped.running).toBe(false);
      const readAfter = yield* maintainProject(
        scope,
        { projectId: scope.projectId, revision: skipped.revision, action: { type: "read" } },
        runtime,
        start + day - 1,
        skippedAnalyze,
      );
      expect(readAfter.running).toBe(false);
      expect(skippedCalls).toBe(0);
      expect(analyzeCalls).toBe(1);
      expect(
        (yield* projections.listActiveThreads(scope.projectId)).map((thread) => thread.id),
      ).toEqual([threadId!]);
      const { scope: agentlessScope } = yield* fixture("agentless", null);
      let agentlessRuns = 0;
      const local = yield* maintainProject(agentlessScope, null, runtime, start, async () => {
        agentlessRuns++;
        return [];
      });
      expect(local.lastRunAt).not.toBeNull();
      expect(agentlessRuns).toBe(1);
      expect(yield* projections.listActiveThreads(agentlessScope.projectId)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([{ lifecycle: "archived" as const }, { lifecycle: "deleted" as const }])(
    "does not resurrect a $lifecycle maintenance thread",
    ({ lifecycle }) =>
      Effect.gen(function* () {
        const { scope, projections, events, sink, runtime, run } = yield* fixture(lifecycle);
        let threadId: ThreadId | undefined;
        let before:
          | { readonly messages: number; readonly items: number; readonly events: number }
          | undefined;
        const analyze = async () => {
          const id = await maintenanceThreadId(scope);
          threadId = id;
          const projection = await run(projections.getThreadProjection(id));
          const at = DateTime.makeUnsafe("2026-09-01T10:00:01.000Z");
          const payload =
            lifecycle === "archived"
              ? { ...projection.thread, archivedAt: at, updatedAt: at }
              : { ...projection.thread, deletedAt: at, updatedAt: at };
          await run(
            sink.write({
              events: [
                {
                  id: EventId.make(`${id}:${lifecycle}`),
                  type: lifecycle === "archived" ? "thread.archived" : "thread.deleted",
                  threadId: id,
                  occurredAt: at,
                  payload,
                },
              ],
            }),
          );
          const stored = await run(events.read({ threadId: id }).pipe(Stream.runCollect));
          before = {
            messages: projection.messages.length,
            items: projection.visibleTurnItems.length,
            events: stored.length,
          };
          return [];
        };
        const revision = (yield* Effect.promise(() => readMaintenance(scope))).state.revision;
        yield* maintainProject(
          scope,
          { projectId: scope.projectId, revision, action: { type: "run" } },
          runtime,
          start,
          analyze,
        );
        expect(threadId).toBeDefined();
        expect(before).toBeDefined();
        const after = yield* projections.getThreadProjection(threadId!);
        const afterEvents = yield* events.read({ threadId: threadId! }).pipe(Stream.runCollect);
        if (lifecycle === "archived") {
          expect(after.thread.archivedAt).not.toBeNull();
          expect(after.thread.deletedAt).toBeNull();
        } else {
          expect(after.thread.deletedAt).not.toBeNull();
        }
        expect(after.messages).toHaveLength(before!.messages);
        expect(after.visibleTurnItems).toHaveLength(before!.items);
        expect(afterEvents.length).toBe(before!.events);
        const active = yield* projections.listActiveThreads(scope.projectId);
        expect(active.map((thread) => thread.id)).not.toContain(threadId);
        const shell = yield* projections.getShellSnapshot({
          location: "active",
          projectId: scope.projectId,
        });
        expect(shell.threads.map((thread) => thread.id)).not.toContain(threadId);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
