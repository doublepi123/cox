import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthEnvironmentScope,
  AcpRegistryOperationError,
  type WorkflowRun,
  type WorkflowStep,
  type WorkflowStudioEntry,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadFamily,
  OrchestrationV2WorktreeThreadIds,
  EventId,
  MessageId,
  mcpClientScopes,
  TurnItemId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  WS_METHODS,
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
  WsRpcGroup,
  isListedThreadLineage,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  ServerConfigStreamEvent,
  ServerSettingsUpdateResult,
  applyServerSettingsWirePatch,
  expandCompactServerConfig,
  expandProviderModelCapabilities,
  serverConfigSnapshotDigest,
  type AuthAccessStreamEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2SearchThreadInput,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationProjectShell,
  type ProviderOptionDescriptor,
  type ServerConfig,
  type ServerProvider,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  KEYBINDINGS_DEFAULTS_DIGEST,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import { GitManagerError } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Headers } from "effect/http";
import { type Rpc, RpcGroup, RpcMessage, RpcSerialization, RpcServer } from "effect/rpc";
import {
  applyShellStreamEvents,
  mergeShellSnapshotProjects,
} from "../../../packages/client-runtime/src/state/shellReducer.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as WorkspacePreviewRevisions from "./assets/WorkspacePreviewRevisions.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as AgentSessionImporter from "./project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import * as AntigravityInstallation from "./provider/AntigravityInstallation.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "./checkpointing/CheckpointStore.ts";
import * as CommandOutputHub from "./orchestration-v2/CommandOutputHub.ts";
import * as BuiltInDrivers from "./sourceControl/builtInDrivers.ts";
import * as ThreadViewers from "./orchestration-v2/ThreadViewers.ts";
import * as CodexInstallation from "./provider/CodexInstallation.ts";
import * as DocumentText from "./provider/DocumentText.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "./auth/RpcAuthorization.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import * as ScratchThreadPromotion from "./project/ScratchThreadPromotion.ts";
import * as ThreadWorkspaceService from "./project/ThreadWorkspaceService.ts";
import * as McpAppRequests from "./mcpApps/McpAppRequests.ts";
import * as AgentMcpServers from "./mcp/AgentMcpServers.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  defaultProviderContinuationIdentity,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import * as McpSignIn from "./mcpApps/McpSignIn.ts";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as ModelServiceGateway from "./modelServices/ModelServiceGateway.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as OtlpEndpointCheck from "./observability/OtlpEndpointCheck.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as ProjectSetupScriptRunner from "./project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "./provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ScheduledTasks from "./scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "./workflows/Workflows.ts";
import * as WorkflowRuntime from "./workflows/WorkflowRuntime.ts";
import * as SecretRequests from "./secrets/SecretRequests.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "./sourceControl/SourceControlSignIn.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFolders from "./workspace/WorkspaceFolders.ts";
import * as LayoutCommandApprovalWrites from "./workspace/LayoutCommandApprovalWrites.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { ThreadWorktreeRestore } from "./workspace/restoreMissingWorktree.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as TriageService from "./triage/TriageService.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfigModule from "./config.ts";
import * as Knowledge from "./project/ProjectKnowledge.ts";
import * as Keybindings from "./keybindings.ts";
import * as ProviderInstallation from "./provider/providerInstallation.ts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as ServerSettings from "./serverSettings.ts";
import { USAGE_LIMITS_COMMAND } from "@t3tools/shared/usageLimits";

import * as EventSink from "./orchestration-v2/EventSink.ts";
import { LiveStreamBufferError } from "./orchestration-v2/LiveStreamBudget.ts";
import * as EventStore from "./orchestration-v2/EventStore.ts";
import * as ProjectionMaintenance from "./orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ProjectEnrichment from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import {
  layerWsRpc,
  runGitStackedActionStream,
  sameProvidersIgnoringCheckedAt,
  subscribeOrchestrationV2Shell,
  subscribeOrchestrationV2Thread,
  WS_RPC_SERVER_OPTIONS,
  withLateEditorConfig,
} from "./ws.ts";

const snapshotConfig = (fields: Partial<ServerConfig>) =>
  ({ availableEditors: [], settings: {}, ...fields }) as unknown as ServerConfig;

const settingsUpdated = (settings: object): ServerConfigStreamEvent => ({
  version: 1,
  type: "settingsUpdated",
  payload: { settings: settings as ServerConfig["settings"] },
});

it.effect("resends late editors without rolling back updates already sent", () =>
  Effect.gen(function* () {
    const settingsSent = yield* Deferred.make<void>();
    const events = yield* withLateEditorConfig(
      snapshotConfig({ settings: { enableProviderUpdateChecks: true } as never }),
      Stream.make(settingsUpdated({ enableProviderUpdateChecks: false })),
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () =>
          Deferred.await(settingsSent).pipe(Effect.as("file-explorer" as const)),
      },
    ).pipe(
      Stream.tap((event) =>
        event.type === "settingsUpdated" ? Deferred.succeed(settingsSent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );

    const [first, second] = Array.from(events);
    assert.equal(events.length, 2);
    assert.equal(first?.type, "settingsUpdated");
    assert.equal(second?.type, "snapshot");
    if (second?.type === "snapshot") {
      assert.deepEqual(second.config.availableEditors, ["file-manager"]);
      assert.equal(second.config.shellRevealInFileManagerKind, "file-explorer");
      assert.deepEqual(second.config.settings, { enableProviderUpdateChecks: false } as never);
    }
  }),
);

it.effect("resends a file manager reveal kind that missed the snapshot", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed("file-explorer"),
      },
    ).pipe(Stream.runCollect);

    const [late] = Array.from(events);
    assert.equal(events.length, 1);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

