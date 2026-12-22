import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  databaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import { DatabaseMigrationProgress } from "./DatabaseMigrationProgress.ts";

import { migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      const logger = Logger.make(({ message }) => {
        const line = String(message);
        if (line.startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(line));
        }
      });
      const migrate = runMigrations().pipe(
        Effect.provideService(DatabaseMigrationProgress, { current }),
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
      );
      assert.deepStrictEqual(yield* migrate, v2Migrations);
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isTrue(steps.some((step) => step?.long));
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* migrate, []);
      assert.lengthOf(steps, v2Migrations.length);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 80", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 80 });

      assert.deepStrictEqual(yield* runMigrations(), [
        [81, "MobilePushAndWebhookNotifications"],
        [82, "ProjectionProjectsTrackedFolders"],
        [83, "TaskFolders"],
        [84, "WorktreePathKeyIndex"],
        [85, "DeferredSlashCommandIndex"],
        [86, "Workflows"],
        [87, "ProjectionRunStatusIndex"],
        [88, "ProjectionTurnItemMessageIndex"],
        [89, "AgentFeedback"],
        [90, "SupersededRunAttemptIndex"],
        [91, "WorkflowSkippedRuns"],
        [92, "WorkflowRunIndexes"],
        [93, "WorkflowRunTags"],
        [94, "WorkflowMailSender"],
        [95, "WorkflowPools"],
        [96, "WorkflowRunSubject"],
        [97, "ForkHistoryMembership"],
        [98, "LayoutCommandApprovals"],
        [99, "TurnItemTypeStatusIndex"],
        [100, "ActiveShellIndexIndexes"],
        [101, "SubagentSettledIndex"],
        [102, "PullRequestThreadIndex"],
        [103, "WorkflowPrunedRunReceipts"],
        [104, "WorkflowRunTagIndex"],
        [105, "WorkflowRunReferenceLookup"],
        [106, "ProjectionRunLastExecutedIndex"],
        [107, "ScheduledTaskPendingOutcome"],
        [108, "ScheduledRunPromptIndex"],
        [109, "RunRestartContinuationIndex"],
        [110, "PendingSettleScripts"],
        [111, "CleanMessageSearchIndex"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "CommandReadIndexes"],
        [114, "ProjectionProjectsCustomTitle"],
        [115, "WorkflowRunResultPreviews"],
        [116, "DropCommandReceiptSequenceIndex"],
        [117, "StripStoredToolOutputImageBytes"],
        [118, "ReadableMessageSearchText"],
        [119, "ScheduledTaskGateScript"],
        [120, "DropUnusedNodeAndTurnItemIndexes"],
        [121, "TurnItemConversationIndex"],
        [122, "EffectClaimIndex"],
        [123, "ActiveShellIndexDelegatedFrom"],
        [124, "TurnItemFoldPlanningIndexes"],
        [125, "LimitRecoveryWakeIndex"],
        [126, "ThreadWorktreeLookupIndex"],
        [127, "ScheduledTaskSendMode"],
        [128, "SubagentResultTransferIndex"],
        [129, "EffectOutboxPruneIndex"],
        [130, "WorkflowStepThreadIndex"],
        [131, "WebhookTaskDueIndex"],
        [132, "RunUpdatedEventIndex"],
        [133, "WorkflowRunsByWorkflowIndex"],
        [134, "WorkflowExpiryIndexes"],
        [135, "WorkflowRunningStepIndex"],
        [136, "FreshContextRunIndex"],
        [137, "WorkflowRunsParentWaitIndex"],
        [138, "LiveRunForkIndex"],
        [139, "ProjectSettledThreadsIndex"],
        [140, "TimelineHistoryReadIndexes"],
        [141, "LegacyCommandReceiptsIndex"],
        [142, "ThreadMessageCjkSearch"],
        [143, "ProviderThreadNativeIdIndex"],
        [144, "ProviderTurnUsageIndex"],
        [145, "PendingMergeBackTransferIndex"],
        [146, "RemoteDelegatedTaskIndex"],
        [147, "TurnPlanningIndexes"],
        [148, "OmpHtmlRender"],
      ]);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN ('mobile_push_subscriptions', 'mobile_notification_dedupe')
      `;
      assert.deepStrictEqual(tables.map((row) => row.name).toSorted(), [
        "mobile_notification_dedupe",
        "mobile_push_subscriptions",
      ]);

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'mobile_push_subscriptions' AND sql IS NOT NULL
      `;
      assert.include(
        indexes.map((row) => row.name),
        "idx_mobile_push_subscriptions_session",
      );

      const foreignKeys = yield* sql<{
        readonly table: string;
        readonly on_delete: string;
      }>`PRAGMA foreign_key_list(mobile_push_subscriptions)`;
      assert.deepStrictEqual(
        foreignKeys.map((row) => ({ table: row.table, on_delete: row.on_delete })),
        [{ table: "auth_sessions", on_delete: "CASCADE" }],
      );

      const shellIndexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_v2_projection_threads' AND sql IS NOT NULL
      `;
      assert.include(
        shellIndexes.map((row) => row.name),
        "orchestration_v2_projection_threads_active_shell_idx",
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks a run's earliest running step without sorting its completed steps", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT name FROM workflow_steps
        WHERE run_id = 'run' AND status = 'running'
          AND kind IN ('wait', 'ask', 'agent', 'sleep', 'queue')
        ORDER BY started_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some((detail) => detail.includes("workflow_steps_running")),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks a thread's newest /clear run through the fresh context index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT COALESCE(MAX(b.ordinal), 0) AS min_ordinal
        FROM orchestration_v2_projection_runs AS b
        WHERE b.thread_id = 'thread'
          AND json_valid(b.payload_json)
          AND json_extract(b.payload_json, '$.freshContext') = 1
          AND b.status <> 'queued'
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some((detail) =>
          detail.includes("orchestration_v2_projection_runs_fresh_context_idx"),
        ),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeds fork-chain walks from live run forks through an index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.forkedFrom.threadId') END
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json)
            THEN json_extract(payload_json, '$.forkedFrom.type') END) = 'run'
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some((detail) =>
          detail.includes("orchestration_v2_projection_threads_live_run_fork_idx"),
        ),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 116 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
