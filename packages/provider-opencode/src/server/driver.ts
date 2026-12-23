import { ProviderDriverKind, settingsSecretLiteral } from "@t3tools/contracts";
import { OpenCodeSettings } from "../settings.ts";
import * as Cause from "effect/Cause";
import * as Queue from "effect/Queue";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as OpenCode2TextGeneration from "./v2/textGeneration.ts";
import { makeOpenCodeTextGeneration } from "./textGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as OpenCodeAdapterV2 from "./adapter.ts";
import * as OpenCode2AdapterV2 from "./v2/adapter.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { openCodeUsageReader, type OpenCodeUsageReaderEnv } from "./usage.ts";
import { readOpenCodeGoUsageLimits } from "./usageLimits.ts";
import { withUsageAccess } from "@t3tools/provider-core/server/usageLimits";
import { loadOpenCode2Catalog } from "./openCode2Catalog.ts";
import { loadOpenCode2Agents, withOpenCode2Agents } from "./openCode2Agents.ts";
import { makeOpenCodeInstallation } from "./installation.ts";
import { withOpenCodeModelDefaults } from "./modelDefaults.ts";
import {
  checkOpenCodeProviderStatus,
  followOpenCode2Scans,
  loadOpenCode2Workspace,
  makeOpenCode2ModelLoader,
  makeOpenCode2CatalogWatch,
  withOpenCode2Catalog,
  type OpenCode2Model,
  makePendingOpenCodeProvider,
  openCode2CommandsToServerProviderSlashCommands,
  openCode2SkillsToServerProviderSkills,
  openCodeSkillsToServerProviderSkills,
  openCodeCommandsToServerProviderSlashCommands,
} from "./status.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import {
  makeOpenCodeRuntimeProbe,
  probeOpenCodeRuntime,
  type ProbedOpenCode,
} from "./versionProbe.ts";
import * as OpenCodeServerOwner from "./OpenCodeServerOwner.ts";
import * as OpenCode2Client from "./v2/OpenCode2Client.ts";
import * as OpenCode2Server from "./v2/OpenCode2Server.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  mergeProviderInstanceEnvironment,
  scopeModelServiceEnvironment,
} from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
const decodeOpenCodeSettings = Schema.decodeSync(OpenCodeSettings);

const DRIVER_KIND = ProviderDriverKind.make("opencode");

function openCodeNativeHome(commandPath: string): string | undefined {
  const slashed = commandPath.replaceAll("\\", "/");
  const suffix = /\/\.opencode\/bin\/opencode(?:\.exe)?$/i.exec(slashed);
  if (!suffix) return undefined;
  const home = slashed.slice(0, suffix.index);
  return home === "" || /^[a-z]:$/i.test(home) ? home + "/" : home;
}

/** Update only within the installed package generation; 2.x converts the shared database in place. */
export const openCodeUpdateFor = (generation: ProbedOpenCode["generation"]) =>
  makePackageManagedProviderMaintenanceResolver({
    provider: DRIVER_KIND,
    npmPackageName: generation === "v2" ? "@opencode/cli" : "opencode-ai",
    nativeUpdate: {
      args: ["upgrade", "--method", "curl"],
      isCommandPath: (commandPath) => openCodeNativeHome(commandPath) !== undefined,
      requiresCommandPath: true,
      env: (context) => ({
        ...context.env,
        HOME:
          openCodeNativeHome(context.realCommandPath) ??
          openCodeNativeHome(context.resolvedCommandPath),
      }),
    },
    mise: { tool: "opencode", upgrade: generation === "v2" },
  });

type OpenCodeRuntimeProbe = Effect.Success<
  ReturnType<typeof makeOpenCodeRuntimeProbe<OpenCodeRuntime.OpenCodeRuntimeError>>
>;

function byOpenCodeRuntime<A, E, R, PE>(
  probed: Effect.Effect<ProbedOpenCode | undefined, PE>,
  paths: { readonly v1: Effect.Effect<A, E, R>; readonly v2: Effect.Effect<A, E, R> },
): Effect.Effect<A, E, R> {
  return probed.pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.flatMap((result) => (result?.generation === "v2" ? paths.v2 : paths.v1)),
  );
}

