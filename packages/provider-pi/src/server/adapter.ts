import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as NodeUtil from "node:util";
import {
  trackAgentProcess,
  AgentScope,
  createScopeStopper,
  exitSignalFromCause,
} from "@t3tools/shared/AgentScope";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { commandDescription } from "@t3tools/shared/toolActivity";
import { readToolOutputImage } from "@t3tools/shared/toolOutput";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import * as Predicate from "effect/Predicate";
import {
  ProviderDriverKind,
  type ChatAttachment,
  type ModelSelection,
  PLAN_APPROVAL_APPROVE_VALUE,
  PLAN_APPROVAL_QUESTION_KIND,
  type OrchestrationV2ExecutionNode,
  OrchestrationV2NativeSideQuestionAskResult,
  OrchestrationV2NativeSideQuestionCancelResult,
  OrchestrationV2NativeSideQuestionHistoryResult,
  OrchestrationV2OmpControlResult,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2OmoHistoryResult,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2ProviderRetry,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ExtensionWidget,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
  type ProviderApprovalDecision,
  type ProviderInstanceId,
  type MessageId,
  type OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2PlanStep,
  OrchestrationV2OmoBrowserState,
  type OrchestrationV2Subagent,
  OrchestrationV2SubagentExecution,
  OrchestrationV2OmoSubagentConsoleResult,
  OrchestrationV2NativeHandoffResult,
  OrchestrationV2SubagentWorkflow,
  PlanId,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import { PiSettings } from "../settings.ts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  canSuggestPrompt,
  makeLatestPromptSampler,
  offerablePromptSuggestion,
  promptSuggestionSource,
  PROMPT_SUGGESTION_INSTRUCTION,
} from "@t3tools/provider-core/server/promptSuggestion";
import { providerMessageTextWithAttachmentPaths } from "@t3tools/provider-core/server/attachmentPrompt";
import {
  extractStreamedToolField,
  mcpToolPresentation,
  STREAMED_TOOL_JSON_SCAN_LIMIT,
} from "@t3tools/provider-core/server/mcpToolPresentation";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { parsePiCompactCommand, type PiCompactCommand } from "./commands.ts";
import {
  mergeProviderInstanceEnvironment,
  scopeModelServiceEnvironment,
} from "@t3tools/provider-core/server/instanceEnvironment";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import {
  makeProviderFailure,
  makeProviderRetryTurnItem,
} from "@t3tools/provider-core/server/failure";
import {
  turnScopedSelectionTransition,
  type ProviderSelectionTransitionInput,
  type ProviderSelectionTransitionPlan,
} from "@t3tools/provider-core/server/selectionTransition";
import {
  findReportedPiModel,
  makePiRpcConnection,
  resolvePiModelSlug,
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiRpcError,
  type PiRpcTimeoutError,
} from "./rpc.ts";
import { makePiSecretInputs } from "./secretInput.ts";
import { buildPiRpcLaunch, materializePiT3McpExtension } from "./mcpInjection.ts";
import { configuredPiLaunchArgs, piEnvironment } from "./configuration.ts";
import {
  PI_T3_COMPACTION_EXTENSION_SOURCE,
  PI_T3_SUGGESTION_GUARD_EXTENSION_SOURCE,
  T3_PI_CACHE_SESSION_ID_ENV,
  PI_T3_COMPACTION_POINT_COMMAND,
  PI_T3_COMPACTION_POINT_STATUS,
  PI_T3_PREPARED_COMPACTION_COMMAND,
  PI_FILE_CHANGE_TOOLS,
  PI_T3_SERVICE_TIER_COMMAND,
  PI_T3_INLINE_CONTEXT_COMMAND,
} from "./mcpExtensionSource.ts";
import { PI_STANDARD_SERVICE_TIER } from "./thinkingCapabilities.ts";
import {
  archivedOmoBranchId,
  matchesOmoHistoryLeaf,
  projectOmoHistory,
  readOmoHistoryEntry,
  type OmoHistoryEntry,
} from "./omoHistory.ts";
import { readOmoHistoryAfterMutation } from "./omoHistoryReader.ts";

export const PI_PROVIDER = ProviderDriverKind.make("pi");
const PI_DRIVER_KIND = PI_PROVIDER;
const DEFAULT_PI_SETTINGS = Schema.decodeSync(PiSettings)({});

// Inherit Pi's configured defaultProvider/defaultModel without calling set_model.
const PI_INHERIT_MODEL_SLUG = "default";
const PI_LITERAL_TOOL_PATHS_VERSION = "1.11.0";

const STREAM_FLUSH_MS = 50;
const PI_REQUEST_TIMEOUT_MS = 15_000;
const decodePiJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodePiJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const PI_BACKGROUND_COMPACTION_TIMEOUT_MS = 20 * 60_000;
const PI_SESSION_TIMEOUT_MS = 60_000;
const PI_PROMPT_SUGGESTION_TIMEOUT = "2 minutes";
/** pi refreshes an idle prompt cache only while it runs: first after 270 s, then for up to 30 minutes. */
const PI_IDLE_CACHE_WARMING_MS = 30 * 60_000;
const MAX_EXTENSION_STATUSES = 32;
const MAX_EXTENSION_STATUS_KEY_LENGTH = 256;
const MAX_EXTENSION_STATUS_TEXT_LENGTH = 4096;
const PI_UNSOLICITED_ACTIVITY_ERROR =
  "Pi started agent work outside an active T3 turn. The session was stopped to prevent invisible tool execution.";
const SETTLE_PROBE_MAX_ATTEMPTS = 3;
const SETTLE_PROBE_RETRY_DELAY = Duration.millis(100);
const SETTLE_PROBE_BUSY_MAX_ATTEMPTS = 6;
const settleProbeBusyDelay = (attempt: number) =>
  Duration.millis(Math.min(100 * 2 ** Math.max(0, attempt - 1), 2_000));
const settleProbeIsClean = (data: unknown) =>
  recordField(data, "isStreaming") !== true &&
  recordField(data, "isCompacting") !== true &&
  (recordNumber(data, "pendingMessageCount") ?? 0) === 0;
const nativeSessionRestoring = (data: unknown) =>
  recordField(recordField(data, "lifecycle"), "restoring") === true;
const encodeTodoSteps = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(OrchestrationV2PlanStep)),
);
const encodeNativeSubagent = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeNativeTranscript = Schema.decodeUnknownOption(
  ProviderAdapter.ProviderNativeSubagentTranscript,
);
const decodeNativeExecution = Schema.decodeUnknownOption(OrchestrationV2SubagentExecution);
const decodeNativeWorkflow = Schema.decodeUnknownOption(OrchestrationV2SubagentWorkflow);
const decodeOmoBrowserState = Schema.decodeUnknownOption(OrchestrationV2OmoBrowserState);
const decodeOmoSubagentConsoleResult = Schema.decodeUnknownEffect(
  OrchestrationV2OmoSubagentConsoleResult,
);
const decodeNativeHandoffResult = Schema.decodeUnknownEffect(OrchestrationV2NativeHandoffResult);
const decodeNativeSideQuestionAskResult = Schema.decodeUnknownEffect(
  OrchestrationV2NativeSideQuestionAskResult,
);
const decodeNativeSideQuestionCancelResult = Schema.decodeUnknownEffect(
  OrchestrationV2NativeSideQuestionCancelResult,
);
const decodeNativeSideQuestionHistoryResult = Schema.decodeUnknownEffect(
  OrchestrationV2NativeSideQuestionHistoryResult,
);
const decodeOmpControlResult = Schema.decodeUnknownEffect(OrchestrationV2OmpControlResult);

export const PiProviderCapabilitiesV2 = {
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    // Restart on mode changes so the permission hook retains one immutable lifetime policy.
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: true,
    // CommandPolicy requires a snapshot for rollback; rollbackThread returns the updated provider thread.
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export interface PiTodoSnapshot {
  readonly nativeThreadId: string;
  readonly generation: string;
  readonly hasList: boolean;
  readonly revision: number;
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
}

export interface PiSelectionNotice {
  readonly message: string;
  readonly level?: "info" | "warning" | "error";
}

export interface PiPlanApproval {
  readonly title: string;
  readonly markdown: string;
}

export interface PiRuntimeStatusEntry {
  readonly key: string;
  readonly text: string;
}

export interface PiAdapterV2RuntimePlan {
  readonly supported: (
    connection: PiRpcConnection,
  ) => Effect.Effect<boolean, PiRpcError | PiRpcTimeoutError>;
  readonly approval: (
    event: PiRpcRecord,
    input: {
      readonly cwd: string | null;
      readonly sessionFile: string | undefined;
    },
  ) => Effect.Effect<PiPlanApproval | undefined, PiRpcError | PiRpcTimeoutError>;
  readonly approveLabel: string;
  readonly refineLabel: string;
  readonly followUp?: (
    connection: PiRpcConnection,
    message: string,
  ) => Effect.Effect<void, PiRpcError | PiRpcTimeoutError>;
}

export interface PiAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: PiSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly runtime?: {
    readonly driver: ProviderDriverKind;
    readonly label: string;
    readonly connect: typeof makePiRpcConnection;
    readonly materializeExtension: typeof materializePiT3McpExtension;
    readonly buildLaunch: typeof buildPiRpcLaunch;
    readonly compactionTitle?: (event: PiRpcRecord) => string | undefined;
    readonly sessionLaunchArgs?: (
      args: ReadonlyArray<string>,
      selection: ModelSelection,
      cacheDir: string,
    ) => Effect.Effect<
      ReadonlyArray<string>,
      PlatformError.PlatformError,
      FileSystem.FileSystem | Scope.Scope
    >;
    readonly selectionTransition?: (
      input: ProviderSelectionTransitionInput,
    ) => ProviderSelectionTransitionPlan;
    readonly prepareThread?: (
      connection: PiRpcConnection,
      input: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
    ) => Effect.Effect<void, PiRpcError | PiRpcTimeoutError>;
    /** Apply a runtime-specific default to the new native session, never a resume or a fork. */
    readonly prepareFreshThread?: (
      connection: PiRpcConnection,
      input: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
    ) => Effect.Effect<boolean, PiRpcError | PiRpcTimeoutError>;
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly nativeSubagents?: {
      readonly requestName: string;
      readonly consoleRequestName?: string;
    };
    readonly nativeHandoff?: {
      readonly requestName: string;
    };
    readonly nativeSideQuestions?: {
      readonly requestName: string;
      readonly eventName?: string;
    };
    readonly modelTimingEventName?: string;
    readonly browserStateEventName?: string;
    readonly stopBrowserRequestName?: string;
    readonly applyRuntimePolicy?: (
      connection: PiRpcConnection,
      policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
      context?: { readonly continuation?: boolean },
    ) => Effect.Effect<void, PiRpcError | PiRpcTimeoutError>;
    readonly plan?: PiAdapterV2RuntimePlan;
    readonly syntheticSessionApprovalCache?: boolean;
    readonly nativeStatus?: {
      readonly keyPrefix: string;
      readonly read: (
        connection: PiRpcConnection,
      ) => Effect.Effect<ReadonlyArray<PiRuntimeStatusEntry>, PiRpcError | PiRpcTimeoutError>;
    };
    readonly applySelectionOptions?: (
      connection: PiRpcConnection,
      input: { readonly modelSelection: ModelSelection; readonly cwd: string | null },
    ) => Effect.Effect<
      ReadonlyArray<PiSelectionNotice> | undefined,
      PiRpcError | PiRpcTimeoutError
    >;
    readonly todo?: {
      readonly requestName: string;
      readonly eventName: string;
      readonly toolNames: ReadonlyArray<string>;
      readonly decode: (value: unknown) => PiTodoSnapshot | undefined;
    };
  };
  readonly continuationRequests?: {
    readonly offer: (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) => Effect.Effect<void>;
  };
  readonly piVersion?: Effect.Effect<string | undefined>;
}

/** The model's streamed reply: extensions can edit the final message after Pi streams it. */
export function makePiSuggestionReplyCollector() {
  const streamedText = new Map<number, string>();
  let replyText: string | undefined;
  return {
    observe(event: Record<string, unknown>) {
      const message = recordField(event, "message");
      if (event["type"] === "message_update") {
        const update = event["assistantMessageEvent"];
        const index = recordNumber(update, "contentIndex") ?? 0;
        switch (recordString(update, "type")) {
          case "text_start":
            streamedText.set(index, "");
            break;
          case "text_delta":
            streamedText.set(
              index,
              (streamedText.get(index) ?? "") + (recordString(update, "delta") ?? ""),
            );
            break;
          case "text_end":
            streamedText.set(
              index,
              recordString(update, "content") || streamedText.get(index) || "",
            );
            break;
        }
      }
      if (event["type"] === "message_start" && recordString(message, "role") === "assistant") {
        streamedText.clear();
        replyText = undefined;
      }
      if (event["type"] === "message_end" && recordString(message, "role") === "assistant") {
        replyText = undefined;
        if (recordString(message, "stopReason") === "stop") {
          replyText =
            streamedText.size === 0
              ? contentText(recordField(message, "content"))
              : Array.from(streamedText)
                  .sort(([a], [b]) => a - b)
                  .map(([, part]) => part)
                  .join("");
        }
        streamedText.clear();
      }
    },
    // Stripping ANSI alone would leave any decorated extension text in the suggestion.
    reply: () =>
      replyText === undefined || /\p{Cc}/u.test(replyText.replaceAll(/[\t\n\r]/g, ""))
        ? undefined
        : replyText,
  };
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : "";
  }
  return content
    .map((block) => {
      if (recordField(block, "type") === "text") return recordString(block, "text") ?? "";
      return "";
    })
    .join("");
}

const MAX_STRUCTURED_TOOL_OUTPUT_BYTES = 64 * 1024;

function isBoundedStructuredToolValue(value: unknown): boolean {
  let bytes = MAX_STRUCTURED_TOOL_OUTPUT_BYTES;
  let nodes = 4_096;
  const visit = (entry: unknown, depth: number): boolean => {
    if (depth > 32 || --nodes < 0 || bytes < 0) return false;
    if (Array.isArray(entry)) {
      bytes -= 2 + entry.length;
      return entry.every((item) => visit(item, depth + 1));
    }
    if (Predicate.isObject(entry)) {
      bytes -= 2;
      for (const key in entry) {
        if (!Object.hasOwn(entry, key)) continue;
        if (key.length > bytes) return false;
        bytes -= Buffer.byteLength(JSON.stringify(key), "utf8") + 2;
        if (!visit(entry[key], depth + 1)) return false;
      }
      return bytes >= 0;
    }
    if (typeof entry === "string" && entry.length > bytes) return false;
    bytes -= Buffer.byteLength(JSON.stringify(entry) ?? "null", "utf8");
    return bytes >= 0;
  };
  return visit(value, 0);
}

