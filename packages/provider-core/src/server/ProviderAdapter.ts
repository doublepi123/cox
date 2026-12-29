// @effect-diagnostics nodeBuiltinImport:off -- reuse keys need a synchronous SHA-256; Crypto.digest is effectful.
import * as NodeCrypto from "node:crypto";

import type {
  OmpControlAction,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2NativeHandoffResult,
  OrchestrationV2OmpControlResult,
  OrchestrationV2NativeSideQuestionAskResult,
  OrchestrationV2NativeSideQuestionCancelResult,
  OrchestrationV2NativeSideQuestionHistoryResult,
  OrchestrationV2OmoHistoryAction,
  OrchestrationV2OmoHistoryResult,
  OrchestrationV2OmoSubagentConsoleResult,
} from "@t3tools/contracts";
import {
  ChatAttachment,
  CheckpointId,
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderSession,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderMcpSignInError,
  PositiveInt,
  ProviderUserInputAnswers,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeMode,
  RuntimeRequestId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type {
  ProviderSelectionTransitionInput,
  ProviderSelectionTransitionPlan,
} from "./selectionTransition.ts";

/** The folders of a multi-folder thread besides `cwd`. Single-folder threads omit it. */
export const ProviderAdapterV2RuntimeWorkspace = Schema.Struct({
  folders: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      isGitRepository: Schema.Boolean,
    }),
  ),
  /** Folder paths outside `cwd`. Adapters grant them as writable roots where the provider can. */
  extraRoots: Schema.Array(Schema.String),
});
export type ProviderAdapterV2RuntimeWorkspace = typeof ProviderAdapterV2RuntimeWorkspace.Type;

export const ProviderAdapterV2RuntimePolicy = Schema.Struct({
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  cwd: Schema.NullOr(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  workspace: Schema.optional(ProviderAdapterV2RuntimeWorkspace),
  /**
   * Variables the workspace adds to the agent's processes, such as `GH_TOKEN` for the GitHub
   * login Settings chose for its repository. Secret until the adapter hands them to a process.
   */
  environment: Schema.optional(Schema.Record(Schema.String, Schema.Redacted(Schema.String))),
});
export type ProviderAdapterV2RuntimePolicy = typeof ProviderAdapterV2RuntimePolicy.Type;

/** The policy's workspace variables as plain values, for a process's environment. */
export function runtimePolicyEnvironment(
  policy: Pick<ProviderAdapterV2RuntimePolicy, "environment"> | null | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(policy?.environment ?? {}).map(([name, value]) => [name, Redacted.value(value)]),
  );
}

const secretDigest = (value: Redacted.Redacted<string>) =>
  NodeCrypto.createHash("sha256").update(Redacted.value(value)).digest("hex");

/** Tells processes started with different workspace variables apart, without holding a secret. */
export function runtimePolicyEnvironmentKey(
  policy: Pick<ProviderAdapterV2RuntimePolicy, "environment"> | null | undefined,
): string {
  return JSON.stringify(
    Object.entries(policy?.environment ?? {})
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [name, secretDigest(value)]),
  );
}

/**
 * Whose variables these are, by `Redacted` label: unchanged when an account's token is renewed.
 * Without a label the account is unknown, so any other value counts as another account.
 */
export function runtimePolicyEnvironmentAccountKey(
  policy: Pick<ProviderAdapterV2RuntimePolicy, "environment"> | null | undefined,
): string {
  return JSON.stringify(
    Object.entries(policy?.environment ?? {})
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [name, value.label ?? secretDigest(value)]),
  );
}

export const ProviderAdapterV2TurnMessage = Schema.Struct({
  messageId: MessageId,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  createdBy: OrchestrationV2ConversationMessage.fields.createdBy,
  creationSource: OrchestrationV2ConversationMessage.fields.creationSource,
  delegatedCompletion: OrchestrationV2ConversationMessage.fields.delegatedCompletion,
  scheduledTaskId: OrchestrationV2ConversationMessage.fields.scheduledTaskId,
  senderThreadId: OrchestrationV2ConversationMessage.fields.senderThreadId,
  /** Pending steers included in this prompt, in delivery order. */
  carriedSteerMessageIds: Schema.optional(Schema.Array(MessageId)),
});
export type ProviderAdapterV2TurnMessage = typeof ProviderAdapterV2TurnMessage.Type;

export const ProviderAdapterV2SessionStatus = Schema.Literals([
  "starting",
  "ready",
  "running",
  "waiting",
  "stopped",
  "error",
]);
export type ProviderAdapterV2SessionStatus = typeof ProviderAdapterV2SessionStatus.Type;

