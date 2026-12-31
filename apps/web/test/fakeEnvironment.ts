// An in-process environment for app render scenarios: a fetch stub for its HTTP API and a
// session that answers the shell, thread and config subscriptions from fixtures. Other RPCs
// stay pending so nothing retries on timers. Everything above the wire is the app's own.
import {
  AuthStandardClientScopes,
  authScopeResponse,
  type AuthEnvironmentScope,
  EnvironmentId,
  EventId,
  ExecutionEnvironmentDescriptor,
  MessageId,
  NodeId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ServerConfig,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type TerminalMetadataStreamEvent,
} from "@t3tools/contracts";
import type {
  ConnectionAttemptError,
  ConnectionCatalogEntry,
  EnvironmentConnectionLease,
  RouteCheck,
} from "@t3tools/client-runtime/connection";
import type { WsRpcProtocolClient } from "@t3tools/client-runtime/rpc";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { APP_VERSION } from "~/branding";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcSchema } from "effect/rpc";

export const ENVIRONMENT_ID = EnvironmentId.make("environment-render");
export const PROJECT_ID = ProjectId.make("project-render");
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
const WOKE_AT = DateTime.makeUnsafe("2026-03-17T20:12:28.000Z");

const descriptor = {
  environmentId: ENVIRONMENT_ID,
  label: "Render scenarios",
  platform: { os: "linux", arch: "x64" },
  // A matching version, since a mismatch adds an update banner a typical user never sees.
  serverVersion: APP_VERSION,
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: {
    repositoryIdentity: true,
    freshContext: true,
    worktreeLaunchWithoutBaseRef: true,
    sideChats: true,
    isolatedSideChats: true,
  },
};
const auth = {
  policy: "loopback-browser",
  loginMode: "local",
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "cox_session",
};

const decodeServerConfig = Schema.decodeUnknownSync(ServerConfig);
let settingsOverride: Record<string, unknown> = {};
let sessionPermissions: ReadonlyArray<AuthEnvironmentScope> | undefined;
let scratchWorkspaceRoot: string | undefined;
export const CODEX_PROVIDER = {
  instanceId: CODEX,
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-03-17T19:12:28.000Z",
  models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
  slashCommands: [{ name: "compact", description: "Compact context" }],
};
export const CLAUDE_PROVIDER = {
  ...CODEX_PROVIDER,
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: "claudeAgent",
  models: [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6", isCustom: false, capabilities: null },
  ],
};
let providers: readonly unknown[] = [CODEX_PROVIDER];
const buildServerConfig = (settings: Record<string, unknown> = {}): ServerConfig => ({
  ...decodeServerConfig({
    environment: descriptor,
    auth,
    cwd: "/workspace/render",
    ...(scratchWorkspaceRoot === undefined ? {} : { scratchWorkspaceRoot }),
    keybindingsConfigPath: "/workspace/.cox/keybindings.json",
    keybindings: [],
    issues: [],
    providers,
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/.cox/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: { providerInstances: { [CODEX]: { driver: "codex" } }, ...settings },
    threadSnapshotPagination: true,
    threadResumeCompletionMarker: true,
    shellResumeCompletionMarker: true,
  }),
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
});
const getServerConfig = () => buildServerConfig(settingsOverride);
const serverConfig: ServerConfig = {
  ...Schema.decodeUnknownSync(ServerConfig)({
    environment: descriptor,
    auth,
    cwd: "/workspace/render",
    keybindingsConfigPath: "/workspace/.cox/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: CODEX,
        driver: "codex",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-03-17T19:12:28.000Z",
        models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
        slashCommands: [{ name: "compact", description: "Compact context" }],
      },
    ],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/.cox/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: { providerInstances: { [CODEX]: { driver: "codex" } } },
    threadSnapshotPagination: true,
    threadResumeCompletionMarker: true,
    shellResumeCompletionMarker: true,
  }),
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
};

let additionalProjects: ReadonlyArray<
  Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">