function piToolOutput(result: unknown, toolName: string): unknown {
  const rawContent = recordField(result, "content");
  const content = Array.isArray(rawContent)
    ? rawContent
    : typeof rawContent === "string"
      ? [{ type: "text", text: rawContent }]
      : [];
  let structured = recordField(result, "structuredContent");
  const details = recordField(result, "details");
  const isMcpResult =
    toolName.startsWith("mcp__") &&
    recordString(details, "server") !== undefined &&
    recordString(details, "tool") !== undefined &&
    Array.isArray(recordField(structured, "content"));
  if (isMcpResult) {
    structured = recordField(structured, "structuredContent");
  }
  if (typeof structured === "string" && structured === contentText(content)) {
    structured = undefined;
  }
  // Native read mirrors image/note in structured output; drop only that mirror, retaining extension metadata.
  if (toolName === "read" && Predicate.isObject(structured)) {
    const image = readToolOutputImage(structured);
    const note =
      recordString(
        content.find((block) => recordField(block, "type") === "text"),
        "text",
      ) ?? "";
    if (
      image !== null &&
      Object.keys(structured).every((key) => ["type", "data", "mimeType", "note"].includes(key)) &&
      recordString(structured, "note") === note &&
      content.some((block) => {
        const match = readToolOutputImage(block);
        return match !== null && match.mimeType === image.mimeType && match.data === image.data;
      })
    ) {
      structured = undefined;
    }
  }
  if (structured !== undefined && !isBoundedStructuredToolValue(structured)) {
    return {
      content: [
        ...content,
        {
          type: "text",
          text: "Structured output omitted because it exceeds the stored result limit.",
        },
      ],
    };
  }
  if (
    !isMcpResult &&
    structured === undefined &&
    content.every((block) => recordField(block, "type") === "text")
  ) {
    const text = contentText(content);
    return text.length > 0 ? text : undefined;
  }
  return {
    content,
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

const PI_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

interface PiStreamItemState {
  readonly nativeItemId: string;
  readonly kind: "assistant_message" | "reasoning";
  text: string;
  completed: boolean;
  flushScheduled: boolean;
  published: boolean;
  sessionEntryId?: string;
  readonly startedAt: DateTime.Utc;
}

type PiCompactionStatus = "running" | "completed" | "failed" | "cancelled";

interface PiCompactionState {
  readonly nativeItemId: string;
  readonly startedAt: DateTime.Utc;
}

interface PiProviderRetryState {
  readonly retry: OrchestrationV2ProviderRetry;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinal: number;
}

function compactionTitle(status: PiCompactionStatus): string {
  switch (status) {
    case "running":
      return "Compacting context...";
    case "completed":
      return "Context compacted";
    case "failed":
      return "Context compaction failed";
    case "cancelled":
      return "Context compaction stopped";
  }
}

type PiMessageTokenUsage = Pick<
  OrchestrationV2ProviderTurnTokenUsage,
  "inputTokens" | "cachedInputTokens" | "outputTokens"
>;

interface PiStreamingUsage {
  readonly input: number | undefined;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number | undefined;
  readonly costUsd: number | undefined;
  readonly model: string | undefined;
}

interface OpenPiSubagentTask {
  readonly agent: string;
  readonly task: string;
  readonly model: string | null;
}

interface ActivePiTurn {
  readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinals: Map<string, number>;
  nextItemOrdinal: number;
  messageOrdinal: number;
  awaitingAssistantEntry?: boolean;
  readonly streamItems: Map<string, PiStreamItemState>;
  readonly toolArgs: Map<string, unknown>;
  readonly toolStartedAt: Map<string, DateTime.Utc>;
  readonly streamedToolCalls: Map<string, string>;
  readonly streamToolBlocks: Map<
    number,
    { readonly toolCallId: string; readonly toolName: string; partialJson: string }
  >;
  readonly endedToolCalls: Set<string>;
  readonly commandOutputBytes: Map<string, number>;
  interrupted: boolean;
  nativeAborted: boolean;
  sawAgentActivity: boolean;
  adoptedWake: boolean;
  promptMayBeCommandOnly: boolean;
  hasModelPrompt: boolean;
  lastAcceptedSteer?: ProviderAdapter.ProviderAdapterV2TurnMessage;
  latestCompactionAfterTokens: number | null;
  lastLiveUsedTokens: number | null;
  lastMessageUsage: PiMessageTokenUsage | undefined;
  streamingUsage: PiStreamingUsage | undefined;
  currentMessageModel: string | undefined;
  readonly countedMessageKeys: Set<string>;
  readonly usage: {
    messages: number;
    counted: number;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    costUsd: number;
    costCounted: number;
    readonly models: Set<string>;
  };
  usedSubagents: boolean;
  settleProbeGeneration: number;
  /** An extension may start compaction immediately after Pi emits agent_settled. */
  settleWhenIdle: boolean;
  sawCompaction: boolean;
  manualCompactInFlight: boolean;
  activeCompaction: PiCompactionState | null;
  activeProviderRetry: PiProviderRetryState | null;
  failure: ReturnType<typeof makeProviderFailure> | null;
  rejectedPromptFailure: ReturnType<typeof makeProviderFailure> | null;
  readonly unreadSteers: Array<PiUnreadSteer>;
  todo?: { readonly planId: PlanId; readonly startedAt: DateTime.Utc; signature: string };
  stopTreeRefs?: PiTurnTreeRefs | null;
  modelTiming?: NonNullable<OrchestrationV2ProviderTurn["modelTiming"]>;
}

interface PiAssistantSessionEntry {
  readonly id: string;
  readonly textBlocks: ReadonlyArray<string>;
}

interface PiTurnTreeRefs {
  /** Omitted keeps the synthetic ref; null means the turn left nothing on the active branch. */
  readonly nativeTurnRef: OrchestrationV2ProviderRef | null | undefined;
  readonly leafId: string | null;
  readonly retainedNativeTurnIds: ReadonlyArray<string> | undefined;
  readonly freshAssistantEntries?: ReadonlyArray<PiAssistantSessionEntry>;
}

interface PiPlanState {
  readonly planId: PlanId;
  readonly nativeItemId: string;
  readonly threadId: OrchestrationV2ExecutionNode["threadId"];
  readonly runId: OrchestrationV2ExecutionNode["runId"];
  readonly markdown: string;
  readonly title: string;
  readonly startedAt: DateTime.Utc;
  status: "draft" | "completed" | "superseded";
}

interface PendingPiPrompt {
  readonly nativeRequestId: string;
  readonly method: "select" | "confirm" | "input" | "editor" | "question";
  readonly waitForAnswer: boolean;
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  readonly questionId: string;
  readonly approvalKey: string;
  readonly nativeSessionApproval: boolean;
  readonly plan?: PiPlanState;
  expiresAt: number | null;
  expirationFiber: Fiber.Fiber<void> | null;
  runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly node: OrchestrationV2ExecutionNode;
  readonly turnItem: OrchestrationV2TurnItem;
}

function piApprovalRequestKind(title: string): "command" | "file-change" {
  const toolName = /^Allow (\S+)\?$/.exec(title)?.[1];
  return toolName !== undefined &&
    (PI_FILE_CHANGE_TOOLS as ReadonlyArray<string>).includes(toolName)
    ? "file-change"
    : "command";
}

/** Pi 1.4.0 rejects prompts with this when they race a compaction it already started. */
const PI_COMPACTING_PROMPT_REJECTION = "Cannot submit a prompt while compaction is in progress";

interface PiUnreadSteer {
  readonly messageId: MessageId;
  readonly text: string;
}

interface PiPromptSend {
  readonly inlineContextLength?: number;
  readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
  readonly kind: "turn_start" | "steer";
  readonly record: PiRpcRecord;
  readonly steer?: ProviderAdapter.ProviderAdapterV2TurnMessage;
}

interface PiThreadState {
  providerThread: OrchestrationV2ProviderThread;
  activeTurn: ActivePiTurn | null;
  /** The last turn to end in this native session; extension output that follows it lands here. */
  settledTurn: ActivePiTurn | null;
  readonly supersededSessionFiles: Set<string>;
  todoSnapshot?: PiTodoSnapshot;
  todoPublished?: boolean;
  todoPublishedSignature?: string;
  todoGenerations?: Set<string>;
  restoredTodoSignature?: string;
  plan?: PiPlanState;
  nativeSubagents?: Map<
    string,
    {
      readonly signature: string;
      readonly subagent: OrchestrationV2Subagent;
      readonly turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;
    }
  >;
}

interface PiWake {
  readonly state: PiThreadState;
  readonly events: Array<PiRpcRecord>;
}

function piPatchHeaderPath(patch: string | undefined): string | undefined {
  if (patch === undefined) return undefined;
  const lines = patch.split("\n", 2);
  const oldPath = lines[0]?.startsWith("--- ") ? lines[0].slice(4) : undefined;
  const newPath = lines[1]?.startsWith("+++ ") ? lines[1].slice(4) : undefined;
  return oldPath !== undefined && oldPath === newPath && oldPath.length > 0 ? oldPath : undefined;
}

function piReadImageResultPath(result: unknown): string | undefined {
  const content = recordField(result, "content");
  if (!Array.isArray(content)) return undefined;
  const imageMimeTypes = new Set<string>();
  for (const part of content) {
    const mimeType = recordString(part, "mimeType");
    if (
      recordString(part, "type") === "image" &&
      mimeType !== undefined &&
      recordString(part, "data") !== undefined
    ) {
      imageMimeTypes.add(mimeType);
    }
  }
  if (imageMimeTypes.size === 0) return undefined;
  for (const part of content) {
    const text = recordString(part, "text");
    if (text === undefined) continue;
    const firstLine = text.split("\n", 1)[0] ?? "";
    const match = /^Read image file (.*) \[([^\]]+)\]$/.exec(firstLine);
    if (match?.[1]?.trim() && imageMimeTypes.has(match[2] ?? "")) return match[1].trim();
  }
  return undefined;
}

export const makePiAdapterV2 = Effect.fn("makePiAdapterV2")(function* (
  options: PiAdapterV2Options,
) {
  const PI_PROVIDER = options.runtime?.driver ?? ProviderDriverKind.make("pi");
  const providerRef = (
    nativeId: string,
    strength: "strong" | "weak" = "strong",
  ): OrchestrationV2ProviderRef => ({ driver: PI_PROVIDER, nativeId, strength });
  const connect = options.runtime?.connect ?? makePiRpcConnection;
  const materializeExtension = options.runtime?.materializeExtension ?? materializePiT3McpExtension;
  const buildLaunch = options.runtime?.buildLaunch ?? buildPiRpcLaunch;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const agentScope = yield* AgentScope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const host = yield* ProviderHost.ProviderHost;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const { continuationRequests } = options;
  const providerLabel = options.runtime?.label ?? "Pi";
  const historyEnabled = options.runtime?.capabilities?.threads.canUseOmoHistory === true;
  const baseCapabilities = options.runtime?.capabilities ?? PiProviderCapabilitiesV2;
  const capabilities: OrchestrationV2ProviderCapabilities = {
    ...baseCapabilities,
    subagents: {
      ...baseCapabilities.subagents,
      ...(options.runtime?.nativeSubagents?.consoleRequestName === undefined
        ? {}
        : { supportsNativeSubagentConsole: true }),
    },
    context: {
      ...baseCapabilities.context,
      ...(options.runtime?.nativeHandoff === undefined ? {} : { supportsNativeHandoff: true }),
    },
  };

  const protocolError = (detail: string, payload?: unknown) =>
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: PI_PROVIDER,
      detail,
      ...(payload === undefined ? {} : { payload }),
    });

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: options.instanceId,
    driver: PI_PROVIDER,
    getCapabilities: Effect.fn("PiAdapter.getCapabilities")(function () {
      return Effect.succeed(capabilities);
    }),
    planSelectionTransition: Effect.fn("PiAdapter.planSelectionTransition")(function (
      input: ProviderSelectionTransitionInput,
    ) {
      return Effect.succeed(
        options.runtime?.selectionTransition?.(input) ?? turnScopedSelectionTransition(),
      );
    }),
    openSession: Effect.fn("PiAdapterV2.openSession")(function* (
      input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
    ) {
      if (input.runtimePolicy.interactionMode === "plan" && options.runtime?.plan === undefined)
        return yield* protocolError("Pi does not support dedicated Plan mode");
      const scope = yield* Effect.scope;
      const cwd = input.runtimePolicy.cwd ?? host.paths.cwd;
      const piVersion = yield* options.piVersion ?? Effect.void;
      const piLiteralPaths =
        piVersion !== undefined &&
        compareSemverVersions(piVersion, PI_LITERAL_TOOL_PATHS_VERSION) >= 0;
      // A relative --session-dir yields a cwd-relative sessionFile; a moved thread must still find it.
      const stateSessionFile = (stateData: unknown) => {
        const file = recordString(stateData, "sessionFile");
        return file === undefined ? undefined : path.resolve(cwd, file);
      };
      const mcpSession = yield* mcpSessions.read(input.threadId);
      const backgroundCompactionEnabled = input.backgroundCompaction ?? Effect.succeed(false);
      const promptSuggestionsEnabled = input.promptSuggestions ?? Effect.succeed(false);
      const provideCacheFs = <A, E>(
        effect: Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>,
      ) =>
        effect.pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: PI_PROVIDER,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        );
      // Always inject the permission hook even without MCP credentials; otherwise Supervised becomes unrestricted.
      const extensionPath = yield* provideCacheFs(
        materializeExtension(host.paths.providerStatusCacheDir),
      );
      const resolvedLaunchArgs = configuredPiLaunchArgs(options.settings);
      if (!resolvedLaunchArgs.ok) {
        return yield* protocolError(resolvedLaunchArgs.message);
      }
      const sessionEnvironment = scopeModelServiceEnvironment(
        {
          ...piEnvironment(options.settings, options.environment),
          ...ProviderAdapter.runtimePolicyEnvironment(input.runtimePolicy),
        },
        input.providerSessionId,
      );
      const launch = buildLaunch({
        modelSelection: input.modelSelection,
        launchArgs: resolvedLaunchArgs.args,
        environment: sessionEnvironment,
        mcpSession,
        extensionPath,
        runtimeMode: input.runtimePolicy.runtimeMode,
      });
      const sessionArgs = options.runtime?.sessionLaunchArgs
        ? yield* provideCacheFs(
            options.runtime.sessionLaunchArgs(
              launch.args,
              input.modelSelection,
              host.paths.providerStatusCacheDir,
            ),
          )
        : launch.args;
      const startConnection = Effect.fnUntraced(function* () {
        const connectionScope = yield* Scope.fork(scope, "sequential");
        return yield* Effect.gen(function* () {
          const scopedLaunch = yield* agentScope.wrap({
            command: options.settings.binaryPath || options.runtime?.label.toLowerCase() || "pi",
            args: sessionArgs,
            name: options.runtime?.label.toLowerCase() ?? "pi",
            threadId: input.threadId,
            env: launch.env,
          });
          // Finalizers run in reverse order: reap detached work after terminating Pi.
          const scopeUnit = scopedLaunch.unit;
          const stopper = createScopeStopper(agentScope, scopeUnit);
          yield* Effect.addFinalizer(() => stopper.stop());
          const connection: PiRpcConnection = yield* connect({
            hold: (pid) =>
              scopeUnit === undefined
                ? trackAgentProcess(
                    agentScope,
                    connectionScope,
                    pid,
                    options.runtime?.label.toLowerCase() ?? "pi",
                    input.threadId,
                  )
                : agentScope.hold(scopeUnit, pid),
            command: scopedLaunch.command,
            args: scopedLaunch.args,
            cwd,
            env: launch.env,
          }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: PI_PROVIDER,
                  providerSessionId: input.providerSessionId,
                  cause,
                }),
            ),
          );
          // Finalizers run in reverse order: this precedes the connection's own kill.
          yield* Effect.addFinalizer(() => Effect.sync(stopper.beginTeardown));
          if (host.trackAgent !== undefined) {
            yield* Effect.acquireRelease(Effect.sync(host.trackAgent), (release) =>
              Effect.sync(release),
            );
          }
          // Detached children can keep stdout open after Pi exits.
          if (scopeUnit !== undefined) {
            yield* connection.exited.pipe(
              Effect.matchEffect({
                onFailure: (error) => stopper.stop(exitSignalFromCause(error.cause) === "SIGKILL"),
                onSuccess: () => stopper.stop(false),
              }),
              Effect.forkIn(connectionScope),
            );
          }
          return {
            connection: {
              ...connection,
              terminate: Effect.sync(stopper.beginTeardown).pipe(
                Effect.andThen(connection.terminate),
              ),
            },
            scope: connectionScope,
          };
        }).pipe(
          Effect.provideService(Scope.Scope, connectionScope),
          Effect.onExit((exit) =>
            Exit.isFailure(exit) ? Scope.close(connectionScope, exit) : Effect.void,
          ),
        );
      });
      let started = yield* startConnection();
      let connection = started.connection;
      if (input.runtimePolicy.interactionMode === "plan" && options.runtime?.plan !== undefined) {
        const supported = yield* options.runtime.plan
          .supported(connection)
          .pipe(Effect.orElseSucceed(() => false));
        if (!supported) {
          yield* Scope.close(started.scope, Exit.void);
          return yield* protocolError(`${providerLabel} does not support dedicated Plan mode`);
        }
      }
      const now = yield* DateTime.now;
      let sessionEntity: OrchestrationV2ProviderSession = {
        id: input.providerSessionId,
        driver: PI_PROVIDER,
        providerInstanceId: options.instanceId,
        status: "ready",
        cwd,
        model: input.modelSelection.model,
        capabilities,
        extensionStatuses: [],
        extensionWidgets: [],
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error | Cause.Done
      >();
      const pendingPrompts = new Map<string, PendingPiPrompt>();
      const sessionApprovals = new Set<string>();
      const syntheticSessionApprovalCache =
        options.runtime?.syntheticSessionApprovalCache !== false;
      const finishedPromptRequests = new Set<string>();
      const rememberFinishedPrompt = (requestId: string) => {
        finishedPromptRequests.add(requestId);
        if (finishedPromptRequests.size > 512) {
          const first = finishedPromptRequests.values().next().value;
          if (first !== undefined) finishedPromptRequests.delete(first);
        }
      };
      // Settled async runs' coordinator turns, by provider turn, until Pi's completion wake is
      // dispatched; releasing them earlier lets a finished delegate's process close first.
      const piAsyncRuns = new Map<string, ActivePiTurn>();
      let latestAsyncRuns: ReadonlyArray<unknown> = [];
      const asyncCompletionWakeHolds = new Map<
        OrchestrationV2ProviderTurn["id"],
        OrchestrationV2ProviderThread["id"]
      >();
      // In-flight tool calls by toolCallId so updates/completions after their turn settles still
      // land on the originating turn item (e.g. backgrounded nested calls via ctx.executeTool).
      const openTools = new Map<string, ActivePiTurn>();
      // Subagents a `subagent` call showed as running, by call and task key, until they finish.
      const openSubagentTasks = new Map<string, Map<string, OpenPiSubagentTask>>();
      const hasOutlivedOpenTools = (providerThreadId?: OrchestrationV2ProviderThread["id"]) => {
        const currentTurn = threadState?.activeTurn ?? null;
        for (const toolTurn of openTools.values()) {
          if (toolTurn === currentTurn) continue;
          if (
            providerThreadId === undefined ||
            toolTurn.turnInput.providerThread.id === providerThreadId
          ) {
            return true;
          }
        }
        return false;
      };
      // Pi can settle immediately after dialog response; serialize so terminal cannot overtake request resolution.
      const sessionEventPermit = yield* Semaphore.make(1);
      let threadState: PiThreadState | null = null;
      let registrationAttempted = false;
      let registrationInProgress = false;
      let turnStarting = false;
      let modelHandoffInFlight = false;
      let historyInProgress: symbol | null = null;
      let lastNativeThreadId: string | null = null;
      let stopRequested = false;
      let unsolicitedActivityDetected = false;
      let runtimeRetired = false;
      // Open while registration's lifecycle request may terminate Pi, so the pump awaits its replacement.
      let registrationLifecycle: Deferred.Deferred<void> | null = null;
      let pendingWake: PiWake | null = null;
      let extensionStatusReset: {
        previous: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]>;
        readonly touched: Set<string>;
        readonly ready: Deferred.Deferred<void, ProviderAdapter.ProviderAdapterProtocolError>;
      } | null = null;
      let rollbackBarrier: Deferred.Deferred<
        void,
        ProviderAdapter.ProviderAdapterProtocolError
      > | null = null;
      let closed = false;
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          closed = true;
          turnStarting = false;
          modelHandoffInFlight = false;
          sessionEntity = { ...sessionEntity, extensionStatuses: [] };
          pendingWake = null;
          if (extensionStatusReset !== null)
            yield* Deferred.fail(
              extensionStatusReset.ready,
              protocolError("Pi session closed during status reset"),
            );
          if (rollbackBarrier !== null)
            yield* Deferred.fail(
              rollbackBarrier,
              protocolError("Pi session closed during rollback"),
            );
        }),
      );
      let appliedModel: string | null = null;
      let appliedThinking: string | null = null;
      let serviceTierMayBeSet = false;
      let appliedSessionName: string | null = null;
      const outOfTurnExtensionErrors: Array<PiRpcRecord> = [];
      let lastKnownLeaf: string | null = null;
      // Failed get_entries leaves an untrustworthy turn boundary; re-sync the cursor on next capture.
      let leafCursorStale = false;
      // Pi has no unset commands; capture initial defaults so Pi default can replay them.
      let baselineModel: { provider: string; modelId: string } | null = null;
      let baselineThinking: string | null = null;
      let contextWindow: number | null = null;
      // Where Pi compacts for its current model; null while unreported or auto-compaction is off.
      // Only background compaction reads it, so usage and the context meter stay as before.
      let compactionPoint: { readonly model: string; readonly tokens: number } | null = null;
      // Models a copy without extensions cannot load, such as ones an extension registers.
      const copyUnsupportedModels = new Set<string>();
      const modelContextWindows = new Map<string, number>();
      let discoveredModels: ReadonlyArray<unknown> | null = null;
      // Prompt ACKs lack IDs; retain session send order and ownership so late ACKs cannot affect new turns.
      const pendingPromptResponses: Array<PiPromptSend> = [];
      const pendingCompactResponses: Array<{
        readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
        readonly kind: "turn_start" | "steer";
      }> = [];
      // Pi rejects every prompt while it compacts, including compaction an
      // extension starts after the turn settled. Hold prompts until it ends.
      let nativeCompacting = false;
      // Whether T3's extension may hold a prepared summary. Extension commands run even
      // mid-compaction, so clears wait for compaction_end, which clears any summary: the
      // scheduler forgets its copy on every compaction, and a failed one leaves it installed.
      let preparedMayBeInstalled = false;
      let nativeCompactions = 0;
      const preparedHandOffPermit = Semaphore.makeUnsafe(1);
      // Whether this adapter turned on the extension's compaction point reports.
      let compactionPointReporting = false;
      const heldPrompts: Array<PiPromptSend> = [];
      // Prompts sent before the pump observed compaction_start are rejected
      // after it; they precede every prompt held since.
      let rejectedHeldCount = 0;

      const sendPrompt = Effect.fnUntraced(function* (prompt: PiPromptSend) {
        if (nativeCompacting) {
          heldPrompts.push(prompt);
          return;
        }
        if (
          PI_PROVIDER === "pi" &&
          prompt.inlineContextLength &&
          typeof prompt.record.message === "string"
        ) {
          yield* connection.send({
            type: "prompt",
            id: `${prompt.providerTurnId}-inline-context`,
            message: `/${PI_T3_INLINE_CONTEXT_COMMAND} ${prompt.inlineContextLength} ${prompt.record.message.length}`,
          });
        }
        yield* connection.send(prompt.record);
        pendingPromptResponses.push(prompt);
      });
      // A just-released prompt has not started its run yet, so a settle probe
      // racing it would see Pi idle. Its ack re-arms the probe instead.
      let releasedPromptTurnId: OrchestrationV2ProviderTurn["id"] | null = null;
      // Extensions can notify or send displayable messages after the turn that caused them settles.
      const extensionOutputTurn = (state: PiThreadState | null) =>
        state?.activeTurn ?? state?.settledTurn ?? null;

      const compactRpcRecord = (command: PiCompactCommand): PiRpcRecord =>
        command.customInstructions === undefined
          ? { type: "compact" }
          : { type: "compact", customInstructions: command.customInstructions };

      const emit = (event: ProviderAdapter.ProviderAdapterV2Event) =>
        Queue.offer(events, event).pipe(Effect.asVoid);

      const emitSteerStatus = (
        turn: ActivePiTurn,
        messageId: MessageId,
        status: "pending" | "completed" | "cancelled",
        atPromptStart = false,
      ) =>
        emit({
          type: "steer.updated",
          driver: PI_PROVIDER,
          threadId: turn.turnInput.threadId,
          runId: turn.turnInput.runId,
          messageId,
          status,
          ...(atPromptStart ? { atPromptStart: true } : {}),
        });

      const updateProviderSession =
        /* Provider events include streaming deltas; avoid a span for each update. */
        Effect.fnUntraced(function* (
          status: OrchestrationV2ProviderSession["status"],
          lastError: string | null = sessionEntity.lastError,
        ) {
          const updatedAt = yield* DateTime.now;
          sessionEntity = {
            ...sessionEntity,
            status,
            lastError,
            updatedAt,
            ...(status === "stopped" || runtimeRetired || unsolicitedActivityDetected
              ? { extensionStatuses: [], extensionWidgets: [], omoBrowserState: null }
              : {}),
          };
          yield* emit({
            type: "provider_session.updated",
            driver: PI_PROVIDER,
            providerSession: sessionEntity,
          });
        });

      const reportStartupPhase = Effect.fn("PiAdapterV2.reportStartupPhase")(function* (
        phase: string | undefined,
      ) {
        if (sessionEntity.startupPhase === phase) return;
        const { startupPhase: _reported, ...current } = sessionEntity;
        sessionEntity = {
          ...current,
          ...(phase === undefined ? {} : { startupPhase: phase }),
          updatedAt: yield* DateTime.now,
        };
        yield* emit({
          type: "provider_session.updated",
          driver: PI_PROVIDER,
          providerSession: sessionEntity,
        });
      });
      const reportingResume = <A, E, R>(resume: Effect.Effect<A, E, R>) =>
        reportStartupPhase("resume").pipe(
          Effect.andThen(resume),
          Effect.ensuring(Effect.suspend(() => reportStartupPhase(undefined))),
        );

      const updateExtensionStatus = Effect.fnUntraced(function* (event: PiRpcRecord) {
        if (
          closed ||
          stopRequested ||
          runtimeRetired ||
          unsolicitedActivityDetected ||
          sessionEntity.status === "stopped"
        )
          return;
        const key = recordString(event, "statusKey");
        const rawText = recordField(event, "statusText");
        if (
          key === undefined ||
          key.trim().length === 0 ||
          key.length > MAX_EXTENSION_STATUS_KEY_LENGTH ||
          (rawText !== undefined && typeof rawText !== "string")
        )
          return;
        const text =
          typeof rawText === "string"
            ? NodeUtil.stripVTControlCharacters(
                rawText.slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH * 4),
              )
                .replaceAll(/\p{Cc}/gu, " ")
                .trim()
                .slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH)
            : "";
        const statuses = sessionEntity.extensionStatuses ?? [];
        if (extensionStatusReset?.previous.some((status) => status.key === key)) {
          extensionStatusReset.touched.add(key);
        }
        const index = statuses.findIndex((status) => status.key === key);
        if (
          index < 0
            ? text.length === 0 || statuses.length >= MAX_EXTENSION_STATUSES
            : statuses[index]?.text === text
        )
          return;
        sessionEntity = {
          ...sessionEntity,
          extensionStatuses:
            text.length === 0
              ? statuses.filter((status) => status.key !== key)
              : index < 0
                ? [...statuses, { key, text }]
                : statuses.map((status) => (status.key === key ? { key, text } : status)),
        };
        yield* updateProviderSession(sessionEntity.status);
      });

      const clearExtensionStatuses = Effect.fn("PiAdapter.clearExtensionStatuses")(function* () {
        if (sessionEntity.extensionStatuses?.length === 0) return;
        sessionEntity = { ...sessionEntity, extensionStatuses: [] };
        yield* updateProviderSession(sessionEntity.status);
      });

      const refreshNativeStatus = Effect.fnUntraced(function* () {
        const nativeStatus = options.runtime?.nativeStatus;
        if (nativeStatus === undefined) return;
        if (
          closed ||
          stopRequested ||
          runtimeRetired ||
          unsolicitedActivityDetected ||
          sessionEntity.status === "stopped" ||
          extensionStatusReset !== null
        )
          return;
        const reported = yield* nativeStatus
          .read(connection)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (reported === undefined) return;
        const managed = reported.flatMap((entry) => {
          const key = entry.key.trim().slice(0, MAX_EXTENSION_STATUS_KEY_LENGTH);
          const text = entry.text.trim().slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH);
          return key.length > 0 && text.length > 0 ? [{ key, text }] : [];
        });
        const current = sessionEntity.extensionStatuses ?? [];
        const kept = current.filter((status) => !status.key.startsWith(nativeStatus.keyPrefix));
        const merged = [...kept, ...managed].slice(0, MAX_EXTENSION_STATUSES);
        if (
          current.length === merged.length &&
          current.every(
            (status, index) =>
              status.key === merged[index]?.key && status.text === merged[index]?.text,
          )
        )
          return;
        sessionEntity = { ...sessionEntity, extensionStatuses: merged };
        yield* updateProviderSession(sessionEntity.status);
      });

      const clearExtensionWidgets = Effect.fn("PiAdapter.clearExtensionWidgets")(function* () {
        if ((sessionEntity.extensionWidgets?.length ?? 0) === 0) return;
        sessionEntity = { ...sessionEntity, extensionWidgets: [] };
        yield* updateProviderSession(sessionEntity.status);
      });

      const clearOmoBrowserState = Effect.fn("PiAdapter.clearOmoBrowserState")(function* () {
        if (sessionEntity.omoBrowserState == null) return;
        sessionEntity = { ...sessionEntity, omoBrowserState: null };
        yield* updateProviderSession(sessionEntity.status);
      });

      const updateProviderThread =
        /* Provider events include streaming deltas; avoid a span for each update. */
        Effect.fnUntraced(function* (
          state: PiThreadState,
          patch: Partial<OrchestrationV2ProviderThread>,
          retainedNativeTurnIds?: ReadonlyArray<string>,
        ) {
          const updatedAt = yield* DateTime.now;
          state.providerThread = { ...state.providerThread, ...patch, updatedAt };
          yield* emit({
            type: "provider_thread.updated",
            driver: PI_PROVIDER,
            providerThread: state.providerThread,
            ...(retainedNativeTurnIds === undefined ? {} : { retainedNativeTurnIds }),
          });
        });

      const itemOrdinal = (turn: ActivePiTurn, nativeItemId: string): number => {
        const existing = turn.itemOrdinals.get(nativeItemId);
        if (existing !== undefined) return existing;
        const ordinal = turn.nextItemOrdinal++;
        turn.itemOrdinals.set(nativeItemId, ordinal);
        return ordinal;
      };

      const replaceConnection = Effect.fnUntraced(function* () {
        yield* Scope.close(started.scope, Exit.void);
        yield* sessionEventPermit.withPermits(1)(cancelPendingPrompts(yield* DateTime.now));
        started = yield* startConnection().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        connection = started.connection;
        // The replaced Pi's compaction never ends, so prompts it held would wait forever.
        yield* sessionEventPermit.withPermits(1)(
          Effect.sync(() => {
            nativeCompacting = false;
            preparedMayBeInstalled = false;
            compactionPointReporting = false;
            rejectedHeldCount = 0;
            heldPrompts.length = 0;
          }),
        );
      });

      const request = (record: PiRpcRecord, timeoutMs = PI_REQUEST_TIMEOUT_MS) =>
        connection.request(record, timeoutMs);

      const restoredNativeState = Effect.fnUntraced(function* () {
        let state = yield* request({ type: "get_state" });
        for (
          let attempt = 1;
          attempt < SETTLE_PROBE_BUSY_MAX_ATTEMPTS && nativeSessionRestoring(state);
          attempt++
        ) {
          yield* Effect.sleep(settleProbeBusyDelay(attempt));
          state = yield* request({ type: "get_state" });
        }
        return state;
      });

      const historyError = (code: string, detail: string) =>
        protocolError("[" + code + "] " + detail, { errorCode: code });

      const readHistory = Effect.fnUntraced(function* () {
        const entries: OmoHistoryEntry[] = [];
        let since: string | undefined;
        let leafId: string | null = null;
        const seen = new Set<string>();
        while (true) {
          const page = yield* request({
            type: "get_entries",
            limit: 500,
            ...(since === undefined ? {} : { since }),
          });
          const leaf = recordField(page, "leafId");
          const rows = recordField(page, "entries");
          if ((typeof leaf !== "string" && leaf !== null) || !Array.isArray(rows))
            return yield* protocolError(`Invalid ${providerLabel} history page`);
          if (since !== undefined && leaf !== leafId)
            return yield* historyError(
              "stale_leaf",
              `The ${providerLabel} session changed while reading its history`,
            );
          leafId = leaf;
          for (const row of rows) {
            const entry = readOmoHistoryEntry(row);
            if (entry === null || seen.has(entry[0]))
              return yield* protocolError(`Invalid ${providerLabel} history entry`);
            seen.add(entry[0]);
            entries.push(entry);
          }
          if (recordField(page, "hasMore") !== true) return { entries, leafId };
          const next = recordString(page, "nextSince");
          if (next === undefined || next === since || next !== entries.at(-1)?.[0])
            return yield* protocolError(`Invalid ${providerLabel} history cursor`);
          since = next;
        }
      });

      const nativeSubagentConsole = Effect.fn("PiAdapter.nativeSubagentConsole")(
        function* (control: {
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly nativeTaskId: string;
          readonly requestedAt?: NonNullable<OrchestrationV2Subagent["startedAt"]>;
          readonly action: "inspect" | "send" | "redispatch" | "stop";
          readonly message?: string;
          readonly transcriptFromByte?: number;
        }) {
          const name = options.runtime?.nativeSubagents?.consoleRequestName;
          const state = threadState;
          const inputThread = control.providerThread;
          const nativeThreadId = inputThread.nativeThreadRef?.nativeId;
          if (
            name === undefined ||
            state === null ||
            nativeThreadId == null ||
            state.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
            state.providerThread.id !== inputThread.id ||
            state.providerThread.appThreadId !== inputThread.appThreadId ||
            state.providerThread.providerInstanceId !== inputThread.providerInstanceId
          ) {
            return yield* protocolError(
              "This provider session does not own the requested subagent.",
            );
          }
          return yield* request(
            {
              type: "extension_request",
              name,
              data: {
                nativeThreadId,
                taskId: control.nativeTaskId,
                action: control.action,
                requestedAt:
                  control.requestedAt === undefined
                    ? undefined
                    : DateTime.toEpochMillis(control.requestedAt),
                message: control.message,
                ...(control.transcriptFromByte === undefined
                  ? {}
                  : { transcriptFromByte: control.transcriptFromByte }),
              },
            },
            10_000,
          ).pipe(
            Effect.mapError((cause) =>
              protocolError(
                cause._tag === "PiRpcError" && cause.detail !== undefined
                  ? cause.detail
                  : `${providerLabel} did not confirm the subagent action. Check its details before trying again.`,
              ),
            ),
          );
        },
        (effect) => sessionEventPermit.withPermits(1)(effect),
      );

      const nativeHandoff = Effect.fn("PiAdapter.nativeHandoff")(function* (control: {
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly local?: boolean;
        readonly customInstructions?: string;
      }) {
        const name = options.runtime?.nativeHandoff?.requestName;
        const state = threadState;
        const inputThread = control.providerThread;
        const nativeThreadId = inputThread.nativeThreadRef?.nativeId;
        if (
          name === undefined ||
          state === null ||
          nativeThreadId == null ||
          state.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
          state.providerThread.id !== inputThread.id ||
          state.providerThread.appThreadId !== inputThread.appThreadId ||
          state.providerThread.providerInstanceId !== inputThread.providerInstanceId
        ) {
          return yield* protocolError("This provider session does not own the requested handoff.");
        }
        const handoffRequest = () =>
          request(
            {
              type: "extension_request",
              name,
              data: {
                nativeThreadId,
                ...(control.local === undefined ? {} : { local: control.local }),
                ...(control.customInstructions === undefined
                  ? {}
                  : { customInstructions: control.customInstructions }),
              },
            },
            110_000,
          ).pipe(
            Effect.mapError((cause) =>
              protocolError(
                cause._tag === "PiRpcError" && cause.detail !== undefined
                  ? cause.detail
                  : `${providerLabel} did not complete the handoff.`,
              ),
            ),
          );
        if (control.local === true) return yield* handoffRequest();
        return yield* Effect.acquireUseRelease(
          Effect.suspend(() => {
            const current = threadState;
            if (modelHandoffInFlight)
              return Effect.fail(
                protocolError(
                  `${providerLabel} is already generating a handoff; try again when it finishes.`,
                ),
              );
            if (turnStarting || current === null || current.activeTurn !== null)
              return Effect.fail(
                protocolError("Cannot generate a handoff while a turn is active."),
              );
            modelHandoffInFlight = true;
            return Effect.succeed(true);
          }),
          () => handoffRequest(),
          () =>
            Effect.sync(() => {
              modelHandoffInFlight = false;
            }),
        );
      });

      const nativeSideQuestion = Effect.fn("PiAdapter.nativeSideQuestion")(
        function* (control: {
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly action: "ask" | "cancel" | "history";
          readonly question?: string;
          readonly recordId?: string;
          readonly inject?: boolean;
        }) {
          const name = options.runtime?.nativeSideQuestions?.requestName;
          const state = threadState;
          const inputThread = control.providerThread;
          const nativeThreadId = inputThread.nativeThreadRef?.nativeId;
          if (
            name === undefined ||
            state === null ||
            nativeThreadId == null ||
            state.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
            state.providerThread.id !== inputThread.id ||
            state.providerThread.appThreadId !== inputThread.appThreadId ||
            state.providerThread.providerInstanceId !== inputThread.providerInstanceId
          ) {
            return yield* protocolError(
              "This provider session does not own the requested side question.",
            );
          }
          return yield* request(
            {
              type: "extension_request",
              name,
              data: {
                nativeThreadId,
                action: control.action,
                ...(control.question === undefined ? {} : { question: control.question }),
                ...(control.recordId === undefined ? {} : { recordId: control.recordId }),
                ...(control.inject === undefined ? {} : { inject: control.inject }),
              },
            },
            30_000,
          ).pipe(
            Effect.mapError((cause) =>
              protocolError(
                cause._tag === "PiRpcError" && cause.detail !== undefined
                  ? cause.detail
                  : `${providerLabel} did not answer the side question request.`,
              ),
            ),
          );
        },
        (effect) => sessionEventPermit.withPermits(1)(effect),
      );

      const applyRuntimePolicy = (
        policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
        context?: { readonly continuation?: boolean },
      ) => options.runtime?.applyRuntimePolicy?.(connection, policy, context) ?? Effect.void;

      const nonNegativeInteger = (input: unknown, key: string): number | undefined => {
        const value = recordNumber(input, key);
        return value === undefined ? undefined : Math.max(0, Math.trunc(value));
      };

      // Pi counts uncached input, cache reads and cache writes separately; input includes all three.
      const piMessageTokenUsage = (usage: unknown): PiMessageTokenUsage => {
        const uncachedInputTokens = nonNegativeInteger(usage, "input");
        const cachedInputTokens = nonNegativeInteger(usage, "cacheRead");
        const outputTokens = nonNegativeInteger(usage, "output");
        return {
          ...(uncachedInputTokens === undefined
            ? {}
            : {
                inputTokens:
                  uncachedInputTokens +
                  (cachedInputTokens ?? 0) +
                  (nonNegativeInteger(usage, "cacheWrite") ?? 0),
              }),
          ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          ...(outputTokens === undefined ? {} : { outputTokens }),
        };
      };

      const piReportedCostUsd = (usage: unknown): number | undefined => {
        const total = recordNumber(recordField(usage, "cost"), "total");
        return total !== undefined && total > 0 ? total : undefined;
      };

      const piMessageModel = (message: unknown): string | undefined => {
        const field = (key: string): string | undefined => {
          const value = recordString(message, key)?.trim();
          return value !== undefined && value.length > 0 ? value : undefined;
        };
        const provider = field("provider");
        const model = field("model");
        const rateModel = field("responseModel") ?? field("upstreamModel") ?? model;
        if (rateModel === undefined) return undefined;
        if (provider === undefined) return rateModel;
        const selected = provider === "cox" && model !== undefined ? model : rateModel;
        return selected.startsWith(`${provider}/`) ? selected : `${provider}/${selected}`;
      };

      const piStreamingUsage = (usage: unknown, model: string | undefined): PiStreamingUsage => ({
        input: nonNegativeInteger(usage, "input"),
        cacheRead: nonNegativeInteger(usage, "cacheRead") ?? 0,
        cacheWrite: nonNegativeInteger(usage, "cacheWrite") ?? 0,
        output: nonNegativeInteger(usage, "output"),
        costUsd: piReportedCostUsd(usage),
        model,
      });

      const addMessageUsage = (turn: ActivePiTurn, message: unknown, usage: unknown) => {
        const messageId = recordString(message, "id")?.trim();
        const responseId = recordString(message, "responseId")?.trim();
        const messageKey =
          messageId !== undefined && messageId.length > 0
            ? `id:${messageId}`
            : responseId !== undefined && responseId.length > 0
              ? `response:${responseId}`
              : undefined;
        if (messageKey !== undefined) {
          if (turn.countedMessageKeys.has(messageKey)) return;
          turn.countedMessageKeys.add(messageKey);
        }
        const model = piMessageModel(message) ?? turn.currentMessageModel;
        if (model !== undefined) turn.usage.models.add(model);
        const costUsd = piReportedCostUsd(usage);
        turn.usage.messages += 1;
        if (costUsd !== undefined) {
          turn.usage.costUsd += costUsd;
          turn.usage.costCounted += 1;
        }
        const input = nonNegativeInteger(usage, "input");
        const output = nonNegativeInteger(usage, "output");
        if (input === undefined || output === undefined) return;
        turn.usage.counted += 1;
        turn.usage.input += input;
        turn.usage.cacheRead += nonNegativeInteger(usage, "cacheRead") ?? 0;
        turn.usage.cacheWrite += nonNegativeInteger(usage, "cacheWrite") ?? 0;
        turn.usage.output += output;
      };

      const turnTokenUsage = (
        turn: ActivePiTurn,
        status: OrchestrationV2ProviderTurn["status"],
      ): TurnTokenUsage => {
        const { usage } = turn;
        const models = usage.models.size === 0 ? undefined : [...usage.models];
        if (usage.counted === 0) {
          return {
            usageScope: "main_agent",
            usageStatus: "unavailable",
            hasSubagents: turn.usedSubagents,
            ...(models === undefined ? {} : { models }),
          };
        }
        const costUsd =
          usage.messages > 0 &&
          usage.costCounted === usage.messages &&
          Number.isFinite(usage.costUsd)
            ? usage.costUsd
            : undefined;
        return {
          usageScope: "main_agent",
          usageStatus:
            status === "completed" && usage.counted === usage.messages ? "complete" : "partial",
          inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
          cachedInputTokens: usage.cacheRead,
          cacheCreationTokens: usage.cacheWrite,
          outputTokens: usage.output,
          ...(costUsd === undefined ? {} : { costUsd }),
          ...(models === undefined ? {} : { models }),
          hasSubagents: turn.usedSubagents,
        };
      };

      const partialTurnTokenUsage = (turn: ActivePiTurn): TurnTokenUsage | undefined => {
        const { usage, streamingUsage } = turn;
        if (usage.counted === 0 && streamingUsage === undefined) return undefined;
        const streamingInput =
          streamingUsage?.input === undefined
            ? undefined
            : streamingUsage.input + streamingUsage.cacheRead + streamingUsage.cacheWrite;
        const inputTokens =
          usage.counted > 0
            ? usage.input + usage.cacheRead + usage.cacheWrite + (streamingInput ?? 0)
            : streamingInput;
        const outputTokens =
          usage.counted > 0 ? usage.output + (streamingUsage?.output ?? 0) : streamingUsage?.output;
        const baseCostComplete = usage.costCounted === usage.messages;
        const rawCostUsd =
          streamingUsage === undefined
            ? usage.messages > 0 && baseCostComplete
              ? usage.costUsd
              : undefined
            : baseCostComplete && streamingUsage.costUsd !== undefined
              ? usage.costUsd + streamingUsage.costUsd
              : undefined;
        const costUsd =
          rawCostUsd !== undefined && Number.isFinite(rawCostUsd) ? rawCostUsd : undefined;
        const models = new Set(usage.models);
        if (streamingUsage?.model !== undefined) models.add(streamingUsage.model);
        return {
          usageScope: "main_agent",
          usageStatus: "partial",
          ...(inputTokens === undefined
            ? {}
            : {
                inputTokens,
                cachedInputTokens: usage.cacheRead + (streamingUsage?.cacheRead ?? 0),
                cacheCreationTokens: usage.cacheWrite + (streamingUsage?.cacheWrite ?? 0),
              }),
          ...(outputTokens === undefined ? {} : { outputTokens }),
          ...(costUsd === undefined ? {} : { costUsd }),
          ...(models.size === 0 ? {} : { models: [...models] }),
          hasSubagents: turn.usedSubagents,
        };
      };

      const rememberModelContextWindow = (model: unknown): number | null => {
        const provider = recordString(model, "provider");
        const id = recordString(model, "id");
        const capacity = nonNegativeInteger(model, "contextWindow");
        if (provider !== undefined && id !== undefined && capacity !== undefined && capacity > 0) {
          modelContextWindows.set(`${provider}/${id}`, capacity);
          return capacity;
        }
        return null;
      };

      const lifecycleRequest = Effect.fn("PiAdapter.lifecycleRequest")(
        function* (record: PiRpcRecord) {
          if (extensionStatusReset !== null)
            return yield* protocolError("A Pi session lifecycle request is already pending");
          const reset = {
            previous: sessionEntity.extensionStatuses ?? [],
            touched: new Set<string>(),
            ready: yield* Deferred.make<void, ProviderAdapter.ProviderAdapterProtocolError>(),
          };
          extensionStatusReset = reset;
          return yield* Effect.gen(function* () {
            if (
              !(yield* Queue.offer(connection.events, { type: "t3.extension_status_reset", reset }))
            )
              return yield* protocolError("Pi transport closed during status reset");
            yield* Deferred.await(reset.ready);
            const result = yield* request(record, PI_SESSION_TIMEOUT_MS);
            if (recordField(result, "cancelled") === true) {
              yield* sessionEventPermit.withPermits(1)(
                Effect.gen(function* () {
                  if (closed || stopRequested) return;
                  const current = sessionEntity.extensionStatuses ?? [];
                  const restored = reset.previous.flatMap((status) => {
                    if (!reset.touched.has(status.key)) return [status];
                    const updated = current.find((candidate) => candidate.key === status.key);
                    return updated === undefined ? [] : [updated];
                  });
                  restored.push(
                    ...current.filter(
                      (status) => !reset.previous.some((previous) => previous.key === status.key),
                    ),
                  );
                  const statuses = restored.slice(0, MAX_EXTENSION_STATUSES);
                  if (
                    statuses.length === current.length &&
                    statuses.every(
                      (status, index) =>
                        status.key === current[index]?.key && status.text === current[index]?.text,
                    )
                  )
                    return;
                  sessionEntity = { ...sessionEntity, extensionStatuses: statuses };
                  yield* updateProviderSession(sessionEntity.status);
                }),
              );
            }
            return result;
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (extensionStatusReset === reset) extensionStatusReset = null;
              }),
            ),
          );
        },
        (effect, record) =>
          effect.pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Pi session lifecycle request failed", {
                providerSessionId: input.providerSessionId,
                operation: record["type"],
                errorTag: error._tag,
              }),
            ),
            Effect.tapError((error) =>
              error._tag === "PiRpcError" || error._tag === "PiRpcTimeoutError"
                ? connection.terminate
                : Effect.void,
            ),
            Effect.onInterrupt(() => connection.terminate),
          ),
      );

      const tokenUsageFromStats = (
        stats: unknown,
        fallbackUsedTokens: number | null,
        messageUsage: PiMessageTokenUsage | undefined,
        updatedAt: DateTime.Utc,
      ): OrchestrationV2ProviderTurnTokenUsage | undefined => {
        const contextUsage = recordField(stats, "contextUsage");
        const maxTokens = nonNegativeInteger(contextUsage, "contextWindow");
        const usedTokens =
          nonNegativeInteger(contextUsage, "tokens") ?? fallbackUsedTokens ?? undefined;
        if (usedTokens === undefined || maxTokens === undefined || maxTokens === 0)
          return undefined;
        // Stats `tokens` are whole-session totals; the breakdown comes from the turn's last message.
        return { usedTokens, maxTokens, ...messageUsage, updatedAt: DateTime.formatIso(updatedAt) };
      };

      const readTokenUsage = (turn: ActivePiTurn, updatedAt: DateTime.Utc) =>
        request({ type: "get_session_stats" }, 2_000).pipe(
          Effect.map((stats) =>
            tokenUsageFromStats(
              stats,
              turn.latestCompactionAfterTokens,
              turn.lastMessageUsage,
              updatedAt,
            ),
          ),
          Effect.orElseSucceed(() => undefined),
        );

      /**
       * Pi attaches the current message's cumulative usage to every streaming update (0.84.2+).
       */
      const reportLiveUsage =
        /* Provider events include streaming deltas; avoid a span for each update. */
        Effect.fnUntraced(function* (
          turn: ActivePiTurn,
          usage: unknown,
          live?: { readonly model: string | undefined },
        ) {
          const usedTokens = nonNegativeInteger(usage, "totalTokens");
          if (usedTokens !== undefined && usedTokens > 0) {
            turn.lastMessageUsage = piMessageTokenUsage(usage);
          }
          if (live !== undefined) {
            turn.streamingUsage =
              usedTokens !== undefined && usedTokens > 0
                ? piStreamingUsage(usage, live.model)
                : undefined;
          }
          if (
            usedTokens === undefined ||
            usedTokens === 0 ||
            usedTokens === turn.lastLiveUsedTokens ||
            contextWindow === null ||
            contextWindow === 0
          ) {
            return;
          }
          turn.lastLiveUsedTokens = usedTokens;
          const updatedAt = yield* DateTime.now;
          const partialUsage = partialTurnTokenUsage(turn);
          yield* emit({
            type: "provider_turn.updated",
            driver: PI_PROVIDER,
            threadId: turn.turnInput.threadId,
            providerTurn: {
              ...turn.providerTurn,
              tokenUsage: {
                usedTokens,
                maxTokens: contextWindow,
                ...turn.lastMessageUsage,
                updatedAt: DateTime.formatIso(updatedAt),
              },
              ...(partialUsage === undefined ? {} : { turnTokenUsage: partialUsage }),
            },
          });
        });

      const baseItemFields = (
        turn: ActivePiTurn,
        nativeItemId: string,
        startedAt: DateTime.Utc,
        updatedAt: DateTime.Utc,
        parentNativeItemId?: string,
      ) => ({
        id: idAllocator.derive.turnItemFromProviderItem({
          driver: PI_PROVIDER,
          nativeItemId,
        }),
        threadId: turn.turnInput.threadId,
        runId: turn.turnInput.runId,
        nodeId: idAllocator.derive.nodeFromProviderItem({
          driver: PI_PROVIDER,
          nativeItemId,
        }),
        providerThreadId: turn.turnInput.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: providerRef(nativeItemId),
        parentItemId:
          parentNativeItemId === undefined
            ? null
            : idAllocator.derive.turnItemFromProviderItem({
                driver: PI_PROVIDER,
                nativeItemId: parentNativeItemId,
              }),
        ordinal: itemOrdinal(turn, nativeItemId),
        startedAt,
        updatedAt,
      });

      const emitItemNode = (
        turn: ActivePiTurn,
        nativeItemId: string,
        kind: OrchestrationV2ExecutionNode["kind"],
        status: OrchestrationV2ExecutionNode["status"],
        startedAt: DateTime.Utc,
        completedAt: DateTime.Utc | null,
        parentNativeItemId?: string,
      ) =>
        emit({
          type: "node.updated",
          driver: PI_PROVIDER,
          node: {
            id: idAllocator.derive.nodeFromProviderItem({
              driver: PI_PROVIDER,
              nativeItemId,
            }),
            threadId: turn.turnInput.threadId,
            runId: turn.turnInput.runId,
            parentNodeId:
              parentNativeItemId === undefined
                ? turn.turnInput.rootNodeId
                : idAllocator.derive.nodeFromProviderItem({
                    driver: PI_PROVIDER,
                    nativeItemId: parentNativeItemId,
                  }),
            rootNodeId: turn.turnInput.rootNodeId,
            kind,
            status,
            countsForRun: false,
            providerThreadId: turn.turnInput.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            nativeItemRef: providerRef(nativeItemId),
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt,
            completedAt,
          },
        });

      const planNodeId = (plan: PiPlanState) =>
        idAllocator.derive.nodeFromProviderItem({
          driver: PI_PROVIDER,
          nativeItemId: plan.nativeItemId,
        });

      const emitPlanUpdate = (plan: PiPlanState, status: PiPlanState["status"]) =>
        emit({
          type: "plan.updated",
          driver: PI_PROVIDER,
          plan: {
            id: plan.planId,
            threadId: plan.threadId,
            runId: plan.runId,
            nodeId: planNodeId(plan),
            kind: "proposed_plan",
            status,
            markdown: plan.markdown,
          },
        });

      const setPlanStatus = Effect.fnUntraced(function* (
        plan: PiPlanState,
        status: "completed" | "superseded",
      ) {
        if (plan.status === status || plan.status !== "draft") return;
        plan.status = status;
        yield* emitPlanUpdate(plan, status);
      });

      const emitProposedPlan = Effect.fnUntraced(function* (turn: ActivePiTurn, plan: PiPlanState) {
        const base = baseItemFields(turn, plan.nativeItemId, plan.startedAt, plan.startedAt);
        yield* emitItemNode(
          turn,
          plan.nativeItemId,
          "plan",
          "completed",
          plan.startedAt,
          plan.startedAt,
        );
        yield* emitPlanUpdate(plan, plan.status);
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...base,
            status: "completed",
            completedAt: plan.startedAt,
            title: null,
            type: "proposed_plan",
            planId: plan.planId,
            markdown: plan.markdown,
            streaming: false,
          },
        });
      });

      const emitTodoList = Effect.fnUntraced(function* (
        state: PiThreadState,
        snapshot: PiTodoSnapshot,
      ) {
        const turn = state.activeTurn;
        if (turn === null) {
          const threadId = state.providerThread.appThreadId;
          if (threadId === null) return;
          const signature = encodeTodoSteps(snapshot.steps);
          if (state.restoredTodoSignature === signature) return;
          state.restoredTodoSignature = signature;
          delete state.todoPublishedSignature;
          const key = `${options.instanceId}:${state.providerThread.id}:todo-snapshot`;
          yield* emit({
            type: "plan.updated",
            driver: PI_PROVIDER,
            plan: {
              id: PlanId.make(`plan:provider-snapshot:${encodeURIComponent(key)}`),
              threadId,
              runId: null,
              nodeId: idAllocator.derive.nodeFromProviderItem({
                driver: PI_PROVIDER,
                nativeItemId: key,
              }),
              kind: "todo_list",
              status: snapshot.steps.every((step) => step.status === "completed")
                ? "completed"
                : "active",
              steps: snapshot.steps,
            },
          });
          return;
        }
        if (!snapshot.hasList && !state.todoPublished) return;
        const signature = encodeTodoSteps(snapshot.steps);
        if (turn.todo?.signature === signature) return;
        if (
          turn.todo === undefined &&
          state.todoPublishedSignature === signature &&
          snapshot.steps.length > 0 &&
          snapshot.steps.every((step) => step.status === "completed")
        )
          return;
        const now = yield* DateTime.now;
        const todo = turn.todo ?? {
          planId: yield* idAllocator.allocate.plan({
            threadId: turn.turnInput.threadId,
            ...(turn.turnInput.runId === null ? {} : { runId: turn.turnInput.runId }),
            driver: PI_PROVIDER,
          }),
          startedAt: now,
          signature,
        };
        turn.todo = { ...todo, signature };
        delete state.restoredTodoSignature;
        state.todoPublished = true;
        state.todoPublishedSignature = signature;
        const nativeItemId = `${turn.providerTurn.id}:todo`;
        const base = baseItemFields(turn, nativeItemId, todo.startedAt, now);
        yield* emitItemNode(turn, nativeItemId, "todo_list", "completed", todo.startedAt, now);
        yield* emit({
          type: "plan.updated",
          driver: PI_PROVIDER,
          plan: {
            id: todo.planId,
            threadId: turn.turnInput.threadId,
            runId: turn.turnInput.runId,
            nodeId: base.nodeId,
            kind: "todo_list",
            status: snapshot.steps.every((step) => step.status === "completed")
              ? "completed"
              : "active",
            steps: snapshot.steps,
          },
        });
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...base,
            status: "completed",
            completedAt: now,
            type: "todo_list",
            title: "Todo list",
            planId: todo.planId,
            steps: snapshot.steps,
          },
        });
      });

      const acceptTodoSnapshot = Effect.fnUntraced(function* (
        state: PiThreadState,
        value: unknown,
      ) {
        const snapshot = options.runtime?.todo?.decode(value);
        if (
          threadState !== state ||
          snapshot === undefined ||
          snapshot.nativeThreadId !== state.providerThread.nativeThreadRef?.nativeId ||
          (state.todoSnapshot?.generation !== snapshot.generation &&
            state.todoGenerations?.has(snapshot.generation)) ||
          (snapshot.generation === state.todoSnapshot?.generation &&
            snapshot.revision < state.todoSnapshot.revision)
        )
          return;
        state.todoGenerations ??= new Set();
        state.todoGenerations.add(snapshot.generation);
        state.todoSnapshot = snapshot;
        yield* emitTodoList(state, snapshot);
      });

      const refreshTodoSnapshot = Effect.fnUntraced(function* (state: PiThreadState) {
        const todo = options.runtime?.todo;
        if (todo === undefined || closed || stopRequested) return;
        const snapshot = yield* request(
          {
            type: "extension_request",
            name: todo.requestName,
            data: { nativeThreadId: state.providerThread.nativeThreadRef?.nativeId },
          },
          2_000,
        ).pipe(Effect.orElseSucceed(() => undefined));
        yield* acceptTodoSnapshot(state, snapshot);
      });

      const emitProviderRetry = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        providerRetry: PiProviderRetryState,
        status: "running" | "completed" | "failed" | "interrupted" | "cancelled",
        updatedAt: DateTime.Utc,
      ) {
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: makeProviderRetryTurnItem({
            driver: PI_PROVIDER,
            threadId: turn.turnInput.threadId,
            runId: turn.turnInput.runId,
            nodeId: turn.turnInput.rootNodeId,
            providerThreadId: turn.turnInput.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            itemOrdinal: providerRetry.itemOrdinal,
            failure: providerRetry.failure,
            retry: providerRetry.retry,
            status,
            startedAt: providerRetry.startedAt,
            updatedAt,
          }),
        });
      });

      const compactionNativeItemId = (turn: ActivePiTurn): string =>
        `compaction:${turn.providerTurn.id}:${turn.nextItemOrdinal}`;

      const emitCompaction = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        compaction: PiCompactionState,
        status: PiCompactionStatus,
        details: {
          readonly title?: string;
          readonly summary?: string;
          readonly beforeTokenCount?: number;
          readonly afterTokenCount?: number;
        } = {},
      ) {
        const emittedAt = yield* DateTime.now;
        const completedAt = status === "running" ? null : emittedAt;
        yield* emitItemNode(
          turn,
          compaction.nativeItemId,
          "system",
          status,
          compaction.startedAt,
          completedAt,
        );
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...baseItemFields(turn, compaction.nativeItemId, compaction.startedAt, emittedAt),
            status,
            title: compactionTitle(status),
            completedAt,
            type: "compaction",
            driver: PI_PROVIDER,
            ...details,
          },
        });
      });

      const emitStreamItem =
        /* Provider events include streaming deltas; avoid a span for each update. */
        Effect.fnUntraced(function* (
          turn: ActivePiTurn,
          item: PiStreamItemState,
          streaming: boolean,
          omoEntryId?: string,
        ) {
          const firstPublication = !item.published;
          item.published = true;
          if (omoEntryId !== undefined) item.sessionEntryId = omoEntryId;
          const emittedAt = yield* DateTime.now;
          const base = baseItemFields(turn, item.nativeItemId, item.startedAt, emittedAt);
          // A running node never changes between flushes, and each re-emit costs a stored-node check.
          if (omoEntryId === undefined && (firstPublication || !streaming))
            yield* emitItemNode(
              turn,
              item.nativeItemId,
              item.kind,
              streaming ? "running" : "completed",
              item.startedAt,
              streaming ? null : emittedAt,
            );
          if (item.kind === "assistant_message") {
            const messageId = idAllocator.derive.messageFromProviderItem({
              driver: PI_PROVIDER,
              nativeItemId: item.nativeItemId,
            });
            // Message before its turn item lets the wire fuse both into one text delta.
            if (omoEntryId === undefined) {
              yield* emit({
                type: "message.updated",
                driver: PI_PROVIDER,
                message: {
                  id: messageId,
                  threadId: turn.turnInput.threadId,
                  runId: turn.turnInput.runId,
                  nodeId: base.nodeId,
                  role: "assistant",
                  text: item.text,
                  attachments: [],
                  streaming,
                  createdBy: "agent",
                  creationSource: "provider",
                  createdAt: item.startedAt,
                  updatedAt: emittedAt,
                },
              });
            }
            yield* emit({
              type: "turn_item.updated",
              driver: PI_PROVIDER,
              turnItem: {
                ...base,
                ...(omoEntryId === undefined
                  ? {}
                  : {
                      nativeItemRef: {
                        ...providerRef(omoEntryId),
                        fingerprint: "omo-session-entry",
                      },
                    }),
                status: streaming ? "running" : "completed",
                title: null,
                completedAt: streaming ? null : emittedAt,
                type: "assistant_message",
                messageId,
                text: item.text,
                streaming,
              },
            });
            return;
          }
          yield* emit({
            type: "turn_item.updated",
            driver: PI_PROVIDER,
            turnItem: {
              ...base,
              status: streaming ? "running" : "completed",
              title: null,
              completedAt: streaming ? null : emittedAt,
              type: "reasoning",
              text: item.text,
              streaming,
            },
          });
        });

      const scheduleStreamFlush =
        /* Provider events include streaming deltas; avoid a span for each update. */
        Effect.fnUntraced(function* (turn: ActivePiTurn, item: PiStreamItemState) {
          if (item.flushScheduled || item.completed) return;
          item.flushScheduled = true;
          yield* Effect.sleep(Duration.millis(STREAM_FLUSH_MS)).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                item.flushScheduled = false;
                // Gemini sends an empty text part, and DeepSeek a "\n\n" one, on tool-use steps; publishing either would leave an empty message.
                return item.completed || item.text.trim().length === 0
                  ? Effect.void
                  : emitStreamItem(turn, item, true);
              }),
            ),
            Effect.forkIn(scope),
          );
        });

      const streamItemFor = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        kind: PiStreamItemState["kind"],
        contentIndex: number,
      ) {
        const nativeItemId = `${turn.providerTurn.id}:m${turn.messageOrdinal}:c${contentIndex}`;
        const existing = turn.streamItems.get(nativeItemId);
        if (existing !== undefined) return existing;
        const startedAt = yield* DateTime.now;
        const item: PiStreamItemState = {
          nativeItemId,
          kind,
          text: "",
          completed: false,
          flushScheduled: false,
          published: false,
          startedAt,
        };
        turn.streamItems.set(nativeItemId, item);
        itemOrdinal(turn, nativeItemId);
        return item;
      });

      const completeStreamItem = (turn: ActivePiTurn, item: PiStreamItemState, text?: string) =>
        Effect.suspend(() => {
          if (item.completed) return Effect.void;
          item.completed = true;
          if (text !== undefined && text.length > 0) item.text = text;
          // A block that was shown and then started again empty still replaces what it showed.
          return item.text.trim().length === 0 && !item.published
            ? Effect.void
            : emitStreamItem(turn, item, false);
        });

      const completeOpenStreamItems = (turn: ActivePiTurn) =>
        Effect.forEach(
          Array.from(turn.streamItems.values()).filter((item) => !item.completed),
          (item) => completeStreamItem(turn, item),
          { discard: true },
        );

      const attachFreshAssistantEntryIds = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        entries: ReadonlyArray<PiAssistantSessionEntry>,
      ) {
        if (entries.length === 0) return;
        const blocks = entries.flatMap((entry) =>
          entry.textBlocks.map((text) => ({ entryId: entry.id, text })),
        );
        const items = Array.from(turn.streamItems.values()).filter(
          (item) => item.kind === "assistant_message" && item.completed && item.published,
        );
        if (blocks.length === 0 || blocks.length !== items.length) return;
        const pairs: Array<{ readonly item: PiStreamItemState; readonly entryId: string }> = [];
        for (const [index, item] of items.entries()) {
          const block = blocks[index];
          if (block === undefined || item.text !== block.text) return;
          if (item.sessionEntryId === block.entryId) continue;
          if (item.sessionEntryId !== undefined) return;
          pairs.push({ item, entryId: block.entryId });
        }
        for (const { item, entryId } of pairs) yield* emitStreamItem(turn, item, false, entryId);
      });

      // Pi resends the whole output tail on every update; stored snapshots grow quadratically.
      const emitCommandOutputDelta = (turn: ActivePiTurn, toolCallId: string, result: unknown) =>
        Effect.suspend(() => {
          const text = contentText(recordField(result, "content"));
          const tail = Buffer.from(text, "utf8");
          const totalBytes =
            recordNumber(recordField(recordField(result, "details"), "truncation"), "totalBytes") ??
            tail.length;
          const previousBytes = turn.commandOutputBytes.get(toolCallId) ?? 0;
          turn.commandOutputBytes.set(toolCallId, totalBytes);
          if (totalBytes <= previousBytes) return Effect.void;
          let start = Math.max(0, tail.length - (totalBytes - previousBytes));
          while (start < tail.length) {
            const byte = tail[start];
            if (byte === undefined || (byte & 0xc0) !== 0x80) break;
            start += 1;
          }
          const chunk = tail.subarray(start).toString("utf8");
          if (chunk.length === 0) return Effect.void;
          return emit({
            type: "command_output.delta",
            driver: PI_PROVIDER,
            threadId: turn.turnInput.threadId,
            itemId: idAllocator.derive.turnItemFromProviderItem({
              driver: PI_PROVIDER,
              nativeItemId: toolCallId,
            }),
            chunk,
          });
        });

      const emitToolItem = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        event: PiRpcRecord,
        phase: "stream" | "start" | "update" | "end",
      ) {
        const toolCallId = recordString(event, "toolCallId");
        const toolName = recordString(event, "toolName") ?? "tool";
        // Pi tags every phase of a call made through ctx.executeTool, such as from a codemode script.
        const parentToolCallId = recordString(event, "parentToolCallId");
        if (toolCallId === undefined) return;
        if (phase !== "end" && turn.endedToolCalls.has(toolCallId)) return;
        if (phase === "end") {
          turn.streamedToolCalls.delete(toolCallId);
          turn.endedToolCalls.add(toolCallId);
          openTools.delete(toolCallId);
        } else if (phase !== "stream") {
          turn.streamedToolCalls.delete(toolCallId);
          if (!openTools.has(toolCallId)) {
            openTools.set(toolCallId, turn);
          }
        }
        if (phase === "update" && (toolName === "bash" || toolName === "powershell")) {
          yield* emitCommandOutputDelta(turn, toolCallId, event["partialResult"]);
          return;
        }
        if (phase === "start" || phase === "stream") {
          turn.toolArgs.set(toolCallId, event["args"]);
        }
        const args = event["args"] ?? turn.toolArgs.get(toolCallId);
        const emittedAt = yield* DateTime.now;
        const startedAt = turn.toolStartedAt.get(toolCallId) ?? emittedAt;
        turn.toolStartedAt.set(toolCallId, startedAt);
        const completed = phase === "end";
        const isError = event["isError"] === true;
        const resultRecord = completed ? event["result"] : event["partialResult"];
        const outputText = contentText(recordField(resultRecord, "content"));
        const status = completed
          ? isError
            ? turn.interrupted || turn.nativeAborted || event["aborted"] === true
              ? "interrupted"
              : "failed"
            : "completed"
          : "running";
        const base = baseItemFields(turn, toolCallId, startedAt, emittedAt, parentToolCallId);
        yield* emitItemNode(
          turn,
          toolCallId,
          "tool_call",
          status,
          startedAt,
          completed ? emittedAt : null,
          parentToolCallId,
        );
        const shared = {
          ...base,
          status,
          completedAt: completed ? emittedAt : null,
        } as const;
        if (toolName === "bash" || toolName === "powershell") {
          const exitCode =
            recordNumber(recordField(resultRecord, "structuredContent"), "exit_code") ??
            recordNumber(recordField(resultRecord, "details"), "exitCode");
          yield* emit({
            type: "turn_item.updated",
            driver: PI_PROVIDER,
            turnItem: {
              ...shared,
              title: toolName,
              type: "command_execution",
              input: recordString(args, "command") ?? "",
              ...commandDescription(args),
              ...(outputText.length > 0 ? { output: outputText } : {}),
              ...(exitCode === undefined ? {} : { exitCode }),
            },
          });
          return;
        }
        if (toolName === "edit" || toolName === "write") {
          // Before 1.11.0 Pi strips one leading @ from edit/write paths but echoes it in both patch headers.
          const rawPath = recordString(args, "path") ?? recordString(args, "file_path");
          const strippedPath = rawPath?.replace(/^@/, "");
          const patch = recordString(recordField(resultRecord, "details"), "patch");
          const candidateName = piLiteralPaths
            ? toolName === "edit"
              ? (piPatchHeaderPath(patch) ?? rawPath)
              : rawPath
            : strippedPath;
          const fileName = candidateName?.trim()
            ? candidateName
            : phase === "stream"
              ? "file"
              : undefined;
          if (fileName) {
            const header =
              !piLiteralPaths && rawPath !== undefined && rawPath !== fileName
                ? `--- ${rawPath}\n+++ ${rawPath}\n`
                : undefined;
            const diffStr = piLiteralPaths
              ? (patch ?? (isError && outputText.trim().length > 0 ? outputText : undefined))
              : header && patch?.startsWith(header)
                ? `--- ${fileName}\n+++ ${fileName}\n${patch.slice(header.length)}`
                : (patch ?? (isError && outputText.trim().length > 0 ? outputText : undefined));
            const newStr = toolName === "write" ? recordString(args, "content") : undefined;
            yield* emit({
              type: "turn_item.updated",
              driver: PI_PROVIDER,
              turnItem: {
                ...shared,
                title: toolName,
                type: "file_change",
                ...(toolName === "edit" ? { operation: "edit" } : {}),
                fileName,
                ...(diffStr === undefined ? {} : { diffStr }),
                ...(newStr === undefined ? {} : { newStr }),
              },
            });
            return;
          }
        }
        const output = piToolOutput(resultRecord, toolName);
        const rawReadPath = recordString(args, "path") ?? recordString(args, "file_path");
        const readPath =
          toolName === "read"
            ? (piLiteralPaths
                ? (piReadImageResultPath(resultRecord) ?? rawReadPath)
                : rawReadPath?.replace(/^@/, "")
              )?.trim()
            : undefined;
        const viewedImagePath = viewedImagePreviewPath(readPath);
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...shared,
            title: toolName,
            type: "dynamic_tool",
            ...mcpToolPresentation({ toolName }),
            toolName,
            input: args ?? {},
            ...(output === undefined ? {} : { output }),
            ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
          },
        });
        if (toolName === "subagent") {
          turn.usedSubagents = true;
          yield* emitSubagentTasks(turn, toolCallId, resultRecord, completed);
          if (completed) {
            const pending = openSubagentTasks.get(toolCallId);
            openSubagentTasks.delete(toolCallId);
            if (pending?.size) {
              const results = Array.from(pending, ([nativeTaskId, task]) => ({
                ...task,
                nativeTaskId,
                stopReason: turn.interrupted ? "aborted" : isError ? "error" : "stop",
                errorMessage: isError ? outputText : "",
              }));
              yield* emitSubagentTasks(turn, toolCallId, { details: { results } }, true);
            }
          }
          const asyncId = recordString(recordField(resultRecord, "details"), "asyncId");
          if (asyncId !== undefined && !piAsyncRuns.has(asyncId)) {
            piAsyncRuns.set(asyncId, turn);
            yield* emit({
              type: "background_work.updated",
              driver: PI_PROVIDER,
              providerTurnId: turn.providerTurn.id,
              pending: true,
            });
            yield* settleAsyncRuns();
          }
        }
      });

      const emitSubagentTasks = Effect.fnUntraced(function* (
        turn: ActivePiTurn | null,
        toolCallId: string,
        resultRecord: unknown,
        completed: boolean,
        state?: PiThreadState,
      ) {
        const results = recordField(recordField(resultRecord, "details"), "results");
        if (!Array.isArray(results)) return;
        const threadId = turn?.turnInput.threadId ?? state?.providerThread.appThreadId;
        if (threadId == null) return;
        const emittedAt = yield* DateTime.now;
        const parentNodeId =
          toolCallId.length === 0
            ? (turn?.turnInput.rootNodeId ??
              idAllocator.derive.nodeFromProviderItem({
                driver: PI_PROVIDER,
                nativeItemId: `${state?.providerThread.id}:native-subagents`,
              }))
            : idAllocator.derive.nodeFromProviderItem({
                driver: PI_PROVIDER,
                nativeItemId: toolCallId,
              });
        for (const [index, result] of results.entries()) {
          const agent = recordString(result, "agent");
          const task = recordString(result, "task");
          if (agent === undefined || task === undefined) continue;
          const description = recordString(result, "description")?.trim();
          const title = description
            ? agent === "task" || (PI_PROVIDER === "omo" && agent === description)
              ? description
              : PI_PROVIDER === "omo"
                ? `${description} · ${agent}`
                : `${agent} · ${description}`
            : agent;
          const nativeTaskId =
            recordString(result, "nativeTaskId") ??
            `${toolCallId}:subagent:${recordNumber(result, "step") ?? index}`;
          const workflow = decodeNativeWorkflow(recordField(result, "workflow"));
          const subagentId = idAllocator.derive.nodeFromProviderItem({
            driver: PI_PROVIDER,
            nativeItemId: nativeTaskId,
          });
          const previous = state?.nativeSubagents?.get(nativeTaskId);
          const graph = Option.isSome(workflow) ? workflow.value.graph : undefined;
          const previousGraph = previous?.subagent.workflow?.graph;
          const graphAdvanced =
            graph !== undefined &&
            (previousGraph === undefined ||
              (graph.generation >= previousGraph.generation &&
                graph.lastSeq >= previousGraph.lastSeq &&
                (graph.generation > previousGraph.generation ||
                  graph.lastSeq > previousGraph.lastSeq)));
          const signature = encodeNativeSubagent(result);
          if (previous?.signature === signature) continue;
          const nativeUpdatedAt = Date.parse(recordString(result, "updatedAt") ?? "");
          if (
            previous !== undefined &&
            Number.isFinite(nativeUpdatedAt) &&
            nativeUpdatedAt < DateTime.toEpochMillis(previous.subagent.updatedAt)
          )
            continue;
          if (
            previous?.subagent.completedAt !== null &&
            previous?.subagent.completedAt !== undefined &&
            !graphAdvanced &&
            recordField(result, "finished") !== true &&
            Number.isFinite(nativeUpdatedAt) &&
            nativeUpdatedAt <= DateTime.toEpochMillis(previous.subagent.updatedAt)
          )
            continue;
          const nativeStartedAt = Date.parse(recordString(result, "startedAt") ?? "");
          const startedAt =
            previous?.subagent.startedAt ??
            turn?.toolStartedAt.get(nativeTaskId) ??
            (Number.isFinite(nativeStartedAt) ? DateTime.makeUnsafe(nativeStartedAt) : emittedAt);
          turn?.toolStartedAt.set(nativeTaskId, startedAt);
          const finished = completed || recordField(result, "finished") === true;
          const stopReason = recordString(result, "stopReason");
          const interrupted = finished && stopReason === "aborted";
          const failed =
            finished &&
            !interrupted &&
            ((recordNumber(result, "exitCode") ?? 0) !== 0 || stopReason === "error");
          const reportedStatus = recordString(result, "status");
          const status: OrchestrationV2Subagent["status"] =
            state !== undefined &&
            (reportedStatus === "pending" ||
              reportedStatus === "running" ||
              reportedStatus === "waiting" ||
              reportedStatus === "completed" ||
              reportedStatus === "failed" ||
              reportedStatus === "cancelled" ||
              reportedStatus === "interrupted")
              ? reportedStatus
              : interrupted
                ? "interrupted"
                : failed
                  ? "failed"
                  : finished
                    ? "completed"
                    : "running";
          if (toolCallId.length > 0) {
            if (finished) openSubagentTasks.get(toolCallId)?.delete(nativeTaskId);
            else {
              const open =
                openSubagentTasks.get(toolCallId) ?? new Map<string, OpenPiSubagentTask>();
              open.set(nativeTaskId, { agent, task, model: recordString(result, "model") ?? null });
              openSubagentTasks.set(toolCallId, open);
            }
          }
          const model = recordString(result, "model") ?? null;
          const ompTask = state !== undefined && PI_PROVIDER === "omp";
          const execution = ompTask
            ? Option.getOrUndefined(decodeNativeExecution(recordField(result, "execution")))
            : undefined;
          const outputText = piSubagentOutput(result);
          const progressText =
            (ompTask ? recordString(result, "progress") : undefined) ??
            (finished ? "" : outputText);
          const progress = progressText.length > 0 ? { progress: progressText.slice(0, 200) } : {};
          const resultText =
            finished && outputText.length > 0
              ? outputText.slice(0, state === undefined ? 10_000 : 64_000)
              : null;
          const nativeCompletedAt = Date.parse(recordString(result, "completedAt") ?? "");
          const completedAt = finished
            ? Number.isFinite(nativeCompletedAt)
              ? DateTime.makeUnsafe(Math.max(DateTime.toEpochMillis(startedAt), nativeCompletedAt))
              : (previous?.subagent.completedAt ?? emittedAt)
            : null;
          const updatedAt = Number.isFinite(nativeUpdatedAt)
            ? DateTime.makeUnsafe(Math.max(DateTime.toEpochMillis(startedAt), nativeUpdatedAt))
            : emittedAt;
          const subagent: OrchestrationV2Subagent = {
            id: subagentId,
            threadId,
            runId:
              previous === undefined ? (turn?.turnInput.runId ?? null) : previous.subagent.runId,
            parentNodeId: previous?.subagent.parentNodeId ?? parentNodeId,
            origin: "provider_native",
            createdBy: "agent",
            driver: PI_PROVIDER,
            providerInstanceId: options.instanceId,
            providerThreadId:
              previous?.subagent.providerThreadId ??
              turn?.turnInput.providerThread.id ??
              state?.providerThread.id ??
              null,
            childThreadId: null,
            nativeTaskRef: providerRef(recordString(result, "taskRef") ?? nativeTaskId),
            prompt: task,
            title,
            model,
            ...(model === null || execution?.thinkingLevel === undefined
              ? {}
              : {
                  modelSelection: {
                    instanceId: options.instanceId,
                    model,
                    options: [{ id: "thinking", value: execution.thinkingLevel }],
                  },
                }),
            status,
            ...(execution === undefined ? {} : { execution }),
            ...(Option.isNone(workflow) ? {} : { workflow: workflow.value }),
            ...progress,
            result: resultText,
            startedAt,
            completedAt,
            updatedAt,
          };
          const itemBase =
            previous === undefined
              ? turn === null
                ? {
                    id: idAllocator.derive.turnItemFromProviderItem({
                      driver: PI_PROVIDER,
                      nativeItemId: nativeTaskId,
                    }),
                    threadId,
                    runId: null,
                    nodeId: subagentId,
                    providerThreadId: state?.providerThread.id ?? null,
                    providerTurnId: null,
                    nativeItemRef: providerRef(nativeTaskId),
                    parentItemId: null,
                    ordinal: index + 1,
                    startedAt,
                    updatedAt,
                  }
                : baseItemFields(turn, nativeTaskId, startedAt, updatedAt)
              : {
                  id: previous.turnItem.id,
                  threadId: previous.turnItem.threadId,
                  runId: previous.turnItem.runId,
                  nodeId: previous.turnItem.nodeId,
                  providerThreadId: previous.turnItem.providerThreadId,
                  providerTurnId: previous.turnItem.providerTurnId,
                  nativeItemRef: previous.turnItem.nativeItemRef,
                  parentItemId: previous.turnItem.parentItemId,
                  ordinal: previous.turnItem.ordinal,
                  startedAt,
                };
          const turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }> = {
            ...itemBase,
            status,
            title,
            completedAt,
            updatedAt,
            type: "subagent",
            subagentId,
            origin: "provider_native",
            driver: PI_PROVIDER,
            providerInstanceId: options.instanceId,
            childThreadId: null,
            prompt: task,
            ...progress,
            result: resultText,
          };
          if (state !== undefined) {
            state.nativeSubagents ??= new Map();
            state.nativeSubagents.set(nativeTaskId, { signature, subagent, turnItem });
            if (state.nativeSubagents.size > 512)
              state.nativeSubagents.delete(state.nativeSubagents.keys().next().value!);
          }
          const transcript = decodeNativeTranscript(recordField(result, "transcript"));
          const childSessionId = recordString(result, "childSessionId");
          yield* emit({
            type: "subagent.updated",
            driver: PI_PROVIDER,
            subagent,
            ...(state === undefined || childSessionId === undefined
              ? {}
              : { nativeChildSessionId: childSessionId }),
            ...(state === undefined || Option.isNone(transcript)
              ? {}
              : { nativeTranscript: transcript.value }),
          });
          yield* emit({ type: "turn_item.updated", driver: PI_PROVIDER, turnItem });
        }
      });

      const settleAsyncRuns = Effect.fnUntraced(function* () {
        for (const run of latestAsyncRuns) {
          const id = recordString(run, "id");
          const turn = id === undefined ? undefined : piAsyncRuns.get(id);
          if (id === undefined || turn === undefined) continue;
          const isSettled = (item: unknown) =>
            ["complete", "partial", "failed", "rejected", "stopped"].includes(
              recordString(item, "state") ?? "",
            );
          const children = recordField(run, "children");
          if (
            !isSettled(run) ||
            (Array.isArray(children) &&
              children.some((child) => recordString(child, "kind") === "step" && !isSettled(child)))
          )
            continue;
          piAsyncRuns.delete(id);
          if ([...piAsyncRuns.values()].includes(turn)) continue;
          const providerTurnId = turn.providerTurn.id;
          if (threadState?.activeTurn === null && !closed) {
            asyncCompletionWakeHolds.set(providerTurnId, turn.turnInput.providerThread.id);
            yield* Effect.sleep(Duration.seconds(5)).pipe(
              Effect.andThen(
                sessionEventPermit.withPermits(1)(releaseAsyncCompletionWakeHolds(providerTurnId)),
              ),
              Effect.forkIn(scope),
            );
          } else {
            yield* emit({
              type: "background_work.updated",
              driver: PI_PROVIDER,
              providerTurnId,
              pending: false,
            });
          }
        }
      });

      const releaseAsyncCompletionWakeHolds = Effect.fnUntraced(function* (
        only?: OrchestrationV2ProviderTurn["id"],
      ) {
        for (const providerTurnId of asyncCompletionWakeHolds.keys()) {
          if (only !== undefined && providerTurnId !== only) continue;
          asyncCompletionWakeHolds.delete(providerTurnId);
          if (closed) continue;
          yield* emit({
            type: "background_work.updated",
            driver: PI_PROVIDER,
            providerTurnId,
            pending: false,
          });
        }
      });

      const refreshNativeSubagents = Effect.fnUntraced(function* (state: PiThreadState) {
        const native = options.runtime?.nativeSubagents;
        if (native === undefined || closed || stopRequested) return;
        const snapshot = yield* request(
          {
            type: "extension_request",
            name: native.requestName,
            data: { nativeThreadId: state.providerThread.nativeThreadRef?.nativeId },
          },
          2_000,
        ).pipe(Effect.orElseSucceed(() => undefined));
        if (
          threadState !== state ||
          recordString(snapshot, "nativeThreadId") !==
            state.providerThread.nativeThreadRef?.nativeId
        )
          return;
        yield* emitSubagentTasks(state.activeTurn, "", snapshot, false, state);
      });

      const cancelPrompt = Effect.fn("PiAdapter.cancelPrompt")(function* (
        pending: PendingPiPrompt,
        resolvedAt: DateTime.Utc,
        timedOut = false,
      ) {
        rememberFinishedPrompt(String(pending.runtimeRequest.id));
        if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
        yield* connection
          .send({
            type: "extension_ui_response",
            id: pending.nativeRequestId,
            cancelled: true,
            ...(timedOut && pending.questions[0]?.ompFormField !== undefined
              ? { timedOut: true }
              : {}),
          })
          .pipe(Effect.ignore);
        if (pending.plan !== undefined) yield* setPlanStatus(pending.plan, "superseded");
        pending.runtimeRequest = {
          ...pending.runtimeRequest,
          status: "cancelled",
          resolvedAt,
        };
        yield* emit({
          type: "runtime_request.updated",
          driver: PI_PROVIDER,
          threadId: pending.node.threadId,
          runtimeRequest: pending.runtimeRequest,
        });
        yield* emit({
          type: "node.updated",
          driver: PI_PROVIDER,
          node: { ...pending.node, status: "cancelled", completedAt: resolvedAt },
        });
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...pending.turnItem,
            status: "cancelled",
            completedAt: resolvedAt,
            updatedAt: resolvedAt,
          },
        });
      });

      const cancelPendingPrompts = Effect.fn("PiAdapter.cancelPendingPrompts")(function* (
        resolvedAt: DateTime.Utc,
        includeAsync = false,
      ) {
        const pending = Array.from(pendingPrompts.values()).filter(
          (prompt) => includeAsync || prompt.waitForAnswer,
        );
        for (const prompt of pending) pendingPrompts.delete(String(prompt.runtimeRequest.id));
        yield* Effect.forEach(pending, (prompt) => cancelPrompt(prompt, resolvedAt), {
          discard: true,
        });
      });

      const emitSystemNotice = Effect.fnUntraced(function* (
        turn: ActivePiTurn,
        nativeItemId: string,
        message: string,
        level?: "info" | "warning" | "error",
      ) {
        const emittedAt = yield* DateTime.now;
        // The settled turn's run no longer ingests, so the session persists late notices itself.
        const settled = threadState?.activeTurn !== turn;
        if (!settled) {
          yield* emitItemNode(turn, nativeItemId, "system", "completed", emittedAt, emittedAt);
        }
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          ...(settled ? { sessionScoped: true } : {}),
          turnItem: {
            ...baseItemFields(turn, nativeItemId, emittedAt, emittedAt),
            ...(settled ? { nodeId: null } : {}),
            status: "completed",
            completedAt: emittedAt,
            title: message,
            type: "system_notice",
            ...(level === undefined ? {} : { level }),
            message,
          },
        });
      });

      // Abort leaves queued steers and follow-ups for Pi's next prompt, and Pi before 0.86 starts them
      // as soon as abort lands, so Stop clears them first. Pi before 0.84.4 rejects clear_queue.
      const clearNativeQueue = Effect.fnUntraced(function* (turn: ActivePiTurn) {
        const cleared = yield* request({ type: "clear_queue" }, 2_000).pipe(
          Effect.map((data) =>
            ["steering", "followUp"].flatMap((key) => {
              const texts = recordField(data, key);
              return Array.isArray(texts)
                ? texts.filter((text): text is string => typeof text === "string")
                : [];
            }),
          ),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        );
        if (cleared.length === 0) return;
        yield* sessionEventPermit.withPermits(1)(
          threadState?.activeTurn === turn
            ? emitSystemNotice(
                turn,
                `queue-cleared:${turn.providerTurn.id}`,
                [
                  `Stop cleared ${cleared.length} queued ${cleared.length === 1 ? "message" : "messages"} Pi had not read:`,
                  // Image-only messages come back as empty text.
                  ...cleared.filter((text) => text.length > 0),
                ]
                  .join("\n\n")
                  .slice(0, 2_000),
              )
            : Effect.void,
        );
      });

      const secretInputs = makePiSecretInputs({
        connection,
        publish: (turnItem) => emit({ type: "turn_item.updated", driver: PI_PROVIDER, turnItem }),
      });

      const handleSecretInput = Effect.fnUntraced(function* (event: PiRpcRecord, id: string) {
        const turn = threadState?.activeTurn;
        const now = yield* DateTime.now;
        const deadline = recordNumber(event, "deadlineAtMs");
        if (
          PI_PROVIDER !== "omo" ||
          turn == null ||
          turn.interrupted ||
          stopRequested ||
          deadline === undefined ||
          !Number.isSafeInteger(deadline) ||
          deadline <= DateTime.toEpochMillis(now)
        ) {
          yield* secretInputs.cancel(id);
          return;
        }
        const title = recordString(event, "title")?.trim() || "Private input";
        const item = {
          ...baseItemFields(turn, `secret-input:${turn.providerTurn.id}:${id}`, now, now),
          nodeId: turn.turnInput.rootNodeId,
          type: "secret_request",
          status: "waiting",
          completedAt: null,
          title,
          label: title,
          reason: "",
          delivery: "provider",
          secretStatus: "pending",
        } as const;
        if (yield* secretInputs.open(id, item, deadline)) {
          yield* sessionEventPermit
            .withPermits(1)(secretInputs.settle(id, "timed_out"))
            .pipe(
              Effect.delay(Duration.millis(deadline - DateTime.toEpochMillis(now))),
              Effect.forkIn(scope),
            );
        }
      });

      const handleExtensionUiRequest = Effect.fnUntraced(function* (event: PiRpcRecord) {
        const method = recordString(event, "method");
        const nativeRequestId = recordString(event, "id");
        if (method === undefined) return;
        if (method === "cancel") {
          const targetId = recordString(event, "targetId");
          if (targetId === undefined) return;
          const pending = Array.from(pendingPrompts.values()).find(
            (candidate) => candidate.nativeRequestId === targetId,
          );
          if (pending === undefined) return;
          const requestId = String(pending.runtimeRequest.id);
          pendingPrompts.delete(requestId);
          rememberFinishedPrompt(requestId);
          if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
          const resolvedAt = yield* DateTime.now;
          if (pending.plan !== undefined) yield* setPlanStatus(pending.plan, "superseded");
          pending.runtimeRequest = {
            ...pending.runtimeRequest,
            status: "cancelled",
            resolvedAt,
          };
          yield* emit({
            type: "runtime_request.updated",
            driver: PI_PROVIDER,
            threadId: pending.node.threadId,
            runtimeRequest: pending.runtimeRequest,
          });
          yield* emit({
            type: "node.updated",
            driver: PI_PROVIDER,
            node: { ...pending.node, status: "cancelled", completedAt: resolvedAt },
          });
          yield* emit({
            type: "turn_item.updated",
            driver: PI_PROVIDER,
            turnItem: {
              ...pending.turnItem,
              status: "cancelled",
              completedAt: resolvedAt,
              updatedAt: resolvedAt,
            },
          });
          return;
        }
        if (event.secret === true) {
          if (method === "input" && nativeRequestId !== undefined)
            yield* handleSecretInput(event, nativeRequestId);
          return;
        }
        if (method === "notify") {
          const state = threadState;
          const turn = extensionOutputTurn(state);
          const message = recordString(event, "message") ?? "";
          if (turn === null || message.length === 0) return;
          const notifyType = recordString(event, "notifyType");
          yield* emitSystemNotice(
            turn,
            `notify:${turn.providerTurn.id}:${turn.nextItemOrdinal}`,
            message,
            notifyType === "warning" || notifyType === "error" ? notifyType : "info",
          );
          return;
        }
        if (method === "setWidget") {
          const key = recordString(event, "widgetKey");
          if (key === undefined || key.length === 0 || key.length > 256) return;
          const widgets = sessionEntity.extensionWidgets ?? [];
          const lines = event["widgetLines"];
          if (key === "subagent-async" && Array.isArray(lines)) {
            for (const line of lines) {
              const prefix = "PI_SUBAGENT_ASYNC_JSON:";
              if (typeof line !== "string" || !line.startsWith(prefix)) continue;
              const runs = recordField(
                Option.getOrUndefined(decodeSessionHeader(line.slice(prefix.length))),
                "runs",
              );
              if (!Array.isArray(runs)) continue;
              latestAsyncRuns = runs;
              yield* settleAsyncRuns();
            }
          }
          if (lines === undefined || (Array.isArray(lines) && lines.length === 0)) {
            if (!widgets.some((widget) => widget.key === key)) return;
            sessionEntity = {
              ...sessionEntity,
              extensionWidgets: widgets.filter((widget) => widget.key !== key),
            };
          } else if (Array.isArray(lines) && lines.every((line) => typeof line === "string")) {
            const widget: OrchestrationV2ExtensionWidget = {
              key,
              lines: lines.slice(0, 128).map((line) => line.slice(0, 4096)),
              ...(event["widgetPlacement"] === "aboveEditor" ||
              event["widgetPlacement"] === "belowEditor"
                ? { placement: event["widgetPlacement"] }
                : {}),
              ...(Array.isArray(event["widgetActions"])
                ? {
                    actions: event["widgetActions"]
                      .flatMap((action) => {
                        const label = recordString(action, "label")?.trim();
                        const command = recordString(action, "command")?.trim();
                        return label && command
                          ? [{ label: label.slice(0, 120), command: command.slice(0, 4096) }]
                          : [];
                      })
                      .slice(0, 16),
                  }
                : {}),
            };
            const next: ReadonlyArray<OrchestrationV2ExtensionWidget> = [
              ...widgets.filter((widget) => widget.key !== key),
              widget,
            ].slice(-16);
            sessionEntity = { ...sessionEntity, extensionWidgets: next };
          } else {
            return;
          }
          yield* updateProviderSession(sessionEntity.status);
          return;
        }
        if (
          method !== "select" &&
          method !== "confirm" &&
          method !== "input" &&
          method !== "editor" &&
          method !== "question"
        ) {
          yield* Effect.logDebug("Ignoring pi extension UI update.", { method });
          return;
        }
        if (nativeRequestId === undefined) return;
        const approvalTitle = recordString(event, "title") ?? "";
        const approvalKey = `${approvalTitle.length}:${approvalTitle}${recordString(event, "message") ?? ""}`;
        const nativeSessionApproval = event.nativeSessionApproval === true;
        if (
          method === "confirm" &&
          !nativeSessionApproval &&
          syntheticSessionApprovalCache &&
          sessionApprovals.has(approvalKey)
        ) {
          yield* connection.send({
            type: "extension_ui_response",
            id: nativeRequestId,
            confirmed: true,
          });
          return;
        }
        const state = threadState;
        const turn = state?.activeTurn ?? null;
        const createdAt = yield* DateTime.now;
        let planState: PiPlanState | undefined;
        if (options.runtime?.plan !== undefined && method === "select" && turn !== null) {
          const planApproval = yield* options.runtime.plan.approval(event, {
            cwd,
            sessionFile: state?.providerThread.nativeThreadRef?.nativeId ?? undefined,
          });
          if (planApproval !== undefined) {
            const planId = yield* idAllocator.allocate.plan({
              threadId: turn.turnInput.threadId,
              ...(turn.turnInput.runId === null ? {} : { runId: turn.turnInput.runId }),
              driver: PI_PROVIDER,
            });
            planState = {
              planId,
              nativeItemId: `plan:${turn.providerTurn.id}:${nativeRequestId}`,
              threadId: turn.turnInput.threadId,
              runId: turn.turnInput.runId,
              markdown: planApproval.markdown,
              title: planApproval.title,
              startedAt: createdAt,
              status: "draft",
            };
            if (state !== null) {
              if (state.plan !== undefined && state.plan.status === "draft")
                yield* setPlanStatus(state.plan, "superseded");
              state.plan = planState;
            }
            yield* emitProposedPlan(turn, planState);
          }
        }
        const timeout = recordNumber(event, "timeout");
        // Pi treats zero as no timeout and negative durations as immediate expiry.
        const expiresAt =
          timeout === undefined || timeout === 0
            ? null
            : DateTime.toEpochMillis(createdAt) + Math.max(0, timeout);
        const requestId = yield* idAllocator.allocate.runtimeRequest({
          driver: PI_PROVIDER,
          ...(turn === null ? {} : { providerTurnId: turn.providerTurn.id }),
          nativeRequestId,
        });
        const nodeId = idAllocator.derive.approvalNode({ requestId });
        const title = recordString(event, "title") ?? method;
        const threadId =
          turn?.turnInput.threadId ?? state?.providerThread.appThreadId ?? input.threadId;
        const providerThreadId = state?.providerThread.id ?? null;
        const providerTurnId = turn?.providerTurn.id ?? null;
        const runtimeRequest: OrchestrationV2RuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId,
          nativeRequestRef: providerRef(nativeRequestId),
          kind: method === "confirm" ? "command" : "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId: input.providerSessionId },
          createdAt,
          resolvedAt: null,
        };
        const node: OrchestrationV2ExecutionNode = {
          id: nodeId,
          threadId,
          runId: turn?.turnInput.runId ?? null,
          parentNodeId: turn?.turnInput.rootNodeId ?? null,
          rootNodeId: turn?.turnInput.rootNodeId ?? nodeId,
          kind: method === "confirm" ? "approval_request" : "user_input_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId,
          providerTurnId,
          nativeItemRef: providerRef(nativeRequestId),
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: createdAt,
          completedAt: null,
        };
        const approvalParentNativeItemId =
          method === "confirm" && turn !== null
            ? [recordString(event, "toolCallId"), recordString(event, "parentToolCallId")].find(
                (candidate): candidate is string =>
                  candidate !== undefined &&
                  (turn.toolStartedAt.has(candidate) ||
                    turn.toolArgs.has(candidate) ||
                    turn.endedToolCalls.has(candidate)),
              )
            : undefined;
        const itemBase = {
          id: idAllocator.derive.approvalTurnItem({ requestId }),
          threadId,
          runId: turn?.turnInput.runId ?? null,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: providerRef(nativeRequestId),
          parentItemId:
            approvalParentNativeItemId === undefined
              ? null
              : idAllocator.derive.turnItemFromProviderItem({
                  driver: PI_PROVIDER,
                  nativeItemId: approvalParentNativeItemId,
                }),
          ordinal: turn === null ? 0 : itemOrdinal(turn, nativeRequestId),
          status: "waiting" as const,
          title,
          startedAt: createdAt,
          completedAt: null,
          updatedAt: createdAt,
        };
        const questionSpecs =
          method === "question" && Array.isArray(event["questions"])
            ? event["questions"].flatMap<OrchestrationV2UserInputQuestion>((value) => {
                const id = recordString(value, "id");
                const header = recordString(value, "header");
                const question = recordString(value, "question");
                if (id === undefined || header === undefined || question === undefined) return [];
                const rawOptions = recordField(value, "options");
                const options = Array.isArray(rawOptions)
                  ? rawOptions.flatMap((option) => {
                      const label = recordString(option, "label");
                      return label === undefined
                        ? []
                        : [
                            {
                              label,
                              description: recordString(option, "description")?.trim() || label,
                              value: label,
                            },
                          ];
                    })
                  : [];
                const rawInitialSelections = recordField(value, "initialSelections");
                const initialSelections = Array.isArray(rawInitialSelections)
                  ? rawInitialSelections.filter(
                      (entry): entry is string => typeof entry === "string",
                    )
                  : [];
                const allowCustomAnswer = recordField(value, "allowCustomAnswer");
                const initialAnswer = recordString(value, "initialAnswer");
                const required = recordField(value, "required");
                const ompFormField = recordString(value, "ompFormField");
                return [
                  {
                    id,
                    header: header.trim() || "Question",
                    question: question.trim() || "Question",
                    options,
                    ...(recordField(value, "multiSelect") === true ? { multiSelect: true } : {}),
                    allowCustomAnswer:
                      typeof allowCustomAnswer === "boolean" ? allowCustomAnswer : true,
                    ...(initialAnswer === undefined ? {} : { initialAnswer }),
                    ...(initialSelections.length > 0 ? { initialSelections } : {}),
                    ...(typeof required === "boolean" ? { required } : {}),
                    ...(ompFormField === "card" ||
                    ompFormField === "choice" ||
                    ompFormField === "text" ||
                    ompFormField === "input"
                      ? { ompFormField }
                      : {}),
                  },
                ];
              })
            : [];
        const planQuestions =
          planState !== undefined && options.runtime?.plan !== undefined
            ? [
                piPlanApprovalQuestion(
                  nativeRequestId,
                  title,
                  event,
                  options.runtime.plan.approveLabel,
                ),
              ]
            : null;
        const turnItem: OrchestrationV2TurnItem =
          method === "confirm"
            ? {
                ...itemBase,
                type: "approval_request",
                requestId,
                requestKind: piApprovalRequestKind(title),
                prompt: recordString(event, "message") ?? title,
              }
            : {
                ...itemBase,
                type: "user_input_request",
                requestId,
                questions:
                  method === "question"
                    ? questionSpecs
                    : (planQuestions ?? [piQuestion(nativeRequestId, method, title, event)]),
              };
        const pending: PendingPiPrompt = {
          nativeRequestId,
          method,
          waitForAnswer: method !== "question" || event["waitForAnswer"] !== false,
          questions: turnItem.type === "user_input_request" ? turnItem.questions : [],
          questionId: nativeRequestId,
          approvalKey,
          nativeSessionApproval,
          ...(planState === undefined ? {} : { plan: planState }),
          expiresAt,
          expirationFiber: null,
          runtimeRequest,
          node,
          turnItem,
        };
        pendingPrompts.set(String(requestId), pending);
        yield* emit({
          type: "runtime_request.updated",
          driver: PI_PROVIDER,
          threadId,
          runtimeRequest,
        });
        yield* emit({ type: "node.updated", driver: PI_PROVIDER, node });
        yield* emit({ type: "turn_item.updated", driver: PI_PROVIDER, turnItem });
        if (expiresAt !== null) {
          const now = yield* DateTime.now;
          pending.expirationFiber = yield* Effect.sleep(
            Duration.millis(Math.max(0, expiresAt - DateTime.toEpochMillis(now))),
          ).pipe(
            Effect.andThen(
              Queue.offer(connection.events, {
                type: "t3.ui_request_expired",
                requestId: String(requestId),
                pending,
              }),
            ),
            Effect.asVoid,
            Effect.forkIn(scope),
          );
        }
      });

      const emitExtensionError = Effect.fnUntraced(function* (event: PiRpcRecord) {
        const state = threadState;
        const turn = state?.activeTurn ?? null;
        if (turn === null) {
          outOfTurnExtensionErrors.push(event);
          return;
        }
        const emittedAt = yield* DateTime.now;
        const nativeItemId = `extension-error:${turn.providerTurn.id}:${turn.nextItemOrdinal}`;
        const extensionName = piExtensionDisplayName(recordString(event, "extensionPath"));
        const extensionEvent = recordString(event, "event");
        const detail = recordString(event, "error")?.trim();
        const message = [
          `${extensionName} failed${extensionEvent === undefined ? "" : ` during ${extensionEvent}`}.`,
          detail === undefined || detail.length === 0 ? undefined : detail.slice(0, 2_000),
        ]
          .filter((part): part is string => part !== undefined)
          .join("\n\n");
        const failure = makeProviderFailure({
          message,
          class: "provider_error",
          retryable: false,
        });
        yield* emitItemNode(turn, nativeItemId, "system", "failed", emittedAt, emittedAt);
        yield* emit({
          type: "turn_item.updated",
          driver: PI_PROVIDER,
          turnItem: {
            ...baseItemFields(turn, nativeItemId, emittedAt, emittedAt),
            status: "failed",
            title: extensionName,
            completedAt: emittedAt,
            type: "error",
            failure,
          },
        });
      });

      const listSessionEntries = (since: string | null, timeoutMs: number) =>
        (since === null
          ? readAttachedListing(
              threadState?.providerThread.nativeThreadRef?.nativeId,
              (record) => request(record, timeoutMs),
              PI_PROVIDER === "omp",
            )
          : request({ type: "get_entries", since }, timeoutMs).pipe(
              Effect.map((data) => piSessionListing(data, PI_PROVIDER === "omp")),
            )
        ).pipe(Effect.orElseSucceed(() => null));

      // get_entries includes abandoned branches in append order; follow leaf parentId ancestry instead.
      const captureTurnTreeRefs = Effect.fnUntraced(
        function* (timeoutMs = PI_REQUEST_TIMEOUT_MS): Effect.fn.Return<PiTurnTreeRefs | null> {
          const cursorWasStale = leafCursorStale;
          const previousLeaf = lastKnownLeaf;
          const fullListing = cursorWasStale || previousLeaf === null;
          const listing = yield* listSessionEntries(fullListing ? null : previousLeaf, timeoutMs);
          const freshAssistantEntries =
            PI_PROVIDER === "omp" && !cursorWasStale
              ? ([] as Array<PiAssistantSessionEntry>)
              : undefined;
          const turnWalk =
            listing === null
              ? null
              : walkPiBranch(
                  listing.entries,
                  listing.leafId,
                  previousLeaf,
                  freshAssistantEntries === undefined
                    ? undefined
                    : (id, entry) => {
                        if (
                          entry.assistantTextBlocks !== undefined &&
                          entry.assistantTextBlocks.length > 0
                        )
                          freshAssistantEntries.push({ id, textBlocks: entry.assistantTextBlocks });
                      },
                );
          const rewound = turnWalk !== null && previousLeaf !== null && !turnWalk.reachedStop;
          // since ends at the previous leaf; rewound ancestry requires the whole tree.
          const tree =
            rewound && !fullListing ? yield* listSessionEntries(null, timeoutMs) : listing;
          if (listing === null || turnWalk === null || tree === null) {
            leafCursorStale = true;
            return null;
          }
          lastKnownLeaf = listing.leafId;
          leafCursorStale = false;
          const turnStartEntryId = turnWalk.userEntryIds.at(-1);
          // Only a complete acyclic root walk proves all survivors.
          // The old leaf must remain in this tree to prove rewind rather than session replacement.
          const branch =
            rewound && previousLeaf !== null && tree.entries.has(previousLeaf)
              ? walkPiBranch(tree.entries, listing.leafId, null)
              : undefined;
          return {
            // Stale cursors span earlier turns; keep a synthetic ref to avoid rolling back too far.
            nativeTurnRef: cursorWasStale
              ? undefined
              : turnStartEntryId !== undefined
                ? providerRef(turnStartEntryId)
                : turnWalk.entryCount === 0
                  ? null
                  : undefined,
            leafId: listing.leafId,
            retainedNativeTurnIds: branch?.reachedStop === true ? branch.userEntryIds : undefined,
            ...(freshAssistantEntries !== undefined &&
            turnWalk !== null &&
            turnWalk.reachedStop &&
            freshAssistantEntries.length > 0
              ? { freshAssistantEntries: freshAssistantEntries.reverse() }
              : {}),
          };
        },
        // Stop waits for this. One deadline covers both listings and the session file read.
        (effect, timeoutMs = PI_REQUEST_TIMEOUT_MS) =>
          effect.pipe(
            Effect.timeoutOrElse({
              duration: timeoutMs,
              orElse: () =>
                Effect.sync(() => {
                  leafCursorStale = true;
                  return null;
                }),
            }),
          ),
      );

      const finalizeTurn = Effect.fnUntraced(function* (state: PiThreadState, readUsage = true) {
        const turn = state.activeTurn;
        if (turn === null) return;
        if (readUsage) {
          yield* refreshTodoSnapshot(state);
          yield* refreshNativeSubagents(state);
        }
        state.activeTurn = null;
        state.settledTurn = turn;
        const interrupted = turn.interrupted || turn.nativeAborted;
        const completedAt = yield* DateTime.now;
        yield* completeOpenStreamItems(turn);
        for (const [toolCallId, toolName] of turn.streamedToolCalls) {
          yield* emitToolItem(turn, { toolCallId, toolName, isError: true }, "end");
        }
        turn.streamedToolCalls.clear();
        turn.streamToolBlocks.clear();
        if (turn.activeCompaction !== null) {
          const status = interrupted ? "cancelled" : turn.failure === null ? "completed" : "failed";
          yield* emitCompaction(turn, turn.activeCompaction, status);
          turn.activeCompaction = null;
        }
        if (turn.activeProviderRetry !== null) {
          if (interrupted) {
            yield* emitProviderRetry(turn, turn.activeProviderRetry, "interrupted", completedAt);
            turn.activeProviderRetry = null;
          } else if (turn.failure === null) {
            yield* emitProviderRetry(turn, turn.activeProviderRetry, "completed", completedAt);
            turn.activeProviderRetry = null;
          }
        }
        yield* secretInputs.closeAll();
        yield* cancelPendingPrompts(completedAt);
        for (const steer of turn.unreadSteers.splice(0)) {
          yield* emitSteerStatus(
            turn,
            steer.messageId,
            interrupted || closed ? "cancelled" : "completed",
          );
        }
        const treeRefs =
          turn.stopTreeRefs !== undefined
            ? turn.stopTreeRefs
            : yield* captureTurnTreeRefs(stopRequested ? 2_000 : PI_REQUEST_TIMEOUT_MS);
        if (PI_PROVIDER === "omp" && treeRefs?.freshAssistantEntries !== undefined)
          yield* attachFreshAssistantEntryIds(turn, treeRefs.freshAssistantEntries);
        const tokenUsage = readUsage ? yield* readTokenUsage(turn, completedAt) : undefined;
        const failure = interrupted ? null : (turn.rejectedPromptFailure ?? turn.failure);
        const status = interrupted ? "interrupted" : failure !== null ? "failed" : "completed";
        yield* emit({
          type: "provider_turn.updated",
          driver: PI_PROVIDER,
          threadId: turn.turnInput.threadId,
          providerTurn: {
            ...turn.providerTurn,
            ...(treeRefs === null || treeRefs.nativeTurnRef === undefined
              ? {}
              : { nativeTurnRef: treeRefs.nativeTurnRef }),
            ...(state.providerThread.nativeThreadRef === null
              ? {}
              : { nativeThreadRef: state.providerThread.nativeThreadRef }),
            status,
            completedAt,
            ...(tokenUsage === undefined ? {} : { tokenUsage }),
            ...(turn.modelTiming === undefined ? {} : { modelTiming: turn.modelTiming }),
            turnTokenUsage: turnTokenUsage(turn, status),
          },
        });
        yield* updateProviderThread(
          state,
          {
            status: "idle",
            ...(treeRefs === null
              ? {}
              : {
                  nativeConversationHeadRef:
                    treeRefs.leafId === null ? null : providerRef(treeRefs.leafId),
                }),
          },
          treeRefs?.retainedNativeTurnIds,
        );
        yield* updateProviderSession(
          failure !== null ? "error" : "ready",
          failure?.message ?? null,
        );
        if (failure !== null) {
          const failureItemId = `terminal-failure:${turn.providerTurn.id}`;
          if (turn.activeProviderRetry !== null) {
            yield* emitProviderRetry(
              turn,
              { ...turn.activeProviderRetry, failure },
              "failed",
              completedAt,
            );
          } else {
            yield* emit({
              type: "turn_item.updated",
              driver: PI_PROVIDER,
              turnItem: {
                ...baseItemFields(turn, failureItemId, completedAt, completedAt),
                status: "failed",
                title: null,
                completedAt,
                type: "error",
                failure,
              },
            });
          }
          yield* emit({
            type: "turn.terminal",
            driver: PI_PROVIDER,
            providerThreadId: state.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.turnInput.runOrdinal,
            failureItemOrdinal: itemOrdinal(turn, failureItemId),
            status: "failed",
            failure,
            ...(!closed &&
            !stopRequested &&
            ([...(state.nativeSubagents?.values() ?? [])].some(
              ({ subagent, turnItem }) =>
                turnItem.providerTurnId === turn.providerTurn.id &&
                (subagent.status === "pending" ||
                  subagent.status === "running" ||
                  subagent.status === "waiting"),
            ) ||
              [...openTools.values()].some((toolTurn) => toolTurn === turn))
              ? { childTurnsContinue: true }
              : {}),
            ...(turn.activeProviderRetry === null
              ? {}
              : {
                  retry: turn.activeProviderRetry.retry,
                  retryStartedAt: turn.activeProviderRetry.startedAt,
                }),
            threadDisposition: "reusable",
          });
        } else {
          yield* emit({
            type: "turn.terminal",
            driver: PI_PROVIDER,
            providerThreadId: state.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.turnInput.runOrdinal,
            status: interrupted ? "interrupted" : "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          const sessionFile = state.providerThread.nativeThreadRef?.nativeId;
          if (!interrupted && sessionFile != null) {
            const source = promptSuggestionSource(turn.turnInput, turn.lastAcceptedSteer);
            const predict =
              turn.hasModelPrompt &&
              canSuggestPrompt(source) &&
              !source.message.text.trim().startsWith("/");
            yield* runPromptSampler(
              turn.turnInput.threadId,
              predict ? samplePromptSuggestion(sessionFile, source) : null,
            );
          }
        }
      });

      const adoptLiveSessionFile = (state: PiThreadState, stateData: unknown) => {
        const sessionFile = stateSessionFile(stateData);
        const previousFile = state.providerThread.nativeThreadRef?.nativeId;
        if (sessionFile === undefined || sessionFile === previousFile) return;
        if (previousFile != null) state.supersededSessionFiles.add(previousFile);
        state.supersededSessionFiles.delete(sessionFile);
        state.providerThread = {
          ...state.providerThread,
          nativeThreadRef: providerRef(sessionFile),
        };
        lastNativeThreadId = sessionFile;
      };

      const scheduleSettleProbe = (
        turn: ActivePiTurn,
        settleAfterAgentActivity = false,
        attempt = 1,
      ) => {
        const providerTurnId = turn.providerTurn.id;
        const settleProbeGeneration = turn.settleProbeGeneration;
        return request({ type: "get_state" }, 2_000).pipe(
          Effect.matchEffect({
            onSuccess: (data) =>
              Queue.offer(connection.events, {
                type: "t3.settle_probe",
                providerTurnId,
                settleAfterAgentActivity,
                settleProbeGeneration,
                attempt,
                data,
              }),
            // Failed probes must reach the pump; command-only turns emit no agent events to settle them.
            onFailure: () =>
              Queue.offer(connection.events, {
                type: "t3.settle_probe",
                providerTurnId,
                settleAfterAgentActivity,
                settleProbeGeneration,
                attempt,
                probeFailed: true,
              }),
          }),
          Effect.ignore,
          Effect.forkIn(scope),
        );
      };

      const stopPendingWake = Effect.fnUntraced(function* (wake: PiWake) {
        if (pendingWake !== wake || threadState !== wake.state || closed) return;
        pendingWake = null;
        stopRequested = true;
        yield* cancelPendingPrompts(yield* DateTime.now, true);
        yield* connection.terminate;
      });

      const handleSessionEvent = Effect.fnUntraced(function* (event: PiRpcRecord) {
        if (
          options.runtime?.browserStateEventName !== undefined &&
          event.type === "extension_event" &&
          event.name === options.runtime.browserStateEventName
        ) {
          const status = recordString(event.data, "status");
          if (event.data === null || status === "closed") {
            sessionEntity = { ...sessionEntity, omoBrowserState: null };
            yield* updateProviderSession(sessionEntity.status);
          } else {
            const decoded = decodeOmoBrowserState(event.data);
            if (Option.isSome(decoded)) {
              sessionEntity = { ...sessionEntity, omoBrowserState: decoded.value };
              yield* updateProviderSession(sessionEntity.status);
            }
          }
          return;
        }
        if (event.type === "question_updated") {
          const pending = Array.from(pendingPrompts.values()).find(
            (candidate) =>
              candidate.method === "question" &&
              candidate.nativeRequestId === recordString(event, "id"),
          );
          const deadline = recordNumber(event, "deadlineAtMs");
          const remaining = recordNumber(event, "remainingMs");
          const now = yield* DateTime.now;
          const deadlineAtMs =
            deadline ??
            (remaining === undefined ? undefined : DateTime.toEpochMillis(now) + remaining);
          if (pending !== undefined && deadlineAtMs !== undefined) {
            pending.expiresAt = deadlineAtMs;
            if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
            const now = yield* DateTime.now;
            pending.expirationFiber = yield* Effect.sleep(
              Duration.millis(Math.max(0, deadlineAtMs - DateTime.toEpochMillis(now))),
            ).pipe(
              Effect.andThen(
                Queue.offer(connection.events, {
                  type: "t3.ui_request_expired",
                  requestId: String(pending.runtimeRequest.id),
                  pending,
                }),
              ),
              Effect.asVoid,
              Effect.forkIn(scope),
            );
          }
          return;
        }
        if (event.type === "question_resolved") {
          const pending = Array.from(pendingPrompts.values()).find(
            (candidate) =>
              candidate.method === "question" &&
              candidate.nativeRequestId === recordString(event, "id"),
          );
          if (pending !== undefined) {
            pendingPrompts.delete(String(pending.runtimeRequest.id));
            rememberFinishedPrompt(String(pending.runtimeRequest.id));
            if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
            const resolvedAt = yield* DateTime.now;
            const resolved = ["answered", "comment-submitted"].includes(
              recordString(event, "outcome") ?? "",
            );
            pending.runtimeRequest = {
              ...pending.runtimeRequest,
              status: resolved ? "resolved" : "cancelled",
              resolvedAt,
            };
            yield* emit({
              type: "runtime_request.updated",
              driver: PI_PROVIDER,
              threadId: pending.node.threadId,
              runtimeRequest: pending.runtimeRequest,
            });
            yield* emit({
              type: "node.updated",
              driver: PI_PROVIDER,
              node: {
                ...pending.node,
                status: resolved ? "completed" : "cancelled",
                completedAt: resolvedAt,
              },
            });
            yield* emit({
              type: "turn_item.updated",
              driver: PI_PROVIDER,
              turnItem: {
                ...pending.turnItem,
                status: resolved ? "completed" : "cancelled",
                completedAt: resolvedAt,
                updatedAt: resolvedAt,
              },
            });
          }
          return;
        }
        if (
          options.runtime?.todo !== undefined &&
          event.type === "extension_event" &&
          event.name === options.runtime.todo.eventName
        ) {
          if (threadState !== null) yield* acceptTodoSnapshot(threadState, event.data);
          return;
        }
        if (
          options.runtime?.nativeSideQuestions?.eventName !== undefined &&
          event.type === "extension_event" &&
          event.name === options.runtime.nativeSideQuestions.eventName
        ) {
          return;
        }
        if (event["type"] === "t3.extension_status_reset") {
          const reset = extensionStatusReset;
          if (reset !== null && event["reset"] === reset) {
            // Extensions restart with the session; their startup notices belong to no turn.
            if (threadState !== null) threadState.settledTurn = null;
            reset.previous = sessionEntity.extensionStatuses ?? [];
            reset.touched.clear();
            yield* clearExtensionStatuses();
            yield* clearExtensionWidgets();
            yield* clearOmoBrowserState();
            yield* Deferred.succeed(reset.ready, undefined);
          }
          return;
        }
        if (event["type"] === "extension_ui_request" && event["method"] === "setStatus") {
          if (recordString(event, "statusKey") === PI_T3_COMPACTION_POINT_STATUS) {
            const point = Option.getOrUndefined(
              decodePiJson(recordString(event, "statusText") ?? ""),
            );
            if (recordField(point, "cleared") === true) preparedMayBeInstalled = false;
            const model = recordString(point, "model");
            const tokens = nonNegativeInteger(point, "tokens");
            compactionPoint =
              model === undefined || tokens === undefined || tokens === 0
                ? null
                : { model, tokens };
            return;
          }
          yield* updateExtensionStatus(event);
          return;
        }
        if (event.type === "secret_input_settled") {
          const id = recordString(event, "id");
          if (id !== undefined) yield* secretInputs.settle(id, event.outcome);
          return;
        }
        // Model hooks can show dialogs before turn ownership; keep requests session-scoped and buffer output.
        const interactiveUiRequest =
          event["type"] === "extension_ui_request" &&
          ["select", "confirm", "input", "editor", "question"].includes(String(event["method"]));
        const openToolCallId =
          event["type"] === "tool_execution_update" || event["type"] === "tool_execution_end"
            ? recordString(event, "toolCallId")
            : undefined;
        const openToolTurn =
          openToolCallId === undefined ? undefined : openTools.get(openToolCallId);
        if (
          threadState?.activeTurn === null &&
          pendingWake !== null &&
          openToolTurn === undefined &&
          !interactiveUiRequest &&
          !String(event["type"]).startsWith("t3.") &&
          event["type"] !== "response"
        ) {
          pendingWake.events.push(event);
          if (event["type"] === "agent_start") yield* updateProviderSession("running", null);
          if (event["type"] === "agent_settled") yield* updateProviderSession("ready", null);
          return;
        }
        const state = threadState;
        const turn = state?.activeTurn ?? null;
        if (
          options.runtime?.modelTimingEventName !== undefined &&
          event.type === "extension_event" &&
          event.name === options.runtime.modelTimingEventName
        ) {
          if (turn === null) return;
          const kind = recordString(event.data, "kind");
          const previous = turn.modelTiming;
          if (kind === "response") {
            turn.modelTiming = {
              ...previous,
              source: "omo_provider_hooks",
              observedModelRoundtrips: (previous?.observedModelRoundtrips ?? 0) + 1,
            };
          } else if (kind === "first_token" && previous && previous.firstTokenMs === undefined) {
            const firstTokenMs = recordNumber(event.data, "firstTokenMs");
            if (
              firstTokenMs !== undefined &&
              Number.isSafeInteger(firstTokenMs) &&
              firstTokenMs >= 0
            )
              turn.modelTiming = { ...previous, firstTokenMs };
          }
          return;
        }
        switch (event["type"]) {
          case "t3.native_subagents": {
            if (options.runtime?.nativeSubagents === undefined) {
              if (turn !== null) yield* emitSubagentTasks(turn, "", event, false);
            } else if (
              state !== null &&
              recordString(event, "nativeThreadId") ===
                state.providerThread.nativeThreadRef?.nativeId
            ) {
              yield* emitSubagentTasks(turn, "", event, false, state);
            }
            return;
          }
          case "agent_start": {
            if (
              turn === null &&
              state?.providerThread.appThreadId != null &&
              continuationRequests !== undefined &&
              !closed &&
              !stopRequested
            ) {
              const wake: PiWake = { state, events: [event] };
              pendingWake = wake;
              if (rollbackBarrier !== null || historyInProgress) {
                yield* stopPendingWake(wake);
                return;
              }
              yield* updateProviderSession("running", null);
              yield* continuationRequests
                .offer({
                  threadId: state.providerThread.appThreadId,
                  providerThreadId: state.providerThread.id,
                  driver: PI_PROVIDER,
                  detail: null,
                  delivery: "adapter_buffered",
                  dispatchIfCurrent: (dispatch) =>
                    sessionEventPermit.withPermits(1)(
                      Effect.suspend(() =>
                        pendingWake === wake && threadState === state && !closed
                          ? dispatch.pipe(
                              Effect.asSome,
                              // The wake's run now holds the task open, so the settled turn can end.
                              Effect.tap(() => releaseAsyncCompletionWakeHolds()),
                              Effect.tapError(() => stopPendingWake(wake)),
                            )
                          : Effect.succeedNone,
                      ),
                    ),
                  clearIfCurrent: () => sessionEventPermit.withPermits(1)(stopPendingWake(wake)),
                })
                .pipe(Effect.tapError(() => stopPendingWake(wake)));
              return;
            }
            if (turn === null) {
              unsolicitedActivityDetected = true;
              yield* updateProviderSession("error", PI_UNSOLICITED_ACTIVITY_ERROR);
              yield* connection.terminate;
              return;
            }
            turn.sawAgentActivity = true;
            turn.nativeAborted = false;
            turn.settleProbeGeneration += 1;
            return;
          }
          case "message_start": {
            const message = event["message"];
            const role = recordString(message, "role");
            if (historyEnabled && turn !== null) turn.awaitingAssistantEntry = false;
            if (turn !== null && role === "assistant") {
              turn.sawAgentActivity = true;
              turn.messageOrdinal += 1;
              turn.streamingUsage = undefined;
              turn.currentMessageModel = piMessageModel(message);
            }
            const readSteer = role === "user" ? turn?.unreadSteers.shift() : undefined;
            if (turn !== null && readSteer !== undefined) {
              yield* emitSteerStatus(turn, readSteer.messageId, "completed", true);
            }
            return;
          }
          case "message_update": {
            if (turn === null) return;
            turn.sawAgentActivity = true;
            // Pi sends auto_retry_end only after the message ends; streamed output is recovery.
            if (turn.activeProviderRetry !== null) {
              const recoveredAt = yield* DateTime.now;
              yield* emitProviderRetry(turn, turn.activeProviderRetry, "completed", recoveredAt);
              turn.activeProviderRetry = null;
            }
            const messageModel = piMessageModel(recordField(event, "message"));
            if (messageModel !== undefined) turn.currentMessageModel = messageModel;
            yield* reportLiveUsage(turn, event["usage"], {
              model: messageModel ?? turn.currentMessageModel,
            });
            const delta = event["assistantMessageEvent"];
            const deltaType = recordString(delta, "type");
            const contentIndex = recordNumber(delta, "contentIndex") ?? 0;
            if (deltaType === "text_start" || deltaType === "thinking_start") {
              // A provider that reconnects mid-block starts it again; its earlier text is abandoned.
              const restarted = turn.streamItems.get(
                `${turn.providerTurn.id}:m${turn.messageOrdinal}:c${contentIndex}`,
              );
              if (restarted !== undefined && !restarted.completed) restarted.text = "";
              return;
            }
            if (deltaType === "text_delta" || deltaType === "thinking_delta") {
              const item = yield* streamItemFor(
                turn,
                deltaType === "text_delta" ? "assistant_message" : "reasoning",
                contentIndex,
              );
              item.text += recordString(delta, "delta") ?? "";
              yield* scheduleStreamFlush(turn, item);
              return;
            }
            if (deltaType === "text_end" || deltaType === "thinking_end") {
              const item = yield* streamItemFor(
                turn,
                deltaType === "text_end" ? "assistant_message" : "reasoning",
                contentIndex,
              );
              yield* completeStreamItem(
                turn,
                item,
                recordString(delta, "content") ?? recordString(delta, "thinking"),
              );
              return;
            }
            if (deltaType === "toolcall_start") {
              const toolCallId = recordString(delta, "id");
              const toolName = recordString(delta, "toolName");
              if (!toolCallId || !toolName || toolName === "subagent") return;
              turn.streamToolBlocks.set(contentIndex, { toolCallId, toolName, partialJson: "" });
              turn.streamedToolCalls.set(toolCallId, toolName);
              yield* emitToolItem(turn, { toolCallId, toolName, args: {} }, "stream");
              return;
            }
            if (deltaType === "toolcall_delta") {
              const block = turn.streamToolBlocks.get(contentIndex);
              if (block === undefined) return;
              const chunk = recordString(delta, "delta") ?? "";
              block.partialJson += chunk;
              const fields = chunk.includes('"')
                ? extractStreamedToolField(block.partialJson)
                : null;
              if (fields !== null) {
                turn.streamToolBlocks.delete(contentIndex);
                yield* emitToolItem(
                  turn,
                  { toolCallId: block.toolCallId, toolName: block.toolName, args: fields },
                  "stream",
                );
              } else if (block.partialJson.length >= STREAMED_TOOL_JSON_SCAN_LIMIT) {
                turn.streamToolBlocks.delete(contentIndex);
              }
              return;
            }
            if (deltaType === "toolcall_end") {
              turn.streamToolBlocks.delete(contentIndex);
              return;
            }
            return;
          }
          case "message_end": {
            const message = event["message"];
            // pi.sendMessage({ display: true }) records, shown in Pi's own UI whenever they arrive.
            if (
              recordString(message, "role") === "custom" &&
              recordField(message, "display") === true
            ) {
              const target = extensionOutputTurn(state);
              const text = contentText(recordField(message, "content"));
              if (target === null || text.length === 0) return;
              yield* emitSystemNotice(
                target,
                `custom:${target.providerTurn.id}:${target.nextItemOrdinal}`,
                text,
                "info",
              );
              return;
            }
            if (turn === null) return;
            if (recordString(message, "role") !== "assistant") return;
            yield* completeOpenStreamItems(turn);
            turn.streamToolBlocks.clear();
            addMessageUsage(turn, message, recordField(message, "usage"));
            turn.streamingUsage = undefined;
            turn.currentMessageModel = undefined;
            yield* reportLiveUsage(turn, recordField(message, "usage"));
            if (historyEnabled) turn.awaitingAssistantEntry = true;
            const stopReason = recordString(message, "stopReason");
            if (stopReason !== undefined && stopReason !== "toolUse") {
              for (const [toolCallId, toolName] of turn.streamedToolCalls) {
                yield* emitToolItem(
                  turn,
                  { toolCallId, toolName, isError: true, aborted: stopReason === "aborted" },
                  "end",
                );
              }
            }
            if (stopReason === "error") {
              if (turn.failure === null) {
                turn.failure = makeProviderFailure({
                  message: recordString(message, "errorMessage") ?? "Pi reported a model error.",
                  class: "provider_error",
                });
              }
            } else if (stopReason !== "aborted" && turn.activeProviderRetry === null) {
              turn.failure = null;
            }
            return;
          }
          case "entry_appended": {
            if (turn?.awaitingAssistantEntry !== true) return;
            const entry = event["entry"];
            if (recordField(entry, "type") !== "message") return;
            turn.awaitingAssistantEntry = false;
            const id = recordString(entry, "id");
            const message = recordField(entry, "message");
            if (id === undefined || recordString(message, "role") !== "assistant") return;
            const content = recordField(message, "content");
            if (!Array.isArray(content)) return;
            for (const [index, block] of content.entries()) {
              if (recordField(block, "type") !== "text") continue;
              const item = turn.streamItems.get(
                `${turn.providerTurn.id}:m${turn.messageOrdinal}:c${index}`,
              );
              if (item?.kind === "assistant_message" && item.completed && item.published)
                yield* emitStreamItem(turn, item, false, id);
            }
            return;
          }
          case "tool_execution_start":
            if (turn !== null) {
              turn.sawAgentActivity = true;
              yield* emitToolItem(turn, event, "start");
            }
            return;
          case "tool_execution_update": {
            const targetTurn = openToolTurn ?? turn;
            if (targetTurn !== null) yield* emitToolItem(targetTurn, event, "update");
            return;
          }
          case "tool_execution_end": {
            const targetTurn = openToolTurn ?? turn;
            if (targetTurn !== null) {
              yield* emitToolItem(targetTurn, event, "end");
              if (
                state !== null &&
                event.isError !== true &&
                options.runtime?.todo?.toolNames.includes(String(event.toolName))
              ) {
                yield* refreshTodoSnapshot(state);
              }
            }
            return;
          }
          case "compaction_start": {
            if (turn === null) return;
            turn.settleProbeGeneration += 1;
            turn.sawCompaction = true;
            if (turn.activeCompaction !== null) {
              yield* emitCompaction(turn, turn.activeCompaction, "cancelled");
            }
            const startedAt = yield* DateTime.now;
            const compaction = {
              nativeItemId: compactionNativeItemId(turn),
              startedAt,
            } satisfies PiCompactionState;
            turn.activeCompaction = compaction;
            yield* emitCompaction(turn, compaction, "running");
            return;
          }
          case "compaction_end": {
            if (turn === null) return;
            const observedAt = yield* DateTime.now;
            const compaction = turn.activeCompaction ?? {
              nativeItemId: compactionNativeItemId(turn),
              startedAt: observedAt,
            };
            turn.activeCompaction = null;
            const result = event["result"];
            if (result === null || result === undefined) {
              if (event["aborted"] === true) {
                yield* emitCompaction(turn, compaction, "cancelled");
                if (
                  (turn.settleWhenIdle || !turn.sawAgentActivity) &&
                  releasedPromptTurnId !== turn.providerTurn.id
                ) {
                  yield* scheduleSettleProbe(turn, turn.settleWhenIdle);
                }
                return;
              }
              const errorMessage =
                recordString(event, "errorMessage") ?? "Pi context compaction failed.";
              yield* emitCompaction(turn, compaction, "failed", {
                summary: errorMessage.slice(0, 1_000),
              });
              if (
                (turn.settleWhenIdle || !turn.sawAgentActivity) &&
                releasedPromptTurnId !== turn.providerTurn.id
              ) {
                yield* scheduleSettleProbe(turn, turn.settleWhenIdle);
              }
              return;
            }
            // Clear overflow failures only when compaction will retry; ordinary compaction must retain exhausted retries.
            if (event["willRetry"] === true) turn.failure = null;
            const title = options.runtime?.compactionTitle?.(event);
            const summary = recordString(result, "summary");
            const beforeTokenCount = nonNegativeInteger(result, "tokensBefore");
            const afterTokenCount = nonNegativeInteger(result, "estimatedTokensAfter");
            turn.latestCompactionAfterTokens = afterTokenCount ?? null;
            yield* emitCompaction(turn, compaction, "completed", {
              ...(title === undefined ? {} : { title }),
              ...(summary === undefined ? {} : { summary }),
              ...(beforeTokenCount === undefined ? {} : { beforeTokenCount }),
              ...(afterTokenCount === undefined ? {} : { afterTokenCount }),
            });
            if (
              (turn.settleWhenIdle || !turn.sawAgentActivity) &&
              releasedPromptTurnId !== turn.providerTurn.id
            ) {
              yield* scheduleSettleProbe(turn, turn.settleWhenIdle);
            }
            return;
          }
          case "auto_retry_start": {
            if (turn === null) return;
            const emittedAt = yield* DateTime.now;
            const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? 1));
            const maxAttempts = Math.max(
              attempt,
              Math.trunc(recordNumber(event, "maxAttempts") ?? attempt),
            );
            const retryDelayMs = Math.max(0, Math.trunc(recordNumber(event, "delayMs") ?? 0));
            const failure = makeProviderFailure({
              message: recordString(event, "errorMessage") ?? "Pi provider request failed.",
              class: "provider_error",
              retryable: true,
            });
            const current = turn.activeProviderRetry;
            const providerRetry = {
              retry: { attempt, maxAttempts, retryDelayMs },
              failure,
              startedAt: current?.startedAt ?? emittedAt,
              itemOrdinal:
                current?.itemOrdinal ??
                itemOrdinal(turn, `terminal-failure:${turn.providerTurn.id}`),
            } satisfies PiProviderRetryState;
            turn.activeProviderRetry = providerRetry;
            yield* emitProviderRetry(turn, providerRetry, "running", emittedAt);
            return;
          }
          case "auto_retry_end": {
            if (turn === null) return;
            const emittedAt = yield* DateTime.now;
            if (event["success"] === true) {
              // Successful retries supersede the failure agent_settled would reuse.
              if (turn.activeProviderRetry !== null) {
                const attempt = Math.max(
                  1,
                  Math.trunc(
                    recordNumber(event, "attempt") ?? turn.activeProviderRetry.retry.attempt,
                  ),
                );
                const recoveredRetry = {
                  ...turn.activeProviderRetry,
                  retry: { ...turn.activeProviderRetry.retry, attempt },
                };
                yield* emitProviderRetry(turn, recoveredRetry, "completed", emittedAt);
                turn.activeProviderRetry = null;
              }
              turn.failure = null;
              return;
            }
            const failure = makeProviderFailure({
              message: recordString(event, "finalError") ?? "Pi auto-retry failed.",
              class: "provider_error",
              retryable: false,
            });
            const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? 1));
            const current = turn.activeProviderRetry;
            const providerRetry = {
              retry: {
                attempt,
                maxAttempts: current?.retry.maxAttempts ?? attempt,
                retryDelayMs: current?.retry.retryDelayMs ?? null,
              },
              failure,
              startedAt: current?.startedAt ?? emittedAt,
              itemOrdinal:
                current?.itemOrdinal ??
                itemOrdinal(turn, `terminal-failure:${turn.providerTurn.id}`),
            } satisfies PiProviderRetryState;
            turn.activeProviderRetry = providerRetry;
            turn.failure = failure;
            yield* emitProviderRetry(turn, providerRetry, "failed", emittedAt);
            return;
          }
          case "extension_ui_request":
            yield* handleExtensionUiRequest(event);
            return;
          case "extension_error": {
            yield* emitExtensionError(event);
            return;
          }
          case "agent_settled": {
            yield* refreshNativeStatus();
            if (turn?.interrupted === true) {
              if (state === null) return;
              const liveState = yield* request({ type: "get_state" }, 2_000).pipe(
                Effect.orElseSucceed(() => undefined),
              );
              adoptLiveSessionFile(state, liveState);
              yield* finalizeTurn(state);
              return;
            }
            if (turn !== null) {
              turn.nativeAborted = event["aborted"] === true;
              turn.settleWhenIdle = true;
              turn.settleProbeGeneration += 1;
              if (
                turn.adoptedWake &&
                pendingPromptResponses.some(
                  (pending) =>
                    pending.providerTurnId === turn.providerTurn.id &&
                    pending.kind === "turn_start",
                )
              )
                return;
              yield* scheduleSettleProbe(turn, true);
            }
            return;
          }
          case "response": {
            const command = recordString(event, "command");
            if (command === "compact") {
              const pendingCompact = pendingCompactResponses.shift();
              const compactTurn =
                pendingCompact?.providerTurnId === turn?.providerTurn.id ? turn : null;
              if (compactTurn !== null) compactTurn.manualCompactInFlight = false;
              if (event["success"] === true) {
                if (
                  pendingCompact?.kind === "turn_start" &&
                  compactTurn !== null &&
                  compactTurn.promptMayBeCommandOnly &&
                  !compactTurn.sawAgentActivity
                ) {
                  yield* scheduleSettleProbe(compactTurn);
                }
                return;
              }
              if (event["success"] !== false) return;
              if (compactTurn === null) return;
              if (compactTurn.activeCompaction !== null) return;
              if (pendingCompact?.kind === "steer") {
                yield* Effect.logWarning("Pi rejected a compact steer.", {
                  errorLength: recordString(event, "error")?.length,
                });
                return;
              }
              if (!compactTurn.sawCompaction) {
                compactTurn.failure = makeProviderFailure({
                  message: recordString(event, "error") ?? "Pi compact failed.",
                  class: "provider_error",
                });
                if (state !== null) yield* finalizeTurn(state);
                return;
              }
              if (!compactTurn.sawAgentActivity) {
                yield* scheduleSettleProbe(compactTurn);
              }
              return;
            }
            if (command === "prompt" && typeof event["id"] === "string") return;
            const pendingPrompt = command === "prompt" ? pendingPromptResponses.shift() : undefined;
            const responseTurn =
              pendingPrompt?.providerTurnId === turn?.providerTurn.id ? turn : null;
            if (
              event["success"] === false &&
              nativeCompacting &&
              recordString(event, "error")?.startsWith(PI_COMPACTING_PROMPT_REJECTION) === true &&
              pendingPrompt !== undefined &&
              responseTurn !== null
            ) {
              heldPrompts.splice(rejectedHeldCount++, 0, pendingPrompt);
              return;
            }
            // Settlement is not probed while a steer awaits its ack (see
            // compaction_end); once Pi answers, the run it may have started is
            // visible to get_state.
            if (pendingPrompt?.kind === "steer" && responseTurn?.settleWhenIdle === true) {
              yield* scheduleSettleProbe(responseTurn, true);
            }
            if (event["success"] === true) {
              const disposition = recordString(recordField(event, "data"), "disposition");
              if (responseTurn !== null) {
                // Agent activity does not prove the model saw this turn's input: a buffered wake runs
                // without it, and an accepted steer can follow an initial prompt handled locally.
                // A finished task's notice is not the user's input, so it changes neither.
                if (disposition !== "handled") {
                  if (pendingPrompt?.steer?.delegatedCompletion === undefined) {
                    responseTurn.hasModelPrompt = true;
                    if (pendingPrompt?.steer !== undefined)
                      responseTurn.lastAcceptedSteer = pendingPrompt.steer;
                  }
                } else if (pendingPrompt?.kind === "turn_start")
                  responseTurn.promptMayBeCommandOnly = true;
              }
              if (
                pendingPrompt?.steer !== undefined &&
                responseTurn !== null &&
                disposition === "queued"
              ) {
                responseTurn.unreadSteers.push({
                  messageId: pendingPrompt.steer.messageId,
                  text: recordString(pendingPrompt.record, "message") ?? "",
                });
                yield* emitSteerStatus(responseTurn, pendingPrompt.steer.messageId, "pending");
              }
              // Command-only prompts emit no agent_settled; probe idle and re-queue behind preceding native events.
              if (
                pendingPrompt?.kind === "turn_start" &&
                responseTurn !== null &&
                (((responseTurn.promptMayBeCommandOnly || disposition === "handled") &&
                  !responseTurn.sawAgentActivity) ||
                  (responseTurn.adoptedWake &&
                    (responseTurn.settleWhenIdle || responseTurn.promptMayBeCommandOnly)))
              ) {
                yield* scheduleSettleProbe(responseTurn, responseTurn.adoptedWake);
              }
              return;
            }
            if (event["success"] !== false) return;
            if (command === "steer" || pendingPrompt?.kind === "steer") {
              // A rejected steer refuses only that message; its target turn keeps running.
              yield* Effect.logWarning("Pi rejected a steer message.", {
                errorLength: recordString(event, "error")?.length,
              });
              return;
            }
            const failedTurn =
              command === "prompt" && pendingPrompt?.kind === "turn_start"
                ? responseTurn
                : command === "parse"
                  ? turn
                  : null;
            if (failedTurn !== null) {
              const failure = makeProviderFailure({
                message: recordString(event, "error") ?? "Pi rejected the prompt.",
                class: "provider_error",
              });
              if (failedTurn.adoptedWake && command === "prompt") {
                failedTurn.rejectedPromptFailure = failure;
                failedTurn.settleWhenIdle = true;
                yield* scheduleSettleProbe(failedTurn, true);
              } else {
                failedTurn.failure = failure;
                if (state !== null) yield* finalizeTurn(state);
              }
            }
            return;
          }
          case "t3.ui_request_expired": {
            const requestId = recordString(event, "requestId");
            if (requestId === undefined) return;
            const pending = pendingPrompts.get(requestId);
            if (pending === undefined || pending !== event["pending"]) return;
            pendingPrompts.delete(requestId);
            yield* cancelPrompt(pending, yield* DateTime.now, true);
            return;
          }
          case "t3.flush_extension_errors": {
            for (const extensionError of outOfTurnExtensionErrors.splice(0)) {
              yield* emitExtensionError(extensionError);
            }
            return;
          }
          case "t3.rollback_barrier": {
            if (rollbackBarrier !== null && event["barrier"] === rollbackBarrier)
              yield* Deferred.succeed(rollbackBarrier, undefined);
            return;
          }
          case "t3.settle_probe": {
            const data = event["data"];
            const probeFailed = event["probeFailed"] === true;
            const settleAfterAgentActivity = event["settleAfterAgentActivity"] === true;
            const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? 1));
            if (
              turn === null ||
              turn.providerTurn.id !== event["providerTurnId"] ||
              turn.settleProbeGeneration !== event["settleProbeGeneration"] ||
              (!settleAfterAgentActivity && turn.sawAgentActivity) ||
              turn.activeCompaction !== null
            ) {
              return;
            }
            if (probeFailed) {
              if (!settleAfterAgentActivity) {
                if (state !== null) yield* finalizeTurn(state);
                return;
              }
              if (attempt < SETTLE_PROBE_MAX_ATTEMPTS) {
                yield* Effect.sleep(SETTLE_PROBE_RETRY_DELAY).pipe(
                  Effect.andThen(scheduleSettleProbe(turn, true, attempt + 1)),
                  Effect.forkIn(scope),
                );
                return;
              }
              stopRequested = true;
              yield* connection.terminate;
              return;
            }
            if (settleProbeIsClean(data)) {
              turn.settleWhenIdle = false;
              if (state === null) return;
              adoptLiveSessionFile(state, data);
              yield* finalizeTurn(state);
              return;
            }
            if (recordField(data, "isCompacting") === true) return;
            if (attempt < SETTLE_PROBE_BUSY_MAX_ATTEMPTS) {
              yield* Effect.sleep(settleProbeBusyDelay(attempt)).pipe(
                Effect.andThen(scheduleSettleProbe(turn, settleAfterAgentActivity, attempt + 1)),
                Effect.forkIn(scope),
              );
            }
            return;
          }
          default:
            return;
        }
      });

      yield* Effect.gen(function* () {
        while (true) {
          const activeConnection = connection;
          const event = yield* Queue.take(activeConnection.events).pipe(
            Effect.catchTag("PiRpcError", (error) =>
              Effect.gen(function* () {
                if (registrationLifecycle !== null) yield* Deferred.await(registrationLifecycle);
                if (activeConnection !== connection) return undefined;
                return yield* error;
              }),
            ),
          );
          if (event === undefined || activeConnection !== connection) continue;
          yield* sessionEventPermit.withPermits(1)(
            Effect.gen(function* () {
              if (activeConnection !== connection) return;
              // Tracked here rather than in handleSessionEvent, which also
              // replays buffered wake events after they were observed.
              if (event["type"] === "compaction_start") {
                nativeCompacting = true;
                nativeCompactions += 1;
              }
              if (event["type"] === "compaction_end") {
                nativeCompacting = false;
                if (preparedMayBeInstalled) {
                  yield* handPreparedCompaction(undefined).pipe(
                    Effect.ignore,
                    Effect.forkIn(scope),
                  );
                }
                // Send before the handler can probe settlement, so Pi sees the
                // prompt first. Prompts whose turn ended or is stopping are dropped.
                rejectedHeldCount = 0;
                for (const held of heldPrompts.splice(0)) {
                  const turn = threadState?.activeTurn;
                  if (
                    turn?.providerTurn.id !== held.providerTurnId ||
                    turn.interrupted ||
                    stopRequested
                  )
                    continue;
                  yield* sendPrompt(held);
                  releasedPromptTurnId = held.providerTurnId;
                }
              }
              yield* handleSessionEvent(event).pipe(
                Effect.ensuring(Effect.sync(() => (releasedPromptTurnId = null))),
              );
            }),
          );
        }
      }).pipe(
        Effect.catchCause((cause) =>
          sessionEventPermit.withPermits(1)(
            Effect.gen(function* () {
              runtimeRetired = true;
              const state = threadState;
              const idle =
                state !== null &&
                state.activeTurn === null &&
                pendingWake === null &&
                piAsyncRuns.size === 0 &&
                asyncCompletionWakeHolds.size === 0 &&
                openTools.size === 0 &&
                pendingPrompts.size === 0 &&
                pendingPromptResponses.length === 0 &&
                pendingCompactResponses.length === 0 &&
                !nativeCompacting &&
                rollbackBarrier === null &&
                extensionStatusReset === null;
              openTools.clear();
              if (extensionStatusReset !== null)
                yield* Deferred.fail(
                  extensionStatusReset.ready,
                  protocolError("Pi transport closed during status reset"),
                );
              if (rollbackBarrier !== null)
                yield* Deferred.fail(
                  rollbackBarrier,
                  protocolError("Pi transport closed during rollback"),
                );
              pendingWake = null;
              const interrupted = state?.activeTurn?.interrupted === true;
              if (state?.activeTurn != null) {
                state.activeTurn.failure = interrupted
                  ? null
                  : (state.activeTurn.failure ??
                    makeProviderFailure({
                      cause,
                      message: "Pi process exited unexpectedly.",
                      class: "transport_error",
                    }));
                yield* finalizeTurn(state, false);
              }
              yield* cancelPendingPrompts(yield* DateTime.now, true);
              if (unsolicitedActivityDetected) {
                yield* updateProviderSession("error", PI_UNSOLICITED_ACTIVITY_ERROR);
                yield* Queue.end(events);
              } else if (stopRequested || idle) {
                yield* updateProviderSession("stopped", null);
                yield* Queue.end(events);
              } else {
                yield* updateProviderSession(
                  "error",
                  interrupted ? "Pi process was stopped." : "Pi process exited unexpectedly.",
                );
                yield* Queue.fail(
                  events,
                  new ProviderAdapter.ProviderAdapterEventStreamError({
                    driver: PI_PROVIDER,
                    providerSessionId: input.providerSessionId,
                    cause,
                  }),
                );
              }
            }),
          ),
        ),
        Effect.forkIn(scope),
      );

      const discoverModels = Effect.fnUntraced(function* () {
        const modelsData = yield* request({ type: "get_available_models" }).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        const models = recordField(modelsData, "models");
        if (Array.isArray(models)) {
          for (const model of models) rememberModelContextWindow(model);
          discoveredModels = models;
        }
      });

      const forkSessionIntoCwd = Effect.fnUntraced(function* (
        sourceFile: string,
        boundary: PiForkBoundary,
        createdAt: DateTime.Utc,
      ) {
        // CLI --fork uses Pi's own session format and sets the destination cwd. RPC
        // switch_session/clone alone would retain the source cwd.
        const forkLaunch = buildLaunch({
          launchArgs: resolvedLaunchArgs.args,
          environment: sessionEnvironment,
          mcpSession: undefined,
          extensionPath: undefined,
          shortLived: true,
          disableExtensions: true,
          disableTools: true,
        });
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const forkConnection = yield* connect({
              command: options.settings.binaryPath || options.runtime?.label.toLowerCase() || "pi",
              args: [...forkLaunch.args, "--fork", sourceFile],
              cwd,
              env: forkLaunch.env,
            });
            yield* Stream.fromQueue(forkConnection.events).pipe(
              Stream.runDrain,
              Effect.ignore,
              Effect.forkScoped,
            );
            const beforeEntry =
              boundary.type === "nothing"
                ? null
                : yield* piForkEntry(
                    boundary,
                    createdAt,
                    readAttachedListing(sourceFile, forkConnection.request),
                  );
            if (beforeEntry !== null) {
              const result = yield* forkConnection.request({
                type: "fork",
                entryId: beforeEntry,
              });
              if (recordField(result, "cancelled") === true) {
                return yield* protocolError("A Pi extension cancelled the session fork");
              }
            }
            const state = yield* forkConnection.request({ type: "get_state" });
            const file = stateSessionFile(state);
            if (file === undefined || file === sourceFile) {
              return yield* protocolError("Pi fork did not create a distinct session file");
            }
            return file;
          }),
        ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      });

      const decodeSessionHeader = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
      const archivedHistoryChoices = Effect.fnUntraced(function* (
        thread: OrchestrationV2ProviderThread,
      ) {
        const choices = new Map<string, { file: string; entryId: string; label: string }>();
        for (const file of new Set(thread.nativeMetadata?.omoHistoryFiles ?? [])) {
          if (file === thread.nativeThreadRef?.nativeId) continue;
          const entries: OmoHistoryEntry[] = [];
          const readable = yield* fileSystem.stream(file).pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach((line) =>
              Effect.sync(() => {
                const entry = readOmoHistoryEntry(Option.getOrUndefined(decodeSessionHeader(line)));
                if (entry !== null) entries.push(entry);
              }),
            ),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (!readable) continue;
          for (const { entryId, label } of projectOmoHistory(entries, null)?.branches ?? []) {
            const branchId = yield* Effect.promise(() =>
              archivedOmoBranchId(thread.id, file, entryId),
            );
            choices.set(branchId, { file, entryId, label });
          }
        }
        return choices;
      });

      const archiveHistoryFile = (thread: OrchestrationV2ProviderThread, file: string) => ({
        ...thread.nativeMetadata,
        omoHistoryFiles: [...new Set([...(thread.nativeMetadata?.omoHistoryFiles ?? []), file])],
      });

      // One at a time, so a hand-off and a clear reach the extension in the order decided here.
      // A hand-off passes `compactionsAtCopy`; a native compaction since then makes the copy stale.
      const handPreparedCompaction = (payload: unknown, compactionsAtCopy?: number) =>
        preparedHandOffPermit.withPermit(
          Effect.gen(function* () {
            if (payload !== undefined) {
              if (nativeCompacting || compactionsAtCopy !== nativeCompactions) {
                return yield* protocolError("Pi compacted by itself since the copy was taken");
              }
              preparedMayBeInstalled = true;
            }
            const encoded =
              payload === undefined
                ? ""
                : Buffer.from(yield* encodePiJson(payload)).toString("base64");
            // Extension commands run at once, even while a turn streams.
            const result = yield* request({
              type: "prompt",
              message: `/${PI_T3_PREPARED_COMPACTION_COMMAND} ${encoded}`.trimEnd(),
            });
            const disposition = recordString(result, "disposition");
            if (disposition !== undefined && disposition !== "handled") {
              return yield* protocolError(
                "T3 Code's Pi extension did not take the prepared compaction",
              );
            }
            if (payload === undefined) preparedMayBeInstalled = false;
          }),
        );

      const clearPreparedCompaction = Effect.suspend(() =>
        closed || nativeCompacting || !preparedMayBeInstalled
          ? Effect.void
          : handPreparedCompaction(undefined).pipe(Effect.ignore),
      );

      const liveModelOf = (live: unknown) => {
        const model = recordField(live, "model");
        const provider = recordString(model, "provider");
        const modelId = recordString(model, "id");
        if (provider === undefined || modelId === undefined) return undefined;
        return {
          provider,
          modelId,
          key: `${provider}/${modelId}`,
          thinkingLevel: recordString(live, "thinkingLevel"),
        };
      };

      // Complete lines only: Pi repairs a torn last line by appending to the file it reads.
      const snapshotSessionFile = Effect.fn("PiAdapter.snapshotSessionFile")(function* (
        sessionFile: string,
        dir: string,
      ) {
        const bytes = yield* fileSystem.readFile(sessionFile);
        const end = bytes.lastIndexOf(10);
        if (end === -1) return null;
        const snapshot = path.join(dir, "snapshot.jsonl");
        yield* fileSystem.writeFile(snapshot, bytes.subarray(0, end + 1));
        return { snapshot, bytes, end };
      });

      const openSessionCopy = Effect.fn("PiAdapter.openSessionCopy")(function* (copyInput: {
        readonly dir: string;
        readonly snapshot: string;
        readonly extensionArgs: ReadonlyArray<string>;
        readonly model: NonNullable<ReturnType<typeof liveModelOf>>;
        readonly liveLike?: boolean;
        readonly environment?: NodeJS.ProcessEnv;
      }) {
        const launch = buildPiRpcLaunch({
          launchArgs: resolvedLaunchArgs.args,
          shortLived: true,
          ...(copyInput.liveLike === true
            ? {
                environment: {
                  ...options.environment,
                  ...copyInput.environment,
                  T3CODE_THREAD_ID: input.threadId,
                },
                mcpSession,
                extensionPath,
                runtimeMode: "full-access" as const,
              }
            : {
                environment: options.environment,
                mcpSession: undefined,
                extensionPath: undefined,
                disableExtensions: true,
                disableTools: true,
              }),
        });
        const copy = yield* makePiRpcConnection({
          command: options.settings.binaryPath || "pi",
          args: [
            ...launch.args,
            ...copyInput.extensionArgs,
            "--session-dir",
            copyInput.dir,
            "--fork",
            copyInput.snapshot,
          ],
          cwd,
          env: launch.env,
        });
        const reply = yield* Deferred.make<string | undefined>();
        const replyCollector = makePiSuggestionReplyCollector();
        yield* Stream.fromQueue(copy.events).pipe(
          Stream.runForEach((event) => {
            if (
              event["type"] === "extension_ui_request" &&
              ["select", "confirm", "input", "editor"].includes(String(event["method"]))
            ) {
              return copy.send({ type: "extension_ui_response", id: event["id"], cancelled: true });
            }
            replyCollector.observe(event);
            return event["type"] === "agent_settled"
              ? Deferred.succeed(reply, replyCollector.reply())
              : Effect.void;
          }),
          Effect.ignore,
          Effect.forkScoped,
        );
        const { provider, modelId, key, thinkingLevel } = copyInput.model;
        yield* copy
          .request({ type: "set_model", provider, modelId })
          .pipe(
            Effect.tapError((error) =>
              copyInput.liveLike !== true &&
              error._tag === "PiRpcError" &&
              error.operation === "set_model"
                ? Effect.sync(() => copyUnsupportedModels.add(key))
                : Effect.void,
            ),
          );
        if (thinkingLevel !== undefined) {
          yield* copy.request({ type: "set_thinking_level", level: thinkingLevel });
        }
        return { copy, reply };
      });

      const samplePromptSuggestion = Effect.fn("PiAdapter.samplePromptSuggestion")(
        function* (
          sessionFile: string,
          source: Pick<
            ProviderAdapter.ProviderAdapterV2TurnInput,
            "message" | "appThread" | "threadId" | "runId"
          >,
        ) {
          if (!(yield* promptSuggestionsEnabled)) return;
          const live = yield* request({ type: "get_state" });
          const model = liveModelOf(live);
          if (stateSessionFile(live) !== sessionFile || model === undefined) return;
          const liveSessionId = recordString(live, "sessionId");
          const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-pi-suggestion-" });
          const copied = yield* snapshotSessionFile(sessionFile, dir);
          if (copied === null) return;
          const guard = path.join(dir, "suggestion-guard.ts");
          yield* fileSystem.writeFileString(guard, PI_T3_SUGGESTION_GUARD_EXTENSION_SOURCE);
          const { copy, reply } = yield* openSessionCopy({
            dir,
            snapshot: copied.snapshot,
            extensionArgs: ["--extension", guard],
            model,
            liveLike: true,
            ...(liveSessionId === undefined
              ? {}
              : { environment: { [T3_PI_CACHE_SESSION_ID_ENV]: liveSessionId } }),
          });
          yield* copy.request({ type: "prompt", message: PROMPT_SUGGESTION_INSTRUCTION });
          const text = offerablePromptSuggestion(source, (yield* Deferred.await(reply)) ?? "");
          if (text === null) return;
          yield* emit({
            type: "prompt_suggestion.updated",
            driver: PI_PROVIDER,
            threadId: source.threadId,
            runId: source.runId,
            text,
          });
        },
        Effect.scoped,
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeout(PI_PROMPT_SUGGESTION_TIMEOUT),
      );
      const runPromptSampler = makeLatestPromptSampler(
        scope,
        "orchestration-v2.pi-prompt-suggestion-failed",
      );

      // Pi's own compaction on a copy of the session, handed to T3's extension in the live Pi,
      // which uses it the next time Pi compacts. The live session keeps working meanwhile.
      const prepareCompaction = Effect.fn("PiAdapter.prepareCompaction")(
        function* (prepareInput: {
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly modelSelection: ModelSelection;
        }) {
          const sessionFile = prepareInput.providerThread.nativeThreadRef?.nativeId;
          const state = threadState;
          if (!(yield* backgroundCompactionEnabled)) {
            return yield* protocolError("Background compaction is off");
          }
          if (
            closed ||
            sessionFile == null ||
            state?.providerThread.id !== prepareInput.providerThread.id ||
            state.providerThread.nativeThreadRef?.nativeId !== sessionFile
          ) {
            return yield* protocolError(
              "Pi is not running this session, so it cannot compact a copy of it",
            );
          }
          const live = yield* request({ type: "get_state" });
          const model = liveModelOf(live);
          if (stateSessionFile(live) !== sessionFile) {
            return yield* protocolError("Pi moved to another session file");
          }
          if (model === undefined) {
            return yield* protocolError("Pi has no model to compact with");
          }
          const modelKey = model.key;
          if (copyUnsupportedModels.has(modelKey)) {
            return yield* protocolError(`Pi cannot load ${modelKey} without extensions`);
          }
          let handed = false;
          const compactionsAtCopy = nativeCompactions;
          const helper = Effect.gen(function* () {
            const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-pi-compaction-" });
            const copied = yield* snapshotSessionFile(sessionFile, dir);
            if (copied === null) return null;
            const { bytes, end } = copied;
            const lastLine = new TextDecoder().decode(
              bytes.subarray(bytes.lastIndexOf(10, end - 1) + 1, end),
            );
            const leafId = readPiSessionEntry(
              Option.getOrUndefined(decodeSessionHeader(lastLine)),
            )?.[0];
            if (leafId === undefined) {
              return null;
            }
            const hook = path.join(dir, "compaction.ts");
            yield* fileSystem.writeFileString(hook, PI_T3_COMPACTION_EXTENSION_SOURCE);
            const { copy } = yield* openSessionCopy({
              dir,
              snapshot: copied.snapshot,
              extensionArgs: ["--extension", hook],
              model,
            });
            const result = yield* copy
              .request(
                {
                  type: "compact",
                  customInstructions:
                    "Use terse bullets. State each fact once. Preserve user corrections, exact observed values and key function names with their conditions.",
                },
                PI_BACKGROUND_COMPACTION_TIMEOUT_MS,
              )
              .pipe(
                Effect.catchIf(
                  (error) =>
                    error._tag === "PiRpcError" &&
                    error.operation === "compact" &&
                    (error.detail === "Nothing to compact (session too small)" ||
                      error.detail === "Already compacted" ||
                      error.detail === "Compaction cancelled"),
                  () => Effect.succeed(null),
                ),
              );
            if (result === null) return null;
            const summary = recordString(result, "summary");
            const firstKeptEntryId = recordString(result, "firstKeptEntryId");
            const tokensBefore = nonNegativeInteger(result, "tokensBefore");
            const estimatedTokensAfter = nonNegativeInteger(result, "estimatedTokensAfter");
            if (
              summary === undefined ||
              firstKeptEntryId === undefined ||
              tokensBefore === undefined ||
              estimatedTokensAfter === undefined
            ) {
              return yield* protocolError("Pi did not compact the copy", result);
            }
            if (!(yield* backgroundCompactionEnabled)) {
              return yield* protocolError("Background compaction turned off");
            }
            // The copy took minutes; a summary for another file or model must not reach Pi.
            const now = yield* request({ type: "get_state" });
            const nowModel = recordField(now, "model");
            if (
              stateSessionFile(now) !== sessionFile ||
              `${recordString(nowModel, "provider")}/${recordString(nowModel, "id")}` !== modelKey
            ) {
              return yield* protocolError("Pi changed session or model while the copy compacted");
            }
            handed = true;
            yield* handPreparedCompaction(
              {
                // The extension compares against Pi's own, possibly cwd-relative, session path.
                sessionFile: recordString(now, "sessionFile") ?? sessionFile,
                model: modelKey,
                leafId,
                summary,
                firstKeptEntryId,
                tokensBefore,
                estimatedTokensAfter,
                usage: recordField(result, "usage"),
                details: recordField(result, "details"),
              },
              compactionsAtCopy,
            );
            return {
              nativeThreadId: sessionFile,
              sourceNativeThreadId: sessionFile,
              cutPoint: leafId,
              afterTokenCount: estimatedTokensAfter,
              isInstalled: () => preparedMayBeInstalled,
            } satisfies ProviderAdapter.ProviderAdapterV2PreparedCompaction;
          }).pipe(
            Effect.scoped,
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
          // In the live session's scope, so closing the session also stops the copy's Pi.
          const fiber = yield* helper.pipe(Effect.forkIn(scope));
          return yield* Fiber.join(fiber).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            // A summary the live Pi may hold must not outlive a prepare that did not return it.
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) || !handed ? Effect.void : clearPreparedCompaction,
            ),
          );
        },
        (effect) =>
          effect.pipe(
            Effect.mapError((cause) =>
              Predicate.isTagged(cause, "ProviderAdapterProtocolError")
                ? cause
                : new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: PI_PROVIDER,
                    detail: "Pi could not compact a copy of the session",
                    cause,
                  }),
            ),
          ),
      );

      const discardPreparedCompaction = Effect.fn("PiAdapter.discardPreparedCompaction")(
        // Clears whatever the live Pi holds, even after a switch, so it cannot surface on a switch back.
        function* (_prepared: ProviderAdapter.ProviderAdapterV2PreparedCompaction) {
          yield* clearPreparedCompaction;
        },
        (effect) => Effect.ignore(effect),
      );

      const readSessionFile = Effect.fnUntraced(function* (
        file: string,
        includeAssistantText = false,
      ) {
        const entries = new Map<string, PiSessionEntry>();
        let leafId: string | null = null;
        const readable = yield* fileSystem.stream(file).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) =>
            Effect.sync(() => {
              const entry = readPiSessionEntry(
                Option.getOrUndefined(decodeSessionHeader(line)),
                includeAssistantText,
              );
              if (entry === null) return;
              const [id, value] = entry;
              entries.set(id, value);
              leafId = id;
            }),
          ),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        return readable ? { entries, leafId } : null;
      });

      // A long session's full listing can exceed the RPC record limit. Pi appends entries to its
      // file in listing order, so the persisted file plus `since` its last entry is the whole tree.
      const readAttachedListing = Effect.fnUntraced(function* (
        file: string | null | undefined,
        send: (
          record: PiRpcRecord,
        ) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError> = request,
        includeAssistantText = false,
      ) {
        const persisted =
          file == null
            ? null
            : yield* readSessionFile(path.resolve(cwd, file), includeAssistantText);
        if (persisted?.leafId != null) {
          const tail = yield* send({ type: "get_entries", since: persisted.leafId }).pipe(
            Effect.map((data) => piSessionListing(data, includeAssistantText)),
            Effect.orElseSucceed(() => null),
          );
          if (tail !== null && ![...tail.entries.keys()].some((id) => persisted.entries.has(id))) {
            return {
              entries: new Map([...persisted.entries, ...tail.entries]),
              leafId: tail.leafId,
            } satisfies PiSessionListing;
          }
        }
        return piSessionListing(yield* send({ type: "get_entries" }), includeAssistantText);
      });

      const historicalSessionFiles = Effect.fnUntraced(function* (sessionFile: string) {
        const dir = path.dirname(sessionFile);
        const siblings = yield* fileSystem
          .readDirectoryEntries(dir)
          .pipe(Effect.orElseSucceed(() => []));
        return siblings
          .filter((entry) => entry.type === "File" && entry.name.endsWith(".jsonl"))
          .map((entry) => path.join(dir, entry.name))
          .sort()
          .reverse();
      });

      // Old records hold entry IDs without a session file. Recover only when both
      // timestamped user entries are on the same branch in a sibling session.
      const findHistoricalForkSession = Effect.fnUntraced(function* (
        currentFile: string,
        boundary: Extract<PiForkBoundary, { type: "entry" }>,
      ) {
        const targetId = piTurnEntryId(boundary.target);
        const startedAt = boundary.target?.startedAt;
        const completedAt = boundary.target?.completedAt;
        const boundaryEnd = boundary.turn.completedAt;
        if (
          targetId === undefined ||
          startedAt == null ||
          completedAt == null ||
          boundaryEnd === null
        ) {
          return undefined;
        }
        const from = DateTime.toEpochMillis(startedAt);
        const between = DateTime.toEpochMillis(completedAt);
        const to = DateTime.toEpochMillis(boundaryEnd);
        const files = yield* historicalSessionFiles(currentFile);
        for (const file of files) {
          if (file === currentFile) continue;
          const listing = yield* readSessionFile(file);
          if (
            listing !== null &&
            piUserEntryInWindow(listing.entries.get(targetId), from, between) &&
            piUserEntryInWindow(listing.entries.get(boundary.entryId), between, to) &&
            walkPiBranch(listing.entries, listing.leafId, boundary.entryId)?.reachedStop === true &&
            walkPiBranch(listing.entries, boundary.entryId, targetId)?.reachedStop === true
          ) {
            return file;
          }
        }
        return undefined;
      });

      const findHistoricalCheckpointSession = Effect.fnUntraced(function* (
        boundaryFile: string,
        targetId: string,
        earliestPromptAt: DateTime.Utc,
        completedAt: DateTime.Utc,
      ) {
        const from = DateTime.toEpochMillis(earliestPromptAt);
        const to = DateTime.toEpochMillis(completedAt);
        let match: PiHistoricalCheckpoint | undefined;
        for (const file of yield* historicalSessionFiles(boundaryFile)) {
          if (file === boundaryFile) continue;
          const listing = yield* readSessionFile(file);
          if (listing === null || !piUserEntryInWindow(listing.entries.get(targetId), from, to))
            continue;
          const retained = piRetainedCheckpoint(listing, targetId, to);
          if (retained === undefined) continue;
          if (
            match !== undefined &&
            !piSameHistory(listing, retained.headId, match.listing, match.retained.headId)
          ) {
            return yield* protocolError(
              "Pi rollback found conflicting histories for the checkpoint",
            );
          }
          if (
            match === undefined ||
            (match.retained.forkEntryId !== undefined && retained.forkEntryId === undefined)
          ) {
            match = { file, listing, retained };
          }
        }
        return match;
      });

      const sessionFileInCwd = Effect.fnUntraced(function* (
        sessionFile: string,
        createdAt: DateTime.Utc,
      ) {
        const header = yield* fileSystem.stream(sessionFile).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
          Effect.orElseSucceed(() => undefined),
        );
        const sessionCwd = recordString(Option.getOrUndefined(decodeSessionHeader(header)), "cwd");
        if (sessionCwd === undefined || sessionCwd === cwd) return sessionFile;
        const realCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
        if (sessionCwd === realCwd) return sessionFile;
        return yield* forkSessionIntoCwd(sessionFile, { type: "nothing" }, createdAt);
      });

      const isLiveSessionOf = (state: PiThreadState, nativeId: string | null | undefined) =>
        nativeId === state.providerThread.nativeThreadRef?.nativeId ||
        (nativeId != null && state.supersededSessionFiles.has(nativeId));

      const registerThread = Effect.fnUntraced(
        function* (
          threadInput: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
          publish = true,
        ) {
          if (rollbackBarrier !== null)
            return yield* protocolError("Cannot register a Pi thread during rollback");
          if (historyInProgress)
            return yield* historyError(
              "streaming",
              `${providerLabel} history is changing the session`,
            );
          if (threadState !== null && threadState.activeTurn !== null) {
            return yield* protocolError("Cannot register a Pi thread while a turn is active");
          }
          if (pendingWake !== null) {
            const state = threadState;
            if (
              state !== null &&
              state === pendingWake.state &&
              state.providerThread.appThreadId === threadInput.threadId &&
              (threadInput.existingProviderThread === undefined ||
                threadInput.existingProviderThread.nativeThreadRef?.nativeId ===
                  state.providerThread.nativeThreadRef?.nativeId)
            )
              return state.providerThread;
            return yield* protocolError(
              "Cannot switch Pi threads while native work is awaiting a turn",
            );
          }
          const existing = threadInput.existingProviderThread;
          const resumeId = existing?.nativeThreadRef?.nativeId;
          const needsNewSession = resumeId == null && registrationAttempted;
          registrationAttempted = true;
          if (resumeId != null || needsNewSession) {
            if (options.runtime?.prepareThread !== undefined)
              yield* options.runtime.prepareThread(connection, threadInput);
            lastNativeThreadId = resumeId ?? lastNativeThreadId;
            // Failed lifecycle operations can still change native sessions; invalidate bindings and defaults.
            threadState = null;
            appliedModel = null;
            appliedThinking = null;
            appliedSessionName = null;
            baselineModel = null;
            baselineThinking = null;
            contextWindow = null;
            compactionPoint = null;
            const lifecycle =
              resumeId != null && existing !== undefined
                ? reportingResume(
                    lifecycleRequest({
                      type: "switch_session",
                      sessionPath: yield* sessionFileInCwd(resumeId, existing.createdAt),
                    }),
                  )
                : lifecycleRequest({ type: "new_session" });
            const gate = yield* Deferred.make<void>();
            registrationLifecycle = gate;
            const result = yield* lifecycle.pipe(
              // The failed request terminated Pi; a fresh-session fallback needs a live one.
              Effect.tapError((error) =>
                (error._tag === "PiRpcError" || error._tag === "PiRpcTimeoutError") &&
                !closed &&
                !stopRequested &&
                !unsolicitedActivityDetected
                  ? replaceConnection().pipe(Effect.ignore)
                  : Effect.void,
              ),
              Effect.ensuring(
                Effect.suspend(() => {
                  if (registrationLifecycle === gate) registrationLifecycle = null;
                  return Deferred.succeed(gate, undefined);
                }),
              ),
            );
            if (recordField(result, "cancelled") === true) {
              return yield* protocolError("A Pi extension cancelled the session switch");
            }
          }
          const freshBaseline =
            resumeId == null && options.runtime?.prepareFreshThread !== undefined
              ? yield* options.runtime.prepareFreshThread(connection, threadInput)
              : false;
          const historyHead =
            historyEnabled && existing?.nativeMetadata?.omoHistory !== undefined
              ? existing.nativeConversationHeadRef?.nativeId
              : undefined;
          if (resumeId != null && historyHead != null) {
            yield* restoredNativeState();
            const current = yield* readHistory();
            const conversationTip = (leafId: string | null) =>
              projectOmoHistory(current.entries, leafId)?.messages.at(-1)?.id;
            if (
              current.leafId !== historyHead &&
              conversationTip(current.leafId) !== conversationTip(historyHead)
            ) {
              const navigation = yield* request({
                type: "navigate_tree",
                entryId: historyHead,
                intent: "resume",
                ...(current.leafId === null ? {} : { expectedLeafId: current.leafId }),
              });
              if (
                recordString(navigation, "outcome") !== "navigated" ||
                recordString(navigation, "leafId") !== historyHead
              )
                return yield* protocolError(
                  `${providerLabel} did not restore the saved conversation leaf`,
                );
            }
          }
          const stateData = yield* request({ type: "get_state" }, PI_SESSION_TIMEOUT_MS);
          yield* applyRuntimePolicy(threadInput.runtimePolicy);
          yield* refreshNativeStatus();
          if (discoveredModels === null) yield* discoverModels();
          contextWindow = rememberModelContextWindow(recordField(stateData, "model"));
          // Capture each baseline before applying selections so our own choices cannot become Pi defaults.
          if (baselineModel === null && appliedModel === null) {
            const stateModel =
              (freshBaseline ? undefined : recordField(stateData, "coxBaselineModel")) ??
              recordField(stateData, "model");
            const provider = recordString(stateModel, "provider");
            const modelId = recordString(stateModel, "id");
            if (provider !== undefined && modelId !== undefined) {
              baselineModel = { provider, modelId };
            }
          }
          if (baselineThinking === null && appliedThinking === null) {
            baselineThinking =
              (freshBaseline ? undefined : recordString(stateData, "coxBaselineThinking")) ??
              recordString(stateData, "thinkingLevel") ??
              null;
            appliedThinking = recordString(stateData, "thinkingLevel") ?? null;
          }
          if (
            recordField(stateData, "coxBaselineModel") !== undefined &&
            threadInput.modelSelection.model !== PI_INHERIT_MODEL_SLUG
          ) {
            const currentModel = recordField(stateData, "model");
            const provider = recordString(currentModel, "provider");
            const modelId = recordString(currentModel, "id");
            if (provider !== undefined && modelId !== undefined)
              appliedModel = `${provider}/${modelId}`;
          }
          // switch_session accepts a file path, not Pi's display session UUID.
          const nativeId = stateSessionFile(stateData);
          if (nativeId === undefined) {
            return yield* protocolError("get_state returned no persisted sessionFile", stateData);
          }
          if (needsNewSession && nativeId === lastNativeThreadId) {
            return yield* protocolError("Pi did not create a distinct session file");
          }
          lastNativeThreadId = nativeId;
          const createdAt = yield* DateTime.now;
          const providerThread: OrchestrationV2ProviderThread =
            existing !== undefined
              ? {
                  ...existing,
                  providerSessionId: input.providerSessionId,
                  nativeThreadRef: providerRef(nativeId),
                  ...(needsNewSession
                    ? { nativeConversationHeadRef: null, contextUsage: null }
                    : {}),
                  status: "idle",
                  updatedAt: createdAt,
                }
              : {
                  id: idAllocator.derive.providerThread({
                    driver: PI_PROVIDER,
                    nativeThreadId: nativeId,
                  }),
                  driver: PI_PROVIDER,
                  providerInstanceId: options.instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadInput.threadId,
                  ownerNodeId: null,
                  nativeThreadRef: providerRef(nativeId),
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  pendingBackgroundTasks: [],
                  createdAt,
                  updatedAt: createdAt,
                };
          threadState = {
            providerThread,
            activeTurn: null,
            settledTurn: null,
            supersededSessionFiles: new Set(),
          };
          if (options.runtime?.todo !== undefined) yield* refreshTodoSnapshot(threadState);
          if (options.runtime?.nativeSubagents !== undefined)
            yield* refreshNativeSubagents(threadState);
          const baseline = historyEnabled
            ? yield* readHistory().pipe(Effect.orElseSucceed(() => undefined))
            : yield* readAttachedListing(nativeId).pipe(Effect.orElseSucceed(() => null));
          lastKnownLeaf = historyEnabled
            ? (recordString(baseline, "leafId") ?? null)
            : (baseline?.leafId ?? null);
          leafCursorStale = historyEnabled ? baseline === undefined : baseline === null;
          if (publish)
            yield* emit({
              type: "provider_thread.updated",
              driver: PI_PROVIDER,
              providerThread,
            });
          return providerThread;
        },
        (effect) =>
          Effect.acquireUseRelease(
            Effect.suspend(() => {
              if (registrationInProgress)
                return protocolError("Cannot register a Pi thread during registration");
              registrationInProgress = true;
              return Effect.void;
            }),
            () => effect,
            () =>
              Effect.sync(() => {
                registrationInProgress = false;
              }),
          ),
      );

      const applySelection = Effect.fnUntraced(function* (modelSelection: ModelSelection) {
        const thinking = getModelSelectionStringOptionValue(modelSelection, "thinking");
        const modelCached =
          modelSelection.model !== PI_INHERIT_MODEL_SLUG && modelSelection.model === appliedModel;
        let modelDrifted = false;
        if (modelCached || (thinking !== undefined && thinking === appliedThinking)) {
          const state = yield* request({ type: "get_state" });
          const stateModel = recordField(state, "model");
          const piModel = `${recordString(stateModel, "provider")}/${recordString(stateModel, "id")}`;
          modelDrifted = modelCached && piModel !== appliedModel;
          appliedThinking = recordString(state, "thinkingLevel") ?? null;
        }
        if (modelSelection.model === PI_INHERIT_MODEL_SLUG) {
          if (appliedModel !== null && baselineModel !== null) {
            // set_model awaits extension model_select hooks, which can be as slow as session hooks.
            const restoredModel = yield* request(
              { type: "set_model", ...baselineModel },
              PI_SESSION_TIMEOUT_MS,
            );
            appliedThinking = null;
            contextWindow = rememberModelContextWindow(restoredModel);
            appliedModel = null;
            const updatedAt = yield* DateTime.now;
            sessionEntity = { ...sessionEntity, model: PI_INHERIT_MODEL_SLUG, updatedAt };
            yield* emit({
              type: "provider_session.updated",
              driver: PI_PROVIDER,
              providerSession: sessionEntity,
            });
          }
          if (
            thinking === undefined &&
            baselineThinking !== null &&
            appliedThinking !== baselineThinking
          ) {
            yield* request({ type: "set_thinking_level", level: baselineThinking });
            appliedThinking = baselineThinking;
          }
        } else if (modelDrifted || modelSelection.model !== appliedModel) {
          if (findReportedPiModel(modelSelection.model, discoveredModels) === undefined) {
            yield* discoverModels();
          }
          const parsed = resolvePiModelSlug(modelSelection.model, discoveredModels);
          if (parsed === null) {
            return yield* protocolError(
              `Pi model '${modelSelection.model}' must use provider/model format`,
            );
          }
          const selectedModel = yield* request(
            { type: "set_model", provider: parsed.provider, modelId: parsed.modelId },
            PI_SESSION_TIMEOUT_MS,
          );
          appliedThinking = null;
          contextWindow = rememberModelContextWindow(selectedModel);
          appliedModel = modelSelection.model;
          const updatedAt = yield* DateTime.now;
          sessionEntity = { ...sessionEntity, model: modelSelection.model, updatedAt };
          yield* emit({
            type: "provider_session.updated",
            driver: PI_PROVIDER,
            providerSession: sessionEntity,
          });
        }
        if (
          thinking !== undefined &&
          thinking !== appliedThinking &&
          PI_THINKING_LEVELS.has(thinking)
        ) {
          yield* request({ type: "set_thinking_level", level: thinking });
          appliedThinking = thinking;
        }
        const requestedTier = getModelSelectionStringOptionValue(modelSelection, "serviceTier");
        const serviceTier =
          requestedTier === undefined || requestedTier === PI_STANDARD_SERVICE_TIER
            ? null
            : requestedTier;
        if (serviceTier !== null || serviceTierMayBeSet) {
          serviceTierMayBeSet = true;
          const result = yield* request({
            type: "prompt",
            message: `/${PI_T3_SERVICE_TIER_COMMAND} ${serviceTier ?? ""}`.trimEnd(),
          });
          const disposition = recordString(result, "disposition");
          if (disposition !== undefined && disposition !== "handled") {
            return yield* protocolError("Cox's Pi extension did not apply the service tier");
          }
          serviceTierMayBeSet = serviceTier !== null;
        }
        if (options.runtime?.applySelectionOptions === undefined) return [];
        return (
          (yield* options.runtime.applySelectionOptions(connection, { modelSelection, cwd })) ?? []
        );
      });

      // Before every turn; cleanup runs on wakes too. Best effort: without it Pi compacts as before.
      const syncBackgroundCompaction = Effect.fnUntraced(function* (continuation: boolean) {
        if (yield* backgroundCompactionEnabled) {
          if (continuation) return;
          // Each turn, so a setting turned on mid-session or a reloaded extension reports too.
          yield* request({ type: "prompt", message: `/${PI_T3_COMPACTION_POINT_COMMAND}` }).pipe(
            Effect.tap(() => Effect.sync(() => (compactionPointReporting = true))),
            Effect.ignore,
          );
          return;
        }
        // Turned off since: nothing T3 handed over may outlive the setting.
        yield* clearPreparedCompaction;
        if (!compactionPointReporting) return;
        yield* request({ type: "prompt", message: `/${PI_T3_COMPACTION_POINT_COMMAND} off` }).pipe(
          Effect.tap(() => Effect.sync(() => (compactionPointReporting = false))),
          Effect.ignore,
        );
      });

      const resolvePromptPayload = Effect.fnUntraced(function* (
        text: string,
        attachments: ReadonlyArray<ChatAttachment>,
      ) {
        const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
        const message = yield* providerMessageTextWithAttachmentPaths({
          text,
          attachments,
          resolveAttachmentPath: host.resolveAttachmentPath,
          resolveExtractedTextPath: host.resolveExtractedTextPath,
        });
        for (const attachment of attachments) {
          const path = host.resolveAttachmentPath(attachment);
          if (path === null) continue;
          if (attachment.mimeType.startsWith("image/")) {
            const bytes = yield* fileSystem.readFile(path);
            images.push({
              type: "image",
              data: Buffer.from(bytes).toString("base64"),
              mimeType: imageMimeTypeFromBytes(bytes) ?? attachment.mimeType,
            });
          }
        }
        return { message, images };
      });

      const stopBrowserRequestName = options.runtime?.stopBrowserRequestName;
      const omoHistory: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["omoHistory"]> =
        Effect.fn("PiAdapter.omoHistory")(function* ({
          providerThread,
          action,
          throughRunOrdinal,
        }) {
          const state = threadState;
          const owner = Symbol();
          const currentFile = state?.providerThread.nativeThreadRef?.nativeId;
          if (
            state === null ||
            currentFile == null ||
            state.providerThread.id !== providerThread.id
          )
            return yield* historyError(
              "not_found",
              `This session does not own the ${providerLabel} thread`,
            );
          return yield* Effect.acquireUseRelease(
            sessionEventPermit.withPermits(1)(
              Effect.gen(function* () {
                if (
                  threadState !== state ||
                  state.providerThread.nativeThreadRef?.nativeId !== currentFile
                )
                  return yield* historyError(
                    "stale_leaf",
                    `The ${providerLabel} session binding changed`,
                  );
                if (
                  historyInProgress ||
                  registrationInProgress ||
                  rollbackBarrier !== null ||
                  state.activeTurn !== null ||
                  pendingWake !== null ||
                  closed ||
                  stopRequested
                )
                  return yield* historyError(
                    "streaming",
                    `${providerLabel} history is only available while the session is idle`,
                  );
                historyInProgress = owner;
              }),
            ),
            () =>
              Effect.gen(function* () {
                const nativeState = yield* restoredNativeState();
                if (!settleProbeIsClean(nativeState))
                  return yield* historyError(
                    "streaming",
                    `The native ${providerLabel} session is busy`,
                  );
                if (recordString(nativeState, "sessionFile") !== currentFile)
                  return yield* historyError(
                    "stale_leaf",
                    `The native ${providerLabel} session binding changed`,
                  );

                const result = (result: OrchestrationV2OmoHistoryResult) => ({
                  result,
                  providerThread: state.providerThread,
                });
                if (action.type === "export") {
                  return yield* Effect.scoped(
                    Effect.gen(function* () {
                      const directory = yield* fileSystem.makeTempDirectoryScoped({
                        prefix: "cox-omo-history-",
                      });
                      const outputPath = path.join(directory, "session.html");
                      const exported = yield* request({ type: "export_html", outputPath });
                      if (recordString(exported, "path") !== outputPath)
                        return yield* protocolError(
                          `${providerLabel} did not export to the scoped output path`,
                        );
                      return result({
                        type: "export",
                        html: yield* fileSystem.readFileString(outputPath),
                      });
                    }),
                  );
                }

                const before = yield* readHistory();
                const observed = projectOmoHistory(before.entries, before.leafId);
                if (observed === null)
                  return yield* protocolError(`Invalid ${providerLabel} conversation ancestry`);
                if (
                  "expectedLeafId" in action &&
                  !matchesOmoHistoryLeaf({
                    expectedLeafId: action.expectedLeafId,
                    current: { leafId: before.leafId, messages: observed.messages },
                    previous: state.providerThread.nativeMetadata?.omoHistory,
                  })
                )
                  return yield* historyError(
                    "stale_leaf",
                    `The ${providerLabel} conversation has moved since it was opened`,
                  );
                const archive = yield* archivedHistoryChoices(state.providerThread);
                const snapshot = (
                  outcome: Extract<OrchestrationV2OmoHistoryResult, { type: "history" }>["outcome"],
                  leafId: string | null,
                  current: NonNullable<typeof observed>,
                  archived: typeof archive,
                ) =>
                  result({
                    type: "history",
                    outcome,
                    leafId,
                    messages: current.messages,
                    branches: [
                      ...current.branches,
                      ...Array.from(archived, ([entryId, branch]) => ({
                        entryId,
                        label: "Prior session · " + branch.label,
                      })),
                    ],
                    canContinue: connection.canContinueOmoHistory === true && current.canContinue,
                  });
                const restoreActiveSession = Effect.fnUntraced(function* () {
                  const restored = yield* lifecycleRequest({
                    type: "switch_session",
                    sessionPath: currentFile,
                  });
                  if (recordField(restored, "cancelled") === true) return null;
                  yield* restoredNativeState();
                  const history = yield* readHistory();
                  const projection = projectOmoHistory(history.entries, history.leafId);
                  if (
                    projection !== null &&
                    (history.leafId === before.leafId
                      ? piSameOmoMessages(projection.messages, observed.messages)
                      : piMetadataOnlyDescendant(before, observed.messages, history))
                  ) {
                    lastKnownLeaf = history.leafId;
                    leafCursorStale = false;
                    return { leafId: history.leafId, projection };
                  }
                  if (before.leafId === null) return null;
                  const resumed = yield* request({
                    type: "navigate_tree",
                    entryId: before.leafId,
                    intent: "resume",
                  });
                  if (recordField(resumed, "leafId") !== before.leafId) return null;
                  const navigated = yield* readHistory();
                  const navigatedProjection = projectOmoHistory(
                    navigated.entries,
                    navigated.leafId,
                  );
                  if (
                    navigated.leafId !== before.leafId ||
                    navigatedProjection === null ||
                    !piSameOmoMessages(navigatedProjection.messages, observed.messages)
                  )
                    return null;
                  lastKnownLeaf = navigated.leafId;
                  leafCursorStale = false;
                  return { leafId: navigated.leafId, projection: navigatedProjection };
                });
                if (action.type === "inspect")
                  return snapshot("inspected", before.leafId, observed, archive);
                if (action.type === "continue") {
                  if (
                    connection.canContinueOmoHistory !== true ||
                    continuationRequests === undefined ||
                    state.providerThread.appThreadId === null
                  )
                    return yield* historyError(
                      "unsupported",
                      `This ${providerLabel} session cannot continue from its current leaf`,
                    );
                  return yield* sessionEventPermit.withPermits(1)(
                    Effect.gen(function* () {
                      yield* request({ type: "continue_from_leaf" });
                      historyInProgress = null;
                      return snapshot("continued", before.leafId, observed, archive);
                    }),
                  );
                }

                const archived = action.type === "resume" ? archive.get(action.entryId) : undefined;
                if (
                  action.type === "resume" &&
                  archived === undefined &&
                  !observed.branches.some((branch) => branch.entryId === action.entryId)
                )
                  return yield* historyError(
                    "not_found",
                    `This ${providerLabel} branch was not offered for the thread`,
                  );
                if (
                  action.type === "edit" &&
                  !observed.messages.some(
                    (message) => message.id === action.entryId && message.role === "assistant",
                  )
                )
                  return yield* historyError(
                    "not_assistant",
                    `The entry is not an assistant reply on the active ${providerLabel} branch`,
                  );

                let needsRecovery = false;
                return yield* Effect.gen(function* () {
                  let expectedLeafId: string | null = before.leafId;
                  if (archived !== undefined) {
                    const switched = yield* lifecycleRequest({
                      type: "switch_session",
                      sessionPath: archived.file,
                    });
                    if (recordField(switched, "cancelled") === true)
                      return snapshot("cancelled", before.leafId, observed, archive);
                    needsRecovery = true;
                    const switchedState = yield* restoredNativeState();
                    if (recordString(switchedState, "sessionFile") !== archived.file)
                      return yield* protocolError(
                        `${providerLabel} did not attach the archived session`,
                      );
                    expectedLeafId = (yield* readHistory()).leafId;
                  }
                  needsRecovery = true;
                  const reply = yield* request(
                    action.type === "edit"
                      ? {
                          type: "edit_assistant_message",
                          entryId: action.entryId,
                          text: action.text,
                          expectedLeafId,
                        }
                      : {
                          type: "navigate_tree",
                          entryId: archived?.entryId ?? action.entryId,
                          intent: "resume",
                          ...(expectedLeafId === null ? {} : { expectedLeafId }),
                        },
                  ).pipe(
                    Effect.tapError((error) =>
                      Effect.sync(() => {
                        if (
                          archived === undefined &&
                          error._tag === "PiRpcError" &&
                          error.errorCode !== undefined
                        )
                          needsRecovery = false;
                      }),
                    ),
                  );
                  const replyOutcome = recordField(reply, "outcome");
                  const outcome =
                    archived !== undefined && replyOutcome === "unchanged"
                      ? "navigated"
                      : replyOutcome;
                  if (outcome === "cancelled" || outcome === "unchanged") {
                    if (archived === undefined) {
                      if (recordField(reply, "leafId") !== before.leafId)
                        return yield* protocolError(
                          `${providerLabel} changed the conversation leaf without acknowledging a mutation`,
                        );
                      needsRecovery = false;
                      return snapshot(outcome, before.leafId, observed, archive);
                    }
                    const restored = yield* restoreActiveSession().pipe(
                      Effect.orElseSucceed(() => null),
                    );
                    needsRecovery = false;
                    if (restored === null) {
                      yield* connection.terminate.pipe(Effect.ignore);
                      return yield* protocolError(
                        `${providerLabel} could not restore its active session`,
                      );
                    }
                    return snapshot("cancelled", restored.leafId, restored.projection, archive);
                  }
                  if (
                    outcome !== (action.type === "edit" ? "edited" : "navigated") ||
                    (outcome !== "edited" && outcome !== "navigated")
                  )
                    return yield* protocolError(
                      `Invalid ${providerLabel} history mutation response`,
                    );
                  const after = yield* readOmoHistoryAfterMutation(readHistory, request);
                  if (after === null)
                    return yield* protocolError(`Invalid ${providerLabel} conversation ancestry`);
                  const projection = after.projection;
                  const activeFile = archived?.file ?? currentFile;
                  lastNativeThreadId = activeFile;
                  lastKnownLeaf = after.leafId;
                  leafCursorStale = false;
                  if (archived !== undefined) {
                    appliedModel = null;
                    appliedThinking = null;
                    appliedSessionName = null;
                  }
                  state.providerThread = {
                    ...state.providerThread,
                    nativeThreadRef: providerRef(activeFile),
                    nativeConversationHeadRef:
                      after.leafId === null ? null : providerRef(after.leafId),
                    nativeMetadata: {
                      ...(archived === undefined
                        ? state.providerThread.nativeMetadata
                        : archiveHistoryFile(state.providerThread, currentFile)),
                      omoHistory: {
                        throughRunOrdinal,
                        leafId: after.leafId,
                        messages: projection.messages,
                      },
                    },
                    updatedAt: yield* DateTime.now,
                  };
                  needsRecovery = false;
                  return snapshot(
                    outcome,
                    after.leafId,
                    projection,
                    archived === undefined
                      ? archive
                      : yield* archivedHistoryChoices(state.providerThread),
                  );
                }).pipe(
                  Effect.ensuring(
                    Effect.suspend(() => {
                      if (!needsRecovery) return Effect.void;
                      if (archived === undefined) return connection.terminate;
                      return restoreActiveSession().pipe(
                        Effect.orElseSucceed(() => null),
                        Effect.flatMap((restored) =>
                          restored === null ? connection.terminate : Effect.void,
                        ),
                      );
                    }),
                  ),
                );
              }),
            () =>
              Effect.sync(() => {
                if (historyInProgress === owner) historyInProgress = null;
              }),
          ).pipe(
            Effect.mapError((error) => {
              if (error._tag === "ProviderAdapterProtocolError") return error;
              if (error._tag === "PiRpcError" && error.errorCode !== undefined)
                return historyError(error.errorCode, error.detail ?? error.message);
              return protocolError(error.message);
            }),
          );
        });

      const ompControl: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["ompControl"]> =
        Effect.fn("PiAdapter.ompControl")(function* (
          input: Parameters<
            NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["ompControl"]>
          >[0],
        ) {
          if (PI_PROVIDER !== "omp")
            return yield* protocolError(
              "This provider does not support Oh My Pi session controls.",
            );
          if (
            registrationInProgress ||
            rollbackBarrier !== null ||
            historyInProgress ||
            closed ||
            stopRequested
          )
            return yield* protocolError(
              "Oh My Pi session controls are unavailable while the session is changing.",
            );
          const state = threadState;
          const inputThread = input.providerThread;
          const nativeThreadId = inputThread.nativeThreadRef?.nativeId;
          if (
            state === null ||
            nativeThreadId == null ||
            inputThread.driver !== state.providerThread.driver ||
            inputThread.providerSessionId !== state.providerThread.providerSessionId ||
            state.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
            state.providerThread.id !== inputThread.id ||
            state.providerThread.appThreadId !== inputThread.appThreadId ||
            state.providerThread.providerInstanceId !== inputThread.providerInstanceId
          )
            return yield* protocolError("This provider session does not own the requested thread.");
          return yield* sessionEventPermit.withPermits(1)(
            Effect.gen(function* () {
              if (
                threadState !== state ||
                state.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
                state.providerThread.id !== inputThread.id
              )
                return yield* protocolError("The Oh My Pi session binding changed.");
              if (
                registrationInProgress ||
                rollbackBarrier !== null ||
                historyInProgress ||
                closed ||
                stopRequested
              )
                return yield* protocolError(
                  "Oh My Pi session controls are unavailable while the session is changing.",
                );
              const action = input.action;
              const turn = state.activeTurn;
              const response = yield* request(
                {
                  type: "extension_request",
                  name: "cox.omp.control",
                  data: { nativeThreadId, action },
                },
                30_000,
              ).pipe(
                Effect.mapError((cause) =>
                  protocolError(
                    cause._tag === "PiRpcError" && cause.detail !== undefined
                      ? cause.detail
                      : `${providerLabel} did not confirm the control action.`,
                  ),
                ),
              );
              const result = yield* decodeOmpControlResult(response).pipe(
                Effect.mapError(() => protocolError(`Invalid ${providerLabel} control response.`)),
              );
              if (action.type === "remove" && action.queue === "steering" && turn !== null) {
                const index = turn.unreadSteers.findIndex((steer) => steer.text === action.message);
                if (index >= 0) {
                  const [removed] = turn.unreadSteers.splice(index, 1);
                  if (removed !== undefined)
                    yield* emitSteerStatus(turn, removed.messageId, "cancelled");
                }
              }
              return result;
            }),
          );
        });

      const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
        instanceId: options.instanceId,
        driver: PI_PROVIDER,
        providerSessionId: input.providerSessionId,
        get providerSession() {
          return sessionEntity;
        },
        canResumeAfterRestart: true,
        idleTimeoutMs: PI_IDLE_CACHE_WARMING_MS,
        events: Stream.fromQueue(events),
        backgroundTasksEndWithProcess: true,
        ...(historyEnabled ? { omoHistory } : {}),
        ...(PI_PROVIDER === "omp" ? { ompControl } : {}),
        hasPendingBackgroundWork: Effect.sync(
          () =>
            pendingWake !== null ||
            piAsyncRuns.size > 0 ||
            asyncCompletionWakeHolds.size > 0 ||
            hasOutlivedOpenTools(),
        ),
        hasPendingBackgroundWorkForThread: (providerThread) =>
          Effect.sync(
            () =>
              (pendingWake !== null && pendingWake.state.providerThread.id === providerThread.id) ||
              hasOutlivedOpenTools(providerThread.id) ||
              [...piAsyncRuns.values()].some(
                (turn) => turn.turnInput.providerThread.id === providerThread.id,
              ) ||
              [...asyncCompletionWakeHolds.values()].includes(providerThread.id),
          ),
        getModelContextWindow: (selection) => {
          if (selection.instanceId !== options.instanceId) return undefined;
          const slug =
            selection.model === PI_INHERIT_MODEL_SLUG
              ? baselineModel === null
                ? undefined
                : `${baselineModel.provider}/${baselineModel.modelId}`
              : selection.model;
          return slug === undefined ? undefined : modelContextWindows.get(slug);
        },
        ensureThread: (threadInput) =>
          registerThread(threadInput).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterEnsureThreadError({
                  driver: PI_PROVIDER,
                  threadId: threadInput.threadId,
                  cause,
                }),
            ),
          ),
        resumeThread: (threadInput) =>
          registerThread({
            threadId:
              threadInput.threadId ?? threadInput.providerThread.appThreadId ?? input.threadId,
            modelSelection: threadInput.modelSelection ?? input.modelSelection,
            runtimePolicy: threadInput.runtimePolicy ?? input.runtimePolicy,
            existingProviderThread: threadInput.providerThread,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterResumeThreadError({
                  driver: PI_PROVIDER,
                  providerSessionId: input.providerSessionId,
                  providerThreadId: threadInput.providerThread.id,
                  cause,
                }),
            ),
          ),
        compactThread: (turnInput) =>
          runtime.startTurn({
            ...turnInput,
            message: { ...turnInput.message, text: "/compact" },
          }),
        // Pi uses a prepared compaction at its own compaction point, mid-turn or at /compact,
        // without moving sessions, so turn start has nothing to apply.
        prepareCompaction,
        discardPreparedCompaction,
        compactionThreshold: (nativeThreadId: string) =>
          backgroundCompactionEnabled.pipe(
            Effect.map((enabled) =>
              !enabled ||
              threadState?.providerThread.nativeThreadRef?.nativeId !== nativeThreadId ||
              compactionPoint === null ||
              copyUnsupportedModels.has(compactionPoint.model)
                ? undefined
                : compactionPoint.tokens,
            ),
          ),
        startTurn: Effect.fn("PiAdapter.startTurn")(
          function* (turnInput) {
            if (
              turnInput.runtimePolicy.interactionMode === "plan" &&
              options.runtime?.plan === undefined
            )
              return yield* protocolError("Pi does not support dedicated Plan mode");
            if (registrationInProgress)
              return yield* protocolError("Cannot start a Pi turn during registration");
            if (rollbackBarrier !== null)
              return yield* protocolError("Cannot start a Pi turn during rollback");
            if (historyInProgress)
              return yield* historyError(
                "streaming",
                `${providerLabel} history is changing the session`,
              );
            const state = threadState;
            if (state === null) {
              return yield* protocolError("Pi session has no registered thread");
            }
            if (state.activeTurn !== null) {
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: PI_PROVIDER,
                detail: `Pi provider thread ${turnInput.providerThread.id} already has an active turn`,
                reason: "previous_turn_active",
              });
            }
            if (!isLiveSessionOf(state, turnInput.providerThread.nativeThreadRef?.nativeId)) {
              return yield* protocolError("Pi turn requested for a different native session");
            }
            // Fork adoption uses the orchestrator-allocated row; preserve that identity in later updates.
            const continuation =
              turnInput.message.createdBy === "agent" &&
              turnInput.message.creationSource === "provider";
            yield* applyRuntimePolicy(turnInput.runtimePolicy, { continuation });
            const selectionNotices = continuation
              ? []
              : yield* applySelection(turnInput.modelSelection);
            if (!continuation) yield* refreshNativeStatus();
            yield* syncBackgroundCompaction(continuation);
            if (turnInput.appThread.title !== appliedSessionName) {
              yield* request({
                type: "set_session_name",
                name: turnInput.appThread.title,
              }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => (appliedSessionName = turnInput.appThread.title)),
                ),
                Effect.ignore,
              );
            }
            // Resolve attachments before turn installation so failures cannot strand activeTurn.
            // Inject instructions through before_agent_start; wrapping user text breaks slash-command expansion.
            const compactCommand = continuation
              ? null
              : parsePiCompactCommand(turnInput.message.text);
            const payload =
              !continuation && compactCommand === null
                ? yield* resolvePromptPayload(turnInput.message.text, turnInput.message.attachments)
                : null;
            const startedAt = yield* DateTime.now;
            const syntheticNativeTurnId = `${state.providerThread.id}:attempt:${turnInput.attemptId}`;
            const providerTurn: OrchestrationV2ProviderTurn = {
              id: idAllocator.derive.providerTurn({
                driver: PI_PROVIDER,
                nativeTurnId: syntheticNativeTurnId,
              }),
              providerThreadId: turnInput.providerThread.id,
              nodeId: turnInput.rootNodeId,
              runAttemptId: turnInput.attemptId,
              nativeTurnRef: providerRef(syntheticNativeTurnId, "weak"),
              ...(state.providerThread.nativeThreadRef === null
                ? {}
                : { nativeThreadRef: state.providerThread.nativeThreadRef }),
              ordinal: turnInput.providerTurnOrdinal,
              status: "running",
              startedAt,
              completedAt: null,
            };
            const activeTurn: ActivePiTurn = {
              turnInput,
              providerTurn,
              startedAt,
              itemOrdinals: new Map(),
              nextItemOrdinal: turnInput.providerTurnOrdinal * 100 + 1,
              messageOrdinal: 0,
              streamItems: new Map(),
              toolArgs: new Map(),
              toolStartedAt: new Map(),
              streamedToolCalls: new Map(),
              streamToolBlocks: new Map(),
              endedToolCalls: new Set(),
              commandOutputBytes: new Map(),
              interrupted: false,
              nativeAborted: false,
              sawAgentActivity: false,
              adoptedWake: false,
              hasModelPrompt: false,
              promptMayBeCommandOnly:
                compactCommand !== null || (payload?.message.trimStart().startsWith("/") ?? false),
              latestCompactionAfterTokens: null,
              lastLiveUsedTokens: null,
              lastMessageUsage: undefined,
              streamingUsage: undefined,
              currentMessageModel: undefined,
              countedMessageKeys: new Set(),
              usage: {
                messages: 0,
                counted: 0,
                input: 0,
                cacheRead: 0,
                cacheWrite: 0,
                output: 0,
                costUsd: 0,
                costCounted: 0,
                models: new Set(),
              },
              usedSubagents: false,
              settleProbeGeneration: 0,
              settleWhenIdle: false,
              sawCompaction: false,
              manualCompactInFlight: compactCommand !== null,
              activeCompaction: null,
              activeProviderRetry: null,
              failure: null,
              rejectedPromptFailure: null,
              unreadSteers: [],
            };
            // Lock only install/send/start events; correlated setup must leave the pump free for dialogs.
            yield* turnInput.onPromptOffer ?? Effect.void;
            yield* Effect.gen(function* () {
              if (
                threadState !== state ||
                state.activeTurn !== null ||
                closed ||
                stopRequested ||
                rollbackBarrier !== null ||
                historyInProgress ||
                !isLiveSessionOf(state, turnInput.providerThread.nativeThreadRef?.nativeId)
              ) {
                return yield* protocolError("Pi turn ownership changed before it could start");
              }
              const wake = pendingWake?.state === state ? pendingWake : null;
              if (wake !== null && wake.state.providerThread.appThreadId !== turnInput.threadId) {
                return yield* protocolError("Pi native wake belongs to a different app thread");
              }
              pendingWake = null;
              state.providerThread = {
                ...turnInput.providerThread,
                nativeThreadRef: state.providerThread.nativeThreadRef,
              };
              state.activeTurn = activeTurn;
              activeTurn.adoptedWake = wake !== null && !continuation;
              yield* releaseAsyncCompletionWakeHolds();
              yield* emit({
                type: "provider_turn.updated",
                driver: PI_PROVIDER,
                threadId: turnInput.threadId,
                providerTurn,
              });
              yield* updateProviderThread(state, {
                status: "active",
                firstRunOrdinal: state.providerThread.firstRunOrdinal ?? turnInput.runOrdinal,
                lastRunOrdinal: turnInput.runOrdinal,
              });
              yield* updateProviderSession("running", null);
              for (const [index, notice] of selectionNotices.entries())
                yield* emitSystemNotice(
                  activeTurn,
                  `selection:${activeTurn.providerTurn.id}:${index}`,
                  notice.message,
                  notice.level,
                );
              if (compactCommand !== null) {
                yield* connection.send(compactRpcRecord(compactCommand));
                pendingCompactResponses.push({
                  providerTurnId: providerTurn.id,
                  kind: "turn_start",
                });
              } else if (payload !== null) {
                yield* sendPrompt({
                  providerTurnId: providerTurn.id,
                  kind: "turn_start",
                  ...(turnInput.inlineContextLength
                    ? { inlineContextLength: turnInput.inlineContextLength }
                    : {}),
                  record: {
                    type: "prompt",
                    message: payload.message,
                    streamingBehavior: "steer",
                    ...(payload.images.length === 0 ? {} : { images: payload.images }),
                  },
                });
              }
              if (options.runtime?.todo !== undefined) {
                yield* refreshTodoSnapshot(state);
              }
              if (wake !== null) {
                for (const event of wake.events) {
                  if (!continuation && event["type"] === "agent_settled") {
                    activeTurn.nativeAborted = event["aborted"] === true;
                    activeTurn.settleWhenIdle = true;
                    continue;
                  }
                  yield* handleSessionEvent(event);
                }
              } else if (continuation) {
                yield* finalizeTurn(state);
              }
              if (outOfTurnExtensionErrors.length > 0) {
                yield* Queue.offer(connection.events, { type: "t3.flush_extension_errors" });
              }
            }).pipe(
              sessionEventPermit.withPermits(1),
              Effect.tapError(() =>
                Effect.sync(() => {
                  if (state.activeTurn === activeTurn) state.activeTurn = null;
                }),
              ),
            );
            // Pi acks `prompt` only after slash-command expansion completes,
            // and extension commands may block on user dialogs indefinitely.
            // Rejections therefore return later as id-less response records
            // handled by the event pump.
          },
          (effect, turnInput) =>
            Effect.acquireUseRelease(
              Effect.suspend(() => {
                if (modelHandoffInFlight)
                  return Effect.fail(
                    new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver: PI_PROVIDER,
                      threadId: turnInput.threadId,
                      providerThreadId: turnInput.providerThread.id,
                      runId: turnInput.runId,
                      cause: protocolError(
                        `${providerLabel} is generating a handoff; try again when it finishes.`,
                      ),
                      refusedBeforePrompt: true,
                    }),
                  );
                turnStarting = true;
                return Effect.succeed(true);
              }),
              () =>
                effect.pipe(
                  Effect.mapError(
                    (cause) =>
                      new ProviderAdapter.ProviderAdapterTurnStartError({
                        driver: PI_PROVIDER,
                        threadId: turnInput.threadId,
                        providerThreadId: turnInput.providerThread.id,
                        runId: turnInput.runId,
                        cause,
                      }),
                  ),
                ),
              () =>
                Effect.sync(() => {
                  turnStarting = false;
                }),
            ),
        ),
        steerTurn: Effect.fn("PiAdapter.steerTurn")(
          function* (steerInput: ProviderAdapter.ProviderAdapterV2SteerInput) {
            if (modelHandoffInFlight)
              return yield* protocolError(
                `${providerLabel} is generating a handoff; try again when it finishes.`,
              );
            const turn = threadState?.activeTurn ?? null;
            if (turn === null || turn.providerTurn.id !== steerInput.providerTurnId) {
              return yield* protocolError(`Pi turn ${steerInput.providerTurnId} is not active`);
            }
            const compactCommand = parsePiCompactCommand(steerInput.message.text);
            const payload =
              compactCommand === null
                ? yield* resolvePromptPayload(
                    steerInput.message.text,
                    steerInput.message.attachments,
                  )
                : null;
            // prompt with steer atomically queues or starts; fire-and-forget under the permit avoids dialog deadlocks.
            // /compact uses its RPC, which aborts the agent first.
            yield* sessionEventPermit.withPermits(1)(
              Effect.gen(function* () {
                if (threadState?.activeTurn !== turn) {
                  return yield* protocolError(`Pi turn ${steerInput.providerTurnId} is not active`);
                }
                if (compactCommand !== null) {
                  turn.manualCompactInFlight = true;
                  yield* connection.send(compactRpcRecord(compactCommand));
                  pendingCompactResponses.push({
                    providerTurnId: turn.providerTurn.id,
                    kind: "steer",
                  });
                } else if (payload !== null) {
                  yield* sendPrompt({
                    providerTurnId: turn.providerTurn.id,
                    kind: "steer",
                    steer: steerInput.message,
                    record: {
                      type: "prompt",
                      message: payload.message,
                      streamingBehavior: "steer",
                      ...(payload.images.length === 0 ? {} : { images: payload.images }),
                    },
                  });
                }
                turn.settleProbeGeneration += 1;
              }),
            );
          },
          (effect, steerInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver: PI_PROVIDER,
                    providerThreadId: steerInput.providerThread.id,
                    providerTurnId: steerInput.providerTurnId,
                    cause,
                  }),
              ),
            ),
        ),
        interruptTurn: Effect.fn("PiAdapter.interruptTurn")(
          function* (interruptInput) {
            const turn = threadState?.activeTurn ?? null;
            if (turn === null && interruptInput.requestRuntimeRestart === true) {
              if (pendingWake !== null)
                yield* sessionEventPermit.withPermits(1)(stopPendingWake(pendingWake));
              return;
            }
            if (turn === null || turn.providerTurn.id !== interruptInput.providerTurnId) {
              return yield* protocolError(`Pi turn ${interruptInput.providerTurnId} is not active`);
            }
            turn.interrupted = true;
            yield* cancelPendingPrompts(yield* DateTime.now, true);
            if (
              interruptInput.requestRuntimeRestart === true ||
              turn.settleWhenIdle ||
              turn.activeCompaction !== null ||
              turn.manualCompactInFlight ||
              nativeCompacting
            ) {
              // Generic abort misses manual compaction; terminate so Stop covers /compact and recovery.
              stopRequested = true;
              if (interruptInput.requestRuntimeRestart === true && !turn.settleWhenIdle) {
                yield* clearNativeQueue(turn);
                yield* request({ type: "abort" }, 2_000).pipe(Effect.ignore);
              }
              // Read session identity and rollback refs before termination.
              yield* sessionEventPermit.withPermits(1)(
                Effect.gen(function* () {
                  const state = threadState;
                  if (state?.activeTurn === turn) {
                    turn.settleProbeGeneration += 1;
                    const liveState = yield* request({ type: "get_state" }, 2_000).pipe(
                      Effect.orElseSucceed(() => undefined),
                    );
                    adoptLiveSessionFile(state, liveState);
                    if (turn.stopTreeRefs === undefined) {
                      turn.stopTreeRefs = yield* captureTurnTreeRefs(2_000);
                    }
                  }
                  yield* connection.terminate;
                }),
              );
              return;
            }
            yield* clearNativeQueue(turn);
            yield* request({ type: "abort" }).pipe(
              Effect.tapError(() => Effect.sync(() => (turn.interrupted = false))),
            );
          },
          (effect, interruptInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterInterruptError({
                    driver: PI_PROVIDER,
                    providerThreadId: interruptInput.providerThread.id,
                    providerTurnId: interruptInput.providerTurnId,
                    cause,
                  }),
              ),
            ),
        ),
        ...(PI_PROVIDER === "omo"
          ? ({
              answerSecretRequest: (answer) =>
                sessionEventPermit.withPermits(1)(
                  Effect.gen(function* () {
                    if (
                      closed ||
                      runtimeRetired ||
                      stopRequested ||
                      threadState?.activeTurn?.interrupted === true ||
                      !(yield* secretInputs.answer(answer))
                    ) {
                      return yield* protocolError(
                        "The private input request is no longer available",
                      );
                    }
                  }),
                ),
            } satisfies Pick<
              ProviderAdapter.ProviderAdapterV2SessionRuntime,
              "answerSecretRequest"
            >)
          : {}),
        respondToRuntimeRequest: Effect.fn("PiAdapter.respondToRuntimeRequest")(
          function* (requestInput) {
            const pending = pendingPrompts.get(String(requestInput.requestId));
            if (pending === undefined) {
              if (finishedPromptRequests.has(String(requestInput.requestId))) return;
              return yield* protocolError(
                `No pending Pi extension request ${requestInput.requestId}`,
              );
            }
            const answeredAt = yield* DateTime.now;
            if (
              pending.expiresAt !== null &&
              DateTime.toEpochMillis(answeredAt) >= pending.expiresAt
            ) {
              pendingPrompts.delete(String(requestInput.requestId));
              yield* cancelPrompt(pending, answeredAt, true);
              return yield* protocolError(
                `Pi extension request ${requestInput.requestId} has expired`,
              );
            }
            let response = piUiResponse(pending, requestInput.decision, requestInput.answers);
            let planOutcome: "approved" | "refined" | "cancelled" | undefined;
            let planFollowUp: string | undefined;
            const planRuntime = options.runtime?.plan;
            if (pending.plan !== undefined && planRuntime !== undefined) {
              if (
                response.cancelled === true ||
                requestInput.decision === "cancel" ||
                requestInput.decision === "decline"
              ) {
                planOutcome = "cancelled";
                response = { ...response, cancelled: true };
              } else if (
                response.value === planRuntime.approveLabel ||
                response.value === PLAN_APPROVAL_APPROVE_VALUE
              ) {
                planOutcome = "approved";
                response = { ...response, value: planRuntime.approveLabel };
              } else {
                planOutcome = "refined";
                if (
                  typeof response.value === "string" &&
                  response.value.trim().length > 0 &&
                  response.value !== planRuntime.refineLabel &&
                  response.value !== PLAN_APPROVAL_APPROVE_VALUE
                ) {
                  planFollowUp = response.value;
                }
                response = { ...response, value: planRuntime.refineLabel };
              }
            }
            if (
              pending.method === "question" &&
              (requestInput.decision === "cancel" || requestInput.decision === "decline")
            ) {
              yield* connection.send({
                type: "extension_ui_response",
                id: pending.nativeRequestId,
                cancelled: true,
              });
            } else {
              yield* connection.send({
                type: "extension_ui_response",
                id: pending.nativeRequestId,
                ...response,
                ...(pending.nativeSessionApproval ? { decision: requestInput.decision } : {}),
              });
            }
            if (planFollowUp !== undefined && planRuntime?.followUp !== undefined) {
              yield* planRuntime.followUp(connection, planFollowUp);
            }
            pendingPrompts.delete(String(requestInput.requestId));
            rememberFinishedPrompt(String(requestInput.requestId));
            if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
            if (
              syntheticSessionApprovalCache &&
              pending.method === "confirm" &&
              !pending.nativeSessionApproval &&
              requestInput.decision === "acceptForSession"
            ) {
              sessionApprovals.add(pending.approvalKey);
            }
            const resolvedAt = yield* DateTime.now;
            pending.runtimeRequest = {
              ...pending.runtimeRequest,
              status: "resolved",
              resolvedAt,
            };
            yield* emit({
              type: "runtime_request.updated",
              driver: PI_PROVIDER,
              threadId: pending.node.threadId,
              runtimeRequest: pending.runtimeRequest,
            });
            yield* emit({
              type: "node.updated",
              driver: PI_PROVIDER,
              node: { ...pending.node, status: "completed", completedAt: resolvedAt },
            });
            yield* emit({
              type: "turn_item.updated",
              driver: PI_PROVIDER,
              turnItem: {
                ...pending.turnItem,
                status: "completed",
                completedAt: resolvedAt,
                updatedAt: resolvedAt,
              },
            });
            if (pending.plan !== undefined && planOutcome !== undefined) {
              if (planOutcome === "approved") {
                yield* setPlanStatus(pending.plan, "completed");
              } else if (planOutcome === "cancelled") {
                yield* setPlanStatus(pending.plan, "superseded");
              }
            }
          },
          (effect, requestInput) =>
            effect.pipe(
              sessionEventPermit.withPermits(1),
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                    driver: PI_PROVIDER,
                    requestId: requestInput.requestId,
                    cause,
                  }),
              ),
            ),
        ),
        ...(options.runtime?.nativeSubagents?.consoleRequestName === undefined
          ? {}
          : {
              omoSubagentConsole: (
                input: Parameters<
                  NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["omoSubagentConsole"]>
                >[0],
              ) =>
                nativeSubagentConsole(input).pipe(
                  Effect.flatMap((response) =>
                    decodeOmoSubagentConsoleResult(response).pipe(
                      Effect.mapError(() =>
                        protocolError(`Invalid ${providerLabel} subagent console response.`),
                      ),
                    ),
                  ),
                ),
              stopSubagent: (
                input: Parameters<
                  NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["stopSubagent"]>
                >[0],
              ) => nativeSubagentConsole({ ...input, action: "stop" }).pipe(Effect.asVoid),
            }),
        ...(options.runtime?.nativeHandoff === undefined
          ? {}
          : {
              nativeHandoff: (
                input: Parameters<
                  NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["nativeHandoff"]>
                >[0],
              ) =>
                nativeHandoff(input).pipe(
                  Effect.flatMap((response) =>
                    decodeNativeHandoffResult(response).pipe(
                      Effect.mapError(() =>
                        protocolError(`Invalid ${providerLabel} handoff response.`),
                      ),
                    ),
                  ),
                ),
            }),
        ...(options.runtime?.nativeSideQuestions === undefined
          ? {}
          : {
              nativeSideQuestionAsk: (
                input: Parameters<
                  NonNullable<
                    ProviderAdapter.ProviderAdapterV2SessionRuntime["nativeSideQuestionAsk"]
                  >
                >[0],
              ) =>
                nativeSideQuestion({
                  providerThread: input.providerThread,
                  action: "ask",
                  question: input.question,
                  ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
                  ...(input.inject === undefined ? {} : { inject: input.inject }),
                }).pipe(
                  Effect.flatMap((response) =>
                    decodeNativeSideQuestionAskResult(response).pipe(
                      Effect.mapError(() =>
                        protocolError(`Invalid ${providerLabel} side question response.`),
                      ),
                    ),
                  ),
                ),
              nativeSideQuestionCancel: (
                input: Parameters<
                  NonNullable<
                    ProviderAdapter.ProviderAdapterV2SessionRuntime["nativeSideQuestionCancel"]
                  >
                >[0],
              ) =>
                nativeSideQuestion({
                  providerThread: input.providerThread,
                  action: "cancel",
                  ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
                }).pipe(
                  Effect.flatMap((response) =>
                    decodeNativeSideQuestionCancelResult(response).pipe(
                      Effect.mapError(() =>
                        protocolError(`Invalid ${providerLabel} side question response.`),
                      ),
                    ),
                  ),
                ),
              nativeSideQuestionHistory: (
                input: Parameters<
                  NonNullable<
                    ProviderAdapter.ProviderAdapterV2SessionRuntime["nativeSideQuestionHistory"]
                  >
                >[0],
              ) =>
                nativeSideQuestion({
                  providerThread: input.providerThread,
                  action: "history",
                }).pipe(
                  Effect.flatMap((response) =>
                    decodeNativeSideQuestionHistoryResult(response).pipe(
                      Effect.mapError(() =>
                        protocolError(`Invalid ${providerLabel} side question history response.`),
                      ),
                    ),
                  ),
                ),
            }),
        ...(stopBrowserRequestName === undefined
          ? {}
          : {
              stopOmoBrowser: Effect.fn("PiAdapter.stopOmoBrowser")(function* ({ providerThread }) {
                yield* request({
                  type: "extension_request",
                  name: stopBrowserRequestName,
                  data: { nativeThreadId: providerThread.nativeThreadRef?.nativeId },
                }).pipe(
                  Effect.mapError((cause) =>
                    protocolError(
                      cause._tag === "PiRpcError" && cause.detail !== undefined
                        ? cause.detail
                        : "OmO did not confirm the browser stop request.",
                    ),
                  ),
                );
                sessionEntity = {
                  ...sessionEntity,
                  omoBrowserState:
                    sessionEntity.omoBrowserState == null
                      ? null
                      : { ...sessionEntity.omoBrowserState, stopped: true },
                };
                yield* updateProviderSession(sessionEntity.status);
                return { stopped: true };
              }),
            }),
        readThreadSnapshot: Effect.fn("PiAdapter.readThreadSnapshot")(
          function* (snapshotInput) {
            const state = threadState;
            const boundNativeId = state?.providerThread.nativeThreadRef?.nativeId;
            const wantedNativeId = snapshotInput.providerThread.nativeThreadRef?.nativeId;
            if (state === null || wantedNativeId == null || boundNativeId !== wantedNativeId) {
              return yield* protocolError(
                "Pi snapshot requested for a thread this session does not host",
              );
            }
            // get_messages contains only the active branch; get_entries would leak abandoned branches into handoffs.
            const messagesData = yield* request({ type: "get_messages" });
            const activeMessages = recordField(messagesData, "messages");
            const threadId = state.providerThread.appThreadId ?? input.threadId;
            const messages = (Array.isArray(activeMessages) ? activeMessages : []).flatMap(
              (message, index) => {
                const role = recordString(message, "role");
                if (role !== "user" && role !== "assistant") return [];
                const text = contentText(recordField(message, "content"));
                if (text.length === 0) return [];
                const timestamp = recordNumber(message, "timestamp");
                const at = Option.getOrElse(
                  DateTime.make(timestamp ?? Number.NaN),
                  () => state.providerThread.createdAt,
                );
                return [
                  {
                    id: idAllocator.derive.messageFromProviderItem({
                      driver: PI_PROVIDER,
                      nativeItemId: `${wantedNativeId}:snapshot-message:${index}`,
                    }),
                    threadId,
                    runId: null,
                    nodeId: null,
                    role: role as "user" | "assistant",
                    text,
                    attachments: [],
                    streaming: false,
                    createdBy: role === "user" ? ("user" as const) : ("agent" as const),
                    creationSource: "provider" as const,
                    createdAt: at,
                    updatedAt: at,
                  },
                ];
              },
            );
            return {
              providerThread: state.providerThread,
              messages,
              runtimeRequests: [],
            };
          },
          (effect, snapshotInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                    driver: PI_PROVIDER,
                    providerThreadId: snapshotInput.providerThread.id,
                    cause,
                  }),
              ),
            ),
        ),
        rollbackThread: Effect.fn("PiAdapter.rollbackThread")(
          function* (rollbackInput) {
            if (
              threadState === null &&
              rollbackInput.providerThread.nativeThreadRef?.nativeId != null
            ) {
              yield* registerThread(
                {
                  threadId: rollbackInput.providerThread.appThreadId ?? input.threadId,
                  modelSelection: input.modelSelection,
                  runtimePolicy: input.runtimePolicy,
                  existingProviderThread: rollbackInput.providerThread,
                },
                false,
              );
            }
            const state = threadState;
            if (state === null) {
              return yield* protocolError("Pi session has no registered thread");
            }
            if (state.providerThread.id !== rollbackInput.providerThread.id) {
              return yield* protocolError(
                "Pi rollback requested for a thread this session does not host",
              );
            }
            if (state.activeTurn !== null) {
              return yield* protocolError("Cannot roll back while a Pi turn is active");
            }
            if (pendingWake !== null) {
              return yield* protocolError("Cannot roll back while native Pi work awaits a turn");
            }
            const target =
              rollbackInput.target.type === "provider_turn"
                ? rollbackInput.target.providerTurn
                : null;
            const targetFile = target?.nativeThreadRef?.nativeId ?? undefined;
            const firstBoundary = piForkBoundary(rollbackInput);
            return yield* Effect.acquireUseRelease(
              sessionEventPermit.withPermits(1)(
                Effect.gen(function* () {
                  if (
                    rollbackBarrier !== null ||
                    historyInProgress ||
                    threadState !== state ||
                    state.activeTurn !== null ||
                    pendingWake !== null ||
                    closed ||
                    stopRequested
                  )
                    return yield* protocolError(
                      "Pi rollback ownership changed before its fork could start",
                    );
                  const barrier = yield* Deferred.make<
                    void,
                    ProviderAdapter.ProviderAdapterProtocolError
                  >();
                  rollbackBarrier = barrier;
                  return barrier;
                }),
              ),
              (barrier) => {
                let switchedSession = false;
                return Effect.gen(function* () {
                  const currentFile = state.providerThread.nativeThreadRef?.nativeId;
                  const isCurrentFile = (file: string) =>
                    currentFile != null &&
                    path.resolve(cwd, file) === path.resolve(cwd, currentFile);
                  const targetPath =
                    targetFile === undefined ? undefined : path.resolve(cwd, targetFile);
                  const isTargetFile = (file: string | null | undefined) =>
                    file != null && path.resolve(cwd, file) === targetPath;
                  const boundaryFile =
                    firstBoundary.type === "nothing"
                      ? undefined
                      : firstBoundary.turn.nativeThreadRef?.nativeId;
                  let boundary = firstBoundary;
                  let sourceFile = targetFile ?? boundaryFile;
                  let recoveredLegacySource: PiHistoricalCheckpoint | undefined;
                  const readCurrentEntries = yield* Effect.cached(readAttachedListing(currentFile));
                  const targetId = piTurnEntryId(target);
                  if (
                    targetFile !== undefined &&
                    boundaryFile != null &&
                    !isTargetFile(boundaryFile)
                  ) {
                    // A previous fork can carry the checkpoint into the session with the discard boundary.
                    const listing =
                      targetId === undefined
                        ? null
                        : isCurrentFile(boundaryFile)
                          ? yield* readAttachedListing(currentFile)
                          : yield* readSessionFile(path.resolve(cwd, boundaryFile));
                    const boundaryId =
                      firstBoundary.type === "entry" ? firstBoundary.entryId : null;
                    if (
                      targetId !== undefined &&
                      listing !== null &&
                      listing.entries.has(targetId) &&
                      (boundaryId === null ||
                        (listing.entries.has(boundaryId) &&
                          walkPiBranch(listing.entries, listing.leafId, boundaryId)?.reachedStop ===
                            true)) &&
                      walkPiBranch(listing.entries, boundaryId ?? listing.leafId, targetId)
                        ?.reachedStop === true
                    ) {
                      sourceFile = boundaryFile;
                    } else {
                      boundary = piForkBoundary({ ...rollbackInput, sessionFile: targetFile });
                    }
                  }
                  if (
                    sourceFile == null &&
                    currentFile != null &&
                    boundary.type === "entry" &&
                    piTurnEntryId(boundary.target) !== undefined &&
                    boundary.target?.startedAt != null &&
                    boundary.target.completedAt !== null &&
                    boundary.turn.completedAt !== null
                  ) {
                    // The persisted file avoids sending the whole tree over RPC before forking.
                    const live = yield* readSessionFile(path.resolve(cwd, currentFile));
                    if (live !== null && !live.entries.has(boundary.entryId)) {
                      sourceFile = yield* findHistoricalForkSession(currentFile, boundary);
                    }
                  }
                  const candidateFile = sourceFile ?? currentFile;
                  if (
                    targetFile === undefined &&
                    candidateFile != null &&
                    targetId !== undefined &&
                    target?.startedAt != null &&
                    target.completedAt !== null
                  ) {
                    const resolvedCandidate = path.resolve(cwd, candidateFile);
                    const listing = isCurrentFile(candidateFile)
                      ? yield* readCurrentEntries
                      : yield* readSessionFile(resolvedCandidate);
                    if (listing === null)
                      return yield* protocolError(
                        "Pi rollback could not verify the retained session head",
                      );
                    const boundaryId = boundary.type === "entry" ? boundary.entryId : undefined;
                    if (
                      !listing.entries.has(targetId) ||
                      (boundaryId === undefined
                        ? walkPiBranch(listing.entries, listing.leafId, targetId)?.reachedStop !==
                          true
                        : !listing.entries.has(boundaryId))
                    ) {
                      const previousTurn = rollbackInput.providerThreadTurns
                        .filter((turn) => turn.ordinal < target.ordinal)
                        .sort((a, b) => b.ordinal - a.ordinal)[0];
                      const earliestPromptAt =
                        previousTurn?.completedAt ?? rollbackInput.providerThread.createdAt;
                      recoveredLegacySource = yield* findHistoricalCheckpointSession(
                        resolvedCandidate,
                        targetId,
                        DateTime.min(earliestPromptAt, target.startedAt),
                        target.completedAt,
                      );
                      if (recoveredLegacySource === undefined)
                        return yield* protocolError("Pi rollback entry was not found in a session");
                      sourceFile = recoveredLegacySource.file;
                      boundary = { type: "nothing" };
                    } else if (
                      boundaryId !== undefined &&
                      (boundaryId === targetId ||
                        walkPiBranch(listing.entries, boundaryId, targetId)?.reachedStop !== true)
                    ) {
                      return yield* protocolError(
                        "Pi rollback could not verify the retained session head",
                      );
                    }
                  }
                  let switchedTo: string | undefined;
                  if (sourceFile != null && !isCurrentFile(sourceFile)) {
                    switchedTo = yield* sessionFileInCwd(
                      sourceFile,
                      rollbackInput.providerThread.createdAt,
                    );
                    // Pi can change files before its switch response arrives.
                    switchedSession = true;
                    const switched = yield* lifecycleRequest({
                      type: "switch_session",
                      sessionPath: switchedTo,
                    });
                    if (recordField(switched, "cancelled") === true) {
                      switchedSession = false;
                      return yield* protocolError("A Pi extension cancelled the session switch");
                    }
                    const attached = stateSessionFile(yield* request({ type: "get_state" }));
                    if (attached === undefined || attached !== path.resolve(cwd, switchedTo)) {
                      return yield* protocolError(
                        "Pi rollback did not attach the source session file",
                      );
                    }
                  }
                  const leftTargetFile =
                    target !== null &&
                    isTargetFile(sourceFile) &&
                    rollbackInput.providerThreadTurns.some((turn) => {
                      const file = turn.nativeThreadRef?.nativeId;
                      return turn.ordinal > target.ordinal && file != null && !isTargetFile(file);
                    });
                  const verifySource =
                    leftTargetFile || (boundary.type === "nothing" && switchedTo !== undefined);
                  if (
                    boundary.type === "nothing" &&
                    !verifySource &&
                    recoveredLegacySource === undefined
                  ) {
                    return piThreadSnapshot(state.providerThread);
                  }
                  let forkEntryId: string | undefined;
                  let sourceEntries =
                    switchedTo === undefined ? readCurrentEntries : readAttachedListing(switchedTo);
                  if (recoveredLegacySource !== undefined) {
                    const listing = yield* sourceEntries;
                    const completedAt = target?.completedAt;
                    const retained =
                      listing !== null && targetId !== undefined
                        ? piRetainedCheckpoint(
                            listing,
                            targetId,
                            completedAt == null ? undefined : DateTime.toEpochMillis(completedAt),
                          )
                        : undefined;
                    if (
                      listing === null ||
                      retained === undefined ||
                      !piSameHistory(
                        listing,
                        retained.headId,
                        recoveredLegacySource.listing,
                        recoveredLegacySource.retained.headId,
                      )
                    )
                      return yield* protocolError(
                        "Pi rollback could not verify the retained session head",
                      );
                    forkEntryId = retained.forkEntryId;
                  } else if (verifySource) {
                    const listing = yield* sourceEntries;
                    sourceEntries = Effect.succeed(listing);
                    // Without a captured checkpoint prompt, verify back to an earlier retained
                    // prompt in the same file or to the root if none was captured.
                    const anchorId =
                      targetId ??
                      piTurnEntryId(
                        rollbackInput.providerThreadTurns
                          .filter(
                            (turn) =>
                              target !== null &&
                              turn.ordinal < target.ordinal &&
                              isTargetFile(turn.nativeThreadRef?.nativeId) &&
                              piTurnEntryId(turn) !== undefined,
                          )
                          .sort((a, b) => b.ordinal - a.ordinal)[0],
                      ) ??
                      null;
                    const walk =
                      listing !== null && (anchorId === null || listing.entries.has(anchorId))
                        ? walkPiBranch(listing.entries, listing.leafId, anchorId)
                        : null;
                    if (listing === null || walk?.reachedStop !== true)
                      return yield* protocolError(
                        "Pi rollback could not verify the retained session head",
                      );
                    // A handoff can leave a prompt before the next recorded turn in this file.
                    for (const id of [...walk.userEntryIds].reverse()) {
                      if (boundary.type === "entry" && id === boundary.entryId) {
                        forkEntryId = id;
                        break;
                      }
                      const timestamp = listing.entries.get(id)?.timestamp;
                      if (timestamp == null || target?.completedAt == null)
                        return yield* protocolError(
                          "Pi rollback could not verify the retained session head",
                        );
                      if (timestamp >= DateTime.toEpochMillis(target.completedAt)) {
                        forkEntryId = id;
                        break;
                      }
                    }
                  }
                  if (forkEntryId === undefined && boundary.type !== "nothing") {
                    forkEntryId = yield* piForkEntry(
                      boundary,
                      rollbackInput.providerThread.createdAt,
                      sourceEntries,
                    );
                  }
                  if (forkEntryId !== undefined) {
                    const forkData = yield* lifecycleRequest({
                      type: "fork",
                      entryId: forkEntryId,
                    });
                    if (recordField(forkData, "cancelled") === true)
                      return yield* protocolError("A Pi extension cancelled the session fork");
                  }
                  const forkState = yield* request({ type: "get_state" }).pipe(
                    Effect.onError(() =>
                      Effect.sync(() => {
                        threadState = null;
                      }),
                    ),
                  );
                  const forkSessionFile = stateSessionFile(forkState);
                  if (forkSessionFile === undefined) {
                    threadState = null;
                    return yield* protocolError("Pi fork did not return a persisted session file");
                  }
                  const forkListing = yield* readAttachedListing(forkSessionFile).pipe(
                    Effect.orElseSucceed(() => null),
                  );
                  const leafId = forkListing?.leafId ?? null;
                  if (recoveredLegacySource !== undefined) {
                    const listing = forkListing;
                    if (
                      listing === null ||
                      !piSameHistory(
                        listing,
                        leafId,
                        recoveredLegacySource.listing,
                        recoveredLegacySource.retained.headId,
                      )
                    ) {
                      threadState = null;
                      return yield* protocolError(
                        "Pi rollback could not verify the retained session head",
                      );
                    }
                  }
                  // RPC responses bypass the pump; drain prior native events before replacing their binding.
                  const queued = yield* Queue.offer(connection.events, {
                    type: "t3.rollback_barrier",
                    barrier,
                  });
                  if (!queued) return yield* protocolError("Pi transport closed during rollback");
                  yield* Deferred.await(barrier);
                  return yield* sessionEventPermit.withPermits(1)(
                    Effect.gen(function* () {
                      if (pendingWake !== null) {
                        yield* stopPendingWake(pendingWake);
                        return yield* protocolError(
                          "Native Pi work started while rollback was changing the session",
                        );
                      }
                      if (
                        threadState !== state ||
                        state.activeTurn !== null ||
                        closed ||
                        stopRequested
                      )
                        return yield* protocolError(
                          "Pi rollback ownership changed during its fork",
                        );
                      lastNativeThreadId = forkSessionFile;
                      appliedModel = null;
                      appliedThinking = null;
                      appliedSessionName = null;
                      lastKnownLeaf = leafId;
                      leafCursorStale = forkListing === null;
                      yield* updateProviderThread(state, {
                        nativeThreadRef: providerRef(forkSessionFile),
                        nativeConversationHeadRef: leafId === null ? null : providerRef(leafId),
                        ...(historyEnabled && currentFile != null && currentFile !== forkSessionFile
                          ? {
                              nativeMetadata: archiveHistoryFile(state.providerThread, currentFile),
                            }
                          : {}),
                      });
                      rollbackBarrier = null;
                      return piThreadSnapshot(state.providerThread);
                    }),
                  );
                }).pipe(
                  Effect.onError(() => (switchedSession ? connection.terminate : Effect.void)),
                  Effect.onInterrupt(() => connection.terminate),
                );
              },
              (barrier) =>
                Effect.sync(() => {
                  if (rollbackBarrier === barrier) rollbackBarrier = null;
                }),
            );
          },
          (effect, rollbackInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterRollbackThreadError({
                    driver: PI_PROVIDER,
                    providerThreadId: rollbackInput.providerThread.id,
                    checkpointId: rollbackInput.target.checkpointId,
                    cause,
                  }),
              ),
            ),
        ),
        forkThread: Effect.fn("PiAdapter.forkThread")(
          function* (forkInput) {
            if (threadState?.activeTurn != null) {
              return yield* protocolError("Cannot fork while a Pi turn is active");
            }
            const source = forkInput.sourceProviderThread;
            const sourceFile = source.nativeThreadRef?.nativeId;
            if (sourceFile == null)
              return yield* protocolError("Pi fork source has no session file");
            const sourceTurns = (forkInput.sourceProviderTurns ?? []).filter(
              (turn) => turn.providerThreadId === source.id,
            );
            const target = sourceTurns.find((turn) => turn.id === forkInput.providerTurnId);
            if (forkInput.providerTurnId !== undefined && target === undefined) {
              return yield* protocolError("Pi fork target turn is missing");
            }
            const boundary: PiForkBoundary =
              target === undefined
                ? { type: "nothing" }
                : piForkBoundary({
                    target: { type: "provider_turn", providerTurn: target },
                    providerThreadTurns: sourceTurns,
                  });
            const nativeId = yield* forkSessionIntoCwd(sourceFile, boundary, source.createdAt);
            const now = yield* DateTime.now;
            return yield* registerThread(
              {
                threadId: forkInput.targetThreadId,
                modelSelection: forkInput.modelSelection ?? input.modelSelection,
                runtimePolicy: forkInput.runtimePolicy ?? input.runtimePolicy,
                existingProviderThread: {
                  ...source,
                  id: idAllocator.derive.providerThread({
                    driver: PI_PROVIDER,
                    nativeThreadId: nativeId,
                  }),
                  appThreadId: forkInput.targetThreadId,
                  providerSessionId: input.providerSessionId,
                  providerInstanceId: options.instanceId,
                  ownerNodeId: forkInput.ownerNodeId ?? null,
                  nativeThreadRef: providerRef(nativeId),
                  nativeConversationHeadRef: null,
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  pendingBackgroundTasks: [],
                  forkedFrom: {
                    providerThreadId: source.id,
                    ...(forkInput.providerTurnId === undefined
                      ? {}
                      : { providerTurnId: forkInput.providerTurnId }),
                  },
                  createdAt: now,
                  updatedAt: now,
                },
              },
              false,
            );
          },
          (effect, forkInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterForkThreadError({
                    driver: PI_PROVIDER,
                    providerThreadId: forkInput.sourceProviderThread.id,
                    cause,
                  }),
              ),
            ),
        ),
      };
      return runtime;
    }),
  });
});

