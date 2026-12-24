import { ProviderDriverKind, type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { makeLazyLoad, makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type * as PortScanner from "../../preview/PortScanner.ts";
import type {
  CodexAppServerClientFactoryShape,
  createCodexAdapterV2 as CreateCodexAdapterV2,
} from "./CodexAdapterV2.ts";

const CODEX_PROVIDER_KIND = ProviderDriverKind.make("codex");

export const codexViewedIdlePolicy = (invalidated: Effect.Effect<void> = Effect.never) => ({
  timeoutMs: 8 * 60 * 1000,
  invalidated,
});

export const CodexProviderCapabilitiesV2 = {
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
} satisfies OrchestrationV2ProviderCapabilities;

export const codexProviderCapabilities = (
  environment: NodeJS.ProcessEnv,
): OrchestrationV2ProviderCapabilities =>
  environment.COX_MODEL_SERVICE_KEY
    ? {
        ...CodexProviderCapabilitiesV2,
        sessions: {
          ...CodexProviderCapabilitiesV2.sessions,
          supportsMultipleProviderThreadsPerSession: false,
        },
      }
    : CodexProviderCapabilitiesV2;

export const codexConfiguredContextWindows = (
  customModels: Parameters<typeof readCustomModelEntries>[0],
): ReadonlyMap<string, number> =>
  new Map(
    readCustomModelEntries(customModels).flatMap((entry) =>
      entry.capabilities?.contextWindow === undefined
        ? []
        : [[entry.slug, entry.capabilities.contextWindow] as const],
    ),
  );

export class CodexAppServerClientFactory extends Context.Service<
  CodexAppServerClientFactory,
  CodexAppServerClientFactoryShape
>()("cox/orchestration-v2/Adapters/CodexAdapterV2Support/CodexAppServerClientFactory") {}

/** Imports the Codex adapter and its app-server client when the first session opens. */
export const layerAppServerClientFactory: Layer.Layer<
  CodexAppServerClientFactory,
  never,
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | PortScanner.PortDiscovery
  | ProviderEventLoggers.ProviderEventLoggers
> = Layer.effect(
  CodexAppServerClientFactory,
  Effect.gen(function* () {
    const factory = yield* makeLazyLoad(
      Effect.tryPromise(() => import("./CodexAdapterV2.ts")).pipe(
        Effect.flatMap((module) => Layer.build(module.layerAppServerClientFactory)),
        Effect.map((context) => Context.get(context, CodexAppServerClientFactory)),
      ),
    );
    return CodexAppServerClientFactory.of({
      // The loaded factory owns the `CodexAdapterV2.open` span.
      open: Effect.fnUntraced(function* (input) {
        const loaded = yield* factory.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: CODEX_PROVIDER_KIND,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        );
        return yield* loaded.open(input);
      }),
    });
  }),
);

/** Construction and the app-server client wait for the first session; capabilities do not. */
export const makeLazyCodexAdapterV2 = Effect.fn("CodexAdapterV2.makeLazy")(function* (
  input: Parameters<typeof CreateCodexAdapterV2>[0],
  hooks?: Parameters<typeof CreateCodexAdapterV2>[1],
) {
  const environment = yield* mergeProviderInstanceEnvironment(
    input.environment,
    yield* HostProcess.Environment,
  );
  const capabilities = codexProviderCapabilities(environment);
  const configuredContextWindows = codexConfiguredContextWindows(input.config.customModels);
  return yield* makeLazyProviderAdapter({
    instanceId: input.instanceId,
    driver: CODEX_PROVIDER_KIND,
    requiresInstallationWhileRunning: true,
    configuredModelContextWindow: (model) => configuredContextWindows.get(model),
    viewedIdlePolicy: input.viewedIdlePolicy ?? codexViewedIdlePolicy,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: ({ current, target }) =>
      Effect.succeed(
        configuredContextWindows.get(current.model) !== configuredContextWindows.get(target.model)
          ? { type: "restart_session" as const }
          : turnScopedSelectionTransition(),
      ),
    hasNeedsOwnTurn: true,
    loadModule: () => import("./CodexAdapterV2.ts"),
    create: (module) => module.createCodexAdapterV2(input, hooks),
  });
});

export function enabledSkillNames(
  skills: ReadonlyArray<{ readonly name: string; readonly enabled: boolean }>,
): ReadonlySet<string> {
  return new Set(skills.flatMap((skill) => (skill.enabled ? [skill.name] : [])));
}