> = [];
let replaceDefaultProject = false;

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "render",
  workspaceRoot: "/workspace/render",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
};

const base = (threadId: ThreadId, runId: RunId, id: string, ordinal: number) => ({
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
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

function userItem(threadId: ThreadId, runId: RunId, id: string, ordinal: number, text: string) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "user_message",
    messageId: MessageId.make(id),
    text,
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  } satisfies OrchestrationV2TurnItem;
}

export function assistantItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  text: string,
  streaming = false,
) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "assistant_message",
    messageId: MessageId.make(id),
    text,
    streaming,
    ...(streaming ? { status: "running" as const, completedAt: null } : {}),
  } satisfies OrchestrationV2TurnItem;
}

function run(threadId: ThreadId, id: RunId, ordinal: number, userMessageId: string) {
  return {
    id,
    threadId,
    ordinal,
    providerInstanceId: CODEX,
    modelSelection: MODEL,
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: AT,
    startedAt: AT,
    completedAt: AT,
    checkpointId: null,
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
}

export interface FakeThread {
  readonly modelSelection?: OrchestrationV2ThreadShell["modelSelection"];
  readonly interactionMode?: OrchestrationV2ThreadShell["interactionMode"];
  readonly woke?: true;
  /** Makes this a thread deleted on the server: the shell leaves it out and its detail says so. */
  readonly deleted?: true;
  readonly olderSettled?: true;
  readonly id: ThreadId;
  readonly title: string;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly lineage?: OrchestrationV2ThreadShell["lineage"];
  readonly launchedFrom?: OrchestrationV2ThreadProjection["thread"]["launchedFrom"];
  readonly providerSessions?: OrchestrationV2ThreadProjection["providerSessions"];
  readonly providerThreads?: OrchestrationV2ThreadProjection["providerThreads"];
  readonly providerTurns?: OrchestrationV2ThreadProjection["providerTurns"];
  readonly messages?: OrchestrationV2ThreadProjection["messages"];
}

const STEERABLE_PROVIDER_CAPABILITIES = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: true,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: true,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: true,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: true,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: true,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: true,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: true,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: true,
  },
  planning: {
    emitsPlanUpdated: true,
    emitsTodoList: true,
    emitsProposedPlan: true,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: true,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: true,
    canCloseSubagents: true,
    canForkSubagentThread: true,
  },
  context: {
    acceptsSystemContext: true,
    acceptsDeveloperContext: true,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: true,
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ThreadProjection["providerSessions"][number]["capabilities"];

export function withSteerableTurn(thread: FakeThread, runId: RunId): FakeThread {
  const sessionId = ProviderSessionId.make("steerable-session");
  const threadId = ProviderThreadId.make("steerable-thread");
  const attemptId = RunAttemptId.make("steerable-attempt");
  const nodeId = NodeId.make("steerable-node");
  const driver = ProviderDriverKind.make("codex");
  return {
    ...thread,
    runs: thread.runs.map((run) =>
      run.id !== runId
        ? run
        : {
            ...run,
            status: "running",
            completedAt: null,
            activeAttemptId: attemptId,
            providerThreadId: threadId,
            rootNodeId: nodeId,
          },
    ),
    providerSessions: [
      {
        id: sessionId,
        driver,
        providerInstanceId: CODEX,
        status: "running",
        cwd: "/workspace/render",
        model: MODEL.model,
        capabilities: STEERABLE_PROVIDER_CAPABILITIES,
        extensionStatuses: [],
        createdAt: AT,
        updatedAt: AT,
        lastError: null,
      },
    ],
    providerThreads: [
      {
        id: threadId,
        driver,
        providerInstanceId: CODEX,
        providerSessionId: sessionId,
        appThreadId: thread.id,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: null,
        nativeMetadata: null,
        goal: null,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("steerable-turn"),
        providerThreadId: threadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: AT,
        completedAt: null,
      },
    ],
  };
}

/** A thread of `turns` user prompts, each answered in markdown with a list and inline code. */
export function threadWithHistory(name: string, turns: number): FakeThread {
  const id = ThreadId.make(name);
  const runs: OrchestrationV2Run[] = [];
  const items: OrchestrationV2TurnItem[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const runId = RunId.make(`${name}-run-${turn}`);
    runs.push(run(id, runId, turn + 1, `${name}-user-${turn}`));
    items.push(
      userItem(id, runId, `${name}-user-${turn}`, turn * 2, `${name}: question ${turn}`),
      assistantItem(
        id,
        runId,
        `${name}-assistant-${turn}`,
        turn * 2 + 1,
        `Answer ${turn} for ${name}.\n\n- checked \`Sidebar.tsx\`\n- ran the tests\n\n` +
          "The width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.",
      ),
    );
  }
  return { id, title: `Thread ${name}`, runs, items };
}

function shellOf(thread: FakeThread): OrchestrationV2ThreadShell {
  const latest = thread.runs.at(-1);
  return {
    id: thread.id,
    projectId: PROJECT_ID,
    title: thread.title,
    providerInstanceId: thread.modelSelection?.instanceId ?? CODEX,
    modelSelection: thread.modelSelection ?? MODEL,
    runtimeMode: "full-access",
    interactionMode: thread.interactionMode ?? "default",
    branch: "main",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: thread.lineage ?? {
      rootThreadId: thread.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: latest?.id ?? null,
    activeRunId: null,
    // Idle reads as waiting on the user, which shows a per-second duration in the sidebar.
    status: latest ? "completed" : "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: false,
    itemCount: thread.items.length,
    visibleItemCount: thread.items.length,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: AT,
    deletedAt: null,
    ...(thread.woke ? { snoozedAt: AT, snoozedUntil: WOKE_AT } : {}),
  };
}

function projectionOf(thread: FakeThread): OrchestrationV2ThreadProjection {
  const shell = shellOf(thread);
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = thread.items.map(
    (item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: thread.id,
      sourceItemId: item.id,
      item,
    }),
  );
  return {
    thread: {
      id: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      runtimeMode: shell.runtimeMode,
      interactionMode: shell.interactionMode,
      branch: shell.branch,
      worktreePath: shell.worktreePath,
      activeProviderThreadId: null,
      lineage: shell.lineage,
      ...(thread.launchedFrom ? { launchedFrom: thread.launchedFrom } : {}),
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: AT,
      deletedAt: thread.deleted ? AT : null,
    },
    runs: [...thread.runs],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [...(thread.providerSessions ?? [])],
    providerThreads: [...(thread.providerThreads ?? [])],
    providerTurns: [...(thread.providerTurns ?? [])],
    runtimeRequests: [],
    messages: [...(thread.messages ?? [])],
    plans: [],
    turnItems: [...thread.items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: AT,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const listedProjects = () =>
  (replaceDefaultProject ? [] : [project]).concat(
    additionalProjects.map((extra) => ({ ...project, ...extra })),
  );

// Keyed by thread id: a live thread subscription's queue, for pushing events to it.
const threadSubscribers = new Map<string, Queue.Queue<OrchestrationV2ThreadStreamItem>>();
let shellSubscriber: Queue.Queue<OrchestrationV2ShellStreamItem> | undefined;
let terminalMetadataSubscriber: Queue.Queue<TerminalMetadataStreamEvent> | null = null;
let threads: ReadonlyArray<FakeThread> = [];
let sequence = 1;
let configGate: Deferred.Deferred<void> | null = null;
const awaitConfig = Effect.suspend(() =>
  configGate === null ? Effect.void : Deferred.await(configGate),
);
const configSnapshot = () => ({
  version: 1 as const,
  type: "snapshot" as const,
  config: buildServerConfig(settingsOverride),
});
const shellSnapshot = (): OrchestrationV2ShellStreamItem => ({
  kind: "snapshot",
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: sequence,
    projects: listedProjects(),
    threads: threads.filter((thread) => !thread.olderSettled && !thread.deleted).map(shellOf),
    archivedThreads: [],
  },
});
const publishSnapshots = () => {
  for (const subscriber of configSubscribers) {
    Effect.runSync(Queue.offer(subscriber, configSnapshot()));
  }
  if (shellSubscriber !== undefined) {
    sequence += 1;
    Effect.runSync(Queue.offerAll(shellSubscriber, [shellSnapshot(), { kind: "synchronized" }]));
  }
};
const configSubscribers = new Set<Queue.Queue<ReturnType<typeof configSnapshot>>>();
const subscribeConfig = () =>
  Stream.unwrap(
    awaitConfig.pipe(
      Effect.as(
        subscribe([configSnapshot()], (queue) => {
          configSubscribers.add(queue);
          return () => {
            configSubscribers.delete(queue);
          };
        }),
      ),
    ),
  );

const subscribe = <A>(first: ReadonlyArray<A>, register?: (queue: Queue.Queue<A>) => () => void) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<A>();
      yield* Queue.offerAll(queue, first);
      if (register) {
        const unregister = register(queue);
        yield* Effect.addFinalizer(() => Effect.sync(unregister));
      }
      return Stream.fromQueue(queue);
    }),
  );

