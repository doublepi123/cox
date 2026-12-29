import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  PlanId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { retainLocalSteps } from "../persistence/DatabaseStorage.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { pruneSteps } from "./StepRetention.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const database = SqlitePersistence.layerMemory;
const eventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(database));
const projectionStoreProvided = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(database),
);
const stores = Layer.mergeAll(database, eventStoreProvided, projectionStoreProvided);
const layerTest = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const providerDriver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: "Turn item compaction",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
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
  };
}

function threadCreated(thread: OrchestrationV2AppThread, now: DateTime.Utc) {
  return {
    id: EventId.make("event:turn-item-compaction:thread"),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  } satisfies OrchestrationV2DomainEvent;
}

const itemSpecs = [
  { key: "command", type: "command_execution", ordinal: 10 },
  { key: "reasoning", type: "reasoning", ordinal: 20 },
  { key: "todo", type: "todo_list", ordinal: 30 },
  { key: "commanded", type: "command_execution", ordinal: 40 },
] as const;

function itemEvent(
  threadId: ThreadId,
  now: DateTime.Utc,
  spec: (typeof itemSpecs)[number],
  revision: number,
  eventId = `event:turn-item-compaction:${spec.key}:${revision}`,
): OrchestrationV2DomainEvent {
  const id = TurnItemId.make(`turn-item:compaction:${threadId}:${spec.key}`);
  const growing = `${spec.key}:${revision}:` + "x".repeat((revision + 1) * 192);
  const completed = revision === 69;
  const base = {
    id,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: spec.ordinal,
    status: completed ? ("completed" as const) : ("running" as const),
    title: spec.key,
    startedAt: now,
    completedAt: completed ? now : null,
    updatedAt: now,
  };
  let payload: OrchestrationV2TurnItem;
  switch (spec.type) {
    case "command_execution":
      payload = {
        ...base,
        type: "command_execution",
        input: `run ${spec.key}`,
        output: growing,
      };
      break;
    case "reasoning":
      payload = { ...base, type: "reasoning", text: growing, streaming: !completed };
      break;
    case "todo_list":
      payload = {
        ...base,
        type: "todo_list",
        planId: PlanId.make("plan:turn-item-compaction"),
        steps: [{ id: "step", text: growing, status: completed ? "completed" : "running" }],
        explanation: growing,
      };
      break;
  }
  return {
    id: EventId.make(eventId),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload,
  };
}

function subagentEvents(
  threadId: ThreadId,
  now: DateTime.Utc,
  revision: number,
  eventSuffix = String(revision),
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const id = NodeId.make("subagent:turn-item-compaction");
  const prompt = revision === 0 ? "Review prompt A. ".repeat(40) : "Review prompt B. ".repeat(40);
  const progress = `Review progress ${revision}`;
  return [
    {
      id: EventId.make(`event:turn-item-compaction:subagent:${eventSuffix}`),
      type: "subagent.updated",
      threadId,
      occurredAt: now,
      payload: {
        id,
        threadId,
        runId: null,
        parentNodeId: NodeId.make("node:turn-item-compaction-parent"),
        origin: "provider_native",
        createdBy: "agent",
        driver: providerDriver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: {
          driver: providerDriver,
          nativeId: "compaction-review",
          strength: "strong",
        },
        prompt,
        progress,
        title: "Review",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    },
    {
      id: EventId.make(`event:turn-item-compaction:subagent-item:${eventSuffix}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("turn-item:compaction:subagent"),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 50,
        status: "running",
        title: "Review",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: id,
        origin: "provider_native",
        driver: providerDriver,
        providerInstanceId,
        childThreadId: null,
        prompt,
        progress,
        result: null,
      },
    },
  ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
}

function messageUpdated(threadId: ThreadId, now: DateTime.Utc, text: string) {
  return {
    id: EventId.make(`event:purge:${threadId}:message`),
    type: "message.updated",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: MessageId.make(`message:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
    },
  } satisfies OrchestrationV2DomainEvent;
}

const writeThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    Effect.gen(function* () {
      yield* sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make(`event:purge:${thread.id}`) }],
      });
      yield* sink.write({ events: [messageUpdated(thread.id, now, `secret in ${thread.id}`)] });
      yield* sink.write({
        events: [itemEvent(thread.id, now, itemSpecs[0], 0, `event:purge:${thread.id}:item`)],
      });
    }),
  );

const deleteThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:purge:${thread.id}:deleted`),
          type: "thread.deleted",
          threadId: thread.id,
          providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    }),
  );

const contentRowCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES, (table) =>
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
        `.pipe(Effect.map((rows) => rows[0]?.count ?? 0)),
    ),
  ).pipe(Effect.map((counts) => counts.reduce((sum, count) => sum + count, 0)));

const searchMatches = (text: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM orchestration_v2_message_search
      WHERE orchestration_v2_message_search MATCH ${`"${text}"`}
    `,
  ).pipe(Effect.map((rows) => rows[0]?.count ?? 0));

const remainingEventIds = (threadId: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly event_id: string }>`
      SELECT event_id FROM orchestration_events WHERE stream_id = ${threadId} ORDER BY sequence
    `,
  ).pipe(Effect.map((rows) => rows.map((row) => row.event_id)));

it.effect("only local opt-in at 1 GiB prunes idle steps, including replay copies", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const settings = yield* ServerSettingsService;
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const old = DateTime.subtract(yield* DateTime.now, { days: 31 });
    const thread = makeThread(ThreadId.make("thread:retention"), old);
    yield* sink.write({
      events: [
        threadCreated(thread, old),
        itemEvent(thread.id, old, itemSpecs[0], 0),
        itemEvent(thread.id, old, itemSpecs[0], 69),
        itemEvent(thread.id, old, itemSpecs[1], 69),
        itemEvent(thread.id, old, itemSpecs[2], 69),
        messageUpdated(thread.id, old, "keep this"),
      ],
    });
    const pass = (host = "127.0.0.1", bytes = 1024 ** 3) =>
      retainLocalSteps(sql, settings, host, bytes, Effect.void);
    assert.isFalse((yield* settings.getSettings).deleteOldToolCalls);
    assert.equal((yield* pass()).deletedStepCount, 0);
    yield* settings.updateSettings({ deleteOldToolCalls: true });
    assert.equal((yield* pass("0.0.0.0")).deletedStepCount, 0);
    assert.equal((yield* pass("::1", 1024 ** 3 - 1)).deletedStepCount, 0);
    assert.equal((yield* pass()).deletedStepCount, 2);
    assert.equal((yield* pass()).deletedStepCount, 0);
    assert.isTrue((yield* maintenance.rebuild).valid);
    const rebuilt = yield* projections.getThreadProjection(thread.id);
    assert.deepEqual(
      rebuilt.turnItems.map((item) => item.type),
      ["todo_list"],
    );
    assert.equal(rebuilt.messages[0]?.text, "keep this");
  }).pipe(Effect.provide(Layer.merge(layerTest, ServerSettingsService.layerTest()))),
);

it.effect("keeps a nested tool node while a completed child still refers to it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const old = DateTime.subtract(yield* DateTime.now, { days: 31 });
    const thread = makeThread(ThreadId.make("thread:retention-nested"), old);
    yield* sink.write({
      events: [
        threadCreated(thread, old),
        itemEvent(thread.id, old, itemSpecs[0], 69),
        messageUpdated(thread.id, old, "keep"),
      ],
    });
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET node_id = 'node:parent'
      WHERE thread_id = ${thread.id}
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_nodes
        (node_id, thread_id, parent_node_id, root_node_id, kind, status, payload_json)
      VALUES
        ('node:parent', ${thread.id}, NULL, 'node:root', 'tool_call', 'completed', '{}'),
        ('node:child', ${thread.id}, 'node:parent', 'node:root', 'tool_call', 'completed', '{}')
    `;
    assert.equal((yield* pruneSteps(sql, Effect.void)).deletedStepCount, 1);
    const nodes = yield* sql<{ readonly node_id: string }>`
      SELECT node_id FROM orchestration_v2_projection_nodes
      WHERE thread_id = ${thread.id} ORDER BY node_id
    `;
    assert.deepEqual(
      nodes.map((node) => node.node_id),
      ["node:child", "node:parent"],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a subagent ages out first but not while running or shown by a fork", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const old = DateTime.subtract(yield* DateTime.now, { days: 3 });
    const parent = makeThread(ThreadId.make("thread:parent"), old);
    const child = {
      ...makeThread(ThreadId.make("thread:child"), old),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent" as const,
      },
    };
    for (const thread of [parent, child]) {
      yield* writeThread(thread, old);
      yield* sink.write({
        events: [
          itemEvent(thread.id, old, itemSpecs[0], 69, `complete:${thread.id}`),
          itemEvent(thread.id, old, itemSpecs[2], 69, `todo:${thread.id}`),
        ],
      });
    }
    let pages = 0;
    const start = Effect.gen(function* () {
      if (++pages !== 3) return;
      yield* sql`INSERT INTO orchestration_v2_projection_nodes
        (node_id, thread_id, root_node_id, kind, status, payload_json)
        VALUES ('root', ${child.id}, 'root', 'root_turn', 'running', '{}')`;
    });
    assert.equal((yield* pruneSteps(sql, start.pipe(Effect.orDie))).deletedStepCount, 0);
    assert.isAtLeast(pages, 3);
    yield* sql`DELETE FROM orchestration_v2_projection_nodes WHERE node_id = 'root'`;
    const fork: OrchestrationV2AppThread = {
      ...makeThread(ThreadId.make("thread:fork"), old),
      forkedFrom: { type: "run", threadId: child.id, runId: RunId.make("run:source") },
    };
    yield* writeThread(fork, old);
    assert.equal((yield* pruneSteps(sql, Effect.void)).deletedStepCount, 0);
    yield* deleteThread(fork, old);
    assert.equal((yield* pruneSteps(sql, Effect.void)).deletedStepCount, 1);
    assert.include(yield* remainingEventIds(parent.id), `complete:${parent.id}`);
    assert.notInclude(yield* remainingEventIds(child.id), `complete:${child.id}`);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("compaction keeps command tails through replay and skips active runs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const old = DateTime.subtract(yield* DateTime.now, { days: 3 });
    const thread = makeThread(ThreadId.make("thread:compact"), old);
    const command = itemEvent(thread.id, old, itemSpecs[0], 69);
    if (command.type !== "turn-item.updated" || command.payload.type !== "command_execution") {
      return assert.fail();
    }
    yield* sink.write({
      events: [
        threadCreated(thread, old),
        itemEvent(thread.id, old, itemSpecs[0], 0),
        command,
        {
          ...command,
          id: EventId.make("event:tool"),
          payload: {
            ...command.payload,
            id: TurnItemId.make("item:tool"),
            type: "dynamic_tool",
            toolName: "lookup",
            input: { query: "a".repeat(5000) },
            output: "large".repeat(2000),
            ordinal: 15,
          },
        },
        {
          ...command,
          id: EventId.make("event:compact"),
          payload: {
            ...command.payload,
            id: TurnItemId.make("item:compact"),
            type: "compaction",
            ordinal: 20,
            driver: providerDriver,
          },
        },
      ],
    });
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('run', ${thread.id}, 1, 'codex', 'waiting', '2026-01-01', '{}')`;
    assert.equal((yield* pruneSteps(sql, Effect.void)).expiredOutputCount, 0);
    yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = 'run'`;
    assert.equal((yield* pruneSteps(sql, Effect.void)).expiredOutputCount, 2);
    assert.deepEqual(
      yield* sql`SELECT json_extract(payload_json, '$.status') AS status FROM orchestration_events
        WHERE event_type = 'turn-item.updated' ORDER BY sequence LIMIT 1`,
      [{ status: "running" }],
    );
    assert.isTrue((yield* maintenance.rebuild).valid);
    const [item, tool] = (yield* projections.getThreadProjection(thread.id)).turnItems;
    if (tool?.type !== "dynamic_tool") return assert.fail();
    assert.isUndefined(tool.output);
    assert.isTrue(tool.outputExpired);
    assert.isBelow(JSON.stringify(tool.input).length, 4200);
    assert.include(projectTurnItemForWire(tool), { outputExpired: true, outputOmitted: true });
    assert.equal(
      item?.type === "command_execution" && item.output,
      `[truncated]\n${"x".repeat(2000)}`,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread keeps only its tombstone", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("thread:purge-deleted"), now);
    const live = makeThread(ThreadId.make("thread:purge-live"), now);
    yield* writeThread(deleted, now);
    yield* writeThread(live, now);
    const liveProjection = yield* projections.getThreadProjection(live.id);
    assert.equal(yield* searchMatches("secret in thread:purge-deleted"), 1);

    yield* deleteThread(deleted, now);
    assert.isAbove(yield* maintenance.purgeDeletedThread(deleted.id), 0);

    assert.equal(yield* contentRowCount(deleted.id), 0);
    assert.equal(yield* searchMatches("secret in thread:purge-deleted"), 0);
    assert.deepEqual(yield* remainingEventIds(deleted.id), [
      "event:purge:thread:purge-deleted",
      "event:purge:thread:purge-deleted:deleted",
    ]);
    const tombstone = yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly deleted_at: string | null; readonly title: string }>`
        SELECT deleted_at, title FROM orchestration_v2_projection_threads
        WHERE thread_id = ${deleted.id}
      `,
    );
    assert.isNotNull(tombstone[0]?.deleted_at ?? null);
    assert.equal(tombstone[0]?.title, ProjectionMaintenance.DELETED_THREAD_TITLE);
    const leaked = yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly count: number }>`
        SELECT
          (SELECT COUNT(*) FROM orchestration_events
            WHERE stream_id = ${deleted.id} AND payload_json LIKE ${`%${deleted.title}%`})
          + (SELECT COUNT(*) FROM orchestration_v2_projection_threads
            WHERE thread_id = ${deleted.id} AND payload_json LIKE ${`%${deleted.title}%`})
          AS count
      `,
    );
    assert.equal(leaked[0]?.count, 0);
    assert.deepEqual(yield* projections.getThreadProjection(live.id), liveProjection);
    assert.equal(yield* maintenance.purgeDeletedThread(deleted.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted run-fork source stays until its last live fork is deleted", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-source"), now);
    const fork: OrchestrationV2AppThread = {
      ...makeThread(ThreadId.make("thread:purge-fork"), now),
      forkedFrom: { type: "run", threadId: source.id, runId: RunId.make("run:purge-source") },
    };
    yield* writeThread(source, now);
    yield* writeThread(fork, now);

    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);

    yield* deleteThread(fork, now);
    yield* maintenance.purgeDeletedThread(fork.id);
    assert.equal(yield* contentRowCount(source.id), 0);
    assert.equal(yield* contentRowCount(fork.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a purge finds pending merge-backs without scanning every context transfer", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("thread:purge-merge-back-plan"), now);
    yield* writeThread(deleted, now);
    yield* deleteThread(deleted, now);

    const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const capture: Statement.Transformer = (statement) => {
      const [query, params] = statement.compile();
      if (query.includes("WITH RECURSIVE shown")) queries.push([query, params]);
      return Effect.succeed(statement);
    };
    yield* maintenance
      .purgeDeletedThread(deleted.id)
      .pipe(Effect.provideService(Statement.CurrentTransformer, capture));

    const [purgeable] = queries;
    assert.isDefined(purgeable);
    const plan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${purgeable![0]}`,
      purgeable![1],
    )).map((row) => row.detail);
    for (const step of plan.filter((detail) => detail.startsWith("SCAN transfer"))) {
      const index = /USING (?:COVERING )?INDEX (\S+)/.exec(step)?.[1];
      const [info] = yield* sql<{ readonly partial: number }>`
        SELECT partial FROM pragma_index_list('orchestration_v2_projection_context_transfers')
        WHERE name = ${index ?? ""}
      `;
      assert.equal(info?.partial, 1, step);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "the maintenance pass purges threads deleted before purging existed (offline=%s)",
  (offline) =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const prune = () => maintenance.compactEventStore(Effect.void, { offline });
      const now = yield* DateTime.now;
      const deleted = makeThread(ThreadId.make("thread:purge-backfill"), now);
      // Renamed to the placeholder before deletion; its first title is still on record.
      const renamed = makeThread(ThreadId.make("thread:purge-renamed"), now);
      yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
        sink.write({
          events: [{ ...threadCreated(renamed, now), id: EventId.make("event:purge:renamed") }],
        }),
      );
      yield* deleteThread({ ...renamed, title: ProjectionMaintenance.DELETED_THREAD_TITLE }, now);
      yield* writeThread(deleted, now);
      yield* deleteThread(deleted, now);
      // A late transcript import leaves a content event as the stream head.
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [itemEvent(deleted.id, now, itemSpecs[1], 0, "event:purge:late-item")],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          available_at, created_at, updated_at
        ) VALUES (
          'effect:purge-backfill', 'command:purge-backfill', ${deleted.id}, 'terminal.cleanup',
          '{"type":"terminal.cleanup"}', 'pending', '2026-11-01T00:00:00.000Z',
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
        )
      `;

      // An earlier effect still reads the thread, so the pass waits for it.
      yield* prune();
      assert.isAbove(yield* contentRowCount(deleted.id), 0);
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;

      assert.isAbove((yield* prune()).purgedRowCount, 0);
      assert.equal(yield* contentRowCount(deleted.id), 0);
      assert.deepEqual(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`, []);
      const stream = yield* EventStore.EventStoreV2.pipe(
        Effect.flatMap((store) => store.read({ threadId: deleted.id }).pipe(Stream.runCollect)),
      );
      assert.deepEqual(
        Array.from(stream, (stored) => stored.event.type),
        ["thread.created", "thread.deleted", "thread.deleted"],
      );
      const leaked = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events
        WHERE stream_id = ${deleted.id}
          AND (payload_json LIKE '%reasoning:0%' OR payload_json LIKE ${`%${deleted.title}%`})
      `;
      assert.equal(leaked[0]?.count, 0);
      const renamedLeaks = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events
        WHERE stream_id = ${renamed.id} AND payload_json LIKE ${`%${renamed.title}%`}
      `;
      assert.equal(renamedLeaks[0]?.count, 0);
      assert.equal((yield* prune()).purgedRowCount, 0);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread's leftover settled request is purged", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const thread = {
      ...makeThread(ThreadId.make("thread:purge-placeholder"), now),
      title: ProjectionMaintenance.DELETED_THREAD_TITLE,
    };
    yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
      sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make("event:purge:placeholder") }],
      }),
    );
    // A rename in between left its private title in a settled request.
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES (
        'effect:purge-placeholder', 'command:purge-placeholder', ${thread.id},
        'provider-session.apply-thread-title',
        '{"type":"provider-session.apply-thread-title","title":"private rename"}', 'succeeded',
        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
      )
    `;
    yield* deleteThread(thread, now);

    // The sweep alone finds the leftover request too.
    yield* maintenance.compactEventStore();
    assert.deepEqual(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`, []);

    // A pass interrupted after the content rows went still leaves a content event.
    yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
      sink.write({ events: [itemEvent(thread.id, now, itemSpecs[0], 0, "event:purge:stray")] }),
    );
    yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ${thread.id}`;
    yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id = ${thread.id}`;
    yield* maintenance.compactEventStore();
    // It is the stream head, so its row stays as the tombstone.
    assert.deepEqual(
      yield* sql`SELECT event_type FROM orchestration_events WHERE event_id = 'event:purge:stray'`,
      [{ event_type: "thread.deleted" }],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an interrupted purge leaves a stream that still decodes", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:purge-interrupted"), now);
    yield* sink.write({ events: [{ ...threadCreated(thread, now), id: EventId.make("event:i") }] });
    yield* sink.write({ events: subagentEvents(thread.id, now, 0, "anchor") });
    yield* deleteThread(thread, now);
    // A late update borrows the anchor's prompt and becomes the stream head.
    yield* sink.write({ events: subagentEvents(thread.id, now, 0, "borrower") });

    const failAfterEvents: Statement.Transformer = (statement) =>
      statement.compile()[0].includes("DELETE FROM orchestration_v2_effect_outbox")
        ? Effect.die("interrupted")
        : Effect.succeed(statement);
    const exit = yield* maintenance
      .purgeDeletedThread(thread.id)
      .pipe(Effect.provideService(Statement.CurrentTransformer, failAfterEvents), Effect.exit);
    assert.isTrue(exit._tag === "Failure");

    const stream = yield* eventStore.read({ threadId: thread.id }).pipe(Stream.runCollect);
    assert.equal(Array.from(stream).at(-1)?.event.type, "thread.deleted");
  }).pipe(Effect.provide(layerTest)),
);

const blankPayload = {
  "recent item event": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:turn-item-compaction:command:2'`,
  "old run event": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:prune:run-running'`,
  "event of a thread left to purge": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:purge:thread:interrupted'`,
  "purged deleted thread": `UPDATE orchestration_v2_projection_threads SET payload_json = '' WHERE thread_id = 'thread:purged'`,
};

it.effect.each(
  Object.entries(blankPayload).flatMap(([damaged, damage]) =>
    [false, true].map((offline) => ({ damaged, damage, offline })),
  ),
)("history cleanup survives a blank $damaged (offline=$offline)", ({ damage, offline }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sink = yield* EventSink.EventSinkV2;
    const prune = () => maintenance.compactEventStore(Effect.void, { offline });
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune");
    const purged = makeThread(ThreadId.make("thread:purged"), now);
    const interrupted = makeThread(ThreadId.make("thread:interrupted"), now);
    yield* sink.write({
      events: [itemEvent(threadId, now, itemSpecs[0], 2)],
    });
    yield* writeThread(purged, now);
    yield* deleteThread(purged, now);
    yield* maintenance.purgeDeletedThread(purged.id);
    yield* prune();
    yield* sink.write({
      events: [
        {
          ...threadCreated(interrupted, now),
          id: EventId.make("event:purge:thread:interrupted"),
        },
      ],
    });
    yield* deleteThread(interrupted, now);

    yield* sql.unsafe(damage);
    yield* prune();
    assert.equal(yield* contentRowCount(interrupted.id), 0);
    assert.equal((yield* prune()).purgedRowCount, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a live fork keeps its history when the deleted fork between them is damaged", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const forkOf = (id: string, source: ThreadId): OrchestrationV2AppThread => ({
      ...makeThread(ThreadId.make(id), now),
      forkedFrom: { type: "run", threadId: source, runId: RunId.make(`run:${source}`) },
    });
    const source = makeThread(ThreadId.make("thread:source"), now);
    const middle = forkOf("thread:middle", source.id);
    yield* writeThread(source, now);
    yield* writeThread(middle, now);
    yield* writeThread(forkOf("thread:leaf", middle.id), now);
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers (
        context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at,
        payload_json
      ) VALUES (
        'transfer:middle', ${source.id}, ${middle.id}, 'fork', 'consumed',
        ${DateTime.formatIso(now)}, '{}'
      )
    `;
    yield* deleteThread(source, now);
    yield* deleteThread(middle, now);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET payload_json = ''
      WHERE thread_id = ${middle.id}
    `;

    yield* maintenance.compactEventStore();
    assert.isAbove(yield* contentRowCount(source.id), 0);
  }).pipe(Effect.provide(layerTest)),
);
