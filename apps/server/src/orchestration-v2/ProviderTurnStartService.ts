import * as Cause from "effect/Cause";
import {
  backgroundCompactionApplyReason,
  backgroundCompactionMatches,
  backgroundCompactionTokenCounts,
  providerThreadUsageByRun,
  type PreparedBackgroundCompaction,
} from "./BackgroundCompaction.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import { missingWorkspaceMessage } from "@t3tools/contracts";
import {
  classifyCodexManagedError,
  isCodexRejectedAudioInput,
} from "../provider/CodexManagedErrors.ts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  isModelServiceSelection,
  normalizeModelServiceSelection,
  resolveModelServiceSelectionTarget,
} from "@t3tools/shared/modelServices";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  CommandId,
  findProviderHandoffAtRewindBoundary,
  latestProviderTurnForAttempt,
  type CheckpointId,
  type MessageId,
  type ModelSelection,
  type NodeId,
  type Project,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderTurnId,
  isDeliveredProviderTurn,
  RunId,
  ThreadId,
  WORKSPACE_MISSING_ERROR_CODE,
  idleCompactionOf,
  isCompactionCommandMessage,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as EffectAcpErrors from "effect-acp/errors";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { withTurnStartLeases, withTurnStartReservation } from "../workspace/workspaceLease.ts";
import { projectFolders } from "../workspace/WorkspaceFolders.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  makeFindRemovedWorktree,
  makeRestoreMissingWorktree,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import type * as TaskFolders from "../workspace/TaskFolders.ts";
import * as EventSink from "./EventSink.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import { withMessageReferences } from "./NotificationMailbox.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { isActiveRun } from "./CommandPolicy.ts";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffTokenCapConfig,
  handoffBudget,
  attachmentTokenAllowance,
  contextUsageForHandoff,
  historicalMessage,
  latestNativeContextUsage,
} from "@t3tools/provider-core/server/handoffBudget";
import {
  deliverContextHandoffs,
  isSlashCommandMessage,
  withInlineContext,
} from "./ContextHandoffDelivery.ts";
import { isProviderCommand, outputInstructions } from "./runOutput.ts";
import { canSuggestPrompt } from "@t3tools/provider-core/server/promptSuggestion";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { loadKnowledgeContext } from "./knowledgeContext.ts";
import { restartSteerPrompt } from "./restartSteerPrompt.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import {
  ContextHandoffBackgroundWorkError,
  knownProviderFailureMessage,
  makeProviderFailure,
} from "@t3tools/provider-core/server/failure";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { teamTurnPolicy } from "./teamExecution.ts";
import {
  isRestartNoteContinuation,
  pendingRestartCancelledBackgroundWork,
  stoppedRunIdsOnProviderThread,
  pendingStoppedDelegatedTasks,
  pendingStoppedPullRequestWatches,
  previousTurnInterruptedOnFailure,
  SERVER_FAILURE_INTERRUPT_NOTE,
  restartCancelledBackgroundWorkNote,
  stoppedDelegatedTasksNote,
  stoppedPullRequestWatchesNote,
} from "./RestartBackgroundNote.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

export class ProviderTurnStartError extends Schema.TaggedError<ProviderTurnStartError>()(
  "ProviderTurnStartError",
  {
    runId: RunId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

class WorktreeSetupScriptFailedError extends Schema.TaggedError<WorktreeSetupScriptFailedError>()(
  "WorktreeSetupScriptFailedError",
  { worktreePath: Schema.String, exitCode: Schema.NullOr(Schema.Number) },
) {
  override get message(): string {
    return `Setup script exited with ${this.exitCode ?? "no exit code"} in '${this.worktreePath}'.`;
  }
}

/** Runs that ended without completing: their provider turn may still project as running. */
const NON_COMPLETING_TERMINAL_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/**
 * The run whose ready end checkpoint is still the baseline before `run`: the last run, when every
 * run since is a queued message steered into it while it ran, after anything that message did.
 */
export const findBaselineSourceOrdinal = Effect.fn("findBaselineSourceOrdinal")(function* (
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: Pick<OrchestrationV2Run, "ordinal">,
  readPrompt: (messageId: MessageId) => Effect.Effect<OrchestrationV2TurnItem | null>,
  readCheckpoints: (
    id: CheckpointId,
  ) => Effect.Effect<Pick<OrchestrationV2ThreadProjection, "checkpoints">>,
) {
  const owners: Array<RunId | null> = [];
  // Runs come in ordinal order; a missing ordinal is a queued run that started late.
  let index = runs.findLastIndex((candidate) => candidate.ordinal < run.ordinal);
  for (let ordinal = run.ordinal - 1; runs[index]?.ordinal === ordinal; ordinal -= 1, index -= 1) {
    const previous = runs[index]!;
    const prompt =
      previous.status === "cancelled" && previous.checkpointId === null
        ? yield* readPrompt(previous.userMessageId)
        : null;
    if (prompt?.type === "user_message" && prompt.inputIntent === "promoted_queued_to_steer") {
      owners.push(prompt.runId);
      continue;
    }
    const [checkpoint] =
      owners.length > 0 &&
      owners.every((owner) => owner === previous.id) &&
      previous.checkpointId !== null &&
      ["completed", "interrupted", "cancelled"].includes(previous.status)
        ? (yield* readCheckpoints(previous.checkpointId)).checkpoints
        : [];
    return checkpoint?.status === "ready" &&
      checkpoint.runId === previous.id &&
      checkpoint.appRunOrdinal === ordinal
      ? ordinal
      : undefined;
  }
  return undefined;
});

const CUT_TURN_SETTLED = "cut-turn-settled" as const;
const EARLIER_TURN_ENDED = "earlier-turn-ended" as const;

/**
 * The latest cancelled or interrupted turn when no adapter said whether it kept the request. Later
 * runs whose request the provider never got are passed over, since a session carries a stopped
 * request into the next turn and anything they carried was lost with them.
 */
function unsettledStoppedProviderTurn(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
  run: Pick<OrchestrationV2Run, "ordinal">,
  providerThread: Pick<OrchestrationV2ProviderThread, "id" | "nativeThreadRef">,
) {
  const previousRuns = projection.runs
    .filter(
      (candidate) =>
        candidate.ordinal < run.ordinal &&
        candidate.providerThreadId === providerThread.id &&
        candidate.startedAt !== null,
    )
    .toSorted((left, right) => right.ordinal - left.ordinal);
  for (const previous of previousRuns) {
    const turn =
      previous.activeAttemptId === null
        ? undefined
        : projection.providerTurns.findLast(
            (candidate) =>
              candidate.runAttemptId === previous.activeAttemptId &&
              candidate.providerThreadId === providerThread.id,
          );
    if (turn === undefined || !isDeliveredProviderTurn(turn)) continue;
    const nativeTurnId = turn.nativeTurnRef?.nativeId;
    if (
      (previous.status !== "cancelled" && previous.status !== "interrupted") ||
      nativeTurnId == null ||
      (turn.status !== "cancelled" && turn.status !== "interrupted") ||
      (turn.nativeThreadRef !== undefined &&
        turn.nativeThreadRef.nativeId !== providerThread.nativeThreadRef?.nativeId)
    )
      return undefined;
    return { run: previous, turn, nativeTurnId };
  }
  return undefined;
}

const isProviderTurnStartError = Schema.is(ProviderTurnStartError);
const isProviderAdapterTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);
const isProviderAdapterOpenSessionError = Schema.is(
  ProviderAdapter.ProviderAdapterOpenSessionError,
);

/**
 * Claude refuses these before it reads the prompt: replacing a process running background work,
 * launch arguments whose appended system prompt or settings cannot be read, or MCP registration
 * that never answers while the query opens.
 */
const PROMPT_REFUSAL_TAGS = [
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  "ClaudeAppendSystemPromptFileError",
  "ClaudeAppendSystemPromptMissingValueError",
  "ClaudeSettingsLaunchArgError",
  "ClaudeMcpRegistrationTimeoutError",
] as const;

const refusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (isProviderAdapterTurnStartError(error) && error.refusedBeforePrompt === true) ||
  (Predicate.hasProperty(error, "cause") && refusedBeforePrompt(error.cause));
// The provider may have acted on a request it never answered, so a retry could duplicate it.
const OUTCOME_UNKNOWN_TAGS = ["CodexAppServerUnresponsiveError"] as const;

const outcomeUnknown = (error: unknown): boolean =>
  OUTCOME_UNKNOWN_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (Predicate.hasProperty(error, "cause") && outcomeUnknown(error.cause));

// An ACP agent that restarted under a loaded thread reloads its session when the turn starts, before
// any prompt. A failed reload is a failed resume that surfaced after the run began.
const NATIVE_SESSION_LOAD_METHODS: ReadonlySet<unknown> = new Set([
  "session/load",
  "session/resume",
]);

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const ACP_CONNECTION_LOST_TAGS = [
  "AcpTransportError",
  "AcpProcessExitedError",
  "AcpInputStreamEndedError",
] as const;

const nativeSessionLoadFailed = (error: unknown): boolean =>
  (isAcpRequestError(error) && NATIVE_SESSION_LOAD_METHODS.has(error.method)) ||
  ACP_CONNECTION_LOST_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (Predicate.hasProperty(error, "cause") && nativeSessionLoadFailed(error.cause));

const nativeSessionMissesKeptTurns = (
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "attempts" | "providerTurns" | "contextHandoffs"
  >,
  providerThread: OrchestrationV2ProviderThread,
  run: OrchestrationV2Run,
): boolean => {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return false;
  const acceptedAttemptIds = new Set(
    (projection.providerTurns ?? [])
      .filter(isDeliveredProviderTurn)
      .map((turn) => turn.runAttemptId),
  );
  const accepted = (projection.attempts ?? []).filter((attempt) =>
    acceptedAttemptIds.has(attempt.id),
  );
  const runsById = new Map(projection.runs.map((source) => [source.id, source]));
  const ordinalOf = (attempt: OrchestrationV2RunAttempt) =>
    runsById.get(attempt.runId)?.ordinal ?? 0;
  const newest = accepted
    .filter((attempt) => attempt.providerThreadId === providerThread.id)
    .toSorted((a, b) => ordinalOf(a) - ordinalOf(b) || a.attemptOrdinal - b.attemptOrdinal)
    .at(-1);
  if (newest === undefined) return false;
  // Inherited fork history is kept even when every local run was rolled back.
  const keepsHistory =
    projection.thread.forkedFrom?.type === "run" ||
    accepted.some((attempt) => {
      const source = runsById.get(attempt.runId);
      return (
        source !== undefined && source.ordinal < run.ordinal && source.status !== "rolled_back"
      );
    });
  return (
    keepsHistory &&
    (runsById.get(newest.runId)?.status === "rolled_back" ||
      (newest.nativeThreadId !== undefined && newest.nativeThreadId !== nativeId)) &&
    !(projection.contextHandoffs ?? []).some(
      (handoff) =>
        handoff.toProviderThreadId === providerThread.id &&
        handoff.delivery?.nativeThreadId === nativeId &&
        handoff.delivery.status !== "pending",
    )
  );
};

export interface ProviderTurnStartServiceV2Shape {
  readonly start: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly willRetry?: boolean;
    readonly handoffFailure?: string;
    readonly unreleasedProviderThread?: OrchestrationV2ProviderThread;
  }) => Effect.Effect<void, ProviderTurnStartError>;
}

export function abandonedProviderTurns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  run: Pick<OrchestrationV2Run, "ordinal">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
) {
  const attemptsByRun = Map.groupBy(projection.attempts, (attempt) => attempt.runId);
  const abandonedRuns = new Map<string | null, OrchestrationV2Run>();
  for (const previous of projection.runs) {
    if (
      previous.ordinal >= run.ordinal ||
      previous.providerThreadId !== providerThreadId ||
      !NON_COMPLETING_TERMINAL_RUN_STATUSES.has(previous.status)
    ) {
      continue;
    }
    if (previous.activeAttemptId !== null) {
      abandonedRuns.set(previous.activeAttemptId, previous);
    }
    for (const attempt of attemptsByRun.get(previous.id) ?? []) {
      abandonedRuns.set(attempt.id, previous);
    }
  }
  return projection.providerTurns.flatMap((turn) => {
    const previous = abandonedRuns.get(turn.runAttemptId);
    return turn.providerThreadId === providerThreadId &&
      turn.status === "running" &&
      previous !== undefined
      ? [{ turn, run: previous }]
      : [];
  });
}

export class ProviderTurnStartServiceV2 extends Context.Service<
  ProviderTurnStartServiceV2,
  ProviderTurnStartServiceV2Shape
>()("cox/orchestration-v2/ProviderTurnStartService/ProviderTurnStartServiceV2") {}

export const layer: Layer.Layer<
  ProviderTurnStartServiceV2,
  never,
  | BackgroundCompactionService.BackgroundCompactions
  | EventSink.EventSinkV2
  | ContextHandoffService.ContextHandoffServiceV2
  | IdAllocator.IdAllocatorV2
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectService.ProjectService
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | ProviderAuthService.ProviderAuthService
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunExecutionService.RunExecutionServiceV2
  | RuntimePolicy.RuntimePolicyV2
  | TaskFolders.TaskFolders
  | ThreadWorktreeRestore
  | TurnItemPositionStore.TurnItemPositionStoreV2