const commands: unknown[] = [];
let holdDispatchCommand: ((command: Record<string, unknown>) => boolean) | null = null;

export function dispatchedCommands() {
  return commands.slice();
}

const handlers: Record<string, (input: never) => unknown> = {
  [WS_METHODS.subscribeTerminalMetadata]: () =>
    subscribe<TerminalMetadataStreamEvent>([{ type: "snapshot", terminals: [] }], (queue) => {
      terminalMetadataSubscriber = queue;
      return () => {
        if (terminalMetadataSubscriber === queue) terminalMetadataSubscriber = null;
      };
    }),
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
    subscribe<OrchestrationV2ShellStreamItem>(
      [
        {
          kind: "snapshot",
          snapshot: {
            schemaVersion: 1,
            snapshotSequence: sequence,
            projects: listedProjects(),
            threads: threads.map(shellOf),
            archivedThreads: [],
          },
        },
        { kind: "synchronized" },
      ],
      (queue) => {
        shellSubscriber = queue;
        return () => {
          if (shellSubscriber === queue) shellSubscriber = undefined;
        };
      },
    ),
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly threadId: ThreadId }) => {
    const thread = threads.find((candidate) => candidate.id === input.threadId);
    if (!thread) return Stream.never;
    return subscribe<OrchestrationV2ThreadStreamItem>(
      [
        { kind: "snapshot", snapshotSequence: sequence, projection: projectionOf(thread) },
        { kind: "synchronized" },
      ],
      (queue) => {
        threadSubscribers.set(thread.id, queue);

        // A replaced subscription closes after its successor registers.
        return () => {
          if (threadSubscribers.get(thread.id) === queue) threadSubscribers.delete(thread.id);
        };
      },
    );
  },
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: unknown) => {
    commands.push(command);
    if (
      holdDispatchCommand !== null &&
      typeof command === "object" &&
      command !== null &&
      holdDispatchCommand(command as Record<string, unknown>)
    ) {
      return Effect.never;
    }
    if (
      shellSubscriber &&
      typeof command === "object" &&
      command !== null &&
      "type" in command &&
      command.type === "thread.fork" &&
      "sourceThreadId" in command &&
      typeof command.sourceThreadId === "string" &&
      "targetThreadId" in command &&
      typeof command.targetThreadId === "string"
    ) {
      const sideChat = "sideChat" in command && command.sideChat === true;
      const target = {
        ...threadWithHistory(command.targetThreadId, 0),
        title:
          ("title" in command && typeof command.title === "string" && command.title) ||
          (sideChat ? "Side chat" : "Fork"),
        lineage: {
          rootThreadId: ThreadId.make(command.sourceThreadId),
          parentThreadId: ThreadId.make(command.sourceThreadId),
          relationshipToParent: "fork" as const,
          ...(sideChat ? { sideChat: true } : {}),
          ...("isolatedSideChat" in command && command.isolatedSideChat === true
            ? { isolatedSideChat: true as const }
            : {}),
        },
      };
      threads = [...threads, target];
      ++sequence;
      return Queue.offer(shellSubscriber, {
        kind: "thread.updated",
        sequence,
        location: "active",
        thread: shellOf(target),
      }).pipe(Effect.as({ sequence }));
    }
    return Effect.succeed({ sequence });
  },
  [WS_METHODS.subscribeServerConfig]: subscribeConfig,
};

