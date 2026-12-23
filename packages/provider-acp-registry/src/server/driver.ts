import * as Digest from "effect/crypto/Digest";
import {
  officialAcpRegistryIconUrlForAgentId,
  ProviderDriverKind,
  resolveOfficialAcpRegistryIconUrl,
  type AcpRegistryOperationError,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { AcpRegistryAdapterV2Driver, type AcpRegistryAdapterV2DriverEnv } from "./adapter.ts";
import { makeAcpRegistryTextGeneration } from "./textGeneration.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { providerModelsFromSettings } from "@t3tools/provider-core/server/snapshotProbe";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  type AcpRegistryAvailableCommands,
  type AcpRegistryConfigurationProbe,
  type AcpRegistryConfigurationProbeResult,
  type AcpRegistryLiveConfiguration,
  deleteAcpRegistrySession,
  disableAcpRegistryProvider,
  listAcpRegistrySessions,
  listAcpRegistryProviders,
  logoutAcpRegistry,
  probeAcpRegistryConfiguration,
  setAcpRegistryProvider,
} from "./probe.ts";
import { makeAcpRegistrySessionPages } from "./sessionPages.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistryAuth from "./auth.ts";
import * as AcpRegistryAuthenticationState from "./authenticationState.ts";

const DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
// Cache only successful authenticated probes so sign-in changes remain visible.
const PROBE_SUCCESS_TTL_MS = 15 * 60 * 1_000;
const PROBE_PROVISIONAL_TTL_MS = 30 * 1_000;
const PROBE_PROVISIONAL_MAX_TTL_MS = 5 * 60 * 1_000;
const REGISTRY_REFRESH_FAILURE_BACKOFF_MS = 60 * 1_000;

function hasProvisionalCatalog(provider: ServerProvider): boolean {
  return provider.models.filter((model) => !model.isCustom).length <= 1;
}

export function acpRegistryProbeTtlMs(provider: ServerProvider, provisionalProbes = 0): number {
  if (!hasProvisionalCatalog(provider)) return PROBE_SUCCESS_TTL_MS;
  const streak = Math.max(1, provisionalProbes);
  return Math.min(
    PROBE_PROVISIONAL_TTL_MS * 2 ** Math.min(streak - 1, 10),
    PROBE_PROVISIONAL_MAX_TTL_MS,
  );
}

interface AcpRegistryEnrichmentCache {
  readonly generation: number;
  readonly entry: {
    readonly provider: ServerProvider;
    readonly probeStartLiveRevision?: number;
    readonly launchIdentity?: string;
    readonly expiresAt: number;
    readonly provisionalProbes?: number;
  } | null;
}

const builtInModels = (provider: ServerProvider) =>
  provider.models.filter((model) => !model.isCustom);
const isAuthoritativeCatalog = (models: ReadonlyArray<ServerProviderModel>, fromSelect: boolean) =>
  models.length > 1 || (models.length === 1 && fromSelect);

export function isAcpRegistryCacheValid(
  entry: NonNullable<AcpRegistryEnrichmentCache["entry"]>,
  version: string | null,
  local: boolean,
  now: number,
  launchIdentity?: string,
): boolean {
  return (
    entry.expiresAt > now &&
    ((local && version === null) || entry.provider.version === version) &&
    (launchIdentity === undefined || entry.launchIdentity === launchIdentity)
  );
}

export function updateAcpRegistryEnrichmentCache(input: {
  readonly cache: AcpRegistryEnrichmentCache;
  readonly configuration: AcpRegistryLiveConfiguration;
  readonly customModels: ReadonlyArray<string>;
  readonly now: number;
}): AcpRegistryEnrichmentCache {
  const { cache, configuration, customModels, now } = input;
  const { entry } = cache;
  if (entry === null) {
    return configuration.models.length === 0
      ? cache
      : { ...cache, generation: cache.generation + 1 };
  }
  const provider = applyAcpRegistryLiveConfiguration(
    entry.provider,
    configuration,
    customModels,
    entry.provider.models,
  );
  if (Equal.equals(provider, entry.provider)) return cache;
  const catalogChanged = !Equal.equals(
    builtInModels(entry.provider).map(({ slug }) => slug),
    builtInModels(provider).map(({ slug }) => slug),
  );
  const provisionalProbes = hasProvisionalCatalog(provider) ? (entry.provisionalProbes ?? 0) : 0;
  return {
    generation: cache.generation + Number(catalogChanged),
    entry: {
      ...entry,
      provider,
      provisionalProbes,
      expiresAt: catalogChanged
        ? now + acpRegistryProbeTtlMs(provider, provisionalProbes)
        : entry.expiresAt,
    },
  };
}

const EMPTY_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