// Hot reads use the last successful probe; session opens await it to select the correct protocol.
function selectOpenCodeRuntimeAdapter(input: {
  readonly probe: OpenCodeRuntimeProbe;
  readonly v1: ProviderAdapter.ProviderAdapterV2["Service"];
  readonly v2: ProviderAdapter.ProviderAdapterV2["Service"];
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  const pick = <PE>(probed: Effect.Effect<ProbedOpenCode | undefined, PE>) =>
    byOpenCodeRuntime(probed, { v1: Effect.succeed(input.v1), v2: Effect.succeed(input.v2) });
  const hot = pick(Effect.map(input.probe.lastSuccess, Option.getOrUndefined));
  return {
    instanceId: input.v1.instanceId,
    driver: DRIVER_KIND,
    getCapabilities: Effect.fn("OpenCodeDriver.getCapabilities")(function* () {
      const probed = Option.getOrUndefined(yield* input.probe.lastSuccess);
      const adapter = yield* pick(Effect.succeed(probed));
      const capabilities = yield* adapter.getCapabilities();
      return {
        ...capabilities,
        turns: {
          ...capabilities.turns,
          supportsNativeGoals:
            capabilities.turns.supportsNativeGoals ??
            (probed?.generation === "v2" && compareSemverVersions(probed.version, "2.2.5") >= 0),
        },
      };
    }),
    planSelectionTransition: (transition) =>
      Effect.flatMap(hot, (adapter) => adapter.planSelectionTransition(transition)),
    openSession: (session) =>
      Effect.flatMap(pick(input.probe.get), (adapter) => adapter.openSession(session)),
  };
}

function selectOpenCodeRuntimeTextGeneration(
  probe: OpenCodeRuntimeProbe,
  v1: ProviderTextGeneration,
  v2: ProviderTextGeneration,
): ProviderTextGeneration {
  return {
    generateCommitMessage: (input) =>
      byOpenCodeRuntime(probe.get, {
        v1: v1.generateCommitMessage(input),
        v2: v2.generateCommitMessage(input),
      }),
    generatePrContent: (input) =>
      byOpenCodeRuntime(probe.get, {
        v1: v1.generatePrContent(input),
        v2: v2.generatePrContent(input),
      }),
    generateBranchName: (input) =>
      byOpenCodeRuntime(probe.get, {
        v1: v1.generateBranchName(input),
        v2: v2.generateBranchName(input),
      }),
    generateThreadTitle: (input) =>
      byOpenCodeRuntime(probe.get, {
        v1: v1.generateThreadTitle(input),
        v2: v2.generateThreadTitle(input),
      }),
    generateReviewGuide: (input) =>
      byOpenCodeRuntime(probe.get, {
        v1: v1.generateReviewGuide(input),
        v2: v2.generateReviewGuide(input),
      }),
  };
}

export type OpenCodeDriverEnv =
  | OpenCodeAdapterV2.OpenCodeAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | OpenCodeRuntime.OpenCodeRuntime
  | Path.Path;

export const OpenCodeDriver: ProviderDriver<
  OpenCodeSettings,
  OpenCodeDriverEnv,
  OpenCodeUsageReaderEnv
> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "OpenCode",
    supportsMultipleInstances: true,
  },
  configSchema: OpenCodeSettings,
  defaultConfig: (): OpenCodeSettings => decodeOpenCodeSettings({}),
  usage: openCodeUsageReader,
  create: Effect.fn("OpencodeDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment: instanceEnvironment,
    modelService,
    enabled,
    usageAccess = Effect.succeed(false),
    config,
  }) {
    const environment =
      modelService === undefined
        ? withOpenCodeModelDefaults(config, instanceEnvironment, yield* HostProcess.Environment)
        : instanceEnvironment;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const openCodeRuntime = yield* OpenCodeRuntime.OpenCodeRuntime;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const host = yield* ProviderHost.ProviderHost;
    const installation = yield* makeOpenCodeInstallation({
      instanceId,
      baseDir: host.paths.baseDir,
      binaryPath: config.binaryPath,
      serverUrl: config.serverUrl,
      environment: yield* mergeProviderInstanceEnvironment(environment),
      onChanged: Effect.suspend((): Effect.Effect<void> => snapshot.refresh.pipe(Effect.asVoid)),
    });
    const processEnv = installation.environment;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const stampSnapshot: typeof stampIdentity = (draft) =>
      stampIdentity({
        ...draft,
        setup: {
          canInstall: installation.canInstall,
          canAuthenticate: false,
          documentationUrl: "https://opencode.ai/v2/docs/",
        },
      });
    const effectiveConfig = {
      ...config,
      enabled,
      serverPassword: settingsSecretLiteral(config.serverPassword),
    } satisfies OpenCodeSettings;
    const runtimeProbe = yield* makeOpenCodeRuntimeProbe(
      probeOpenCodeRuntime(effectiveConfig, processEnv).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, openCodeRuntime),
      ),
    );
    const noUpdate = makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
    });
    const maintenanceFor = (probed: typeof runtimeProbe.get) =>
      probed.pipe(
        Effect.map((result) => result.generation),
        Effect.option,
        Effect.flatMap((generation) =>
          Option.isNone(generation)
            ? Effect.succeed(noUpdate)
            : resolveProviderMaintenanceCapabilitiesEffect(openCodeUpdateFor(generation.value), {
                binaryPath: effectiveConfig.binaryPath,
                env: processEnv,
                npmCacheDir: pathService.join(host.paths.providerStatusCacheDir, "npm"),
              }).pipe(
                Effect.map((capabilities) =>
                  capabilities.update?.executable === installation.executablePath
                    ? makeManualOnlyProviderMaintenanceCapabilities({
                        provider: DRIVER_KIND,
                        packageName: "@opencode/cli",
                        installPath: installation.executablePath,
                      })
                    : capabilities,
                ),
              ),
        ),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
    const cachedMaintenance = yield* makeCachedProviderMaintenanceResolution(
      maintenanceFor(runtimeProbe.get),
    );
    const resolveMaintenance = (options?: { readonly fresh?: boolean }) =>
      !effectiveConfig.enabled
        ? Effect.succeed(noUpdate)
        : options?.fresh === true
          ? runtimeProbe.refresh.pipe(
              Effect.ignore,
              Effect.andThen(cachedMaintenance({ fresh: true })),
            )
          : cachedMaintenance();
    const openCodeV1Adapter = yield* OpenCodeAdapterV2.OpenCodeAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment: [
        ...environment,
        { name: installation.pathKey, value: processEnv[installation.pathKey]!, sensitive: false },
      ],
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build OpenCode orchestration adapter.",
            cause,
          }),
      ),
    );
    const openCode2Client = yield* OpenCode2Client.make.pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    const makeOpenCode2Server = (environment: NodeJS.ProcessEnv) =>
      OpenCode2Server.make({
        binaryPath: effectiveConfig.binaryPath,
        serverUrl: effectiveConfig.serverUrl,
        serverPassword: effectiveConfig.serverPassword,
        directory: host.paths.cwd,
        environment,
        disableBackgroundCompaction: Effect.gen(function* () {
          const runtime = yield* runtimeProbe.lastSuccess;
          if (Option.isNone(runtime) || compareSemverVersions(runtime.value.version, "2.3.1") < 0) {
            return false;
          }
          return !(yield* host.settings.get).backgroundCompactionEnabled;
        }).pipe(Effect.orElseSucceed(() => true)),
      }).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, openCodeRuntime),
        Effect.provideService(SecureRandom.SecureRandom, random),
        Effect.provideService(OpenCode2Client.OpenCode2Client, openCode2Client),
      );
    const openCode2Server = yield* makeOpenCode2Server(processEnv);
    const orchestrationAdapter = selectOpenCodeRuntimeAdapter({
      probe: runtimeProbe,
      v1: openCodeV1Adapter,
      v2: yield* OpenCode2AdapterV2.make(
        instanceId,
        processEnv.COX_MODEL_SERVICE_KEY
          ? {
              sessionServer: (input) =>
                makeOpenCode2Server(
                  scopeModelServiceEnvironment(processEnv, input.providerSessionId),
                ),
            }
          : undefined,
      ).pipe(Effect.provideService(OpenCode2Server.OpenCode2Server, openCode2Server)),
    });
    const catalogWatch = yield* makeOpenCode2CatalogWatch();
    const followCatalog = ({ client, events, url }: OpenCode2Server.OpenCode2Connection) =>
      catalogWatch.follow(url, events, loadOpenCode2Catalog(client, host.paths.cwd));
    const scannedByConnection = new WeakMap<OpenCode2Server.OpenCode2Connection, Set<string>>();
    const scannedDirectories = (connection: OpenCode2Server.OpenCode2Connection) => {
      const existing = scannedByConnection.get(connection);
      if (existing !== undefined) return existing;
      const scanned = new Set<string>();
      scannedByConnection.set(connection, scanned);
      return scanned;
    };
    const skillRescans = yield* Queue.unbounded<string, Cause.Done>();
    yield* Effect.addFinalizer(() => Queue.end(skillRescans));
    const skillUpdates = new Map<string, number>();
    const listed = new Map<string, string>();
    const followScans = Effect.fn("OpenCodeDriver.followScans")(function* (
      connection: OpenCode2Server.OpenCode2Connection,
    ) {
      if (following.has(connection)) return;
      following.add(connection);
      const scanned = scannedDirectories(connection);
      const subscribed = yield* Deferred.make<void>();
      yield* connection.events.pipe(
        Effect.tap(() => Deferred.succeed(subscribed, undefined)),
        Effect.flatMap((events) =>
          followOpenCode2Scans(
            events.pipe(
              Stream.tap((event) => {
                const directory = "location" in event ? event.location?.directory : undefined;
                if (
                  event.type !== "skill.updated" ||
                  directory === undefined ||
                  !scanned.has(directory)
                )
                  return Effect.void;
                skillUpdates.set(directory, (skillUpdates.get(directory) ?? 0) + 1);
                const cwd = listed.get(directory);
                return cwd === undefined
                  ? Effect.void
                  : Queue.offer(skillRescans, cwd).pipe(Effect.asVoid);
              }),
            ),
            (directory) =>
              Effect.sync(() => {
                scanned.add(directory);
              }),
          ),
        ),
        Effect.scoped,
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            following.delete(connection);
          }).pipe(Effect.andThen(Deferred.succeed(subscribed, undefined))),
        ),
        Effect.forkIn(driverScope, { startImmediately: true }),
      );
      yield* Deferred.await(subscribed);
    });
    const following = new WeakSet<OpenCode2Server.OpenCode2Connection>();
    const driverScope = yield* Effect.scope;
    yield* Stream.runForEach(openCode2Server.connections, (connection) =>
      followScans(connection).pipe(Effect.andThen(followCatalog(connection))),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    const loadOpenCode2Models = yield* makeOpenCode2ModelLoader(
      openCode2Server.withConnection((connection) =>
        followCatalog(connection).pipe(
          Effect.andThen(loadOpenCode2Catalog(connection.client, host.paths.cwd)),
        ),
      ),
    );
    const listOpenCode2Agents = (cwd: string) =>
      openCode2Server
        .withConnection(({ client }) => loadOpenCode2Agents(client, cwd))
        .pipe(
          Effect.option,
          Effect.tap((inventory) =>
            inventory._tag === "None"
              ? Effect.logWarning("Could not discover OpenCode agents.")
              : Effect.void,
          ),
        );
    const listOpenCode2Workspace = (cwd: string) =>
      openCode2Server.withConnection((connection) =>
        Effect.gen(function* () {
          yield* followScans(connection);
          const { client, events } = connection;
          const directory = pathService.resolve(cwd);
          const location = { directory };
          const seen = scannedDirectories(connection);
          const scanned = yield* Deferred.make<void>();
          const stream = yield* events.pipe(Effect.option);
          if (stream._tag === "Some") {
            yield* followOpenCode2Scans(stream.value, (completed) =>
              completed === directory
                ? Deferred.succeed(scanned, undefined).pipe(Effect.asVoid)
                : Effect.void,
            ).pipe(Effect.forkScoped({ startImmediately: true }));
          }
          const wasListed = listed.has(directory);
          let skillUpdatesBeforeRead = 0;
          const workspace = yield* loadOpenCode2Workspace(
            Effect.sync(() => {
              skillUpdatesBeforeRead = skillUpdates.get(directory) ?? 0;
            }).pipe(
              Effect.andThen(
                Effect.all(
                  {
                    skills: client.skill.list({ location }).pipe(Effect.map((list) => list.data)),
                    commands: client.command
                      .list({ location })
                      .pipe(Effect.map((list) => list.data)),
                  },
                  { concurrency: "unbounded" },
                ),
              ),
            ),
            Effect.suspend(() => (seen.has(directory) ? Effect.void : Deferred.await(scanned))),
            stream._tag === "None" || seen.has(directory),
          );
          seen.add(directory);
          listed.set(directory, cwd);
          // The listener rescans a listed location itself; a first read may miss what it announced.
          if (!wasListed && (skillUpdates.get(directory) ?? 0) !== skillUpdatesBeforeRead) {
            yield* Queue.offer(skillRescans, cwd);
          }
          return workspace;
        }).pipe(Effect.scoped),
      );
    const serverOwner = yield* OpenCodeServerOwner.make({
      binaryPath: effectiveConfig.binaryPath,
      directory: host.paths.cwd,
      ...(effectiveConfig.serverPassword ? { serverPassword: effectiveConfig.serverPassword } : {}),
      environment: processEnv,
    });
    const textGeneration = selectOpenCodeRuntimeTextGeneration(
      runtimeProbe,
      yield* makeOpenCodeTextGeneration(effectiveConfig).pipe(
        Effect.provideService(OpenCodeServerOwner.OpenCodeServerOwner, serverOwner),
      ),
      yield* OpenCode2TextGeneration.make().pipe(
        Effect.provideService(OpenCode2Server.OpenCode2Server, openCode2Server),
      ),
    );

    // Reads OpenCode's auth.json and credential table for the Go key.
    const legacyUsageLimits = withUsageAccess(
      usageAccess,
      readOpenCodeGoUsageLimits({
        enabled: effectiveConfig.enabled,
        serverUrl: effectiveConfig.serverUrl,
        environment: processEnv,
      }),
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(Digest.Digest, digest),
    );
    let unsupportedUsageVersion: string | undefined;
    const checkUsageLimits = Effect.gen(function* () {
      if (!effectiveConfig.enabled) return yield* legacyUsageLimits;
      const runtime = yield* runtimeProbe.get;
      if (runtime.generation === "v1" || runtime.version === unsupportedUsageVersion)
        return yield* legacyUsageLimits;
      const limits = yield* openCode2Server.withConnection(
        (connection) =>
          connection.usageLimits?.(connection.external ? undefined : host.paths.cwd) ?? Effect.void,
      );
      if (limits === undefined) unsupportedUsageVersion = runtime.version;
      if (limits !== undefined && limits.unavailable?.reason !== "unsupported") return limits;
      // Without a Console workspace the server reports nothing, but a local Go key still has usage.
      const legacy = yield* legacyUsageLimits;
      return limits !== undefined && legacy.unavailable?.reason === "unsupported" ? limits : legacy;
    }).pipe(
      // Each inner stage (version probe, server startup/verify, usage HTTP reads) bounds itself,
      // so cold starts and probe-timeout overrides are not cut off at 10s.
      Effect.catch(() =>
        Effect.map(DateTime.now, (now) => ({
          checkedAt: DateTime.formatIso(now),
          windows: [],
          unavailable: {
            reason: "probeFailed" as const,
            message: "OpenCode could not read workspace usage.",
          },
        })),
      ),
    );
    const checkProvider = Effect.all(
      {
        provider: checkOpenCodeProviderStatus(
          effectiveConfig,
          host.paths.cwd,
          runtimeProbe.refresh,
          loadOpenCode2Models,
          listOpenCode2Agents(host.paths.cwd).pipe(
            Effect.map(Option.getOrElse(() => ({ agents: [] }))),
          ),
        ).pipe(
          Effect.annotateLogs({ providerInstanceId: instanceId }),
          Effect.annotateSpans({ providerInstanceId: instanceId }),
        ),
        usageLimits: checkUsageLimits,
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ provider, usageLimits }) => ({ ...provider, usageLimits })),
      Effect.map(stampSnapshot),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(OpenCodeServerOwner.OpenCodeServerOwner, serverOwner),
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, openCodeRuntime),
    );
    // The CLI writes its full JSON inventory to stdout, but the Bun-compiled binary does not
    // flush more than one 64KB pipe buffer to a non-TTY stdout, so the piped output arrives
    // truncated and unparseable — which degrades to an empty skill list and poisons the workspace
    // snapshot the `$` picker reads.
    const loadWorkspaceInventory = (
      client: Parameters<typeof OpenCodeRuntime.loadOpenCodeCommands>[0],
    ) =>
      Effect.all(
        {
          skills: openCodeRuntime.loadOpenCodeSkills(client),
          commandInventory: OpenCodeRuntime.loadOpenCodeCommands(client).pipe(
            Effect.timeoutOption("10 seconds"),
            Effect.map((commands) => ({
              commands: Option.getOrElse(commands, () => []),
              slashCommandsPending: Option.isNone(commands),
            })),
            // SDK errors leave command discovery to the provider's health.
            Effect.orElseSucceed(() => ({
              commands: [],
              slashCommandsPending: undefined,
            })),
          ),
        },
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(({ skills, commandInventory }) => ({
          skills,
          ...commandInventory,
        })),
      );
    const loadWorkspaceForCwd = (cwd: string) =>
      effectiveConfig.serverUrl.trim().length > 0
        ? Effect.scoped(
            Effect.gen(function* () {
              const server = yield* openCodeRuntime.connectToOpenCodeServer({
                binaryPath: effectiveConfig.binaryPath,
                directory: cwd,
                serverUrl: effectiveConfig.serverUrl,
                ...(effectiveConfig.serverPassword
                  ? { serverPassword: effectiveConfig.serverPassword }
                  : {}),
                environment: processEnv,
              });
              const client = openCodeRuntime.createOpenCodeSdkClient({
                baseUrl: server.url,
                directory: cwd,
                ...(effectiveConfig.serverPassword
                  ? { serverPassword: effectiveConfig.serverPassword }
                  : {}),
              });
              return yield* loadWorkspaceInventory(client);
            }),
          )
        : serverOwner.withServer((server) =>
            loadWorkspaceInventory(
              openCodeRuntime.createOpenCodeSdkClient({
                baseUrl: server.url,
                directory: cwd,
                ...(server.serverPassword !== undefined
                  ? { serverPassword: server.serverPassword }
                  : {}),
              }),
            ),
          );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<OpenCodeSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      checkProviderOnSettingsChange: () => false,
      // A failed or still-loading catalog must recover without a manual
      // refresh. Healthy instances need no recurring server starts.
      refreshOnInterval: (snapshot) =>
        snapshot.enabled &&
        snapshot.installed &&
        snapshot.status !== "ready" &&
        snapshot.auth.status === "unknown",
      initialSnapshot: (settings) =>
        makePendingOpenCodeProvider(settings.provider).pipe(Effect.map(stampSnapshot)),
      checkProvider,
      checkUsageLimits,
      recoverUsageOnInterval: true,
      // Starts no OpenCode 2 server only to reread limits: they refresh while a session keeps
      // one up, and whenever the Usage page asks.
      refreshUsageOnInterval: Effect.gen(function* () {
        const runtime = yield* runtimeProbe.lastSuccess;
        const server =
          Option.isSome(runtime) &&
          runtime.value.generation === "v2" &&
          runtime.value.version !== unsupportedUsageVersion;
        if (server && !(yield* openCode2Server.isRunning)) return undefined;
        return yield* checkUsageLimits;
      }),
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) => {
        let enriched = snapshot;
        let catalog: ReadonlyArray<OpenCode2Model> | undefined;
        // Each publication replaces the whole snapshot, so both sources publish their combination.
        const publishing = Semaphore.makeUnsafe(1);
        const publish = publishing.withPermit(
          Effect.suspend(() =>
            publishSnapshot(
              catalog === undefined
                ? enriched
                : withOpenCode2Catalog(enriched, effectiveConfig, catalog),
            ),
          ),
        );
        return Effect.all(
          [
            resolveMaintenance().pipe(
              Effect.flatMap((maintenanceCapabilities) =>
                enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
                  enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
                }),
              ),
              Effect.provideService(HttpClient.HttpClient, httpClient),
              Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
              Effect.flatMap((enrichedSnapshot) => {
                enriched = enrichedSnapshot;
                return publish;
              }),
            ),
            Stream.runForEach(catalogWatch.changes, (listed) => {
              catalog = listed;
              return publish;
            }),
          ],
          { concurrency: "unbounded", discard: true },
        );
      },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build OpenCode snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      listsWorkspaceModels: true,
      snapshotForCwd: (cwd) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : byOpenCodeRuntime(runtimeProbe.get, {
              v2: Effect.all([
                snapshot.getSnapshot,
                listOpenCode2Agents(cwd),
                listOpenCode2Workspace(cwd).pipe(
                  Effect.timeout("20 seconds"),
                  Effect.mapError(
                    (cause) =>
                      new ProviderDriverError({
                        driver: DRIVER_KIND,
                        instanceId,
                        detail: `Failed to list OpenCode commands and skills for '${cwd}'`,
                        cause,
                      }),
                  ),
                ),
              ]).pipe(
                Effect.map(([machineSnapshot, agents, { skills, commands }]) => ({
                  ...machineSnapshot,
                  models:
                    agents._tag === "None"
                      ? machineSnapshot.models
                      : machineSnapshot.models.map((model) => ({
                          ...model,
                          capabilities: withOpenCode2Agents(model.capabilities, agents.value),
                        })),
                  ...(agents._tag === "None"
                    ? {}
                    : {
                        optionDescriptors: withOpenCode2Agents(null, agents.value)
                          .optionDescriptors,
                      }),
                  skills: openCode2SkillsToServerProviderSkills(skills),
                  slashCommands: openCode2CommandsToServerProviderSlashCommands(commands),
                  // A finished scan lists at least the built-ins. None means it
                  // timed out, so the registry decides from the provider's health.
                  slashCommandsPending: commands.length > 0 ? false : undefined,
                })),
              ),
              v1: Effect.all([
                snapshot.getSnapshot,
                loadWorkspaceForCwd(cwd).pipe(Effect.timeout("20 seconds")),
              ]).pipe(
                Effect.map(([machineSnapshot, { skills, commands, slashCommandsPending }]) => ({
                  ...machineSnapshot,
                  skills: openCodeSkillsToServerProviderSkills(skills),
                  slashCommands: openCodeCommandsToServerProviderSlashCommands(commands),
                  slashCommandsPending,
                })),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER_KIND,
                      instanceId,
                      detail: `Failed to probe OpenCode commands and skills for '${cwd}'`,
                      cause,
                    }),
                ),
              ),
            }),
      workspaceRescans: Stream.fromQueue(skillRescans),
      invalidateCaches: openCode2Server.forget,
      // On Windows a running server locks the executable the installer must replace.
      beforeUpdate: Effect.all([serverOwner.closeIdle, openCode2Server.closeIdle], {
        concurrency: "unbounded",
        discard: true,
      }),
      orchestrationAdapter,
      textGeneration,
      installation,
    } satisfies ProviderInstance;
  }),
};
