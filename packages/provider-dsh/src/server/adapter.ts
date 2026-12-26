import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import { type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@t3tools/provider-acp/server/adapter";
import { DshSettings } from "../settings.ts";
import { extractDshElicitationForm } from "./elicitation.ts";
import { extractDshSubagentUpdate } from "./subagents.ts";
import { discoverDshSkills } from "./skills.ts";
import {
  hasCursorSkillMention,
  rewriteCursorSkillMentions,
} from "@t3tools/provider-cursor/server/skills";
import {
  DSH_DRIVER_KIND,
  DSH_PERMISSION_PRESET_CONFIG_OPTION_ID,
  DSH_STEERING_METHOD,
  dshSteeringInjected,
  dshPermissionMode,
  dshPermissionPresetRank,
  dshProposedPlanMarkdown,
  dshRuntimeLaunch,
  dshSupportsPermissionPresetConfigOption,
  dshSupportsSessionInfoUpdate,
  withDshModelServicePatch,
  makeDshAcpRuntime,
  resolveDshModelValue,
  type DshPermissionPreset,
  type DshRuntimeLaunch,
} from "./acpSupport.ts";

const DEFAULT_DSH_SETTINGS = Schema.decodeSync(DshSettings)({});

export const DshProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
  },
  turns: {
    ...AcpProviderCapabilitiesV2.turns,
    supportsActiveSteering: true,
  },
  subagents: {
    ...AcpProviderCapabilitiesV2.subagents,
    supportsSubagents: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
  },
  planning: {
    ...AcpProviderCapabilitiesV2.planning,
    emitsProposedPlan: true,
    supportsStructuredQuestions: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export interface DshAdapterV2Options {
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: DshSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly launch: DshRuntimeLaunch;
  readonly selfInvocation: SelfInvocation;
  readonly version?: string | null | (() => Effect.Effect<string | null>);
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
  readonly makeRuntime?: (
    input: AcpAdapterV2RuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
  >;
}

function resolveDshAdapterVersion(
  version: DshAdapterV2Options["version"],
): Effect.Effect<string | null> {
  return typeof version === "function" ? version() : Effect.succeed(version ?? null);
}

export function makeDshAcpAdapterFlavor(
  options: DshAdapterV2Options,
  services: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly homeDirectory: string;
  },
): AcpAdapterV2Flavor {
  return {
    driver: DSH_DRIVER_KIND,
    runtimeHarness: "DeepSeek Harness",
    capabilities: DshProviderCapabilitiesV2,
    customModels: readCustomModelEntries(options.settings.customModels).map((entry) => entry.slug),
    resolveModelId: (selection) => resolveDshModelValue(selection.model),
    rewriteUserText: (text, turnInput) =>
      hasCursorSkillMention(text)
        ? discoverDshSkills(
            turnInput.runtimePolicy.cwd ?? process.cwd(),
            options.environment,
            services.homeDirectory,
          ).pipe(
            Effect.map((skills) =>
              rewriteCursorSkillMentions(
                text,
                new Set(
                  skills
                    .filter((skill) => skill.userInvocable !== false)
                    .map((skill) => skill.name),
                ),
              ),
            ),
            Effect.provideService(FileSystem.FileSystem, services.fileSystem),
            Effect.provideService(Path.Path, services.path),
            Effect.orElseSucceed(() => text),
          )
        : Effect.succeed(text),
    extractElicitationForm: extractDshElicitationForm,
    extractSubagentUpdate: extractDshSubagentUpdate,
    supportsCompaction: true,
    subagentsIdleOnTurnCompletion: true,
    resolveConfigOptionValue: ({ option, value }) =>
      Effect.sync(() => (option.id === DSH_PERMISSION_PRESET_CONFIG_OPTION_ID ? undefined : value)),
    enforceConfigPolicy: Effect.fn("DshAdapterV2.enforceConfigPolicy")(function* ({
      runtime,
      configOptions,
      requested,
      policy,
    }) {
      const version = yield* resolveDshAdapterVersion(options.version);
      const requestedSelection = requested.find(
        (selection) => selection.id === DSH_PERMISSION_PRESET_CONFIG_OPTION_ID,
      );
      const ceiling = dshPermissionMode(policy);
      const ceilingRank = dshPermissionPresetRank(ceiling)!;
      const requestedRank =
        requestedSelection === undefined
          ? undefined
          : dshPermissionPresetRank(requestedSelection.value);
      if (requestedSelection !== undefined && requestedRank === undefined) {
        return yield* EffectAcpErrors.AcpRequestError.invalidParams(
          `DeepSeek Harness permission preset "${String(requestedSelection.value)}" is not supported by Cox policy enforcement.`,
        );
      }
      const restrictionRequested =
        ceiling !== "danger-full-access" || requestedSelection !== undefined;
      const cannotVerify = (detail: string) =>
        EffectAcpErrors.AcpRequestError.invalidParams(
          `${detail}; Cox cannot verify the required permission policy.`,
        );
      if (!dshSupportsPermissionPresetConfigOption(version)) {
        if (!restrictionRequested) return;
        return yield* cannotVerify(
          `DeepSeek Harness version ${version ?? "unknown"} does not support the permission_preset config option`,
        );
      }
      const readPermissionOption = (configOptionsValue: ReadonlyArray<unknown> | undefined) => {
        const option = configOptionsValue?.find(
          (
            candidate,
          ): candidate is {
            readonly id: string;
            readonly type: string;
            readonly currentValue?: unknown;
            readonly options?: unknown;
          } =>
            typeof candidate === "object" &&
            candidate !== null &&
            "id" in candidate &&
            candidate.id === DSH_PERMISSION_PRESET_CONFIG_OPTION_ID &&
            "type" in candidate &&
            candidate.type === "select",
        );
        if (option?.type !== "select" || !Array.isArray(option.options)) return undefined;
        const values: Array<string> = [];
        for (const entry of option.options) {
          if (typeof entry !== "object" || entry === null) return undefined;
          if ("value" in entry) {
            if (typeof entry.value !== "string") return undefined;
            values.push(entry.value);
            continue;
          }
          if (!("options" in entry) || !Array.isArray(entry.options)) return undefined;
          for (const choice of entry.options) {
            if (typeof choice !== "object" || choice === null || typeof choice.value !== "string")
              return undefined;
            values.push(choice.value);
          }
        }
        if (values.length === 0) return undefined;
        return { currentValue: option.currentValue, offered: values };
      };
      const parsedOption = readPermissionOption(configOptions);
      if (parsedOption === undefined) {
        if (!restrictionRequested) return;
        return yield* cannotVerify(
          `DeepSeek Harness did not advertise a valid ${DSH_PERMISSION_PRESET_CONFIG_OPTION_ID} select option`,
        );
      }
      const option = parsedOption;
      const offered = option.offered;
      const target: DshPermissionPreset =
        requestedRank !== undefined && requestedRank <= ceilingRank
          ? (requestedSelection!.value as DshPermissionPreset)
          : ceiling;
      const targetRank = dshPermissionPresetRank(target)!;
      const currentRank = dshPermissionPresetRank(option.currentValue);
      const currentOffered =
        typeof option.currentValue === "string" && offered.includes(option.currentValue);
      if (!offered.includes(target)) {
        if (requestedRank !== undefined && requestedRank <= ceilingRank) {
          return yield* EffectAcpErrors.AcpRequestError.invalidParams(
            `DeepSeek Harness does not offer the required permission preset "${target}".`,
          );
        }
        if (currentRank === undefined || !currentOffered || currentRank > targetRank) {
          return yield* EffectAcpErrors.AcpRequestError.invalidParams(
            `DeepSeek Harness permission preset "${String(option.currentValue)}" is not a verified offered preset within Cox policy ceiling "${target}" and the safe preset is unavailable.`,
          );
        }
        return;
      }
      const shouldApply =
        requestedSelection !== undefined
          ? option.currentValue !== target
          : currentRank === undefined || !currentOffered || currentRank > targetRank;
      if (!shouldApply) return;
      const response = yield* runtime.setConfigOption(
        DSH_PERMISSION_PRESET_CONFIG_OPTION_ID,
        target,
      );
      const effectiveOption = readPermissionOption(response.configOptions);
      const effective = effectiveOption?.currentValue;
      const effectiveRank = dshPermissionPresetRank(effective);
      if (
        effectiveOption === undefined ||
        effectiveRank === undefined ||
        !effectiveOption.offered.includes(String(effective)) ||
        effectiveRank > targetRank ||
        (requestedSelection !== undefined && effective !== target)
      ) {
        return yield* EffectAcpErrors.AcpRequestError.internalError(
          `DeepSeek Harness did not apply the required permission preset "${target}" (effective "${String(effective)}").`,
        );
      }
    }),
    acceptsSessionUpdate: (notification) =>
      notification.update.sessionUpdate === "session_info_update"
        ? resolveDshAdapterVersion(options.version).pipe(
            Effect.map((version) => dshSupportsSessionInfoUpdate(version)),
          )
        : Effect.succeed(true),
    steerActiveTurn: ({ runtime, sessionId, text }) =>
      runtime
        .request(DSH_STEERING_METHOD, { sessionId, prompt: [{ type: "text", text }] })
        .pipe(Effect.map(dshSteeringInjected)),
    registerExtensions: ({ runtime, captureProposedPlan }) =>
      runtime.handleSessionUpdate(({ update }) => {
        if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
          return Effect.void;
        }
        const planMarkdown = dshProposedPlanMarkdown(update);
        return planMarkdown === undefined ? Effect.void : captureProposedPlan({ planMarkdown });
      }),
    makeRuntime:
      options.makeRuntime ??
      (({ runtimePolicy, processEnvironment, ...input }) =>
        makeDshAcpRuntime({
          ...input,
          launch: options.launch,
          environment: {
            ...options.environment,
            ...processEnvironment,
            DSH_PERMISSION_MODE: dshPermissionMode(runtimePolicy),
          },
        })),
  };
}