interface PiSessionEntry {
  readonly parentId: string | null;
  readonly isUserMessage: boolean;
  readonly isLabel: boolean;
  readonly assistantTextBlocks?: ReadonlyArray<string>;
  /** Pi's `timestamp` as epoch milliseconds; null when missing or unparsable. */
  readonly timestamp: number | null;
}

interface PiSessionListing {
  readonly entries: ReadonlyMap<string, PiSessionEntry>;
  readonly leafId: string | null;
}

function piSessionListing(data: unknown, includeAssistantText = false): PiSessionListing | null {
  const leafId = recordField(data, "leafId");
  const entries = piSessionEntries(recordField(data, "entries"), includeAssistantText);
  return entries !== null && (typeof leafId === "string" || leafId === null)
    ? { entries, leafId }
    : null;
}

function piSessionEntries(
  entries: unknown,
  includeAssistantText = false,
): ReadonlyMap<string, PiSessionEntry> | null {
  if (!Array.isArray(entries)) return null;
  const byId = new Map<string, PiSessionEntry>();
  for (const raw of entries) {
    const entry = readPiSessionEntry(raw, includeAssistantText);
    if (entry === null || byId.has(entry[0])) return null;
    byId.set(...entry);
  }
  return byId;
}

function piAssistantTextBlocks(content: unknown): ReadonlyArray<string> {
  if (typeof content === "string") return content.trim().length === 0 ? [] : [content];
  if (!Array.isArray(content)) return [];
  const blocks: Array<string> = [];
  for (const block of content) {
    if (recordField(block, "type") !== "text") continue;
    const text = recordString(block, "text");
    if (text !== undefined && text.trim().length > 0) blocks.push(text);
  }
  return blocks;
}