// Unanswered calls stay pending, like a server that has not replied yet.
const client = new Proxy(handlers, {
  get: (target, method: string) =>
    target[method] ??
    (() => {
      const rpc = WsRpcGroup.requests.get(method);
      return rpc && RpcSchema.isStreamSchema(rpc.successSchema) ? Stream.never : Effect.never;
    }),
});

const session: EnvironmentConnectionLease["session"] = {
  client: client as unknown as WsRpcProtocolClient,
  initialConfig: awaitConfig.pipe(Effect.map(getServerConfig)),
  subscribeServerConfig: subscribeConfig,
  ready: awaitConfig,
  probe: Effect.void,
  inboundFrames: Effect.succeed(0),
  awaitingReply: Effect.succeed(false),
  closed: Effect.never,
};

/** Stands in for client-runtime's ConnectionDriver: every connection opens the session above. */
export const fakeDriver = {
  connect: (
    entry: ConnectionCatalogEntry,
  ): Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope> =>
    session.ready.pipe(
      Effect.as({
        prepared: {
          environmentId: ENVIRONMENT_ID,
          label: descriptor.label,
          httpBaseUrl: window.location.origin,
          socketUrl: window.location.origin.replace(/^http/, "ws"),
          httpAuthorization: null,
          target: entry.target,
        },
        session,
      }),
    ),
  checkHost: () => Effect.succeed<RouteCheck>("unchecked"),
};
export type FakeDriver = typeof fakeDriver;