export const makeDshAdapterV2 = Effect.fn("makeDshAdapterV2")(function* (
  options: DshAdapterV2Options,
) {
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeDshAcpAdapterFlavor(options, {
      fileSystem: yield* FileSystem.FileSystem,
      path: yield* Path.Path,
      homeDirectory: options.environment.HOME || (yield* HostProcess.HomeDirectory),
    }),
    selfInvocation: options.selfInvocation,
    environment: options.environment,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
});

export type DshAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const DshAdapterV2Driver: ProviderAdapterDriver<DshSettings, DshAdapterV2DriverEnv> = {
  driverKind: DSH_DRIVER_KIND,
  configSchema: DshSettings,
  defaultConfig: (): DshSettings => DEFAULT_DSH_SETTINGS,
  create: Effect.fn("DshAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<DshSettings>) {
      const host = yield* ProviderHost.ProviderHost;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      return yield* makeDshAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(
          input.environment,
          yield* HostProcess.Environment,
        ),
        launch: withDshModelServicePatch(
          dshRuntimeLaunch({
            baseDir: host.paths.baseDir,
            platform: yield* HostProcess.Platform,
            join: (...segments) => path.join(...segments),
          }),
          input.config,
        ),
        selfInvocation,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: DSH_DRIVER_KIND,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: DSH_DRIVER_KIND,
              instanceId: input.instanceId,
              detail: "Failed to create the DeepSeek Harness ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
};