export const ProviderNativeSubagentTranscript = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      kind: Schema.Literals(["assistant", "tool", "error"]),
      text: Schema.String.check(Schema.isMaxLength(48_000)),
      toolName: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
      isError: Schema.optional(Schema.Boolean),
    }),
  ).check(Schema.isMaxLength(200)),
  truncated: Schema.Boolean,
});
export type ProviderNativeSubagentTranscript = typeof ProviderNativeSubagentTranscript.Type;

export const ProviderAdapterV2Event = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("prompt_suggestion.updated"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    runId: RunId,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("app_thread.created"),
    driver: ProviderDriverKind,
    appThread: OrchestrationV2AppThread,
    createOnly: Schema.optional(Schema.Boolean),
    /** The run that shows this child, which takes it in even after its root turn ended. */
    runId: Schema.optional(RunId),
  }),
  Schema.Struct({
    type: Schema.Literal("provider_session.updated"),
    driver: ProviderDriverKind,
    providerSession: OrchestrationV2ProviderSession,
  }),
  Schema.Struct({
    type: Schema.Literal("provider_thread.updated"),
    driver: ProviderDriverKind,
    providerThread: OrchestrationV2ProviderThread,
    sessionScoped: Schema.optional(Schema.Boolean),
    /** Work remaining at this point in the event stream, including native continuations. */
    pendingBackgroundWork: Schema.optional(Schema.Boolean),
    retainedNativeTurnIds: Schema.optional(Schema.Array(Schema.String)),
  }),
  /** The agent changed its model or options itself: a refusal fallback, or leaving plan mode. */
  Schema.Struct({
    type: Schema.Literal("thread_model_selection.updated"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    instanceId: ProviderInstanceId,
    /** Applies only where the thread still holds `from`, so newer user picks win. */
    modelChange: Schema.optional(Schema.Struct({ from: Schema.String, to: Schema.String })),
    changes: Schema.Array(
      Schema.Struct({ id: Schema.String, from: Schema.String, to: Schema.String }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("provider_turn.updated"),
    driver: ProviderDriverKind,
    threadId: Schema.optional(ThreadId),
    providerTurn: OrchestrationV2ProviderTurn,
    /** Questions and approvals the adapter keeps open after this turn ends. */
    retainedRuntimeRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
  }),
  Schema.Struct({
    type: Schema.Literal("node.updated"),
    driver: ProviderDriverKind,
    node: OrchestrationV2ExecutionNode,
  }),
  Schema.Struct({
    type: Schema.Literal("subagent.updated"),
    driver: ProviderDriverKind,
    subagent: OrchestrationV2Subagent,
    nativeChildSessionId: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
    nativeTranscript: Schema.optional(ProviderNativeSubagentTranscript),
    sessionScoped: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("message.updated"),
    driver: ProviderDriverKind,
    message: OrchestrationV2ConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("turn_item.updated"),
    driver: ProviderDriverKind,
    sessionScoped: Schema.optional(Schema.Boolean),
    turnItem: OrchestrationV2TurnItem,
    rateLimited: Schema.optional(Schema.Boolean),
    retryModel: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("steer.updated"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    runId: RunId,
    messageId: MessageId,
    status: Schema.Literals(["pending", "completed", "cancelled"]),
    atPromptStart: Schema.optional(Schema.Literal(true)),
  }),
  // Start before the root terminal; clear only after the final covered projection.
  // Consumer lifetime cannot depend on a producer probe that runs ahead of its queue.
  Schema.Struct({
    type: Schema.Literal("background_work.updated"),
    driver: ProviderDriverKind,
    providerTurnId: ProviderTurnId,
    pending: Schema.Boolean,
  }),
  // The query process exited under a live session before this work reported back.
  Schema.Struct({
    type: Schema.Literal("background_work.lost"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    tasks: Schema.Array(OrchestrationV2PendingBackgroundTask),
  }),
  /** Unpersisted deltas go only to clients showing the row; final output arrives in turn_item.updated. */
  Schema.Struct({
    type: Schema.Literal("command_output.delta"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    itemId: TurnItemId,
    chunk: Schema.String,
    replace: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime_request.updated"),
    driver: ProviderDriverKind,
    threadId: Schema.optional(ThreadId),
    runtimeRequest: OrchestrationV2RuntimeRequest,
  }),
  Schema.Struct({
    type: Schema.Literal("plan.updated"),
    driver: ProviderDriverKind,
    plan: OrchestrationV2PlanArtifact,
  }),
  /** Ends a root turn. The server ends its stored provider turn too; no terminal provider_turn.updated is needed. */
  Schema.Struct({
    type: Schema.Literal("turn.terminal"),
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    runOrdinal: PositiveInt,
    status: Schema.Literals(["completed", "interrupted", "cancelled"]),
    failure: Schema.Null,
    reason: Schema.optional(Schema.String),
    threadDisposition: Schema.Literals(["reusable", "broken"]),
    retainedRuntimeRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
    /** The provider dropped this turn's request before persisting it to native history. */
    promptDropped: Schema.optional(Schema.Literal(true)),
    /** Child turns outlive root interruption and report their own terminals; otherwise open children settle. */
    childTurnsContinue: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    type: Schema.Literal("turn.terminal"),
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    runOrdinal: PositiveInt,
    failureItemOrdinal: PositiveInt,
    /** The row the failure lands on; defaults to the turn's `terminal-failure` row. */
    failureItemId: Schema.optional(TurnItemId),
    status: Schema.Literal("failed"),
    failure: OrchestrationV2ProviderFailure,
    rateLimited: Schema.optional(Schema.Boolean),
    retry: Schema.optional(OrchestrationV2ProviderRetry),
    retryStartedAt: Schema.optional(Schema.DateTimeUtc),
    threadDisposition: Schema.Literals(["reusable", "broken"]),
    /** The provider dropped this turn's request before persisting it to native history. */
    promptDropped: Schema.optional(Schema.Literal(true)),
    /** Child turns outlive root failure and report their own terminals; otherwise open children settle. */
    childTurnsContinue: Schema.optional(Schema.Literal(true)),
    retainedRuntimeRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
  }),
]);
export type ProviderAdapterV2Event = typeof ProviderAdapterV2Event.Type;

export class ProviderAdapterCapabilitiesError extends Schema.TaggedError<ProviderAdapterCapabilitiesError>()(
  "ProviderAdapterCapabilitiesError",
  {
    driver: ProviderDriverKind,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read ${this.driver} provider capabilities.`;
  }
}

export class ProviderAdapterOpenSessionError extends Schema.TaggedError<ProviderAdapterOpenSessionError>()(
  "ProviderAdapterOpenSessionError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    requiresSignIn: Schema.optional(Schema.Literal(true)),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open ${this.driver} provider session ${this.providerSessionId}.`;
  }
}

export class ProviderAdapterCloseSessionError extends Schema.TaggedError<ProviderAdapterCloseSessionError>()(
  "ProviderAdapterCloseSessionError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close ${this.driver} provider session ${this.providerSessionId}.`;
  }
}

export class ProviderAdapterResumeThreadError extends Schema.TaggedError<ProviderAdapterResumeThreadError>()(
  "ProviderAdapterResumeThreadError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resume ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterEnsureThreadError extends Schema.TaggedError<ProviderAdapterEnsureThreadError>()(
  "ProviderAdapterEnsureThreadError",
  {
    driver: ProviderDriverKind,
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to ensure ${this.driver} provider thread for app thread ${this.threadId}.`;
  }
}

export class ProviderAdapterReadThreadSnapshotError extends Schema.TaggedError<ProviderAdapterReadThreadSnapshotError>()(
  "ProviderAdapterReadThreadSnapshotError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read ${this.driver} provider thread snapshot ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterRollbackThreadError extends Schema.TaggedError<ProviderAdapterRollbackThreadError>()(
  "ProviderAdapterRollbackThreadError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    checkpointId: Schema.optional(CheckpointId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to roll back ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterForkThreadError extends Schema.TaggedError<ProviderAdapterForkThreadError>()(
  "ProviderAdapterForkThreadError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to fork ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterTurnStartError extends Schema.TaggedError<ProviderAdapterTurnStartError>()(
  "ProviderAdapterTurnStartError",
  {
    driver: ProviderDriverKind,
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    runId: RunId,
    cause: Schema.optional(Schema.Defect()),
    /** The agent received no part of the turn, so context staged for it is still unsent. */
    refusedBeforePrompt: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    return `Failed to start run ${this.runId} on ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterSteerRunUnsupportedError extends Schema.TaggedError<ProviderAdapterSteerRunUnsupportedError>()(
  "ProviderAdapterSteerRunUnsupportedError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
  },
) {
  override get message(): string {
    return `${this.driver} provider thread ${this.providerThreadId} does not support active-run steering.`;
  }
}

export class ProviderAdapterSteerRunError extends Schema.TaggedError<ProviderAdapterSteerRunError>()(
  "ProviderAdapterSteerRunError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to steer active run ${this.providerTurnId} on ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterInterruptError extends Schema.TaggedError<ProviderAdapterInterruptError>()(
  "ProviderAdapterInterruptError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to interrupt ${this.driver} provider turn ${this.providerTurnId}.`;
  }
}

/** The provider did not confirm a stop in time; its processes may still be running. */
export class ProviderAdapterInterruptTimeoutError extends Schema.TaggedError<ProviderAdapterInterruptTimeoutError>()(
  "ProviderAdapterInterruptTimeoutError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return `The ${this.driver} provider did not confirm stopping turn ${this.providerTurnId} within ${this.timeoutMs} ms.`;
  }
}

export class ProviderAdapterRuntimeRequestResponseError extends Schema.TaggedError<ProviderAdapterRuntimeRequestResponseError>()(
  "ProviderAdapterRuntimeRequestResponseError",
  {
    driver: ProviderDriverKind,
    requestId: RuntimeRequestId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to respond to ${this.driver} runtime request ${this.requestId}.`;
  }
}

export class ProviderAdapterEventStreamError extends Schema.TaggedError<ProviderAdapterEventStreamError>()(
  "ProviderAdapterEventStreamError",
  {
    raisedByT3: Schema.optional(Schema.Boolean),
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed while streaming ${this.driver} provider session ${this.providerSessionId} events.`;
  }
}

// Only fixed reasons reach failure messages; detail can contain private configuration.
const ProviderAdapterFailureReason = Schema.Literals([
  "previous_turn_active",
  "attachment_unreadable",
]);
export type ProviderAdapterFailureReason = typeof ProviderAdapterFailureReason.Type;

export class ProviderAdapterProtocolError extends Schema.TaggedError<ProviderAdapterProtocolError>()(
  "ProviderAdapterProtocolError",
  {
    driver: ProviderDriverKind,
    detail: Schema.String,
    reason: Schema.optional(ProviderAdapterFailureReason),
    cause: Schema.optional(Schema.Defect()),
    payload: Schema.optional(Schema.Unknown),
  },
) {
  override get message(): string {
    return `${this.driver} provider protocol error: ${this.detail}.`;
  }
}

export class ProviderAdapterSessionStoppedError extends Schema.TaggedError<ProviderAdapterSessionStoppedError>()(
  "ProviderAdapterSessionStoppedError",
  { driver: ProviderDriverKind },
) {
  override get message(): string {
    return `No running ${this.driver} session owns this thread.`;
  }
}

export const ProviderAdapterV2Error = Schema.Union([
  ProviderAdapterCapabilitiesError,
  ProviderAdapterOpenSessionError,
  ProviderAdapterCloseSessionError,
  ProviderAdapterResumeThreadError,
  ProviderAdapterEnsureThreadError,
  ProviderAdapterReadThreadSnapshotError,
  ProviderAdapterRollbackThreadError,
  ProviderAdapterForkThreadError,
  ProviderAdapterTurnStartError,
  ProviderAdapterSteerRunUnsupportedError,
  ProviderAdapterSteerRunError,
  ProviderAdapterInterruptError,
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterRuntimeRequestResponseError,
  ProviderAdapterEventStreamError,
  ProviderAdapterProtocolError,
  ProviderAdapterSessionStoppedError,
]);
export type ProviderAdapterV2Error = typeof ProviderAdapterV2Error.Type;

export interface ProviderAdapterV2OpenSessionInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  /** Providers that negotiate suggestions at initialization need the opening turn's eligibility. */
  readonly initialTurnAllowsPromptSuggestions?: boolean;
  readonly promptSuggestions?: Effect.Effect<boolean>;
  /** Labs flag, read live: compact a thread's context beside the turn, where the provider can. */
  readonly backgroundCompaction?: Effect.Effect<boolean>;
  readonly resumeFromSession?: OrchestrationV2ProviderSession;
  readonly initialNativeThreadId?: string;
  /**
   * Fail when `initialNativeThreadId` cannot be loaded instead of opening another session. For a
   * caller with nothing to carry into a replacement: a history read, or an import T3 holds no copy of.
   */
  readonly requireExistingSession?: boolean;
  readonly initialProviderItemIdentityVersion?: 2;
}

export interface ProviderAdapterV2EnsureThreadInput {
  readonly threadId: ThreadId;
  readonly title?: string;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly providerSessionId?: ProviderSessionId;
  readonly existingProviderThread?: OrchestrationV2ProviderThread;
  readonly forceNewNativeThread?: boolean;
}

export interface ProviderAdapterV2TurnInput {
  readonly appThread: OrchestrationV2AppThread;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly providerTurnOrdinal: number;
  readonly restartContinuationOfRunId?: RunId;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly message: ProviderAdapterV2TurnMessage;
  /** Length of handoff history prepended to `message.text`; skill mentions there are history. */
  readonly inlineContextLength?: number;
  /**
   * Run right before the prompt can first reach the provider, after every wait that sends nothing.
   * A start interrupted before this delivered nothing, so the native session stays usable. If it
   * fails, fail the start without sending the prompt.
   */
  readonly onPromptOffer?: Effect.Effect<void, ProviderAdapterTurnStartError>;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly appContext?: ReadonlyArray<{
    readonly key: string;
    readonly text: string;
    /** ISO time the note was last set, so a resent note reads as earlier state, not news. */
    readonly updatedAt?: string;
  }>;
  /** The highest stored turn ordinal of a provider thread in an app thread, or 0. */
  readonly readLatestProviderTurnOrdinal?: (input: {
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId;
  }) => Effect.Effect<number>;
}

export interface ProviderAdapterV2SteerInput {
  readonly nonInterrupting?: boolean;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly message: ProviderAdapterV2TurnMessage;
  readonly requeuedIfUnread?: boolean;
}

export interface ProviderAdapterV2InterruptInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly requestRuntimeRestart?: boolean;
}