const realFetch = globalThis.fetch;
// The app polls for its environment from import, before a test installs one. Hold that
// first discovery until then, so it neither asks the dev server nor waits for the next poll.
let releaseFirstDiscovery = () => {};
const firstInstall = new Promise<void>((resolve) => (releaseFirstDiscovery = resolve));
globalThis.fetch = (input, init) =>
  new URL(input instanceof Request ? input.url : String(input), window.location.href).pathname ===
  "/.well-known/t3/environment"
    ? firstInstall.then(() => globalThis.fetch(input, init))
    : realFetch(input, init);
const encodedDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor)(
  Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(descriptor),
);

/** Serves the environment's HTTP API and these threads until disposed. */
export function installFakeEnvironment(
  fixtures: ReadonlyArray<FakeThread>,
  projectsOrOptions?:
    | typeof additionalProjects
    | {
        readonly projects?: typeof additionalProjects;
        readonly replaceProjects?: boolean;
        readonly holdConfig?: boolean;
        readonly holdCommand?: (command: Record<string, unknown>) => boolean;
        readonly settings?: Record<string, unknown>;
        readonly permissions?: ReadonlyArray<AuthEnvironmentScope>;
        readonly providers?: readonly unknown[];
        readonly scratchWorkspaceRoot?: string;
      },
): Disposable {
  const options = Array.isArray(projectsOrOptions)
    ? undefined
    : (projectsOrOptions as
        | {
            readonly projects?: typeof additionalProjects;
            readonly replaceProjects?: boolean;
            readonly holdConfig?: boolean;
            readonly holdCommand?: (command: Record<string, unknown>) => boolean;
            readonly settings?: Record<string, unknown>;
            readonly permissions?: ReadonlyArray<AuthEnvironmentScope>;
            readonly providers?: readonly unknown[];
            readonly scratchWorkspaceRoot?: string;
          }
        | undefined);
  const projects = Array.isArray(projectsOrOptions) ? projectsOrOptions : (options?.projects ?? []);
  const holdConfig = options?.holdConfig === true;
  providers = options?.providers ?? [CODEX_PROVIDER];
  holdDispatchCommand = options?.holdCommand ?? null;
  settingsOverride = options?.settings ?? {};
  sessionPermissions = options?.permissions;
  scratchWorkspaceRoot = options?.scratchWorkspaceRoot;
  configGate = holdConfig ? Deferred.makeUnsafe<void>() : null;
  threads = fixtures;
  additionalProjects = projects;
  replaceDefaultProject = options?.replaceProjects === true;
  if (configGate === null) {
    publishSnapshots();
  } else if (shellSubscriber !== undefined) {
    sequence += 1;
    Effect.runSync(Queue.offerAll(shellSubscriber, [shellSnapshot(), { kind: "synchronized" }]));
  }
  commands.length = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin) return realFetch(input, init);
    if (url.pathname === "/.well-known/t3/environment") return json(encodedDescriptor);
    if (url.pathname === "/api/auth/session") {
      return json({
        authenticated: true,
        auth,
        ...(sessionPermissions === undefined
          ? { scopes: AuthStandardClientScopes }
          : authScopeResponse(sessionPermissions)),
        sessionMethod: "browser-session-cookie",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
    // Snapshot endpoints fall back to the socket, which serves the same fixtures.
    if (/^\/(api|oauth|\.well-known)\//.test(url.pathname)) return json({}, 404);
    return realFetch(input, init);
  };
  releaseFirstDiscovery();
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = realFetch;
      threads = [];
      additionalProjects = [];
      replaceDefaultProject = false;
      configGate = null;
      providers = [CODEX_PROVIDER];
      holdDispatchCommand = null;
      settingsOverride = {};
      sessionPermissions = undefined;
      scratchWorkspaceRoot = undefined;
    },
  };
}

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>["event"];