const ReplayTestLayer = OrchestrationEventStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.live.each(["thread", "shell"] as const)(
  "%s resume skips unknown types, synchronizes, and receives the live tail",
  (scope) =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-01-05T00:00:00.000Z";
      const threadId = ThreadId.make("thread:replay");
      const projectId = ProjectId.make("project:replay");
      const project = {
        id: projectId,
        title: "Replay",
        workspaceRoot: "/tmp/replay",
        defaultModelSelection: null,
        scripts: [],
        createdAt: now,
        updatedAt: now,
      } satisfies OrchestrationProjectShell;
      const insert = (version: number, unknown = false) => sql<{ sequence: number }>`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`replay:${version}`}, ${scope === "thread" ? "thread" : "project"},
          ${scope === "thread" ? threadId : projectId}, ${version},
          ${unknown ? "future.event" : scope === "thread" ? "provider-session.detached" : "project.meta-updated"},
          ${now}, 'server', ${JSON.stringify(
            scope === "thread"
              ? { providerSessionId: "session:replay", detachedAt: now }
              : { projectId, updatedAt: now },
          )}, '{}', 2
        ) RETURNING sequence
      `;
      const [before] = yield* insert(0);
      yield* insert(1, true);
      const [after] = yield* insert(2);
      const [highWater] = yield* insert(3, true);
      const updates = yield* PubSub.unbounded();
      let liveSequence = 0;
      const consume = <A extends { readonly kind: string; readonly sequence?: number }, E, R>(
        stream: Stream.Stream<A, E, R>,
      ) =>
        stream.pipe(
          Stream.tap((item) =>
            Effect.gen(function* () {
              if (item.kind !== "synchronized") return;
              const [live] = yield* insert(4);
              liveSequence = live!.sequence;
              const events = yield* store
                .readApplicationEvents({
                  afterSequence: highWater!.sequence,
                  throughSequence: liveSequence,
                })
                .pipe(Stream.runCollect);
              yield* store.publishCommitted(events);
            }),
          ),
          Stream.takeUntil((item) => item.sequence === liveSequence),
          Stream.map((item) => ({ kind: item.kind as string, sequence: item.sequence })),
          Stream.runCollect,
        );
      const subscription = Effect.gen(function* () {
        return scope === "thread"
          ? yield* subscribeOrchestrationV2Thread({
              threadId,
              afterSequence: before!.sequence,
              requestCompletionMarker: true,
            }).pipe(Effect.flatMap(consume))
          : yield* subscribeOrchestrationV2Shell({
              afterSequence: before!.sequence,
              requestCompletionMarker: true,
            }).pipe(Effect.flatMap(consume));
      });
      const items = yield* subscription.pipe(
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          ensureLegacyTranscript: () => Effect.void,
          getShellSnapshot: () => Effect.die("shell resume must not load a full snapshot"),
          listActiveSubagentThreadIds: () => Effect.succeed([]),
          streamStoredEventsFrom: (
            input: Parameters<
              ThreadManagement.ThreadManagementService["Service"]["streamStoredEventsFrom"]
            >[0],
          ) => {
            assert.equal(input?.afterSequence, highWater!.sequence);
            return store
              .streamApplicationEvents({ afterSequence: input?.afterSequence ?? 0 })
              .pipe(
                Stream.filter((event): event is OrchestrationV2StoredEvent => "event" in event),
              );
          },
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(ProjectService.ProjectService, {
          getShell: () => Effect.succeedSome(project),
        } as unknown as ProjectService.ProjectService["Service"]),
        Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
          subscribeChanges: PubSub.subscribe(updates),
        } as ProjectEnrichment.ProjectEnrichmentService["Service"]),
      );
      assert.deepEqual(
        items.map((item) => item.kind),
        scope === "thread"
          ? ["event", "synchronized", "event"]
          : ["project.updated", "synchronized", "project.updated"],
      );
      assert.deepEqual(
        items.flatMap((item) => (item.sequence === undefined ? [] : [item.sequence])),
        [after!.sequence, liveSequence],
      );
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// A cursor at the high-water missed nothing, so resuming must not read the log again; it gets
// the project identities and the marker, then the live tail.
it.effect("shell resume at its own high-water replays nothing and synchronizes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-05T00:00:00.000Z";
    const projectId = ProjectId.make("project:idle");
    const [last] = yield* sql<{ sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        'idle:0', 'project', ${projectId}, 0, 'project.meta-updated',
        ${now}, 'server', ${JSON.stringify({ projectId, updatedAt: now })}, '{}', 2
      ) RETURNING sequence
    `;
    const project = {
      id: projectId,
      title: "Idle",
      workspaceRoot: "/tmp/idle",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    } satisfies OrchestrationProjectShell;
    const events = yield* OrchestrationEventStore.OrchestrationEventStore;
    const items = yield* subscribeOrchestrationV2Shell({
      afterSequence: last!.sequence,
      requestCompletionMarker: true,
    }).pipe(
      Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, {
        ...events,
        readApplicationEvents: () =>
          Stream.die(new Error("A cursor at the head has no events to replay")),
      }),
      Effect.flatMap((stream) =>
        stream.pipe(
          Stream.takeUntil((item) => item.kind === "synchronized"),
          Stream.map((item) => item.kind),
          Stream.runCollect,
        ),
      ),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        listActiveSubagentThreadIds: () => Effect.succeed([]),
        readShellSnapshot: () => Effect.die("shell resume must not load a full snapshot"),
        listActiveShellIndex: () => Effect.die("shell resume must not load a full snapshot"),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        listShells: () => Effect.succeed([project]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(
        ProjectService.ProjectService,
        {} as ProjectService.ProjectService["Service"],
      ),
      Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
        subscribeChanges: PubSub.subscribe(yield* PubSub.unbounded()),
        getAvailable: () =>
          Effect.succeed({
            repositoryIdentity: null,
            faviconPath: null,
            repositoryIdentityResolved: true,
          }),
      } as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"]),
    );
    assert.deepEqual(Array.from(items), ["snapshot", "synchronized"]);
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("coalesces streaming replay before synchronization and the live tail", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:streaming-replay");
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (version: number, text: string, streaming: boolean) => sql<{
      sequence: number;
    }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`streaming-replay:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
        ${now}, 'server', ${JSON.stringify({
          createdBy: "agent",
          creationSource: "web",
          id: "message:streaming-replay",
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant",
          text,
          attachments: [],
          streaming,
          createdAt: now,
          updatedAt: now,
        })}, '{}', 2
      ) RETURNING sequence
    `;
    yield* insert(0, "H", true);
    yield* insert(1, "He", true);
    const [latest] = yield* insert(2, "Hello", true);
    const [completed] = yield* insert(3, "Hello!", false);
    const items = yield* subscribeOrchestrationV2Thread({
      threadId,
      afterSequence: 0,
      requestCompletionMarker: true,
    }).pipe(
      Effect.flatMap(Stream.runCollect),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () =>
          Stream.unwrap(
            insert(4, "Next", false).pipe(
              Effect.map(() =>
                store.readAgentEvents({ threadId, afterSequence: completed!.sequence }),
              ),
            ),
          ),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
    assert.deepEqual(
      items.map((item) =>
        item.kind === "event"
          ? [item.sequence, item.event.type === "message.updated" ? item.event.payload.text : null]
          : [item.kind],
      ),
      [
        [latest!.sequence, "Hello"],
        [completed!.sequence, "Hello!"],
        ["synchronized"],
        [completed!.sequence + 1, "Next"],
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

const streamFailureCases: ReadonlyArray<
  readonly [name: string, makeCause: (overflow: LiveStreamBufferError) => unknown, marked: boolean]
> = [
  ["direct live buffer overflow", (overflow) => overflow, true],
  [
    "event sink stream error wrapping live buffer overflow",
    (overflow) => new EventSink.EventSinkStreamError({ cause: overflow }),
    true,
  ],
  [
    "orchestrator stream error wrapping live buffer overflow",
    (overflow) =>
      new Orchestrator.OrchestratorDomainEventStreamError({
        cause: new EventSink.EventSinkStreamError({ cause: overflow }),
      }),
    true,
  ],
  [
    "event sink stream error wrapping another error",
    () => new EventSink.EventSinkStreamError({ cause: new Error("database unavailable") }),
    false,
  ],
  [
    "unrelated error mentioning the live buffer",
    () => new Error("LiveStreamBufferError: the live event buffer is full"),
    false,
  ],
];

it.effect.each(streamFailureCases)(
  "thread stream failure marks only a real live buffer overflow: %s",
  ([, makeCause, marked]) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:stream-overflow-marker");
      const overflow = new LiveStreamBufferError({
        message: "The live event buffer is full. Resume from the last received sequence.",
      });
      const cause = makeCause(overflow);
      const error = yield* subscribeOrchestrationV2Thread({
        threadId,
        afterSequence: 0,
        requestCompletionMarker: true,
      }).pipe(
        Effect.flatMap(Stream.runDrain),
        Effect.flip,
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          ensureLegacyTranscript: () => Effect.void,
          streamStoredEventsFrom: () => Stream.fail(cause),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, {
          eventLogId: "test-log",
          holdsCursor: () => true,
          latestAgentSequence: () => Effect.succeed(1),
          getAgentReplayStats: () =>
            Effect.succeed({ eventCount: 0, rawPayloadBytes: 0, hasCreateEvent: false }),
          readAgentEvents: () => Stream.empty,
        } as unknown as OrchestrationEventStore.OrchestrationEventStore["Service"]),
      );
      assert.strictEqual(error._tag, "OrchestrationV2GetThreadProjectionError");
      assert.strictEqual(error.cause, cause);
      assert.strictEqual(error.liveBufferOverflow === true, marked);
    }),
);

it.effect("shell groups read distinct threads once and keep each event's own sequence", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (aggregateKind: "thread" | "project", streamId: string, version: number) =>
      sql<{ sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`shell-group:${streamId}:${version}`}, ${aggregateKind}, ${streamId}, ${version},
        ${aggregateKind === "thread" ? "provider-session.detached" : "project.meta-updated"},
        ${now}, 'server', ${JSON.stringify(
          aggregateKind === "thread"
            ? { providerSessionId: "session:shell-group", detachedAt: now }
            : { projectId: streamId, updatedAt: now },
        )}, '{}', 2
      ) RETURNING sequence
    `.pipe(Effect.map(([row]) => row!.sequence));
    const shell = (id: string, archivedAt: string | null = null) =>
      ({ id: ThreadId.make(id), archivedAt }) as unknown as OrchestrationV2ThreadShell;
    const project = {
      id: ProjectId.make("project:group"),
    } as unknown as OrchestrationProjectShell;

    const after = yield* insert("project", "project:before", 0);
    yield* insert("thread", "thread:active", 0);
    const archived = yield* insert("thread", "thread:archived", 0);
    const projectUpdated = yield* insert("project", project.id, 0);
    const active = yield* insert("thread", "thread:active", 1);
    const missing = yield* insert("thread", "thread:missing", 0);

    const shellReads: Array<ReadonlyArray<string> | undefined> = [];
    let batchFails = false;
    const collect = (afterSequence: number) =>
      subscribeOrchestrationV2Shell({ afterSequence, requestCompletionMarker: true }).pipe(
        Effect.flatMap((stream) =>
          stream.pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
        ),
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          listActiveSubagentThreadIds: () => Effect.succeed([]),
          getShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.suspend(() => {
              shellReads.push(options?.threadIds);
              return batchFails
                ? Effect.fail("batch failed")
                : Effect.succeed({
                    schemaVersion: 1,
                    snapshotSequence: Number.MAX_SAFE_INTEGER,
                    threads: [shell("thread:active")],
                    archivedThreads: [shell("thread:archived", now)],
                  });
            }),
          getThreadShell: (threadId: string) =>
            Effect.sync(() => {
              shellReads.push([`scalar:${threadId}`]);
              return threadId === "thread:missing"
                ? null
                : shell(threadId, threadId === "thread:archived" ? now : null);
            }),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(ProjectService.ProjectService, {
          getShell: () => Effect.succeedSome(project),
        } as unknown as ProjectService.ProjectService["Service"]),
        Effect.provideServiceEffect(
          ProjectEnrichment.ProjectEnrichmentService,
          PubSub.unbounded().pipe(
            Effect.map(
              (changes) =>
                ({
                  subscribeChanges: PubSub.subscribe(changes),
                }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
            ),
          ),
        ),
      );

    const collectSummary = (afterSequence: number) =>
      collect(afterSequence).pipe(
        Effect.map((items) =>
          items.flatMap((item): ReadonlyArray<ReadonlyArray<string | number>> =>
            item.kind === "thread.updated"
              ? [[item.kind, item.sequence, item.thread.id]]
              : item.kind === "thread.removed"
                ? [[item.kind, item.sequence, item.threadId]]
                : item.kind === "project.updated"
                  ? [[item.kind, item.sequence, item.project.id]]
                  : [],
          ),
        ),
      );
    const expectedGroup = [
      ["thread.removed", archived, "thread:archived"],
      ["project.updated", projectUpdated, project.id],
      ["thread.updated", active, "thread:active"],
      ["thread.removed", missing, "thread:missing"],
    ];

    assert.deepEqual(yield* collectSummary(after), expectedGroup);
    assert.deepEqual(shellReads, [["thread:archived", "thread:active", "thread:missing"]]);

    shellReads.length = 0;
    assert.deepEqual(yield* collectSummary(active), [
      ["thread.removed", missing, "thread:missing"],
    ]);
    assert.deepEqual(shellReads, [["scalar:thread:missing"]]);

    shellReads.length = 0;
    batchFails = true;
    assert.deepEqual(yield* collectSummary(after), expectedGroup);
    assert.deepEqual(shellReads, [
      ["thread:archived", "thread:active", "thread:missing"],
      ["scalar:thread:archived"],
      ["scalar:thread:active"],
      ["scalar:thread:missing"],
    ]);

    // Past the event replay's cap, the published-event log replays one row per changed key.
    let longGapHead = 0;
    for (let version = 2; version < 1_200; version++) {
      longGapHead = yield* insert("thread", "thread:active", version);
    }
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    yield* store.publishCommitted(
      yield* store
        .readApplicationEvents({ afterSequence: 0, throughSequence: longGapHead })
        .pipe(Stream.runCollect),
    );
    shellReads.length = 0;
    batchFails = false;
    const longGapItems = Array.from(yield* collect(after));
    assert.deepEqual(
      longGapItems.flatMap((item): ReadonlyArray<ReadonlyArray<string | number>> =>
        item.kind === "thread.updated"
          ? [[item.kind, item.sequence, item.thread.id]]
          : item.kind === "thread.removed"
            ? [[item.kind, item.sequence, item.threadId]]
            : item.kind === "project.updated"
              ? [[item.kind, item.sequence, item.project.id]]
              : [],
      ),
      [
        ["thread.removed", archived, "thread:archived"],
        ["project.updated", projectUpdated, project.id],
        ["thread.removed", missing, "thread:missing"],
        ["thread.updated", longGapHead, "thread:active"],
      ],
    );
    assert.deepEqual(longGapItems.at(-1), {
      kind: "synchronized",
      throughSequence: longGapHead,
      eventLogId: store.eventLogId,
    });
    assert.deepEqual(shellReads, [["thread:archived", "thread:missing", "thread:active"]]);
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect(
  "shell replay certifies highWater on synchronized so filtered gaps do not force a reload",
  () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-27T00:00:00.000Z";
      const subagentId = ThreadId.make("thread:filtered-subagent");
      const projectId = ProjectId.make("project:filtered-replay");
      const project = {
        id: projectId,
        title: "Filtered",
        workspaceRoot: "/tmp/filtered",
        defaultModelSelection: null,
        scripts: [],
        createdAt: now,
        updatedAt: now,
      } satisfies OrchestrationProjectShell;
      let nextVersion = 0;
      const insertProject = (sequence?: number) =>
        sequence === undefined
          ? sql<{ sequence: number }>`
              INSERT INTO orchestration_events (
                event_id, aggregate_kind, stream_id, stream_version, event_type,
                occurred_at, actor_kind, payload_json, metadata_json, application_event_version
              ) VALUES (
                ${`filtered-replay:project:${nextVersion}`}, 'project', ${projectId}, ${nextVersion++},
                'project.meta-updated', ${now}, 'server',
                ${JSON.stringify({ projectId, updatedAt: now })}, '{}', 2
              ) RETURNING sequence
            `.pipe(Effect.map(([row]) => row!.sequence))
          : sql<{ sequence: number }>`
              INSERT INTO orchestration_events (
                sequence, event_id, aggregate_kind, stream_id, stream_version, event_type,
                occurred_at, actor_kind, payload_json, metadata_json, application_event_version
              ) VALUES (
                ${sequence}, ${`filtered-replay:project:${nextVersion}`}, 'project', ${projectId}, ${nextVersion++},
                'project.meta-updated', ${now}, 'server',
                ${JSON.stringify({ projectId, updatedAt: now })}, '{}', 2
              ) RETURNING sequence
            `.pipe(Effect.map(([row]) => row!.sequence));
      const insertFilteredSubagentMessages = (count: number) =>
        sql.withTransaction(
          Effect.gen(function* () {
            let last = 0;
            for (let index = 0; index < count; index++) {
              const version = nextVersion++;
              const [row] = yield* sql<{ sequence: number }>`
                INSERT INTO orchestration_events (
                  event_id, aggregate_kind, stream_id, stream_version, event_type,
                  occurred_at, actor_kind, payload_json, metadata_json, application_event_version
                ) VALUES (
                  ${`filtered-replay:subagent:${version}`}, 'thread', ${subagentId}, ${version},
                  'message.updated', ${now}, 'server', ${JSON.stringify({
                    createdBy: "agent",
                    creationSource: "web",
                    id: `message:filtered:${version}`,
                    threadId: subagentId,
                    runId: null,
                    nodeId: null,
                    role: "assistant",
                    text: "delta",
                    attachments: [],
                    streaming: true,
                    createdAt: now,
                    updatedAt: now,
                  })}, '{}', 2
                ) RETURNING sequence
              `;
              last = row!.sequence;
            }
            return last;
          }),
        );

      const baseline = yield* insertProject(10_000);
      assert.equal(baseline, 10_000);
      const afterFiltered = yield* insertFilteredSubagentMessages(900);
      assert.equal(afterFiltered, 10_900);

      const runShell = (
        input: Parameters<typeof subscribeOrchestrationV2Shell>[0],
        eventStore: OrchestrationEventStore.OrchestrationEventStore["Service"] = {
          ...store,
          streamProjectedApplicationEvents: () => Stream.empty,
        },
      ) =>
        subscribeOrchestrationV2Shell(input).pipe(
          Effect.flatMap(Stream.runCollect),
          Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, eventStore),
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            listActiveSubagentThreadIds: () => Effect.succeed([subagentId]),
            listActiveShellIndex: () => Effect.succeed([]),
            readShellSnapshot: () =>
              Effect.succeed(
                Effect.succeed({
                  schemaVersion: 2,
                  snapshotSequence: afterFiltered,
                  threads: [],
                  archivedThreads: [],
                }),
              ),
          } as unknown as ThreadManagement.ThreadManagementService["Service"]),
          Effect.provideService(ProjectStore.ProjectStoreV2, {
            listShells: () => Effect.succeed([]),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          Effect.provideService(ProjectService.ProjectService, {
            getShell: () => Effect.succeedSome(project),
          } as unknown as ProjectService.ProjectService["Service"]),
          Effect.provideServiceEffect(
            ProjectEnrichment.ProjectEnrichmentService,
            PubSub.unbounded().pipe(
              Effect.tap(PubSub.shutdown),
              Effect.map(
                (changes) =>
                  ({
                    subscribeChanges: PubSub.subscribe(changes),
                  }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
              ),
            ),
          ),
        );

      // 1. 900 filtered subagent events emit only a verified synchronized marker at 10,900.
      const firstResume = Array.from(
        yield* runShell({
          afterSequence: baseline,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(firstResume, [
        { kind: "synchronized", throughSequence: 10_900, eventLogId: store.eventLogId },
      ]);

      // Idle resume at highWater omits throughSequence.
      const idleResume = Array.from(
        yield* runShell({
          afterSequence: afterFiltered,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(idleResume, [{ kind: "synchronized", eventLogId: store.eventLogId }]);

      // Full snapshot omits throughSequence on synchronized (snapshot already carries snapshotSequence).
      const fullSnapshot = Array.from(
        yield* runShell({
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        fullSnapshot.map((item) => (item.kind === "synchronized" ? item : { kind: item.kind })),
        [{ kind: "snapshot" }, { kind: "synchronized", eventLogId: store.eventLogId }],
      );

      // Old client omitting requestCompletionMarker receives no synchronized marker.
      const legacyClient = Array.from(
        yield* runShell({
          afterSequence: baseline,
        }),
      );
      assert.deepEqual(legacyClient, []);

      // 2. 101 more events push the gap from baseline to 1,001 (> 1,000), including one visible delta.
      const visible = yield* insertProject();
      const afterSecondGap = yield* insertFilteredSubagentMessages(100);
      assert.equal(afterSecondGap, 11_001);

      // Resuming from the certified 10,900 delivers the visible delta strictly before synchronized(11,001).
      const secondResume = Array.from(
        yield* runShell({
          afterSequence: afterFiltered,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        secondResume.map((item) =>
          item.kind === "project.updated" ? { kind: item.kind, sequence: item.sequence } : item,
        ),
        [
          { kind: "project.updated", sequence: visible },
          { kind: "synchronized", throughSequence: 11_001, eventLogId: store.eventLogId },
        ],
      );

      // Without the advanced cursor, baseline (10,000) takes the authoritative snapshot instead.
      const staleResume = Array.from(
        yield* runShell({
          afterSequence: baseline,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        staleResume.map((item) => (item.kind === "synchronized" ? item : { kind: item.kind })),
        [{ kind: "snapshot" }, { kind: "synchronized", eventLogId: store.eventLogId }],
      );

      // 3. A mid-replay projection failure fails the stream and never emits synchronized.
      const runFailingReplay = (afterSequence: number) =>
        Effect.gen(function* () {
          const emittedBeforeFailure: Array<unknown> = [];
          const exit = yield* subscribeOrchestrationV2Shell({
            afterSequence,
            requestCompletionMarker: true,
          }).pipe(
            Effect.flatMap((stream) =>
              stream.pipe(
                Stream.tap((item) =>
                  Effect.sync(() => {
                    emittedBeforeFailure.push(item);
                  }),
                ),
                Stream.runDrain,
              ),
            ),
            Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, {
              ...store,
              streamProjectedApplicationEvents: () => Stream.empty,
            }),
            Effect.provideService(ThreadManagement.ThreadManagementService, {
              listActiveSubagentThreadIds: () => Effect.succeed([subagentId]),
            } as unknown as ThreadManagement.ThreadManagementService["Service"]),
            Effect.provideService(ProjectStore.ProjectStoreV2, {
              listShells: () => Effect.succeed([]),
            } as unknown as ProjectStore.ProjectStoreV2["Service"]),
            Effect.provideService(ProjectService.ProjectService, {
              getShell: () => Effect.fail("project read failed"),
            } as unknown as ProjectService.ProjectService["Service"]),
            Effect.provideServiceEffect(
              ProjectEnrichment.ProjectEnrichmentService,
              PubSub.unbounded().pipe(
                Effect.map(
                  (changes) =>
                    ({
                      subscribeChanges: PubSub.subscribe(changes),
                    }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
                ),
              ),
            ),
            Effect.exit,
          );
          assert.isTrue(Exit.isFailure(exit));
          assert.deepEqual(emittedBeforeFailure, []);
        });
      yield* runFailingReplay(afterFiltered);

      // 4. Changed-key replay (> 1,000 events in ShellChangeLog) certifies throughSequence on
      //    both visible+filtered and all-filtered/empty replays, and never on failed or evicted resumes.
      const publishRange = (fromExclusive: number, throughInclusive: number) =>
        store
          .readApplicationEvents({
            afterSequence: fromExclusive,
            throughSequence: throughInclusive,
          })
          .pipe(Stream.runCollect, Effect.flatMap(store.publishCommitted));
      yield* publishRange(baseline - 1, afterSecondGap);

      const changesWithVisible = Array.from(
        yield* runShell({
          afterSequence: baseline,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        changesWithVisible.map((item) =>
          item.kind === "project.updated" ? { kind: item.kind, sequence: item.sequence } : item,
        ),
        [
          { kind: "project.updated", sequence: visible },
          { kind: "synchronized", throughSequence: afterSecondGap, eventLogId: store.eventLogId },
        ],
      );

      // Changed-key replay mid-projection failure never emits synchronized.
      yield* runFailingReplay(baseline);

      // Purely filtered > 1,000-event changed-key replay emits only synchronized(throughSequence).
      const afterLongFiltered = yield* insertFilteredSubagentMessages(1_050);
      yield* publishRange(afterSecondGap, afterLongFiltered);
      const changesAllFiltered = Array.from(
        yield* runShell({
          afterSequence: afterSecondGap,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(changesAllFiltered, [
        { kind: "synchronized", throughSequence: afterLongFiltered, eventLogId: store.eventLogId },
      ]);

      // Oversize event replay falls back to verified changed-key replay when covered, or refuses when not.
      const oversizeStore: OrchestrationEventStore.OrchestrationEventStore["Service"] = {
        ...store,
        streamProjectedApplicationEvents: () => Stream.empty,
        getReplayStats: () => Effect.succeed({ eventCount: 1, rawPayloadBytes: 9 * 1024 * 1024 }),
      };
      const oversizeCovered = Array.from(
        yield* runShell(
          {
            afterSequence: afterSecondGap,
            requestCompletionMarker: true,
          },
          oversizeStore,
        ),
      );
      assert.deepEqual(oversizeCovered, [
        { kind: "synchronized", throughSequence: afterLongFiltered, eventLogId: store.eventLogId },
      ]);

      // Evicting the cursor from ShellChangeLog (> 50 distinct keys) forces snapshot-required or an
      // authoritative snapshot without throughSequence.
      const evictedHead = yield* sql.withTransaction(
        Effect.gen(function* () {
          let last = afterLongFiltered;
          for (let index = 0; index < 51; index++) {
            const evictProjectId = ProjectId.make(`project:evict:${index}`);
            const version = nextVersion++;
            const [row] = yield* sql<{ sequence: number }>`
              INSERT INTO orchestration_events (
                event_id, aggregate_kind, stream_id, stream_version, event_type,
                occurred_at, actor_kind, payload_json, metadata_json, application_event_version
              ) VALUES (
                ${`filtered-replay:evict:${version}`}, 'project', ${evictProjectId}, 0,
                'project.meta-updated', ${now}, 'server',
                ${JSON.stringify({ projectId: evictProjectId, updatedAt: now })}, '{}', 2
              ) RETURNING sequence
            `;
            last = row!.sequence;
          }
          return last;
        }),
      );
      yield* publishRange(afterLongFiltered, evictedHead);
      const evictedRefused = Array.from(
        yield* runShell({
          afterSequence: baseline,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        evictedRefused.map((item) => (item.kind === "synchronized" ? item : { kind: item.kind })),
        [{ kind: "snapshot" }, { kind: "synchronized", eventLogId: store.eventLogId }],
      );
      const evictedSnapshot = Array.from(
        yield* runShell({
          afterSequence: baseline,
          requestCompletionMarker: true,
        }),
      );
      assert.deepEqual(
        evictedSnapshot.map((item) => (item.kind === "synchronized" ? item : { kind: item.kind })),
        [{ kind: "snapshot" }, { kind: "synchronized", eventLogId: store.eventLogId }],
      );
      const oversizeEvicted = Array.from(
        yield* runShell(
          {
            afterSequence: afterLongFiltered,
            requestCompletionMarker: true,
          },
          oversizeStore,
        ),
      );
      assert.deepEqual(
        oversizeEvicted.map((item) => (item.kind === "synchronized" ? item : { kind: item.kind })),
        [{ kind: "snapshot" }, { kind: "synchronized", eventLogId: store.eventLogId }],
      );
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// Shell updates batch through `Stream.groupedWithin`, whose window needs real time to close.
it.live.each(["events", "changes", "live", "live-compact-deltas"] as const)(
  "a nested child that wakes after filtered events reaches its root on the client (%s)",
  (mode) =>
    Effect.gen(function* () {
      const compactDeltas = mode === "live-compact-deltas";
      const isLiveWake = mode === "live" || compactDeltas;
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-12-05T00:00:00.000Z";
      const versions = new Map<string, number>();
      const insert = (threadId: ThreadId, transcript = false) => {
        const version = versions.get(threadId) ?? 0;
        versions.set(threadId, version + 1);
        return sql<{ sequence: number }>`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${`wake:${threadId}:${version}`}, 'thread', ${threadId}, ${version},
            ${transcript ? "message.updated" : "provider-session.detached"}, ${now}, 'server',
            ${JSON.stringify(
              transcript
                ? {
                    createdBy: "agent",
                    creationSource: "web",
                    id: `message:wake:${version}`,
                    threadId,
                    runId: null,
                    nodeId: null,
                    role: "assistant",
                    text: "Working",
                    attachments: [],
                    streaming: true,
                    createdAt: now,
                    updatedAt: now,
                  }
                : { providerSessionId: "session:wake", detachedAt: now },
            )}, '{}', 2
          ) RETURNING sequence
        `.pipe(Effect.map(([row]) => row!.sequence));
      };
      const publish = (afterSequence: number) =>
        Effect.gen(function* () {
          yield* store.publishCommitted(
            yield* store
              .readApplicationEvents({
                afterSequence,
                throughSequence: yield* store.latestApplicationSequence,
              })
              .pipe(Stream.runCollect),
          );
        });
      const shell = (id: string, parent: string | null, title: string | null = null) =>
        ({
          id: ThreadId.make(id),
          projectId: ProjectId.make("project:wake"),
          title: title ?? id,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          pinnedAt: null,
          snoozedUntil: null,
          lineage: {
            parentThreadId: parent === null ? null : ThreadId.make(parent),
            relationshipToParent: parent === null ? null : "subagent",
            rootThreadId: ThreadId.make("thread:root"),
          },
          status: "completed",
          activityRunStatus: title === null ? null : "running",
          pendingRuntimeRequest: null,
          pendingBackgroundTasks: [],
        }) as unknown as OrchestrationV2ThreadShell;
      const root = shell("thread:root", null);
      const middle = shell("thread:middle", "thread:root");
      let child = shell("thread:child", "thread:middle");
      const rows = () => [root, middle, child];
      const work = (title: string) =>
        Effect.suspend(() => {
          child = shell("thread:child", "thread:middle", title);
          return insert(child.id);
        });

      // The client holds a trimmed snapshot: the dormant middle and child are left out.
      const cursor = yield* insert(root.id);
      const filtered = mode === "changes" ? 1_100 : 10;
      for (let index = 0; index < filtered; index++) yield* insert(child.id, true);
      let wake = isLiveWake ? 0 : yield* work("Working");
      const highWater = yield* store.latestApplicationSequence;
      // Leave the log cold in the stored-event case, as after a server restart.
      if (mode !== "events") yield* publish(0);

      let again = 0;
      const items = yield* subscribeOrchestrationV2Shell({
        afterSequence: cursor,
        requestCompletionMarker: true,
        omitIdleSubagents: true,
        omitOlderSettled: true,
        ...(compactDeltas ? { compactShell: true, compactIds: true, acceptShellDeltas: true } : {}),
      }).pipe(
        Effect.flatMap((stream) =>
          stream.pipe(
            Stream.tap((item) =>
              Effect.gen(function* () {
                if (isLiveWake && item.kind === "synchronized") {
                  wake = yield* work("Working");
                  yield* publish(highWater);
                } else if (
                  again === 0 &&
                  wake > 0 &&
                  (item.kind === "snapshot" || ("sequence" in item && item.sequence >= wake))
                ) {
                  // The child works on, so the chain the client now holds is enough.
                  const before = yield* store.latestApplicationSequence;
                  again = yield* work("Still working");
                  yield* publish(before);
                }
              }),
            ),
            Stream.takeUntil((item) => "sequence" in item && item.sequence === again),
            Stream.runCollect,
          ),
        ),
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          listActiveSubagentThreadIds: () => Effect.succeed([middle.id, child.id]),
          getThreadShell: (threadId: string) =>
            Effect.sync(() => rows().find((row) => row.id === threadId) ?? null),
          getShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.sync(() => ({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: rows().filter((row) => options?.threadIds?.includes(row.id) ?? true),
              archivedThreads: [],
            })),
          listActiveShellIndex: () =>
            Effect.sync(() =>
              rows().map((row) => ({
                ...row,
                mayBeLive: row.activityRunStatus !== null,
                hasRemoteTasks: false,
              })),
            ),
          readShellSnapshot: (options: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.succeed(
              Effect.sync(() => ({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads: rows().filter((row) => options.threadIds?.includes(row.id) ?? true),
                archivedThreads: [],
              })),
            ),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(
          ProjectService.ProjectService,
          {} as unknown as ProjectService.ProjectService["Service"],
        ),
        Effect.provideServiceEffect(
          ProjectEnrichment.ProjectEnrichmentService,
          PubSub.unbounded().pipe(
            Effect.map(
              (changes) =>
                ({
                  subscribeChanges: PubSub.subscribe(changes),
                }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
            ),
          ),
        ),
      );

      // The client's reducer commits a cursor after each item, and the completion marker moves it
      // past the filtered events it certifies.
      let held: OrchestrationV2ShellSnapshot = {
        schemaVersion: 1,
        snapshotSequence: cursor,
        projects: [],
        threads: [root],
        archivedThreads: [],
      };
      for (const item of items) {
        if (item.kind === "snapshot") {
          held = mergeShellSnapshotProjects(held, item.snapshot);
        } else if (item.kind === "synchronized" && item.throughSequence !== undefined) {
          held = {
            ...held,
            snapshotSequence: Math.max(held.snapshotSequence, item.throughSequence),
          };
        } else if ("sequence" in item) {
          held = applyShellStreamEvents(held, [item]);
        }
      }
      const byId = new Map(held.threads.map((thread) => [thread.id, thread] as const));
      let listed = byId.get(child.id);
      while (listed?.lineage.parentThreadId != null && !isListedThreadLineage(listed.lineage)) {
        listed = byId.get(listed.lineage.parentThreadId);
      }
      assert.equal(listed?.id, root.id);
      assert.equal(byId.get(child.id)?.title, "Still working");
      // One snapshot carries the chain; the child's next update goes out alone.
      const kinds = items.map((item) =>
        item.kind === "thread.updated"
          ? `${item.thread.id}@${item.sequence}`
          : item.kind === "thread.patched"
            ? `patch:${item.threadId}@${item.sequence}`
            : item.kind,
      );
      assert.deepEqual(
        kinds,
        compactDeltas
          ? ["synchronized", "snapshot", `patch:${child.id}@${again}`]
          : isLiveWake
            ? ["synchronized", "snapshot", `${child.id}@${again}`]
            : ["snapshot", "synchronized", `${child.id}@${again}`],
      );
      if (compactDeltas) {
        const syncItem = items[0];
        const snapItem = items[1];
        const patchItem = items[2];
        assert.deepEqual(syncItem, {
          kind: "synchronized",
          throughSequence: highWater,
          eventLogId: store.eventLogId,
        });
        assert.isTrue(
          snapItem?.kind === "snapshot" &&
            snapItem.compactShell === true &&
            snapItem.idTable === true,
        );
        assert.deepEqual(patchItem, {
          kind: "thread.patched",
          sequence: again,
          location: "active",
          threadId: child.id,
          patch: { title: "Still working" },
        });
      }
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shares each live event item across subscribers and dedupes bodies per subscriber", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:shared-live");
    const messageId = MessageId.make("message:shared-live");
    const at = DateTime.makeUnsafe("2026-10-31T00:00:00.000Z");
    const owner = { threadId, runId: null, nodeId: null, createdAt: at, updatedAt: at };
    const freeze = <A>(value: A): A => {
      if (typeof value === "object" && value !== null && !DateTime.isDateTime(value)) {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
      return value;
    };
    const live: ReadonlyArray<OrchestrationV2StoredEvent> = freeze([
      {
        sequence: 1,
        commandId: null,
        event: {
          id: EventId.make("event:shared-live:message"),
          type: "message.updated",
          threadId,
          occurredAt: at,
          payload: {
            ...owner,
            id: messageId,
            role: "assistant",
            text: "Done",
            attachments: [],
            streaming: false,
            createdBy: "agent",
            creationSource: "provider",
          },
        },
      },
      {
        sequence: 2,
        commandId: null,
        event: {
          id: EventId.make("event:shared-live:reply"),
          type: "turn-item.updated",
          threadId,
          occurredAt: at,
          payload: {
            ...owner,
            id: TurnItemId.make("item:shared-live:reply"),
            type: "assistant_message",
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: null,
            status: "completed",
            messageId,
            text: "Done",
            streaming: false,
            startedAt: at,
            completedAt: at,
          },
        },
      },
    ] as ReadonlyArray<OrchestrationV2StoredEvent>);
    const stringify = yield* Effect.acquireRelease(
      Effect.sync(() => vi.spyOn(JSON, "stringify")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    const subscribe = (acceptDedupedBodies: boolean) =>
      subscribeOrchestrationV2Thread({ threadId, afterSequence: 0, acceptDedupedBodies }).pipe(
        Effect.flatMap(Stream.runCollect),
        Effect.map((items) => Array.from(items)),
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          ensureLegacyTranscript: () => Effect.void,
          streamStoredEventsFrom: () => Stream.fromIterable(live),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      );
    const [deduped, first, second] = yield* Effect.forEach([true, false, false], subscribe);

    assert.lengthOf(first!, live.length);
    first!.forEach((item, index) => {
      assert.strictEqual(item, second![index]);
      assert.strictEqual(item.kind === "event" && item.event, live[index]!.event);
    });
    assert.strictEqual(deduped![0], first![0]);
    const reply = deduped![1];
    assert.deepInclude(reply?.kind === "event" ? reply.event.payload : undefined, {
      text: "",
      textOmitted: true,
    });
    // The live budget estimates each shared item's size without JSON.stringify.
    assert.isEmpty(stringify.mock.calls.filter(([value]) => value?.kind === "event"));
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shell enrichment loads only projects at refreshed workspace roots", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectStore.make;
    const changes = yield* PubSub.unbounded<ProjectEnrichment.ProjectEnrichmentChange>();
    const at = "2026-10-27T00:00:00.000Z";
    const workspaceRoot = "/tmp/enrichment-refresh";
    const ids = Array.from({ length: 64 }, (_, index) =>
      ProjectId.make(`project:enrichment:${index}`),
    );
    for (const [index, projectId] of ids.entries()) {
      yield* projects.apply({
        sequence: index + 1,
        eventId: EventId.make(`event:${projectId}`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: projectId,
          workspaceRoot: index < 2 ? workspaceRoot : `${workspaceRoot}/${index}`,
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
    }

    const rowsRead: Array<number> = [];
    const unresolved = {
      repositoryIdentity: null,
      faviconPath: null,
      repositoryIdentityResolved: false,
    };
    const stream = yield* subscribeOrchestrationV2Shell({
      afterSequence: 0,
      requestCompletionMarker: true,
    }).pipe(
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        listActiveSubagentThreadIds: () => Effect.succeed([]),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        ...projects,
        listShells: (options) =>
          projects
            .listShells(options)
            .pipe(Effect.tap((rows) => Effect.sync(() => rowsRead.push(rows.length)))),
      }),
      Effect.provideService(
        ProjectService.ProjectService,
        {} as ProjectService.ProjectService["Service"],
      ),
      Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
        subscribeChanges: PubSub.subscribe(changes),
        getAvailable: () => Effect.succeed(unresolved),
      } as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"]),
    );
    const [refresh] = yield* stream.pipe(
      Stream.tap((item) =>
        item.kind === "synchronized"
          ? PubSub.publish(changes, {
              workspaceRoot,
              repositoryIdentityResolved: true,
              enrichment: { ...unresolved, repositoryIdentityResolved: true },
            }).pipe(Effect.andThen(TestClock.adjust("25 millis")))
          : Effect.void,
      ),
      Stream.filter((item) => item.kind === "snapshot"),
      Stream.take(1),
      Stream.runCollect,
    );
    assert.isDefined(refresh);
    assert.deepEqual(
      refresh.snapshot.projects.map((project) => project.id),
      ids.slice(0, 2),
    );
    assert.deepEqual(refresh.resolvedRepositoryIdentityRoots, [workspaceRoot]);
    assert.deepEqual(rowsRead, [64, 2], "startup and refresh project rows read");
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shell snapshots omit idle children and older settled threads only on request", () =>
  Effect.gen(function* () {
    const shell = (
      id: string,
      parent: string | null,
      activityRunStatus: "running" | null,
      settledDaysAgo: number | null = null,
      root = parent ?? id,
    ) =>
      ({
        id: ThreadId.make(id),
        projectId: "project",
        archivedAt: null,
        status: activityRunStatus ?? "completed",
        activityRunStatus,
        pendingRuntimeRequest: null,
        pendingBackgroundTasks: [],
        settledOverride: settledDaysAgo === null ? null : "settled",
        settledAt:
          settledDaysAgo === null ? null : DateTime.makeUnsafe(-settledDaysAgo * 86_400_000),
        lineage: {
          parentThreadId: parent === null ? null : ThreadId.make(parent),
          relationshipToParent: parent === null ? null : "subagent",
          rootThreadId: ThreadId.make(root),
        },
      }) as unknown as OrchestrationV2ThreadShell;
    const threads = [
      shell("parent", null, null),
      shell("idle", "parent", null),
      shell("live", "parent", "running"),
      ...Array.from({ length: 25 }, (_, index) => shell(`recent-${index}`, null, null, 1)),
      shell("old", null, null, 30),
    ];
    const firstSnapshot = (input: {
      readonly omitIdleSubagents?: boolean;
      readonly omitOlderSettled?: boolean;
    }) =>
      subscribeOrchestrationV2Shell(input).pipe(
        Effect.flatMap((stream) => stream.pipe(Stream.take(1), Stream.runCollect)),
        Effect.map(([item]) => (item?.kind === "snapshot" ? item.snapshot : null)),
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          listActiveShellIndex: () =>
            Effect.succeed(
              threads.map((thread) => ({
                ...thread,
                pinnedAt: null,
                snoozedUntil: null,
                mayBeLive: thread.activityRunStatus !== null,
              })),
            ),
          readShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.succeed(
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads: threads.filter(
                  (thread) => options?.threadIds?.includes(thread.id) ?? true,
                ),
                archivedThreads: [],
              }),
            ),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(ProjectService.ProjectService, {
          getShell: () => Effect.succeedNone,
        } as unknown as ProjectService.ProjectService["Service"]),
        Effect.provideServiceEffect(
          ProjectEnrichment.ProjectEnrichmentService,
          PubSub.unbounded().pipe(
            Effect.map(
              (changes) =>
                ({
                  subscribeChanges: PubSub.subscribe(changes),
                }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
            ),
          ),
        ),
      );

    const recent = threads.slice(3, 28).map((thread) => thread.id);
    const full = yield* firstSnapshot({});
    assert.deepEqual(
      full?.threads.map((thread) => thread.id),
      threads.map((thread) => thread.id),
    );
    assert.isUndefined(full?.olderSettled);
    const withoutChildren = yield* firstSnapshot({ omitIdleSubagents: true });
    assert.deepEqual(
      withoutChildren?.threads.map((thread) => thread.id),
      ["parent", "live", ...recent, "old"],
    );
    const withoutOld = yield* firstSnapshot({ omitIdleSubagents: true, omitOlderSettled: true });
    assert.deepEqual(
      withoutOld?.threads.map((thread) => thread.id),
      ["parent", "live", ...recent],
    );
    assert.deepEqual(withoutOld?.olderSettled?.counts, [
      { projectId: ProjectId.make("project"), count: 1 },
    ]);
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// Build the production RPC layer; unrelated capabilities fail if this test calls them.
const layerUnusedConfigRpcServices = Layer.mergeAll(
  Layer.mock(BuiltInDrivers.SourceControlDrivers)({ kinds: [], loaded: () => [] }),
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(CheckpointStore.CheckpointStore)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(WorkspacePaths.WorkspacePaths)({}),
  Layer.mock(TraceDiagnostics.TraceDiagnostics)({}),
  Layer.mock(TriageService.TriageService)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
  Layer.mock(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator)({}),
  Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({}),
  Layer.mock(AgentSessionImporter.AgentSessionImporter)({}),
  Layer.mock(AgentSessionScanner.AgentSessionScanner)({}),
  Layer.mock(AnalyticsService.AnalyticsService)({}),
  Layer.mock(AntigravityInstallation.AntigravityInstallation)({
    managedDirectory: "/unused",
  }),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(CommandOutputHub.CommandOutputHub)({}),
  ThreadViewers.layer,
  Layer.mock(CodexInstallation.CodexInstallation)({ managedDirectory: "/unused" }),
  Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(McpAppRequests.McpAppRequests)({}),
  Layer.mock(McpSignIn.McpSignIn)({}),
  McpProviderSessions.layer,
  Layer.mock(AgentMcpServers.AgentMcpServers)({}),
  Layer.mock(ModelManifest.ModelManifest)({}),
  Layer.mock(ModelServiceGateway.ModelServiceGateway)({}),
  Layer.mock(EventSink.EventSinkV2)({}),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
    eventLogId: "test-log",
    holdsCursor: () => true,
  }),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(OtlpEndpointCheck.OtlpEndpointCheck)({}),
  Layer.mock(PortScanner.PortDiscovery)({ trackAgent: () => () => undefined }),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(ProcessDiagnostics.ProcessDiagnostics)({}),
  Layer.mock(ProcessResourceMonitor.ProcessResourceMonitor)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ProjectService.ProjectService)({ workspaceScanDirectory: Effect.succeed }),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ProviderAuthService.ProviderAuthService)({}),
  Layer.mock(ProviderInstallation.ProviderInstallation)({}),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  Layer.mock(ProviderLatestVersions.ProviderLatestVersions)({}),
  Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({}),
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  Layer.mock(ResourceTelemetry.ResourceTelemetry)({}),
  Layer.mock(ReviewService.ReviewService)({}),
  Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
  Workflows.layerDisabled,
  Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerLifecycleEvents.ServerLifecycleEvents)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(SessionStore.SessionStore)({ cookieName: "config-test", legacyCookieName: undefined }),
  Layer.mock(SourceControlDiscovery.SourceControlDiscovery)({}),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(SourceControlSignIn.SourceControlSignIn)({}),
  Layer.mock(StorageCleanup.StorageCleanup)({}),
  Layer.mock(DatabaseStorage.DatabaseStorage)({}),
  Layer.mock(TerminalManager.TerminalManager)({}),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ThreadManagement.ThreadManagementService)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(UsageService.UsageService)({}),
  Layer.mock(VcsProvisioningService.VcsProvisioningService)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(ThreadWorktreeRestore)({}),
  Layer.mock(LayoutCommandApprovalWrites.LayoutCommandApprovalWrites)({}),
  Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  FeatureFlags.layerTest(),
);

const layerConfigSources = Layer.mergeAll(
  Keybindings.layer,
  ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer)),
  WorkspacePreviewRevisions.layer,
).pipe(
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(
      ServerConfigModule.layerTest(process.cwd(), { prefix: "t3-config-subscription-test-" }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect(
  "preserves settings during discovery and keybindings during snapshot ACK at the config RPC boundary",
  () =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings.Keybindings;
      const settings = yield* ServerSettings.ServerSettingsService;
      const keybindingsSubscribed = yield* Deferred.make<void>();
      const settingsSubscribed = yield* Deferred.make<void>();
      const keybindingsChanges = keybindings.subscribeChanges.pipe(
        Effect.tap(() => Deferred.succeed(keybindingsSubscribed, undefined)),
      );
      const settingsChanges = settings.subscribeChanges.pipe(
        Effect.tap(() => Deferred.succeed(settingsSubscribed, undefined)),
      );
      const initialKeybindings = (yield* keybindings.getSnapshot).keybindings;
      const discoveryStarted = yield* Deferred.make<void>();
      const finishDiscovery = yield* Deferred.make<void>();
      const editorDiscoveries = yield* Ref.make(0);
      const responses = yield* Queue.unbounded<ServerConfigStreamEvent>();
      const configRpcServices = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          // An expired cache answers stale at once; only the settled read sees its refresh.
          resolveAvailableEditors: () =>
            Ref.update(editorDiscoveries, (count) => count + 1).pipe(
              Effect.andThen(Deferred.succeed(discoveryStarted, undefined)),
              Effect.andThen(Deferred.await(finishDiscovery)),
              Effect.as(["file-manager"] as const),
            ),
          resolveSettledAvailableEditors: () =>
            Deferred.await(finishDiscovery).pipe(Effect.as(["file-manager"] as const)),
          resolveFileManagerRevealKind: () => Effect.succeed("file-explorer"),
          resolveSettledFileManagerRevealKind: () => Effect.succeed("file-explorer"),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
          streamChanges: Stream.never,
        }),
        Layer.mock(UsageLimitSources.UsageLimitSources)({ streamChanges: Stream.make([]) }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: process.cwd(),
        }),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("config-test"),
            label: "Config test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              loginMode: "local",
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "config-test-session",
            }),
        }),
        // Signal subscription on either accessor so the test also fails, rather
        // than hangs, against a handler that subscribes after the snapshot.
        Layer.succeed(Keybindings.Keybindings, {
          ...keybindings,
          streamChanges: Stream.unwrap(keybindingsChanges),
          subscribeChanges: keybindingsChanges,
        }),
        Layer.succeed(ServerSettings.ServerSettingsService, {
          ...settings,
          streamChanges: Stream.unwrap(settingsChanges),
          subscribeChanges: settingsChanges,
        }),
      );
      const server = yield* RpcServer.makeNoSerialization(
        RpcGroup.make(WsSubscribeServerConfigRpc),
        {
          ...WS_RPC_SERVER_OPTIONS,
          onFromServer: (response) =>
            response._tag === "Chunk"
              ? Effect.forEach(response.values, (event) => Queue.offer(responses, event), {
                  discard: true,
                })
              : Effect.void,
        },
      ).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("config-test"),
              subject: "config-test",
              method: "browser-session-cookie",
              scopes: [],
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(Layer.provide(configRpcServices)),
        ),
      );
      const requestId = RpcMessage.RequestId("config");
      const acknowledge = server.write(0, { _tag: "Ack", requestId });
      yield* server.write(0, {
        _tag: "Request",
        id: requestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {},
        headers: Headers.empty,
      });
      yield* Deferred.await(discoveryStarted);

      // The snapshot does not wait for editor discovery; the one discovery serves the late update.
      const snapshot = yield* Queue.take(responses);
      assert.equal(snapshot.type, "snapshot");
      if (snapshot.type !== "snapshot") return yield* Effect.die("Missing initial snapshot");
      assert.deepEqual(snapshot.config.availableEditors, []);
      assert.isFalse(snapshot.config.settings.defaultAutoPull);
      assert.deepEqual(snapshot.config.keybindings, initialKeybindings);
      const duringDiscovery = yield* settings.updateSettings({ defaultAutoPull: true });
      const duringAck = yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+y",
        command: "terminal.toggle",
      });
      yield* acknowledge;
      yield* Deferred.await(keybindingsSubscribed);
      yield* Deferred.await(settingsSubscribed);

      // Later updates expose a dropped buffered event as a value mismatch, not a timeout.
      const latestSettings = yield* settings.updateSettings({ enableProviderUpdateChecks: false });
      const latestKeybindings = yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+z",
        command: "terminal.split",
      });
      const expectedSettings = [duringDiscovery, latestSettings].map((settings) =>
        ServerSettings.redactServerSettingsForClient(settings, false),
      );
      const expectedKeybindings = [duringAck, latestKeybindings];
      // The two sources can interleave, but each must retain its own publication order.
      for (let i = 0; i < 4; i++) {
        const event = yield* Queue.take(responses);
        if (event.type === "settingsUpdated") {
          assert.deepEqual(event.payload.settings, expectedSettings.shift());
        } else {
          assert.equal(event.type, "keybindingsUpdated");
          if (event.type !== "keybindingsUpdated")
            return yield* Effect.die("Unexpected config event");
          assert.deepEqual(event.payload.keybindings, expectedKeybindings.shift());
          assert.deepEqual(event.payload.issues, []);
        }
        yield* acknowledge;
      }
      assert.isEmpty(expectedSettings);
      assert.isEmpty(expectedKeybindings);
      yield* Deferred.succeed(finishDiscovery, undefined);
      // The late editor update carries everything already sent, not the stale initial snapshot.
      const resolvedEditors = yield* Queue.take(responses);
      assert.equal(resolvedEditors.type, "snapshot");
      if (resolvedEditors.type !== "snapshot") return yield* Effect.die("Missing editors");
      assert.deepEqual(resolvedEditors.config.availableEditors, ["file-manager"]);
      assert.equal(resolvedEditors.config.shellRevealInFileManager, true);
      assert.equal(resolvedEditors.config.shellRevealInFileManagerKind, "file-explorer");
      assert.deepEqual(resolvedEditors.config.keybindings, latestKeybindings);
      yield* acknowledge;
      // The snapshot and the late update share one discovery.
      assert.equal(yield* Ref.get(editorDiscoveries), 1);
      yield* server.write(0, { _tag: "Interrupt", requestId, interruptors: [] });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
      Effect.scoped,
    ),
);

it.effect("on-demand clients get provider config without workspace snapshots", () =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const snapshotFor = (cwd: string, checkedAt: string) => ({
      cwd,
      checkedAt,
      slashCommands: [{ name: `${cwd.slice(1)}-command` }],
      skills: [],
    });
    const provider: ServerProvider = {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-25T00:00:00.000Z",
      models: [],
      slashCommands: [
        { name: "machine-command", description: "A machine command" },
        { name: "compact", description: "Compact the conversation" },
      ],
      skills: [
        {
          name: "machine-skill",
          description: "Machine skill",
          path: "/skills/machine-skill",
          enabled: true,
        },
      ],
      workspaceSnapshots: [
        snapshotFor("/a", "2026-10-25T00:00:00.000Z"),
        snapshotFor("/b", "2026-10-25T00:00:00.000Z"),
      ],
    };
    let scansCwd = true;
    const providerChanges = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
    const pulled = yield* Queue.unbounded<void>();
    const responses = yield* Queue.unbounded<unknown>();
    const sourcesStarted = yield* Deferred.make<void>();
    const providersStarted = yield* Deferred.make<void>();
    const releaseLimits = yield* Deferred.make<void>();
    const configRpcServices = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(ExternalLauncher.ExternalLauncher)({
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveSettledAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.undefined,
        resolveSettledFileManagerRevealKind: () => Effect.undefined,
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([provider]),
        refreshUsageLimits: () =>
          Deferred.succeed(providersStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseLimits)),
          ),
        streamChanges: Stream.fromQueue(providerChanges).pipe(
          Stream.tap(() => Queue.offer(pulled, undefined)),
        ),
        refreshWorkspaceSnapshot: () => Effect.succeed([provider]),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        listInstances: Effect.sync(() => [
          (scansCwd
            ? { instanceId, snapshotForCwd: () => Effect.die("unused") }
            : { instanceId }) as never,
        ]),
        getInstance: () =>
          Effect.sync(
            () =>
              (scansCwd
                ? { instanceId, snapshotForCwd: () => Effect.die("unused") }
                : { instanceId }) as never,
          ),
      }),
      Layer.mock(UsageLimitSources.UsageLimitSources)({
        current: Effect.succeed([]),
        refresh: Deferred.succeed(sourcesStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseLimits)),
        ),
        streamChanges: Stream.make([]),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        scratchRoot: Effect.succeedNone,
        namedProjectsRoot: process.cwd(),
      }),
      Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
      Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make("config-test"),
          label: "Config test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        getDescriptor: () =>
          Effect.succeed({
            policy: "loopback-browser",
            loginMode: "local",
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "config-test-session",
          }),
      }),
    );
    const server = yield* RpcServer.makeNoSerialization(
      RpcGroup.make(WsSubscribeServerConfigRpc, WsServerRefreshProvidersRpc),
      {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: (response) =>
          response._tag === "Chunk"
            ? Effect.forEach(response.values, (value) => Queue.offer(responses, value), {
                discard: true,
              })
            : response._tag === "Exit" && response.exit._tag === "Success"
              ? Queue.offer(responses, response.exit.value)
              : Effect.void,
      },
    ).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("config-test"),
            subject: "config-test",
            method: "browser-session-cookie",
            scopes: [],
          },
          {},
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
        ).pipe(Layer.provide(configRpcServices)),
      ),
    );
    const configRequest = RpcMessage.RequestId("config");
    yield* server.write(0, {
      _tag: "Request",
      id: configRequest,
      tag: WS_METHODS.subscribeServerConfig,
      payload: { workspaceSnapshotsOnDemand: true, providerCatalogsOnDemand: true },
      headers: Headers.empty,
    });
    const snapshot = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (snapshot.type !== "snapshot") return yield* Effect.die("Missing initial snapshot");
    assert.isUndefined(snapshot.config.providers[0]?.workspaceSnapshots);
    assert.deepEqual(snapshot.config.providers[0]?.slashCommands, [
      { name: "machine-command" },
      { name: "compact" },
    ]);
    assert.deepEqual(snapshot.config.providers[0]?.skills, [
      { name: "machine-skill", path: "/skills/machine-skill", enabled: true },
    ]);
    yield* server.write(0, { _tag: "Ack", requestId: configRequest });

    // A rescan that only touches a snapshot sends nothing; the next real change does.
    yield* Queue.offer(providerChanges, [
      { ...provider, workspaceSnapshots: [snapshotFor("/a", "2026-10-25T00:05:00.000Z")] },
    ]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    yield* Queue.offer(providerChanges, [
      {
        ...provider,
        status: "warning",
        slashCommands: [...provider.slashCommands, USAGE_LIMITS_COMMAND],
      },
    ]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const update = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (update.type !== "providerStatuses") return yield* Effect.die("Expected provider update");
    assert.equal(update.payload.providers[0]?.status, "warning");
    assert.isUndefined(update.payload.providers[0]?.workspaceSnapshots);
    assert.deepEqual(update.payload.providers[0]?.slashCommands, [
      { name: "machine-command" },
      { name: "compact" },
      { name: USAGE_LIMITS_COMMAND.name },
    ]);
    yield* server.write(0, { _tag: "Ack", requestId: configRequest });
    scansCwd = false;
    yield* Queue.offer(providerChanges, [{ ...provider, status: "warning" }]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const replaced = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (replaced.type !== "providerStatuses") return yield* Effect.die("Expected provider update");
    assert.deepEqual(replaced.payload.providers[0]?.slashCommands, provider.slashCommands);
    assert.deepEqual(replaced.payload.providers[0]?.skills, provider.skills);

    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: { instanceId, cwd: "/b", workspaceSnapshotsOnDemand: true },
      headers: Headers.empty,
    });
    const refreshed = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    assert.deepEqual(
      refreshed.providers.map((entry) => [entry.workspaceSnapshots, entry.slashCommands]),
      [[[snapshotFor("/b", "2026-10-25T00:00:00.000Z")], []]],
    );
    scansCwd = true;
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh-failed-scan"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: {
        instanceId,
        cwd: "/c",
        workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true,
      },
      headers: Headers.empty,
    });
    const fallback = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    assert.deepEqual(fallback.providers[0]?.workspaceSnapshots, [
      {
        cwd: "/c",
        checkedAt: provider.checkedAt,
        slashCommands: provider.slashCommands,
        slashCommandsPending: true,
        skills: provider.skills,
      },
    ]);

    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("limits-only"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: { limitsOnly: true },
      headers: Headers.empty,
    });
    yield* Deferred.await(sourcesStarted);
    yield* Deferred.await(providersStarted);
    yield* Deferred.succeed(releaseLimits, undefined);
    assert.deepEqual(yield* Queue.take(responses), { providers: [] });
    yield* server.write(0, { _tag: "Interrupt", requestId: configRequest, interruptors: [] });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
    Effect.scoped,
  ),
);

