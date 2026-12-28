import type { ServerProvider, ServerProviderUsageLimits } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  makeProviderSnapshotSettingsSource,
  haveProviderSnapshotSettingsChanged,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { makePiInstallation, makePiTextGeneration } from "@t3tools/provider-pi/server";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { OmoSettings } from "../settings.ts";
import { OMO_DRIVER, OmoAdapterDriver, type OmoAdapterEnv } from "./adapter.ts";
import {
  makeOmoRuntimeConfiguration,
  OMO_INSTALL_SPEC,
  OMO_MINIMUM_VERSION,
  type OmoRuntimeConfiguration,
} from "./configuration.ts";
import { initialOmoSnapshot, checkOmoStatus } from "./status.ts";
import { buildOmoLaunch, materializeOmoExtension } from "./extension.ts";
import { makeOmoRpcConnection } from "./runtime.ts";
import { omoUsageReader, type OmoUsageReaderEnv } from "./usage.ts";
const decodeOmoSettings = Schema.decodeSync(OmoSettings);

export type OmoDriverEnv =
  | OmoAdapterEnv
  | SecureRandom.SecureRandom
  | Path.Path
  | FileSystem.FileSystem
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ProviderHost.ProviderHost;

export const OmoDriver: ProviderDriver<OmoSettings, OmoDriverEnv, OmoUsageReaderEnv> = {
  driverKind: OMO_DRIVER,
  metadata: { displayName: "OMO Native", supportsMultipleInstances: true },
  usage: omoUsageReader,
  configSchema: OmoSettings,
  defaultConfig: () => decodeOmoSettings({}),
  create: (input) =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const http = yield* HttpClient.HttpClient;
      const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
      let runtimeConfiguration: OmoRuntimeConfiguration | undefined;
      const installation = yield* makePiInstallation({
        instanceId: input.instanceId,
        baseDir: host.paths.baseDir,
        binaryPath: input.config.binaryPath,
        environment: yield* mergeProviderInstanceEnvironment(input.environment),
        onChanged: Effect.suspend((): Effect.Effect<void> => {
          const refreshed =
            runtimeConfiguration === undefined
              ? Effect.void
              : runtimeConfiguration.refresh().pipe(Effect.asVoid, Effect.ignore);
          return refreshed.pipe(Effect.andThen(snapshot.refresh), Effect.asVoid);
        }),
        runtime: {
          driver: "omo",
          command: "omo",
          label: "OMO Native",
          packageName: "omo-ai",
          version: OMO_INSTALL_SPEC,
          minimumVersion: OMO_MINIMUM_VERSION,
        },
      });
      const configuration = yield* makeOmoRuntimeConfiguration({
        settings: { ...input.config, enabled: input.enabled },
        environment: installation.environment,
        baseDir: host.paths.baseDir,
        instanceId: input.instanceId,
      });
      runtimeConfiguration = configuration;
      const config = configuration.settings;
      const environment = configuration.environment;
      const extensionPath = config.enabled
        ? yield* materializeOmoExtension(host.paths.providerStatusCacheDir)
        : undefined;
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: OMO_DRIVER,
        instanceId: input.instanceId,
      });
      const stamp = (draft: ServerProviderDraft): ServerProvider => ({
        ...draft,
        instanceId: input.instanceId,
        driver: OMO_DRIVER,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.accentColor ? { accentColor: input.accentColor } : {}),
        continuation: { groupKey: continuationIdentity.continuationKey },
        setup: {
          canInstall: !input.config.binaryPath || input.config.binaryPath === "omo",
          canAuthenticate: false,
          documentationUrl: "https://github.com/code-yeongyu/oh-my-openagent",
        },
      });
      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(config);
      const maintenance = makeManualOnlyProviderMaintenanceCapabilities({
        provider: OMO_DRIVER,
        packageName: "omo-ai",
      });
      const liveLimits = yield* Ref.make<ServerProviderUsageLimits | undefined>(undefined);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<OmoSettings>>({
        resolveMaintenance: () => Effect.succeed(maintenance),
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (settings) =>
          initialOmoSnapshot(settings.provider).pipe(Effect.map(stamp)),
        checkUsageLimits: Ref.get(liveLimits),
        checkProvider: Effect.suspend(() =>
          checkOmoStatus(
            configuration.settings,
            configuration.environment,
            host.paths.cwd,
            extensionPath,
            configuration,
          ),
        ).pipe(
          Effect.flatMap((draft) =>
            Ref.get(liveLimits).pipe(
              Effect.map((limits) =>
                draft.usageLimits === undefined && limits !== undefined
                  ? { ...draft, usageLimits: limits }
                  : draft,
              ),
            ),
          ),
          Effect.map(stamp),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
        enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
          enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenance, {
            enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
          }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
            Effect.flatMap(publishSnapshot),
          ),
        retryFailedCheck: (snapshot) => snapshot.auth.status === "unknown",
      });
      const adapter = yield* OmoAdapterDriver.create(
        {
          ...input,
          config,
          runtimeConfiguration: configuration,
          environment: [
            ...input.environment,
            {
              name: installation.pathKey,
              value: environment[installation.pathKey]!,
              sensitive: false,
            },
          ],
        },
        (reading) =>
          Ref.update(liveLimits, (previous) => {
            if (previous === undefined) return reading;
            const newer = Date.parse(reading.checkedAt) >= Date.parse(previous.checkedAt);
            const windows = new Map(
              [...previous.windows, ...reading.windows].map((window) => [window.id, window]),
            );
            return {
              checkedAt: newer ? reading.checkedAt : previous.checkedAt,
              windows: [...windows.values()],
            };
          }).pipe(Effect.andThen(snapshot.refreshUsage?.() ?? Effect.void), Effect.ignore),
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const textGeneration = yield* makePiTextGeneration(config, environment, {
        label: "OMO Native",
        connect: makeOmoRpcConnection,
        buildLaunch: buildOmoLaunch,
      });
      return {
        instanceId: input.instanceId,
        driverKind: OMO_DRIVER,
        continuationIdentity,
        displayName: input.displayName,
        accentColor: input.accentColor,
        enabled: input.enabled,
        snapshot,
        snapshotForCwd: (cwd) =>
          !config.enabled
            ? snapshot.getSnapshot
            : Effect.all([
                snapshot.getSnapshot,
                Effect.suspend(() =>
                  checkOmoStatus(
                    configuration.settings,
                    configuration.environment,
                    cwd,
                    extensionPath,
                    configuration,
                  ),
                ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
              ]).pipe(
                Effect.map(([current, workspace]) => ({
                  ...current,
                  slashCommands: workspace.slashCommands,
                  skills: workspace.skills,
                  slashCommandsPending: false,
                })),
              ),
        orchestrationAdapter: adapter,
        textGeneration,
        installation,
      } satisfies ProviderInstance;
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: OMO_DRIVER,
            instanceId: input.instanceId,
            detail: "Failed to initialize OMO Native.",
            cause,
          }),
      ),
    ),
};
