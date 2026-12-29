import {
  defaultInstanceIdForDriver,
  isProviderWorkspaceSnapshotCurrent,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderRuntimeModeLimit,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ChildProcessSpawner } from "effect/process";
import type { ProviderDriverError } from "./Errors.ts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as MutableRef from "effect/MutableRef";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { runUnlessUpdating } from "./providerMaintenanceCommandCoordinator.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { applyProviderCompatibility } from "./providerCompatibility.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import { refreshHostPath } from "../os-jank.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import {
  hydrateCachedProvider,
  isCachedProviderCorrelated,
  orderProviderSnapshots,
  readProviderStatusCache,
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "./providerStatusCache.ts";
import type {
  ProviderInstance,
  ProviderWorkspaceSnapshot,
} from "@t3tools/provider-core/server/driver";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
  latestProviderVersionCacheKeys,
} from "@t3tools/provider-core/server/maintenanceResolver";
import type { ProviderSnapshotSource } from "./builtInProviderCatalog.ts";
import { withCodexUltraCapabilities } from "@t3tools/shared/model";

export type ProviderMaintenanceActionKind = "update";

export class ProviderRegistry extends Context.Service<
  ProviderRegistry,
  {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
    readonly preloadAdapter: (instanceId: ProviderInstanceId) => Effect.Effect<void>;

    readonly refresh: (
      provider?: ProviderDriverKind,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Unknown instance ids return the cached list without error. */
    readonly refreshInstance: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Re-reads secret-backed environments first, so a fixed secret applies without a restart. */
    readonly reloadSecretsAndRefresh: (
      instanceId?: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Runs each instance's `beforeUpdate` so nothing Cox keeps idle holds the binary being replaced. */
    readonly prepareUpdate: (instanceIds: ReadonlyArray<ProviderInstanceId>) => Effect.Effect<void>;

    /** Only refreshed instances can verify an update; the published list still includes every row. */
    readonly refreshAfterUpdate: (
      provider: ProviderDriverKind,
      selectedInstanceId: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    readonly refreshWorkspaceSnapshot: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly cwd: string;
      /** Directory the driver scans; the snapshot stays keyed by `cwd`. Defaults to `cwd`. */
      readonly scanCwd?: string;
      readonly fresh?: boolean;
      /** Skip providers whose scan finds only skills and commands. */
      readonly modelsOnly?: boolean;
    }) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    readonly rescanWorkspace: (cwd: string) => Effect.Effect<void>;

    /**
     * Modes the instance offers that cannot run in `scanCwd`. Empty for an unknown instance and
     * for a provider that reports none.
     */
    readonly runtimeModeLimits: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly scanCwd: string;
    }) => Effect.Effect<ReadonlyArray<ProviderRuntimeModeLimit>>;

    readonly invalidateModelCaches: (input: {
      readonly instanceId?: ProviderInstanceId | undefined;
      readonly cwd?: string | undefined;
      readonly fresh?: boolean | undefined;
    }) => Effect.Effect<void>;

    readonly refreshModelCatalog: Effect.Effect<void>;

    /**
     * Refresh usage limits without login-shell PATH, maintenance, or full health probes.
     * `fresh` marks a user's refresh; see `ManagedServerProvider.refreshUsage`.
     */
    readonly refreshUsageLimits: (
      instanceId?: ProviderInstanceId,
      options?: { readonly fresh?: boolean },
    ) => Effect.Effect<void>;

    readonly getProviderMaintenanceCapabilitiesForInstance: (
      instanceId: ProviderInstanceId,
      provider: ProviderDriverKind,
      options?: { readonly fresh?: boolean },
    ) => Effect.Effect<ProviderMaintenanceCapabilities>;

    readonly setProviderMaintenanceActionState: (input: {
      readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
      readonly action: ProviderMaintenanceActionKind;
      readonly state: ServerProviderUpdateState | null;
      readonly targetVersion?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    readonly streamChanges: Stream.Stream<ReadonlyArray<ServerProvider>>;
  }
>()("cox/provider/ProviderRegistry") {}

const loadProviders = (
  providerSources: ReadonlyArray<ProviderSnapshotSource>,
): Effect.Effect<ReadonlyArray<ServerProvider>> =>
  Effect.forEach(
    providerSources,
    (providerSource) =>
      providerSource.getSnapshot.pipe(
        Effect.flatMap((snapshot) => correlateSnapshotWithSource(providerSource, snapshot)),
      ),
    {
      concurrency: "unbounded",
    },
  );

const makeManualProviderMaintenanceCapabilities = (provider: ProviderDriverKind) =>
  makeManualOnlyProviderMaintenanceCapabilities({
    provider,
    packageName: null,
  });

const hasModelCapabilities = (model: ServerProvider["models"][number]): boolean =>
  (model.capabilities?.optionDescriptors?.length ?? 0) > 0;

/** A select that arrives without a default keeps the cached one while it is still offered. */
const retainSelectDefaults = (
  capabilities: ServerProvider["models"][number]["capabilities"],
  previous: ServerProvider["models"][number]["capabilities"],
): ServerProvider["models"][number]["capabilities"] => {
  if (!capabilities?.optionDescriptors || !previous?.optionDescriptors) return capabilities;
  let changed = false;
  const optionDescriptors = capabilities.optionDescriptors.map((descriptor) => {
    if (descriptor.type !== "select" || descriptor.currentValue !== undefined) return descriptor;
    const cached = previous.optionDescriptors?.find(
      (candidate) => candidate.id === descriptor.id && candidate.type === "select",
    );
    const currentValue = cached?.type === "select" ? cached.currentValue : undefined;
    if (
      currentValue === undefined ||
      !descriptor.options.some((option) => option.id === currentValue)
    ) {
      return descriptor;
    }
    changed = true;
    return { ...descriptor, currentValue };
  });
  return changed ? { ...capabilities, optionDescriptors } : capabilities;
};

const MAX_WORKSPACE_SNAPSHOTS_PER_PROVIDER = 16;

function dropProviderWorkspaceSnapshot(provider: ServerProvider, cwd: string): ServerProvider {
  return provider.workspaceSnapshots?.some((snapshot) => snapshot.cwd === cwd)
    ? {
        ...provider,
        workspaceSnapshots: provider.workspaceSnapshots.filter((snapshot) => snapshot.cwd !== cwd),
      }
    : provider;
}

export function upsertProviderWorkspaceSnapshot(
  provider: ServerProvider,
  cwd: string,
  scopedSnapshot: ProviderWorkspaceSnapshot,
  fallbackCwd?: string,
): ServerProvider {
  // A scan of another directory has nothing a pending scan of this one may keep.
  const previousSnapshot = provider.workspaceSnapshots?.find(
    (snapshot) => snapshot.cwd === cwd && snapshot.fallbackCwd === fallbackCwd,
  );
  const optionDescriptors = scopedSnapshot.optionDescriptors ?? previousSnapshot?.optionDescriptors;
  const workspaceSnapshot = {
    cwd,
    ...(fallbackCwd === undefined ? {} : { fallbackCwd }),
    checkedAt: scopedSnapshot.checkedAt,
    slashCommands: scopedSnapshot.slashCommandsPending
      ? (previousSnapshot?.slashCommands ?? scopedSnapshot.slashCommands)
      : scopedSnapshot.slashCommands,
    ...(scopedSnapshot.slashCommandsPending ? { slashCommandsPending: true } : {}),
    skills: scopedSnapshot.skills,
    ...(optionDescriptors === undefined ? {} : { optionDescriptors }),
  } satisfies NonNullable<ServerProvider["workspaceSnapshots"]>[number];
  return {
    ...provider,
    workspaceSnapshots: [
      ...(provider.workspaceSnapshots ?? []).filter((snapshot) => snapshot.cwd !== cwd),
      workspaceSnapshot,
    ].slice(-MAX_WORKSPACE_SNAPSHOTS_PER_PROVIDER),
  };
}

const shouldRetainMissingProviderModels = (provider: ServerProvider): boolean => {
  if (
    provider.driver === ProviderDriverKind.make("pi") ||
    provider.driver === ProviderDriverKind.make("omo") ||
    provider.driver === ProviderDriverKind.make("omp")
  ) {
    // Pi-family auth becomes known only after inventory discovery: empty means unauthenticated; failed/interactive discovery preserves unknown auth and cached models.
    return !(
      provider.installed &&
      (provider.status === "ready" || provider.status === "warning") &&
      provider.auth.status !== "unknown"
    );
  }

  if (provider.driver === ProviderDriverKind.make("acpRegistry")) {
    // Only completed ACP discovery provides nativeSessions and inventory; placeholder probes cannot establish auth for agents without sign-in.
    return !(
      provider.installed &&
      provider.status === "ready" &&
      provider.nativeSessions !== undefined
    );
  }

  if (
    provider.driver === ProviderDriverKind.make("grok") ||
    provider.driver === ProviderDriverKind.make("cursorCli") ||
    provider.driver === ProviderDriverKind.make("dsh")
  ) {
    // Grok, Cursor CLI and DeepSeek Harness report ready only after they discover a model list; the pending,
    // ACP-failed, empty-inventory, and logged-out probes are warning/error.
    return !(provider.installed && provider.status === "ready");
  }

  if (provider.driver === ProviderDriverKind.make("claudeAgent")) {
    // Claude Code keeps one gateway model cache per Claude home, for one base URL at a time, so a
    // ready probe can omit this instance's gateway models after another instance or a terminal
    // `claude` on a different gateway rewrote that cache.
    return provider.status !== "ready" || provider.modelsIncomplete === true;
  }

  const isAntigravity = provider.driver === ProviderDriverKind.make("antigravity");
  const isCodex = provider.driver === ProviderDriverKind.make("codex");
  if (!isAntigravity && !isCodex && provider.driver !== ProviderDriverKind.make("opencode")) {
    return true;
  }

  if (
    (isAntigravity || isCodex) &&
    (!provider.enabled || provider.auth.status === "unauthenticated")
  ) {
    return false;
  }

  // Antigravity's local health check does not authenticate or discover models.
  const isPendingAntigravityAuthentication =
    isAntigravity && provider.status === "warning" && provider.auth.status === "unknown";
  const isPendingInitialProbe =
    provider.enabled && !provider.installed && provider.status === "warning";
  const isIncompleteInstalledProbe =
    provider.installed &&
    (provider.status === "error" || (isCodex && provider.status === "warning"));
  return isPendingAntigravityAuthentication || isPendingInitialProbe || isIncompleteInstalledProbe;
};

const shouldRetainMissingOpenCodeMetadata = (provider: ServerProvider): boolean =>
  provider.driver === ProviderDriverKind.make("opencode") &&
  shouldRetainMissingProviderModels(provider);

const mergeProviderModels = (
  provider: ServerProvider,
  previousModels: ReadonlyArray<ServerProvider["models"][number]>,
  nextModels: ReadonlyArray<ServerProvider["models"][number]>,
): ReadonlyArray<ServerProvider["models"][number]> => {
  const shouldRetainMissingModels = shouldRetainMissingProviderModels(provider);
  const updateRequiredSlugs = new Set(provider.updateRequiredModels?.map((model) => model.slug));
  const retainablePreviousModels = previousModels.filter(
    (model) => !model.isCustom && !updateRequiredSlugs.has(model.slug),
  );

  if (shouldRetainMissingModels && nextModels.length === 0 && retainablePreviousModels.length > 0) {
    return retainablePreviousModels;
  }

  const previousBySlug = new Map(previousModels.map((model) => [model.slug, model] as const));
  const preserveDefault =
    nextModels.length > 0 && !nextModels.some((model) => model.isDefault === true);
  const mergedModels = nextModels.map((model) => {
    const previousModel = previousBySlug.get(model.slug);
    if (!previousModel) {
      return model;
    }
    const capabilities =
      !hasModelCapabilities(model) && hasModelCapabilities(previousModel)
        ? previousModel.capabilities
        : retainSelectDefaults(model.capabilities, previousModel.capabilities);
    const retainDefault = preserveDefault && previousModel.isDefault === true;
    if (capabilities === model.capabilities && !retainDefault) {
      return model;
    }
    const aliases = retainDefault
      ? [...new Set([...(model.aliases ?? []), ...(previousModel.aliases ?? [])])]
      : undefined;
    return {
      ...model,
      ...(capabilities === model.capabilities ? {} : { capabilities }),
      ...(retainDefault
        ? {
            isDefault: true,
            ...(aliases && aliases.length > 0 ? { aliases } : {}),
          }
        : {}),
    };
  });
  const nextSlugs = new Set(nextModels.map((model) => model.slug));
  return shouldRetainMissingModels
    ? [...mergedModels, ...retainablePreviousModels.filter((model) => !nextSlugs.has(model.slug))]
    : mergedModels;
};

/** Antigravity health checks only initialize; preserve previously verified Google auth across restarts. */
const carrySavedAntigravityAccount = (
  previousProvider: ServerProvider,
  nextProvider: ServerProvider,
): Pick<ServerProvider, "auth" | "status"> | undefined => {
  const antigravity = ProviderDriverKind.make("antigravity");
  if (
    nextProvider.driver !== antigravity ||
    previousProvider.driver !== antigravity ||
    !nextProvider.enabled ||
    nextProvider.auth.status !== "unknown" ||
    previousProvider.auth.status !== "authenticated" ||
    (nextProvider.auth.type !== undefined &&
      nextProvider.auth.type !== previousProvider.auth.type) ||
    (!nextProvider.installed && nextProvider.status !== "warning")
  ) {
    return undefined;
  }
  const status =
    nextProvider.installed && nextProvider.status === "warning" ? "ready" : nextProvider.status;
  const auth = nextProvider.usageLimits
    ? { ...previousProvider.auth, email: nextProvider.auth.email }
    : previousProvider.auth;
  return { auth, status };
};

export const mergeProviderSnapshot = (
  previousProvider: ServerProvider | undefined,
  nextProvider: ServerProvider,
): ServerProvider => {
  if (
    !previousProvider ||
    previousProvider.auth.subscriptionSharing !== nextProvider.auth.subscriptionSharing
  ) {
    return nextProvider.driver === "codex"
      ? {
          ...nextProvider,
          models: nextProvider.models.map((model) => ({
            ...model,
            capabilities: withCodexUltraCapabilities(model.capabilities),
          })),
        }
      : nextProvider;
  }
  const savedAccount = carrySavedAntigravityAccount(previousProvider, nextProvider);
  const { message: _uncheckedMessage, ...nextWithoutMessage } = nextProvider;
  const models =
    nextProvider.modelCatalogSource === "model-service" ||
    previousProvider.modelCatalogSource === "model-service"
      ? nextProvider.models
      : mergeProviderModels(nextProvider, previousProvider.models, nextProvider.models);
  return {
    ...(savedAccount?.status === "ready" ? nextWithoutMessage : nextProvider),
    ...savedAccount,
    models:
      nextProvider.driver === "codex"
        ? models.map((model) => ({
            ...model,
            capabilities: withCodexUltraCapabilities(model.capabilities),
          }))
        : models,
    ...(nextProvider.workspaceSnapshots !== undefined
      ? { workspaceSnapshots: nextProvider.workspaceSnapshots }
      : previousProvider.workspaceSnapshots !== undefined
        ? { workspaceSnapshots: previousProvider.workspaceSnapshots }
        : {}),
    ...(shouldRetainMissingOpenCodeMetadata(nextProvider)
      ? {
          slashCommands:
            nextProvider.slashCommands.length === 0
              ? previousProvider.slashCommands
              : nextProvider.slashCommands,
          skills: nextProvider.skills.length === 0 ? previousProvider.skills : nextProvider.skills,
        }
      : {}),
  };
};

const haveProvidersChanged = (
  previousProviders: ReadonlyArray<ServerProvider>,
  nextProviders: ReadonlyArray<ServerProvider>,
): boolean => !Equal.equals(previousProviders, nextProviders);

const correlateSnapshotWithSource = (
  source: ProviderSnapshotSource,
  snapshot: ServerProvider,
): Effect.Effect<ServerProvider> => {
  if (snapshot.instanceId !== source.instanceId) {
    return Effect.die(
      new Error(
        `Provider snapshot instance mismatch: source '${source.instanceId}' emitted '${snapshot.instanceId}'.`,
      ),
    );
  }
  if (snapshot.driver !== source.driverKind) {
    return Effect.die(
      new Error(
        `Provider snapshot driver mismatch for instance '${source.instanceId}': source '${source.driverKind}' emitted '${snapshot.driver}'.`,
      ),
    );
  }
  return Effect.succeed(snapshot);
};

const snapshotInstanceKey = (provider: ServerProvider): ProviderInstanceId => {
  return provider.instanceId;
};

// Rebuilt instances have new PubSubs; capture their fresh closures instead of a closed source.
const buildSnapshotSource = (instance: ProviderInstance): ProviderSnapshotSource => ({
  instanceId: instance.instanceId,
  driverKind: instance.driverKind,
  getSnapshot: instance.snapshot.getSnapshot,
  refresh: instance.snapshot.refresh,
  streamChanges: instance.snapshot.streamChanges,
});

export const layer = Layer.effect(
  ProviderRegistry,
  Effect.gen(function* () {
    const instanceRegistry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const installationGate = yield* Effect.serviceOption(
      ProviderInstallationGate.ProviderInstallationGate,
    );
    if (Option.isSome(installationGate)) {
      yield* installationGate.value.setInstallationResolver((instanceId) =>
        instanceRegistry
          .getInstance(instanceId)
          .pipe(
            Effect.flatMap((instance) =>
              instance
                ? instance.snapshot
                    .resolveMaintenance()
                    .pipe(Effect.map(ProviderInstallationGate.launchedInstallation))
                : Effect.succeed(null),
            ),
          ),
      );
    }
    const instanceRegistryMutator =
      yield* ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator;
    const manifestService = yield* ModelManifest.ModelManifest;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const updateChecksEnabled = (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
      Effect.map((settings) => settings.enableProviderUpdateChecks),
      Effect.orElseSucceed(() => false),
    );
    const serviceScope = yield* Effect.scope;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const changesPubSub = yield* Effect.acquireRelease(
      PubSub.unbounded<ReadonlyArray<ServerProvider>>(),
      PubSub.shutdown,
    );

    const bootInstances = yield* instanceRegistry.listInstances;
    const bootSources = bootInstances.map(buildSnapshotSource);
    const fallbackProviders = yield* loadProviders(bootSources);
    const fallbackByInstance = new Map<ProviderInstanceId, ServerProvider>();
    for (let index = 0; index < fallbackProviders.length; index++) {
      const provider = fallbackProviders[index];
      const source = bootSources[index];
      if (provider === undefined || source === undefined) {
        continue;
      }
      fallbackByInstance.set(source.instanceId, provider);
    }

    const cachedProviders = yield* Effect.forEach(
      bootSources,
      (source) =>
        Effect.gen(function* () {
          const filePath = yield* resolveProviderStatusCachePath({
            cacheDir: config.providerStatusCacheDir,
            instanceId: source.instanceId,
          }).pipe(Effect.provideService(Path.Path, path));
          const fallbackProvider = fallbackByInstance.get(source.instanceId);
          if (fallbackProvider === undefined) {
            return undefined;
          }
          return yield* readProviderStatusCache(filePath).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.flatMap((cachedProvider) => {
              if (cachedProvider === undefined) {
                return Effect.void.pipe(Effect.as(undefined as ServerProvider | undefined));
              }
              const correlation = {
                cachedProvider,
                fallbackProvider,
              } as const;
              if (!isCachedProviderCorrelated(correlation)) {
                return Effect.logWarning("provider status cache identity mismatch, ignoring", {
                  path: filePath,
                  instanceId: source.instanceId,
                  cachedInstanceId: cachedProvider.instanceId ?? null,
                  driver: source.driverKind,
                  cachedDriver: cachedProvider.driver ?? null,
                }).pipe(Effect.as(undefined as ServerProvider | undefined));
              }
              return Effect.succeed(hydrateCachedProvider(correlation));
            }),
          );
        }),
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map((providers) =>
        orderProviderSnapshots(
          providers.filter((provider): provider is ServerProvider => provider !== undefined),
        ),
      ),
    );
    const initialManifest = yield* manifestService.current;
    const classifyCompatibility = (
      provider: ServerProvider,
      manifest: ModelManifest.ModelManifestData,
    ) =>
      applyProviderCompatibility(
        provider,
        manifest.compatibility,
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
      );
    const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>(
      cachedProviders.map((provider) => classifyCompatibility(provider, initialManifest)),
    );
    const workspaceRefreshesRef = yield* Ref.make<
      ReadonlyMap<ProviderInstance, ReadonlyMap<string, Deferred.Deferred<void>>>
    >(new Map());
    // Mutable so a provider commit can read and clear it in the same synchronous step.
    const maintenanceActionStatesRef = MutableRef.make<
      ReadonlyMap<
        ProviderInstanceId,
        { readonly update?: ServerProviderUpdateState; readonly targetVersion?: string | undefined }
      >
    >(new Map());

    const liveSubsRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ProviderInstance>>(
      new Map(),
    );
    const syncSemaphore = yield* Semaphore.make(1);
    const cacheWriteLocks = new Map<ProviderInstanceId, Semaphore.Semaphore>();

    const persistProvider = Effect.fn("ProviderRegistry.persistProvider")(function* (
      provider: ServerProvider,
    ) {
      const key = snapshotInstanceKey(provider);
      let lock = cacheWriteLocks.get(key);
      if (lock === undefined) {
        lock = Semaphore.makeUnsafe(1);
        cacheWriteLocks.set(key, lock);
      }
      const filePath = yield* resolveProviderStatusCachePath({
        cacheDir: config.providerStatusCacheDir,
        instanceId: key,
      }).pipe(Effect.provideService(Path.Path, path));
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          while (true) {
            const current = (yield* Ref.get(providersRef)).find(
              (snapshot) => snapshotInstanceKey(snapshot) === key,
            );
            if (current === undefined) return;
            const { workspaceSnapshots: _workspaceSnapshots, ...machineProvider } = current;
            yield* writeProviderStatusCache({ filePath, provider: machineProvider });
            if (
              (yield* Ref.get(providersRef)).find(
                (snapshot) => snapshotInstanceKey(snapshot) === key,
              ) === current
            )
              return;
          }
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.tapError(Effect.logError),
          Effect.ignore,
        ),
      );
    });

    const applyProviderUpdateState = (provider: ServerProvider): ServerProvider => {
      const updateState = MutableRef.get(maintenanceActionStatesRef).get(
        provider.instanceId,
      )?.update;
      if (!updateState) {
        const { updateState: _updateState, ...providerWithoutUpdateState } = provider;
        return providerWithoutUpdateState;
      }
      return {
        ...provider,
        updateState,
      };
    };

    // Latest-version status cannot resolve a failed recommended-version install.
    const clearResolvedUpdateState = (provider: ServerProvider) => {
      if (provider.versionAdvisory?.status !== "current") return;
      const previous = MutableRef.get(maintenanceActionStatesRef);
      const action = previous.get(provider.instanceId);
      if (
        action?.targetVersion !== undefined ||
        (action?.update?.status !== "unchanged" && action?.update?.status !== "failed")
      ) {
        return;
      }
      const next = new Map(previous);
      next.delete(provider.instanceId);
      MutableRef.set(maintenanceActionStatesRef, next);
    };

    // Orders an instance's snapshots by arrival; `checkedAt` cannot, because the clock can move back.
    type SnapshotSource = { readonly instance: ProviderInstance; readonly seq: number };
    let lastSnapshotSeq = 0;
    const committedSnapshotSeqs = new WeakMap<ProviderInstance, number>();
    const nextSnapshotSource = (instance: ProviderInstance): SnapshotSource => ({
      instance,
      seq: ++lastSnapshotSeq,
    });
    // Stamped before the read, so a snapshot streamed in meanwhile counts as newer.
    const readInstanceSnapshot = (instance: ProviderInstance) =>
      Effect.suspend(() => {
        const source = nextSnapshotSource(instance);
        return instance.snapshot.getSnapshot.pipe(Effect.map((provider) => ({ provider, source })));
      });

    const isCurrentInstance = (instance: ProviderInstance) =>
      instanceRegistry
        .getInstance(instance.instanceId)
        .pipe(Effect.map((current) => current === instance));

    const upsertProviders = Effect.fn("upsertProviders")(function* (
      nextProviders: ReadonlyArray<ServerProvider>,
      options?: {
        readonly publish?: boolean;
        readonly persist?: boolean;
        readonly replace?: boolean;
        readonly instance?: ProviderInstance;
        readonly source?: SnapshotSource;
      },
    ) {
      const manifest = yield* manifestService.current;
      const { changed, providers, providersToPersist } = yield* Ref.modify(
        providersRef,
        (previousProviders) => {
          const source = options?.source;
          if (source !== undefined) {
            if (source.seq < (committedSnapshotSeqs.get(source.instance) ?? 0)) {
              const providersToPersist: Array<ServerProvider> = [];
              return [
                { changed: false, providers: previousProviders, providersToPersist },
                previousProviders,
              ];
            }
            committedSnapshotSeqs.set(source.instance, source.seq);
            nextProviders.forEach(clearResolvedUpdateState);
          }
          const mergedProviders = new Map(
            previousProviders.map((provider) => [snapshotInstanceKey(provider), provider] as const),
          );
          const updatedKeys = new Set<ProviderInstanceId>();

          for (const rawProvider of nextProviders) {
            const provider = applyProviderUpdateState(rawProvider);
            const key = snapshotInstanceKey(provider);
            updatedKeys.add(key);
            mergedProviders.set(
              key,
              options?.replace === true
                ? provider
                : mergeProviderSnapshot(mergedProviders.get(key), provider),
            );
          }

          const providers = orderProviderSnapshots(
            [...mergedProviders.values()].map((provider) =>
              classifyCompatibility(provider, manifest),
            ),
          );
          const changed = haveProvidersChanged(previousProviders, providers);
          const providersToPersist =
            changed && options?.persist !== false
              ? providers.filter((provider) => updatedKeys.has(snapshotInstanceKey(provider)))
              : [];
          return [{ changed, providers, providersToPersist }, providers];
        },
      );

      if (changed) {
        yield* Effect.forEach(providersToPersist, persistProvider, {
          concurrency: "unbounded",
          discard: true,
        });
        if (options?.instance && !(yield* isCurrentInstance(options.instance))) {
          return yield* Ref.get(providersRef);
        }
        if (options?.publish !== false) {
          yield* PubSub.publish(changesPubSub, yield* Ref.get(providersRef));
        }
      }

      return providers;
    });

    const compatibilityRefreshRunning = yield* Ref.make(false);
    const syncProvider = Effect.fn("syncProvider")(function* (
      instance: ProviderInstance,
      provider: ServerProvider,
      source: SnapshotSource,
    ) {
      if (!(yield* isCurrentInstance(instance))) {
        return yield* Ref.get(providersRef);
      }
      const correlated = yield* correlateSnapshotWithSource(
        buildSnapshotSource(instance),
        provider,
      );
      const providers = yield* upsertProviders([correlated], { instance, source });
      // Reclassify the current model after fetch; republishing the old probe could overwrite newer health results.
      if (!(yield* Ref.getAndSet(compatibilityRefreshRunning, true))) {
        yield* manifestService.refresh.pipe(
          Effect.andThen(upsertProviders([], { persist: false })),
          Effect.ensuring(Ref.set(compatibilityRefreshRunning, false)),
          Effect.forkIn(serviceScope),
        );
      }
      return providers;
    });

    const setProviderMaintenanceActionState = Effect.fn("setProviderMaintenanceActionState")(
      function* (input: {
        readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
        readonly action: "update";
        readonly state: ServerProviderUpdateState | null;
        readonly targetVersion?: string | undefined;
      }) {
        const targetIds = new Set(input.instanceIds);
        if (targetIds.size === 0) {
          return yield* Ref.get(providersRef);
        }
        MutableRef.update(maintenanceActionStatesRef, (previous) => {
          const next = new Map(previous);
          for (const instanceId of targetIds) {
            if (input.state === null || input.state.status === "idle") {
              next.delete(instanceId);
            } else {
              next.set(instanceId, { update: input.state, targetVersion: input.targetVersion });
            }
          }
          return next;
        });

        const [previousProviders, providers] = yield* Ref.modify(providersRef, (prev) => {
          const next = prev.map((candidate) =>
            targetIds.has(candidate.instanceId) ? applyProviderUpdateState(candidate) : candidate,
          );
          return [[prev, next] as const, next];
        });
        if (haveProvidersChanged(previousProviders, providers)) {
          yield* PubSub.publish(changesPubSub, yield* Ref.get(providersRef));
        }
        return providers;
      },
    );

    const refreshOneSource = Effect.fn("refreshOneSource")(function* (instance: ProviderInstance) {
      const providerSource = buildSnapshotSource(instance);
      // Enrichment can publish a newer snapshot before refresh returns its pre-enrichment probe.
      const probe = yield* providerSource.refresh.pipe(
        Effect.andThen(readInstanceSnapshot(instance)),
        Effect.exit,
      );
      if (!(yield* isCurrentInstance(instance))) {
        return yield* Ref.get(providersRef);
      }
      const { provider, source } = yield* probe;
      return yield* syncProvider(instance, provider, source);
    });

    // Drivers copy the environment when built, so instances still missing their CLI are rebuilt
    // on the new PATH. They cannot have live sessions, and installed ones keep theirs.
    const hostEnvironment = yield* HostProcess.Environment;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const readHostPath = () => hostEnvironment.PATH ?? hostEnvironment.Path ?? hostEnvironment.path;
    const lastHostPathRef = yield* Ref.make(readHostPath());
    const refreshCliPath = yield* refreshHostPath().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
      Effect.andThen(Effect.suspend(() => Ref.getAndSet(lastHostPathRef, readHostPath()))),
      Effect.flatMap((last) =>
        last === readHostPath()
          ? Effect.void
          : Ref.get(providersRef).pipe(
              Effect.flatMap((providers) => {
                const missing = providers
                  .filter((provider) => provider.enabled && !provider.installed)
                  .map((provider) => provider.instanceId);
                return missing.length ? instanceRegistryMutator.rebuild(missing) : Effect.void;
              }),
            ),
      ),
      Effect.cachedWithTTL("10 seconds"),
    );

    type RefreshAllCompletion = Deferred.Deferred<ReadonlyArray<ServerProvider>>;
    const cacheGenerationRef = yield* Ref.make(0);
    const refreshAllInFlightRef = yield* Ref.make<
      Option.Option<{ readonly completion: RefreshAllCompletion; readonly generation: number }>
    >(Option.none());

    const probedManifestUpdatedAt = yield* Ref.make(initialManifest.updatedAt);

    const refreshAll = Effect.fn("refreshAll")(function* () {
      const targetGeneration = yield* Ref.get(cacheGenerationRef);
      while (true) {
        const currentGeneration = yield* Ref.get(cacheGenerationRef);
        const claimed = yield* Ref.modify(
          refreshAllInFlightRef,
          (
            inFlight,
          ): readonly [
            {
              readonly kind: "owner" | "join" | "wait-stale";
              readonly completion: RefreshAllCompletion;
            },
            Option.Option<{
              readonly completion: RefreshAllCompletion;
              readonly generation: number;
            }>,
          ] => {
            if (Option.isSome(inFlight)) {
              return [
                {
                  kind: inFlight.value.generation >= targetGeneration ? "join" : "wait-stale",
                  completion: inFlight.value.completion,
                },
                inFlight,
              ];
            }
            const completion = Deferred.makeUnsafe<ReadonlyArray<ServerProvider>>();
            return [
              { kind: "owner", completion },
              Option.some({ completion, generation: currentGeneration }),
            ];
          },
        );
        if (claimed.kind === "wait-stale") {
          yield* Deferred.await(claimed.completion).pipe(Effect.catchDefect(() => Effect.void));
          continue;
        }
        if (claimed.kind === "owner") {
          yield* refreshCliPath.pipe(
            Effect.andThen(manifestService.current),
            Effect.flatMap(({ updatedAt }) =>
              syncLiveSourcesAndContinue.pipe(
                Effect.andThen(Ref.get(liveSubsRef)),
                Effect.flatMap((instances) =>
                  Effect.forEach(instances.values(), (instance) => refreshOneSource(instance), {
                    concurrency: "unbounded",
                    discard: true,
                  }),
                ),
                Effect.andThen(Ref.get(providersRef)),
                Effect.tap(() => Ref.set(probedManifestUpdatedAt, updatedAt)),
              ),
            ),
            Effect.onExit((exit) =>
              Ref.update(refreshAllInFlightRef, (current) =>
                Option.isSome(current) && current.value.completion === claimed.completion
                  ? Option.none()
                  : current,
              ).pipe(Effect.andThen(Deferred.done(claimed.completion, exit))),
            ),
            Effect.forkDetach,
          );
        }
        return yield* Deferred.await(claimed.completion);
      }
    });

    const refresh = Effect.fn("refresh")(function* (provider?: ProviderDriverKind) {
      if (provider === undefined) {
        return yield* refreshAll();
      }
      return yield* refreshInstance(defaultInstanceIdForDriver(provider));
    });

    const refreshInstance = Effect.fn("refreshInstance")(function* (
      instanceId: ProviderInstanceId,
    ) {
      yield* refreshCliPath;
      yield* syncLiveSourcesAndContinue;
      const instance = (yield* Ref.get(liveSubsRef)).get(instanceId);
      if (!instance) {
        return yield* Ref.get(providersRef);
      }
      return yield* refreshOneSource(instance);
    });

    const reloadSecretsAndRefresh = Effect.fn("reloadSecretsAndRefresh")(function* (
      instanceId?: ProviderInstanceId,
    ) {
      yield* instanceRegistryMutator.reloadSecrets(instanceId);
      return yield* instanceId === undefined ? refresh() : refreshInstance(instanceId);
    });

    const prepareUpdate = Effect.fn("prepareUpdate")(function* (
      instanceIds: ReadonlyArray<ProviderInstanceId>,
    ) {
      yield* Effect.forEach(
        instanceIds,
        (instanceId) =>
          instanceRegistry
            .getInstance(instanceId)
            .pipe(Effect.flatMap((instance) => instance?.beforeUpdate ?? Effect.void)),
        { concurrency: "unbounded", discard: true },
      );
    });

    const refreshAfterUpdate = Effect.fn("refreshAfterUpdate")(function* (
      provider: ProviderDriverKind,
      selectedInstanceId: ProviderInstanceId,
    ) {
      yield* manifestService.forceRefresh;
      const instances = (yield* instanceRegistry.listInstances).filter(
        (instance) =>
          instance.driverKind === provider &&
          (instance.enabled || instance.instanceId === selectedInstanceId),
      );
      const failedInstances = new Set<ProviderInstanceId>();
      const recoverInstanceFailure = Effect.fn("recoverPostUpdateRefreshFailure")(function* (
        instance: ProviderInstance,
        cause: Cause.Cause<unknown>,
      ) {
        if (Cause.hasInterruptsOnly(cause)) {
          return yield* Effect.interrupt;
        }
        if (!(yield* isCurrentInstance(instance))) {
          return yield* Ref.get(providersRef);
        }
        const instanceId = instance.instanceId;
        yield* Effect.logError("provider post-update refresh failed", {
          instanceId,
          cause: Cause.pretty(cause),
        });
        failedInstances.add(instanceId);
        // A cached ready snapshot cannot verify a successful update.
        return yield* updateProviders((providers) =>
          providers.map((candidate) =>
            candidate.instanceId === instanceId
              ? { ...candidate, status: "error", message: "Provider refresh failed after update." }
              : candidate,
          ),
        );
      });
      // Accounts can share an installation, but discovery must use each
      // instance's own executable, environment, and credentials.
      yield* Effect.forEach(
        instances,
        (instance) =>
          Effect.gen(function* () {
            yield* instance.invalidateCaches ?? Effect.void;
            const maintenance = yield* instance.snapshot.resolveMaintenance({ fresh: true });
            yield* Effect.forEach(
              latestProviderVersionCacheKeys(maintenance),
              latestVersions.invalidate,
              { discard: true },
            );
          }).pipe(Effect.catchCause((cause) => recoverInstanceFailure(instance, cause))),
        { concurrency: "unbounded", discard: true },
      );
      yield* Effect.forEach(
        instances.filter((instance) => !failedInstances.has(instance.instanceId)),
        (instance) =>
          refreshOneSource(instance).pipe(
            Effect.catchCause((cause) => recoverInstanceFailure(instance, cause)),
          ),
        { concurrency: "unbounded", discard: true },
      );
      const refreshedInstances = yield* Effect.filter(
        instances.filter((instance) => !failedInstances.has(instance.instanceId)),
        isCurrentInstance,
      );
      const refreshedInstanceIds = new Set(
        refreshedInstances.map((instance) => instance.instanceId),
      );
      return (yield* Ref.get(providersRef)).filter((candidate) =>
        refreshedInstanceIds.has(candidate.instanceId),
      );
    });

    const getProviderMaintenanceCapabilitiesForInstance = Effect.fn(
      "getProviderMaintenanceCapabilitiesForInstance",
    )(function* (
      instanceId: ProviderInstanceId,
      provider: ProviderDriverKind,
      options?: { readonly fresh?: boolean },
    ) {
      // liveSubsRef trails reconciliation and could run a retired instance's command; read the registry.
      const instance = yield* instanceRegistry.getInstance(instanceId);
      if (!instance || instance.driverKind !== provider) {
        return makeManualProviderMaintenanceCapabilities(provider);
      }
      return yield* instance.snapshot.resolveMaintenance(options);
    });

    let rescanWorkspace: (
      instanceId: ProviderInstanceId,
      cwd: string,
    ) => Effect.Effect<void> = () => Effect.void;
    const syncLiveSources = syncSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const instances = yield* instanceRegistry.listInstances;
        const unavailableProviders = yield* instanceRegistry.listUnavailable;
        const nextByInstance = new Map<ProviderInstanceId, ProviderInstance>(
          instances.map((instance) => [instance.instanceId, instance] as const),
        );
        const knownInstanceIds = new Set<ProviderInstanceId>(nextByInstance.keys());
        for (const provider of unavailableProviders) {
          knownInstanceIds.add(snapshotInstanceKey(provider));
        }
        const previousSubs = yield* Ref.get(liveSubsRef);

        const carriedOver = new Map<ProviderInstanceId, ProviderInstance>();
        for (const [instanceId, previousInstance] of previousSubs) {
          const nextInstance = nextByInstance.get(instanceId);
          if (nextInstance !== undefined && nextInstance === previousInstance) {
            carriedOver.set(instanceId, previousInstance);
          }
        }

        const newlyAdded: Array<readonly [ProviderInstanceId, ProviderInstance]> = [];
        for (const [instanceId, instance] of nextByInstance) {
          if (carriedOver.has(instanceId)) {
            continue;
          }
          newlyAdded.push([instanceId, instance] as const);
        }

        const rebuiltInstanceIds = new Set(
          newlyAdded
            .map(([instanceId]) => instanceId)
            .filter((instanceId) => previousSubs.has(instanceId)),
        );
        if (rebuiltInstanceIds.size > 0) {
          const [previousProviders, providers] = yield* Ref.modify(
            providersRef,
            (previousProviders) => {
              const providers = previousProviders.map((provider) => {
                if (!rebuiltInstanceIds.has(provider.instanceId)) return provider;
                const { workspaceSnapshots: _workspaceSnapshots, ...machineSnapshot } = provider;
                return machineSnapshot;
              });
              return [[previousProviders, providers] as const, providers];
            },
          );
          if (haveProvidersChanged(previousProviders, providers)) {
            yield* PubSub.publish(changesPubSub, providers);
          }
        }

        // Subscribe before reading so a probe completing mid-sync is observed by at least one path.
        for (const [, instance] of newlyAdded) {
          const source = buildSnapshotSource(instance);
          // Stamped on arrival: a slow cache write holds up the consumer, not the order.
          const updates = yield* source.streamChanges.pipe(
            Stream.map((provider) => ({ provider, source: nextSnapshotSource(instance) })),
            Stream.toQueue({ capacity: "unbounded" }),
          );
          yield* Stream.runForEach(Stream.fromQueue(updates), (update) =>
            syncProvider(instance, update.provider, update.source),
          ).pipe(Effect.forkScoped);
          if (instance.workspaceRescans) {
            yield* Stream.runForEach(instance.workspaceRescans, (cwd) =>
              rescanWorkspace(instance.instanceId, cwd),
            ).pipe(Effect.forkScoped);
          }
        }
        yield* Effect.yieldNow;

        yield* Effect.forEach(
          newlyAdded,
          ([, instance]) =>
            Effect.gen(function* () {
              const { provider, source } = yield* readInstanceSnapshot(instance);
              yield* syncProvider(instance, provider, source);
            }).pipe(Effect.ignoreCause({ log: true })),
          { concurrency: "unbounded", discard: true },
        );
        // A rename or usage access answer keeps the instance live, so it only arrives from a fresh read.
        const presentation = new Map(
          yield* Effect.forEach(carriedOver.values(), (instance) =>
            Effect.map(
              buildSnapshotSource(instance).getSnapshot,
              ({ displayName, accentColor, usageLimits }) =>
                [instance.instanceId, { displayName, accentColor, usageLimits }] as const,
            ),
          ),
        );
        const [beforePresentation, afterPresentation] = yield* Ref.modify(
          providersRef,
          (providers) => {
            const next = providers.map((provider) => {
              const label = presentation.get(provider.instanceId);
              if (label === undefined) return provider;
              const { displayName, accentColor, usageLimits } = label;
              const usageChanged =
                provider.usageLimits?.usageAccessDenied !== usageLimits?.usageAccessDenied;
              if (
                provider.displayName === displayName &&
                provider.accentColor === accentColor &&
                !usageChanged
              ) {
                return provider;
              }
              const next = { ...provider };
              if (displayName === undefined) delete next.displayName;
              else next.displayName = displayName;
              if (accentColor === undefined) delete next.accentColor;
              else next.accentColor = accentColor;
              if (usageChanged) {
                if (usageLimits === undefined) delete next.usageLimits;
                else next.usageLimits = usageLimits;
              }
              return next;
            });
            return [[providers, next] as const, next];
          },
        );
        if (haveProvidersChanged(beforePresentation, afterPresentation)) {
          yield* PubSub.publish(changesPubSub, afterPresentation);
        }
        yield* upsertProviders(unavailableProviders, {
          persist: false,
          replace: true,
        });

        const nextSubs = new Map(carriedOver);
        for (const [instanceId, instance] of newlyAdded) {
          nextSubs.set(instanceId, instance);
        }
        yield* Ref.set(liveSubsRef, nextSubs);

        const [previousProviders, providers] = yield* Ref.modify(
          providersRef,
          (previousProviders) => {
            const providers = orderProviderSnapshots(
              previousProviders.filter((provider) =>
                knownInstanceIds.has(snapshotInstanceKey(provider)),
              ),
            );
            return [[previousProviders, providers] as const, providers];
          },
        );
        if (haveProvidersChanged(previousProviders, providers)) {
          yield* PubSub.publish(changesPubSub, providers);
        }
        MutableRef.update(maintenanceActionStatesRef, (previous) => {
          const next = new Map(previous);
          for (const instanceId of previous.keys()) {
            if (!knownInstanceIds.has(instanceId)) {
              next.delete(instanceId);
            }
          }
          return next;
        });
      }),
    );
    const syncLiveSourcesAndContinue = syncLiveSources.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.logError(
          "provider registry instance sync failed; keeping subscription alive",
          {
            cause: Cause.pretty(cause),
          },
        );
      }),
      Scope.provide(serviceScope),
    );

    yield* upsertProviders(fallbackProviders, { publish: false });
    const instanceChanges = yield* instanceRegistry.subscribeChanges;
    yield* syncLiveSources;
    yield* Stream.runForEach(
      Stream.fromSubscription(instanceChanges),
      () => syncLiveSourcesAndContinue,
    ).pipe(Effect.forkScoped);

    const recoverRefreshFailure = Effect.fn("recoverRefreshFailure")(function* (
      cause: Cause.Cause<unknown>,
    ) {
      if (Cause.hasInterruptsOnly(cause)) {
        return yield* Effect.interrupt;
      }
      yield* Effect.logError("provider registry refresh failed; preserving cached providers", {
        cause: Cause.pretty(cause),
      });
      return yield* Ref.get(providersRef);
    });

    const updateProviders = (
      update: (providers: ReadonlyArray<ServerProvider>) => ReadonlyArray<ServerProvider>,
    ) =>
      Ref.modify(providersRef, (currentProviders) => {
        const nextProviders = update(currentProviders);
        return [[currentProviders, nextProviders] as const, nextProviders];
      }).pipe(
        Effect.tap(([previousProviders, nextProviders]) =>
          haveProvidersChanged(previousProviders, nextProviders)
            ? PubSub.publish(changesPubSub, nextProviders)
            : Effect.void,
        ),
        Effect.map(([, nextProviders]) => nextProviders),
      );

    interface WorkspaceSnapshotRefresh {
      readonly instanceId: ProviderInstanceId;
      readonly cwd: string;
      readonly scanCwd?: string;
      readonly fresh?: boolean;
      readonly modelsOnly?: boolean;
    }
    const scanWorkspaceSnapshot = (
      input: WorkspaceSnapshotRefresh,
    ): Effect.Effect<ReadonlyArray<ServerProvider>, ProviderDriverError> =>
      refreshWorkspaceSnapshot(input);
    const refreshWorkspaceSnapshot = Effect.fn("refreshWorkspaceSnapshot")(function* (
      input: WorkspaceSnapshotRefresh,
    ) {
      const scanCwd = input.scanCwd ?? input.cwd;
      const fallbackCwd = scanCwd === input.cwd ? undefined : scanCwd;
      if (input.fresh) {
        yield* updateProviders((providers) =>
          providers.map((candidate) =>
            candidate.instanceId === input.instanceId
              ? candidate
              : dropProviderWorkspaceSnapshot(candidate, input.cwd),
          ),
        );
      }
      const providers = yield* Ref.get(providersRef);
      const provider = providers.find((candidate) => candidate.instanceId === input.instanceId);
      const workspaceSnapshotOf = (candidate: ServerProvider | undefined) =>
        candidate?.workspaceSnapshots?.find((s) => s.cwd === input.cwd);
      const scannedFrom = workspaceSnapshotOf(provider);
      const now = yield* DateTime.now;
      if (
        !provider ||
        !provider.enabled ||
        (!input.fresh &&
          scannedFrom &&
          // A folder that is back is scanned at once; its fallback's TTL does not hold it off.
          (scannedFrom.fallbackCwd === undefined || scannedFrom.fallbackCwd === fallbackCwd) &&
          !scannedFrom.slashCommandsPending &&
          isProviderWorkspaceSnapshotCurrent(scannedFrom, DateTime.toEpochMillis(now)))
      ) {
        return providers;
      }
      // Use scan start for TTL, not checkedAt inherited from the machine health check.
      const scannedAt = DateTime.formatIso(now);
      const instance = yield* instanceRegistry.getInstance(input.instanceId);
      if (input.modelsOnly && !instance?.listsWorkspaceModels) return providers;
      if (!instance?.snapshotForCwd) return providers;
      const token = yield* Deferred.make<void>();
      const refreshMachineSnapshot = input.fresh
        ? (instance.invalidateCaches ?? Effect.void).pipe(
            Effect.andThen(refreshInstance(input.instanceId)),
          )
        : Effect.void;
      const runScan = refreshMachineSnapshot.pipe(
        Effect.andThen(instance.snapshotForCwd(scanCwd)),
        // Scans fail on error; returned inventory remains valid even when provider health reports an error.
        Effect.flatMap((scopedSnapshot) =>
          instanceRegistry.getInstance(input.instanceId).pipe(
            Effect.flatMap((currentInstance) => {
              if (currentInstance !== instance) return Ref.get(providersRef);
              return updateProviders((currentProviders) => {
                // Read ownership inside the update so a newer claim cannot race publication.
                if (Ref.getUnsafe(workspaceRefreshesRef).get(instance)?.get(input.cwd) !== token) {
                  return currentProviders;
                }
                return currentProviders.map((candidate) =>
                  candidate.instanceId === input.instanceId &&
                  Equal.equals(workspaceSnapshotOf(candidate), scannedFrom)
                    ? upsertProviderWorkspaceSnapshot(
                        candidate,
                        input.cwd,
                        {
                          ...scopedSnapshot,
                          checkedAt: scannedAt,
                          // Without driver command discovery, retain previous commands after failed health checks and retry.
                          slashCommandsPending:
                            scopedSnapshot.slashCommandsPending ??
                            scopedSnapshot.status === "error",
                        },
                        fallbackCwd,
                      )
                    : candidate,
                );
              });
            }),
          ),
        ),
        Effect.ensuring(
          Ref.update(workspaceRefreshesRef, (refreshes) => {
            const current = refreshes.get(instance);
            if (current?.get(input.cwd) !== token) return refreshes;
            const next = new Map(refreshes);
            const nextCwds = new Map(current);
            nextCwds.delete(input.cwd);
            if (nextCwds.size) next.set(instance, nextCwds);
            else next.delete(instance);
            return next;
          }).pipe(Effect.andThen(Deferred.succeed(token, undefined))),
        ),
      );
      // The claim and the fork happen together, so the token is always completed. The scan is
      // detached so a disconnecting owner cannot cancel the result its waiters depend on.
      const claim = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const inFlight = yield* Ref.modify(workspaceRefreshesRef, (refreshes) => {
            const current = refreshes.get(instance);
            const running = current?.get(input.cwd);
            if (!input.fresh && running) return [running, refreshes] as const;
            const next = new Map(refreshes);
            next.set(instance, new Map(current).set(input.cwd, token));
            return [undefined, next] as const;
          });
          if (inFlight) return { inFlight } as const;
          return {
            // Starting now attaches the scan's `ensuring` before anything can close the scope.
            scan: yield* Effect.forkIn(runScan, serviceScope, { startImmediately: true }),
          } as const;
        }),
      );
      // Wait for the running scan: on-demand clients get its result only in this reply.
      if ("inFlight" in claim) {
        const joined = yield* Deferred.await(claim.inFlight).pipe(
          Effect.andThen(Ref.get(providersRef)),
        );
        const joinedFrom = workspaceSnapshotOf(
          joined.find((candidate) => candidate.instanceId === input.instanceId),
        )?.fallbackCwd;
        // The joined scan read another directory in this cwd's place; this request scans its own.
        return joinedFrom !== undefined && joinedFrom !== fallbackCwd
          ? yield* scanWorkspaceSnapshot(input)
          : joined;
      }
      return yield* Fiber.join(claim.scan);
    });

    const preloadAdapter = Effect.fn("ProviderRegistry.preloadAdapter")(function* (
      instanceId: ProviderInstanceId,
    ) {
      const instance = yield* instanceRegistry.getInstance(instanceId);
      if (instance?.enabled && instance.orchestrationAdapter.preload) {
        yield* instance.orchestrationAdapter.preload;
      }
      return instance;
    });

    const runtimeModeLimits = Effect.fn("ProviderRegistry.runtimeModeLimits")(function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly scanCwd: string;
    }) {
      // Draft threads have no subscription yet. The composer asks for limits on provider selection.
      const instance = yield* preloadAdapter(input.instanceId);
      return instance?.runtimeModeLimitsForCwd === undefined
        ? []
        : yield* instance.runtimeModeLimitsForCwd(input.scanCwd);
    });
    rescanWorkspace = (instanceId, cwd) =>
      updateProviders((providers) =>
        providers.map((provider) =>
          provider.instanceId === instanceId
            ? dropProviderWorkspaceSnapshot(provider, cwd)
            : provider,
        ),
      ).pipe(
        Effect.andThen(refreshWorkspaceSnapshot({ instanceId, cwd })),
        Effect.ignoreCause({ log: true }),
        Effect.asVoid,
      );

    const rescanWorkspaceAcrossInstances = Effect.fn("ProviderRegistry.rescanWorkspace")(function* (
      cwd: string,
    ) {
      const instances = yield* instanceRegistry.listInstances;
      const scannedProviders = yield* Ref.get(providersRef);
      const scannedInstanceIds = new Set(
        scannedProviders
          .filter((provider) =>
            provider.workspaceSnapshots?.some((snapshot) => snapshot.cwd === cwd),
          )
          .map((provider) => provider.instanceId),
      );
      yield* Effect.forEach(
        instances.filter((instance) => scannedInstanceIds.has(instance.instanceId)),
        (instance) => rescanWorkspace(instance.instanceId, cwd),
        { discard: true },
      );
    });

    const invalidateModelCaches = Effect.fn("ProviderRegistry.invalidateModelCaches")(function* (
      input: Parameters<ProviderRegistry["Service"]["invalidateModelCaches"]>[0],
    ) {
      yield* manifestService.forceRefresh;
      const instances = yield* instanceRegistry.listInstances;
      const resolved = yield* Effect.forEach(
        instances.filter(
          (instance) => input.instanceId === undefined || input.instanceId === instance.instanceId,
        ),
        (instance) =>
          Effect.gen(function* () {
            yield* instance.invalidateCaches ?? Effect.void;
            const maintenance = yield* instance.snapshot.resolveMaintenance({
              fresh:
                input.instanceId !== undefined && input.cwd !== undefined && input.fresh !== true,
            });
            return { instance, maintenance };
          }),
        { concurrency: "unbounded" },
      );
      if (yield* updateChecksEnabled) {
        // The version cache shares a key's run in flight, so instances on one installation (and
        // a second check started meanwhile) wait for a single refresh before reading versions.
        yield* Effect.forEach(
          new Map(
            resolved.flatMap(({ instance, maintenance }) =>
              instance.enabled && maintenance.refreshLatestVersionSource
                ? [
                    [
                      maintenance.refreshLatestVersionSource.key,
                      maintenance.refreshLatestVersionSource,
                    ] as const,
                  ]
                : [],
            ),
          ),
          ([key, { lockKey, run }]) =>
            latestVersions.cached(
              key,
              runUnlessUpdating(lockKey, run).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.flatMap((ran) => (ran ? Effect.void : latestVersions.invalidate(key))),
                Effect.as(null),
              ),
            ),
          { discard: true },
        );
      }
      yield* Effect.forEach(
        resolved.flatMap(({ maintenance }) => latestProviderVersionCacheKeys(maintenance)),
        latestVersions.invalidate,
        { discard: true },
      );
      yield* Ref.update(cacheGenerationRef, (generation) => generation + 1);
    });

    const refreshModelCatalog = Effect.fn("ProviderRegistry.refreshModelCatalog")(function* () {
      const { updatedAt } = yield* manifestService.refreshOnDemand;
      for (let pass = 0; pass < 2; pass++) {
        if ((yield* Ref.get(probedManifestUpdatedAt)) === updatedAt) return;
        yield* latestVersions.invalidateAll;
        yield* Ref.update(cacheGenerationRef, (generation) => generation + 1);
        yield* refreshAll();
      }
    });

    const refreshOneUsage = Effect.fn("refreshOneUsage")(function* (
      instance: ProviderInstance,
      fresh: boolean,
    ) {
      if (!instance.enabled || !instance.snapshot.refreshUsage) return;
      const result = yield* instance.snapshot
        .refreshUsage({ fresh })
        .pipe(Effect.andThen(readInstanceSnapshot(instance)), Effect.exit);
      if (!(yield* isCurrentInstance(instance))) return;
      if (Exit.isFailure(result)) {
        if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.interrupt;
        yield* Effect.logWarning("provider usage limits refresh failed", result.cause).pipe(
          Effect.annotateLogs({
            instanceId: instance.instanceId,
            failure: Cause.hasDies(result.cause) ? "defect" : "error",
          }),
        );
        return;
      }
      const { provider, source } = result.value;
      yield* syncProvider(instance, provider, source);
    });

    const refreshUsageLimitsInFlightRef = yield* Ref.make<Option.Option<Deferred.Deferred<void>>>(
      Option.none(),
    );

    const runAllUsageLimits = syncLiveSourcesAndContinue.pipe(
      Effect.andThen(Ref.get(liveSubsRef)),
      Effect.flatMap((instances) =>
        Effect.forEach(instances.values(), (instance) => refreshOneUsage(instance, false), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    );

    // Claim and fork together: an interrupt between them would leave a completion nobody settles.
    const claimUsageLimitsRefresh = Effect.uninterruptibleMask((restore) =>
      Ref.modify(
        refreshUsageLimitsInFlightRef,
        (
          inFlight,
        ): readonly [
          { readonly owner: boolean; readonly completion: Deferred.Deferred<void> },
          Option.Option<Deferred.Deferred<void>>,
        ] => {
          if (Option.isSome(inFlight)) {
            return [{ owner: false, completion: inFlight.value }, inFlight];
          }
          const completion = Deferred.makeUnsafe<void>();
          return [{ owner: true, completion }, Option.some(completion)];
        },
      ).pipe(
        Effect.tap((claimed) =>
          claimed.owner
            ? restore(runAllUsageLimits).pipe(
                Effect.onExit((exit) =>
                  Ref.set(refreshUsageLimitsInFlightRef, Option.none()).pipe(
                    Effect.andThen(Deferred.done(claimed.completion, exit)),
                  ),
                ),
                Effect.forkDetach,
              )
            : Effect.void,
        ),
      ),
    );

    const refreshAllUsageLimits = Effect.fn("refreshAllUsageLimits")(function* () {
      const claimed = yield* claimUsageLimitsRefresh;
      yield* Deferred.await(claimed.completion);
    });

    const refreshUsageLimits = Effect.fn("ProviderRegistry.refreshUsageLimits")(function* (
      instanceId?: ProviderInstanceId,
      options?: { readonly fresh?: boolean },
    ) {
      const fresh = options?.fresh === true;
      // A user's refresh does not join an automatic one, which may skip a recent read.
      if (instanceId === undefined && !fresh) {
        yield* refreshAllUsageLimits();
        return;
      }
      yield* syncLiveSourcesAndContinue;
      const live = yield* Ref.get(liveSubsRef);
      if (instanceId === undefined) {
        yield* Effect.forEach(live.values(), (instance) => refreshOneUsage(instance, true), {
          concurrency: "unbounded",
          discard: true,
        });
        return;
      }
      const instance = live.get(instanceId);
      if (instance) yield* refreshOneUsage(instance, fresh);
    });

    return {
      getProviders: Ref.get(providersRef),
      refresh: (provider?: ProviderDriverKind) =>
        refresh(provider).pipe(Effect.catchCause(recoverRefreshFailure)),
      refreshInstance: (instanceId: ProviderInstanceId) =>
        refreshInstance(instanceId).pipe(Effect.catchCause(recoverRefreshFailure)),
      reloadSecretsAndRefresh: (instanceId?: ProviderInstanceId) =>
        reloadSecretsAndRefresh(instanceId).pipe(Effect.catchCause(recoverRefreshFailure)),
      refreshWorkspaceSnapshot: (input) =>
        refreshWorkspaceSnapshot(input).pipe(Effect.catchCause(recoverRefreshFailure)),
      rescanWorkspace: rescanWorkspaceAcrossInstances,
      prepareUpdate,
      refreshAfterUpdate,
      preloadAdapter: (instanceId) => preloadAdapter(instanceId).pipe(Effect.asVoid),
      runtimeModeLimits,
      invalidateModelCaches,
      refreshModelCatalog: refreshModelCatalog().pipe(
        Effect.catchCause(recoverRefreshFailure),
        Effect.asVoid,
      ),
      refreshUsageLimits: (instanceId, options) =>
        refreshUsageLimits(instanceId, options).pipe(
          Effect.catchCause(recoverRefreshFailure),
          Effect.asVoid,
        ),
      getProviderMaintenanceCapabilitiesForInstance,
      setProviderMaintenanceActionState,
      get streamChanges() {
        return Stream.fromPubSub(changesPubSub);
      },
    } satisfies ProviderRegistry["Service"];
  }),
);