// Compaction keeps the oldest and newest event per message, so a cursor older
// than the deleted rows still replays each message where the client would
// first have seen it (reducers append on first sight) and reaches the same
// final state. No snapshot fallback is needed.
it.effect("thread resume replays a deleted thread's deletion and nothing recorded before it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-10-13T00:00:00.000Z";
    const threadId = ThreadId.make("thread:deleted-resume");
    const insert = (version: number, type: string, payload: object) => sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`deleted-resume:${version}`}, 'thread', ${threadId}, ${version}, ${type},
        ${now}, 'server', ${JSON.stringify(payload)}, '{}', 2
      )
    `;
    const detached = { providerSessionId: "session:deleted-resume", detachedAt: now };
    yield* insert(0, "provider-session.detached", detached);
    yield* insert(1, "provider-session.detached", detached);
    yield* insert(2, "thread.deleted", {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: "project:deleted-resume",
      title: "Deleted",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "default" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      deletedAt: now,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
    });

    const items = yield* subscribeOrchestrationV2Thread({ threadId, afterSequence: 0 }).pipe(
      Effect.flatMap(Stream.runCollect),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () => Stream.empty,
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
    assert.deepEqual(
      Array.from(items).map((item) => item.kind === "event" && item.event.type),
      ["thread.deleted"],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("thread resume across compacted history keeps message order and final state", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = "2026-10-13T00:00:00.000Z";
    const threadId = ThreadId.make("thread:compacted");
    const insertMessage = (version: number, id: string, text: string) => sql<{
      sequence: number;
    }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`compacted:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
        ${now}, 'server', ${JSON.stringify({
          createdBy: "user",
          creationSource: "web",
          id,
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          text,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        })}, '{}', 2
      ) RETURNING sequence
    `;
    const [first] = yield* insertMessage(0, "message:a", "a created");
    const [second] = yield* insertMessage(1, "message:b", "b created");
    yield* insertMessage(2, "message:a", "a superseded");
    const [head] = yield* insertMessage(3, "message:a", "a final");
    // thread.deleted is never superseded: clients switch on the event type.
    for (const version of [0, 1]) {
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`deleted:${version}`}, 'thread', 'thread:deleted-twice', ${version}, 'thread.deleted',
          ${now}, 'server', '{}', '{}', 2
        )
      `;
    }
    assert.equal((yield* maintenance.compactEventStore()).deletedEventCount, 1);

    const items = yield* subscribeOrchestrationV2Thread({
      threadId,
      afterSequence: first!.sequence - 1,
      requestCompletionMarker: true,
    }).pipe(
      Effect.flatMap((stream) =>
        stream.pipe(
          Stream.takeUntil((item) => item.kind === "synchronized"),
          Stream.runCollect,
        ),
      ),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () => Stream.never,
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
    assert.deepEqual(
      Array.from(items, (item) =>
        item.kind === "event"
          ? [item.sequence, item.event.type === "message.updated" ? item.event.payload.text : null]
          : [item.kind],
      ),
      [
        [first!.sequence, "a created"],
        [second!.sequence, "b created"],
        [head!.sequence, "a final"],
        ["synchronized"],
      ],
    );
  }).pipe(
    Effect.provide(
      ProjectionMaintenance.layer.pipe(
        Layer.provide(
          Layer.merge(
            EventStore.layer,
            ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
          ),
        ),
        Layer.provideMerge(ReplayTestLayer),
      ),
    ),
  ),
);
it.effect("access changes made while the snapshot loads reach the client after it", () =>
  Effect.gen(function* () {
    const sessionChanges = yield* PubSub.unbounded<SessionStore.SessionCredentialChange>();
    const subscribed = yield* Queue.unbounded<void>();
    const subscribe = <A>(changes: PubSub.PubSub<A>) =>
      Stream.unwrap(
        PubSub.subscribe(changes).pipe(
          Effect.tap(() => Queue.offer(subscribed, undefined)),
          Effect.map(Stream.fromSubscription),
        ),
      );
    const revokedElsewhere = AuthSessionId.make("revoked-elsewhere");
    const responses = yield* Queue.unbounded<AuthAccessStreamEvent>();
    const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
      ...WS_RPC_SERVER_OPTIONS,
      onFromServer: (response) =>
        response._tag === "Chunk"
          ? Effect.forEach(
              response.values,
              (event) => Queue.offer(responses, event as AuthAccessStreamEvent),
              {
                discard: true,
              },
            )
          : Effect.void,
    }).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("current"),
            subject: "current",
            method: "browser-session-cookie",
            scopes: [],
          },
          {},
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              layerUnusedConfigRpcServices,
              Layer.mock(ExternalLauncher.ExternalLauncher)({}),
              Layer.mock(ProviderRegistry.ProviderRegistry)({}),
              Layer.mock(UsageLimitSources.UsageLimitSources)({}),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/unused",
              }),
              Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
              Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
              Layer.mock(ServerEnvironment.ServerEnvironment)({}),
              Layer.mock(EnvironmentAuth.EnvironmentAuth)({
                listClientSessions: () =>
                  PubSub.publish(sessionChanges, {
                    type: "clientRemoved",
                    sessionId: revokedElsewhere,
                  }).pipe(Effect.as([])),
              }),
              Layer.mock(SessionStore.SessionStore)({
                cookieName: "auth-access-test",
                legacyCookieName: undefined,
                streamChanges: subscribe(sessionChanges),
              }),
            ),
          ),
          Layer.merge(RpcAuthorization.layer([AuthAccessReadScope])),
        ),
      ),
    );
    const requestId = RpcMessage.RequestId("auth-access");
    yield* server.write(0, {
      _tag: "Request",
      id: requestId,
      tag: WS_METHODS.subscribeAuthAccess,
      payload: {},
      headers: Headers.empty,
    });
    const snapshot = yield* Queue.take(responses);
    assert.equal(snapshot.type, "snapshot");
    yield* server.write(0, { _tag: "Ack", requestId });
    yield* Queue.take(subscribed);

    yield* PubSub.publish(sessionChanges, {
      type: "clientRemoved",
      sessionId: AuthSessionId.make("later"),
    });
    const next = yield* Queue.take(responses);
    assert.deepEqual(next, {
      version: 1,
      revision: 2,
      type: "clientRemoved",
      payload: { sessionId: revokedElsewhere },
    });
    yield* server.write(0, { _tag: "Interrupt", requestId, interruptors: [] });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
    Effect.scoped,
  ),
);

