import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
  resolveLatestProviderVersion,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { probeCursorSkills } from "@t3tools/provider-cursor/server/skills";
import { CursorCliSettings } from "../settings.ts";
import {
  CURSOR_CLI_DEFAULT_COMMAND,
  CURSOR_CLI_DOCUMENTATION_URL,
  CURSOR_CLI_DRIVER_KIND,
} from "./acpSupport.ts";
import { CursorCliAdapterV2Driver, type CursorCliAdapterV2DriverEnv } from "./adapter.ts";
import { makeCursorCliAuth } from "./auth.ts";
import { withoutAmbientGrokSettings } from "./grokEnvironment.ts";
import { runGrokBuildAutoUpdate } from "./grokRuntimeLifecycle.ts";
import { compareGrokBuildVersions, makeCursorCliInstallation } from "./installation.ts";
import { buildInitialCursorCliProviderSnapshot, checkCursorCliProviderStatus } from "./status.ts";
import { makeCursorCliTextGeneration } from "./textGeneration.ts";

const decodeCursorCliSettings = Schema.decodeSync(CursorCliSettings);
/** Migrate only old defaults; an explicit custom path is never changed. */
export function migrateDefaultGrokBinaryPath(binaryPath: string): string {
  return binaryPath === "cursor-agent" || binaryPath === "" ? "grok" : binaryPath;
}

export type CursorCliDriverEnv =
  | CursorCliAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path;

