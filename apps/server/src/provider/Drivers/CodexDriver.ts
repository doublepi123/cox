import { CodexSettings, ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import type * as CodexUsageHistory from "../../usage/CodexUsageHistory.ts";
import { makeCodexTextGeneration } from "../../textGeneration/CodexTextGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type { CodexAdapterV2DriverEnv } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import {
  codexViewedIdlePolicy,
  enabledSkillNames,
  makeLazyCodexAdapterV2,
} from "../../orchestration-v2/Adapters/CodexAdapterV2Support.ts";
import { ProviderDriverError } from "../Errors.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import {
  checkCodexProviderStatus,
  makeCodexAppServerHelper,
  makePendingCodexProvider,
  probeCodexSkillsForCwd,
  probeCodexUsageLimits,
  shouldRefreshCodexProviderOnInterval,
  withCodexAppServerClient,
} from "../CodexProvider.ts";
import { resolveCodexLaunchArgs } from "../codexLaunchArgs.ts";
import {
  watchDirectoryEntry,
  watchDirectoryReplacements,
} from "../../watchDirectoryReplacements.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { applyCodexModelCatalog } from "../codexModelCatalog.ts";
import type { ProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  codexContinuationIdentity,
  materializeCodexShadowHome,
  resolveCodexHomeLayout,
  withCodexSqliteHome,
} from "./CodexHomeLayout.ts";
import { makeManagedCodexProvider } from "./CodexManagedProvider.ts";
import { codexUsageReader } from "./codexUsage.ts";
import * as CodexInstallation from "../CodexInstallation.ts";
import * as CodexManagedTokenBroker from "../CodexManagedTokenBroker.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import { codexGatewayRuntime, hasGatewayConfiguration } from "../gatewayConfiguration.ts";
import { makeGatewayModels } from "../GatewayModels.ts";
import {
  modelServiceDefaultRuntimeId,
  modelServiceProviderModels,
} from "@t3tools/shared/modelServices";
import { withCodexUltraCapabilities } from "@t3tools/shared/model";
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const DRIVER_KIND = ProviderDriverKind.make("codex");
const CODEX_STANDALONE_HOME_PATTERN = /^(.*)\/packages\/standalone\//is;

function codexStandaloneHome(commandPath: string): string | null {
  // Slash replacement preserves indices; Unicode lowercasing can change the path length.
  const match = CODEX_STANDALONE_HOME_PATTERN.exec(commandPath.replaceAll("\\", "/"));
  if (!match) {
    return null;
  }
  const home = match[1]!;
  // Keep root separators: `C:` is drive-relative, and an empty home is not `/`.
  const isRoot = home === "" || /^[a-z]:$/i.test(home);
  return commandPath.slice(0, home.length + (isRoot ? 1 : 0));
}

// Standalone updates locate their install through CODEX_HOME. Account and auth-overlay
// homes can share an executable, so only the updater uses the executable's owning home.
function makeCodexMaintenanceResolver(sharedHomePath: string) {
  return makePackageManagedProviderMaintenanceResolver({
    provider: DRIVER_KIND,
    npmPackageName: "@openai/codex",
    mise: { tool: "codex" },
    nativeUpdate: {
      args: ["update"],
      isCommandPath: (commandPath) => codexStandaloneHome(commandPath) !== null,
      requiresCommandPath: true,
      env: (context) => ({
        CODEX_HOME:
          codexStandaloneHome(context.realCommandPath) ??
          codexStandaloneHome(context.resolvedCommandPath) ??
          sharedHomePath,
      }),
    },
  });
}

const CODEX_NATIVE_CHANNEL = "https://releases.openai.com/codex/channels/latest";
const CodexNativeRelease = Schema.Struct({ tag_name: Schema.String });

function withCodexNativeLatestVersion(
  capabilities: ProviderMaintenanceCapabilities,
  http: HttpClient.HttpClient,
): ProviderMaintenanceCapabilities {
  if (capabilities.update?.lockKey !== `${DRIVER_KIND}-native`) return capabilities;
  return {
    ...capabilities,
    latestVersion: null,
    latestVersionCacheKey: CODEX_NATIVE_CHANNEL,
    lookupLatestVersion: http.get(CODEX_NATIVE_CHANNEL).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(CodexNativeRelease)),
      Effect.map((release) => /^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1] ?? null),
      Effect.timeoutOption("4 seconds"),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    ),
  };
}