const workflowTags = [
  WS_METHODS.workflowsGet,
  WS_METHODS.workflowsAnswer,
  WS_METHODS.workflowsResume,
  WS_METHODS.workflowsCancel,
] as const;
const workflowRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof workflowTags)[number]
    > => !(workflowTags as ReadonlyArray<string>).includes(tag),
  ),
);
const workflowRun: WorkflowRun = {
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release 1.2",
  status: "paused",
  detail: "build failed: exit 1",
  result: null,
  pauses: 1,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:01:00.000Z",
  endedAt: null,
};
const workflowStep: WorkflowStep = {
  name: "build",
  kind: "step",
  status: "failed",
  attempts: 2,
  detail: "exit 1",
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-11-01T00:00:10.000Z",
  endedAt: "2026-11-01T00:01:00.000Z",
};

/** A client for the workflow RPCs whose session holds `scopes`; `calls` records what reached the service. */
const makeWorkflowClient = Effect.fn("test.makeWorkflowClient")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  calls: Array<unknown>,
) {
  const services = Layer.mergeAll(
    layerUnusedConfigRpcServices,
    Layer.mock(ExternalLauncher.ExternalLauncher)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(UsageLimitSources.UsageLimitSources)({}),
    Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
    Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
    Layer.mock(ServerEnvironment.ServerEnvironment)({}),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      // Another client's session beside this one: the answer names only the one that sent it.
      listClientSessions: () =>
        Effect.succeed([
          { current: false, client: { label: "Desktop", deviceType: "desktop" } },
          { current: true, client: { label: "Pixel 9", deviceType: "mobile" } },
        ] as never),
    }),
    Layer.mock(Workflows.Workflows)({
      get: (runId) =>
        runId === workflowRun.runId
          ? Effect.succeed({
              run: workflowRun,
              steps: [workflowStep],
              references: [],
              questions: [],
            })
          : Effect.fail(new Workflows.WorkflowRunNotFoundError({ runId })),
      answer: (runId, name, value, answeredBy) =>
        Effect.gen(function* () {
          const identity = answeredBy ? yield* answeredBy : undefined;
          calls.push({ answer: [runId, name], value, answeredBy: identity });
        }),
      resume: (runId) => Effect.sync(() => calls.push({ resume: runId })),
      cancel: (runId, reason) => Effect.sync(() => calls.push({ cancel: runId, reason })),
    }),
  );
  return yield* RpcTest.makeClient(workflowRpcs).pipe(
    Effect.provide(
      layerWsRpc(
        {
          sessionId: AuthSessionId.make("workflow-test"),
          subject: "workflow-test",
          method: "browser-session-cookie",
          scopes: [...scopes],
        },
        {},
        yield* ServerBrowser.ServerBrowser,
        () => Effect.void,
      ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
    ),
  );
});
const layerWorkflowRpcTest = Layer.mergeAll(
  Layer.fresh(layerConfigSources),
  Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
  Layer.mock(ServerBrowser.ServerBrowser)({}),
);

const studioTags = [
  WS_METHODS.workflowsStudio,
  WS_METHODS.workflowsSaveDefinition,
  WS_METHODS.workflowsDeleteDefinition,
] as const;
const studioRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof studioTags)[number]
    > => !(studioTags as ReadonlyArray<string>).includes(tag),
  ),
);
const studioEntry: WorkflowStudioEntry = {
  name: "release",
  version: 2,
  file: "release.ts",
  fingerprint: "fp-1",
  schema: { type: "object" },
  description: "Ship the release",
  phases: ["build", "publish"],
  triggers: ["manual"],
  enabled: false,
};

/** A client for the studio and definition RPCs; `calls` records what reached the services. */
const makeStudioClient = Effect.fn("test.makeStudioClient")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  calls: Array<unknown>,
) {
  const { stateDir } = yield* ServerConfigModule.ServerConfig;
  const services = Layer.mergeAll(
    layerUnusedConfigRpcServices,
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeedSome({
          id,
          title: "Team",
          workspaceRoot: stateDir,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-11-05T00:00:00.000Z",
          updatedAt: "2026-11-05T00:00:00.000Z",
          deletedAt: null,
        }),
    }),
    Layer.mock(ExternalLauncher.ExternalLauncher)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(UsageLimitSources.UsageLimitSources)({}),
    Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
    Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
    Layer.mock(ServerEnvironment.ServerEnvironment)({}),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      findThread: (threadId) =>
        Effect.succeed(
          threadId === ThreadId.make("thread-1")
            ? ({ id: threadId, deletedAt: null } as never)
            : null,
        ),
    }),
    Layer.mock(WorkflowRuntime.WorkflowDefinitions)({
      save: (name, source) =>
        Effect.sync(() => {
          calls.push({ save: [name, source] });
          return { changed: true, problems: [] };
        }),
      remove: (name) =>
        Effect.sync(() => {
          calls.push({ remove: name });
          return { changed: true, problems: [] };
        }),
    }),
    Layer.succeed(
      Workflows.Workflows,
      Workflows.Workflows.of({
        ...Workflows.disabled,
        catalog: Effect.succeed([studioEntry]),
        start: (workflow, input, options) =>
          Effect.sync(() => {
            calls.push({ start: { workflow, input, options } });
            return { runId: "studio-run-1" };
          }),
      }),
    ),
  );
  return yield* RpcTest.makeClient(studioRpcs).pipe(
    Effect.provide(
      layerWsRpc(
        {
          sessionId: AuthSessionId.make("studio-test"),
          subject: "studio-test",
          method: "browser-session-cookie",
          scopes: [...scopes],
        },
        {},
        yield* ServerBrowser.ServerBrowser,
        () => Effect.void,
      ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
    ),
  );
});

it.effect(
  "worktree requests run a project's layout commands only for a session that may run commands",
  () =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const requested = Effect.fnUntraced(function* (scopes: ReadonlyArray<AuthEnvironmentScope>) {
        const seen: TaskFolders.ProjectCommandsNow[] = [];
        const exits = yield* Queue.unbounded<string>();
        const services = Layer.mergeAll(
          layerUnusedConfigRpcServices,
          Layer.mock(TaskFolders.TaskFolders)({
            createForProjectFolder: (_input, options) =>
              Effect.sync(() => seen.push(options.projectCommands)).pipe(
                Effect.as({ worktree: { path: "/repo-worktrees/feature", refName: "feature" } }),
              ),
            removeWorktree: (input) => Effect.sync(() => seen.push(input.projectCommands)),
          }),
          Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
            refreshStatus: () => Effect.die("unused status"),
            refreshLocalStatus: () => Effect.die("unused local status"),
          }),
          Layer.mock(ExternalLauncher.ExternalLauncher)({}),
          Layer.mock(ProviderRegistry.ProviderRegistry)({}),
          Layer.mock(UsageLimitSources.UsageLimitSources)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
          Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
          Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
          Layer.mock(ServerEnvironment.ServerEnvironment)({}),
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        );
        const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
          ...WS_RPC_SERVER_OPTIONS,
          onFromServer: (response) =>
            response._tag === "Exit" ? Queue.offer(exits, response.exit._tag) : Effect.void,
        }).pipe(
          Effect.provide(
            layerWsRpc(
              {
                sessionId: AuthSessionId.make("worktree-test"),
                subject: "worktree-test",
                method: "browser-session-cookie",
                scopes: [...scopes],
              },
              {},
              browser,
              () => Effect.void,
            ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
          ),
        );
        yield* server.write(0, {
          _tag: "Request",
          id: RpcMessage.RequestId("create"),
          tag: WS_METHODS.vcsCreateWorktree,
          payload: { cwd: "/repo", refName: "main", newRefName: "feature", path: null },
          headers: Headers.empty,
        });
        assert.equal(yield* Queue.take(exits), "Success");
        yield* server.write(0, {
          _tag: "Request",
          id: RpcMessage.RequestId("remove"),
          tag: WS_METHODS.vcsRemoveWorktree,
          payload: { cwd: "/repo", path: "/repo-worktrees/feature" },
          headers: Headers.empty,
        });
        assert.equal(yield* Queue.take(exits), "Success");
        return seen;
      }, Effect.scoped);

      assert.deepEqual(yield* requested([AuthSourceControlWriteScope]), [
        "request-not-permitted",
        "request-not-permitted",
      ]);
      assert.deepEqual(
        yield* requested([AuthSourceControlWriteScope, AuthOrchestrationOperateScope]),
        ["permitted", "permitted"],
      );
      assert.deepEqual(yield* requested([AuthSourceControlWriteScope, AuthTerminalOperateScope]), [
        "permitted",
        "permitted",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
    ),
);

it.effect(
  "a project's layout command is approved only from a session that may use the terminal",
  () =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const projectId = ProjectId.make("project:layout");
      const approval = { kind: "create", command: "make worktree" } as const;
      const requested = Effect.fnUntraced(function* (scopes: ReadonlyArray<AuthEnvironmentScope>) {
        const recorded: unknown[] = [];
        const exits = yield* Queue.unbounded<string>();
        const services = Layer.mergeAll(
          layerUnusedConfigRpcServices,
          Layer.mock(TaskFolders.TaskFolders)({
            layoutCommands: () => Effect.succeed({ commands: [{ ...approval, approved: true }] }),
          }),
          Layer.mock(LayoutCommandApprovalWrites.LayoutCommandApprovalWrites)({
            set: (input) => Effect.sync(() => void recorded.push(input)),
          }),
          Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
          Layer.mock(ExternalLauncher.ExternalLauncher)({}),
          Layer.mock(ProviderRegistry.ProviderRegistry)({}),
          Layer.mock(UsageLimitSources.UsageLimitSources)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
          Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
          Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
          Layer.mock(ServerEnvironment.ServerEnvironment)({}),
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        );
        const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
          ...WS_RPC_SERVER_OPTIONS,
          onFromServer: (response) =>
            response._tag === "Exit" ? Queue.offer(exits, response.exit._tag) : Effect.void,
        }).pipe(
          Effect.provide(
            layerWsRpc(
              {
                sessionId: AuthSessionId.make("layout-test"),
                subject: "layout-test",
                method: "browser-session-cookie",
                scopes: [...scopes],
              },
              {},
              browser,
              () => Effect.void,
            ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
          ),
        );
        yield* server.write(0, {
          _tag: "Request",
          id: RpcMessage.RequestId("approve"),
          tag: WS_METHODS.workspaceApproveLayoutCommands,
          payload: { projectId, approvals: [approval] },
          headers: Headers.empty,
        });
        return { exit: yield* Queue.take(exits), recorded };
      }, Effect.scoped);

      // Everything the broadest agent session holds, and every other scope short of the terminal.
      assert.deepEqual(yield* requested(mcpClientScopes("full-access")), {
        exit: "Failure",
        recorded: [],
      });
      assert.deepEqual(
        yield* requested(
          AuthEnvironmentScope.literals.filter((scope) => scope !== AuthTerminalOperateScope),
        ),
        { exit: "Failure", recorded: [] },
      );
      assert.deepEqual(yield* requested([AuthTerminalOperateScope]), {
        exit: "Success",
        recorded: [{ projectId, ...approval }],
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
    ),
);