export const CursorCliDriver: ProviderDriver<CursorCliSettings, CursorCliDriverEnv> = {
  driverKind: CURSOR_CLI_DRIVER_KIND,
  metadata: {
    displayName: "Grok Build",
    supportsMultipleInstances: true,
  },
  configSchema: CursorCliSettings,
  defaultConfig: (): CursorCliSettings => decodeCursorCliSettings({}),
  create: Effect.fn("CursorCliDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const http = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const home = yield* HostProcess.HomeDirectory;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(migrateDefaultGrokBinaryPath(config.binaryPath), home),
    } satisfies CursorCliSettings;
    // The retired Grok ACP runtime used the user's ~/.grok. Do not silently re-use its
    // account/session store. An explicit GROK_HOME is an opt-in to another native store.
    const configuredGrokHome = environment
      .find((row) => row.name.toUpperCase() === "GROK_HOME")
      ?.value?.trim();
    const managedGrokHome = path.join(
      host.paths.stateDir,
      "grok-build",
      Buffer.from(instanceId, "utf8").toString("hex"),
    );
    const grokHome = configuredGrokHome
      ? path.resolve(host.paths.cwd, expandHomePath(configuredGrokHome, home))
      : managedGrokHome;
    if (enabled && !configuredGrokHome) {
      yield* fileSystem.makeDirectory(grokHome, { recursive: true, mode: 0o700 }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: CURSOR_CLI_DRIVER_KIND,
              instanceId,
              detail: "Could not create Cox's private Grok Build state directory.",
              cause,
            }),
        ),
      );
    }
    const instanceEnvironment = [
      ...environment.filter(
        (row) => !["GROK_HOME", "GROK_AUTH_PATH"].includes(row.name.toUpperCase()),
      ),
      { name: "GROK_HOME", value: grokHome, sensitive: false },
      { name: "GROK_AUTH_PATH", value: path.join(grokHome, "auth.json"), sensitive: false },
    ];
    const processBaseEnv = withoutAmbientGrokSettings(yield* HostProcess.Environment);
    const installation = yield* makeCursorCliInstallation({
      instanceId,
      baseDir: host.paths.baseDir,
      binaryPath: effectiveConfig.binaryPath,
      environment: yield* mergeProviderInstanceEnvironment(instanceEnvironment, processBaseEnv),
      onChanged: Effect.suspend((): Effect.Effect<void> => snapshot.refresh.pipe(Effect.asVoid)),
    });
    const processEnv = installation.environment;
    const usesApiKey = Boolean(processEnv.XAI_API_KEY?.trim());
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: CURSOR_CLI_DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: CURSOR_CLI_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const stampSnapshot = (draft: Parameters<typeof stampIdentity>[0]) =>
      stampIdentity({
        ...draft,
        setup: {
          canAuthenticate: !usesApiKey,
          canInstall: effectiveConfig.binaryPath === CURSOR_CLI_DEFAULT_COMMAND,
          documentationUrl: CURSOR_CLI_DOCUMENTATION_URL,
        },
        auth: { ...draft.auth, canLogout: !usesApiKey },
      });
    const auth = yield* makeCursorCliAuth({
      instanceId,
      settings: effectiveConfig,
      enabled,
      environment: processEnv,
      canStart: installation.isInstalling.pipe(Effect.map((installing) => !installing)),
      onChanged: Effect.suspend((): Effect.Effect<void> => snapshot.refresh.pipe(Effect.asVoid)),
    });
    const orchestrationAdapter = yield* CursorCliAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment: [
        ...instanceEnvironment,
        { name: installation.pathKey, value: processEnv[installation.pathKey]!, sensitive: false },
      ],
      enabled,
      config: effectiveConfig,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CURSOR_CLI_DRIVER_KIND,
            instanceId,
            detail: "Failed to build the Grok Build orchestration adapter.",
            cause,
          }),
      ),
    );
    const textGeneration = yield* makeCursorCliTextGeneration(effectiveConfig, processEnv);
    const checkProvider = checkCursorCliProviderStatus(
      effectiveConfig,
      processEnv,
      host.paths.cwd,
    ).pipe(
      Effect.map(stampSnapshot),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    // No generic updater: only the verified, private Cox installer may replace a binary.
    const maintenance: ProviderMaintenanceCapabilities = {
      ...makeManualOnlyProviderMaintenanceCapabilities({
        provider: CURSOR_CLI_DRIVER_KIND,
        packageName: null,
      }),
      lookupLatestVersion: installation.latestVersion,
      latestVersionCacheKey: "grok-build-2-stable",
      compareVersions: compareGrokBuildVersions,
    };
    const resolveMaintenance = () => Effect.succeed(maintenance);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CursorCliSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialCursorCliProviderSnapshot(settings.provider).pipe(Effect.map(stampSnapshot)),
      checkProvider,
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenance) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenance, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap(publishSnapshot),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CURSOR_CLI_DRIVER_KIND,
            instanceId,
            detail: "Failed to build the Grok Build provider snapshot.",
            cause,
          }),
      ),
    );

    if (effectiveConfig.enabled && effectiveConfig.autoUpdate) {
      const automaticallyUpdate = runGrokBuildAutoUpdate({
        shouldCheck: Effect.gen(function* () {
          if (!(yield* host.shouldRunBackgroundWork({ type: "provider-status", instanceId })))
            return false;
          const settings = yield* snapshotSettings.getSettings.pipe(
            Effect.orElseSucceed(() => null),
          );
          return settings?.enableProviderUpdateChecks === true;
        }),
        canAutoUpdate: installation.canAutoUpdate,
        managedVersion: installation.managedVersion,
        latestVersion: resolveLatestProviderVersion(maintenance).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
        ),
        start: installation.start,
      }).pipe(Effect.ignore);
      yield* Effect.sleep("1 minute").pipe(
        Effect.andThen(automaticallyUpdate),
        Effect.repeat(Schedule.spaced("30 minutes")),
        Effect.forkScoped,
      );
    }

    return {
      instanceId,
      driverKind: CURSOR_CLI_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd: (cwd) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : Effect.all([
              snapshot.getSnapshot,
              probeCursorSkills(cwd, processEnv).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: CURSOR_CLI_DRIVER_KIND,
                      instanceId,
                      detail: `Failed to discover Cursor skills for '${cwd}'`,
                      cause,
                    }),
                ),
              ),
            ]).pipe(Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills }))),
      orchestrationAdapter,
      textGeneration,
      auth,
      installation,
    } satisfies ProviderInstance;
  }),
};
