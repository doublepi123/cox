import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import { DatabaseMigrationProgress } from "./DatabaseMigrationProgress.ts";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [
    41,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  [
    42,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    43,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  [
    44,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    45,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/045_ProjectionProjectsAutoPull.ts"),
  ],
  [
    46,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [47, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  [
    48,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    49,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"),
  ],
  [
    50,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/050_ProjectionThreadPullRequests.ts"),
  ],
  [
    51,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/051_ProjectionThreadMessageContext.ts"),
  ],
  [
    52,
    "ProjectionThreadTitleState",
    () => import("./Migrations/052_ProjectionThreadTitleState.ts"),
  ],
  [53, "PullRequestFilesViewed", () => import("./Migrations/053_PullRequestFilesViewed.ts")],
  [
    54,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [55, "OrchestrationV2", () => import("./Migrations/055_OrchestrationV2.ts")],
  [
    56,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"),
  ],
  [57, "ScheduledTaskWebhooks", () => import("./Migrations/057_ScheduledTaskWebhooks.ts")],
  [58, "WebhookRelayDeliveries", () => import("./Migrations/058_WebhookRelayDeliveries.ts")],
  [59, "McpAppModelContext", () => import("./Migrations/059_McpAppModelContext.ts")],
  [
    60,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"),
  ],
  [61, "PullRequestReviewGuides", () => import("./Migrations/061_PullRequestReviewGuides.ts")],
  [62, "ThreadFailureLookupIndex", () => import("./Migrations/062_ThreadFailureLookupIndex.ts")],
  [63, "DropUnusedV1Projections", () => import("./Migrations/063_DropUnusedV1Projections.ts")],
  [
    64,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/064_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [65, "CodexUsageNativeTurnIndex", () => import("./Migrations/065_CodexUsageNativeTurnIndex.ts")],
  [
    66,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/066_RepairClientSettlementTimestamps.ts"),
  ],
  [67, "WebhookDedupe", () => import("./Migrations/067_WebhookDedupe.ts")],
  [68, "ShellStopRequestIndex", () => import("./Migrations/068_ShellStopRequestIndex.ts")],
  [69, "ThreadMessageSearch", () => import("./Migrations/069_ThreadMessageSearch.ts")],
  [70, "PeerLinks", () => import("./Migrations/070_PeerLinks.ts")],
  [71, "PeerLinkFence", () => import("./Migrations/071_PeerLinkFence.ts")],
  [72, "WaitingLinkRequestIndex", () => import("./Migrations/072_WaitingLinkRequestIndex.ts")],
  [73, "ActiveTurnItemIndexes", () => import("./Migrations/073_ActiveTurnItemIndexes.ts")],
  [
    74,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [75, "SubagentDeliveryState", () => import("./Migrations/075_SubagentDeliveryState.ts")],
  [
    76,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/076_ProjectionProjectsPinArchive.ts"),
  ],
  [
    77,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/077_RepairBooleanSettledOverride.ts"),
  ],
  [
    78,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/078_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [
    79,
    "RemovePairingAuthentication",
    () => import("./Migrations/079_RemovePairingAuthentication.ts"),
  ],
  [80, "ScheduledTaskThreadMode", () => import("./Migrations/080_ScheduledTaskThreadMode.ts")],
  [
    81,
    "MobilePushAndWebhookNotifications",
    () => import("./Migrations/081_MobilePushAndWebhookNotifications.ts"),
  ],
  [
    82,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/082_ProjectionProjectsTrackedFolders.ts"),
  ],
  [83, "TaskFolders", () => import("./Migrations/083_TaskFolders.ts")],
  [84, "WorktreePathKeyIndex", () => import("./Migrations/084_WorktreePathKeyIndex.ts")],
  [85, "DeferredSlashCommandIndex", () => import("./Migrations/085_DeferredSlashCommandIndex.ts")],
  [86, "Workflows", () => import("./Migrations/086_Workflows.ts")],
  [87, "ProjectionRunStatusIndex", () => import("./Migrations/087_ProjectionRunStatusIndex.ts")],
  [
    88,
    "ProjectionTurnItemMessageIndex",
    () => import("./Migrations/088_ProjectionTurnItemMessageIndex.ts"),
  ],
  [89, "AgentFeedback", () => import("./Migrations/089_AgentFeedback.ts")],
  [90, "SupersededRunAttemptIndex", () => import("./Migrations/090_SupersededRunAttemptIndex.ts")],
  [91, "WorkflowSkippedRuns", () => import("./Migrations/091_WorkflowSkippedRuns.ts")],
  [92, "WorkflowRunIndexes", () => import("./Migrations/092_WorkflowRunIndexes.ts")],
  [93, "WorkflowRunTags", () => import("./Migrations/093_WorkflowRunTags.ts")],
  [94, "WorkflowMailSender", () => import("./Migrations/094_WorkflowMailSender.ts")],
  [95, "WorkflowPools", () => import("./Migrations/095_WorkflowPools.ts")],
  [96, "WorkflowRunSubject", () => import("./Migrations/096_WorkflowRunSubject.ts")],
  [97, "ForkHistoryMembership", () => import("./Migrations/097_ForkHistoryMembership.ts")],
  [98, "LayoutCommandApprovals", () => import("./Migrations/098_LayoutCommandApprovals.ts")],
  [99, "TurnItemTypeStatusIndex", () => import("./Migrations/099_TurnItemTypeStatusIndex.ts")],
  [100, "ActiveShellIndexIndexes", () => import("./Migrations/100_ActiveShellIndexIndexes.ts")],
  [101, "SubagentSettledIndex", () => import("./Migrations/101_SubagentSettledIndex.ts")],
  [102, "PullRequestThreadIndex", () => import("./Migrations/102_PullRequestThreadIndex.ts")],
  [103, "WorkflowPrunedRunReceipts", () => import("./Migrations/103_WorkflowPrunedRunReceipts.ts")],
  [104, "WorkflowRunTagIndex", () => import("./Migrations/104_WorkflowRunTagIndex.ts")],
  [
    105,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/105_WorkflowRunReferenceLookup.ts"),
  ],
  [
    106,
    "ProjectionRunLastExecutedIndex",
    () => import("./Migrations/106_ProjectionRunLastExecutedIndex.ts"),
  ],
  [
    107,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/107_ScheduledTaskPendingOutcome.ts"),
  ],
  [108, "ScheduledRunPromptIndex", () => import("./Migrations/108_ScheduledRunPromptIndex.ts")],
  [
    109,
    "RunRestartContinuationIndex",
    () => import("./Migrations/109_RunRestartContinuationIndex.ts"),
  ],
  [110, "PendingSettleScripts", () => import("./Migrations/110_PendingSettleScripts.ts")],
  [111, "CleanMessageSearchIndex", () => import("./Migrations/111_CleanMessageSearchIndex.ts")],
  [112, "ProviderTurnAttemptIndex", () => import("./Migrations/112_ProviderTurnAttemptIndex.ts")],
  [113, "CommandReadIndexes", () => import("./Migrations/113_CommandReadIndexes.ts")],
  [
    114,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/114_ProjectionProjectsCustomTitle.ts"),
  ],
  [115, "WorkflowRunResultPreviews", () => import("./Migrations/115_WorkflowRunResultPreviews.ts")],
  [
    116,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/116_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    117,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/117_StripStoredToolOutputImageBytes.ts"),
  ],
  [118, "ReadableMessageSearchText", () => import("./Migrations/118_ReadableMessageSearchText.ts")],
  [119, "ScheduledTaskGateScript", () => import("./Migrations/119_ScheduledTaskGateScript.ts")],
  [
    120,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/120_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [121, "TurnItemConversationIndex", () => import("./Migrations/121_TurnItemConversationIndex.ts")],
  [122, "EffectClaimIndex", () => import("./Migrations/122_EffectClaimIndex.ts")],
  [
    123,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/123_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    124,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/124_TurnItemFoldPlanningIndexes.ts"),
  ],
  [125, "LimitRecoveryWakeIndex", () => import("./Migrations/125_LimitRecoveryWakeIndex.ts")],
  [126, "ThreadWorktreeLookupIndex", () => import("./Migrations/126_ThreadWorktreeLookupIndex.ts")],
  [127, "ScheduledTaskSendMode", () => import("./Migrations/127_ScheduledTaskSendMode.ts")],
  [
    128,
    "SubagentResultTransferIndex",
    () => import("./Migrations/128_SubagentResultTransferIndex.ts"),
  ],
  [129, "EffectOutboxPruneIndex", () => import("./Migrations/129_EffectOutboxPruneIndex.ts")],
  [130, "WorkflowStepThreadIndex", () => import("./Migrations/130_WorkflowStepThreadIndex.ts")],
  [131, "WebhookTaskDueIndex", () => import("./Migrations/131_WebhookTaskDueIndex.ts")],
  [132, "RunUpdatedEventIndex", () => import("./Migrations/132_RunUpdatedEventIndex.ts")],
  [
    133,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/133_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [134, "WorkflowExpiryIndexes", () => import("./Migrations/134_WorkflowExpiryIndexes.ts")],
  [135, "WorkflowRunningStepIndex", () => import("./Migrations/135_WorkflowRunningStepIndex.ts")],
  [136, "FreshContextRunIndex", () => import("./Migrations/136_FreshContextRunIndex.ts")],
  [
    137,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/137_WorkflowRunsParentWaitIndex.ts"),
  ],
  [138, "LiveRunForkIndex", () => import("./Migrations/138_LiveRunForkIndex.ts")],
  [
    139,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/139_ProjectSettledThreadsIndex.ts"),
  ],
  [
    140,
    "TimelineHistoryReadIndexes",
    () => import("./Migrations/140_TimelineHistoryReadIndexes.ts"),
  ],
  [
    141,
    "LegacyCommandReceiptsIndex",
    () => import("./Migrations/141_LegacyCommandReceiptsIndex.ts"),
  ],
  [142, "ThreadMessageCjkSearch", () => import("./Migrations/142_ThreadMessageCjkSearch.ts")],
  [
    143,
    "ProviderThreadNativeIdIndex",
    () => import("./Migrations/143_ProviderThreadNativeIdIndex.ts"),
  ],
  [144, "ProviderTurnUsageIndex", () => import("./Migrations/144_ProviderTurnUsageIndex.ts")],
  [
    145,
    "PendingMergeBackTransferIndex",
    () => import("./Migrations/145_PendingMergeBackTransferIndex.ts"),
  ],
  [146, "RemoteDelegatedTaskIndex", () => import("./Migrations/146_RemoteDelegatedTaskIndex.ts")],
  [147, "TurnPlanningIndexes", () => import("./Migrations/147_TurnPlanningIndexes.ts")],
  [148, "OmpHtmlRender", () => import("./Migrations/148_OmpHtmlRender.ts")],
  [149, "LiveWindowReadIndexes", () => import("./Migrations/149_LiveWindowReadIndexes.ts")],
  [150, "TaskFolderBaseBranch", () => import("./Migrations/150_TaskFolderBaseBranch.ts")],
  [
    151,
    "DeletedThreadWorktreeIndex",
    () => import("./Migrations/151_DeletedThreadWorktreeIndex.ts"),
  ],
  [152, "DeletedThreadIndex", () => import("./Migrations/152_DeletedThreadIndex.ts")],
  [153, "RunProviderInstanceIndex", () => import("./Migrations/153_RunProviderInstanceIndex.ts")],
  [
    154,
    "ProviderAutoUpdateReleases",
    () => import("./Migrations/154_ProviderAutoUpdateReleases.ts"),
  ],
  [
    155,
    "PullRequestWatchCandidateIndex",
    () => import("./Migrations/155_PullRequestWatchCandidateIndex.ts"),
  ],
  [156, "WorkflowStepThreadIndexes", () => import("./Migrations/156_WorkflowStepThreadIndexes.ts")],
  [157, "ContextHandoffWindowIndex", () => import("./Migrations/157_ContextHandoffWindowIndex.ts")],
  [
    158,
    "ScopedMessageSearchThreadTriggers",
    () => import("./Migrations/158_ScopedMessageSearchThreadTriggers.ts"),
  ],
  [159, "RefreshEscapeSearchText", () => import("./Migrations/159_RefreshEscapeSearchText.ts")],
  [160, "WorkflowStudio", () => import("./Migrations/160_WorkflowStudio.ts")],
  [161, "OmpEvalHtmlRender", () => import("./Migrations/161_OmpEvalHtmlRender.ts")],
  [162, "WorkflowCheckpoints", () => import("./Migrations/162_WorkflowCheckpoints.ts")],
  [163, "WorkflowStepMessage", () => import("./Migrations/163_WorkflowStepMessage.ts")],
  [
    164,
    "DeletedThreadCleanupClaims",
    () => import("./Migrations/164_DeletedThreadCleanupClaims.ts"),
  ],
  [165, "ScheduledTaskCreatedFrom", () => import("./Migrations/165_ScheduledTaskCreatedFrom.ts")],
  [
    166,
    "LatestAuthoredMessageIndex",
    () => import("./Migrations/166_LatestAuthoredMessageIndex.ts"),
  ],
  [167, "FewerEventIndexWrites", () => import("./Migrations/167_FewerEventIndexWrites.ts")],
  [168, "ResumingMessageIndex", () => import("./Migrations/168_ResumingMessageIndex.ts")],
  [
    169,
    "RefreshMultilineInlineCodeSearchText",
    () => import("./Migrations/169_RefreshMultilineInlineCodeSearchText.ts"),
  ],
  [
    170,
    "SharedSessionSubagentIndexes",
    () => import("./Migrations/170_SharedSessionSubagentIndexes.ts"),
  ],
  [171, "LaunchNotices", () => import("./Migrations/171_LaunchNotices.ts")],
  [
    172,
    "ScheduledPreparationRetryRevocation",
    () => import("./Migrations/172_ScheduledPreparationRetryRevocation.ts"),
  ],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  60, 62, 64, 66, 68, 69, 72, 73, 74, 88, 99, 111, 117, 118, 121, 124, 132, 140, 142, 144, 147, 148,
  159, 161, 166, 167, 168, 170,
]);

const prefetchMigrationPages = Effect.fn("prefetchMigrationPages")(
  function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin" && platform !== "linux") return false;
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawner)) return false;
    const sql = yield* SqlClient.SqlClient;
    const [db] = yield* sql<{ file: string; bytes: number }>`
      SELECT file, page_count * page_size AS bytes
      FROM pragma_database_list, pragma_page_count, pragma_page_size
      WHERE name = 'main'
    `;
    const MiB = 1024 * 1024;
    if (!db?.file || db.bytes < 128 * MiB) return false;
    const readCommand = (skip: number, count: number) =>
      ChildProcess.make(
        "/bin/dd",
        [`if=${db.file}`, "of=/dev/null", `bs=${MiB}`, `skip=${skip}`, `count=${count}`],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          ...(platform === "linux" ? { forceKillAfter: "2 seconds" } : {}),
        },
      );

    if (platform === "darwin") {
      const totalMemory = yield* HostProcess.TotalMemoryBytes;
      yield* spawner.value.spawn(readCommand(0, Math.floor(totalMemory() / 2 / MiB)));
      return false;
    }

    const available = yield* HostProcess.AvailableMemoryBytes;
    const count = Math.min(
      Math.ceil(db.bytes / (4 * MiB)),
      Math.floor((available() * 0.75) / (4 * MiB)),
    );
    if (count < 1) return false;
    const read = Effect.fn("Migrations.readRange")(function* (skip: number) {
      const code = yield* spawner.value.exitCode(readCommand(skip, count));
      if (code !== 0) return yield* Effect.fail(code);
    });
    yield* Effect.forEach([0, count, 2 * count, 3 * count], read, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.ignore);
    return true;
  },
  Effect.orElseSucceed(() => false),
);

const FIRST_V2_MIGRATION_ID = 55;

// Migrators skip ids up to the highest recorded; reject collisions that would skip V2 schema.
export const assertV2MigrationsCanRun = Effect.fn("assertV2MigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name]));
  const skipped = migrationEntries.flatMap(([id, name]) => {
    if (
      id < FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      (throughId !== undefined && id > throughId)
    )
      return [];
    const recordedName = recordedNames.get(id);
    if (recordedName === name) return [];
    return [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const includesV2 =
    toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID;
  const previewMigrations = includesV2 ? yield* reconcileV2PreviewMigration() : [];
  if (includesV2) {
    yield* assertV2MigrationsCanRun(toMigrationInclusive);
  }
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress);
  const sql = yield* SqlClient.SqlClient;
  const loader = Effect.gen(function* () {
    const rows = yield* sql<{
      readonly latest: number;
    }>`SELECT COALESCE(MAX(migration_id), 0) AS latest FROM effect_sql_migrations`;
    const latest = rows[0]?.latest ?? 0;
    const pending = migrationEntries.filter(
      ([id]) => id > latest && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
    );
    const prefetched =
      latest > 0 && pending.some(([id]) => id === 124 || id === 132 || id === 140 || id === 167)
        ? yield* prefetchMigrationPages()
        : false;
    return pending.map(([id, name, load], index) => {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) || (index === 0 && prefetched) ? { long: true } : {}),
      };
      return [
        id,
        name,
        Effect.promise(load).pipe(
          Effect.map(({ default: migration }) =>
            Effect.gen(function* () {
              if (Option.isSome(progress)) {
                yield* Ref.set(progress.value.current, step);
                yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
              }
              yield* Effect.log(formatDatabaseMigrationProgress(step));
              return yield* migration;
            }),
          ),
        ),
      ] as const;
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new Migrator.MigrationError({
          kind: "BadState",
          message: "Could not read recorded migration ids.",
          cause,
        }),
    ),
  );
  const executedMigrations = [
    ...previewMigrations,
    ...(yield* run({ loader }).pipe(
      Effect.scoped,
      Effect.ensuring(
        Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void,
      ),
    )),
  ];
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);

  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const manifestNames = new Map<number, string>(migrationEntries.map(([id, name]) => [id, name]));
  const divergent = recorded.flatMap((row) => {
    const expected = manifestNames.get(row.migration_id);
    if (expected === undefined) {
      return [`${row.migration_id}:${row.name} (unknown to this build)`];
    }
    return expected === row.name
      ? []
      : [`${row.migration_id}:${row.name} (this build: ${expected})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));
  return executedMigrations;
});