export interface ProviderAdapterV2RuntimeRequestResponseInput {
  readonly requestId: RuntimeRequestId;
  readonly decision?: ProviderApprovalDecision;
  readonly feedback?: string;
  readonly answers?: ProviderUserInputAnswers;
}

export interface ProviderAdapterV2ThreadSnapshot {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly providerPayload?: unknown;
}

export interface ProviderAdapterV2ReadThreadSnapshotInput {
  readonly providerThread: OrchestrationV2ProviderThread;
}

export type ProviderAdapterV2RollbackTarget =
  | {
      readonly type: "thread_start";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: 0;
    }
  | {
      readonly type: "provider_turn";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: number;
      readonly providerTurn: OrchestrationV2ProviderTurn;
      readonly message?: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "attachments">;
    };

export interface ProviderAdapterV2RollbackThreadInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly target: ProviderAdapterV2RollbackTarget;
  readonly providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}

export interface ProviderAdapterV2ForkThreadInput {
  readonly sourceProviderThread: OrchestrationV2ProviderThread;
  readonly sourceProviderTurns?: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly providerTurnId?: ProviderTurnId;
  /** Whether the boundary run saved a reply. Omitted means unknown, so adapters must not skip it. */
  readonly sourceRunHasAssistantMessage?: Effect.Effect<boolean>;
  /** The message that started the run `providerTurnId` belongs to. */
  readonly message?: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "attachments"> &
    Partial<Pick<OrchestrationV2ConversationMessage, "createdBy" | "creationSource">>;
  readonly targetThreadId: ThreadId;
  readonly ownerNodeId?: NodeId;
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
}

