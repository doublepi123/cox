import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52 });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "RemovePairingAuthentication"],
        [80, "ScheduledTaskThreadMode"],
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
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([false, true])(
    "upgrades preview migration 54 with index cleanup %s",
    (withIndexes) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 52 });
        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "53_PullRequestFilesViewed": PullRequestFilesViewed,
            "54_OrchestrationV2": OrchestrationV2,
            ...(withIndexes
              ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
              : {}),
          }),
        });
        yield* runMigrations();
        assert.deepStrictEqual(yield* runMigrations(), []);
        const history = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          history.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const columns = yield* sql<{
          readonly name: string;
        }>`PRAGMA table_info(projection_threads)`;
        assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rolls back schema and ledger together on failure and can retry", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`
        CREATE TRIGGER fail_preview_upgrade BEFORE INSERT ON effect_sql_migrations
        WHEN NEW.name = 'PullRequestFilesViewed'
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END
      `;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53`,
        [{ migration_id: 53, name: "OrchestrationV2" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_files_viewed'`,
        [],
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
      yield* sql`DROP TRIGGER fail_preview_upgrade`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "RemovePairingAuthentication"],
        [80, "ScheduledTaskThreadMode"],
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
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses unexpected later migrations without modifying their history", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (54, 'UnknownFork')`;
      const history = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        history,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