it.effect("workflow RPCs read a run and pass an answer, a resume and a cancel to the service", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const client = yield* makeWorkflowClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      calls,
    );

    assert.deepEqual(yield* client[WS_METHODS.workflowsGet]({ runId: "run-1" }), {
      run: workflowRun,
      steps: [workflowStep],
      references: [],
      questions: [],
    });
    const missing = yield* client[WS_METHODS.workflowsGet]({ runId: "gone" }).pipe(Effect.flip);
    assert.deepEqual(
      [missing._tag, missing.message],
      ["WorkflowRequestError", "Workflow run gone was not found."],
    );

    yield* client[WS_METHODS.workflowsAnswer]({
      runId: "run-1",
      name: "approve",
      choice: "yes",
      reason: "Looks good",
    });
    yield* client[WS_METHODS.workflowsAnswer]({ runId: "run-1", name: "approve", choice: "no" });
    yield* client[WS_METHODS.workflowsResume]({ runId: "run-1" });
    yield* client[WS_METHODS.workflowsCancel]({ runId: "run-1" });
    yield* client[WS_METHODS.workflowsCancel]({ runId: "run-1", reason: "Wrong branch" });

    assert.deepEqual(calls, [
      {
        answer: ["run-1", "approve"],
        value: { choice: "yes", reason: "Looks good" },
        answeredBy: { label: "Pixel 9", sessionId: "workflow-test" },
      },
      {
        answer: ["run-1", "approve"],
        value: { choice: "no" },
        answeredBy: { label: "Pixel 9", sessionId: "workflow-test" },
      },
      { resume: "run-1" },
      { cancel: "run-1", reason: undefined },
      { cancel: "run-1", reason: "Wrong branch" },
    ]);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect("a session that can only read sees a workflow run but cannot steer it", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const client = yield* makeWorkflowClient([AuthOrchestrationReadScope], calls);

    assert.equal((yield* client[WS_METHODS.workflowsGet]({ runId: "run-1" })).run.runId, "run-1");
    const refused = yield* Effect.all([
      client[WS_METHODS.workflowsAnswer]({ runId: "run-1", name: "approve", choice: "yes" }).pipe(
        Effect.flip,
      ),
      client[WS_METHODS.workflowsResume]({ runId: "run-1" }).pipe(Effect.flip),
      client[WS_METHODS.workflowsCancel]({ runId: "run-1" }).pipe(Effect.flip),
    ]);
    assert.deepEqual(
      refused.map((error) => error._tag),
      Array.from({ length: 3 }, () => "EnvironmentAuthorizationError"),
    );
    assert.deepEqual(calls, []);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect(
  "authorizes space consultations and records each confirmed delivery once even on concurrent RPC retries",
  () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfigModule.ServerConfig;
      const projectId = ProjectId.make("project:team");
      const scope = { stateDir, workspaceRoot: stateDir, projectId };
      const participant = {
        id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
        name: "QA",
        model: { instanceId: ProviderInstanceId.make("codex"), model: "review" },
        runtimeMode: "approval-required",
        worktree: false,
        concurrency: 1,
        skills: [],
      } as const;
      const team = {
        id: "7ae88eca-fb84-438c-9f56-50739a06fea2",
        name: "Check",
        description: "",
        isDefault: false,
        leadId: null,
        strategy: "sequence",
        parallelism: 1,
        maxSteps: 2,
        nativeParallel: false,
        members: [{ roleId: participant.id, assignment: "Test", required: true }],
      } as const;
      const space = yield* Effect.promise(async () => {
        await Knowledge.writeAgentDirectory(
          stateDir,
          {
            revision: (await Knowledge.readAgentDirectory(stateDir, scope)).revision,
            scope: "project",
            projectId,
            change: {
              type: "saveTeam",
              team,
              roles: [{ ...participant, instructions: "Inspect", budget: null, shortcuts: [] }],
            },
          },
          scope,
        );
        return Knowledge.readKnowledge(scope);
      });
      const input = {
        action: "spaceTeam",
        key: "7ae88eca-fb84-438c-9f56-50739a06fea3",
        revision: space.revision,
        displayText: "Question",
        team: {
          projectId,
          team,
          taskId: "7ae88eca-fb84-438c-9f56-50739a06fea4",
          title: "Check",
          brief: "Question with earlier material",
          mode: "sequence",
          parallelism: 1,
          maxSteps: 2,
          lead: null,
          participants: [{ ...participant, role: "Inspect", assignment: "Test" }],
        },
      } as const;
      const calls: unknown[] = [];
      const permissions = [
        AuthTerminalOperateScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
      ];
      const reader = yield* makeStudioClient(permissions, calls);
      const denied = yield* reader[WS_METHODS.workflowsStudio](input).pipe(Effect.flip);
      assert.equal(denied._tag, "EnvironmentAuthorizationError");
      const client = yield* makeStudioClient([...permissions, AuthFilesystemWriteScope], calls);
      const dispatch = client[WS_METHODS.workflowsStudio];
      const forged = yield* dispatch({
        ...input,
        team: { ...input.team, teamScope: "global" },
      }).pipe(Effect.flip);
      assert.equal(forged._tag, "WorkflowRequestError");
      assert.isEmpty(calls);
      yield* dispatch(input);
      const history = yield* Effect.promise(() => Knowledge.readKnowledge(scope));
      assert.isEmpty(history.entries);
      assert.deepEqual(
        history.teamMessages?.map(({ text, runId }) => [text, runId]),
        [["Question", "studio-run-1"]],
      );
      assert.deepInclude(calls[0], {
        start: {
          workflow: "cox-task-team",
          input: { ...input.team, consultation: true, teamScope: "project" },
          options: {
            version: 1,
            idempotencyKey: `team-space:${projectId}:${team.id}:${input.key}`,
            studio: { fingerprint: "cox-task-team-v1" },
          },
        },
      });
      const created = yield* Effect.promise(() =>
        Knowledge.writeKnowledge(
          scope,
          history.revision,
          {
            type: "create",
            ownerTeamId: team.id,
            fields: { kind: "todo", title: "Check" },
          },
          "user",
        ),
      );
      const task = {
        action: "taskTeam",
        intent: "review",
        key: "7ae88eca-fb84-438c-9f56-50739a06fea5",
        revision: created.revision,
        team: { ...input.team, taskId: created.entries[0]!.id },
      } as const;
      const responses = yield* Effect.all([dispatch(task), dispatch(task)], { concurrency: 2 });
      assert.deepEqual(responses, [{ runId: "studio-run-1" }, { runId: "studio-run-1" }]);
      assert.lengthOf(calls, 2);
      assert.deepInclude(calls[1], {
        start: {
          workflow: "cox-task-team",
          input: { ...task.team, consultation: true, teamScope: "project" },
          options: {
            version: 1,
            idempotencyKey: `task:${projectId}:${task.team.taskId}:${task.key}`,
            studio: { fingerprint: "cox-task-team-v1" },
          },
        },
      });
      const result = yield* Effect.promise(() => Knowledge.readKnowledge(scope));
      assert.deepEqual(
        result.entries[0]?.task?.runs?.map(({ dispatchKey, teamId }) => [dispatchKey, teamId]),
        [[task.key, team.id]],
      );
    }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect.each([true, false])(
  "pins one follow-through dispatch across concurrent requests and rejects a stale role (assigned: %s)",
  (assigned) =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfigModule.ServerConfig;
      const projectId = ProjectId.make(`project:follow-through-${assigned}`);
      const scope = { stateDir, workspaceRoot: stateDir, projectId };
      const role = {
        id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
        name: "Lead",
        model: { instanceId: ProviderInstanceId.make("codex"), model: "review" },
        runtimeMode: "approval-required",
        worktree: false,
        concurrency: 1,
        skills: [],
      } as const;
      const created = yield* Effect.promise(async () => {
        await Knowledge.writeAgentDirectory(
          stateDir,
          {
            revision: (await Knowledge.readAgentDirectory(stateDir, scope)).revision,
            scope: "project",
            projectId,
            change: {
              type: "save",
              role: { ...role, instructions: "Check", budget: null, shortcuts: [] },
            },
          },
          scope,
        );
        return Knowledge.writeKnowledge(
          scope,
          (await Knowledge.readKnowledge(scope)).revision,
          {
            type: "create",
            fields: { kind: "todo", title: "Check" },
            ...(assigned ? { ownerId: role.id } : {}),
          },
          "user",
        );
      });
      const taskId = created.entries[0]?.id;
      assert.isDefined(taskId);
      const owner = { ...role, role: "Check", assignment: "" };
      const input = {
        action: "taskTeam",
        key: "7ae88eca-fb84-438c-9f56-50739a06fea5",
        revision: created.revision,
        team: {
          projectId,
          taskId,
          title: "Check",
          brief: "Both batches",
          mode: "sequence",
          lead: null,
          participants: [owner],
          followThrough: { maxTurns: 6 },
        },
      } as const;
      const calls: unknown[] = [];
      const client = yield* makeStudioClient(
        [
          AuthTerminalOperateScope,
          AuthOrchestrationOperateScope,
          AuthFilesystemReadScope,
          AuthFilesystemWriteScope,
        ],
        calls,
      );
      const send = client[WS_METHODS.workflowsStudio];
      const denied = yield* send({
        ...input,
        team: { ...input.team, participants: [{ ...owner, runtimeMode: "full-access" }] },
      }).pipe(Effect.flip);
      assert.equal(denied._tag, "WorkflowRequestError");
      assert.isEmpty(calls);
      const replies = yield* Effect.all([send(input), send(input)], { concurrency: 2 });
      assert.deepEqual(replies, [{ runId: "studio-run-1" }, { runId: "studio-run-1" }]);
      assert.lengthOf(calls, 1);
      assert.deepInclude(calls[0], {
        start: {
          workflow: "cox-task-team",
          input: {
            ...input.team,
            followThrough: {
              maxTurns: 6,
              ...(assigned ? { boundToOwner: true } : {}),
            },
          },
          options: {
            version: 1,
            idempotencyKey: `task:${projectId}:${taskId}:${input.key}`,
            studio: { fingerprint: "cox-task-team-v1" },
          },
        },
      });
      const data = yield* Effect.promise(() => Knowledge.readKnowledge(scope));
      assert.isFalse(data.entries[0]?.done);
      assert.deepEqual(
        data.entries[0]?.task?.runs?.map((r) => [r.id, r.dispatchKey]),
        [["studio-run-1", input.key]],
      );
    }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect(
  "workflow studio needs terminal permission to open and orchestration operate to start",
  () =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const startInput = {
        action: "start" as const,
        workflow: "release",
        version: 2,
        key: "owner/repo#1",
        input: { target: "main" },
        fingerprint: "fp-1",
        threadId: "thread-1",
        wake: true,
      };

      const readOnly = yield* makeStudioClient([AuthOrchestrationReadScope], calls);
      const refusedOpen = yield* readOnly[WS_METHODS.workflowsStudio]({
        action: "catalog",
      }).pipe(Effect.flip);
      assert.equal(refusedOpen._tag, "EnvironmentAuthorizationError");

      const terminalOnly = yield* makeStudioClient([AuthTerminalOperateScope], calls);
      assert.deepEqual(yield* terminalOnly[WS_METHODS.workflowsStudio]({ action: "catalog" }), {
        entries: [studioEntry],
      });
      const refusedStart = yield* terminalOnly[WS_METHODS.workflowsStudio](startInput).pipe(
        Effect.flip,
      );
      assert.equal(refusedStart._tag, "EnvironmentAuthorizationError");
      for (const action of ["pause", "recover"] as const) {
        const denied = yield* terminalOnly[WS_METHODS.workflowsStudio]({
          action,
          runId: "run-1",
        }).pipe(Effect.flip);
        assert.equal(denied._tag, "EnvironmentAuthorizationError");
      }
      assert.deepEqual(calls, []);

      const operator = yield* makeStudioClient(
        [AuthTerminalOperateScope, AuthOrchestrationOperateScope],
        calls,
      );
      assert.deepEqual(yield* operator[WS_METHODS.workflowsStudio](startInput), {
        runId: "studio-run-1",
      });
      assert.deepEqual(calls, [
        {
          start: {
            workflow: "release",
            input: { target: "main" },
            options: {
              idempotencyKey: "owner/repo#1",
              version: 2,
              studio: { fingerprint: "fp-1", threadId: "thread-1", wake: true },
            },
          },
        },
      ]);

      const stale = yield* operator[WS_METHODS.workflowsStudio]({
        ...startInput,
        key: "owner/repo#2",
        fingerprint: "fp-old",
      }).pipe(Effect.flip);
      assert.equal(stale._tag, "WorkflowRequestError");
      assert.isTrue(stale.message.includes("changed"));
      assert.equal(calls.length, 1);
    }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect("old definition RPCs refuse managed project snapshot files", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const client = yield* makeStudioClient([AuthTerminalOperateScope], calls);

    const saved = yield* client[WS_METHODS.workflowsSaveDefinition]({
      name: "cox-project-p1-release.ts",
      source: "export default workflow",
    });
    assert.isFalse(saved.changed);
    assert.isTrue(saved.problems[0]?.message.includes("cox-project-"));
    const deleted = yield* client[WS_METHODS.workflowsDeleteDefinition]({
      name: "cox-project-p1-release.ts",
    });
    assert.isFalse(deleted.changed);
    assert.isTrue(deleted.problems[0]?.message.includes("cox-project-"));
    assert.deepEqual(calls, []);

    assert.deepEqual(
      yield* client[WS_METHODS.workflowsSaveDefinition]({
        name: "release.ts",
        source: "export default workflow",
      }),
      { changed: true, problems: [] },
    );
    assert.deepEqual(yield* client[WS_METHODS.workflowsDeleteDefinition]({ name: "release.ts" }), {
      changed: true,
      problems: [],
    });
    assert.deepEqual(calls, [
      { save: ["release.ts", "export default workflow"] },
      { remove: "release.ts" },
    ]);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

const omittableShellTags = [
  ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
] as const;
const omittableShellRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof omittableShellTags)[number]
    > => !(omittableShellTags as ReadonlyArray<string>).includes(tag),
  ),
);
const omittableShellStores = Layer.mergeAll(
  EventStore.layer,
  OrchestrationEventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
).pipe(Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)));
const decodeWireThreadFamily = Schema.decodeUnknownEffect(
  Schema.toCodecJson(OrchestrationV2ThreadFamily),
);
const decodeWireWorktreeThreadIds = Schema.decodeUnknownEffect(
  Schema.toCodecJson(OrchestrationV2WorktreeThreadIds),
);

const seedOmittableShellThread = Effect.fn("test.seedOmittableShellThread")(function* (input: {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly instanceId: ProviderInstanceId;
  readonly parentThreadId?: ThreadId | null;
  readonly rootThreadId?: ThreadId;
  readonly worktreePath?: string | null;
  readonly archived?: boolean;
  readonly deleted?: boolean;
}) {
  const sink = yield* EventSink.EventSinkV2;
  const now = DateTime.makeUnsafe("2026-10-23T00:00:00.000Z");
  const parentThreadId = input.parentThreadId ?? null;
  const baseThread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: input.id,
    projectId: input.projectId,
    title: `Thread ${input.id}`,
    providerInstanceId: input.instanceId,
    modelSelection: { instanceId: input.instanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath ?? null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId,
      relationshipToParent: parentThreadId === null ? null : "subagent",
      rootThreadId: input.rootThreadId ?? input.id,
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  };
  const events: Array<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`${input.id}:created`),
      type: "thread.created",
      threadId: input.id,
      occurredAt: now,
      payload: baseThread,
    },
  ];
  if (input.archived === true) {
    events.push({
      id: EventId.make(`${input.id}:archived`),
      type: "thread.archived",
      threadId: input.id,
      occurredAt: now,
      payload: { ...baseThread, archivedAt: now },
    });
  }
  if (input.deleted === true) {
    events.push({
      id: EventId.make(`${input.id}:deleted`),
      type: "thread.deleted",
      threadId: input.id,
      occurredAt: now,
      payload: { ...baseThread, deletedAt: now },
    });
  }
  yield* sink.write({ events });
});

// Serves the omittable-shell RPCs through RpcServer JSON wire serialization against real SQLite stores.
const makeOmittableShellWireCaller = Effect.fn("test.makeOmittableShellWireCaller")(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
  const scopes = [AuthOrchestrationReadScope];
  const projectionError = (cause: unknown) =>
    new Orchestrator.OrchestratorProjectionError({
      threadId: ThreadId.make("thread:shell"),
      cause,
    });
  const services = Layer.mergeAll(
    layerUnusedConfigRpcServices,
    Layer.fresh(layerConfigSources),
    Layer.mock(ExternalLauncher.ExternalLauncher)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(UsageLimitSources.UsageLimitSources)({}),
    Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
    Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
    Layer.mock(ServerEnvironment.ServerEnvironment)({}),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      readShellSnapshot: (options) =>
        projections
          .readShellSnapshot(options)
          .pipe(Effect.mapError(projectionError), Effect.map(Effect.mapError(projectionError))),
    }),
    Layer.mock(TaskFolders.TaskFolders)({
      worktreeThreadIds: (worktreePath) =>
        projections.getThreadWorktreePaths({ includeArchived: true }).pipe(
          Effect.orDie,
          Effect.flatMap((bindings) => TaskFolders.findWorktreeThreadIds(bindings, worktreePath)),
          Effect.provide(NodeServices.layer),
        ),
    }),
    Layer.succeed(OrchestrationEventStore.OrchestrationEventStore, applicationEvents),
    Layer.succeed(SqlClient.SqlClient, sql),
  );
  const responses = yield* Queue.unbounded<RpcMessage.FromServerEncoded>();
  const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
  const protocol = yield* RpcServer.Protocol.make((write) =>
    Effect.gen(function* () {
      yield* Deferred.succeed(receive, write);
      const serialization = yield* RpcSerialization.RpcSerialization;
      return {
        disconnects: yield* Queue.unbounded<number>(),
        send: (_clientId, response) => Queue.offer(responses, response),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([0])),
        initialMessage: Effect.succeedNone,
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: true,
        codecFor: serialization.codecFor,
      };
    }),
  ).pipe(Effect.provide(RpcSerialization.layerJson));

  yield* RpcServer.make(omittableShellRpcs, WS_RPC_SERVER_OPTIONS).pipe(
    Effect.provide(
      layerWsRpc(
        {
          sessionId: AuthSessionId.make("omittable-shell-test"),
          subject: "omittable-shell-test",
          method: "browser-session-cookie",
          scopes,
        },
        {},
        yield* ServerBrowser.ServerBrowser,
        () => Effect.void,
      ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
    ),
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.forkScoped,
  );

  const write = yield* Deferred.await(receive);
  let nextRequestId = 1;
  return Effect.fn("test.callOmittableShellWire")(function* (
    tag: (typeof omittableShellTags)[number],
    payload: unknown,
  ) {
    const id = String(nextRequestId++);
    yield* write(0, { _tag: "Request", id, tag, payload, headers: [] });
    const response = yield* Queue.take(responses);
    assert.strictEqual(response._tag, "Exit");
    if (response._tag !== "Exit") throw new Error(`Unexpected RPC response: ${response._tag}`);
    assert.strictEqual(response.exit._tag, "Success");
    if (response.exit._tag !== "Success") {
      throw new Error(`RPC ${tag} failed: ${JSON.stringify(response.exit)}`);
    }
    return response.exit.value;
  });
});

const layerOmittableShellTest = Layer.mergeAll(
  EventSink.layer.pipe(Layer.provideMerge(Layer.fresh(omittableShellStores))),
  Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
  Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
  Layer.mock(ServerBrowser.ServerBrowser)({}),
);

it.effect(
  "getThreadFamily with compactShell and compactIds encodes active family threads compactly and excludes archived ones",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:family-compact");
      const instanceId = ProviderInstanceId.make("codex-family-instance");
      const rootId = ThreadId.make("thread:family-root");
      const activeChildId = ThreadId.make("thread:family-active-child");
      const archivedChildId = ThreadId.make("thread:family-archived-child");
      const unrelatedId = ThreadId.make("thread:unrelated-root");

      yield* seedOmittableShellThread({ id: rootId, projectId, instanceId });
      yield* seedOmittableShellThread({
        id: activeChildId,
        projectId,
        instanceId,
        parentThreadId: rootId,
        rootThreadId: rootId,
      });
      yield* seedOmittableShellThread({
        id: archivedChildId,
        projectId,
        instanceId,
        parentThreadId: rootId,
        rootThreadId: rootId,
        archived: true,
      });
      yield* seedOmittableShellThread({ id: unrelatedId, projectId, instanceId });

      const call = yield* makeOmittableShellWireCaller();
      const plainWire = (yield* call(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
        threadId: rootId,
      })) as Record<string, unknown>;
      const compactWire = (yield* call(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
        threadId: activeChildId,
        compactShell: true,
        compactIds: true,
      })) as Record<string, unknown>;

      assert.isUndefined(plainWire.compactShell);
      assert.isUndefined(plainWire.ids);
      assert.strictEqual(compactWire.compactShell, true);
      assert.isTrue(Array.isArray(compactWire.ids));
      const ids = compactWire.ids as ReadonlyArray<string>;
      assert.isTrue(ids.includes(projectId));
      assert.isTrue(ids.includes(rootId));
      assert.isTrue(ids.includes(instanceId));
      assert.isTrue(ids.includes("gpt-5.4"));
      const compactRows = compactWire.threads as ReadonlyArray<Record<string, unknown>>;
      assert.strictEqual(compactRows.length, 2);
      for (const row of compactRows) {
        assert.isFalse("runtimeMode" in row);
        assert.isFalse("interactionMode" in row);
        assert.isFalse("providerInstanceId" in row);
        assert.isFalse("archivedAt" in row);
        assert.strictEqual(typeof row.projectId, "number");
      }
      assert.isBelow(JSON.stringify(compactWire).length, JSON.stringify(plainWire).length);

      const plainDecoded = yield* decodeWireThreadFamily(plainWire);
      const compactDecoded = yield* decodeWireThreadFamily(compactWire);
      assert.deepEqual(compactDecoded, plainDecoded);
      assert.deepEqual(
        compactDecoded.threads.map((thread) => thread.id).toSorted(),
        [activeChildId, rootId].toSorted(),
      );
    }).pipe(Effect.provide(Layer.fresh(layerOmittableShellTest)), Effect.scoped),
);

it.effect("getWorktreeThreadIds returns both active and archived threads owning a worktree", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:worktree-owners");
    const instanceId = ProviderInstanceId.make("codex-worktree-instance");
    const sharedWorktree = "/worktrees/shared-feature";
    const archivedOnlyWorktree = "/worktrees/archived-only";
    const activeOwnerId = ThreadId.make("thread:worktree-active");
    const archivedOwnerId = ThreadId.make("thread:worktree-archived");
    const archivedOnlyOwnerId = ThreadId.make("thread:worktree-archived-only");
    const deletedThreadId = ThreadId.make("thread:worktree-deleted");
    const otherWorktreeId = ThreadId.make("thread:worktree-other");

    yield* seedOmittableShellThread({
      id: activeOwnerId,
      projectId,
      instanceId,
      worktreePath: sharedWorktree,
    });
    yield* seedOmittableShellThread({
      id: archivedOwnerId,
      projectId,
      instanceId,
      worktreePath: sharedWorktree,
      archived: true,
    });
    yield* seedOmittableShellThread({
      id: archivedOnlyOwnerId,
      projectId,
      instanceId,
      worktreePath: archivedOnlyWorktree,
      archived: true,
    });
    yield* seedOmittableShellThread({
      id: deletedThreadId,
      projectId,
      instanceId,
      worktreePath: sharedWorktree,
      deleted: true,
    });
    yield* seedOmittableShellThread({
      id: otherWorktreeId,
      projectId,
      instanceId,
      worktreePath: "/worktrees/other",
    });

    const call = yield* makeOmittableShellWireCaller();
    const sharedResult = yield* decodeWireWorktreeThreadIds(
      yield* call(ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds, {
        worktreePath: sharedWorktree,
      }),
    );
    assert.deepEqual(
      sharedResult.threadIds.toSorted(),
      [activeOwnerId, archivedOwnerId].toSorted(),
    );

    const archivedOnlyResult = yield* decodeWireWorktreeThreadIds(
      yield* call(ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds, {
        worktreePath: archivedOnlyWorktree,
      }),
    );
    assert.deepEqual(archivedOnlyResult.threadIds, [archivedOnlyOwnerId]);
  }).pipe(Effect.provide(Layer.fresh(layerOmittableShellTest)), Effect.scoped),
);