function readPiSessionEntry(
  entry: unknown,
  includeAssistantText = false,
): [string, PiSessionEntry] | null {
  const id = recordString(entry, "id");
  const parentId = recordField(entry, "parentId");
  if (id === undefined || (parentId !== null && typeof parentId !== "string")) return null;
  const type = recordField(entry, "type");
  const message = recordField(entry, "message");
  const role = recordString(message, "role");
  const assistantTextBlocks =
    includeAssistantText && type === "message" && role === "assistant"
      ? piAssistantTextBlocks(recordField(message, "content"))
      : undefined;
  const timestamp = recordString(entry, "timestamp");
  return [
    id,
    {
      parentId,
      isUserMessage: type === "message" && role === "user",
      isLabel: type === "label",
      ...(assistantTextBlocks === undefined ? {} : { assistantTextBlocks }),
      timestamp:
        timestamp === undefined
          ? null
          : Option.getOrNull(Option.map(DateTime.make(timestamp), DateTime.toEpochMillis)),
    },
  ];
}

function piUserEntryInWindow(entry: PiSessionEntry | undefined, from: number, to: number): boolean {
  return (
    entry?.isUserMessage === true &&
    entry.timestamp !== null &&
    entry.timestamp >= from &&
    entry.timestamp <= to
  );
}