> = Layer.effect(
  ProviderTurnStartServiceV2,
  Effect.gen(function* () {
    const backgroundCompactions = yield* BackgroundCompactionService.BackgroundCompactions;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const normalizeSelection = (selection: ModelSelection) =>
      serverSettings.getSettings.pipe(
        Effect.map((settings) => normalizeModelServiceSelection(settings, selection)),
        Effect.orElseSucceed(() => selection),
      );
    const eventSink = yield* EventSink.EventSinkV2;
    const contextHandoffService = yield* ContextHandoffService.ContextHandoffServiceV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const fileSystem = yield* FileSystem.FileSystem;
    const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
    const path = yield* Path.Path;
    const projects = yield* ProjectService.ProjectService;
    const config = yield* ServerConfig.ServerConfig;
    const providerAuth = yield* ProviderAuthService.ProviderAuthService;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
    const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
    const setupScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
    const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const worktreeRestore = yield* ThreadWorktreeRestore;
    const restoreMissingWorktree = yield* makeRestoreMissingWorktree(
      worktreeRestore.markSetupPending,
    );
    const findRemovedWorktree = yield* makeFindRemovedWorktree();
    const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;

    // Build draining callbacks outside startup scope so they cannot retain full thread history.
    const makeRunControls = (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly attemptId: OrchestrationV2RunAttempt["id"];
      readonly providerThreadId: OrchestrationV2ProviderThread["id"];
      readonly runOrdinal: number;
      readonly inheritedBackgroundTurnItems: ReturnType<
        typeof RunExecutionService.selectInheritedBackgroundTurnItems
      >;
    }) => {
      const isCurrentAttemptInStatus = (expectedStatus: OrchestrationV2Run["status"]) =>
        projectionStore.getRuntimeRecoveryProjection(input.threadId).pipe(
          Effect.map((current) => {
            const run = current.runs.find((candidate) => candidate.id === input.runId);
            return run?.activeAttemptId === input.attemptId && run.status === expectedStatus;
          }),
        );
      return {
        isCurrentAttemptInStatus,
        loadInheritedBackgroundTurnItems: () =>
          projectionStore
            .getInheritedBackgroundTurnItems({
              threadId: input.threadId,
              currentProviderThreadId: input.providerThreadId,
              currentRunOrdinal: input.runOrdinal,
            })
            .pipe(Effect.catchCause(() => Effect.succeed(input.inheritedBackgroundTurnItems))),
        loadPendingBackgroundTasks: (
          fallback: OrchestrationV2ProviderThread["pendingBackgroundTasks"],
        ) =>
          projectionStore
            // Without the filter this also reads the provider thread of every subagent the thread ever had.
            .getThreadRecords(input.threadId, ["providerThreads"], {
              providerThreadIds: [input.providerThreadId],
            })
            .pipe(
              Effect.map(
                ({ providerThreads }) =>
                  providerThreads.find((stored) => stored.id === input.providerThreadId)
                    ?.pendingBackgroundTasks,
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to read stored background tasks before a turn start.", {
                  threadId: input.threadId,
                  cause,
                }).pipe(Effect.as(fallback)),
              ),
            ),
        readLatestProviderTurnOrdinal: (turn: {
          readonly threadId: ThreadId;
          readonly providerThreadId: OrchestrationV2ProviderThread["id"];
        }) =>
          projectionStore
            .getThreadRecords(turn.threadId, ["providerTurns"], {
              providerTurnThreadIds: [turn.providerThreadId],
              latestProviderTurnOnly: true,
            })
            .pipe(
              Effect.map((records) => records.providerTurns[0]?.ordinal ?? 0),
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to read stored provider turn ordinals.", {
                  threadId: turn.threadId,
                  cause,
                }).pipe(Effect.as(0)),
              ),
            ),
        shouldStartProviderTurn: () => isCurrentAttemptInStatus("running"),
        shouldFinalizeRun: () =>
          projectionStore.getRuntimeRecoveryProjection(input.threadId).pipe(
            Effect.map((current) => {
              const run = current.runs.find((candidate) => candidate.id === input.runId);
              return (
                run?.activeAttemptId === input.attemptId &&
                (run.status === "starting" || run.status === "running")
              );
            }),
          ),
        hasUnpairedRunInterruptRequest: () =>
          projectionStore
            .hasUnpairedRunInterruptRequest(
              input.threadId,
              idAllocator.derive.runSignalTurnItem({
                runId: input.runId,
                signal: "interrupt-request",
              }),
              idAllocator.derive.runSignalTurnItem({
                runId: input.runId,
                signal: "interrupt-result",
              }),
            )
            .pipe(Effect.catchCause(() => Effect.succeed(false))),
        loadUnsettledWork: (threadId: ThreadId, nodeIds: ReadonlyArray<NodeId>) =>
          projectionStore
            .getThreadRecords(threadId, ["subagents", "nodes", "turnItems"], {
              nodeIds,
              subagentIds: nodeIds,
              turnItemStatuses: ["pending", "running", "waiting"],
            })
            .pipe(
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () =>
                  Effect.succeed({ subagents: [], nodes: [], turnItems: [] }),
              }),
            ),
        loadWorktreeHandoffTool: Effect.fn("ProviderTurnStartService.loadWorktreeHandoffTool")(
          function* (providerTurnId: ProviderTurnId) {
            const { thread, turnItems } = yield* projectionStore.getThreadRecords(
              input.threadId,
              ["turnItems"],
              {
                turnItemRunId: input.runId,
                turnItemTypes: ["dynamic_tool"],
                turnItemStatuses: ["pending", "running", "waiting", "interrupted", "cancelled"],
              },
            );
            if (thread.worktreePath === null) return;
            const item = turnItems.findLast(
              (candidate) =>
                candidate.type === "dynamic_tool" &&
                candidate.providerThreadId === input.providerThreadId &&
                (candidate.providerTurnId === null ||
                  candidate.providerTurnId === providerTurnId) &&
                candidate.toolNonExecutionKind !== "declined" &&
                resolveT3McpToolId(candidate.toolName) === "cox_worktree_handoff" &&
                (!Predicate.hasProperty(candidate.input, "branch") ||
                  candidate.input.branch === thread.branch),
            );
            if (item === undefined) return;
            const node =
              item.nodeId === null
                ? undefined
                : (yield* projectionStore.getThreadRecords(input.threadId, ["nodes"], {
                    nodeIds: [item.nodeId],
                  })).nodes.find((candidate) => candidate.kind === "tool_call");
            return { item, node };
          },
          Effect.catch((cause) =>
            Effect.logWarning("Failed to load the worktree handoff tool.", {
              runId: input.runId,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        ),
        loadRunInterruptReason: () =>
          projectionStore
            .getThreadRecords(input.threadId, ["turnItems"], {
              turnItemTypes: ["run_interrupt_request"],
              turnItemStatuses: ["completed"],
              turnItemRunIds: [input.runId],
            })
            .pipe(
              Effect.map(({ turnItems }) => {
                const request = turnItems.find((item) => item.type === "run_interrupt_request");
                return request?.type === "run_interrupt_request" ? request.message : undefined;
              }),
              // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
              Effect.catchCause(() => Effect.succeed(undefined)),
            ),
      };
    };

    const makeDeliverySession = (
      session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
      startWithHandoffs: (
        input: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
        compact?: boolean,
      ) => ReturnType<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>,
    ) => {
      let deliver: typeof startWithHandoffs | undefined = startWithHandoffs;
      const start = (
        input: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
        compact = false,
      ) =>
        Effect.suspend(() => {
          if (deliver !== undefined) return deliver(input, compact);
          return compact && session.compactThread !== undefined
            ? session.compactThread(input)
            : session.startTurn(input);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              deliver = undefined;
            }),
          ),
        );
      return {
        ...session,
        startTurn: (input: Parameters<typeof session.startTurn>[0]) => start(input),
        ...(session.compactThread === undefined
          ? {}
          : {
              compactThread: (input: Parameters<typeof session.startTurn>[0]) => start(input, true),
            }),
      };
    };

    const writeBeforeStart = Effect.fn("orchestrationV2.providerTurnStart.writeBeforeStart")(
      function* (input: {
        readonly run: OrchestrationV2Run;
        readonly rootNode: OrchestrationV2ExecutionNode;
        readonly attempt: OrchestrationV2RunAttempt;
        readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly signal: string;
        readonly status: "completed" | "failed" | "starting";
        readonly now: DateTime.Utc;
        readonly startedAt?: DateTime.Utc;
        readonly providerInstanceId: OrchestrationV2Run["providerInstanceId"];
        readonly itemProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
        readonly item:
          | Pick<Extract<OrchestrationV2TurnItem, { type: "error" }>, "type" | "title" | "failure">
          | Pick<
              Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
              "type" | "title" | "driver" | "summary" | "beforeTokenCount" | "afterTokenCount"
            >
          | Pick<
              Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
              "type" | "title" | "input" | "output" | "exitCode"
            >;
        readonly providerThreadUpdate?: OrchestrationV2ProviderThread;
        /** Checked right before the write; false leaves the run as it is. */
        readonly beforeWrite?: Effect.Effect<boolean>;
        readonly additionalEvents?: ReadonlyArray<OrchestrationV2DomainEvent>;
      }) {
        const { run, rootNode, attempt, turnItems, now, status } = input;
        const runId = run.id;
        const started = input.startedAt === undefined ? {} : { startedAt: input.startedAt };
        const item: OrchestrationV2TurnItem = {
          id: idAllocator.derive.runSignalTurnItem({ runId, signal: input.signal }),
          threadId: run.threadId,
          runId,
          nodeId: rootNode.id,
          providerThreadId: input.itemProviderThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal:
            Math.max(
              0,
              ...turnItems.filter((item) => item.runId === runId).map((item) => item.ordinal),
            ) + 1,
          status: status === "starting" ? "completed" : status,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...input.item,
        };
        const eventPayloads = [
          { type: "turn-item.updated", payload: item },
          ...(status === "starting"
            ? []
            : ([
                { type: "run.updated", payload: { ...run, status, ...started, completedAt: now } },
                {
                  type: "run-attempt.updated",
                  payload: { ...attempt, status, ...started, completedAt: now },
                },
                {
                  type: "node.updated",
                  payload: { ...rootNode, status, ...started, completedAt: now },
                },
              ] as const)),
          ...(input.providerThreadUpdate === undefined
            ? []
            : [
                {
                  type: "provider-thread.updated" as const,
                  payload: input.providerThreadUpdate,
                },
              ]),
        ] as const;
        const events = yield* Effect.forEach(eventPayloads, (event) =>
          Effect.gen(function* () {
            return {
              ...event,
              id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
              threadId: run.threadId,
              runId,
              nodeId: rootNode.id,
              providerInstanceId: input.providerInstanceId,
              occurredAt: now,
            } satisfies OrchestrationV2DomainEvent;
          }),
        );
        if (input.beforeWrite !== undefined && !(yield* input.beforeWrite))
          return "unused" as const;
        const written = yield* eventSink.writeIfRunCurrent({
          threadId: run.threadId,
          runId,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: [...events, ...(input.additionalEvents ?? [])],
        });
        if (!written.committed) return "stopped" as const;
        if (status === "starting") return "switched" as const;

        return "settled" as const;
      },
    );

    /**
     * Moves the provider thread onto a compaction prepared while it worked. A compaction run then
     * ends without a provider turn; any other run starts again on the compacted session.
     */
    const applyPreparedCompaction = Effect.fn(
      "orchestrationV2.providerTurnStart.applyPreparedCompaction",
    )(function* (input: {
      readonly compaction: PreparedBackgroundCompaction;
      readonly applyPreparedCompaction: NonNullable<
        ProviderAdapter.ProviderAdapterV2SessionRuntime["applyPreparedCompaction"]
      >;
      readonly discard: ProviderAdapter.ProviderAdapterV2SessionRuntime["discardPreparedCompaction"];
      readonly sessionThreshold: number | undefined;
      readonly message: "compaction" | "other_slash" | "normal";
      readonly run: OrchestrationV2Run;
      readonly rootNode: OrchestrationV2ExecutionNode;
      readonly attempt: OrchestrationV2RunAttempt;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly projection: Pick<
        OrchestrationV2ThreadProjection,
        "runs" | "attempts" | "providerTurns" | "turnItems" | "contextHandoffs"
      >;
      readonly driver: OrchestrationV2ProviderThread["driver"];
    }) {
      const { compaction, run, rootNode, attempt, providerThread } = input;
      const logContext = {
        threadId: run.threadId,
        runId: run.id,
        providerThreadId: providerThread.id,
      };
      const enabled = serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.backgroundCompactionEnabled),
        Effect.orElseSucceed(() => false),
      );
      // A delivery still pending on the source is settled by a turn on the source; moving now
      // would leave it there and send its history again. Kept for a later turn.
      const sourceNativeId = providerThread.nativeThreadRef?.nativeId;
      if (
        input.projection.contextHandoffs.some(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.status === "pending" &&
            handoff.delivery.nativeThreadId === sourceNativeId,
        )
      ) {
        return "unused" as const;
      }
      const matches =
        backgroundCompactionMatches(compaction, { providerThread, run }) && (yield* enabled);
      // The turn-start projection holds only this run's items; earlier compactions bound growth.
      const compactions = matches
        ? yield* projectionStore
            .getThreadRecords(run.threadId, ["turnItems"], {
              turnItemTypes: ["compaction"],
              turnItemStatuses: ["completed"],
            })
            .pipe(
              Effect.map((records) => records.turnItems),
              Effect.orElseSucceed(() => input.projection.turnItems),
            )
        : [];
      const usageByRun = matches
        ? providerThreadUsageByRun(
            { ...input.projection, turnItems: compactions },
            providerThread.id,
            run.ordinal,
          )
        : [];
      const reason = matches
        ? backgroundCompactionApplyReason({
            compaction,
            message: input.message,
            usageByRun,
            sessionThreshold: input.sessionThreshold,
          })
        : null;
      // Kept for a later turn only while it still fits the session and nothing asked to compact.
      if (reason === null && matches && input.message !== "compaction") return "unused" as const;
      // Keep the copy visible to invalidation until the write. The taker owns all cleanup.
      let committed = false;
      const applyTaken = Effect.gen(function* () {
        if (reason === null || reason === "does_not_fit") return "unused" as const;
        const modelSelection = yield* normalizeSelection(compaction.modelSelection);
        const applied = yield* input
          .applyPreparedCompaction({
            providerThread,
            prepared: compaction.prepared,
            modelSelection,
          })
          .pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("background compaction could not be applied", {
                  ...logContext,
                  cause,
                }).pipe(Effect.as(null)),
            ),
          );
        if (applied?.nativeThreadRef?.nativeId == null) return "unused" as const;
        const now = yield* DateTime.now;
        // Usage measured before the switch counts what the compaction removed.
        const switched: OrchestrationV2ProviderThread = {
          ...applied,
          contextUsage: null,
          updatedAt: now,
        };
        const item = {
          type: "compaction" as const,
          title: "Context compacted",
          driver: input.driver,
          ...backgroundCompactionTokenCounts(compaction, usageByRun.at(-1)),
        };
        const signal = "background-compaction";
        // The copy holds everything the source session did, so history delivered to the source
        // stays delivered; otherwise a missed run's retry would be sent into the copy again.
        const copyNativeThreadId = applied.nativeThreadRef.nativeId;
        const carriedHandoffs = yield* Effect.forEach(
          input.projection.contextHandoffs.filter(
            (handoff) =>
              handoff.toProviderThreadId === providerThread.id &&
              handoff.delivery !== undefined &&
              handoff.delivery.status !== "pending" &&
              handoff.delivery.nativeThreadId === sourceNativeId,
          ),
          (handoff) =>
            Effect.gen(function* () {
              return {
                id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
                type: "context-handoff.updated" as const,
                threadId: run.threadId,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...handoff,
                  delivery: { ...handoff.delivery!, nativeThreadId: copyNativeThreadId },
                  updatedAt: now,
                },
              } satisfies OrchestrationV2DomainEvent;
            }),
        );
        const command = reason === "compaction_command";
        return yield* writeBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: input.projection.turnItems,
          signal,
          status: command ? "completed" : "starting",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item,
          providerThreadUpdate: command ? { ...switched, status: "idle" } : switched,
          beforeWrite: enabled.pipe(
            Effect.flatMap((on) =>
              on ? backgroundCompactions.release(compaction) : Effect.succeed(false),
            ),
          ),
          additionalEvents: carriedHandoffs,
        }).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              committed = outcome === "switched" || outcome === "settled";
            }),
          ),
          Effect.uninterruptible,
          Effect.tap((outcome) =>
            Effect.logInfo("background compaction apply", { ...logContext, reason, outcome }),
          ),
        );
      });
      return yield* Effect.acquireUseRelease(
        backgroundCompactions.take(compaction),
        (taken) => (taken ? applyTaken : Effect.succeed("unused" as const)),
        (taken) =>
          !taken || committed
            ? Effect.void
            : backgroundCompactions
                .release(compaction)
                .pipe(Effect.andThen(input.discard?.(compaction.prepared) ?? Effect.void)),
      );
    });
    const start = Effect.fn("orchestrationV2.providerTurnStart.start")(function* (
      input: Parameters<ProviderTurnStartServiceV2Shape["start"]>[0],
      sharedPaths?: ReadonlySet<string>,
    ) {
      const { runId, threadId } = input;
      const projection = yield* projectionStore.getTurnStartContext(input.threadId, runId);
      const run = projection.runs.find((candidate) => candidate.id === runId);
      if (run === undefined) {
        return yield* new ProviderTurnStartError({ runId, cause: `Run ${runId} was not found.` });
      }
      if (run.status !== "starting") {
        return;
      }
      const sharedPolicy = sharedPaths
        ? yield* runtimePolicy
            .resolve({ thread: projection.thread, modelSelection: run.modelSelection })
            .pipe(Effect.result)
        : undefined;
      if (sharedPaths && sharedPolicy?._tag === "Success") {
        const { cwd, workspace } = sharedPolicy.success;
        const policyPaths = workspace?.folders.map((folder) => folder.path) ?? [];
        if (cwd !== null && cwd !== undefined) policyPaths.push(cwd);
        if (policyPaths.some((folder) => !sharedPaths.has(folder))) {
          return { retryCheckout: { thread: projection.thread, policyPaths } };
        }
      }
      const modelServiceSettings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const canonicalSelection = (selection: ModelSelection) =>
        modelServiceSettings === undefined || selection === undefined
          ? selection
          : normalizeModelServiceSelection(modelServiceSettings, selection);
      const runSelection = canonicalSelection(run.modelSelection);
      const selectionInstance =
        runSelection !== undefined &&
        modelServiceSettings !== undefined &&
        Object.hasOwn(modelServiceSettings.providerInstances, runSelection.instanceId)
          ? modelServiceSettings.providerInstances[runSelection.instanceId]
          : undefined;
      const unavailableModelServiceSelection =
        runSelection !== undefined &&
        modelServiceSettings !== undefined &&
        resolveModelServiceSelectionTarget(modelServiceSettings, runSelection) === undefined &&
        isModelServiceSelection(
          selectionInstance?.modelService,
          selectionInstance?.driver ?? "",
          runSelection.model,
        );
      const rootNode = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === run.providerThreadId,
      );
      const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
      const checkpointScope = projection.checkpointScopes.find(
        (candidate) => candidate.id === rootNode?.checkpointScopeId,
      );
      // Older versions also stored subagent replies as history handoffs. Their
      // queued completion messages carry the results without a history budget.
      const subagentResultTransfers = new Set(
        projection.contextTransfers
          .filter((transfer) => transfer.type === "subagent_result")
          .map((transfer) => transfer.id),
      );
      const forkTransferIds = new Set(
        projection.contextTransfers
          .filter(
            (transfer) => transfer.type === "fork" && transfer.targetThreadId === input.threadId,
          )
          .map((transfer) => transfer.id),
      );
      const contextBoundary = contextBoundaryOrdinal(projection);
      // Rewinding a fork to its start can swap in an empty native session, losing the turn that
      // carried the source thread's history. Delivery skips a session that already holds it, and
      // a later fresh-context run starts without it.
      const isForkHistoryOfRewoundRun = (handoff: OrchestrationV2ContextHandoff) =>
        run.freshContext !== true &&
        handoff.transferId != null &&
        forkTransferIds.has(handoff.transferId) &&
        projection.runs.some(
          (source) =>
            source.id === handoff.targetRunId &&
            source.status === "rolled_back" &&
            source.ordinal >= contextBoundary,
        );
      const deliveredAttemptIds = new Set(
        projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
      );
      const slashCommandMessageIds = new Set(
        projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
      );
      const keptAcceptedRunsAfter = (ordinal: number) => {
        const deliveredRunIds = new Set(
          projection.attempts
            .filter((attempt) => deliveredAttemptIds.has(attempt.id))
            .map((attempt) => attempt.runId),
        );
        return projection.runs.filter(
          (source) =>
            source.providerThreadId === run.providerThreadId &&
            source.ordinal > ordinal &&
            source.ordinal < run.ordinal &&
            source.status !== "rolled_back" &&
            (source.status === "completed" || deliveredRunIds.has(source.id)),
        );
      };
      // A retry delta carries later refused prompts. An accepted prompt and its reply need the full recovery history.
      const firstDestination = providerThread?.firstRunOrdinal;
      const firstHandoff =
        run.freshContext !== true &&
        firstDestination != null &&
        firstDestination > Math.max(1, contextBoundary) &&
        providerThread !== undefined &&
        projection.contextHandoffs.length > 0
          ? findProviderHandoffAtRewindBoundary(
              providerThread,
              projection.runs.find((source) => source.ordinal === firstDestination - 1),
              projection.contextHandoffs,
            )
          : undefined;
      const isRewoundBoundaryHandoff =
        firstHandoff !== undefined &&
        (firstHandoff.delivery === undefined || firstHandoff.delivery.status === "pending") &&
        projection.runs.some(
          (source) => source.id === firstHandoff.targetRunId && source.status === "rolled_back",
        );
      const keptAcceptedAfterFirstHandoff = isRewoundBoundaryHandoff
        ? keptAcceptedRunsAfter(firstHandoff.coveredRunOrdinals.to)
        : [];
      const rewoundHandoff =
        isRewoundBoundaryHandoff && keptAcceptedAfterFirstHandoff.length === 0
          ? firstHandoff
          : undefined;
      // Slash commands defer inline delivery, so keep the rewound handoff pending until a prompt consumes it.
      const deferredRewoundHandoff =
        isRewoundBoundaryHandoff &&
        firstHandoff.delivery === undefined &&
        keptAcceptedAfterFirstHandoff.every((source) =>
          slashCommandMessageIds.has(source.userMessageId),
        )
          ? firstHandoff
          : undefined;
      const isPendingForRun = (handoff: OrchestrationV2ContextHandoff, anyProviderThread = false) =>
        handoff.status === "ready" &&
        (handoff.targetRunId === run.id ||
          handoff === rewoundHandoff ||
          handoff === deferredRewoundHandoff ||
          isForkHistoryOfRewoundRun(handoff) ||
          ((anyProviderThread || handoff.toProviderThreadId === run.providerThreadId) &&
            projection.runs.some(
              (source) =>
                source.id === handoff.targetRunId &&
                (source.status === "failed" ||
                  source.status === "interrupted" ||
                  source.status === "cancelled" ||
                  (source.status === "completed" &&
                    handoff.delivery === undefined &&
                    // Slash command turns defer history to the next turn.
                    slashCommandMessageIds.has(source.userMessageId))),
            )));
      const isSideChatHandoff = (handoff: OrchestrationV2ContextHandoff) =>
        projection.thread.lineage.sideChat === true &&
        ContextHandoffService.isSideChatContextHandoff(handoff);
      const handoffs = projection.contextHandoffs.filter(
        (handoff) =>
          !isSideChatHandoff(handoff) &&
          (handoff.transferId == null || !subagentResultTransfers.has(handoff.transferId)) &&
          isPendingForRun(handoff),
      );
      // Carried forward until a provider turn accepts it, and re-sent when a fresh native
      // session rebuilds full history (provider switch, resume recovery, or rewind).
      const activeSideChatHandoffs = projection.contextHandoffs.filter(
        (handoff) => isSideChatHandoff(handoff) && handoff.status === "ready",
      );
      const sideChatHandoff = activeSideChatHandoffs.find(
        (handoff) => handoff.delivery === undefined && isPendingForRun(handoff, true),
      );
      const nativeForkTransfer = projection.contextTransfers.find(
        (transfer) =>
          transfer.type === "fork" &&
          transfer.targetThreadId === input.threadId &&
          transfer.targetRunId === run.id &&
          transfer.status === "pending" &&
          transfer.resolution === null,
      );
      if (
        rootNode === undefined ||
        attempt === undefined ||
        providerThread === undefined ||
        providerThread.providerSessionId === null ||
        message === undefined ||
        checkpointScope === undefined
      ) {
        return yield* new ProviderTurnStartError({
          runId,
          cause: `Run ${runId} is missing its execution projection state.`,
        });
      }
      if (input.handoffFailure !== undefined) {
        const now = yield* DateTime.now;
        const source = input.unreleasedProviderThread;
        yield* writeBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "account-handoff-failed",
          status: "failed",
          now,
          ...(source?.id === providerThread.id
            ? {
                providerThreadUpdate: {
                  ...providerThread,
                  providerInstanceId: source.providerInstanceId,
                  providerSessionId: source.providerSessionId,
                  updatedAt: now,
                },
              }
            : {}),
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "error",
            title: "Turn failed to start",
            failure: makeProviderFailure({ message: input.handoffFailure }),
          },
        });
        return;
      }
      const settleStartFailure = Effect.fn("ProviderTurnStartService.settleStartFailure")(
        function* (failed: {
          readonly signal: string;
          readonly title: string;
          readonly error: Error;
          readonly message?: string;
          readonly code?: string;
        }) {
          const nestedCause = "cause" in failed.error ? failed.error.cause : undefined;
          yield* writeBeforeStart({
            run,
            rootNode,
            attempt,
            turnItems: projection.turnItems,
            signal: failed.signal,
            status: "failed",
            now: yield* DateTime.now,
            providerInstanceId: run.providerInstanceId,
            itemProviderThreadId: providerThread.id,
            item: {
              type: "error",
              title: failed.title,
              failure: makeProviderFailure({
                cause: failed.error,
                message:
                  failed.message ??
                  knownProviderFailureMessage(failed.error) ??
                  (nestedCause instanceof Error
                    ? nestedCause.message
                    : typeof nestedCause === "string"
                      ? nestedCause
                      : failed.error.message),
                class: "provider_error",
                code: failed.code,
              }),
            },
          });
        },
      );
      if (unavailableModelServiceSelection) {
        const now = yield* DateTime.now;
        yield* writeBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "model-service-selection-unavailable",
          status: "failed",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "error",
            title: "Model selection unavailable",
            failure: makeProviderFailure({
              class: "validation_error",
              message: `The selected model '${runSelection.model}' is not available in this agent's model service binding. Choose another model and retry.`,
            }),
          },
          providerThreadUpdate: {
            ...providerThread,
            status:
              providerThread.status === "error"
                ? "error"
                : providerThread.nativeThreadRef === null
                  ? "not_loaded"
                  : "idle",
            updatedAt: now,
          },
        });
        return;
      }
      if (message.attachments.length === 0 && message.text.trimStart().startsWith("/")) {
        const isEmptyCompaction =
          message.text.trim().toLowerCase() === "/compact" && !projection.hasConversation;
        // Preparation may select a new provider; account commands still target the last native session.
        const nativeThreads = new Map(
          projection.providerThreads
            .filter(
              (candidate) => candidate.ownerNodeId === null && candidate.nativeThreadRef !== null,
            )
            .map((candidate) => [candidate.id, candidate]),
        );
        const previousNativeRun = projection.runs.reduce<OrchestrationV2Run | undefined>(
          (previous, candidate) =>
            candidate.ordinal < run.ordinal &&
            candidate.providerThreadId !== null &&
            nativeThreads.has(candidate.providerThreadId) &&
            (previous === undefined || candidate.ordinal > previous.ordinal)
              ? candidate
              : previous,
          undefined,
        );
        const nativeThread = nativeThreads.get(
          previousNativeRun?.providerThreadId ??
            projection.thread.activeProviderThreadId ??
            providerThread.id,
        );
        const authInstanceId = nativeThread?.providerInstanceId ?? run.providerInstanceId;
        const authResult = isEmptyCompaction
          ? null
          : yield* Effect.result(
              providerAuth.tryHandlePromptCommand({
                instanceId: authInstanceId,
                text: projectComposerContextForProvider({
                  text: message.text,
                  records: message.context?.records ?? [],
                }),
                hasAttachments: false,
              }),
            );
        if (isEmptyCompaction || authResult?._tag === "Failure" || authResult?.success) {
          const now = yield* DateTime.now;
          const failure = isEmptyCompaction
            ? makeProviderFailure({
                class: "validation_error",
                message: "Start a conversation before compacting this thread.",
              })
            : authResult?._tag === "Failure"
              ? makeProviderFailure({
                  class: "permission_error",
                  message: authResult.failure.detail,
                })
              : undefined;
          const status = failure === undefined ? "completed" : "failed";
          yield* writeBeforeStart({
            run,
            rootNode,
            attempt,
            turnItems: projection.turnItems,
            signal: isEmptyCompaction ? "empty-compaction" : "provider-sign-out",
            status,
            now,
            startedAt: now,
            providerInstanceId: authInstanceId,
            itemProviderThreadId: nativeThread?.id ?? providerThread.id,
            item:
              failure !== undefined
                ? {
                    type: "error",
                    title: isEmptyCompaction
                      ? "Cannot compact an empty thread"
                      : "Provider sign-out failed",
                    failure,
                  }
                : {
                    type: "command_execution",
                    title: "Provider signed out",
                    input: message.text.trim(),
                    output: "Provider signed out",
                    exitCode: 0,
                  },
            providerThreadUpdate: {
              ...providerThread,
              status: providerThread.nativeThreadRef === null ? "not_loaded" : "idle",
              updatedAt: now,
            },
          });
          return;
        }
      }
      // Compacting only rewrites the conversation. A worktree removed after its work landed stays
      // removed; the next message recreates it. Automatic compactions restore it as before, so
      // a finished thread never gets this error without anyone asking to compact.
      if (
        isCompactionCommandMessage(message) &&
        idleCompactionOf(message) === undefined &&
        Option.isSome(yield* findRemovedWorktree(projection.thread))
      ) {
        const now = yield* DateTime.now;
        yield* writeBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "removed-worktree-compaction",
          status: "failed",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "error",
            title: "Cannot compact without the thread's worktree",
            failure: makeProviderFailure({
              class: "validation_error",
              message:
                "This thread's worktree was removed. Send a message to recreate it before compacting.",
            }),
          },
          providerThreadUpdate: {
            ...providerThread,
            status:
              providerThread.status === "error"
                ? "error"
                : providerThread.nativeThreadRef === null
                  ? "not_loaded"
                  : "idle",
            updatedAt: now,
          },
        });
        return;
      }
      const recreateResult = yield* Effect.result(restoreMissingWorktree(projection.thread));
      if (recreateResult._tag === "Failure") {
        if (input.willRetry === true) return yield* recreateResult.failure;
        const { worktreePath } = projection.thread;
        // Git can refuse the checkout, e.g. while the branch is checked out in the project folder.
        // A folder still missing gets the same recovery as one the provider finds missing.
        const stillMissing =
          worktreePath !== null &&
          !(yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => true)));
        yield* settleStartFailure({
          signal: "worktree-recreate-failure",
          title: "Couldn't recreate thread workspace",
          error: recreateResult.failure,
          ...(stillMissing
            ? { code: WORKSPACE_MISSING_ERROR_CODE, message: missingWorkspaceMessage(worktreePath) }
            : { message: recreateResult.failure.message }),
        });
        return;
      }
      if (recreateResult.success !== undefined)
        yield* worktreeRestore.markSetupPending(recreateResult.success.worktreePath);
      const recreated =
        recreateResult.success ?? (yield* worktreeRestore.pendingSetup(projection.thread));
      if (recreated !== undefined) {
        const worktreePath = typeof recreated === "string" ? recreated : recreated.worktreePath;
        // Opening the setup terminal takes its own workspace lease.
        return {
          worktreeSetup: Effect.gen(function* () {
            const setupResult = yield* Effect.result(
              worktreeRestore.runSetupOnce(
                worktreePath,
                Effect.gen(function* () {
                  const setup = yield* setupScripts.runForThread({
                    threadId: projection.thread.id,
                    projectId: projection.thread.projectId,
                    worktreePath,
                    observeCompletion: {},
                  });
                  if (setup.status === "started" && setup.completion) {
                    if (setup.async === true) {
                      // A composer may have scanned the worktree before the script linked its skills.
                      yield* setup.completion.pipe(
                        Effect.andThen(() =>
                          Option.isSome(providerRegistry)
                            ? providerRegistry.value.rescanWorkspace(worktreePath)
                            : Effect.void,
                        ),
                        Effect.forkDetach,
                      );
                    } else {
                      const { exitCode } = yield* setup.completion;
                      if (Option.isSome(providerRegistry)) {
                        yield* providerRegistry.value.rescanWorkspace(worktreePath);
                      }
                      if (exitCode !== 0)
                        return yield* new WorktreeSetupScriptFailedError({
                          worktreePath,
                          exitCode,
                        });
                    }
                  }
                  yield* worktreeRestore.setupDone(worktreePath);
                }),
                { recreated: recreateResult.success !== undefined },
              ),
            );
            if (setupResult._tag === "Failure") {
              yield* settleStartFailure({
                signal: "worktree-setup-failure",
                title: "Couldn't set up restored workspace",
                error: setupResult.failure,
                message: setupResult.failure.message,
              });
              return;
            }
            yield* startWithWorkspaceLease(input);
          }),
        };
      }
      const inheritedBackgroundResult = yield* Effect.result(
        projectionStore.getInheritedBackgroundTurnItems({
          threadId: projection.thread.id,
          currentProviderThreadId: providerThread.id,
          currentRunOrdinal: run.ordinal,
        }),
      );
      if (inheritedBackgroundResult._tag === "Failure") {
        if (input.willRetry === true) return yield* inheritedBackgroundResult.failure;
        yield* settleStartFailure({
          signal: "runtime-recovery-read-failure",
          title: "Couldn't read thread state",
          error: inheritedBackgroundResult.failure,
        });
        return;
      }
      const inheritedBackgroundTurnItems = inheritedBackgroundResult.success;
      const providerSessionId = providerThread.providerSessionId;
      const runControls = makeRunControls({
        threadId: projection.thread.id,
        runId: run.id,
        attemptId: attempt.id,
        providerThreadId: providerThread.id,
        runOrdinal: run.ordinal,
        inheritedBackgroundTurnItems,
      });
      const { isCurrentAttemptInStatus } = runControls;

      const { sideChat, parentThreadId } = projection.thread.lineage;
      const permissionsThread =
        sideChat === true && parentThreadId !== null
          ? (yield* projectionStore.getThreadRecords(parentThreadId, [])).thread
          : projection.thread;
      const resolvedRuntimePolicy = teamTurnPolicy(
        projection.thread,
        message,
        providerThread.driver,
        yield* runtimePolicy.resolve({
          thread: { ...projection.thread, runtimeMode: permissionsThread.runtimeMode },
          modelSelection: runSelection,
        }),
      );
      if (!(yield* isCurrentAttemptInStatus("starting"))) return;
      const initialNativeThreadId = providerThread.nativeThreadRef?.nativeId;
      const fullTurnRecords = yield* Effect.cached(
        projection.omittedCompletedRuns
          ? projectionStore.getThreadRecords(threadId, ["runs", "attempts", "providerTurns"])
          : Effect.succeed(projection),
      );
      const deliveredHere = (turn: OrchestrationV2ThreadProjection["providerTurns"][number]) =>
        turn.providerThreadId === providerThread.id && isDeliveredProviderTurn(turn);
      const hasDeliveredTurn = projection.providerTurns.some(deliveredHere);
      const importedProviderThreadId =
        initialNativeThreadId == null
          ? undefined
          : idAllocator.derive.providerThread({
              driver: providerThread.driver,
              providerInstanceId: providerThread.providerInstanceId,
              nativeThreadId: initialNativeThreadId,
            });
      // An imported session whose history was never copied and that ran no turn here: T3 holds
      // nothing to carry into a fresh session, so a reply there would start an unrelated conversation.
      const requireExistingSession =
        importedProviderThreadId !== undefined &&
        providerThread.forkedFrom === null &&
        (providerThread.id === importedProviderThreadId ||
          providerThread.id ===
            IdAllocator.deriveReimportedProviderThread(
              importedProviderThreadId,
              projection.thread.id,
            )) &&
        projection.thread.historyOrigin !== "v1_import" &&
        !hasDeliveredTurn &&
        // The start window holds only some completed runs, so it can leave out an older delivered turn.
        !(yield* fullTurnRecords).providerTurns.some(deliveredHere);
      const existingSessionProjection = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      // A run that ended without completing can leave its provider turn projected as
      // running when the agent ignored Stop or an interrupt timed out. Every attempt
      // of such a run owns a possible abandoned turn, including attempts a steering
      // restart superseded, and the session cannot be reused until those turns stop.
      const abandonedRuns = new Map<string | null, OrchestrationV2Run>();
      for (const previous of projection.runs) {
        if (
          previous.ordinal >= run.ordinal ||
          previous.providerThreadId !== providerThread.id ||
          !NON_COMPLETING_TERMINAL_RUN_STATUSES.has(previous.status)
        ) {
          continue;
        }
        if (previous.activeAttemptId !== null) {
          abandonedRuns.set(previous.activeAttemptId, previous);
        }
        for (const attempt of projection.attempts) {
          if (attempt.runId === previous.id) abandonedRuns.set(attempt.id, previous);
        }
      }
      const abandonedTurns = projection.providerTurns.flatMap((turn) => {
        const previous = abandonedRuns.get(turn.runAttemptId);
        return turn.providerThreadId === providerThread.id &&
          turn.status === "running" &&
          previous !== undefined
          ? [{ turn, run: previous }]
          : [];
      });
      const abandonedTurn = abandonedTurns.at(-1)?.turn;
      let providerTurns = projection.providerTurns;
      if (abandonedTurn !== undefined) {
        const liveSession = yield* providerSessions.get(providerSessionId);
        if (Option.isSome(liveSession)) {
          // The run already ended without stopping its provider — a failed start, an
          // ignored Stop, or an interrupt that never confirmed. Recover that exact
          // turn before reusing its native conversation.
          const recovered = yield* Effect.result(
            liveSession.value.interruptTurn({
              providerThread,
              providerTurnId: abandonedTurn.id,
              requestRuntimeRestart: true,
            }),
          );
          if (recovered._tag === "Failure") {
            if (input.willRetry === true) return yield* recovered.failure;
            yield* settleStartFailure({
              signal: "provider-turn-recovery-failure",
              title: "Provider turn recovery failed",
              error: recovered.failure,
            });
            return;
          }
        }
        const completedAt = yield* DateTime.now;
        const repairEvents = yield* Effect.forEach(abandonedTurns, ({ turn, run: abandonedRun }) =>
          Effect.gen(function* () {
            return {
              id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
              type: "provider-turn.updated" as const,
              threadId: projection.thread.id,
              runId: abandonedRun.id,
              nodeId: turn.nodeId,
              providerInstanceId: abandonedRun.providerInstanceId,
              occurredAt: completedAt,
              payload: { ...turn, status: "interrupted" as const, completedAt },
            };
          }),
        );
        const repaired = yield* eventSink.writeIfRunCurrent({
          threadId: projection.thread.id,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          keepEndedProviderTurns: true,
          events: repairEvents,
        });
        if (!repaired.committed) return;
        if (repaired.storedEvents.length < repairEvents.length) return EARLIER_TURN_ENDED;
        const repairedTurns = new Map(
          repairEvents.map((event) => [event.payload.id, event.payload]),
        );
        providerTurns = providerTurns.map((turn) => repairedTurns.get(turn.id) ?? turn);
      }
      const sessionResult = yield* Effect.result(
        providerSessions.open({
          threadId: projection.thread.id,
          initialTurnAllowsPromptSuggestions: canSuggestPrompt({
            appThread: projection.thread,
            message,
            resume: false,
            restartContinuationOfRunId: run.restartContinuationOfRunId,
          }),
          providerSessionId,
          modelSelection: runSelection,
          runtimePolicy: resolvedRuntimePolicy,
          ...(existingSessionProjection === undefined
            ? {}
            : { resumeFromSession: existingSessionProjection }),
          ...(initialNativeThreadId == null ? {} : { initialNativeThreadId }),
          ...(requireExistingSession ? { requireExistingSession } : {}),
          ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
            ? {}
            : {
                initialProviderItemIdentityVersion:
                  providerThread.nativeMetadata.itemIdentityVersion,
              }),
        }),
      );
      if (sessionResult._tag === "Failure") {
        const failure = sessionResult.failure;
        const requiresSignIn =
          "cause" in failure &&
          isProviderAdapterOpenSessionError(failure.cause) &&
          failure.cause.requiresSignIn === true;
        const workspaceMissing = failure._tag === "ProviderWorkspaceMissingError";
        if (input.willRetry === true && !requiresSignIn && !workspaceMissing) return yield* failure;
        yield* settleStartFailure({
          signal: "provider-session-open-failure",
          title: "Provider session failed to open",
          error: failure,
          ...(workspaceMissing
            ? { code: WORKSPACE_MISSING_ERROR_CODE, message: failure.message }
            : {}),
        });
        return;
      }
      const session = sessionResult.success;
      if (!(yield* isCurrentAttemptInStatus("starting"))) return;
      // A compaction carries no inline history, so with a full summary still pending the native
      // session holds none of the conversation: compacting it would summarize nothing.
      if (
        session.injectHistory === undefined &&
        message.attachments.length === 0 &&
        message.text.trim().toLowerCase() === "/compact" &&
        handoffs.some(
          (handoff) =>
            handoff.strategy === "full_thread_summary" &&
            (providerThread.nativeThreadRef === null ||
              handoff.delivery?.nativeThreadId !== providerThread.nativeThreadRef.nativeId ||
              handoff.delivery.status === "pending"),
        )
      ) {
        const now = yield* DateTime.now;
        yield* writeBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "empty-compaction",
          status: "failed",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "compaction",
            title: "Nothing to compact yet",
            driver: session.driver,
            summary:
              "This thread's earlier conversation reaches the agent with your next message. Send a message before compacting.",
          },
          providerThreadUpdate: {
            ...providerThread,
            status:
              providerThread.status === "error"
                ? "error"
                : providerThread.nativeThreadRef === null
                  ? "not_loaded"
                  : "idle",
            updatedAt: now,
          },
        });
        return;
      }
      const cutTurn = unsettledStoppedProviderTurn(
        { runs: projection.runs, providerTurns },
        run,
        providerThread,
      );
      const droppedCutTurns: Array<NonNullable<typeof cutTurn>> = [];
      for (
        let candidate = cutTurn;
        candidate !== undefined &&
        session.nativeTurnKept !== undefined &&
        !(yield* session
          .nativeTurnKept({ providerThread, nativeTurnId: candidate.nativeTurnId })
          .pipe(Effect.orElseSucceed(() => false)));
        candidate = unsettledStoppedProviderTurn(
          { runs: projection.runs, providerTurns },
          candidate.run,
          providerThread,
        )
      ) {
        droppedCutTurns.push(candidate);
      }
      const earliestCutTurn = droppedCutTurns.at(-1);
      if (earliestCutTurn !== undefined) {
        // Settle every dropped request as a Stop would, so this turn resends them all.
        const occurredAt = yield* DateTime.now;
        const allocateEventId = () =>
          idAllocator.allocate.event({ threadId: projection.thread.id });
        const cutStartedAt =
          projection.attempts.find(
            (candidate) => candidate.id === earliestCutTurn.run.activeAttemptId,
          )?.startedAt ?? earliestCutTurn.run.startedAt;
        const settled = yield* eventSink.writeIfRunCurrent({
          threadId: projection.thread.id,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          whileProviderTurnsStopped: droppedCutTurns.map((dropped) => dropped.turn.id),
          events: [
            ...(yield* Effect.forEach(droppedCutTurns, (dropped) =>
              Effect.map(allocateEventId(), (id) => ({
                id,
                type: "provider-turn.updated" as const,
                threadId: projection.thread.id,
                runId: dropped.run.id,
                nodeId: dropped.turn.nodeId,
                providerInstanceId: dropped.run.providerInstanceId,
                occurredAt,
                payload: { ...dropped.turn, promptDropped: true as const },
              })),
            )),
            ...(yield* Effect.forEach(
              projection.contextHandoffs.filter(
                (handoff) =>
                  handoff.delivery?.status === "inline" &&
                  handoff.delivery.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
                  (droppedCutTurns.some((dropped) => handoff.targetRunId === dropped.run.id) ||
                    (cutStartedAt !== null &&
                      DateTime.isGreaterThanOrEqualTo(handoff.updatedAt, cutStartedAt))),
              ),
              ({ delivery: _delivery, ...handoff }) => {
                const owner =
                  droppedCutTurns.find((dropped) => handoff.targetRunId === dropped.run.id) ??
                  earliestCutTurn;
                return Effect.map(allocateEventId(), (id) => ({
                  id,
                  type: "context-handoff.updated" as const,
                  threadId: projection.thread.id,
                  runId: owner.run.id,
                  providerInstanceId: owner.run.providerInstanceId,
                  occurredAt,
                  payload: { ...handoff, updatedAt: occurredAt },
                }));
              },
            )),
          ],
        });
        if (!settled.committed && !(yield* isCurrentAttemptInStatus("starting"))) return;
        if (!settled.committed) return EARLIER_TURN_ENDED;
        return CUT_TURN_SETTLED;
      }
      const loadFromProvider = Effect.fn("ProviderTurnStartService.loadFromProvider")(function* (
        load: Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapter.ProviderAdapterV2Error>,
      ) {
        const loaded = yield* Effect.result(load);
        if (loaded._tag === "Success") return loaded.success;
        if (input.willRetry === true && !outcomeUnknown(loaded.failure)) {
          return yield* loaded.failure;
        }
        yield* settleStartFailure({
          signal: "provider-thread-load-failure",
          title: "Provider turn failed to start",
          error: loaded.failure,
        });
        return undefined;
      });
      let effectiveHandoffs = handoffs;
      let resumeFellBack = false;
      const messageText = projectComposerContextForProvider({
        text: message.text,
        records: message.context?.records ?? [],
      });
      const preparedCompaction =
        session.applyPreparedCompaction === undefined ||
        cutTurn !== undefined ||
        abandonedTurn !== undefined ||
        nativeForkTransfer !== undefined ||
        handoffs.length > 0 ||
        sideChatHandoff !== undefined ||
        run.freshContext === true ||
        run.restartContinuationOfRunId !== undefined ||
        attempt.reason === "steering_restart" ||
        providerThread.status === "error" ||
        projection.runs.some(
          (other) =>
            other.id !== run.id &&
            other.providerThreadId === providerThread.id &&
            isActiveRun(other),
        )
          ? undefined
          : yield* backgroundCompactions.ready(providerThread.id);
      if (preparedCompaction !== undefined) {
        const applied = yield* applyPreparedCompaction({
          compaction: preparedCompaction,
          applyPreparedCompaction: session.applyPreparedCompaction!,
          discard: session.discardPreparedCompaction,
          sessionThreshold: yield* (
            session.compactionThreshold?.(preparedCompaction.sourceNativeThreadId) ??
            Effect.undefined
          ),
          message: isCompactionCommandMessage({ ...message, text: messageText })
            ? "compaction"
            : isSlashCommandMessage({ ...message, text: messageText })
              ? "other_slash"
              : "normal",
          run,
          rootNode,
          attempt,
          providerThread,
          projection: { ...projection, ...(yield* fullTurnRecords) },
          driver: session.driver,
        });
        if (applied === "settled" || applied === "stopped") return;
        if (applied === "switched") {
          return CUT_TURN_SETTLED;
        }
      }
      const slashCommand = isSlashCommandMessage({ ...message, text: messageText });
      const toolMessage =
        message.createdBy === "agent" &&
        message.creationSource === "mcp" &&
        !/^\s*(?:\/|\p{Sc}[a-zA-Z0-9:_-]*[a-zA-Z])/u.test(messageText);
      const opensThread =
        run.ordinal === 1 &&
        !projection.attempts.some(
          (candidate) => candidate.runId === run.id && candidate.reason === "steering_restart",
        );
      const promptMessage = withMessageReferences(message, session, opensThread);
      // Keep the item ID in the handoff so the next turn knows the retry delivered it.
      const historyWithPromptReference = (
        items: ReadonlyArray<ProjectionStore.ProviderSwitchHistoryItem>,
      ) =>
        promptMessage.text === message.text
          ? items
          : items.map((item) =>
              "type" in item && item.type === "user_message" && item.messageId === message.id
                ? { ...item, text: promptMessage.text }
                : item,
            );
      const { promptText, promptAttachments, carriedSteerMessageIds } = yield* restartSteerPrompt({
        attempt,
        attempts: projection.attempts,
        providerMessage: promptMessage,
        session,
      }).pipe(Effect.provideService(ProjectionStore.ProjectionStoreV2, projectionStore));
      const providerMessageText = toolMessage
        ? `[Cox: this message came through Cox's tools, not from the user typing in this chat.]\n\n${promptText}`
        : promptText;
      // Part of the user text, so every way a turn starts carries it, after the user's own words.
      const userText =
        run.outputSchema === undefined || slashCommand || isProviderCommand(message)
          ? providerMessageText
          : `${providerMessageText}\n\n${outputInstructions(run.outputSchema)}`;
      // The provider turn marks cancellation work delivered; restart continuations use their own text or resume natively.
      const noteContinuation = isRestartNoteContinuation(
        run,
        projection.runs,
        projection.providerTurns,
        projection.attempts,
      );
      const compactionMessageIds = new Set(
        projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
      );
      const restartCancelledWork = pendingRestartCancelledBackgroundWork({
        runs: projection.runs,
        providerTurns: projection.providerTurns,
        compactionMessageIds,
        run,
        attempts: projection.attempts,
      });
      // The turn start context omits settled tasks, so read them only after a Stop disposed some.
      // A failed read fails the start: a turn that ran without the note would count as telling it.
      const stoppedRunIds = stoppedRunIdsOnProviderThread(projection.runs, run.providerThreadId);
      const interruptedTasks =
        stoppedRunIds.length === 0 || compactionMessageIds.has(run.userMessageId)
          ? []
          : (yield* projectionStore.getThreadRecords(projection.thread.id, ["subagents"], {
              subagentRunIds: stoppedRunIds,
              subagentStatuses: ["interrupted"],
            })).subagents;
      const pendingTasks = (
        records: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
      ) =>
        pendingStoppedDelegatedTasks({
          ...records,
          providerThreadId: run.providerThreadId,
          compactionMessageIds,
          subagents: interruptedTasks,
        });
      const candidates = interruptedTasks.length === 0 ? [] : pendingTasks(projection);
      const stoppedTasks =
        candidates.length > 0 && projection.omittedCompletedRuns
          ? pendingTasks(yield* fullTurnRecords)
          : candidates;
      const stoppedPullRequestWatches = compactionMessageIds.has(run.userMessageId)
        ? []
        : pendingStoppedPullRequestWatches({
            providerThreadId: run.providerThreadId,
            runs: projection.runs,
            providerTurns: projection.providerTurns,
            attempts: projection.attempts,
            pullRequests: projection.thread.pullRequests,
            compactionMessageIds,
          });
      const turnContext = [
        slashCommand ||
        attempt.reason === "steering_restart" ||
        providerThread.appThreadId !== threadId ||
        projection.thread.id !== threadId
          ? ""
          : yield* loadKnowledgeContext(
              { thread: projection.thread, run, message: message, promptText },
              projects,
              config.stateDir,
              resolvedRuntimePolicy.runtimeMode === "full-access" &&
                projection.thread.interactionMode === "default",
            ),
        !compactionMessageIds.has(run.userMessageId) &&
        previousTurnInterruptedOnFailure({ run, runs: projection.runs, providerTurns })
          ? SERVER_FAILURE_INTERRUPT_NOTE
          : "",
        restartCancelledWork.length === 0
          ? ""
          : restartCancelledBackgroundWorkNote(restartCancelledWork),
        stoppedTasks.length === 0 ? "" : stoppedDelegatedTasksNote(stoppedTasks),
        stoppedPullRequestWatches.length === 0
          ? ""
          : stoppedPullRequestWatchesNote(stoppedPullRequestWatches),
      ]
        .filter((part) => part !== "")
        .join("\n\n");
      const tokenCap = yield* handoffTokenCapConfig.pipe(
        Effect.orElseSucceed(() => DEFAULT_HANDOFF_TOKEN_CAP),
      );
      const handoffContextForThread = (loadedProviderThread: OrchestrationV2ProviderThread) => {
        const measuredContext = latestNativeContextUsage(projection, providerThread);
        const previousSelection =
          measuredContext?.modelSelection ??
          projection.runs.findLast(
            (source) =>
              source.ordinal < run.ordinal &&
              source.startedAt !== null &&
              source.providerThreadId === providerThread.id,
          )?.modelSelection;
        const canonicalPreviousSelection =
          previousSelection === undefined ? undefined : canonicalSelection(previousSelection);
        const sameSelection =
          canonicalPreviousSelection === undefined ||
          modelSelectionsEqual(canonicalPreviousSelection, runSelection);
        const sameNativeThread =
          loadedProviderThread.nativeThreadRef?.nativeId ===
          providerThread.nativeThreadRef?.nativeId;
        const threadUsage = loadedProviderThread.contextUsage ?? providerThread.contextUsage;
        const previousUsage = measuredContext
          ? { ...threadUsage, ...measuredContext.usage }
          : threadUsage;
        const reuseTelemetry =
          sameSelection ||
          (canonicalPreviousSelection !== undefined &&
            session.canReuseContextUsage?.(canonicalPreviousSelection, runSelection) === true);
        const knownModelWindow = session.getModelContextWindow?.(
          runSelection,
          resolvedRuntimePolicy.cwd,
        );
        const handoffUsage = contextUsageForHandoff({
          sameNativeThread,
          sameSelection,
          reuseTelemetry,
          previousUsage,
          knownModelWindow,
        });
        const settledHandoffs = projection.contextHandoffs.filter(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId &&
            handoff.delivery?.status !== "pending",
        );
        const deliveredItemIds = new Set(
          settledHandoffs.flatMap((handoff) => handoff.delivery?.itemIds ?? []),
        );
        const coveredItemIds = new Set([
          ...deliveredItemIds,
          ...settledHandoffs.flatMap((handoff) => [
            ...(handoff.history?.omittedItemIds ?? []),
            ...(handoff.delivery?.omittedItemIds ?? []),
          ]),
        ]);
        const coveredRuns = settledHandoffs.flatMap(
          (handoff) => handoff.history?.omittedRuns ?? [],
        );
        const isCovered = (item: Pick<OrchestrationV2TurnItem, "id" | "runId" | "ordinal">) =>
          coveredItemIds.has(item.id) ||
          coveredRuns.some((run) => run.runId === item.runId && item.ordinal <= run.throughOrdinal);
        const droppedAttemptIds = new Set(
          projection.providerTurns
            .filter((turn) => !isDeliveredProviderTurn(turn))
            .map((turn) => turn.runAttemptId),
        );
        const acceptedAttempts = projection.attempts.filter(
          (source) =>
            source.providerThreadId === providerThread.id && deliveredAttemptIds.has(source.id),
        );
        // Row identity survives recovery; only accepted native input and delivered history occupy the new session.
        const nativeContextEstimate = Effect.gen(function* () {
          if (!sameNativeThread) return 0;
          const records = yield* fullTurnRecords;
          const delivered = new Set(
            records.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
          );
          const accepted = records.attempts.filter(
            (source) => source.providerThreadId === providerThread.id && delivered.has(source.id),
          );
          const nativeInputRunIds = new Set(
            accepted
              .filter(
                (source) =>
                  source.nativeThreadId !== undefined &&
                  source.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId,
              )
              .map((source) => source.runId),
          );
          const legacyInputRunIds = new Set(
            accepted
              .filter((source) => source.nativeThreadId === undefined)
              .map((source) => source.runId),
          );
          const legacyRecoveredRunIds = new Set(
            records.runs
              .filter(
                (source) =>
                  source.providerThreadId === providerThread.id &&
                  settledHandoffs.some(
                    (handoff) =>
                      handoff.strategy === "full_thread_summary" &&
                      handoff.fromProviderThreadIds.includes(providerThread.id) &&
                      source.ordinal >= handoff.coveredRunOrdinals.from &&
                      source.ordinal <= handoff.coveredRunOrdinals.to,
                  ),
              )
              .map((source) => source.id),
          );
          const rolledBackRunIds = new Set(
            records.runs
              .filter((source) => source.status === "rolled_back")
              .map((source) => source.id),
          );
          return yield* projectionStore.sumTurnStartHistory(input.threadId, (item) => {
            const acceptedNatively =
              item.providerThreadId === providerThread.id &&
              item.runId !== null &&
              (nativeInputRunIds.has(item.runId) ||
                (legacyInputRunIds.has(item.runId) &&
                  !isCovered(item) &&
                  !legacyRecoveredRunIds.has(item.runId) &&
                  !rolledBackRunIds.has(item.runId)));
            if (item.runId === run.id || (!acceptedNatively && !deliveredItemIds.has(item.id)))
              return 0;
            const historical = historicalMessage(item);
            const nativeAttachments =
              item.type === "user_message" && acceptedNatively
                ? attachmentTokenAllowance(item.attachments)
                : 0;
            return (
              (historical === null ? 0 : Buffer.byteLength(historical.text)) + nativeAttachments
            );
          });
        });
        const modelContextWindow =
          knownModelWindow ??
          (handoffUsage !== null || reuseTelemetry ? previousUsage?.maxTokens : undefined);
        const budgetProviderThread = {
          ...loadedProviderThread,
          contextUsage: handoffUsage,
        };
        // The resume fallback summary already covers every earlier run in order. A
        // retry copy after it would rank older missed requests as the newest history.
        const missedRuns = projection.runs.filter(
          (source) =>
            !resumeFellBack &&
            source.ordinal < run.ordinal &&
            source.providerThreadId === providerThread.id &&
            (source.status === "failed" ||
              source.status === "interrupted" ||
              (source.status === "cancelled" && droppedAttemptIds.has(source.activeAttemptId))) &&
            !deliveredAttemptIds.has(source.activeAttemptId),
        );
        const missedRunIds = new Set(missedRuns.map((source) => source.id));
        return {
          sameNativeThread,
          handoffUsage,
          deliveredItemIds,
          isCovered,
          acceptedAttempts,
          missedRuns,
          missedRunIds,
          budget: Effect.gen(function* () {
            return handoffBudget({
              tokenCap,
              modelContextWindow,
              userText: withInlineContext(turnContext, userText),
              attachments: promptAttachments,
              providerThread: budgetProviderThread,
              nativeContextEstimate:
                budgetProviderThread.contextUsage?.usedTokens === undefined
                  ? yield* nativeContextEstimate
                  : 0,
            });
          }),
        };
      };
      const prepareRetryHandoff = Effect.fn("ProviderTurnStartService.prepareRetryHandoff")(
        function* (context: ReturnType<typeof handoffContextForThread>) {
          const { missedRunIds, isCovered, missedRuns, acceptedAttempts } = context;
          const missedHistory =
            missedRunIds.size === 0
              ? []
              : (yield* projectionStore.getProviderSwitchHistory(input.threadId, [
                  ...missedRunIds,
                ])).flatMap((item) => ("skipped" in item ? [] : [item]));
          const missedItems = missedHistory.filter(
            (item) => !isCovered(item) && ("unread" in item || historicalMessage(item) !== null),
          );
          // The resume fallback summary already covers every earlier run in order. A
          // retry copy after it would rank older missed requests as the newest history.
          // A reused rewound handoff ends at the failed predecessor, so later runs still need it.
          const handoffs =
            missedItems.length === 0 || (resumeFellBack && rewoundHandoff === undefined)
              ? []
              : [
                  yield* contextHandoffService.prepareProviderHandoff({
                    threadId: projection.thread.id,
                    targetRunId: run.id,
                    transferId: null,
                    fromProviderThreadIds: [providerThread.id],
                    toProviderThreadId: providerThread.id,
                    fromProviderInstanceId: run.providerInstanceId,
                    toProviderInstanceId: run.providerInstanceId,
                    coveredRunOrdinals: {
                      from: missedRuns[0]!.ordinal,
                      to: missedRuns.at(-1)!.ordinal,
                    },
                    strategy: "delta_since_target_last_seen",
                    items: historyWithPromptReference(missedItems),
                    runs: projection.runs,
                    createdAt: yield* DateTime.now,
                  }),
                ];
          const lastPromptOrdinal = Math.max(
            0,
            ...acceptedAttempts.flatMap((attempt) => {
              if (missedRunIds.has(attempt.runId)) return [];
              const source = projection.runs.find((candidate) => candidate.id === attempt.runId);
              const message = projection.messages.find(
                (candidate) => candidate.id === source?.userMessageId,
              );
              return source === undefined ||
                (message !== undefined && isSlashCommandMessage(message))
                ? []
                : [source.ordinal];
            }),
          );
          const attachments = missedHistory.flatMap((item) =>
            "type" in item &&
            item.type === "user_message" &&
            missedRuns.some(
              (source) => source.id === item.runId && source.ordinal > lastPromptOrdinal,
            )
              ? item.attachments
              : [],
          );
          return { handoffs, attachments };
        },
      );
      const handoffRuns = yield* Effect.cached(
        projection.omittedCompletedRuns
          ? projectionStore
              .getThreadRecords(threadId, ["runs"])
              .pipe(Effect.map((records) => records.runs))
          : Effect.succeed(projection.runs),
      );
      const prepareRecoveryHandoff = Effect.fn("ProviderTurnStartService.prepareRecoveryHandoff")(
        function* () {
          const runs = yield* handoffRuns;
          const { turnItems: prompts } = yield* projectionStore.getThreadRecords(
            input.threadId,
            ["turnItems"],
            { turnItemTypes: ["user_message"] },
          );
          const boundary = contextBoundaryOrdinal({ runs, turnItems: prompts });
          const from = Math.max(1, boundary);
          const isIncludedRun = (source: OrchestrationV2Run) =>
            source.ordinal < run.ordinal &&
            source.status !== "rolled_back" &&
            source.ordinal >= from;
          const includedRunIds = new Set<OrchestrationV2Run["id"]>();
          let to = 1;
          for (const source of runs) {
            if (!isIncludedRun(source)) continue;
            includedRunIds.add(source.id);
            to = Math.max(to, source.ordinal);
          }
          const items = historyWithPromptReference(
            (yield* projectionStore.getProviderSwitchHistory(input.threadId, [
              ...includedRunIds,
              ...(boundary === 0 ? [null] : []),
            ])).flatMap((item) => ("skipped" in item ? [] : [item])),
          );
          if (items.length === 0) return undefined;
          const transferId = yield* idAllocator.allocate.contextTransfer({
            sourceThreadId: projection.thread.id,
            targetThreadId: projection.thread.id,
            type: "provider_resume_fallback",
          });
          const createdAt = yield* DateTime.now;
          const handoff = yield* contextHandoffService.prepareProviderHandoff({
            threadId: projection.thread.id,
            targetRunId: run.id,
            transferId,
            fromProviderThreadIds: [providerThread.id],
            toProviderThreadId: providerThread.id,
            fromProviderInstanceId: providerThread.providerInstanceId,
            toProviderInstanceId: run.providerInstanceId,
            coveredRunOrdinals: { from, to },
            strategy: "full_thread_summary",
            runs,
            items,
            createdAt,
          });
          return { handoff, transferId, createdAt };
        },
      );
      const recoveryHandoff = yield* Effect.cached(prepareRecoveryHandoff());
      const withRecoveryHandoff = (handoff: OrchestrationV2ContextHandoff | undefined) => {
        if (handoff === undefined || handoff === rewoundHandoff) return effectiveHandoffs;
        // Delivery ranks later handoffs as newer history. Pending handoffs from
        // earlier runs predate this summary; handoffs for this run (provider-switch
        // delta, merge-back) are newer and must stay last.
        return [
          ...effectiveHandoffs.filter((candidate) => candidate.targetRunId !== run.id),
          handoff,
          ...effectiveHandoffs.filter((candidate) => candidate.targetRunId === run.id),
        ];
      };
      let resumedRetryHandoff: Effect.Success<ReturnType<typeof prepareRetryHandoff>> | undefined;
      let resumedHandoffContext: ReturnType<typeof handoffContextForThread> | undefined;
      let portableForkFallback: OrchestrationV2ContextHandoff | undefined;
      // The summary handoff, its transfer and the item showing it, for a turn moved to a fresh session.
      const recoveryRecords = Effect.fn("ProviderTurnStartService.recoveryRecords")(function* () {
        if (rewoundHandoff !== undefined)
          return { handoff: rewoundHandoff, turnItem: undefined, events: [] };
        const recovery = yield* recoveryHandoff;
        if (recovery === undefined) return { handoff: undefined, turnItem: undefined, events: [] };
        const { handoff, transferId, createdAt } = recovery;
        // A session no prompt reached has nothing to recover; its stopped messages still go along.
        const hadConversation =
          providerThread.forkedFrom !== null ||
          projection.thread.historyOrigin === "v1_import" ||
          (yield* fullTurnRecords).providerTurns.some(deliveredHere);
        const previousRun = projection.runs.findLast(
          (candidate) =>
            candidate.providerThreadId === providerThread.id &&
            candidate.ordinal < run.ordinal &&
            candidate.startedAt !== null,
        );
        // Stable per run so a retried start reuses the reserved run-start position.
        const handoffTurnItemId = idAllocator.derive.runSignalTurnItem({
          runId,
          signal: "resume-fallback-handoff",
        });
        const handoffTurnItem: OrchestrationV2TurnItem = {
          id: handoffTurnItemId,
          threadId: projection.thread.id,
          runId,
          nodeId: rootNode.id,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          // The summary is delivered ahead of this run's own handoffs and message.
          ordinal: Math.max(0, ...projection.turnItems.map((item) => item.ordinal)) + 1,
          status: "completed",
          title: "Recovered context",
          startedAt: createdAt,
          completedAt: createdAt,
          updatedAt: createdAt,
          type: "handoff",
          contextHandoffId: handoff.id,
          fromProviderThreadIds: handoff.fromProviderThreadIds,
          toProviderThreadId: handoff.toProviderThreadId,
          fromProviderInstanceIds: [providerThread.providerInstanceId],
          toProviderInstanceId: run.providerInstanceId,
          fromModelSelections:
            previousRun === undefined ? [] : [canonicalSelection(previousRun.modelSelection)],
          toModel: runSelection.model,
          strategy: handoff.strategy,
          summary: handoff.summaryText,
        };
        const events: Array<OrchestrationV2DomainEvent> = [
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-handoff.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: handoff,
          },
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-transfer.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: {
              id: transferId,
              type: "provider_handoff",
              sourceThreadId: projection.thread.id,
              targetThreadId: projection.thread.id,
              sourcePoint: { threadId: projection.thread.id },
              basePoint: null,
              sourceProviderInstanceId: providerThread.providerInstanceId,
              targetProviderInstanceId: run.providerInstanceId,
              targetRunId: run.id,
              status: "resolved_portable",
              resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
              createdBy: "system",
              error: null,
              createdAt,
              updatedAt: createdAt,
              consumedAt: null,
            },
          },
        ];
        return { handoff, turnItem: hadConversation ? handoffTurnItem : undefined, events };
      });
      // A fresh session would orphan background work still running on the native thread.
      const hasPendingWork = (thread: OrchestrationV2ProviderThread) =>
        session.hasPendingBackgroundWorkForThread?.(thread, { includeSubagents: true }) ??
        session.hasPendingBackgroundWork ??
        Effect.succeed(false);
      const markNativeThreadLost = Effect.fn("ProviderTurnStartService.markNativeThreadLost")(
        function* (status: "starting" | "running") {
          const updatedAt = yield* DateTime.now;
          return yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: status,
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "provider-thread.updated",
                threadId: projection.thread.id,
                runId: run.id,
                nodeId: rootNode.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: updatedAt,
                payload: { ...providerThread, status: "error", updatedAt },
              },
            ],
          });
        },
      );

      const loadedProviderThread = yield* Effect.gen(function* () {
        if (nativeForkTransfer !== undefined) {
          const sourceRunId = nativeForkTransfer.sourcePoint.runId;
          const sourceProjection = yield* projectionStore.getThreadRecords(
            nativeForkTransfer.sourceThreadId,
            ["runs", "providerThreads", "attempts", "providerTurns"],
            sourceRunId === undefined
              ? { runIds: [], providerThreadIds: [], attemptIds: [], providerTurnIds: [] }
              : { forkSource: { point: { type: "run", runId: sourceRunId }, withLaterWork: true } },
          );
          const sourceRun = sourceProjection.runs.find((candidate) => candidate.id === sourceRunId);
          const sourceProviderThread = sourceProjection.providerThreads.find(
            (candidate) => candidate.id === sourceRun?.providerThreadId,
          );
          const sourceAttempt = sourceProjection.attempts.find(
            (candidate) => candidate.id === sourceRun?.activeAttemptId,
          );
          const sourceProviderTurn =
            latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceAttempt?.id) ??
            sourceProjection.providerTurns.find(
              (candidate) => candidate.id === sourceAttempt?.providerTurnId,
            );
          if (sourceRun === undefined || sourceProviderThread === undefined) {
            return yield* new ProviderTurnStartError({
              runId,
              cause: `Native fork transfer ${nativeForkTransfer.id} has no source provider execution.`,
            });
          }
          const sourceMessage = (yield* projectionStore.getThreadRecords(
            nativeForkTransfer.sourceThreadId,
            ["messages"],
            { messageIds: [sourceRun.userMessageId] },
          )).messages.find((message) => message.id === sourceRun.userMessageId);
          const sourceBusy = sourceProjection.runs.some(
            (candidate) => candidate.ordinal > sourceRun.ordinal && isActiveRun(candidate),
          );
          const canForkBusyCompactTurn =
            sourceProviderThread.driver === "claudeAgent" &&
            sourceRun.status === "completed" &&
            sourceProviderTurn !== undefined &&
            sourceMessage !== undefined &&
            isCompactionCommandMessage(sourceMessage);
          let nativeForkFailed = false;
          if (!sourceBusy || canForkBusyCompactTurn) {
            const forked = yield* Effect.result(
              session.forkThread({
                sourceProviderThread,
                sourceRunHasAssistantMessage: projectionStore
                  .getThreadRecords(nativeForkTransfer.sourceThreadId, ["messages"], {
                    messageRunIds: [sourceRun.id],
                    messageRoles: ["assistant"],
                  })
                  .pipe(
                    Effect.map(({ messages }) => messages.length > 0),
                    Effect.orElseSucceed(() => true),
                  ),
                sourceProviderTurns: sourceProjection.providerTurns,
                targetThreadId: projection.thread.id,
                modelSelection: runSelection,
                runtimePolicy: resolvedRuntimePolicy,
                ...(sourceProviderTurn === undefined
                  ? {}
                  : { providerTurnId: sourceProviderTurn.id }),
                ...(sourceMessage === undefined ? {} : { message: sourceMessage }),
              }),
            );
            if (forked._tag === "Success") return forked.success;
            if (input.willRetry === true) return yield* forked.failure;
            if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
            nativeForkFailed = true;
          }
          const history = yield* ContextHandoffService.readForkHistoryItems(
            projectionStore,
            sourceRun,
            projection.thread,
          );
          const createdAt = yield* DateTime.now;
          const handoff = yield* contextHandoffService.prepareProviderHandoff({
            threadId: projection.thread.id,
            targetRunId: run.id,
            transferId: nativeForkTransfer.id,
            fromProviderThreadIds: [sourceProviderThread.id],
            toProviderThreadId: providerThread.id,
            fromProviderInstanceId: sourceRun.providerInstanceId,
            toProviderInstanceId: run.providerInstanceId,
            coveredRunOrdinals: ContextHandoffService.visibleDeltaRunOrdinals(
              history,
              history.items,
            ),
            strategy: "full_thread_summary",
            items: history.items,
            runs: history.runs,
            createdAt,
          });
          const loaded = yield* loadFromProvider(
            session.ensureThread({
              threadId: projection.thread.id,
              title: projection.thread.title,
              modelSelection: runSelection,
              runtimePolicy: resolvedRuntimePolicy,
              providerSessionId,
              existingProviderThread: nativeForkFailed
                ? { ...providerThread, nativeThreadRef: null, forkedFrom: null }
                : { ...providerThread, forkedFrom: null },
              ...(nativeForkFailed ? { forceNewNativeThread: true } : {}),
            }),
          );
          if (loaded === undefined) return undefined;
          portableForkFallback = handoff;
          effectiveHandoffs = [handoff, ...effectiveHandoffs];
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-handoff.updated",
                threadId: projection.thread.id,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: createdAt,
                payload: handoff,
              },
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-transfer.updated",
                threadId: projection.thread.id,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: createdAt,
                payload: {
                  ...nativeForkTransfer,
                  targetProviderInstanceId: run.providerInstanceId,
                  status: "resolved_portable",
                  resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
                  error: null,
                  updatedAt: createdAt,
                },
              },
            ],
          });
          return loaded;
        }
        if (providerThread.nativeThreadRef === null) {
          // Pass the stored provider row for adoption; adapter-minted duplicates make activeProviderThreadId flap.
          return yield* loadFromProvider(
            session.ensureThread({
              threadId: projection.thread.id,
              title: projection.thread.title,
              modelSelection: runSelection,
              runtimePolicy: resolvedRuntimePolicy,
              providerSessionId,
              existingProviderThread: providerThread,
            }),
          );
        }
        const uncertainDelivery = projection.contextHandoffs.some(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
            handoff.delivery?.status === "pending",
        );
        const previousCodexRun =
          session.driver === "codex"
            ? latestExecutedRun(
                projection.runs.filter(
                  (candidate) =>
                    candidate.id !== run.id && candidate.providerThreadId === providerThread.id,
                ),
              )
            : null;
        const incompatibleCodexHistory =
          previousCodexRun?.status === "failed" &&
          latestRootProviderFailure(
            previousCodexRun,
            (yield* projectionStore.getThreadRecords(input.threadId, ["turnItems"], {
              turnItemTypes: ["error"],
              turnItemRunIds: [previousCodexRun.id],
            })).turnItems,
          )?.code === "subscription_sharing_unsupported_capability";
        const readRejectedHistory = Effect.gen(function* () {
          if (session.driver !== "codex") return false;
          const previous = projection.runs.findLast(
            (source) =>
              source.providerThreadId === providerThread.id &&
              source.ordinal < run.ordinal &&
              source.activeAttemptId !== null &&
              deliveredAttemptIds.has(source.activeAttemptId),
          );
          if (
            previous === undefined ||
            (previous.status !== "failed" &&
              previous.status !== "interrupted" &&
              previous.status !== "cancelled")
          )
            return false;
          const previousAttempt = projection.attempts.find(
            (source) => source.id === previous.activeAttemptId,
          );
          if (previousAttempt === undefined) return false;
          if (previousAttempt.nativeThreadId !== undefined) {
            if (previousAttempt.nativeThreadId !== providerThread.nativeThreadRef?.nativeId)
              return false;
          } else if (
            projection.contextHandoffs.some(
              (handoff) =>
                handoff.toProviderThreadId === providerThread.id &&
                handoff.strategy === "full_thread_summary" &&
                handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
                handoff.coveredRunOrdinals.to >= previous.ordinal,
            )
          )
            return false;
          // The native resume RPC can succeed while persisted input still rejects every turn.
          return (yield* projectionStore.getNodeErrorItems(
            input.threadId,
            previous.id,
            previous.rootNodeId,
          )).some(
            (item) =>
              item.failure.code === "invalid_encrypted_content" ||
              classifyCodexManagedError(item.failure.message)?.code ===
                "invalid_encrypted_content" ||
              isCodexRejectedAudioInput(item.failure),
          );
        });
        const rejectedHistory = yield* readRejectedHistory;
        const failForPendingWork = loadFromProvider(
          Effect.fail(
            new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId: projection.thread.id,
              providerThreadId: providerThread.id,
              runId,
              cause: new ContextHandoffBackgroundWorkError(),
            }),
          ),
        );
        if (rejectedHistory && (yield* hasPendingWork(providerThread))) {
          return yield* failForPendingWork;
        }
        // A provider that cannot truncate rolls back into a fresh native session holding none of the kept turns.
        const nativeSessionLacksKeptTurns =
          rewoundHandoff === undefined &&
          session.providerSession?.capabilities?.checkpointing?.providerCanRollbackConversation !==
            true &&
          nativeSessionMissesKeptTurns(projection, providerThread, run);
        // The rollback already opened that fresh session; until something reaches it, it can take the recovery handoff.
        const nativeSessionUnprompted =
          nativeSessionLacksKeptTurns &&
          !(projection.attempts ?? []).some(
            (source) => source.nativeThreadId === providerThread.nativeThreadRef?.nativeId,
          ) &&
          !(projection.contextHandoffs ?? []).some(
            (handoff) =>
              handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId,
          );
        // The failed start that this run retries can leave the thread loaded, and then no load
        // tells the provider which run its restart load is for.
        if (
          run.restartContinuationOfRunId !== undefined &&
          session.retryRestartLoad !== undefined
        ) {
          yield* session.retryRestartLoad({
            providerThread,
            runId: run.restartContinuationOfRunId,
            retryRunId: run.id,
          });
        }
        const resumed = yield* Effect.result(
          uncertainDelivery ||
            (nativeSessionLacksKeptTurns && !nativeSessionUnprompted) ||
            incompatibleCodexHistory ||
            rejectedHistory ||
            providerThread.status === "error"
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: session.driver,
                  threadId: projection.thread.id,
                  providerThreadId: providerThread.id,
                  runId,
                  cause: incompatibleCodexHistory
                    ? "ChatGPT sharing rejected the native conversation history"
                    : rejectedHistory
                      ? "Rejected native history"
                      : "Uncertain native history injection",
                }),
              )
            : session.resumeThread({
                ...(run.restartContinuationOfRunId === undefined
                  ? {}
                  : { restartContinuationRunId: run.id }),
                providerThread,
                threadId: projection.thread.id,
                modelSelection: runSelection,
                runtimePolicy: resolvedRuntimePolicy,
              }),
        );
        if (resumed._tag === "Success" && nativeSessionLacksKeptTurns) {
          const {
            handoff,
            turnItem: handoffTurnItem,
            events: recoveryEventList,
          } = yield* recoveryRecords();
          const recoveryWrite = yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: "starting",
            events: [
              ...recoveryEventList,
              ...(handoffTurnItem === undefined
                ? []
                : [
                    {
                      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                      type: "turn-item.updated" as const,
                      threadId: projection.thread.id,
                      runId: run.id,
                      nodeId: rootNode.id,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: handoffTurnItem.updatedAt,
                      payload: handoffTurnItem,
                    },
                  ]),
            ],
          });
          if (!recoveryWrite.committed) return undefined;
          effectiveHandoffs = withRecoveryHandoff(handoff);
          resumeFellBack = true;
          return resumed.success;
        }
        if (resumed._tag === "Success") {
          const context = handoffContextForThread(resumed.success);
          context.budget = yield* Effect.cached(context.budget);
          resumedHandoffContext = context;
          resumedRetryHandoff = yield* prepareRetryHandoff(context);
          const fits = yield* deliverContextHandoffs({
            handoffs: [...handoffs, ...resumedRetryHandoff.handoffs],
            providerThread: { ...resumed.success, id: providerThread.id },
            budget: context.budget,
            deferInline: slashCommand,
            alreadyDeliveredItemIds: context.deliveredItemIds,
            persist: () => Effect.void,
          }).pipe(
            Effect.as(true),
            Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
          );
          if (fits) return resumed.success;
          const freshThread = { ...resumed.success, nativeThreadRef: null };
          const freshContext = handoffContextForThread(freshThread);
          const handoff = rewoundHandoff ?? (yield* recoveryHandoff)?.handoff;
          const fitsFresh = yield* deliverContextHandoffs({
            handoffs: withRecoveryHandoff(handoff),
            providerThread: freshThread,
            budget: freshContext.budget,
            alreadyDeliveredItemIds: freshContext.deliveredItemIds,
            persist: () => Effect.void,
          }).pipe(
            Effect.as(true),
            Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
          );
          if (!fitsFresh) return resumed.success;
          if (yield* hasPendingWork(resumed.success)) return yield* failForPendingWork;
        }
        resumedHandoffContext = undefined;
        resumedRetryHandoff = { handoffs: [], attachments: [] };
        if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
        // Another client is still writing to the native thread, the provider may have resumed it
        // without answering, or it is an import with nothing to carry over. A fresh session would
        // split the conversation.
        if (
          resumed._tag === "Failure" &&
          (requireExistingSession || outcomeUnknown(resumed.failure))
        ) {
          return yield* loadFromProvider(Effect.fail(resumed.failure));
        }

        yield* Effect.logWarning("Recovering provider context in a fresh native session", {
          driver: session.driver,
          providerThreadId: providerThread.id,
          runId,
          reason: incompatibleCodexHistory
            ? "unsupported_chatgpt_history"
            : rejectedHistory
              ? "rejected_native_history"
              : uncertainDelivery
                ? "uncertain_history_delivery"
                : resumed._tag === "Success"
                  ? "handoff_budget_exhausted"
                  : "resume_failed",
          errorTag: resumed._tag === "Failure" ? resumed.failure._tag : "ContextHandoffBudgetError",
        });
        if (resumed._tag === "Failure" && nativeSessionLoadFailed(resumed.failure)) {
          if (!(yield* markNativeThreadLost("starting")).committed) return undefined;
        }
        const replacement = yield* loadFromProvider(
          session.ensureThread({
            threadId: projection.thread.id,
            title: projection.thread.title,
            modelSelection: runSelection,
            runtimePolicy: resolvedRuntimePolicy,
            providerSessionId,
            // Clear the native ref to force a fresh session while preserving row identity.
            existingProviderThread: { ...providerThread, nativeThreadRef: null },
            forceNewNativeThread: true,
          }),
        );
        if (replacement === undefined) return undefined;
        const { handoff, turnItem, events } = yield* recoveryRecords();
        effectiveHandoffs = withRecoveryHandoff(handoff);
        resumeFellBack = true;
        yield* eventSink.write({
          events: [
            ...events,
            ...(turnItem === undefined
              ? []
              : [
                  {
                    id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                    type: "turn-item.updated" as const,
                    threadId: projection.thread.id,
                    runId: run.id,
                    nodeId: rootNode.id,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: turnItem.updatedAt,
                    payload: turnItem,
                  },
                ]),
          ],
        });
        return replacement;
      });
      if (loadedProviderThread === undefined) return;
      if (!(yield* isCurrentAttemptInStatus("starting"))) {
        return;
      }
      const now = yield* DateTime.now;
      const handoffContext = resumedHandoffContext ?? handoffContextForThread(loadedProviderThread);
      const { sameNativeThread, handoffUsage, deliveredItemIds, acceptedAttempts, budget } =
        handoffContext;
      const retryHandoff = resumedRetryHandoff ?? (yield* prepareRetryHandoff(handoffContext));
      const deliveryRuns = effectiveHandoffs.length === 0 ? [] : yield* handoffRuns;
      const unansweredRunIds = new Set(
        effectiveHandoffs.flatMap((handoff) => {
          if (
            handoff.threadId !== projection.thread.id ||
            handoff.toProviderThreadId !== providerThread.id
          )
            return [];
          const covered = deliveryRuns.filter(
            (source) =>
              source.ordinal >= handoff.coveredRunOrdinals.from &&
              source.ordinal <= handoff.coveredRunOrdinals.to &&
              source.ordinal < run.ordinal &&
              source.providerThreadId !== null &&
              (source.providerThreadId === providerThread.id ||
                handoff.fromProviderThreadIds.includes(source.providerThreadId)),
          );
          const coveredIds = new Set(covered.map((source) => source.id));
          const lastAnswered = Math.max(
            0,
            ...deliveryRuns
              .filter(
                (source) =>
                  source.ordinal < run.ordinal &&
                  source.status === "completed" &&
                  !slashCommandMessageIds.has(source.userMessageId) &&
                  (source.providerThreadId === providerThread.id || coveredIds.has(source.id)),
              )
              .map((source) => source.ordinal),
          );
          return covered
            .filter(
              (source) =>
                source.providerThreadId !== providerThread.id &&
                (source.status === "failed" || source.status === "interrupted") &&
                source.ordinal > lastAnswered,
            )
            .map((source) => source.id);
        }),
      );
      const handedOffAttachments =
        unansweredRunIds.size === 0
          ? []
          : (yield* projectionStore.getProviderSwitchHistory(input.threadId, [...unansweredRunIds]))
              .flatMap((item) => ("skipped" in item ? [] : [item]))
              .filter(
                (item) =>
                  "type" in item &&
                  item.type === "user_message" &&
                  item.runId !== null &&
                  unansweredRunIds.has(item.runId),
              )
              .flatMap((item) =>
                "type" in item && item.type === "user_message" ? item.attachments : [],
              );
      const pendingAttachments = (retry: typeof retryHandoff) =>
        [...retry.attachments, ...handedOffAttachments].filter(
          (attachment, index, all) =>
            all.findIndex((other) => other.id === attachment.id) === index,
        );
      const runningProviderThread: OrchestrationV2ProviderThread = {
        ...loadedProviderThread,
        contextUsage: handoffUsage,
        id: providerThread.id,
        driver: session.driver,
        providerInstanceId: run.providerInstanceId,
        providerSessionId,
        appThreadId: projection.thread.id,
        ownerNodeId: providerThread.ownerNodeId,
        firstRunOrdinal: providerThread.firstRunOrdinal ?? run.ordinal,
        lastRunOrdinal: run.ordinal,
        handoffIds:
          portableForkFallback === undefined
            ? providerThread.handoffIds
            : [...providerThread.handoffIds, portableForkFallback.id],
        forkedFrom: portableForkFallback === undefined ? providerThread.forkedFrom : null,
        status: "active",
        createdAt: providerThread.createdAt,
        updatedAt: now,
      };
      const runningRun: OrchestrationV2Run = {
        ...run,
        ...(rewoundHandoff === undefined ? {} : { contextHandoffId: rewoundHandoff.id }),
        status: "running",
        startedAt: now,
      };
      const runningAttempt: OrchestrationV2RunAttempt = {
        ...attempt,
        ...(runningProviderThread.nativeThreadRef?.nativeId == null
          ? {}
          : { nativeThreadId: runningProviderThread.nativeThreadRef.nativeId }),
        status: "running",
        startedAt: now,
        startedModes: {
          runtimeMode: projection.thread.runtimeMode,
          interactionMode: projection.thread.interactionMode,
        },
      };
      const runningRootNode: OrchestrationV2ExecutionNode = {
        ...rootNode,
        status: "running",
        startedAt: now,
      };
      const events: Array<OrchestrationV2DomainEvent> = [
        {
          id: yield* idAllocator.allocate.event({
            threadId: projection.thread.id,
            providerSessionId,
          }),
          type: "provider-session.updated",
          threadId: projection.thread.id,
          driver: session.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: session.providerSession,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "provider-thread.updated",
          threadId: projection.thread.id,
          driver: session.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningProviderThread,
        },
        ...(nativeForkTransfer === undefined ||
        portableForkFallback !== undefined ||
        runningProviderThread.nativeThreadRef === null
          ? []
          : [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-transfer.updated" as const,
                threadId: projection.thread.id,
                runId: run.id,
                driver: session.driver,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...nativeForkTransfer,
                  targetProviderInstanceId: run.providerInstanceId,
                  targetRunId: run.id,
                  status: "consumed" as const,
                  resolution: {
                    strategy: "native_fork" as const,
                    providerThreadRef: runningProviderThread.nativeThreadRef,
                  },
                  error: null,
                  updatedAt: now,
                  consumedAt: now,
                },
              },
            ]),
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "run.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningRun,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "run-attempt.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningAttempt,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "node.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningRootNode,
        },
      ];
      if (rewoundHandoff !== undefined) {
        const prior = yield* projectionStore.getTurnItem({
          threadId,
          itemId: idAllocator.derive.runSignalTurnItem({
            runId: rewoundHandoff.targetRunId,
            signal: `context-handoff:${rewoundHandoff.id}`,
          }),
        });
        if (prior?.type === "handoff") {
          const prompt = projection.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === message.id,
          );
          const items: OrchestrationV2TurnItem[] = [
            {
              ...prior,
              runId,
              nodeId: rootNode.id,
              providerThreadId: providerThread.id,
              toProviderThreadId: providerThread.id,
              toModel: runSelection.model,
              ordinal: yield* turnItemPositions.allocate({
                threadId,
                turnItemId: prior.id,
                runId,
                runOrdinal: run.ordinal,
                moveToRun: true,
                placement: "run_start",
              }),
              updatedAt: now,
            },
          ];
          if (prompt?.type === "user_message" && prompt.modelSwitch !== undefined) {
            const { modelSwitch: _shownByHandoff, ...userItem } = prompt;
            items.push(userItem);
          }
          for (const item of items) {
            events.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "turn-item.updated",
              threadId,
              runId,
              occurredAt: now,
              providerInstanceId: run.providerInstanceId,
              payload: item,
            });
          }
        }
      }
      const runningWrite = yield* eventSink.writeIfRunCurrent({
        threadId: projection.thread.id,
        runId: run.id,
        activeAttemptId: attempt.id,
        expectedStatus: "starting",
        loadedFromBackgroundTasks: providerThread.pendingBackgroundTasks ?? [],
        events,
      });
      if (!runningWrite.committed) {
        return;
      }
      // The write merged in what an older run stored since this run read the thread.
      const [pendingBackgroundTasks] = runningWrite.storedEvents.flatMap(({ event }) =>
        event.type === "provider-thread.updated" ? [event.payload.pendingBackgroundTasks] : [],
      );
      // Delegated (app_owned) children run their own runs; getTurnStartContext selects only routable provider-native routes.
      const { routableSubagents } = projection;
      const persistHandoff = Effect.fn("ProviderTurnStartService.persist")(function* (
        handoff: OrchestrationV2ContextHandoff,
        firstWrite = false,
      ) {
        const updatedAt = yield* DateTime.now;
        const { history: _history, ...record } = handoff;
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({
                threadId: projection.thread.id,
              }),
              type: "context-handoff.updated",
              threadId: projection.thread.id,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: updatedAt,
              payload: firstWrite
                ? { ...handoff, updatedAt }
                : { ...record, summaryText: "", bodyOmitted: true, updatedAt },
            },
          ],
        });
      });
      let inlineDeliveredHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff> = [];
      let promptDroppedOnTerminal = false;
      const inlineDeliveryLock = yield* Semaphore.make(1);
      let deliveryTarget = {
        providerThread: runningProviderThread,
        budget,
        deliveredItemIds,
        retryHandoff,
      };
      const sideChatHandoffForThread = (targetThread: OrchestrationV2ProviderThread) => {
        if (sideChatHandoff !== undefined) return sideChatHandoff;
        if (run.freshContext === true || contextBoundary > 0) return undefined;
        const hasFullSummary = effectiveHandoffs.some(
          (handoff) => handoff.strategy === "full_thread_summary",
        );
        // Native IDs are only unique within one provider thread.
        const deliveredToTarget = (handoff: OrchestrationV2ContextHandoff) =>
          handoff.toProviderThreadId === targetThread.id &&
          handoff.delivery !== undefined &&
          handoff.delivery.nativeThreadId === targetThread.nativeThreadRef?.nativeId;
        return activeSideChatHandoffs.find(
          (handoff) =>
            (hasFullSummary || isForkHistoryOfRewoundRun(handoff)) && !deliveredToTarget(handoff),
        );
      };
      const startWithHandoffs = Effect.fn("ProviderTurnStartService.startWithHandoffs")(
        function* (turnInput: Parameters<typeof session.startTurn>[0], compact = false) {
          const { providerThread: targetThread, retryHandoff } = deliveryTarget;
          const retryHandoffIds = new Set(retryHandoff.handoffs.map((handoff) => handoff.id));
          // Delivery is what first stores a retry handoff; every other one is already stored.
          const unstoredHandoffIds = new Set(retryHandoffIds);
          const delivery = yield* deliverContextHandoffs({
            handoffs: [...effectiveHandoffs, ...retryHandoff.handoffs],
            deferInline: compact || slashCommand,
            providerThread: targetThread,
            runId: run.id,
            budget: deliveryTarget.budget,
            alreadyDeliveredItemIds: deliveryTarget.deliveredItemIds,

            ...(session.injectHistory === undefined
              ? {}
              : {
                  inject: (history: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
                    session.injectHistory!({
                      providerThread: targetThread,
                      ...history,
                    }),
                }),
            persist: (handoff) =>
              persistHandoff(handoff, unstoredHandoffIds.has(handoff.id)).pipe(
                Effect.tap(() => Effect.sync(() => unstoredHandoffIds.delete(handoff.id))),
              ),
          });
          if (!(yield* isCurrentAttemptInStatus("running"))) return;
          const start = compact ? session.compactThread! : session.startTurn;
          const activeSideChatHandoff = sideChatHandoffForThread(targetThread);
          const pendingSideChatHandoff =
            activeSideChatHandoff === undefined
              ? undefined
              : {
                  ...Struct.omit(activeSideChatHandoff, ["delivery"]),
                  targetRunId: run.id,
                  toProviderThreadId: targetThread.id,
                };
          // A handoff an earlier session took goes back to pending until this session takes it.
          const redeliveredSideChatHandoff =
            activeSideChatHandoff?.delivery === undefined ? undefined : pendingSideChatHandoff;
          const deferSideChatContext =
            activeSideChatHandoff !== undefined && (compact || slashCommand);
          // Like history, the side chat context waits for a turn that sends a prompt.
          const sideChatContext =
            activeSideChatHandoff === undefined || deferSideChatContext
              ? ""
              : activeSideChatHandoff.summaryText;
          // Record inline handoffs before startTurn so an immediate dropped terminal can restore them.
          inlineDeliveredHandoffs = [
            ...delivery.inlineHandoffs.map((handoff) =>
              retryHandoffIds.has(handoff.id)
                ? { ...handoff, status: "superseded" as const }
                : handoff,
            ),
            ...(pendingSideChatHandoff === undefined ? [] : [pendingSideChatHandoff]),
          ];
          const context = [delivery.context, sideChatContext, turnContext]
            .filter((part) => part !== "")
            .join("\n\n");
          const { restartContinuationOfRunId: _resumedRunId, ...promptedInput } = turnInput;
          const missedAttachments =
            compact || slashCommand
              ? []
              : pendingAttachments(retryHandoff).filter(
                  (missed) =>
                    !turnInput.message.attachments.some((current) => current.id === missed.id),
                );
          let offerRecorded = false;
          const onPromptOffer = Effect.suspend(() => {
            // An adapter can send the same prompt again, also after its delivery was recorded.
            if (offerRecorded) return Effect.void;
            return inlineDeliveryLock.withPermits(1)(
              Effect.suspend(() => (promptDroppedOnTerminal ? Effect.void : delivery.offered)).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    offerRecorded = true;
                  }),
                ),
                // Sent without this mark, a lost acceptance would send the history twice.
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver: session.driver,
                      threadId: projection.thread.id,
                      providerThreadId: targetThread.id,
                      runId: run.id,
                      cause,
                      refusedBeforePrompt: true,
                    }),
                ),
              ),
            );
          });
          const promptText = slashCommand ? userText : withInlineContext(context, userText);
          yield* start({
            ...(noteContinuation || missedAttachments.length > 0 ? promptedInput : turnInput),
            message: {
              ...turnInput.message,
              text: promptText,
              attachments: [...missedAttachments, ...turnInput.message.attachments],
            },
            ...(promptText.length === userText.length
              ? {}
              : { inlineContextLength: promptText.length - userText.length }),
            ...(delivery.inlineHandoffs.length === 0 ? {} : { onPromptOffer }),
          }).pipe(
            // Clear pending handoff markers for refused prompts so the next turn retains the native session.
            Effect.tapError((error) =>
              refusedBeforePrompt(error) || nativeSessionLoadFailed(error)
                ? Effect.all(
                    [
                      delivery.unsent,
                      ...(redeliveredSideChatHandoff === undefined
                        ? []
                        : [persistHandoff(redeliveredSideChatHandoff)]),
                    ],
                    { discard: true },
                  ).pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning("Failed to restore unsent context handoffs", {
                        runId: run.id,
                      }),
                    ),
                  )
                : Effect.void,
            ),
          );
          // Serialize acceptance writes against dropped-terminal restoration so neither overwrites the other.
          yield* inlineDeliveryLock.withPermits(1)(
            Effect.gen(function* () {
              if (promptDroppedOnTerminal) return;
              // After provider acceptance, failed delivery bookkeeping must not stop live ingestion.
              const nativeThreadId = targetThread.nativeThreadRef?.nativeId;
              yield* Effect.forEach(
                [
                  delivery.delivered,
                  ...(deferSideChatContext && redeliveredSideChatHandoff !== undefined
                    ? [persistHandoff(redeliveredSideChatHandoff)]
                    : sideChatContext === "" ||
                        activeSideChatHandoff === undefined ||
                        nativeThreadId == null
                      ? []
                      : [
                          persistHandoff({
                            ...activeSideChatHandoff,
                            toProviderThreadId: targetThread.id,
                            delivery: {
                              nativeThreadId,
                              status: "inline" as const,
                              runId: run.id,
                              itemIds: [],
                            },
                          }),
                        ]),
                ],
                (record) =>
                  record.pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning("Failed to record accepted context handoff delivery", {
                        runId: run.id,
                        deliveryStatus: "pending",
                      }),
                    ),
                  ),
                { discard: true },
              );
            }),
          );
        },
        Effect.mapError((cause) =>
          cause._tag === "ProviderAdapterTurnStartError"
            ? cause
            : new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: session.driver,
                threadId: projection.thread.id,
                providerThreadId: providerThread.id,
                runId: run.id,
                cause,
              }),
        ),
      );
      // The start, not the resume, found the native session gone (resume was skipped for a loaded
      // thread), and nothing was prompted. Recover as a failed resume does, within this run.
      const recoverLostNativeSession = Effect.fn(
        "ProviderTurnStartService.recoverLostNativeSession",
      )(
        function* (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          error: ProviderAdapter.ProviderAdapterV2Error,
        ) {
          if (
            resumeFellBack ||
            requireExistingSession ||
            !nativeSessionLoadFailed(error) ||
            outcomeUnknown(error) ||
            !(yield* isCurrentAttemptInStatus("running")) ||
            (yield* hasPendingWork(runningProviderThread))
          )
            return undefined;
          yield* Effect.logWarning("Recovering provider context in a fresh native session", {
            driver: session.driver,
            providerThreadId: providerThread.id,
            runId,
            reason: "native_session_lost_on_start",
            errorTag: error._tag,
          });
          if (!(yield* markNativeThreadLost("running")).committed) return undefined;
          const replacement = yield* session.ensureThread({
            threadId: projection.thread.id,
            title: projection.thread.title,
            modelSelection: runSelection,
            runtimePolicy: resolvedRuntimePolicy,
            providerSessionId,
            existingProviderThread: { ...providerThread, nativeThreadRef: null },
            forceNewNativeThread: true,
          });
          if (
            replacement.nativeThreadRef?.nativeId == null ||
            replacement.nativeThreadRef.nativeId === runningProviderThread.nativeThreadRef?.nativeId
          )
            return undefined;
          const freshContext = handoffContextForThread(replacement);
          const { nativeMetadata: _lostMetadata, ...running } = turnInput.providerThread;
          const recoveredThread: OrchestrationV2ProviderThread = {
            ...running,
            ...(replacement.nativeMetadata === undefined
              ? {}
              : { nativeMetadata: replacement.nativeMetadata }),
            nativeThreadRef: replacement.nativeThreadRef,
            nativeConversationHeadRef: replacement.nativeConversationHeadRef,
            contextUsage: freshContext.handoffUsage,
            updatedAt: yield* DateTime.now,
          };
          const { handoff, turnItem, events: recoveryEventList } = yield* recoveryRecords();
          const recoveryWrite = yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: "running",
            events: [
              ...recoveryEventList,
              ...(yield* Effect.forEach(
                [
                  ...(turnItem === undefined
                    ? []
                    : [{ type: "turn-item.updated" as const, payload: turnItem }]),
                  { type: "provider-thread.updated" as const, payload: recoveredThread },
                  {
                    type: "run-attempt.updated" as const,
                    payload: {
                      ...runningAttempt,
                      nativeThreadId: replacement.nativeThreadRef.nativeId,
                    },
                  },
                ],
                (event) =>
                  Effect.map(
                    idAllocator.allocate.event({ threadId: projection.thread.id }),
                    (id): OrchestrationV2DomainEvent => ({
                      id,
                      threadId: projection.thread.id,
                      runId: run.id,
                      nodeId: rootNode.id,
                      driver: session.driver,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: recoveredThread.updatedAt,
                      ...event,
                    }),
                  ),
              )),
            ],
          });
          if (!recoveryWrite.committed) return undefined;
          resumeFellBack = true;
          effectiveHandoffs = withRecoveryHandoff(handoff);
          deliveryTarget = {
            providerThread: recoveredThread,
            budget: freshContext.budget,
            deliveredItemIds: freshContext.deliveredItemIds,
            retryHandoff: yield* prepareRetryHandoff(freshContext),
          };
          yield* startWithHandoffs({ ...turnInput, providerThread: recoveredThread });
          return recoveredThread;
        },
        Effect.mapError((cause) =>
          cause._tag === "ProviderAdapterTurnStartError"
            ? cause
            : new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: session.driver,
                threadId: projection.thread.id,
                providerThreadId: providerThread.id,
                runId: run.id,
                cause,
              }),
        ),
      );
      const deliverySession =
        effectiveHandoffs.length === 0 &&
        retryHandoff.handoffs.length === 0 &&
        pendingAttachments(retryHandoff).length === 0 &&
        sideChatHandoffForThread(providerThread) === undefined &&
        turnContext === "" &&
        !noteContinuation
          ? session
          : makeDeliverySession(session, startWithHandoffs);
      const sourceOrdinalWithinScope = yield* findBaselineSourceOrdinal(
        projection.runs,
        run,
        (messageId) =>
          projectionStore
            .getTurnItem({
              threadId: input.threadId,
              itemId: idAllocator.derive.userTurnItem({ messageId }),
            })
            .pipe(Effect.orElseSucceed(() => null)),
        (checkpointId) =>
          projectionStore
            .getThreadRecords(input.threadId, ["checkpoints"], { checkpointIds: [checkpointId] })
            .pipe(Effect.orElseSucceed(() => ({ checkpoints: [] }))),
      );
      const turnModelSelection =
        message.createdBy === "agent" &&
        message.creationSource === "provider" &&
        projection.thread.modelSelection.instanceId === runSelection.instanceId
          ? canonicalSelection(projection.thread.modelSelection)
          : runSelection;
      return runExecution.startRootRun({
        commandId: CommandId.make(`command:effect:provider-turn.start:${run.id}`),
        appThread: projection.thread,
        providerSessionId,
        session: deliverySession,
        run: runningRun,
        rootNode: runningRootNode,
        checkpointScope,
        holdForTurnStart: (effect) =>
          providerSessions.holdForTurnStart(
            {
              providerSessionId,
              providerThreadId: runningProviderThread.id,
              runOrdinal: runningRun.ordinal,
            },
            effect,
          ),
        sourceOrdinalWithinScope,
        recoverLostNativeSession,
        providerThread: { ...runningProviderThread, pendingBackgroundTasks },
        attempt: runningAttempt,
        attemptId: attempt.id,
        loadInheritedBackgroundTurnItems: runControls.loadInheritedBackgroundTurnItems,
        ...(!pendingBackgroundTasks?.length
          ? {}
          : {
              loadPendingBackgroundTasks: () =>
                runControls.loadPendingBackgroundTasks(pendingBackgroundTasks),
            }),
        relatedThreadIds: routableSubagents.flatMap((subagent) =>
          subagent.childThreadId === null ? [] : [subagent.childThreadId],
        ),
        relatedProviderThreadIds: routableSubagents.flatMap((subagent) =>
          subagent.providerThreadId === null ? [] : [subagent.providerThreadId],
        ),
        providerTurnOrdinal:
          Math.max(
            0,
            ...projection.providerTurns
              .filter((turn) => turn.providerThreadId === providerThread.id)
              .map((turn) => turn.ordinal),
          ) + 1,
        nativeThreadHasTurns:
          acceptedAttempts.some(
            (source) =>
              source.nativeThreadId !== undefined &&
              source.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId,
          ) ||
          (acceptedAttempts.length > 0 &&
            sameNativeThread &&
            !acceptedAttempts.some((source) => source.nativeThreadId !== undefined)),
        readLatestProviderTurnOrdinal: runControls.readLatestProviderTurnOrdinal,
        shouldStartProviderTurn: runControls.shouldStartProviderTurn,
        shouldFinalizeRun: runControls.shouldFinalizeRun,
        hasUnpairedRunInterruptRequest: runControls.hasUnpairedRunInterruptRequest,
        loadRunInterruptReason: runControls.loadRunInterruptReason,
        loadWorktreeHandoffTool: runControls.loadWorktreeHandoffTool,
        loadDroppedInlineHandoffs: () =>
          inlineDeliveryLock.withPermits(1)(
            Effect.sync(() => {
              promptDroppedOnTerminal = true;
              return inlineDeliveredHandoffs;
            }),
          ),
        loadUnsettledWork: runControls.loadUnsettledWork,
        message: {
          messageId: message.id,
          text: userText,
          attachments: promptAttachments,
          ...(carriedSteerMessageIds.length === 0 ? {} : { carriedSteerMessageIds }),
          createdBy: message.createdBy,
          creationSource: message.creationSource,
          ...(message.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: message.scheduledTaskId }),
          ...(message.senderThreadId === undefined
            ? {}
            : { senderThreadId: message.senderThreadId }),
        },
        modelSelection: turnModelSelection,
        runtimePolicy: resolvedRuntimePolicy,
      });
    });

    const sharedCheckoutRoots = Effect.fn("ProviderTurnStartService.sharedCheckoutRoots")(
      function* (project: Project, policyPaths: ReadonlyArray<string>) {
        const folders = yield* projectFolders({
          workspaceRoot: project.workspaceRoot,
          trackedFolders: project.trackedFolders ?? [],
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
        const paths = new Set([
          project.workspaceRoot,
          ...folders.map((folder) => folder.path),
          ...policyPaths,
        ]);
        const roots = yield* Effect.forEach(
          paths,
          (folder) => {
            const cwd = path.resolve(folder);
            return (
              gitWorkflow.repositoryRoot === undefined
                ? Effect.succeed(null)
                : gitWorkflow.repositoryRoot(cwd)
            ).pipe(
              Effect.orElseSucceed(() => null),
              Effect.map((root) => root ?? cwd),
            );
          },
          { concurrency: 8 },
        );
        return { paths, roots };
      },
    );

    const startWithWorkspaceLease: ProviderTurnStartServiceV2Shape["start"] = Effect.fn(
      "ProviderTurnStartService.start",
    )(
      function* (input) {
        // Storage cleanup removes worktrees under the same lease. Only startup
        // holds it; the provider turn runs after it is released.
        let { thread } = yield* projectionStore.getThreadRecords(input.threadId, []);
        let policyPaths: ReadonlyArray<string> = [];
        const withLease = Effect.gen(function* () {
          const project =
            thread.worktreePath === null
              ? yield* projects
                  .getById(thread.projectId, { includeDeleted: true })
                  .pipe(Effect.map(Option.getOrUndefined))
              : undefined;
          const cwd = thread.worktreePath ?? project?.workspaceRoot;
          const shared = project ? yield* sharedCheckoutRoots(project, policyPaths) : undefined;
          const startAttempt = start(input, shared?.paths);
          const startSettled = Effect.gen(function* () {
            let started = yield* startAttempt;
            while (started === EARLIER_TURN_ENDED || started === CUT_TURN_SETTLED) {
              started = yield* startAttempt;
            }
            return started;
          });
          if (cwd === undefined) return yield* startSettled;
          const resolvedCwd = path.resolve(cwd);
          return yield* withTurnStartReservation(
            fileSystem,
            path,
            resolvedCwd,
            withTurnStartLeases(shared?.roots ?? [resolvedCwd], startSettled),
          );
        });
        let providerTurn = yield* withLease;
        while (
          providerTurn !== undefined &&
          "retryCheckout" in providerTurn &&
          providerTurn.retryCheckout !== undefined
        ) {
          thread = providerTurn.retryCheckout.thread;
          // A policy override can name a cwd outside the project. Lease it on retry, but
          // resolve grants again under the new leases in case a folder was removed.
          policyPaths = providerTurn.retryCheckout.policyPaths;
          providerTurn = yield* withLease;
        }
        if (providerTurn !== undefined) {
          yield* "worktreeSetup" in providerTurn ? providerTurn.worktreeSetup : providerTurn;
        }
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isProviderTurnStartError(cause)
              ? cause
              : new ProviderTurnStartError({ runId: input.runId, cause }),
          ),
        ),
    );
    return ProviderTurnStartServiceV2.of({ start: startWithWorkspaceLease });
  }),
);