export type CodexDriverEnv =
  | CodexAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig.ServerConfig
  | ServerSecretStore.ServerSecretStore
  | ServerEnvironment.ServerEnvironmentIdentity
  | CodexInstallation.CodexInstallation
  | CodexManagedTokenBroker.CodexManagedTokenBroker;

export const CodexDriver: ProviderDriver<
  CodexSettings,
  CodexDriverEnv,
  Path.Path | CodexUsageHistory.CodexUsageHistory | ServerConfig.ServerConfig
> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Codex",
    supportsMultipleInstances: true,
  },
  configSchema: CodexSettings,
  defaultConfig: (): CodexSettings => decodeCodexSettings({}),
  usage: codexUsageReader,
  create: Effect.fn("CodexDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    modelService,
    enabled,
    config,
  }) {
    if (config.setupMode === "managed" && !hasGatewayConfiguration(config))
      return yield* makeManagedCodexProvider({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config,
      });
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const installation = yield* CodexInstallation.CodexInstallation;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER_KIND);
    const baseEnvironment = yield* mergeProviderInstanceEnvironment(environment);
    const gatewayRuntime = yield* Effect.try(() =>
      codexGatewayRuntime(config, baseEnvironment),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Invalid gateway API URL.",
            cause,
          }),
      ),
    );
    const instanceEnvironment = gatewayRuntime.environment;
    const gatewayModels =
      !modelService && hasGatewayConfiguration(config)
        ? yield* makeGatewayModels({
            instanceId,
            driver: DRIVER_KIND,
            baseUrl: config.baseUrl,
            apiKey: config.apiKey || instanceEnvironment.OPENAI_API_KEY,
            customModels: config.customModels,
          })
        : undefined;
    const environmentHome = instanceEnvironment.CODEX_HOME;
    const homeConfig =
      !config.homePath.trim() && environmentHome?.trim()
        ? { ...config, homePath: environmentHome }
        : config;
    const homeLayout = yield* resolveCodexHomeLayout(homeConfig);
    const processEnv = withCodexSqliteHome(homeLayout, instanceEnvironment);
    let loginChanged = Deferred.makeUnsafe<void>();
    const continuationIdentity = codexContinuationIdentity(homeLayout);
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const boundModels = modelService
      ? modelServiceProviderModels(
          config.customModels,
          modelServiceDefaultRuntimeId(modelService),
        ).map((model) => ({
          ...model,
          capabilities: withCodexUltraCapabilities(model.capabilities),
        }))
      : undefined;
    const canInstall = !config.binaryPath || config.binaryPath === "codex";
    const stampSnapshot = (draft: Parameters<typeof stampIdentity>[0]): ServerProvider =>
      stampIdentity({
        ...draft,
        setup: {
          ...draft.setup,
          canInstall,
          canAuthenticate: draft.setup?.canAuthenticate ?? false,
        },
        ...(boundModels === undefined
          ? {}
          : { modelCatalogSource: "model-service", models: boundModels }),
      });
    yield* materializeCodexShadowHome(homeLayout).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: cause.message,
            cause,
          }),
      ),
    );
    const effectiveConfig = {
      ...gatewayRuntime.settings,
      launchArgs: processEnv.T3CODE_CODEX_LAUNCH_ARGS ?? config.launchArgs,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
      homePath: homeLayout.effectiveHomePath ?? "",
    } satisfies CodexSettings;
    const isManagedExecutablePath = Effect.fn("CodexDriver.isManagedExecutablePath")(function* (
      candidatePath: string,
    ) {
      const realCandidate = yield* fileSystem
        .realPath(candidatePath)
        .pipe(Effect.orElseSucceed(() => candidatePath));
      const realManaged = yield* fileSystem
        .realPath(installation.managedDirectory)
        .pipe(Effect.orElseSucceed(() => installation.managedDirectory));
      return (
        candidatePath.startsWith(`${installation.managedDirectory}${pathService.sep}`) ||
        realCandidate.startsWith(`${realManaged}${pathService.sep}`)
      );
    });
    const resolveBinaryPath = Effect.gen(function* () {
      if (!canInstall) return effectiveConfig.binaryPath;
      const command = effectiveConfig.binaryPath || "codex";
      if (config.setupMode !== "managed") {
        const external = yield* resolveCommandPath(command, { env: processEnv });
        if (external !== null && !(yield* isManagedExecutablePath(external))) {
          return command;
        }
        return yield* installation.resolve().pipe(
          Effect.map((executable) =>
            executable.source === "managed" ? executable.executablePath : command,
          ),
          Effect.orElseSucceed(() => command),
        );
      }
      return yield* installation.resolve().pipe(
        Effect.map((executable) => executable.executablePath),
        Effect.orElseSucceed(() => command),
      );
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
    const resolvePackageMaintenance = yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(
        makeCodexMaintenanceResolver(homeLayout.sharedHomePath),
        {
          binaryPath: effectiveConfig.binaryPath,
          env: processEnv,
          npmCacheDir: pathService.join(host.paths.providerStatusCacheDir, "npm"),
        },
      ).pipe(
        Effect.map((capabilities) => withCodexNativeLatestVersion(capabilities, httpClient)),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
    );
    const managedMaintenance = CodexInstallation.managedCodexMaintenance(installation);
    const resolveMaintenance = (options?: { readonly fresh?: boolean }) =>
      resolveBinaryPath.pipe(
        Effect.flatMap((binaryPath) =>
          isManagedExecutablePath(binaryPath).pipe(
            Effect.flatMap((managed) =>
              managed ? Effect.succeed(managedMaintenance) : resolvePackageMaintenance(options),
            ),
          ),
        ),
      );

    const skillNamesByCwd = new Map<string, ReadonlySet<string>>();
    const orchestrationAdapter = yield* makeLazyCodexAdapterV2(
      {
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config: homeConfig,
        viewedIdlePolicy: () => codexViewedIdlePolicy(Deferred.await(loginChanged)),
      },
      {
        onUsageLimits: (update) => snapshot.applyUsageLimits(update),
        models: Effect.suspend(() =>
          snapshot.getSnapshot.pipe(Effect.map((provider) => provider.models)),
        ),
        resolveBinaryPath,
        compatibility: installation.compatibility,
        skillNamesByCwd,
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Codex orchestration adapter.",
            cause,
          }),
      ),
    );

    const resolveProbeSettings = resolveBinaryPath.pipe(
      Effect.map((binaryPath) => ({
        ...effectiveConfig,
        binaryPath,
        modelServiceBound: Boolean(modelService),
      })),
    );
    // Kick the TTL-gated manifest refresh in the background and classify with the in-memory
    // manifest, so a slow or hung fetch never delays the provider check.
    const checkProvider = modelCatalog.refreshInBackground.pipe(
      Effect.andThen(
        Effect.zipWith(
          resolveProbeSettings.pipe(
            Effect.flatMap((settings) => checkCodexProviderStatus(settings, undefined, processEnv)),
          ),
          currentCatalog,
          (draft, catalog) => stampSnapshot(applyCodexModelCatalog(draft, catalog)),
          { concurrent: true },
        ).pipe(Effect.flatMap(gatewayModels ? gatewayModels.apply : Effect.succeed)),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
    const codexHelper = yield* makeCodexAppServerHelper().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const checkUsageLimits = Effect.gen(function* () {
      if (modelService) return undefined;
      return yield* probeCodexUsageLimits({
        helper: codexHelper,
        codexSettings: yield* resolveProbeSettings,
        environment: processEnv,
      });
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CodexSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      refreshOnInterval: shouldRefreshCodexProviderOnInterval,
      initialSnapshot: (settings) =>
        Effect.zipWith(
          makePendingCodexProvider(settings.provider),
          currentCatalog,
          (draft, catalog) => stampSnapshot(applyCodexModelCatalog(draft, catalog)),
        ),
      checkProvider,
      checkUsageLimits,
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Codex snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    const textGeneration = yield* makeCodexTextGeneration(
      effectiveConfig,
      processEnv,
      snapshot.getSnapshot,
      undefined,
      resolveBinaryPath,
    );
    const snapshotForCwd = (cwd: string) =>
      !effectiveConfig.enabled
        ? snapshot.getSnapshot
        : Effect.all([
            snapshot.getSnapshot,
            resolveBinaryPath.pipe(
              Effect.flatMap((binaryPath) =>
                probeCodexSkillsForCwd({
                  binaryPath,
                  homePath: effectiveConfig.homePath,
                  launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
                  cwd,
                  environment: processEnv,
                }),
              ),
              Effect.scoped,
              Effect.timeout("20 seconds"),
              Effect.tap((skills) =>
                Effect.sync(() => skillNamesByCwd.set(cwd, enabledSkillNames(skills))),
              ),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            ),
          ]).pipe(
            Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })),
            Effect.mapError(
              (cause) =>
                new ProviderDriverError({
                  driver: DRIVER_KIND,
                  instanceId,
                  detail: `Failed to probe Codex skills for '${cwd}'`,
                  cause,
                }),
            ),
          );

    // Redemption spends account credit; serialize by the auth.json directory, keep one idempotency key
    // until the outcome, and bound the wait so a hung app-server cannot hold the account lock.
    // Auth overlays use effectiveHomePath; the continuation key would conflate them with shared homes.
    const accountKey = homeLayout.effectiveHomePath ?? homeLayout.sharedHomePath;
    const consumeResetCredit: NonNullable<ProviderInstance["consumeResetCredit"]> = () =>
      resetCreditCoordinator
        .redeem(accountKey, (idempotencyKey) =>
          Effect.gen(function* () {
            const { client } = yield* withCodexAppServerClient({
              binaryPath: yield* resolveBinaryPath,
              homePath: effectiveConfig.homePath,
              launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
              cwd: process.cwd(),
              environment: processEnv,
            });
            const response = yield* client.request("account/rateLimitResetCredit/consume", {
              idempotencyKey,
            });
            return response.outcome;
          }).pipe(Effect.scoped, Effect.timeout("20 seconds")),
        )
        .pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Codex could not redeem the reset credit.",
                cause,
              }),
          ),
          // The windows just changed; re-probe so the snapshot says so. A
          // failed probe republishes the pre-redemption limits rather than
          // marking them failed, so "confirmed" means `checkedAt` moved past
          // what was published before the redemption started.
          Effect.tap((outcome) =>
            Effect.gen(function* () {
              const before = (yield* snapshot.getSnapshot).usageLimits?.checkedAt;
              const refreshed = yield* snapshot.refresh;
              const after = refreshed.usageLimits?.checkedAt;
              if (
                outcome === "reset" &&
                (after === undefined ||
                  after === before ||
                  refreshed.usageLimits?.unavailable?.reason === "probeFailed")
              ) {
                return yield* new ProviderDriverError({
                  driver: DRIVER_KIND,
                  instanceId,
                  detail:
                    "The reset was applied, but Codex could not confirm the new limits. Refresh to check.",
                });
              }
            }),
          ),
        );

    // `codex login` and `codex logout` rewrite auth.json outside T3.
    // A missing home cannot be watched, so wait for it, watch it, and recheck once that watch
    // is ready: a login written before then produces no event.
    const authChanges = (
      recheckWhenReady: boolean,
    ): Stream.Stream<unknown, PlatformError.PlatformError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          const changes = fileSystem
            .watch(accountKey, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) })
            .pipe(Stream.filter((event) => pathService.basename(event.path) === "auth.json"));
          return recheckWhenReady
            ? Stream.merge(changes, Stream.fromEffect(Deferred.await(ready)))
            : changes;
        }),
      ).pipe(
        Stream.catchReason("PlatformError", "NotFound", () =>
          Stream.fromEffect(
            fileSystem
              .exists(accountKey)
              .pipe(Effect.repeat({ until: Boolean, schedule: Schedule.spaced("1 second") })),
          ).pipe(Stream.drain, Stream.concat(Stream.suspend(() => authChanges(true)))),
        ),
      );
    // A watch follows the folder it opened, so when the home is replaced, watch the new one.
    let homeWatched = false;
    const homeChanges = watchDirectoryReplacements(
      (ready) => watchDirectoryEntry(pathService.resolve(accountKey), ready),
      Stream.suspend(() => {
        const replaced = homeWatched;
        homeWatched = true;
        return authChanges(replaced).pipe(Stream.as(undefined), Stream.ignoreCause({ log: true }));
      }),
    );
    if (effectiveConfig.enabled) {
      yield* homeChanges.pipe(
        Stream.tap(() =>
          Effect.sync(() => {
            const previous = loginChanged;
            loginChanged = Deferred.makeUnsafe<void>();
            Deferred.doneUnsafe(previous, Exit.void);
          }),
        ),
        Stream.debounce(Duration.millis(250)),
        Stream.runForEach(() =>
          codexHelper.invalidateAll.pipe(
            Effect.andThen(snapshot.refresh),
            Effect.ignoreCause({ log: true }),
          ),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
      );
    }
    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd,
      consumeResetCredit,
      invalidateCaches: codexHelper.invalidateAll,
      // On Windows the idle helper locks the executable the updater must replace.
      beforeUpdate: codexHelper.invalidateAll,
      orchestrationAdapter,
      textGeneration,
      investigatesCheckout: true,
      ...(gatewayModels
        ? { refreshModels: () => gatewayModels.refresh, refreshModelsWhenUninstalled: true }
        : {}),
    } satisfies ProviderInstance;
  }),
};