function piTurnEntryId(turn: OrchestrationV2ProviderTurn | null | undefined): string | undefined {
  const ref = turn?.nativeTurnRef;
  return ref?.strength === "strong" ? (ref.nativeId ?? undefined) : undefined;
}

function walkPiBranch(
  entries: ReadonlyMap<string, PiSessionEntry>,
  leafId: string | null,
  stopAt: string | null,
  onEntry?: (id: string, entry: PiSessionEntry) => void,
): {
  readonly entryCount: number;
  readonly userEntryIds: ReadonlyArray<string>;
  readonly reachedStop: boolean;
} | null {
  const visited = new Set<string>();
  const userEntryIds: Array<string> = [];
  let current = leafId;
  while (current !== null && current !== stopAt) {
    const entry = entries.get(current);
    if (entry === undefined) break;
    if (visited.has(current)) return null;
    visited.add(current);
    if (entry.isUserMessage) userEntryIds.push(current);
    onEntry?.(current, entry);
    current = entry.parentId;
  }
  return { entryCount: visited.size, userEntryIds, reachedStop: current === stopAt };
}

interface PiRetainedCheckpoint {
  readonly headId: string;
  readonly forkEntryId?: string;
}

interface PiHistoricalCheckpoint {
  readonly file: string;
  readonly listing: PiSessionListing;
  readonly retained: PiRetainedCheckpoint;
}