export async function emitTerminalMetadata(event: TerminalMetadataStreamEvent): Promise<void> {
  if (terminalMetadataSubscriber === null) throw new Error("No terminal metadata subscription");
  await Effect.runPromise(Queue.offer(terminalMetadataSubscriber, event));
}

/** Whether the app holds a live subscription to the thread, so events reach it. */
export function isThreadSubscribed(threadId: ThreadId): boolean {
  return threadSubscribers.has(threadId);
}

/** Delivers one domain event, such as a run or turn-item update, to the thread's subscription. */
export async function emitThreadEvent(
  threadId: ThreadId,
  event: Pick<ThreadEvent, "type" | "payload">,
): Promise<void> {
  const queue = threadSubscribers.get(threadId);
  if (!queue) throw new Error(`No live subscription for ${threadId}`);
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(queue, {
      kind: "event",
      sequence,
      event: { ...event, id: EventId.make(`event-${sequence}`), threadId, occurredAt: AT },
    } as OrchestrationV2ThreadStreamItem),
  );
}

export function runningRun(threadId: ThreadId, id: string, ordinal: number, userMessageId: string) {
  return {
    ...run(threadId, RunId.make(id), ordinal, userMessageId),
    status: "running" as const,
    completedAt: null,
  };
}

export async function releaseConfig(): Promise<void> {
  const gate = configGate;
  if (gate === null) throw new Error("No held config");
  configGate = null;
  await Effect.runPromise(Deferred.succeed(gate, undefined));
}

export function answerRpc(method: string, handler: (input: never) => unknown): Disposable {
  const previous = handlers[method];
  handlers[method] = handler;
  return {
    [Symbol.dispose]: () => {
      if (previous) handlers[method] = previous;
      else delete handlers[method];
    },
  };
}

export { userItem };