function modelsFromDiscovery(
  discovery: AcpRegistryLiveConfiguration | undefined,
  customModels: ReadonlyArray<string>,
  previousModels: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  const discovered = discovery?.models ?? [];
  const capabilities =
    discovery === undefined || discovery.configOptions.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors: discovery.configOptions });
  const scopedIds = new Set(discovery?.modelOptionIds);
  const shared = (discovery?.configOptions ?? []).filter(({ id }) => !scopedIds.has(id));
  const sharedIds = new Set(shared.map(({ id }) => id));
  const builtInModels: ReadonlyArray<ServerProviderModel> =
    discovered.length === 0
      ? [
          {
            slug: "default",
            name: "Default",
            isCustom: false,
            isDefault: true,
            capabilities,
          },
        ]
      : discovered.map((model) => {
          const isCurrent = model.id === discovery?.currentModelId;
          const previous = previousModels.find(
            ({ slug, isCustom }) => slug === model.id && !isCustom,
          );
          const own = (previous?.capabilities?.optionDescriptors ?? []).filter(
            ({ id }) => !sharedIds.has(id),
          );
          return {
            slug: model.id,
            name: model.name,
            isCustom: false,
            ...(isCurrent ? { isDefault: true } : {}),
            capabilities: isCurrent
              ? capabilities
              : createModelCapabilities({ optionDescriptors: [...shared, ...own] }),
          };
        });
  return providerModelsFromSettings(builtInModels, customModels, capabilities);
}

function withAudioInput(
  models: ReadonlyArray<ServerProviderModel>,
  supported: boolean,
): ReadonlyArray<ServerProviderModel> {
  if (models.every((model) => (model.supportsAudioInput === true) === supported)) return models;
  return models.map(({ supportsAudioInput: _previous, ...model }) =>
    supported ? { ...model, supportsAudioInput: true } : model,
  );
}

function acpRegistrySnapshotReadiness(
  inspection:
    | AcpRegistrySupport.AcpRegistryInspection
    | { readonly status: "failed"; readonly message: string },
): Pick<ServerProvider, "installed" | "version" | "status" | "message"> {
  switch (inspection.status) {
    case "ready":
      return { installed: true, version: inspection.version, status: "ready" };
    case "unconfigured":
      return {
        installed: false,
        version: null,
        status: "warning",
        message:
          "Select an ACP Registry agent or configure a local ACP executable before starting a thread.",
      };
    case "not_found":
      return {
        installed: false,
        version: null,
        status: "error",
        message: `ACP Registry does not contain agent '${inspection.agentId}'.`,
      };
    case "unsupported":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message: `ACP Registry agent '${inspection.agentId}' has no compatible distribution for this environment.`,
      };
    case "missing_runner":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message:
          inspection.distribution === "local"
            ? "Local ACP executable is not available on this environment's PATH."
            : `ACP executable '${inspection.runner}' is not available on this environment's PATH.`,
      };
    case "unprepared":
      return {
        installed: false,
        version: inspection.version,
        status: "warning",
        message: `ACP Registry agent '${inspection.agentId}' has not been prepared on this environment.`,
      };
    case "failed":
      return {
        installed: false,
        version: null,
        status: "error",
        message: inspection.message,
      };
  }
}

interface SnapshotIdentity {
  readonly instanceId: ProviderInstance["instanceId"];
  readonly displayName: string | undefined;
  readonly accentColor: string | undefined;
  readonly continuationKey: string;
}

function baseSnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly installed: boolean;
    readonly version: string | null;
    readonly status: ServerProvider["status"];
    readonly auth: ServerProvider["auth"];
    readonly documentationUrl?: string;
    readonly message?: string;
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const iconUrl =
    input.settings.source === "local"
      ? null
      : (resolveOfficialAcpRegistryIconUrl(input.probe?.probe.icon) ??
        officialAcpRegistryIconUrlForAgentId(input.settings.agentId));
  const ownOptions = new Map(
    input.probe?.modelConfigurations?.flatMap((configuration) => {
      if (configuration.currentModelId === null) return [];
      const modelIds = new Set(configuration.modelOptionIds);
      return [
        [
          configuration.currentModelId,
          configuration.configOptions.filter((option) => modelIds.has(option.id)),
        ] as const,
      ];
    }),
  );
  const models = modelsFromDiscovery(input.probe?.probe, input.settings.customModels).map(
    (model) => {
      const options = ownOptions.get(model.slug);
      if (model.isCustom || model.isDefault || !options?.length) return model;
      const shared = model.capabilities?.optionDescriptors ?? [];
      return {
        ...model,
        capabilities: createModelCapabilities({ optionDescriptors: [...shared, ...options] }),
      };
    },
  );
  return {
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    continuation: { groupKey: input.continuationKey },
    enabled: input.settings.enabled,
    installed: input.installed,
    version: input.version,
    status: input.settings.enabled ? input.status : "disabled",
    auth: { ...input.auth, canLogout: input.auth.canLogout ?? false },
    checkedAt: input.checkedAt,
    setup: {
      canInstall: false,
      ...(input.documentationUrl ? { documentationUrl: input.documentationUrl } : {}),
      canAuthenticate:
        input.installed &&
        (input.probe
          ? input.probe.probe.authMethods.length > 0
          : input.settings.source === "local"
            ? (input.probeError?.authMethods?.length ?? 0) > 0
            : input.settings.agentId.length > 0),
    },
    ...(input.message ? { message: input.message } : {}),
    models: withAudioInput(models, input.probe?.supportsAudioInput === true),
    ...(input.probe === undefined
      ? {}
      : {
          nativeSessions: {
            canList: input.probe.probe.sessionManagement.canList,
            canLoad: input.probe.probe.sessionManagement.canLoad,
            canResume: input.probe.probe.sessionManagement.canResume,
            canDelete: input.probe.probe.sessionManagement.canDelete,
          },
          configurableProviders: input.probe.probe.sessionManagement.canConfigureProviders,
        }),
    slashCommands: input.probe?.slashCommands ?? [],
    skills: input.probe?.skills ?? [],
  };
}

export function applyAcpRegistryAvailableCommands(
  provider: ServerProvider,
  commands: Option.Option<AcpRegistryAvailableCommands>,
): ServerProvider {
  return Option.match(commands, {
    onNone: () => provider,
    onSome: ({ slashCommands, skills }) => ({ ...provider, slashCommands, skills }),
  });
}

function withAcpRegistryDefaultModel(
  models: ReadonlyArray<ServerProviderModel>,
  currentModelId: string | null,
): ReadonlyArray<ServerProviderModel> {
  if (currentModelId === null) return models;
  let changed = false;
  const next = models.map((model) => {
    if (model.isCustom) return model;
    const isDefault = model.slug === currentModelId;
    if ((model.isDefault ?? false) === isDefault) return model;
    changed = true;
    const { isDefault: _previous, ...rest } = model;
    return isDefault ? { ...rest, isDefault: true } : rest;
  });
  return changed ? next : models;
}

export function applyAcpRegistryLiveConfiguration(
  provider: ServerProvider,
  configuration: AcpRegistryLiveConfiguration,
  customModels: ReadonlyArray<string>,
  previousModels: ReadonlyArray<ServerProviderModel> = provider.models,
): ServerProvider {
  const { message: _staleProbeMessage, ...snapshot } = provider;
  const discoveredModels = provider.models.filter((model) => !model.isCustom);
  const discovery =
    configuration.models.length > 0
      ? configuration
      : {
          ...configuration,
          models: discoveredModels.map((model) => ({
            id: model.slug,
            name: model.name,
            description: null,
          })),
          currentModelId: discoveredModels.some(({ slug }) => slug === configuration.currentModelId)
            ? configuration.currentModelId
            : (discoveredModels.find((model) => model.isDefault)?.slug ?? null),
        };
  return {
    ...snapshot,
    status: provider.enabled ? "ready" : provider.status,
    models: withAudioInput(
      configuration.models.length === 0 && configuration.configOptions.length === 0
        ? provider.models.map((model) =>
            model.isCustom ||
            discovery.currentModelId === null ||
            (model.isDefault === true) === (model.slug === discovery.currentModelId)
              ? model
              : { ...model, isDefault: model.slug === discovery.currentModelId },
          )
        : modelsFromDiscovery(discovery, customModels, previousModels),
      configuration.supportsAudioInput === true,
    ),
  };
}

function applyAcpRegistryUrlAuthAction(
  provider: ServerProvider,
  action: Option.Option<NonNullable<ServerProvider["auth"]["action"]>>,
): ServerProvider {
  const { action: _previousAction, ...auth } = provider.auth;
  return {
    ...provider,
    auth: Option.match(action, {
      onNone: () => auth,
      onSome: (nextAction) => ({ ...auth, action: nextAction }),
    }),
  };
}

const buildInitialAcpRegistrySnapshot = Effect.fn("AcpRegistryDriver.buildInitialSnapshot")(
  function* (input: SnapshotIdentity & { readonly settings: AcpRegistrySettings }) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return baseSnapshot({
      ...input,
      checkedAt,
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: input.settings.enabled
        ? "Checking ACP Registry agent readiness..."
        : "ACP Registry is disabled in Cox settings.",
    });
  },
);

export function buildCheckedAcpRegistrySnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly inspection:
      | AcpRegistrySupport.AcpRegistryInspection
      | { readonly status: "failed"; readonly message: string };
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const readiness = acpRegistrySnapshotReadiness(input.inspection);
  const probeFailed = input.probeError !== undefined;
  const advertisedAuthMethod =
    input.probeError?.reason === "authentication_failed"
      ? (input.probeError.authMethods?.find(
          (method) => method.id === input.settings.authMethodId,
        ) ?? input.probeError.authMethods?.[0])
      : undefined;
  const authenticationMessage = advertisedAuthMethod
    ? advertisedAuthMethod.type === "terminal" && advertisedAuthMethod.command
      ? `Sign in in provider settings using "${advertisedAuthMethod.name}". The login terminal runs on this environment.`
      : advertisedAuthMethod.type === "env_var" &&
          (advertisedAuthMethod.envVarNames?.length ?? 0) > 0
        ? `Set ${advertisedAuthMethod.envVarNames!.join(", ")} under this instance's environment variables in provider settings. Cox will detect it on the next provider refresh.`
        : `Sign in in provider settings using "${advertisedAuthMethod.name}".`
    : undefined;
  return baseSnapshot({
    ...input,
    ...(input.inspection.status === "ready" && input.inspection.documentationUrl
      ? { documentationUrl: input.inspection.documentationUrl }
      : {}),
    installed: readiness.installed,
    version: readiness.version,
    // Failed discovery is a warning: an installed agent may still run real turns.
    status: probeFailed ? "warning" : readiness.status,
    auth: input.probe
      ? {
          // Discovery sessions and an empty auth-method list do not prove sign-in.
          status: "unknown",
          canLogout: input.probe.probe.sessionManagement.canLogout,
        }
      : input.probeError?.reason === "authentication_failed"
        ? {
            status: "unauthenticated",
            ...(advertisedAuthMethod
              ? { type: advertisedAuthMethod.type, label: advertisedAuthMethod.name }
              : {}),
            ...(input.probeError.authAction === undefined
              ? {}
              : { action: input.probeError.authAction }),
          }
        : { status: "unknown" },
    ...(input.probeError
      ? { message: authenticationMessage ?? input.probeError.message }
      : readiness.message
        ? { message: readiness.message }
        : {}),
  });
}

export const checkAcpRegistryProviderStatus = Effect.fn("AcpRegistryDriver.checkProviderStatus")(
  function* <Requirements>(
    input: SnapshotIdentity & {
      readonly settings: AcpRegistrySettings;
      readonly cwd: string;
      readonly environment: NodeJS.ProcessEnv;
    },
    probeConfiguration: AcpRegistryConfigurationProbe<Requirements>,
  ): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog | Requirements> {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (!input.settings.enabled) {
      return yield* buildInitialAcpRegistrySnapshot(input);
    }
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
    if (Result.isFailure(inspected)) {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        },
      });
    }
    if (inspected.success.status !== "ready") {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: inspected.success,
      });
    }
    const probed = yield* Effect.result(
      probeConfiguration({
        instanceId: input.instanceId,
        settings: input.settings,
        cwd: input.cwd,
        environment: input.environment,
      }),
    );
    return Result.isFailure(probed)
      ? buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probeError: probed.failure,
        })
      : buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probe: probed.success,
        });
  },
);

export const checkAcpRegistryProviderReadiness = Effect.fn(
  "AcpRegistryDriver.checkProviderReadiness",
)(function* (
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly environment: NodeJS.ProcessEnv;
  },
): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!input.settings.enabled) {
    return yield* buildInitialAcpRegistrySnapshot(input);
  }
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
  const snapshot = buildCheckedAcpRegistrySnapshot({
    ...input,
    checkedAt,
    inspection: Result.isFailure(inspected)
      ? {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        }
      : inspected.success,
  });
  return inspected._tag === "Success" && inspected.success.status === "ready"
    ? {
        ...snapshot,
        message: "Checking ACP authentication, models, and commands in the background...",
      }
    : snapshot;
});

export type AcpRegistryDriverEnv =
  | AcpRegistryAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | Digest.Digest;