function piRetainedCheckpoint(
  listing: PiSessionListing,
  targetId: string,
  completedAt: number | undefined,
): PiRetainedCheckpoint | undefined {
  const walk = walkPiBranch(listing.entries, listing.leafId, targetId);
  if (listing.leafId === null || walk?.reachedStop !== true || !listing.entries.has(targetId))
    return undefined;
  // An extension can leave later prompts in the source. Keep steers within the retained turn.
  for (const id of [...walk.userEntryIds].reverse()) {
    const entry = listing.entries.get(id);
    if (entry?.timestamp == null || completedAt === undefined) return undefined;
    if (entry.timestamp >= completedAt)
      return entry.parentId === null ? undefined : { headId: entry.parentId, forkEntryId: id };
  }
  return { headId: listing.leafId };
}

function piSameOmoEntry(a: OmoHistoryEntry[1], b: OmoHistoryEntry[1]): boolean {
  return (
    a.parentId === b.parentId &&
    a.isLabel === b.isLabel &&
    a.message?.id === b.message?.id &&
    a.message?.role === b.message?.role &&
    a.message?.text === b.message?.text
  );
}

function piSameOmoMessages(
  a: ReadonlyArray<NonNullable<OmoHistoryEntry[1]["message"]>>,
  b: ReadonlyArray<NonNullable<OmoHistoryEntry[1]["message"]>>,
): boolean {
  return (
    a.length === b.length &&
    a.every((message, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        message.id === other.id &&
        message.role === other.role &&
        message.text === other.text
      );
    })
  );
}