it.effect("getWorktreeThreadIds finds a thread that stores a symlink alias of the worktree", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tmp = yield* fileSystem.makeTempDirectoryScoped();
    const worktree = `${tmp}/feature`;
    const alias = `${tmp}/feature-alias`;
    yield* fileSystem.makeDirectory(worktree);
    yield* fileSystem.symlink(worktree, alias);
    const aliasOwnerId = ThreadId.make("thread:worktree-alias-owner");
    yield* seedOmittableShellThread({
      id: aliasOwnerId,
      projectId: ProjectId.make("project:worktree-alias"),
      instanceId: ProviderInstanceId.make("codex-worktree-alias-instance"),
      worktreePath: alias,
      archived: true,
    });

    const call = yield* makeOmittableShellWireCaller();
    const result = yield* decodeWireWorktreeThreadIds(
      yield* call(ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds, { worktreePath: worktree }),
    );
    assert.deepEqual(result.threadIds, [aliasOwnerId]);
  }).pipe(
    Effect.provide(Layer.mergeAll(Layer.fresh(layerOmittableShellTest), NodeServices.layer)),
    Effect.scoped,
  ),
);

const serverConfigEventJsonCodec = Schema.toCodecJson(ServerConfigStreamEvent);
const encodeServerConfigEventJson = Schema.encodeSync(serverConfigEventJsonCodec);
const decodeServerConfigEventJson = Schema.decodeUnknownSync(serverConfigEventJsonCodec);
const serverSettingsUpdateResultJsonCodec = Schema.toCodecJson(ServerSettingsUpdateResult);
const encodeServerSettingsUpdateResultJson = Schema.encodeSync(serverSettingsUpdateResultJsonCodec);
const decodeServerSettingsUpdateResultJson = Schema.decodeUnknownSync(
  serverSettingsUpdateResultJsonCodec,
);

const compactConfigTags = [
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.serverUpdateSettings,
  WS_METHODS.serverUpsertKeybinding,
  WS_METHODS.serverRemoveKeybinding,
] as const;
const compactConfigRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof compactConfigTags)[number]
    > => !(compactConfigTags as ReadonlyArray<string>).includes(tag),
  ),
);
type CompactConfigRpcError = Rpc.ErrorExit<RpcGroup.Rpcs<typeof compactConfigRpcs>>;

const makeCompactConfigResponseHandler =
  (
    streamQueues: ReadonlyMap<
      RpcMessage.RequestId,
      Queue.Queue<ServerConfigStreamEvent, CompactConfigRpcError>
    >,
    unaryReplies: Queue.Queue<readonly [string, unknown], CompactConfigRpcError>,
  ) =>
  (
    response: RpcMessage.FromServer<RpcGroup.Rpcs<typeof compactConfigRpcs>>,
  ): Effect.Effect<void> => {
    if (response._tag === "Chunk") {
      const target = streamQueues.get(response.requestId);
      return target
        ? Effect.forEach(
            response.values,
            (event) => Queue.offer(target, event as ServerConfigStreamEvent),
            { discard: true },
          )
        : Effect.void;
    }
    if (response._tag === "Exit") {
      const streamTarget = streamQueues.get(response.requestId);
      if (streamTarget) {
        return response.exit._tag === "Failure"
          ? Queue.failCause(streamTarget, response.exit.cause).pipe(Effect.asVoid)
          : Queue.failCause(
              streamTarget,
              Cause.die(`Subscription ${String(response.requestId)} ended unexpectedly`),
            ).pipe(Effect.asVoid);
      }
      return response.exit._tag === "Success"
        ? Queue.offer(unaryReplies, [String(response.requestId), response.exit.value]).pipe(
            Effect.asVoid,
          )
        : Queue.failCause(unaryReplies, response.exit.cause).pipe(Effect.asVoid);
    }
    if (response._tag === "Defect") {
      const cause = Cause.die(response.defect);
      return Effect.forEach(streamQueues.values(), (queue) => Queue.failCause(queue, cause), {
        discard: true,
      }).pipe(Effect.andThen(Queue.failCause(unaryReplies, cause)), Effect.asVoid);
    }
    return Effect.void;
  };

it.effect(
  "compact ServerConfig cuts bootstrap and settings-edit RX bytes while keeping exact parity with legacy clients",
  () =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const claudeOptions: ReadonlyArray<ProviderOptionDescriptor> = [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          currentValue: "high",
          description: "Controls reasoning depth and response latency.",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High", isDefault: true },
            { id: "max", label: "Max" },
          ],
        },
        {
          id: "fastMode",
          label: "Fast mode",
          type: "boolean",
          currentValue: false,
          description: "Use lower-latency routing when available.",
        },
        {
          id: "contextWindow",
          label: "Context window",
          type: "select",
          currentValue: "200k",
          options: [
            { id: "200k", label: "200K", isDefault: true },
            { id: "1m", label: "1M" },
          ],
        },
      ];
      const codexOptions: ReadonlyArray<ProviderOptionDescriptor> = [
        {
          id: "reasoningEffort",
          label: "Reasoning effort",
          type: "select",
          currentValue: "medium",
          description: "Controls Codex reasoning token budget.",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra high" },
          ],
        },
        {
          id: "serviceTier",
          label: "Service tier",
          type: "select",
          currentValue: "default",
          options: [
            { id: "default", label: "Default", isDefault: true },
            { id: "fast", label: "Fast" },
          ],
        },
      ];
      const antigravityOptions: ReadonlyArray<ProviderOptionDescriptor> = [
        {
          id: "thought_level",
          label: "Thinking level",
          type: "select",
          currentValue: "medium",
          description: "Controls thinking budget for Antigravity models.",
          options: [
            { id: "minimal", label: "Minimal" },
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ];

      const makeProvider = (
        instanceId: string,
        driver: string,
        count: number,
        optionDescriptors: ReadonlyArray<ProviderOptionDescriptor>,
        checkedAt = "2026-11-01T00:00:00.000Z",
      ): ServerProvider => ({
        instanceId: ProviderInstanceId.make(instanceId),
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt,
        models: Array.from({ length: count }, (_, index) => ({
          slug: `${driver}-model-${index}`,
          name: `${driver} Model ${index}`,
          isCustom: false,
          capabilities: { optionDescriptors },
        })),
        slashCommands: [],
        skills: [],
      });

      const initialProviders: ReadonlyArray<ServerProvider> = [
        makeProvider("claudeAgent", "claudeAgent", 10, claudeOptions),
        makeProvider("codex", "codex", 8, codexOptions),
        makeProvider("antigravity", "antigravity", 8, antigravityOptions),
      ];
      let currentProviders = initialProviders;
      const providerChanges = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      const providerSubscribed = yield* Queue.unbounded<void>();
      const providerPulled = yield* Queue.unbounded<void>();
      const legacyEvents = yield* Queue.unbounded<ServerConfigStreamEvent, CompactConfigRpcError>();
      const compactEvents = yield* Queue.unbounded<
        ServerConfigStreamEvent,
        CompactConfigRpcError
      >();
      const unaryReplies = yield* Queue.unbounded<
        readonly [string, unknown],
        CompactConfigRpcError
      >();
      const legacyRequestId = RpcMessage.RequestId("legacy-config");
      const compactRequestId = RpcMessage.RequestId("compact-config");
      const streamQueues = new Map([
        [legacyRequestId, legacyEvents],
        [compactRequestId, compactEvents],
      ]);
      const scopes = [AuthOrchestrationReadScope, AuthSettingsWriteScope];
      const services = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          resolveAvailableEditors: () => Effect.succeed([]),
          resolveSettledAvailableEditors: () => Effect.succeed([]),
          resolveFileManagerRevealKind: () => Effect.undefined,
          resolveSettledFileManagerRevealKind: () => Effect.undefined,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => currentProviders),
          streamChanges: Stream.unwrap(
            PubSub.subscribe(providerChanges).pipe(
              Effect.tap(() => Queue.offer(providerSubscribed, undefined)),
              Effect.map((subscription) =>
                Stream.fromSubscription(subscription).pipe(
                  Stream.tap(() => Queue.offer(providerPulled, undefined)),
                ),
              ),
            ),
          ),
        }),
        Layer.mock(UsageLimitSources.UsageLimitSources)({ streamChanges: Stream.make([]) }),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: process.cwd(),
        }),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("compact-config-test"),
            label: "Compact Config Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              loginMode: "local",
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "compact-config-session",
            }),
        }),
      );
      const server = yield* RpcServer.makeNoSerialization(compactConfigRpcs, {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: makeCompactConfigResponseHandler(streamQueues, unaryReplies),
      }).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("compact-test"),
              subject: "compact-test",
              method: "browser-session-cookie",
              scopes,
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
        ),
      );

      yield* server.write(0, {
        _tag: "Request",
        id: legacyRequestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {},
        headers: Headers.empty,
      });
      yield* server.write(0, {
        _tag: "Request",
        id: compactRequestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {
          keybindingsOverridesOnly: true,
          keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
          modelCapabilityProfiles: true,
          sparseSettings: true,
          settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
          providerStatusDeltas: true,
        },
        headers: Headers.empty,
      });

      const legacyBootstrap = yield* Queue.take(legacyEvents);
      const compactBootstrap = yield* Queue.take(compactEvents);
      assert.equal(legacyBootstrap.type, "snapshot");
      assert.equal(compactBootstrap.type, "compactSnapshot");
      if (legacyBootstrap.type !== "snapshot" || compactBootstrap.type !== "compactSnapshot") {
        return yield* Effect.die("Missing initial bootstrap snapshots");
      }

      const legacyBootstrapWire = JSON.stringify(encodeServerConfigEventJson(legacyBootstrap));
      const compactBootstrapWire = JSON.stringify(encodeServerConfigEventJson(compactBootstrap));
      const decodedCompactBootstrap = decodeServerConfigEventJson(JSON.parse(compactBootstrapWire));
      assert.equal(decodedCompactBootstrap.type, "compactSnapshot");
      if (decodedCompactBootstrap.type !== "compactSnapshot") {
        return yield* Effect.die("Expected compactSnapshot after wire round-trip");
      }
      assert.deepEqual(decodedCompactBootstrap.config.keybindings, []);
      assert.equal(decodedCompactBootstrap.config.keybindingsOverridesOnly, true);
      assert.equal(
        Object.keys(decodedCompactBootstrap.config.modelCapabilityProfiles ?? {}).length,
        3,
      );
      assert.isDefined(decodedCompactBootstrap.config.sparseSettings);
      assert.equal(decodedCompactBootstrap.config.sparseSettings?.idleCompaction, "onReturn");
      assert.isAtMost(Object.keys(decodedCompactBootstrap.config.sparseSettings ?? {}).length, 3);

      const expandedBootstrap = {
        ...expandCompactServerConfig(decodedCompactBootstrap.config),
        keybindings: mergeWithDefaultKeybindings(decodedCompactBootstrap.config.keybindings),
      };
      assert.deepEqual(expandedBootstrap, legacyBootstrap.config);
      assert.isAtMost(
        Buffer.byteLength(compactBootstrapWire),
        Buffer.byteLength(legacyBootstrapWire) * 0.3,
      );

      yield* server.write(0, { _tag: "Ack", requestId: legacyRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: compactRequestId });

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("update-legacy"),
        tag: WS_METHODS.serverUpdateSettings,
        payload: { patch: { defaultAutoPull: true } },
        headers: Headers.empty,
      });
      const [, legacyReplyValue] = yield* Queue.take(unaryReplies);
      const legacySettingsEvent = yield* Queue.take(legacyEvents);
      const compactSettingsEvent = yield* Queue.take(compactEvents);
      yield* server.write(0, { _tag: "Ack", requestId: legacyRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: compactRequestId });

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("update-compact"),
        tag: WS_METHODS.serverUpdateSettings,
        payload: {
          patch: { enableProviderUpdateChecks: false },
          sparseResult: true,
          settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
        },
        headers: Headers.empty,
      });
      const [, compactReplyValue] = yield* Queue.take(unaryReplies);
      const legacySettingsEvent2 = yield* Queue.take(legacyEvents);
      const compactSettingsEvent2 = yield* Queue.take(compactEvents);
      yield* server.write(0, { _tag: "Ack", requestId: legacyRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: compactRequestId });

      assert.equal(legacySettingsEvent.type, "settingsUpdated");
      assert.equal(compactSettingsEvent.type, "settingsPatched");
      assert.equal(legacySettingsEvent2.type, "settingsUpdated");
      assert.equal(compactSettingsEvent2.type, "settingsPatched");
      if (
        legacySettingsEvent.type !== "settingsUpdated" ||
        compactSettingsEvent.type !== "settingsPatched" ||
        legacySettingsEvent2.type !== "settingsUpdated" ||
        compactSettingsEvent2.type !== "settingsPatched"
      ) {
        return yield* Effect.die("Expected settings update events");
      }

      const afterFirstPatch = applyServerSettingsWirePatch(
        expandedBootstrap.settings,
        compactSettingsEvent.payload,
      );
      assert.deepEqual(afterFirstPatch, legacySettingsEvent.payload.settings);
      const afterSecondPatch = applyServerSettingsWirePatch(
        afterFirstPatch,
        compactSettingsEvent2.payload,
      );
      assert.deepEqual(afterSecondPatch, legacySettingsEvent2.payload.settings);

      const legacyFirstReplyWire = JSON.stringify(
        encodeServerSettingsUpdateResultJson(legacyReplyValue as never),
      );
      assert.isUndefined((JSON.parse(legacyFirstReplyWire) as Record<string, unknown>)._tag);
      assert.deepEqual(
        decodeServerSettingsUpdateResultJson(JSON.parse(legacyFirstReplyWire)),
        legacySettingsEvent.payload.settings,
      );

      // Encode an unmarked full reply for the same second edit so the size ratio isolates compaction.
      const legacyReplyWire = JSON.stringify(
        encodeServerSettingsUpdateResultJson(legacySettingsEvent2.payload.settings),
      );
      assert.isUndefined((JSON.parse(legacyReplyWire) as Record<string, unknown>)._tag);
      const compactReplyWire = JSON.stringify(
        encodeServerSettingsUpdateResultJson(compactReplyValue as never),
      );
      assert.deepEqual(
        decodeServerSettingsUpdateResultJson(JSON.parse(compactReplyWire)),
        legacySettingsEvent2.payload.settings,
      );

      const legacyEditRxBytes =
        Buffer.byteLength(legacyReplyWire) +
        Buffer.byteLength(JSON.stringify(encodeServerConfigEventJson(legacySettingsEvent2)));
      const compactEditRxBytes =
        Buffer.byteLength(compactReplyWire) +
        Buffer.byteLength(JSON.stringify(encodeServerConfigEventJson(compactSettingsEvent2)));
      assert.isAtMost(compactEditRxBytes, legacyEditRxBytes * 0.25);

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("upsert-kb"),
        tag: WS_METHODS.serverUpsertKeybinding,
        payload: {
          key: "mod+d",
          command: "diff.toggle",
          when: "false",
          replace: { key: "mod+d", command: "diff.toggle", when: "!terminalFocus" },
          overridesOnly: true,
          keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
        },
        headers: Headers.empty,
      });
      const [, upsertReply] = yield* Queue.take(unaryReplies);
      const legacyKbEvent = yield* Queue.take(legacyEvents);
      const compactKbEvent = yield* Queue.take(compactEvents);
      yield* server.write(0, { _tag: "Ack", requestId: legacyRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: compactRequestId });

      assert.equal(legacyKbEvent.type, "keybindingsUpdated");
      assert.equal(compactKbEvent.type, "keybindingsUpdated");
      if (
        legacyKbEvent.type !== "keybindingsUpdated" ||
        compactKbEvent.type !== "keybindingsUpdated"
      ) {
        return yield* Effect.die("Expected keybindingsUpdated");
      }
      assert.equal(compactKbEvent.payload.keybindings.length, 1);
      assert.equal(compactKbEvent.payload.overridesOnly, true);
      assert.deepEqual(
        (upsertReply as { readonly keybindings: unknown }).keybindings,
        compactKbEvent.payload.keybindings,
      );
      assert.equal((upsertReply as { readonly overridesOnly?: boolean }).overridesOnly, true);
      assert.equal(
        mergeWithDefaultKeybindings(compactKbEvent.payload.keybindings).length,
        DEFAULT_RESOLVED_KEYBINDINGS.length,
      );
      assert.deepEqual(
        mergeWithDefaultKeybindings(compactKbEvent.payload.keybindings).filter(
          (rule) => rule.command === "diff.toggle",
        ),
        legacyKbEvent.payload.keybindings.filter((rule) => rule.command === "diff.toggle"),
      );

      yield* Queue.take(providerSubscribed);
      yield* Queue.take(providerSubscribed);
      const updatedProviders: ReadonlyArray<ServerProvider> = [
        makeProvider("claudeAgent", "claudeAgent", 11, claudeOptions, "2026-11-01T00:05:00.000Z"),
        initialProviders[1]!,
        initialProviders[2]!,
      ];
      currentProviders = updatedProviders;
      yield* PubSub.publish(providerChanges, updatedProviders);
      yield* Queue.take(providerPulled);
      yield* Queue.take(providerPulled);
      yield* TestClock.adjust("1 second");

      const legacyProviderEvent = yield* Queue.take(legacyEvents);
      const compactProviderEvent = yield* Queue.take(compactEvents);
      assert.equal(legacyProviderEvent.type, "providerStatuses");
      assert.equal(compactProviderEvent.type, "providerStatuses");
      if (
        legacyProviderEvent.type !== "providerStatuses" ||
        compactProviderEvent.type !== "providerStatuses"
      ) {
        return yield* Effect.die("Expected provider status events");
      }
      assert.deepEqual(
        expandProviderModelCapabilities(
          compactProviderEvent.payload.providers,
          compactProviderEvent.payload.modelCapabilityProfiles,
        ),
        legacyProviderEvent.payload.providers,
      );

      yield* server.write(0, { _tag: "Interrupt", requestId: legacyRequestId, interruptors: [] });
      yield* server.write(0, { _tag: "Interrupt", requestId: compactRequestId, interruptors: [] });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
      Effect.scoped,
    ),
);