/** A native compaction run on a copy of a session while the session kept working. */
export interface ProviderAdapterV2PreparedCompaction {
  /** The native session holding the compacted copy. */
  readonly nativeThreadId: string;
  /** The native session it was copied from. */
  readonly sourceNativeThreadId: string;
  /** The last completed native item of the source the copy holds; what follows it is the tail. */
  readonly cutPoint: string;
  /** The copy's context size right after compaction, before the tail. Left out only by a provider that checks the fit itself at apply. */
  readonly afterTokenCount?: number;
  /** The source's context size at the cut, when the provider can tell; the tail is counted from it. */
  readonly tokensAtCut?: number;
  /** A harness that consumes its own copy can also release it without compacting. */
  readonly isInstalled?: () => boolean;
}

export interface ProviderAdapterV2EventSubscription {
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  readonly close: Effect.Effect<void>;
}

export interface ProviderAdapterV2HistoricalContext {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly context: string;
}

export interface ProviderAdapterV2McpTool {
  readonly name: string;
  readonly inputSchema: unknown;
  readonly _meta?: unknown;
  readonly annotations?: unknown;
}

export interface ProviderAdapterV2McpCallToolResult {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly _meta?: unknown;
}

export interface ProviderAdapterV2McpApps {
  readonly listTools: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<ReadonlyArray<ProviderAdapterV2McpTool>, ProviderAdapterV2Error>;
  readonly callTool: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly tool: string;
    readonly arguments: Record<string, unknown>;
  }) => Effect.Effect<ProviderAdapterV2McpCallToolResult, ProviderAdapterV2Error>;
  readonly readResource: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly uri: string;
  }) => Effect.Effect<{ readonly contents: ReadonlyArray<unknown> }, ProviderAdapterV2Error>;
}