function piMetadataOnlyDescendant(
  before: {
    readonly entries: ReadonlyArray<OmoHistoryEntry>;
    readonly leafId: string | null;
  },
  beforeMessages: ReadonlyArray<NonNullable<OmoHistoryEntry[1]["message"]>>,
  current: {
    readonly entries: ReadonlyArray<OmoHistoryEntry>;
    readonly leafId: string | null;
  },
): boolean {
  if (before.leafId === null || current.leafId === null || current.leafId === before.leafId)
    return false;
  const beforeById = new Map(before.entries);
  const currentById = new Map(current.entries);
  const checked = new Set<string>();
  for (let id: string | null = before.leafId; id !== null;) {
    if (checked.has(id)) return false;
    checked.add(id);
    const original = beforeById.get(id);
    const now = currentById.get(id);
    if (original === undefined || now === undefined || !piSameOmoEntry(original, now)) return false;
    id = original.parentId;
  }
  const descendants = new Set<string>();
  for (let id: string | null = current.leafId; id !== before.leafId;) {
    if (id === null || descendants.has(id)) return false;
    descendants.add(id);
    const entry = currentById.get(id);
    if (entry === undefined || entry.message !== undefined) return false;
    id = entry.parentId;
  }
  const projection = projectOmoHistory(current.entries, current.leafId);
  return projection !== null && piSameOmoMessages(projection.messages, beforeMessages);
}

