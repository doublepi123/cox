import type { Settings as ClaudeSdkSettings } from "@anthropic-ai/claude-agent-sdk";
import {
  ProviderDriverKind,
  type ClaudeSettings,
  type OrchestrationV2ProviderCapabilities,
} from "@t3tools/contracts";
import { makeLazyLoad, makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import type * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import { parseCliArgs } from "@t3tools/shared/cliArgs";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import type * as PortScanner from "../../preview/PortScanner.ts";
import type {
  ClaudeAgentSdkQueryRunnerShape,
  createClaudeAdapterV2 as CreateClaudeAdapterV2,
} from "./ClaudeAdapterV2.ts";

const CLAUDE_PROVIDER_KIND = ProviderDriverKind.make("claudeAgent");

export const ClaudeProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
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
    activeSteeringInterruptsTools: true,
    supportsNonInterruptingSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: true,
    supportsBackgroundWait: true,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: true,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: true,
    emitsTodoList: true,
    emitsProposedPlan: true,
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
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export class ClaudeAgentSdkQueryRunnerError extends Schema.TaggedError<ClaudeAgentSdkQueryRunnerError>()(
  "ClaudeAgentSdkQueryRunnerError",
  {
    method: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Claude Agent SDK query failed.";
  }
}

export class ClaudeSettingsLaunchArgError extends Schema.TaggedError<ClaudeSettingsLaunchArgError>()(
  "ClaudeSettingsLaunchArgError",
  {
    path: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Claude could not read the --settings launch argument${this.path === undefined ? "" : ` at ${this.path}`} as a JSON object. Fix it in the Claude launch arguments, then send the message again.`;
  }
}

export class ClaudeAgentSdkQueryRunner extends Context.Service<
  ClaudeAgentSdkQueryRunner,
  ClaudeAgentSdkQueryRunnerShape
>()("cox/orchestration-v2/Adapters/ClaudeAdapterV2Support/ClaudeAgentSdkQueryRunner") {}

const decodeClaudeLaunchArgSettings = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

/**
 * Reads the --settings launch argument: a value starting with a brace is inline
 * JSON, anything else is a file path relative to the cwd. makeClaudeQueryOptions
 * merges the result beneath T3's own settings.
 */
export const readClaudeLaunchArgSettings = Effect.fn("ClaudeAdapterV2.readLaunchArgSettings")(
  function* (input: {
    readonly settings: ClaudeSettings | undefined;
    readonly cwd: string | null;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
  }) {
    if (input.settings === undefined) return undefined;
    const value = parseCliArgs(input.settings.launchArgs).flags.settings;
    if (value === undefined) return undefined;
    const trimmed = value?.trim() ?? "";
    if (trimmed.length === 0) return yield* new ClaudeSettingsLaunchArgError({});
    // The CLI also wants a closing brace, but then malformed JSON, secrets included, would
    // become the file path in the error message.
    if (trimmed.startsWith("{")) {
      return (yield* decodeClaudeLaunchArgSettings(trimmed).pipe(
        Effect.mapError((cause) => new ClaudeSettingsLaunchArgError({ cause })),
      )) as ClaudeSdkSettings;
    }
    const filePath = input.path.resolve(input.cwd ?? ".", trimmed);
    return (yield* input.fileSystem.readFileString(filePath).pipe(
      Effect.flatMap(decodeClaudeLaunchArgSettings),
      Effect.mapError((cause) => new ClaudeSettingsLaunchArgError({ path: filePath, cause })),
    )) as ClaudeSdkSettings;
  },
);

const isClaudeAgentSdkQueryRunnerError = Schema.is(ClaudeAgentSdkQueryRunnerError);

/** Imports the Claude adapter and the Agent SDK when a query first needs them. */
export const layerQueryRunner: Layer.Layer<
  ClaudeAgentSdkQueryRunner,
  never,
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | SecureRandom.SecureRandom
  | Path.Path
  | PortScanner.PortDiscovery
  | ProviderEventLoggers.ProviderEventLoggers
> = Layer.effect(
  ClaudeAgentSdkQueryRunner,
  Effect.gen(function* () {
    const runner = yield* makeLazyLoad(
      Effect.tryPromise(() => import("./ClaudeAdapterV2.ts")).pipe(
        Effect.flatMap((module) => Layer.build(module.layerQueryRunner)),
        Effect.map((context) => Context.get(context, ClaudeAgentSdkQueryRunner)),
      ),
    );
    const loaded = (method: string) =>
      runner.pipe(
        Effect.mapError((cause) =>
          isClaudeAgentSdkQueryRunnerError(cause)
            ? cause
            : new ClaudeAgentSdkQueryRunnerError({ cause, method }),
        ),
      );
    return ClaudeAgentSdkQueryRunner.of({
      allocateSessionId: Effect.flatMap(
        loaded("allocateSessionId"),
        (service) => service.allocateSessionId,
      ),
      open: Effect.fnUntraced(function* (input) {
        return yield* (yield* loaded("open")).open(input);
      }),
      forkSession: Effect.fnUntraced(function* (input) {
        return yield* (yield* loaded("forkSession")).forkSession(input);
      }),
      subagentLaunchToolUseId: Effect.fnUntraced(function* (input) {
        return yield* (yield* loaded("subagentLaunchToolUseId")).subagentLaunchToolUseId(input);
      }),
      subagentModel: Effect.fnUntraced(function* (input) {
        const service = yield* loaded("subagentModel");
        return service.subagentModel === undefined ? null : yield* service.subagentModel(input);
      }),
      assertComplete: Effect.flatMap(loaded("assertComplete"), (service) => service.assertComplete),
    });
  }),
);

/** Construction waits for the first session; capabilities and selection transitions do not. */
export const makeLazyClaudeAdapterV2 = Effect.fn("ClaudeAdapterV2.makeLazy")(function* (
  input: Parameters<typeof CreateClaudeAdapterV2>[0],
  hooks?: Parameters<typeof CreateClaudeAdapterV2>[1],
) {
  return yield* makeLazyProviderAdapter({
    instanceId: input.instanceId,
    driver: CLAUDE_PROVIDER_KIND,
    hasNeedsOwnTurn: true,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    loadModule: () => import("./ClaudeAdapterV2.ts"),
    create: (module) => module.createClaudeAdapterV2(input, hooks),
  });
});