it.effect(
  "falls back to full settings and keybindings when defaults digests are missing or mismatched",
  () =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const sharedOptions: ReadonlyArray<ProviderOptionDescriptor> = [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          currentValue: "high",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High", isDefault: true },
          ],
        },
      ];
      const providers: ReadonlyArray<ServerProvider> = [
        {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-01T00:00:00.000Z",
          models: [
            {
              slug: "claude-a",
              name: "Claude A",
              isCustom: false,
              capabilities: { optionDescriptors: sharedOptions },
            },
            {
              slug: "claude-b",
              name: "Claude B",
              isCustom: false,
              capabilities: { optionDescriptors: sharedOptions },
            },
          ],
          slashCommands: [],
          skills: [],
        },
      ];

      const missingEvents = yield* Queue.unbounded<
        ServerConfigStreamEvent,
        CompactConfigRpcError
      >();
      const mismatchedEvents = yield* Queue.unbounded<
        ServerConfigStreamEvent,
        CompactConfigRpcError
      >();
      const unaryReplies = yield* Queue.unbounded<
        readonly [string, unknown],
        CompactConfigRpcError
      >();
      const missingRequestId = RpcMessage.RequestId("missing-digest-config");
      const mismatchedRequestId = RpcMessage.RequestId("mismatched-digest-config");
      const streamQueues = new Map([
        [missingRequestId, missingEvents],
        [mismatchedRequestId, mismatchedEvents],
      ]);
      const scopes = [AuthOrchestrationReadScope, AuthSettingsWriteScope];
      const services = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          resolveAvailableEditors: () => Effect.succeed([]),
          resolveSettledAvailableEditors: () => Effect.succeed([]),
          resolveFileManagerRevealKind: () => Effect.undefined,
          resolveSettledFileManagerRevealKind: () => Effect.undefined,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(providers),
          streamChanges: Stream.never,
        }),
        Layer.mock(UsageLimitSources.UsageLimitSources)({ streamChanges: Stream.make([]) }),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: process.cwd(),
        }),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("digest-mismatch-test"),
            label: "Digest Mismatch Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              loginMode: "local",
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "digest-mismatch-session",
            }),
        }),
      );
      const server = yield* RpcServer.makeNoSerialization(compactConfigRpcs, {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: makeCompactConfigResponseHandler(streamQueues, unaryReplies),
      }).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("digest-mismatch"),
              subject: "digest-mismatch",
              method: "browser-session-cookie",
              scopes,
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
        ),
      );

      yield* server.write(0, {
        _tag: "Request",
        id: missingRequestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {
          keybindingsOverridesOnly: true,
          sparseSettings: true,
        },
        headers: Headers.empty,
      });
      yield* server.write(0, {
        _tag: "Request",
        id: mismatchedRequestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {
          keybindingsOverridesOnly: true,
          keybindingsDefaultsDigest: "0000000000000000",
          modelCapabilityProfiles: true,
          sparseSettings: true,
          settingsDefaultsDigest: "ffffffffffffffff",
        },
        headers: Headers.empty,
      });

      const missingBootstrap = yield* Queue.take(missingEvents);
      const mismatchedBootstrap = yield* Queue.take(mismatchedEvents);
      assert.equal(missingBootstrap.type, "snapshot");
      assert.equal(mismatchedBootstrap.type, "compactSnapshot");
      if (missingBootstrap.type !== "snapshot" || mismatchedBootstrap.type !== "compactSnapshot") {
        return yield* Effect.die("Expected fallback bootstrap events");
      }
      assert.deepEqual(missingBootstrap.config.keybindings, DEFAULT_RESOLVED_KEYBINDINGS);
      assert.deepEqual(mismatchedBootstrap.config.keybindings, DEFAULT_RESOLVED_KEYBINDINGS);
      assert.isUndefined(mismatchedBootstrap.config.keybindingsOverridesOnly);
      assert.isUndefined(mismatchedBootstrap.config.sparseSettings);
      assert.deepEqual(mismatchedBootstrap.config.settings, missingBootstrap.config.settings);
      assert.isDefined(mismatchedBootstrap.config.modelCapabilityProfiles);

      yield* server.write(0, { _tag: "Ack", requestId: missingRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: mismatchedRequestId });

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("update-missing-digest"),
        tag: WS_METHODS.serverUpdateSettings,
        payload: { patch: { defaultAutoPull: true }, sparseResult: true },
        headers: Headers.empty,
      });
      const [, missingUpdateReply] = yield* Queue.take(unaryReplies);
      const missingSettingsEvent = yield* Queue.take(missingEvents);
      const mismatchedSettingsEvent = yield* Queue.take(mismatchedEvents);
      yield* server.write(0, { _tag: "Ack", requestId: missingRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: mismatchedRequestId });

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("update-mismatched-digest"),
        tag: WS_METHODS.serverUpdateSettings,
        payload: {
          patch: { enableProviderUpdateChecks: false },
          sparseResult: true,
          settingsDefaultsDigest: "ffffffffffffffff",
        },
        headers: Headers.empty,
      });
      const [, mismatchedUpdateReply] = yield* Queue.take(unaryReplies);
      const missingSettingsEvent2 = yield* Queue.take(missingEvents);
      const mismatchedSettingsEvent2 = yield* Queue.take(mismatchedEvents);
      yield* server.write(0, { _tag: "Ack", requestId: missingRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: mismatchedRequestId });

      assert.equal(missingSettingsEvent.type, "settingsUpdated");
      assert.equal(mismatchedSettingsEvent.type, "settingsUpdated");
      assert.equal(missingSettingsEvent2.type, "settingsUpdated");
      assert.equal(mismatchedSettingsEvent2.type, "settingsUpdated");

      const missingReplyWire = JSON.parse(
        JSON.stringify(encodeServerSettingsUpdateResultJson(missingUpdateReply as never)),
      ) as Record<string, unknown>;
      const mismatchedReplyWire = JSON.parse(
        JSON.stringify(encodeServerSettingsUpdateResultJson(mismatchedUpdateReply as never)),
      ) as Record<string, unknown>;
      assert.isUndefined(missingReplyWire._tag);
      assert.isUndefined(mismatchedReplyWire._tag);
      assert.equal(missingReplyWire.defaultAutoPull, true);
      assert.equal(mismatchedReplyWire.enableProviderUpdateChecks, false);

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("upsert-mismatched-digest"),
        tag: WS_METHODS.serverUpsertKeybinding,
        payload: {
          key: "mod+alt+y",
          command: "terminal.toggle",
          replace: { key: "mod+j", command: "terminal.toggle" },
          overridesOnly: true,
          keybindingsDefaultsDigest: "0000000000000000",
        },
        headers: Headers.empty,
      });
      const [, mismatchedUpsertReply] = yield* Queue.take(unaryReplies);
      const missingKbEvent = yield* Queue.take(missingEvents);
      const mismatchedKbEvent = yield* Queue.take(mismatchedEvents);
      yield* server.write(0, { _tag: "Ack", requestId: missingRequestId });
      yield* server.write(0, { _tag: "Ack", requestId: mismatchedRequestId });

      assert.equal(missingKbEvent.type, "keybindingsUpdated");
      assert.equal(mismatchedKbEvent.type, "keybindingsUpdated");
      if (
        missingKbEvent.type !== "keybindingsUpdated" ||
        mismatchedKbEvent.type !== "keybindingsUpdated"
      ) {
        return yield* Effect.die("Expected full keybindingsUpdated events");
      }
      assert.isUndefined(missingKbEvent.payload.overridesOnly);
      assert.isUndefined(mismatchedKbEvent.payload.overridesOnly);
      assert.equal(missingKbEvent.payload.keybindings.length, DEFAULT_RESOLVED_KEYBINDINGS.length);
      assert.equal(
        mismatchedKbEvent.payload.keybindings.length,
        DEFAULT_RESOLVED_KEYBINDINGS.length,
      );
      const upsertResult = mismatchedUpsertReply as {
        readonly keybindings: ReadonlyArray<unknown>;
        readonly overridesOnly?: boolean;
      };
      assert.isUndefined(upsertResult.overridesOnly);
      assert.equal(upsertResult.keybindings.length, DEFAULT_RESOLVED_KEYBINDINGS.length);

      yield* server.write(0, { _tag: "Interrupt", requestId: missingRequestId, interruptors: [] });
      yield* server.write(0, {
        _tag: "Interrupt",
        requestId: mismatchedRequestId,
        interruptors: [],
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
      Effect.scoped,
    ),
);

const txCleanupTags = [
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  ORCHESTRATION_V2_WS_METHODS.searchThread,
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  WS_METHODS.serverGetConfig,
] as const;
const txCleanupRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof txCleanupTags)[number]
    > => !(txCleanupTags as ReadonlyArray<string>).includes(tag),
  ),
);

it.effect(
  "getThreadProjection serves targeted slices without materializing full snapshots and keeps full legacy reads working",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-05T00:00:00.000Z");
      const threadId = ThreadId.make("thread-targeted-projection");
      const projectId = ProjectId.make("project-targeted-projection");
      const providerInstanceId = ProviderInstanceId.make("claudeAgent");
      const thread: OrchestrationV2AppThread = {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId,
        title: "Targeted",
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "claude-sonnet-4-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
      };
      const session: OrchestrationV2ProviderSession = {
        id: ProviderSessionId.make("session-targeted"),
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId,
        status: "ready",
        cwd: "/workspace/targeted",
        model: "claude-sonnet-4-5",
        capabilities: {
          sessions: {
            supportsMultipleProviderThreadsPerSession: false,
            supportsModelSwitchInSession: false,
            supportsProviderSwitchingViaHandoff: false,
            supportsRuntimeModeSwitchInSession: false,
            pendingRequestsSurviveRestart: false,
          },
          threads: {
            canCreateEmptyThread: false,
            canReadThreadSnapshot: false,
            canRollbackThread: false,
            canForkThread: false,
            canForkFromTurn: false,
            canForkFromSubagentThread: false,
            exposesNativeThreadId: false,
          },
          turns: {
            exposesNativeTurnId: false,
            emitsTurnStarted: false,
            emitsTurnCompleted: false,
            supportsInterrupt: false,
            supportsActiveSteering: false,
            supportsSteeringByInterruptRestart: false,
            supportsQueuedMessages: false,
            terminalStatusQuality: "none",
          },
          streaming: {
            streamsAssistantText: false,
            streamsReasoning: false,
            streamsToolOutput: false,
            streamsPlanText: false,
            emitsMessageCompleted: false,
          },
          tools: {
            exposesToolItemIds: false,
            emitsToolStarted: false,
            emitsToolCompleted: false,
            emitsToolOutput: false,
            supportsMcpTools: false,
            supportsDynamicToolCallbacks: false,
          },
          approvals: {
            supportsCommandApproval: false,
            supportsFileReadApproval: false,
            supportsFileChangeApproval: false,
            supportsApplyPatchApproval: false,
            approvalsHaveNativeRequestIds: false,
            approvalCallbacksAreLiveOnly: false,
            approvalsCanOriginateFromSubagents: false,
          },
          planning: {
            emitsPlanUpdated: false,
            emitsTodoList: false,
            emitsProposedPlan: false,
            supportsStructuredQuestions: false,
            planDeltasHaveItemIds: false,
          },
          subagents: {
            supportsSubagents: false,
            exposesSubagentThreadIds: false,
            emitsSubagentLifecycle: false,
            canWaitForSubagents: false,
            canCloseSubagents: false,
            canForkSubagentThread: false,
          },
          context: {
            acceptsSystemContext: false,
            acceptsDeveloperContext: false,
            acceptsSyntheticUserContext: false,
            canGenerateSummaries: false,
            canConsumeHandoffSummaries: false,
            supportsDeltaHandoff: false,
            supportsFullThreadHandoff: false,
            maxRecommendedHandoffChars: null,
          },
          checkpointing: {
            appCanCheckpointFilesystem: false,
            supportsNestedCheckpointScopes: false,
            providerCanRollbackConversation: false,
            providerRollbackReturnsSnapshot: false,
            providerCanReadConversationSnapshot: false,
          },
          identity: {
            nativeThreadIds: "none",
            nativeTurnIds: "none",
            nativeItemIds: "none",
            nativeRequestIds: "none",
          },
          runtimePolicy: { enforcement: "client-boundary" },
        },
        extensionStatuses: [],
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const subagentA: OrchestrationV2Subagent = {
        id: NodeId.make("subagent-a"),
        threadId,
        runId: RunId.make("run-1"),
        parentNodeId: NodeId.make("node-root"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "First",
        title: null,
        model: null,
        result: null,
        status: "running",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const subagentB: OrchestrationV2Subagent = {
        ...subagentA,
        id: NodeId.make("subagent-b"),
        prompt: "Second",
      };
      const scope: OrchestrationV2CheckpointScope = {
        id: CheckpointScopeId.make("scope-root"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node-root"),
        parentScopeId: null,
        providerThreadId: null,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/workspace/targeted",
        createdAt: now,
      };
      const checkpoint: OrchestrationV2Checkpoint = {
        id: CheckpointId.make("checkpoint-1"),
        threadId,
        scopeId: scope.id,
        runId: RunId.make("run-1"),
        nodeId: NodeId.make("node-root"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("refs/t3/1"),
        status: "ready",
        files: [{ path: "src/index.ts", kind: "modified", additions: 10, deletions: 2 }],
        capturedAt: now,
      };
      const messageId = MessageId.make("msg-1");
      const userTurnItem = {
        createdBy: "user",
        creationSource: "web",
        id: TurnItemId.make("item-msg-1"),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId,
        inputIntent: "turn_start",
        text: "Heavy history message",
        attachments: [],
      } as const;
      const checkpointTurnItem = {
        createdBy: "system",
        creationSource: "server",
        id: TurnItemId.make("item-checkpoint-1"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node-root"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "checkpoint",
        checkpointId: checkpoint.id,
        scopeId: scope.id,
        files: checkpoint.files,
      } as const;
      const fullProjection: OrchestrationV2ThreadProjection = {
        thread,
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [subagentA, subagentB],
        providerSessions: [session],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [
          {
            createdBy: "user",
            creationSource: "web",
            id: messageId,
            threadId,
            runId: null,
            nodeId: null,
            role: "user",
            text: "Heavy history message",
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
        plans: [],
        turnItems: [userTurnItem, checkpointTurnItem],
        checkpointScopes: [scope],
        checkpoints: [checkpoint],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: userTurnItem.id,
            item: userTurnItem,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: checkpointTurnItem.id,
            item: checkpointTurnItem,
          },
        ],
        updatedAt: now,
      };
      const recordCalls: Array<{
        readonly fields: ReadonlyArray<string>;
        readonly filter: unknown;
      }> = [];
      let snapshotWindowCalls = 0;
      const deletedThreadId = ThreadId.make("thread-targeted-deleted");

      const services = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({}),
        Layer.mock(ProviderRegistry.ProviderRegistry)({}),
        Layer.mock(UsageLimitSources.UsageLimitSources)({}),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({}),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadRecords: (requestedThreadId, fields, filter) =>
            Effect.sync(() => {
              recordCalls.push({ fields, filter });
              return (
                requestedThreadId === deletedThreadId
                  ? {
                      ...fullProjection,
                      thread: { ...thread, id: deletedThreadId, deletedAt: now },
                    }
                  : fullProjection
              ) as never;
            }),
          getThreadSnapshotWindow: () =>
            Effect.sync(() => {
              snapshotWindowCalls += 1;
              return {
                schemaVersion: 1,
                snapshotSequence: 1,
                projection: fullProjection,
                historyCursor: null,
                hasMoreHistory: false,
                latestLocalTurnOrdinal: null,
              };
            }),
        }),
      );
      const client = yield* RpcTest.makeClient(txCleanupRpcs).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("targeted-projection-test"),
              subject: "targeted-projection-test",
              method: "browser-session-cookie",
              scopes: [AuthOrchestrationReadScope],
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(
            Layer.provide(services),
            Layer.merge(RpcAuthorization.layer([AuthOrchestrationReadScope])),
          ),
        ),
      );

      const sessionsOnly = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId,
        fields: ["providerSessions"],
      });
      assert.deepEqual(
        sessionsOnly.providerSessions.map((entry) => entry.id),
        [session.id],
      );
      assert.deepEqual(sessionsOnly.messages, []);
      assert.deepEqual(sessionsOnly.checkpoints, []);

      const singleSubagent = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId,
        fields: ["subagents"],
        subagentId: subagentB.id,
      });
      assert.deepEqual(
        singleSubagent.subagents.map((entry) => entry.id),
        [subagentB.id],
      );
      assert.deepEqual(singleSubagent.providerSessions, []);

      const expectedFilesTotal = { count: 1, additions: 10, deletions: 2 };
      const checkpointsLight = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId,
        fields: ["checkpoints", "checkpointScopes"],
        omitCheckpointFiles: true,
      });
      assert.deepEqual(
        checkpointsLight.checkpoints.map((entry) => [entry.id, entry.files, entry.filesTotal]),
        [[checkpoint.id, [], expectedFilesTotal]],
      );
      assert.deepEqual(
        checkpointsLight.checkpointScopes.map((entry) => entry.id),
        [scope.id],
      );
      assert.equal(snapshotWindowCalls, 0);
      assert.deepEqual(recordCalls, [
        { fields: ["providerSessions"], filter: undefined },
        { fields: ["subagents"], filter: { subagentIds: [subagentB.id] } },
        { fields: ["checkpoints", "checkpointScopes"], filter: undefined },
      ]);

      const deletedError = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId: deletedThreadId,
        fields: [],
      }).pipe(Effect.flip);
      assert.strictEqual(deletedError._tag, "OrchestrationV2GetThreadProjectionError");

      const transcriptSlice = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId,
        fields: ["runs", "providerThreads", "turnItems"],
        omitCheckpointFiles: true,
      });
      assert.equal(snapshotWindowCalls, 1);
      assert.deepEqual(transcriptSlice.messages, []);
      assert.deepEqual(transcriptSlice.checkpoints, []);
      assert.deepEqual(transcriptSlice.providerSessions, []);
      const slicedCheckpointItem = transcriptSlice.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      assert.deepEqual(slicedCheckpointItem?.files, []);
      assert.deepEqual(slicedCheckpointItem?.filesTotal, expectedFilesTotal);
      assert.strictEqual(slicedCheckpointItem?.filesOmitted, true);

      const legacyFull = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
        threadId,
      });
      assert.equal(snapshotWindowCalls, 2);
      assert.equal(legacyFull.messages.length, 1);
      const legacyFullCheckpointItem = legacyFull.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      const legacyFullVisibleCheckpointItem = legacyFull.visibleTurnItems.find(
        (row) => row.item.type === "checkpoint",
      )?.item;
      assert.deepEqual(
        [
          legacyFull.checkpoints[0]?.files.length,
          legacyFullCheckpointItem?.files.length,
          legacyFullVisibleCheckpointItem?.type === "checkpoint"
            ? legacyFullVisibleCheckpointItem.files.length
            : -1,
        ],
        [1, 1, 1],
      );

      const legacyWithoutCheckpointFiles = yield* client[
        ORCHESTRATION_V2_WS_METHODS.getThreadProjection
      ]({
        threadId,
        omitCheckpointFiles: true,
      });
      assert.equal(snapshotWindowCalls, 3);
      assert.equal(legacyWithoutCheckpointFiles.messages.length, 1);
      const omittedTurnCheckpointItem = legacyWithoutCheckpointFiles.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      const omittedVisibleCheckpointItem = legacyWithoutCheckpointFiles.visibleTurnItems.find(
        (row) => row.item.type === "checkpoint",
      )?.item;
      assert.deepEqual(
        [
          legacyWithoutCheckpointFiles.checkpoints[0]?.files.length,
          omittedTurnCheckpointItem?.files.length,
          omittedVisibleCheckpointItem?.type === "checkpoint"
            ? omittedVisibleCheckpointItem.files.length
            : -1,
        ],
        [0, 0, 0],
      );
      assert.deepEqual(legacyWithoutCheckpointFiles.checkpoints[0]?.filesTotal, expectedFilesTotal);
      assert.deepEqual(omittedTurnCheckpointItem?.filesTotal, expectedFilesTotal);
      assert.strictEqual(omittedTurnCheckpointItem?.filesOmitted, true);
      assert.strictEqual(omittedVisibleCheckpointItem?.type, "checkpoint");
      if (omittedVisibleCheckpointItem?.type === "checkpoint") {
        assert.deepEqual(omittedVisibleCheckpointItem.filesTotal, expectedFilesTotal);
        assert.strictEqual(omittedVisibleCheckpointItem.filesOmitted, true);
      }
    }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect(
  "searchThread and searchThreadStream resolve skills from ProviderRegistry when omitted and preserve explicit client skills",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-05T00:00:00.000Z");
      const threadId = ThreadId.make("thread-search-skills");
      const projectId = ProjectId.make("project-search-skills");
      const defaultProviderId = ProviderInstanceId.make("claudeAgent");
      const overrideProviderId = ProviderInstanceId.make("codex");
      let worktreePath: string | null = "/workspace/worktree-a";
      const providers: ReadonlyArray<ServerProvider> = [
        {
          instanceId: defaultProviderId,
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-05T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [
            {
              name: "machine-skill",
              displayName: "Machine Skill",
              path: "/skills/machine/SKILL.md",
              enabled: true,
            },
          ],
          workspaceSnapshots: [
            {
              cwd: "/workspace/worktree-a",
              checkedAt: "2026-11-05T00:00:00.000Z",
              slashCommands: [],
              skills: [
                {
                  name: "worktree-skill",
                  displayName: "Worktree Skill",
                  path: "/workspace/worktree-a/.agents/skills/worktree-skill/SKILL.md",
                  enabled: true,
                },
              ],
            },
            {
              cwd: "/workspace/project-root",
              checkedAt: "2026-11-05T00:00:00.000Z",
              slashCommands: [],
              skills: [
                {
                  name: "project-skill",
                  displayName: "Project Skill",
                  path: "/workspace/project-root/.agents/skills/project-skill/SKILL.md",
                  enabled: true,
                },
              ],
            },
          ],
        },
        {
          instanceId: overrideProviderId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-05T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [
            {
              name: "codex-skill",
              displayName: "Codex Skill",
              path: "/skills/codex/SKILL.md",
              enabled: true,
            },
          ],
        },
      ];
      const receivedSearchInputs: Array<OrchestrationV2SearchThreadInput> = [];
      const receivedStreamInputs: Array<OrchestrationV2SearchThreadInput> = [];
      const emptyResult = {
        complete: true,
        snapshotSequence: 1,
        totalMatches: 0,
        activeIndex: 0,
        match: null,
      };
      const services = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          resolveAvailableEditors: () => Effect.succeed([]),
          resolveFileManagerRevealKind: () => Effect.undefined,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(providers),
        }),
        Layer.mock(UsageLimitSources.UsageLimitSources)({
          current: Effect.succeed([]),
        }),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: "/unused",
        }),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("search-skills-test"),
            label: "Search skills test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              loginMode: "local",
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "search-skills-session",
            }),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeedSome({
              id,
              title: "Search",
              workspaceRoot: "/workspace/project-root",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-11-05T00:00:00.000Z",
              updatedAt: "2026-11-05T00:00:00.000Z",
              deletedAt: null,
            }),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId,
                title: "Search",
                providerInstanceId: defaultProviderId,
                modelSelection: { instanceId: defaultProviderId, model: "claude-sonnet-4-5" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath,
                activeProviderThreadId: null,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                deletedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
              },
            } as never),
          searchThread: (input) =>
            Effect.sync(() => {
              receivedSearchInputs.push(input);
              return emptyResult;
            }),
          searchThreadStream: (input) =>
            Stream.fromEffect(
              Effect.sync(() => {
                receivedStreamInputs.push(input);
                return emptyResult;
              }),
            ),
        }),
      );
      const client = yield* RpcTest.makeClient(txCleanupRpcs).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("search-skills-test"),
              subject: "search-skills-test",
              method: "browser-session-cookie",
              scopes: [AuthOrchestrationReadScope],
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(
            Layer.provide(services),
            Layer.merge(RpcAuthorization.layer([AuthOrchestrationReadScope])),
          ),
        ),
      );

      const serverConfig = yield* client[WS_METHODS.serverGetConfig]({});
      assert.strictEqual(serverConfig.threadFindServerSkills, true);

      yield* client[ORCHESTRATION_V2_WS_METHODS.searchThread]({
        threadId,
        query: "Worktree Skill",
      });
      worktreePath = null;
      yield* client[ORCHESTRATION_V2_WS_METHODS.searchThread]({
        threadId,
        query: "Project Skill",
      });
      yield* client[ORCHESTRATION_V2_WS_METHODS.searchThread]({
        threadId,
        providerInstanceId: overrideProviderId,
        query: "Codex Skill",
      });
      yield* client[ORCHESTRATION_V2_WS_METHODS.searchThread]({
        threadId,
        query: "Legacy",
        skills: [{ name: "legacy-skill", displayName: "Legacy Skill" }],
      });
      yield* client[ORCHESTRATION_V2_WS_METHODS.searchThreadStream]({
        threadId,
        query: "Stream Skill",
      }).pipe(Stream.runCollect);

      assert.deepEqual(
        receivedSearchInputs.map((entry) => entry.skills),
        [
          [{ name: "worktree-skill", displayName: "Worktree Skill" }],
          [{ name: "project-skill", displayName: "Project Skill" }],
          [{ name: "codex-skill", displayName: "Codex Skill" }],
          [{ name: "legacy-skill", displayName: "Legacy Skill" }],
        ],
      );
      assert.deepEqual(
        receivedStreamInputs.map((entry) => entry.skills),
        [[{ name: "project-skill", displayName: "Project Skill" }]],
      );
    }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

const vcsRefreshStatusRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      typeof WS_METHODS.vcsRefreshStatus
    > => tag !== WS_METHODS.vcsRefreshStatus,
  ),
);

it.effect("vcs.refreshStatus omits the full status payload when omitResult is true", () =>
  Effect.gen(function* () {
    const scopes = [AuthOrchestrationReadScope, AuthSourceControlWriteScope];
    const calls: Array<{ readonly cwd: string; readonly localOnly?: boolean }> = [];
    const fullStatus = {
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "feature/opt",
      hasWorkingTreeChanges: true,
      workingTree: {
        files: [{ path: "a.ts", insertions: 10, deletions: 2 }],
        insertions: 10,
        deletions: 2,
      },
      hasUpstream: true,
      aheadCount: 1,
      behindCount: 0,
      pr: null,
      refsDigest: "digest-1",
    };
    let includeRefsDigest = true;
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
        refreshStatus: (cwd, options) =>
          Effect.sync(() => {
            calls.push({
              cwd,
              ...(options?.localOnly === undefined ? {} : { localOnly: options.localOnly }),
            });
            if (includeRefsDigest) return fullStatus;
            const { refsDigest: _refsDigest, ...withoutDigest } = fullStatus;
            return withoutDigest;
          }),
      }),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(UsageLimitSources.UsageLimitSources)({}),
      Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    );
    const client = yield* RpcTest.makeClient(vcsRefreshStatusRpcs).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("vcs-refresh-test"),
            subject: "vcs-refresh-test",
            method: "browser-session-cookie",
            scopes,
          },
          {},
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
        ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
      ),
    );

    assert.deepEqual(yield* client[WS_METHODS.vcsRefreshStatus]({ cwd: "/repo" }), fullStatus);
    assert.deepEqual(
      yield* client[WS_METHODS.vcsRefreshStatus]({ cwd: "/repo", omitResult: true }),
      { omitted: true, refsDigest: "digest-1" },
    );

    includeRefsDigest = false;
    assert.deepEqual(
      yield* client[WS_METHODS.vcsRefreshStatus]({
        cwd: "/repo",
        localOnly: true,
        omitResult: true,
      }),
      { omitted: true },
    );
    assert.deepEqual(calls, [
      { cwd: "/repo", localOnly: false },
      { cwd: "/repo", localOnly: false },
      { cwd: "/repo", localOnly: true },
    ]);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect("sends the recovered scratch workspace to the client", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({}),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.undefined,
      },
      { settledScratchRoot: Effect.succeedSome("/cox/scratch") },
    ).pipe(Stream.runCollect);
    assert.lengthOf(events, 1);
    assert.deepInclude(events[0], {
      type: "snapshot",
      config: snapshotConfig({ scratchWorkspaceRoot: "/cox/scratch" }),
    });
  }),
);

it.effect("a git action that fails partway still refreshes the repository status", () =>
  Effect.gen(function* () {
    const failure = new GitManagerError({ operation: "test", cwd: "/repo", detail: "push failed" });
    const refreshed: string[] = [];
    const exit = yield* runGitStackedActionStream(
      { actionId: "action", cwd: "/repo", action: "commit_push" },
      {
        gitWorkflow: { runStackedAction: () => Effect.fail(failure) },
        refreshStatus: (cwd) => Effect.sync(() => void refreshed.push(cwd)),
        beforeCheckout: Effect.void,
        onSuccess: () => Effect.void,
      },
    ).pipe(Stream.runDrain, Effect.exit);
    assert.deepEqual(Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit, failure);
    assert.deepEqual(refreshed, ["/repo"]);
  }),
);

it.effect("stopping a Git stream interrupts the push and refreshes after cleanup", () =>
  Effect.gen(function* () {
    const pushing = yield* Deferred.make<void>();
    const events: string[] = [];
    const push = Deferred.succeed(pushing, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Effect.sync(() => events.push("interrupted"))),
    );
    const fiber = yield* runGitStackedActionStream(
      { actionId: "action", cwd: "/repo", action: "commit_push" },
      {
        gitWorkflow: { runStackedAction: () => push },
        refreshStatus: (cwd) => Effect.sync(() => void events.push(cwd)),
        beforeCheckout: Effect.void,
        onSuccess: () => Effect.sync(() => void events.push("success")),
      },
    ).pipe(Stream.runDrain, Effect.forkChild);
    yield* Deferred.await(pushing);
    yield* Fiber.interrupt(fiber);
    assert.deepEqual(events, ["interrupted", "/repo"]);
  }),
);

it.effect(
  "subscribeServerConfig replies with snapshotUnchanged when knownConfigDigest matches, keeps settingsPatched streaming, and resends a full snapshot after settings change",
  () =>
    Effect.gen(function* () {
      const scopes = [AuthOrchestrationReadScope, AuthSettingsWriteScope];
      const coldId = RpcMessage.RequestId("config-cold");
      const unchangedId = RpcMessage.RequestId("config-unchanged");
      const changedId = RpcMessage.RequestId("config-changed");
      const coldEvents = yield* Queue.unbounded<ServerConfigStreamEvent, CompactConfigRpcError>();
      const unchangedEvents = yield* Queue.unbounded<
        ServerConfigStreamEvent,
        CompactConfigRpcError
      >();
      const changedEvents = yield* Queue.unbounded<
        ServerConfigStreamEvent,
        CompactConfigRpcError
      >();
      const unaryReplies = yield* Queue.unbounded<
        readonly [string, unknown],
        CompactConfigRpcError
      >();
      const streamQueues = new Map([
        [coldId, coldEvents],
        [unchangedId, unchangedEvents],
        [changedId, changedEvents],
      ]);
      const services = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          resolveAvailableEditors: () => Effect.succeed([]),
          resolveSettledAvailableEditors: () => Effect.succeed([]),
          resolveFileManagerRevealKind: () => Effect.undefined,
          resolveSettledFileManagerRevealKind: () => Effect.undefined,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
          streamChanges: Stream.never,
        }),
        Layer.mock(UsageLimitSources.UsageLimitSources)({ streamChanges: Stream.make([]) }),
        Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: process.cwd(),
        }),
        Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("known-config-digest-test"),
            label: "Known Config Digest Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              loginMode: "local",
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "known-config-digest-session",
            }),
        }),
      );
      const server = yield* RpcServer.makeNoSerialization(compactConfigRpcs, {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: makeCompactConfigResponseHandler(streamQueues, unaryReplies),
      }).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("known-digest-test"),
              subject: "known-digest-test",
              method: "browser-session-cookie",
              scopes,
            },
            {},
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
          ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
        ),
      );
      const compactOptions = {
        keybindingsOverridesOnly: true,
        keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
        modelCapabilityProfiles: true,
        sparseSettings: true,
        settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
        providerStatusDeltas: true,
        checkStampDeltas: true,
        discoveryDeltas: true,
      };
      const subscribe = (id: RpcMessage.RequestId, knownConfigDigest?: string) =>
        server.write(0, {
          _tag: "Request",
          id,
          tag: WS_METHODS.subscribeServerConfig,
          payload: knownConfigDigest ? { ...compactOptions, knownConfigDigest } : compactOptions,
          headers: Headers.empty,
        });

      yield* subscribe(coldId);
      const coldBootstrap = yield* Queue.take(coldEvents);
      assert.equal(coldBootstrap.type, "compactSnapshot");
      if (coldBootstrap.type !== "compactSnapshot") return;
      const heldConfig = {
        ...expandCompactServerConfig(coldBootstrap.config),
        keybindings: mergeWithDefaultKeybindings(coldBootstrap.config.keybindings),
      };
      yield* server.write(0, { _tag: "Interrupt", requestId: coldId, interruptors: [] });

      const digest = serverConfigSnapshotDigest(heldConfig);
      yield* subscribe(unchangedId, digest);
      const unchangedBootstrap = yield* Queue.take(unchangedEvents);
      assert.equal(unchangedBootstrap.type, "snapshotUnchanged");
      if (unchangedBootstrap.type !== "snapshotUnchanged") return;
      yield* server.write(0, { _tag: "Ack", requestId: unchangedId });

      yield* server.write(0, {
        _tag: "Request",
        id: RpcMessage.RequestId("update-after-unchanged"),
        tag: WS_METHODS.serverUpdateSettings,
        payload: {
          patch: { defaultAutoPull: true },
          sparseResult: true,
          settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
        },
        headers: Headers.empty,
      });
      yield* Queue.take(unaryReplies);
      const liveSettingsEvent = yield* Queue.take(unchangedEvents);
      assert.equal(liveSettingsEvent.type, "settingsPatched");
      if (liveSettingsEvent.type === "settingsPatched") {
        assert.isTrue(
          applyServerSettingsWirePatch(heldConfig.settings, liveSettingsEvent.payload)
            .defaultAutoPull,
        );
      }
      yield* server.write(0, { _tag: "Interrupt", requestId: unchangedId, interruptors: [] });

      yield* subscribe(changedId, digest);
      const changedBootstrap = yield* Queue.take(changedEvents);
      assert.equal(changedBootstrap.type, "compactSnapshot");
      if (changedBootstrap.type !== "compactSnapshot") return;
      assert.isTrue(expandCompactServerConfig(changedBootstrap.config).settings.defaultAutoPull);
      yield* server.write(0, { _tag: "Interrupt", requestId: changedId, interruptors: [] });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
      Effect.scoped,
    ),
);

const acpRegistryDriver = ProviderDriverKind.make("acpRegistry");
const acpRegistryInstanceId = ProviderInstanceId.make("acp-registry-test");
const acpRegistryProjectId = ProjectId.make("project:acp-registry-test");
const acpRegistrySessionTags = [
  WS_METHODS.serverListAcpRegistrySessions,
  WS_METHODS.serverImportAcpRegistrySession,
  WS_METHODS.serverDeleteAcpRegistrySession,
] as const;
const acpRegistrySessionRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof acpRegistrySessionTags)[number]
    > => !(acpRegistrySessionTags as ReadonlyArray<string>).includes(tag),
  ),
);
const acpRegistrySessionStores = Layer.mergeAll(
  EventStore.layer,
  OrchestrationEventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
).pipe(Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)));
const layerAcpRegistrySessionTest = Layer.mergeAll(
  EventSink.layer.pipe(Layer.provideMerge(Layer.fresh(acpRegistrySessionStores))),
  Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
  Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
  Layer.mock(ServerBrowser.ServerBrowser)({}),
);
const seedAcpRegistryThread = Effect.fn("test.seedAcpRegistryThread")(function* (input: {
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly nativeId?: string;
  readonly archived?: boolean;
  readonly deleted?: boolean;
  readonly updatedAt?: string;
}) {
  const sink = yield* EventSink.EventSinkV2;
  const now = DateTime.makeUnsafe(input.updatedAt ?? "2026-10-23T00:00:00.000Z");
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: input.projectId,
    title: input.sessionId,
    providerInstanceId: input.instanceId,
    modelSelection: { instanceId: input.instanceId, model: "default" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  };
  const events: Array<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`${input.threadId}:created`),
      type: "thread.created",
      threadId: input.threadId,
      occurredAt: now,
      payload: thread,
    },
  ];
  if (input.archived === true) {
    events.push({
      id: EventId.make(`${input.threadId}:archived`),
      type: "thread.archived",
      threadId: input.threadId,
      occurredAt: now,
      payload: { ...thread, archivedAt: now },
    });
  }
  if (input.deleted === true) {
    events.push({
      id: EventId.make(`${input.threadId}:deleted`),
      type: "thread.deleted",
      threadId: input.threadId,
      occurredAt: now,
      payload: { ...thread, deletedAt: now },
    });
  }
  if (input.nativeId !== undefined) {
    const providerThread: OrchestrationV2ProviderThread = {
      id: ProviderThreadId.make(`${input.threadId}:provider-thread`),
      appThreadId: input.threadId,
      ownerNodeId: null,
      driver: input.driver,
      providerInstanceId: input.instanceId,
      providerSessionId: null,
      nativeThreadRef: { driver: input.driver, nativeId: input.nativeId, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    };
    events.push({
      id: EventId.make(`${input.threadId}:provider-thread`),
      type: "provider-thread.updated",
      threadId: input.threadId,
      occurredAt: now,
      payload: providerThread,
    });
  }
  yield* sink.write({ events });
});

const makeAcpRegistrySessionClient = Effect.fn("test.makeAcpRegistrySessionClient")(
  function* (input: {
    readonly instance: ProviderInstance;
    readonly launches: Array<unknown>;
    readonly deleted: Array<string>;
    readonly projectRoot: string;
    readonly failOwnershipQuery?: boolean;
  }) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const guardedSql = input.failOwnershipQuery
      ? new Proxy(sql, {
          apply: (target, thisArg, args) => {
            const first: unknown = args[0];
            if (
              Array.isArray(first) &&
              first.some((part) => typeof part === "string") &&
              first.join("?").includes("FROM json_each(")
            ) {
              return Effect.fail(
                new AcpRegistryOperationError({
                  reason: "session_import_failed",
                  message: "simulated ownership query failure",
                }),
              );
            }
            return Reflect.apply(
              target as unknown as (...callArgs: ReadonlyArray<unknown>) => unknown,
              thisArg,
              args,
            );
          },
        })
      : sql;
    const projectionError = (cause: unknown) =>
      new Orchestrator.OrchestratorProjectionError({
        threadId: ThreadId.make("thread:acp-registry"),
        cause,
      });
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.fresh(layerConfigSources),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.die("unexpected provider listing"),
      }),
      Layer.mock(UsageLimitSources.UsageLimitSources)({}),
      Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
      Layer.mock(ProjectService.ProjectService)({
        getById: (projectId) =>
          Effect.succeedSome({
            id: projectId,
            title: "ACP Registry",
            workspaceRoot: input.projectRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-10-23T00:00:00.000Z",
            updatedAt: "2026-10-23T00:00:00.000Z",
            deletedAt: null,
          }),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: () => Effect.succeed(input.instance),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getShellSnapshot: (options) =>
          projections.getShellSnapshot(options).pipe(Effect.mapError(projectionError)),
        getThreadShell: (threadId) =>
          projections
            .getThreadShell(threadId)
            .pipe(Effect.mapError((cause) => projectionError(cause))),
      }),
      Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({
        enqueueCommand: (effect) =>
          Effect.sync(() => input.launches.push(true)).pipe(Effect.andThen(effect)),
      }),
      Layer.mock(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator)({
        withSessionMutation: (effect) => effect,
      }),
      Layer.succeed(OrchestrationEventStore.OrchestrationEventStore, applicationEvents),
      Layer.succeed(SqlClient.SqlClient, guardedSql),
    );
    const scopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
    return yield* RpcTest.makeClient(acpRegistrySessionRpcs).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("acp-registry-session-test"),
            subject: "acp-registry-session-test",
            method: "browser-session-cookie",
            scopes,
          },
          {},
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
        ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(scopes))),
      ),
    );
  },
);

const makeAcpRegistryTestInstance = (input: {
  readonly sessions: ReadonlyArray<string>;
  readonly deleted: Array<string>;
}): ProviderInstance => {
  const provider: ServerProvider = {
    instanceId: acpRegistryInstanceId,
    driver: acpRegistryDriver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: true },
  };
  const instance: ProviderInstance = {
    instanceId: acpRegistryInstanceId,
    driverKind: acpRegistryDriver,
    continuationIdentity: defaultProviderContinuationIdentity({
      driverKind: acpRegistryDriver,
      instanceId: acpRegistryInstanceId,
    }),
    displayName: "ACP Registry Test",
    enabled: true,
    snapshot: {
      getSnapshot: Effect.succeed(provider),
    } as ProviderInstance["snapshot"],
    orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
    textGeneration: {} as ProviderInstance["textGeneration"],
    acpSessionManagement: {
      listSessions: ({ cwd }) =>
        Effect.succeed({
          sessions:
            cwd === "/workspace/acp"
              ? input.sessions.map((sessionId) => ({
                  sessionId,
                  cwd: "/workspace/acp",
                  additionalDirectories: [],
                  title: null,
                  updatedAt: null,
                  importedThreadId: null,
                }))
              : [],
          nextCursor: null,
          canLoad: true,
          canResume: true,
          canDelete: true,
        }),
      deleteSession: ({ sessionId }) =>
        Effect.sync(() => {
          input.deleted.push(sessionId);
        }),
    },
  };
  return instance;
};

it.effect(
  "ACP registry sessions reuse native owners for list, import and delete while filtering deleted owners",
  () =>
    Effect.gen(function* () {
      const sessions = ["new", "owned-session", "archived-session", "derived-session"];
      const deleted: Array<string> = [];
      const launches: Array<unknown> = [];
      const instance = makeAcpRegistryTestInstance({ sessions, deleted });
      const derivedThreadId = IdAllocator.deriveThreadFromProviderThread({
        driver: acpRegistryDriver,
        providerInstanceId: acpRegistryInstanceId,
        nativeThreadId: "derived-session",
      });
      const ownedThreadId = ThreadId.make("existing-t3-thread");
      const archivedThreadId = ThreadId.make("archived-thread");
      const base = {
        projectId: acpRegistryProjectId,
        instanceId: acpRegistryInstanceId,
        driver: acpRegistryDriver,
      };
      yield* seedAcpRegistryThread({
        ...base,
        sessionId: "owned-session",
        threadId: ownedThreadId,
        nativeId: "owned-session",
        updatedAt: "2026-10-23T00:00:00.000Z",
      });
      yield* seedAcpRegistryThread({
        ...base,
        sessionId: "owned-session",
        threadId: ThreadId.make("a-stale-owner"),
        nativeId: "owned-session",
        updatedAt: "2026-10-22T00:00:00.000Z",
      });
      yield* seedAcpRegistryThread({
        ...base,
        sessionId: "owned-session",
        threadId: ThreadId.make("deleted-owner"),
        nativeId: "owned-session",
        deleted: true,
        updatedAt: "2026-10-24T00:00:00.000Z",
      });
      yield* seedAcpRegistryThread({
        ...base,
        sessionId: "archived-session",
        threadId: archivedThreadId,
        nativeId: "archived-session",
        archived: true,
      });
      yield* seedAcpRegistryThread({
        ...base,
        sessionId: "derived-session",
        threadId: derivedThreadId,
        nativeId: "derived-session",
      });

      const client = yield* makeAcpRegistrySessionClient({
        instance,
        launches,
        deleted,
        projectRoot: "/workspace/acp",
      });
      const listed = yield* client[WS_METHODS.serverListAcpRegistrySessions]({
        instanceId: acpRegistryInstanceId,
        projectId: acpRegistryProjectId,
      });
      assert.deepEqual(
        listed.sessions.map(({ sessionId, importedThreadId }) => [sessionId, importedThreadId]),
        [
          ["new", null],
          ["owned-session", ownedThreadId],
          ["archived-session", archivedThreadId],
          ["derived-session", derivedThreadId],
        ],
      );

      const reopened = yield* client[WS_METHODS.serverImportAcpRegistrySession]({
        instanceId: acpRegistryInstanceId,
        projectId: acpRegistryProjectId,
        sessionId: "owned-session",
      });
      assert.deepEqual(reopened, { threadId: ownedThreadId, imported: false });
      const reopenedDerived = yield* client[WS_METHODS.serverImportAcpRegistrySession]({
        instanceId: acpRegistryInstanceId,
        projectId: acpRegistryProjectId,
        sessionId: "derived-session",
      });
      assert.deepEqual(reopenedDerived, { threadId: derivedThreadId, imported: false });
      assert.deepEqual(launches, []);

      for (const sessionId of ["owned-session", "derived-session"]) {
        const refusal = yield* Effect.flip(
          client[WS_METHODS.serverDeleteAcpRegistrySession]({
            instanceId: acpRegistryInstanceId,
            projectId: acpRegistryProjectId,
            sessionId,
          }),
        );
        assert.strictEqual(refusal._tag, "AcpRegistryOperationError");
        assert.include(refusal.message, "Delete the imported T3 thread");
      }
      assert.deepEqual(deleted, []);

      const deletedUnowned = yield* client[WS_METHODS.serverDeleteAcpRegistrySession]({
        instanceId: acpRegistryInstanceId,
        projectId: acpRegistryProjectId,
        sessionId: "new",
      });
      assert.deepEqual(deletedUnowned, { deleted: true });
      assert.deepEqual(deleted, ["new"]);
    }).pipe(Effect.provide(Layer.fresh(layerAcpRegistrySessionTest)), Effect.scoped),
);

it.effect("ACP registry delete stops when native session ownership cannot be inspected", () =>
  Effect.gen(function* () {
    const deleted: Array<string> = [];
    const launches: Array<unknown> = [];
    const instance = makeAcpRegistryTestInstance({ sessions: ["owned-session"], deleted });
    yield* seedAcpRegistryThread({
      sessionId: "owned-session",
      threadId: ThreadId.make("existing-t3-thread"),
      projectId: acpRegistryProjectId,
      instanceId: acpRegistryInstanceId,
      driver: acpRegistryDriver,
      nativeId: "owned-session",
    });
    const client = yield* makeAcpRegistrySessionClient({
      instance,
      launches,
      deleted,
      projectRoot: "/workspace/acp",
      failOwnershipQuery: true,
    });
    const failure = yield* Effect.flip(
      client[WS_METHODS.serverDeleteAcpRegistrySession]({
        instanceId: acpRegistryInstanceId,
        projectId: acpRegistryProjectId,
        sessionId: "owned-session",
      }),
    );
    assert.strictEqual(failure._tag, "AcpRegistryOperationError");
    assert.include(failure.message, "Could not inspect ACP session ownership");
    assert.deepEqual(deleted, []);
  }).pipe(Effect.provide(Layer.fresh(layerAcpRegistrySessionTest)), Effect.scoped),
);