// Pi's fork drops label entries from the copied path and re-adds them with new ids at the leaf.
function piSameHistory(
  a: PiSessionListing,
  aHead: string | null,
  b: PiSessionListing,
  bHead: string | null,
): boolean {
  const aPath = piContentPath(a, aHead);
  const bPath = piContentPath(b, bHead);
  return (
    aPath !== null &&
    bPath !== null &&
    aPath.length === bPath.length &&
    aPath.every((id, index) => id === bPath[index])
  );
}

function piContentPath(listing: PiSessionListing, headId: string | null): Array<string> | null {
  const path: Array<string> = [];
  const visited = new Set<string>();
  for (let id = headId; id !== null;) {
    const entry = listing.entries.get(id);
    if (entry === undefined || visited.has(id)) return null;
    visited.add(id);
    if (!entry.isLabel) path.push(id);
    id = entry.parentId;
  }
  return path;
}

type PiForkBoundary =
  | {
      readonly type: "entry";
      readonly entryId: string;
      readonly turn: OrchestrationV2ProviderTurn;
      readonly target: OrchestrationV2ProviderTurn | null;
    }
  | { readonly type: "nothing" }
  | {
      readonly type: "uncaptured";
      readonly turn: OrchestrationV2ProviderTurn;
      readonly target: OrchestrationV2ProviderTurn | null;
    };

/**
 * Turns without a ref left nothing on the active branch, so the boundary is the first discarded
 * turn that has one. `uncaptured` is a boundary turn still carrying its synthetic ref (only
 * `captureTurnTreeRefs` records strong ones); `piForkEntry` locates it in the session tree.
 */
function piForkBoundary(input: {
  readonly target:
    | { readonly type: "thread_start" }
    | { readonly type: "provider_turn"; readonly providerTurn: OrchestrationV2ProviderTurn };
  readonly providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  /** Only turns recorded in this session can bound a fork from it. */
  readonly sessionFile?: string | undefined;
}): PiForkBoundary {
  const target = input.target.type === "thread_start" ? null : input.target.providerTurn;
  const boundary = input.providerThreadTurns
    .filter(
      (turn) =>
        turn.ordinal > (target?.ordinal ?? 0) &&
        turn.nativeTurnRef !== null &&
        (input.sessionFile === undefined || turn.nativeThreadRef?.nativeId === input.sessionFile),
    )
    .sort((a, b) => a.ordinal - b.ordinal)[0];
  const ref = boundary?.nativeTurnRef;
  if (boundary === undefined || ref == null) return { type: "nothing" };
  return ref.strength === "strong" && ref.nativeId !== null
    ? { type: "entry", entryId: ref.nativeId, turn: boundary, target }
    : { type: "uncaptured", turn: boundary, target };
}

/** Reads the session tree only for an uncaptured boundary. */
function piForkEntry<E>(
  boundary: Exclude<PiForkBoundary, { type: "nothing" }>,
  providerThreadCreatedAt: DateTime.Utc,
  readEntries: Effect.Effect<PiSessionListing | null, E>,
): Effect.Effect<string, E | ProviderAdapter.ProviderAdapterProtocolError> {
  if (boundary.type === "entry") return Effect.succeed(boundary.entryId);
  return readEntries.pipe(
    Effect.flatMap((listing) => {
      const entryId =
        listing === null
          ? undefined
          : piUncapturedForkEntry(listing, boundary, providerThreadCreatedAt);
      return entryId === undefined
        ? Effect.fail(
            new ProviderAdapter.ProviderAdapterProtocolError({
              driver: PI_PROVIDER,
              detail: `Pi turn ${boundary.turn.ordinal} has no captured session-tree entry and none was found in the session tree`,
            }),
          )
        : Effect.succeed(entryId);
    }),
  );
}

/**
 * Pi shares the server clock. An adopted wake can precede its T3 turn, so search from the target
 * turn's end through the boundary turn's end. A boundary turn still running has no end yet, so
 * the window stays open through the tree read. At thread start, use the earlier of thread
 * creation and turn start to include adopted wakes while preserving inherited session history.
 */
function piUncapturedForkEntry(
  listing: PiSessionListing,
  boundary: Extract<PiForkBoundary, { type: "uncaptured" }>,
  providerThreadCreatedAt: DateTime.Utc,
): string | undefined {
  const { startedAt, completedAt } = boundary.turn;
  if (startedAt === null) return undefined;
  const from =
    boundary.target === null
      ? Math.min(DateTime.toEpochMillis(providerThreadCreatedAt), DateTime.toEpochMillis(startedAt))
      : DateTime.toEpochMillis(boundary.target.completedAt ?? startedAt);
  const to = completedAt === null ? Infinity : DateTime.toEpochMillis(completedAt);
  const targetRef = boundary.target?.nativeTurnRef;
  const stopAt = targetRef?.strength === "strong" ? targetRef.nativeId : null;
  if (stopAt !== null && !listing.entries.has(stopAt)) return undefined;
  const walk = walkPiBranch(listing.entries, listing.leafId, stopAt);
  if (walk === null || !walk.reachedStop) return undefined;
  let earliest: string | undefined;
  for (const id of walk.userEntryIds) {
    const timestamp = listing.entries.get(id)?.timestamp;
    if (timestamp == null) return undefined;
    if (timestamp >= from && timestamp <= to) earliest = id;
  }
  return earliest;
}

function piSubagentOutput(result: unknown): string {
  const stopReason = recordString(result, "stopReason");
  const failed =
    (recordNumber(result, "exitCode") ?? 0) !== 0 ||
    stopReason === "error" ||
    stopReason === "aborted";
  if (failed) {
    const failure = recordString(result, "errorMessage") || recordString(result, "stderr");
    if (failure !== undefined && failure.length > 0) return failure;
  }
  const messages = recordField(result, "messages");
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (recordString(message, "role") !== "assistant") continue;
    const text = contentText(recordField(message, "content"));
    if (text.length > 0) return text;
  }
  return "";
}

function piExtensionDisplayName(extensionPath: string | undefined): string {
  if (extensionPath === undefined) return "Pi extension";
  const normalized = extensionPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  return name.length === 0 ? "Pi extension" : name;
}

function piThreadSnapshot(
  providerThread: OrchestrationV2ProviderThread,
): ProviderAdapter.ProviderAdapterV2ThreadSnapshot {
  return { providerThread, messages: [], runtimeRequests: [] };
}

function piQuestion(
  questionId: string,
  method: "select" | "input" | "editor",
  title: string,
  event: PiRpcRecord,
): OrchestrationV2UserInputQuestion {
  const options =
    method === "select" && Array.isArray(event["options"])
      ? event["options"]
          .filter((option): option is string => typeof option === "string")
          .map((option) => ({
            label: option || "Empty value",
            description: option || "Empty value",
            value: option,
          }))
      : method === "editor"
        ? []
        : [
            {
              label: "Submit empty value",
              description: "Send an empty string to the extension.",
              value: "",
            },
          ];
  // Extensions may send a blank placeholder, which is not a valid question.
  const detail = [recordString(event, "message"), recordString(event, "placeholder")].find(
    (text) => text !== undefined && text.trim().length > 0,
  );
  const questionTitle = title.trim() ? title : "Question";
  const allowCustomAnswer = recordField(event, "allowCustomAnswer");
  const initialAnswer =
    method === "editor"
      ? (recordString(event, "prefill") ?? "")
      : recordString(event, "initialAnswer");
  return {
    id: questionId,
    header: detail === undefined ? "Question" : questionTitle,
    question: detail ?? questionTitle,
    ...(initialAnswer === undefined ? {} : { initialAnswer }),
    options,
    ...(typeof allowCustomAnswer === "boolean" ? { allowCustomAnswer } : {}),
  };
}

function piPlanApprovalQuestion(
  questionId: string,
  title: string,
  event: PiRpcRecord,
  approveLabel: string,
): OrchestrationV2UserInputQuestion {
  const base = piQuestion(questionId, "select", title, event);
  return {
    ...base,
    kind: PLAN_APPROVAL_QUESTION_KIND,
    options: base.options.map((option) =>
      option.value === approveLabel ? { ...option, value: PLAN_APPROVAL_APPROVE_VALUE } : option,
    ),
  };
}

function piUiResponse(
  pending: PendingPiPrompt,
  decision: ProviderApprovalDecision | undefined,
  answers: Record<string, unknown> | undefined,
): PiRpcRecord {
  if (pending.method === "confirm") {
    if (decision === "accept" || decision === "acceptForSession") return { confirmed: true };
    if (decision === "decline") return { confirmed: false };
    return { cancelled: true };
  }
  if (pending.method === "question") {
    if (decision === "cancel" || decision === "decline") return { cancelled: true };
    const questionAnswers: Record<string, { selected: string[]; text?: string }> = {};
    for (const question of pending.questions) {
      const raw = answers?.[question.id];
      const known = new Set(question.options.map((option) => option.label));
      if (Array.isArray(raw)) {
        const strings = raw.filter((value): value is string => typeof value === "string");
        const selected = strings.filter((value) => known.has(value));
        const custom = strings.filter((value) => !known.has(value));
        questionAnswers[question.id] = {
          selected,
          ...(custom.length > 0 ? { text: custom.join("\n") } : {}),
        };
      } else if (typeof raw === "string") {
        const trimmed = raw.trim();
        questionAnswers[question.id] =
          !question.multiSelect && known.has(trimmed)
            ? { selected: [trimmed] }
            : {
                selected: [],
                ...(trimmed.length > 0 || question.initialAnswer !== undefined
                  ? { text: raw }
                  : {}),
              };
      } else {
        questionAnswers[question.id] = { selected: [] };
      }
    }
    return { answers: questionAnswers };
  }
  const answer = answers?.[pending.questionId];
  // RPC distinguishes empty dialog values from cancellation (undefined).
  if (typeof answer === "string") return { value: answer };
  return { cancelled: true };
}

export type PiAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | Path.Path
  | ProviderHost.ProviderHost;

export const createPiAdapterV2Driver = (
  input: ProviderAdapterDriverCreateInput<PiSettings>,
  piVersion?: Effect.Effect<string | undefined>,
) =>
  Effect.gen(function* () {
    const hostEnvironment = yield* HostProcess.Environment;
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    return yield* makePiAdapterV2({
      instanceId: input.instanceId,
      settings: { ...input.config, enabled: input.enabled },
      environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
      continuationRequests,
      ...(piVersion === undefined ? {} : { piVersion }),
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderAdapterDriverCreateError({
          driver: PI_DRIVER_KIND,
          instanceId: input.instanceId,
          detail: "Failed to create Pi adapter.",
          cause,
        }),
    ),
  );

export const PiAdapterV2Driver: ProviderAdapterDriver<PiSettings, PiAdapterV2DriverEnv> = {
  driverKind: PI_DRIVER_KIND,
  configSchema: PiSettings,
  defaultConfig: (): PiSettings => DEFAULT_PI_SETTINGS,
  create: (input) => createPiAdapterV2Driver(input),
};