/**
 * Signs one of the session's MCP servers in. `start` returns the page to approve
 * on; `complete` takes the address the browser was sent back to afterwards,
 * usually a localhost page that may sit on another machine, and finishes here.
 */
export interface ProviderAdapterV2McpSignIn {
  readonly start: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<
    { readonly authorizationUrl: string | null },
    ProviderMcpSignInError | ProviderAdapterV2Error
  >;
  readonly complete: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly callbackUrl: string;
  }) => Effect.Effect<void, ProviderMcpSignInError | ProviderAdapterV2Error>;
  /**
   * Connects a server again in the live session, after T3 signed it in for the gateway. A
   * provider without it reopens the session instead.
   */
  readonly reconnect?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<void, ProviderMcpSignInError | ProviderAdapterV2Error>;
}

export type ProviderAdapterV2SubagentOutcome = {
  readonly status: "completed" | "failed" | "cancelled";
  readonly completedAt: NonNullable<OrchestrationV2Subagent["completedAt"]>;
  readonly result: OrchestrationV2Subagent["result"];
};

export interface ProviderAdapterV2SessionRuntime {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerSessionId: ProviderSessionId;
  readonly providerSession: OrchestrationV2ProviderSession;
  /** False keeps conversations alive when the provider cannot restore them after a restart. */
  readonly canResumeAfterRestart?: boolean;
  /** How long an idle session stays open, when the provider does useful work while idle. */
  readonly idleTimeoutMs?: number;
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  /** Manager runtimes broadcast independent subscriptions; adapters may expose only a single-consumer stream. */
  readonly subscribeEvents?: (
    accept?: (event: ProviderAdapterV2Event) => boolean,
  ) => Effect.Effect<ProviderAdapterV2EventSubscription>;
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  /**
   * Whether the process holds hooks of a skill, which a resume does not restore. Only the idle
   * release waits for them: they are not work, so a thread can still settle or detach.
   */
  readonly holdsSkillHooks?: Effect.Effect<boolean>;
  /** A command can still report its exit after its wait expires. Do not pin idle sessions for it. */
  readonly hasRunningDetachedCommand?: Effect.Effect<boolean>;
  /** Root-subscription probe; replacement checks opt in to subagents owned by the live process. */
  readonly hasPendingBackgroundWorkForThread?: (
    providerThread: OrchestrationV2ProviderThread,
    options?: { readonly includeSubagents?: boolean },
  ) => Effect.Effect<boolean>;
  /** Snapshot of which native tasks may still be running after Stop, excluding reports in flight. */
  readonly backgroundTaskProbeAfterStop?: (
    providerThread: OrchestrationV2ProviderThread,
  ) => Effect.Effect<(nativeTaskId: string) => boolean>;
  /** Work ended but its wake turn has not started; the stored roster still lists it as running. */
  readonly owesBackgroundWake?: (
    providerThread: OrchestrationV2ProviderThread,
  ) => Effect.Effect<boolean>;
  /** Set only if all session background tasks end with its process; otherwise threads must keep Waiting. */
  readonly backgroundTasksEndWithProcess?: true;
  /**
   * Whether a network change may now end an idle session before its timeout, or unload the idle
   * thread of a shared one. Set it only if that closes the connection to the model, the agent can
   * resume the conversation, and Cox sees the background work and dev servers it started.
   */
  readonly releaseOnNetworkChange?: Effect.Effect<boolean>;
  /** Whether something outside T3 deleted or replaced the program this process runs. */
  readonly programReplaced?: Effect.Effect<boolean>;
  /**
   * Called before Force stop closes the session. Set it when the process can outlive its session,
   * so that this one ends with it and serves no later session.
   */
  readonly retireProcess?: Effect.Effect<void>;
  /** A steering interrupt can leave session-owned work that an explicit Stop must end. */
  readonly closeSessionOnStop?: true;
  readonly getModelContextWindow?: (
    modelSelection: ModelSelection,
    cwd?: string | null,
  ) => number | undefined;
  readonly canReuseContextUsage?: (previous: ModelSelection, next: ModelSelection) => boolean;
  /**
   * False when the native session no longer holds a stopped turn's request. Set only by
   * providers that can drop one, so a turn a restart cut off is settled like a Stop.
   */
  readonly nativeTurnKept?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly nativeTurnId: string;
  }) => Effect.Effect<boolean, ProviderAdapterV2Error>;
  readonly ensureThread: (
    input: ProviderAdapterV2EnsureThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  readonly resumeThread: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly threadId?: ThreadId;
    readonly modelSelection?: ModelSelection;
    readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
    /** The run this load is for, when it continues a run a server restart cut off. */
    readonly restartContinuationRunId?: RunId;
  }) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  /**
   * Stops what a restart load keeps running for `runId`, once that run ended for good before
   * its turn started. A load for another run is left alone.
   */
  readonly endRestartLoad?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly runId: RunId;
  }) => Effect.Effect<void>;
  /**
   * Hands the restart load of `runId` to `retryRunId`, the run that retries its failed start.
   * A session that still has the thread loaded gets no second load to learn this from.
   */
  readonly retryRestartLoad?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly runId: RunId;
    readonly retryRunId: RunId;
  }) => Effect.Effect<void>;
  /** False means the native protocol explicitly does not support history injection. */
  readonly injectHistory?: (
    input: ProviderAdapterV2HistoricalContext & {
      readonly providerThread: OrchestrationV2ProviderThread;
    },
  ) => Effect.Effect<boolean, ProviderAdapterV2Error>;
  readonly startTurn: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly compactThread?: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** A pinned head means rewind on this provider. Others advance it after every turn. */
  readonly compactionRequiresUnpinnedHead?: boolean;
  readonly prepareCompaction?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<
    ProviderAdapterV2PreparedCompaction | null,
    ProviderAdapterV2Error,
    Scope.Scope
  >;
  /**
   * Called only while no turn runs on the provider thread. Adds what the source session gained
   * after the cut to the copy and returns the same provider thread on the copy, or null when the
   * source moved on (its cut is gone, or work would be lost) and the caller compacts as before.
   */
  readonly applyPreparedCompaction?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly prepared: ProviderAdapterV2PreparedCompaction;
    /** The selection the copy was prepared with. */
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<OrchestrationV2ProviderThread | null, ProviderAdapterV2Error>;
  /**
   * Where the provider compacts this native session by itself, when it knows and token usage
   * leaves `autoCompactThreshold` out. Only background compaction reads it.
   */
  readonly compactionThreshold?: (nativeThreadId: string) => Effect.Effect<number | undefined>;
  /** Best effort removal of a copy that will not be applied. */
  readonly discardPreparedCompaction?: (
    prepared: ProviderAdapterV2PreparedCompaction,
  ) => Effect.Effect<void>;
  /**
   * Compaction retains user input verbatim, so delegated results and other threads' messages
   * arrive as references the agent reads with a tool.
   */
  readonly prefersMessageReferences?: boolean;
  /** Whether the running provider can confirm which restart prompt it recorded. */
  readonly supportsRestartSteerReceipts?: () => boolean;
  readonly reportsSteerAcceptance?: boolean;
  readonly steerTurn: (
    input: ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly stopTask?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskId: string;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  /**
   * Marks or unmarks background tasks the agent will resume from, using the ids the agent saw.
   * Ids not running on this provider thread come back unmatched and change nothing. Each mark
   * replaces the last, so `needsUserAction` is set only while `awaited` is, and a plain mark clears it.
   */
  readonly awaitBackgroundTasks?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
    /** Only a person can end this work, so the thread asks for input instead of showing Working. */
    readonly needsUserAction?: boolean;
  }) => Effect.Effect<
    {
      readonly matched: ReadonlyArray<string>;
      /**
       * Why nothing matched. `foreground_subagent`: the tasks run and were marked, but stop when the
       * subagent that owns them ends its turn, so they cannot wake it. The others are for analytics:
       * whether this session ever listed one of the ids.
       */
      readonly unmatchedKind?: "finished" | "never_listed" | "foreground_subagent";
    },
    ProviderAdapterV2Error
  >;
  /**
   * Set when an awaited task holds the provider turn open, so the run stays active and the
   * thread cannot leave Working. Marks with `needsUserAction` are then refused.
   */
  readonly holdsTurnForBackgroundWait?: true;
  readonly interruptTurn: (
    input: ProviderAdapterV2InterruptInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly omoSubagentConsole?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly nativeTaskId: string;
    readonly requestedAt: NonNullable<OrchestrationV2Subagent["startedAt"]>;
    readonly action: "inspect" | "send" | "redispatch";
    readonly message?: string;
    readonly transcriptFromByte?: number;
  }) => Effect.Effect<OrchestrationV2OmoSubagentConsoleResult, ProviderAdapterV2Error>;
  readonly nativeHandoff?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly local?: boolean;
    readonly customInstructions?: string;
  }) => Effect.Effect<OrchestrationV2NativeHandoffResult, ProviderAdapterV2Error>;
  readonly ompControl?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly action: OmpControlAction;
  }) => Effect.Effect<OrchestrationV2OmpControlResult, ProviderAdapterProtocolError>;
  readonly nativeSideQuestionAsk?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly question: string;
    readonly recordId?: string;
    readonly inject?: boolean;
  }) => Effect.Effect<OrchestrationV2NativeSideQuestionAskResult, ProviderAdapterV2Error>;
  readonly nativeSideQuestionCancel?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly recordId?: string;
  }) => Effect.Effect<OrchestrationV2NativeSideQuestionCancelResult, ProviderAdapterV2Error>;
  readonly nativeSideQuestionHistory?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
  }) => Effect.Effect<OrchestrationV2NativeSideQuestionHistoryResult, ProviderAdapterV2Error>;
  readonly omoHistory?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly action: OrchestrationV2OmoHistoryAction;
    readonly throughRunOrdinal: number;
  }) => Effect.Effect<
    {
      readonly result: OrchestrationV2OmoHistoryResult;
      readonly providerThread: OrchestrationV2ProviderThread;
    },
    ProviderAdapterV2Error
  >;
  readonly stopOmoBrowser?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
  }) => Effect.Effect<{ readonly stopped: boolean }, ProviderAdapterV2Error>;
  readonly stopSubagent?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly nativeTaskId: string;
    /** A delayed Stop must not interrupt a task resumed after this request. */
    readonly requestedAt?: NonNullable<OrchestrationV2Subagent["startedAt"]>;
  }) => Effect.Effect<void | ProviderAdapterV2SubagentOutcome, ProviderAdapterV2Error>;
  readonly unloadThread?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    /** Wait for native unload before another runtime takes over this thread. */
    readonly awaitClosed?: boolean;
    readonly archive?: boolean;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly respondToRuntimeRequest: (
    input: ProviderAdapterV2RuntimeRequestResponseInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly answerSecretRequest?: (input: {
    readonly threadId: ThreadId;
    readonly turnItemId: TurnItemId;
    readonly value: string | undefined;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly readThreadSnapshot: (
    input: ProviderAdapterV2ReadThreadSnapshotInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  readonly uploadFeedback?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly reason?: string;
  }) => Effect.Effect<{ readonly feedbackId: string }, ProviderAdapterV2Error>;
  /** Absent means non-interactive apps with plain tool rows. */
  readonly mcpApps?: ProviderAdapterV2McpApps;
  /** Absent when the agent has no way to sign an MCP server in. */
  readonly mcpSignIn?: ProviderAdapterV2McpSignIn;
  readonly rollbackThread: (
    input: ProviderAdapterV2RollbackThreadInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  readonly forkThread: (
    input: ProviderAdapterV2ForkThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
}

export interface ViewedIdlePolicy {
  readonly timeoutMs: number;
  readonly invalidated: Effect.Effect<void>;
}

export class ProviderAdapterV2 extends Context.Service<
  ProviderAdapterV2,
  {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    /** Completes when the configured provider instance owning this adapter is torn down. */
    readonly retired?: Effect.Effect<void>;
    readonly requiresInstallationWhileRunning?: boolean;
    /** Start importing code in the background without constructing a session or running the CLI. */
    readonly preload?: Effect.Effect<void>;
    readonly configuredModelContextWindow?: (model: string) => number | undefined;
    readonly viewedIdlePolicy?: () => ViewedIdlePolicy;
    readonly getCapabilities: () => Effect.Effect<
      OrchestrationV2ProviderCapabilities,
      ProviderAdapterV2Error
    >;
    readonly planSelectionTransition: (
      input: ProviderSelectionTransitionInput,
    ) => Effect.Effect<ProviderSelectionTransitionPlan, ProviderAdapterV2Error>;
    /**
     * True when `steerTurn` on the provider thread's running turn would decline this text, so
     * promoting it can only run it next. Runs inside a command decision, so it must not do I/O.
     */
    readonly needsOwnTurn?: (input: {
      readonly text: string;
      readonly providerThreadId: ProviderThreadId;
    }) => Effect.Effect<boolean>;
    readonly openSession: (
      input: ProviderAdapterV2OpenSessionInput,
    ) => Effect.Effect<ProviderAdapterV2SessionRuntime, ProviderAdapterV2Error, Scope.Scope>;
  }
>()("@t3tools/provider-core/server/ProviderAdapter/ProviderAdapterV2") {}