export const AcpRegistryDriver: ProviderDriver<AcpRegistrySettings, AcpRegistryDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "ACP Registry",
    snapshotOmitsDisplayName: true,
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: AcpRegistrySettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("AcpRegistryDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const runtimeCoordinator = yield* Effect.serviceOption(
      AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
    );
    if (Option.isSome(runtimeCoordinator)) {
      yield* runtimeCoordinator.value.clearAvailableCommands(instanceId);
      yield* runtimeCoordinator.value.clearLiveConfiguration(instanceId);
      yield* Effect.addFinalizer(() =>
        runtimeCoordinator.value
          .clearAvailableCommands(instanceId)
          .pipe(Effect.andThen(runtimeCoordinator.value.clearLiveConfiguration(instanceId))),
      );
    }
    const crypto = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hostEnvironment = yield* HostProcess.Environment;
    const host = yield* ProviderHost.ProviderHost;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const identity = {
      instanceId,
      displayName,
      accentColor,
      continuationKey: continuationIdentity.continuationKey,
    };
    const effectiveConfig = { ...config, enabled } satisfies AcpRegistrySettings;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      hostEnvironment,
    );
    const orchestrationAdapter = yield* AcpRegistryAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build ACP Registry orchestration adapter.",
            cause,
          }),
      ),
    );
    const readinessInput = {
      ...identity,
      settings: effectiveConfig,
      environment: processEnvironment,
    };
    const confirmedAuthentication =
      yield* AcpRegistryAuthenticationState.makeAcpRegistryAuthenticationState({
        cacheDir: host.paths.providerStatusCacheDir,
        instanceId,
        settings: effectiveConfig,
        environment,
        processEnvironment,
      });
    const learnedModels = yield* Ref.make<ReadonlyArray<ServerProviderModel>>([]);
    const applyLiveConfiguration = (
      provider: ServerProvider,
      configuration: AcpRegistryLiveConfiguration,
    ) =>
      Ref.modify(learnedModels, (learned) => {
        const next = applyAcpRegistryLiveConfiguration(
          provider,
          configuration,
          effectiveConfig.customModels,
          learned.length > 0 ? learned : provider.models,
        );
        return [next, next.models === provider.models ? learned : next.models];
      });
    const lastObservedLiveRevision = yield* Ref.make(0);
    const lastAcceptedCatalog = yield* Ref.make<ReadonlyArray<ServerProviderModel> | null>(null);
    // The model a live session reported as current, kept after a fresh probe clears that session's
    // configuration: the probe runs in the server's directory, which may not choose the same model.
    const lastLiveModelId = yield* Ref.make<string | null>(null);
    const forgetAcceptedCatalog = Ref.set(lastAcceptedCatalog, null).pipe(
      Effect.andThen(Ref.set(lastLiveModelId, null)),
    );
    const enrichmentCache = yield* Ref.make<AcpRegistryEnrichmentCache>({
      generation: 0,
      entry: null,
    });
    const observeLiveRevision = (revision: number) =>
      Ref.update(lastObservedLiveRevision, (current) => Math.max(current, revision));
    const withLiveRuntimeState = Effect.fn("AcpRegistryDriver.withLiveRuntimeState")(function* (
      input: ServerProvider,
    ) {
      if (input.auth.status === "unauthenticated") {
        yield* confirmedAuthentication.set(false);
        yield* forgetAcceptedCatalog;
      }
      const cached = (yield* Ref.get(enrichmentCache)).entry;
      const accepted = yield* Ref.get(lastAcceptedCatalog);
      const models =
        accepted !== null &&
        input.enabled &&
        input.installed &&
        input.auth.status !== "unauthenticated" &&
        builtInModels(input).every(({ slug }) => slug === "default")
          ? withAudioInput(
              [...accepted, ...input.models.filter((model) => model.isCustom)],
              (cached?.provider.models ?? accepted)[0]?.supportsAudioInput === true,
            )
          : input.models;
      const provider = {
        ...input,
        models,
        auth:
          input.enabled &&
          input.installed &&
          input.auth.status === "unknown" &&
          (yield* confirmedAuthentication.get)
            ? { ...input.auth, status: "authenticated" as const }
            : input.auth,
      };
      if (Option.isNone(runtimeCoordinator)) return provider;
      const coordinator = runtimeCoordinator.value;
      const { commands, live, authAction } = yield* Effect.all({
        commands: coordinator.getAvailableCommands(instanceId),
        live: coordinator.getLiveConfigurationWithRevision(instanceId),
        authAction: coordinator.getUrlAuthAction(instanceId),
      });
      yield* observeLiveRevision(live.revision);
      const withCommands = applyAcpRegistryAvailableCommands(provider, commands);
      const base = yield* Ref.get(lastLiveModelId).pipe(
        Effect.map((modelId) =>
          modelId !== null &&
          withCommands.models.some((model) => !model.isCustom && model.slug === modelId)
            ? { ...withCommands, models: withAcpRegistryDefaultModel(withCommands.models, modelId) }
            : withCommands,
        ),
      );
      const withConfiguration = Option.isSome(live.configuration)
        ? yield* applyLiveConfiguration(
            base,
            cached?.probeStartLiveRevision === live.revision
              ? {
                  ...live.configuration.value,
                  supportsAudioInput: cached.provider.models[0]?.supportsAudioInput === true,
                }
              : live.configuration.value,
          )
        : base;
      return applyAcpRegistryUrlAuthAction(withConfiguration, authAction);
    });
    const checkProvider = checkAcpRegistryProviderReadiness(readinessInput).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.flatMap(withLiveRuntimeState),
    );
    const hasRegistryAgent =
      effectiveConfig.enabled &&
      effectiveConfig.source !== "local" &&
      effectiveConfig.agentId.trim().length > 0;
    const refreshIndex = catalog
      .refreshIndex({
        maxAgeMs: PROBE_SUCCESS_TTL_MS,
        failureBackoffMs: REGISTRY_REFRESH_FAILURE_BACKOFF_MS,
      })
      .pipe(Effect.orElseSucceed(() => false));
    const liveSnapshotSemaphore = yield* Semaphore.make(1);
    const invalidateEnrichmentCache = Ref.update(enrichmentCache, (current) => ({
      generation: current.generation + 1,
      entry: null,
    }));
    const clearLiveState = (
      Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value
            .clearLiveConfiguration(instanceId)
            .pipe(Effect.andThen(runtimeCoordinator.value.clearAvailableCommands(instanceId)))
        : Effect.void
    ).pipe(Effect.andThen(Ref.set(learnedModels, [])), Effect.andThen(forgetAcceptedCatalog));
    const enrichProviderCached = Effect.fn("AcpRegistryDriver.enrichProviderCached")(function* (
      baseSnapshot: ServerProvider,
    ) {
      if (hasRegistryAgent) yield* refreshIndex;
      const inspection = hasRegistryAgent
        ? yield* catalog.inspect(effectiveConfig, processEnvironment).pipe(Effect.option)
        : Option.none();
      const ready =
        Option.isSome(inspection) && inspection.value.status === "ready"
          ? inspection.value
          : undefined;
      const version = ready?.version ?? baseSnapshot.version;
      const launchIdentity = ready?.launchIdentity;
      const cache = yield* Ref.get(enrichmentCache);
      const cached = cache.entry;
      const now = yield* Clock.currentTimeMillis;
      if (
        cached !== null &&
        isAcpRegistryCacheValid(
          cached,
          version,
          effectiveConfig.source === "local",
          now,
          launchIdentity,
        )
      ) {
        return {
          provider: { ...cached.provider, checkedAt: baseSnapshot.checkedAt },
          generation: cache.generation,
          probe: null,
        };
      }
      const revision = Option.isSome(runtimeCoordinator)
        ? (yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(instanceId)).revision
        : 0;
      const runtimeChanged =
        (cached !== null &&
          (cached.provider.version !== version ||
            (launchIdentity !== undefined && cached.launchIdentity !== launchIdentity))) ||
        (version !== null && baseSnapshot.version !== null && version !== baseSnapshot.version);
      const fromSelect = yield* Ref.make(false);
      const provider = yield* checkAcpRegistryProviderStatus(
        { ...readinessInput, cwd: host.paths.cwd },
        (probeInput) =>
          probeAcpRegistryConfiguration(probeInput).pipe(
            Effect.tap((result) => Ref.set(fromSelect, result.modelsFromModelSelect === true)),
          ),
      ).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
      );
      if (provider.status === "ready") {
        const sameRuntime = !runtimeChanged && cached?.provider.version === provider.version;
        const provisionalProbes = hasProvisionalCatalog(provider)
          ? (sameRuntime ? (cached?.provisionalProbes ?? 0) : 0) + 1
          : 0;
        const expiresAt =
          (yield* Clock.currentTimeMillis) + acpRegistryProbeTtlMs(provider, provisionalProbes);
        yield* Ref.update(enrichmentCache, (current) =>
          current.generation === cache.generation
            ? {
                ...current,
                entry: {
                  provider,
                  expiresAt,
                  probeStartLiveRevision: revision,
                  provisionalProbes,
                  ...(launchIdentity === undefined ? {} : { launchIdentity }),
                },
              }
            : current,
        );
      }
      return {
        provider,
        generation: cache.generation,
        probe: { runtimeChanged, revision, fromSelect: yield* Ref.get(fromSelect) },
      };
    });
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<AcpRegistrySettings>
    >({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: () => checkProvider,
      checkProvider,
      enrichSnapshot: Effect.fn("enrichSnapshot")(function* ({
        snapshot,
        getSnapshot,
        publishSnapshot,
      }) {
        let target = snapshot;
        if (!target.installed) {
          if (!hasRegistryAgent) return;
          const refreshed = Option.isSome(runtimeCoordinator)
            ? yield* runtimeCoordinator.value.runBackgroundProbe(
                effectiveConfig.agentId,
                refreshIndex,
              )
            : yield* refreshIndex.pipe(Effect.asSome);
          if (Option.isNone(refreshed)) return;
          target = yield* checkProvider;
          if (target.installed || refreshed.value)
            yield* liveSnapshotSemaphore.withPermit(publishSnapshot(target));
          if (!target.installed) return;
        }
        const enrichment = enrichProviderCached(target);
        const publishEnrichment = (
          Option.isSome(runtimeCoordinator)
            ? runtimeCoordinator.value.runBackgroundProbe(
                effectiveConfig.source === "local"
                  ? `local:${instanceId}`
                  : effectiveConfig.agentId,
                enrichment,
              )
            : enrichment.pipe(Effect.asSome)
        ).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: ({ provider, generation, probe }) =>
                liveSnapshotSemaphore.withPermit(
                  Effect.gen(function* () {
                    if ((yield* Ref.get(enrichmentCache)).generation !== generation) return;
                    if (probe !== null && provider.status === "ready") {
                      const models = builtInModels(provider);
                      const authoritative = isAuthoritativeCatalog(models, probe.fromSelect);
                      if (probe.runtimeChanged || authoritative) {
                        const live = Option.isSome(runtimeCoordinator)
                          ? yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(
                              instanceId,
                            )
                          : undefined;
                        const cleared =
                          Option.isNone(runtimeCoordinator) ||
                          (yield* runtimeCoordinator.value.clearLiveConfigurationIfRevision(
                            instanceId,
                            probe.revision,
                          ));
                        if (
                          cleared &&
                          live !== undefined &&
                          Option.isSome(live.configuration) &&
                          live.revision === probe.revision
                        ) {
                          yield* Ref.set(lastLiveModelId, live.configuration.value.currentModelId);
                        }
                        if (cleared) {
                          if (probe.runtimeChanged) {
                            yield* Ref.set(learnedModels, []);
                            yield* forgetAcceptedCatalog;
                            if (Option.isSome(runtimeCoordinator))
                              yield* runtimeCoordinator.value.clearAvailableCommands(instanceId);
                          }
                          if (authoritative) yield* Ref.set(lastAcceptedCatalog, models);
                        }
                      }
                    }
                    yield* publishSnapshot(yield* withLiveRuntimeState(provider));
                  }),
                ),
            }),
          ),
        );
        if (Option.isNone(runtimeCoordinator)) return yield* publishEnrichment;

        const publishLiveCommands = runtimeCoordinator.value.watchAvailableCommands(
          instanceId,
          () =>
            liveSnapshotSemaphore.withPermit(
              Effect.gen(function* () {
                // A runtime change can clear the advertised commands while this update waits.
                const commands = yield* runtimeCoordinator.value.getAvailableCommands(instanceId);
                if (Option.isNone(commands)) return;
                const current = yield* getSnapshot;
                yield* publishSnapshot(applyAcpRegistryAvailableCommands(current, commands));
              }),
            ),
        );
        const publishLiveConfiguration = Ref.get(lastObservedLiveRevision).pipe(
          Effect.flatMap((afterRevision) =>
            runtimeCoordinator.value.watchLiveConfiguration(
              instanceId,
              (configuration, revision) =>
                liveSnapshotSemaphore.withPermit(
                  Effect.gen(function* () {
                    const live =
                      yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(instanceId);
                    if (live.revision !== revision && Option.isNone(live.configuration)) return;
                    yield* observeLiveRevision(revision);
                    const updated = yield* applyLiveConfiguration(
                      yield* getSnapshot,
                      configuration,
                    );
                    const models = builtInModels(updated);
                    if (
                      configuration.models.length > 0 &&
                      isAuthoritativeCatalog(models, configuration.modelsFromModelSelect === true)
                    ) {
                      yield* Ref.set(lastAcceptedCatalog, models);
                    }
                    const now = yield* Clock.currentTimeMillis;
                    yield* Ref.update(enrichmentCache, (cache) =>
                      updateAcpRegistryEnrichmentCache({
                        cache,
                        configuration,
                        customModels: effectiveConfig.customModels,
                        now,
                      }),
                    );
                    yield* publishSnapshot(updated);
                  }),
                ),
              { afterRevision },
            ),
          ),
        );
        const publishUrlAuthAction = runtimeCoordinator.value.watchUrlAuthAction(
          instanceId,
          (action) =>
            liveSnapshotSemaphore.withPermit(
              getSnapshot.pipe(
                Effect.flatMap((current) =>
                  publishSnapshot(
                    applyAcpRegistryUrlAuthAction(current, Option.fromNullishOr(action)),
                  ),
                ),
              ),
            ),
        );
        yield* Effect.all(
          [publishEnrichment, publishLiveCommands, publishLiveConfiguration, publishUrlAuthAction],
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build the ACP Registry provider snapshot.",
            cause,
          }),
      ),
    );

    const sessionPages = yield* makeAcpRegistrySessionPages.pipe(
      Effect.provideService(SecureRandom.SecureRandom, crypto),
    );
    const provideAcpManagementServices = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        | AcpRegistrySupport.AcpRegistryCatalog
        | ChildProcessSpawner.ChildProcessSpawner
        | SecureRandom.SecureRandom
      >,
    ): Effect.Effect<A, E> => {
      const provided = effect.pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
      );
      return Option.isSome(runtimeCoordinator)
        ? provided.pipe(
            Effect.provideService(
              AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
              runtimeCoordinator.value,
            ),
          )
        : provided;
    };

    const controller = yield* AcpRegistryAuth.makeAcpRegistryAuth({
      instanceId,
      settings: effectiveConfig,
      cwd: host.paths.cwd,
      environment: processEnvironment,
      onChanged: (authenticated) =>
        confirmedAuthentication
          .set(authenticated)
          .pipe(
            Effect.andThen(authenticated ? Effect.void : clearLiveState),
            Effect.andThen(liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache)),
            Effect.andThen(snapshot.refresh),
            Effect.asVoid,
          ),
    }).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, crypto),
    );
    const auth = {
      ...controller,
      invalidate: (controller.invalidate ?? Effect.void).pipe(
        Effect.andThen(confirmedAuthentication.set(false)),
        Effect.andThen(clearLiveState),
        Effect.andThen(liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache)),
        Effect.andThen(snapshot.refresh),
        Effect.asVoid,
      ),
    };

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      auth,
      snapshot: {
        ...snapshot,
        refresh: snapshot.refresh.pipe(Effect.tap(() => controller.refreshMethods ?? Effect.void)),
      },
      invalidateCaches: liveSnapshotSemaphore
        .withPermit(clearLiveState.pipe(Effect.andThen(invalidateEnrichmentCache)))
        .pipe(Effect.andThen(hasRegistryAgent ? catalog.invalidateIndex() : Effect.void)),
      orchestrationAdapter,
      textGeneration: yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings: effectiveConfig,
        environment: processEnvironment,
      }),
      acpSessionManagement: {
        listSessions: (input) =>
          provideAcpManagementServices(
            sessionPages.list(input, (cursor) =>
              listAcpRegistrySessions({
                instanceId,
                settings: effectiveConfig,
                cwd: input.cwd,
                environment: processEnvironment,
                ...(cursor === undefined ? {} : { cursor }),
              }),
            ),
          ),
        deleteSession: ({ cwd, sessionId }) =>
          provideAcpManagementServices(
            deleteAcpRegistrySession({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              sessionId,
            }),
          ).pipe(Effect.tap(() => sessionPages.forgetSession(sessionId))),
        listProviders: (cwd) =>
          provideAcpManagementServices(
            listAcpRegistryProviders({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
            }),
          ),
        setProvider: ({ cwd, providerId, apiType, baseUrl, headers }) =>
          provideAcpManagementServices(
            setAcpRegistryProvider({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              providerId,
              apiType,
              baseUrl,
              ...(headers === undefined ? {} : { headers }),
            }),
          ).pipe(
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                (Option.isSome(runtimeCoordinator)
                  ? runtimeCoordinator.value.clearLiveConfiguration(instanceId)
                  : Effect.void
                ).pipe(
                  Effect.andThen(forgetAcceptedCatalog),
                  Effect.andThen(invalidateEnrichmentCache),
                ),
              ),
            ),
          ),
        disableProvider: ({ cwd, providerId }) =>
          provideAcpManagementServices(
            disableAcpRegistryProvider({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              providerId,
            }),
          ).pipe(
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                (Option.isSome(runtimeCoordinator)
                  ? runtimeCoordinator.value.clearLiveConfiguration(instanceId)
                  : Effect.void
                ).pipe(
                  Effect.andThen(forgetAcceptedCatalog),
                  Effect.andThen(invalidateEnrichmentCache),
                ),
              ),
            ),
          ),
        logout: (cwd) => {
          const logout = logoutAcpRegistry({
            instanceId,
            settings: effectiveConfig,
            cwd,
            environment: processEnvironment,
          }).pipe(
            Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.tap(() => confirmedAuthentication.set(false)),
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                invalidateEnrichmentCache.pipe(Effect.andThen(clearLiveState)),
              ),
            ),
          );
          return Option.isSome(runtimeCoordinator)
            ? logout.pipe(
                Effect.provideService(
                  AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
                  runtimeCoordinator.value,
                ),
              )
            : logout;
        },
      },
    } satisfies ProviderInstance;
  }),
};
