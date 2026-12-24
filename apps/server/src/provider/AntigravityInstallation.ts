// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest or free-space query.
import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import { providerArchiveTarCommand } from "@t3tools/shared/providerArchive";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as EffectAcpErrors from "effect-acp/errors";
import { lock } from "proper-lockfile";

import * as ServerConfig from "../config.ts";
import { antigravityServesCox, makeAntigravityAcpRuntime } from "./acp/AntigravityAcpSupport.ts";
import {
  buildAntigravityAcpSpawnInput,
  prepareAntigravityProfile,
} from "./antigravityAuthSupport.ts";
import {
  AntigravityCliManifest,
  antigravityCliManifestUrl,
  antigravityCliRelease,
  type AntigravityCliRelease,
} from "./antigravityRelease.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const DOWNLOAD_TIMEOUT = "45 minutes";
const DOWNLOAD_STALLED_RETRIES = 3;
const isInterruptedTransfer = (error: unknown): error is HttpClientError.HttpClientError =>
  HttpClientError.isHttpClientError(error) &&
  (error.reason._tag === "TransportError" || error.reason._tag === "DecodeError");
const VALIDATION_TIMEOUT = "90 seconds";
const RELEASE_CHECK_TIMEOUT = "30 seconds";
const FREE_SPACE_MARGIN = 256 * 1024 * 1024;
const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const RECORD_MAX_BYTES = 8 * 1024;
const RELEASE_RECORD = ".install-complete.json";
const CLI_ARCHIVE_MEMBER = "antigravity";
const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;
const LEGACY_RUNTIME_MESSAGE =
  "The Antigravity CLI is not installed. Cox now runs Google's agy CLI instead of the old ACP runtime. Install it in Antigravity setup.";

const ReleaseVersion = Schema.String.check(Schema.isPattern(RELEASE_VERSION_PATTERN));
const ActiveRelease = Schema.Struct({ version: ReleaseVersion });
const StoredActiveRelease = Schema.Union([
  ActiveRelease,
  Schema.Struct({ releaseId: Schema.String }),
]);
const InstalledRelease = Schema.Struct({
  version: ReleaseVersion,
  sha512: Schema.String,
  executable: Schema.Struct({ name: Schema.String, bytes: Schema.Number }),
});
type InstalledRelease = typeof InstalledRelease.Type;
const encodeActiveRelease = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
const encodeInstalledRelease = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));
const decodeInstalledRelease = Schema.decodeEffect(Schema.fromJsonString(InstalledRelease));

export class AntigravityInstallationError extends Schema.TaggedError<AntigravityInstallationError>()(
  "AntigravityInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}
const isInstallationError = Schema.is(AntigravityInstallationError);
const isAcpProcessExitedError = Schema.is(EffectAcpErrors.AcpProcessExitedError);

export interface AntigravityExecutable {
  readonly executablePath: string;
  readonly harnessPath: string | null;
  readonly source: "override" | "managed" | "path";
  readonly version: string | null;
  readonly managedVersionDirectory: string | null;
}

interface AntigravityInstallationService {
  readonly managedDirectory: string;
  readonly resolve: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError>;
  /** Hold the lease until the spawned process has exited. */
  readonly acquire: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError, Scope.Scope>;
  readonly latestVersion: Effect.Effect<string | null>;
  readonly start: Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, AntigravityInstallationError>;
}

export class AntigravityInstallation extends Context.Service<
  AntigravityInstallation,
  AntigravityInstallationService
>()("cox/provider/AntigravityInstallation") {
  static readonly layer = Layer.effect(
    AntigravityInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeAntigravityInstallation({ baseDir: config.baseDir });
    }),
  );
}

export interface AntigravityInstallationOptions {
  readonly baseDir: string;
  readonly validate?: (
    executable: AntigravityExecutable,
    expectedVersion: string,
  ) => Effect.Effect<void, AntigravityInstallationError, Scope.Scope>;
}

const installationError = (operation: string, detail: string, cause?: unknown) =>
  new AntigravityInstallationError({
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);

function executableNames(platform: NodeJS.Platform) {
  return platform === "win32"
    ? {
        executable: "agy_acp_server.exe",
        harness: "localharness_external.exe",
        cli: "antigravity.exe",
      }
    : { executable: "agy_acp_server.par", harness: "localharness_external", cli: "antigravity" };
}

function isAntigravityCli(...candidates: ReadonlyArray<string>) {
  return candidates.some((candidate) =>
    /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/iu.test(candidate.split(/[\\/]/u).at(-1) ?? ""),
  );
}

function isRunning(state: ProviderInstallState) {
  return (
    state.phase === "downloading" || state.phase === "extracting" || state.phase === "verifying"
  );
}

export const makeAntigravityInstallation = Effect.fn("AntigravityInstallation.make")(function* (
  options: AntigravityInstallationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const manifestUrl = antigravityCliManifestUrl(platform, arch);
  const names = executableNames(platform);
  const managedDirectory = path.join(
    options.baseDir,
    "tools",
    "antigravity-acp",
    `${platform}-${arch}`,
  );
  const versionsDirectory = path.join(managedDirectory, "versions");
  const activePath = path.join(managedDirectory, "active.json");
  const retryWhileWindowsHoldsHandles = <
    A,
    E extends PlatformError | AntigravityInstallationError,
    R,
  >(
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      Effect.retry({
        times: platform === "win32" ? 40 : 0,
        schedule: Schedule.spaced("250 millis"),
        while: (error) =>
          error._tag === "PlatformError" &&
          (error.reason._tag === "PermissionDenied" ||
            error.reason._tag === "Busy" ||
            error.reason._tag === "Unknown"),
      }),
    );
  const gate = yield* Semaphore.make(1);
  const leases = new Map<string, number>();
  // Only the detached root falls outside future removals. Never sweep another server's trees.
  let pendingRootRemoval: Effect.Effect<void, PlatformError> | undefined;
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  });

  const readRecord = Effect.fn("AntigravityInstallation.readRecord")(function* <A>(
    filePath: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(filePath);
    if (info.type !== "File" || Number(info.size) > RECORD_MAX_BYTES) {
      return yield* installationError(
        "resolve",
        "The managed runtime record is invalid. Reinstall Antigravity.",
      );
    }
    const contents = yield* fs.readFileString(filePath);
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(contents);
  });

  const executableFile = Effect.fn("AntigravityInstallation.executableFile")(function* (
    filePath: string,
    bytes?: number,
  ) {
    const info = yield* fs.stat(filePath).pipe(Effect.option);
    return (
      Option.isSome(info) &&
      info.value.type === "File" &&
      (bytes === undefined || Number(info.value.size) === bytes) &&
      (platform === "win32" || (info.value.mode & 0o111) !== 0)
    );
  });

  const isSymlink = Effect.fn("AntigravityInstallation.isSymlink")(function* (filePath: string) {
    return yield* fs.readLink(filePath).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  const isInsideDirectory = Effect.fn("AntigravityInstallation.isInsideDirectory")(function* (
    targetPath: string,
    rootDirectory: string,
  ) {
    const realRoot = yield* fs.realPath(rootDirectory).pipe(Effect.option);
    const realTarget = yield* fs.realPath(targetPath).pipe(Effect.option);
    if (Option.isNone(realRoot) || Option.isNone(realTarget)) return false;
    return (
      realTarget.value === realRoot.value ||
      realTarget.value.startsWith(`${realRoot.value}${path.sep}`)
    );
  });

  const hasSymlinkedManagedRoot = Effect.gen(function* () {
    return (yield* isSymlink(managedDirectory)) || (yield* isSymlink(versionsDirectory));
  });

  const holdsManagedRuntime = Effect.gen(function* () {
    if (pendingRootRemoval) return true;
    if (yield* hasSymlinkedManagedRoot) return true;
    if (!(yield* fs.exists(managedDirectory))) return false;
    const entries = yield* fs.readDirectory(managedDirectory).pipe(Effect.option);
    if (Option.isNone(entries)) return true;
    if (entries.value.some((entry) => entry !== "versions")) return true;
    if (!(yield* fs.exists(versionsDirectory))) return false;
    const versions = yield* fs.readDirectory(versionsDirectory).pipe(Effect.option);
    return Option.isNone(versions) || versions.value.length > 0;
  });

  const ensureRealManagedRoot = Effect.fn("AntigravityInstallation.ensureRealManagedRoot")(
    function* (operation: "install" | "activate" | "resolve") {
      if (yield* hasSymlinkedManagedRoot) {
        return yield* installationError(
          operation,
          "The managed Antigravity directory is a symbolic link. Remove it and reinstall.",
        );
      }
    },
  );

  const isLockContentionError = (cause: unknown) =>
    isInstallationError(cause) &&
    Predicate.isObject(cause.cause) &&
    Predicate.hasProperty(cause.cause, "code") &&
    cause.cause.code === "ELOCKED";

  type LockGuard = Effect.Effect<void, AntigravityInstallationError>;

  // Prevent the native CLI auto-updater from staging and replacing the managed binary in place.
  const lockReleaseDirectory = Effect.fn("AntigravityInstallation.lockReleaseDirectory")(function* (
    directory: string,
    executablePath: string,
    ensureLockHeld: LockGuard,
    strict: boolean,
  ) {
    if (platform === "win32") return;
    const recordPath = path.join(directory, RELEASE_RECORD);
    const apply = Effect.gen(function* () {
      if (
        (yield* hasSymlinkedManagedRoot) ||
        (yield* isSymlink(directory)) ||
        (yield* isSymlink(executablePath)) ||
        (yield* isSymlink(recordPath)) ||
        !(yield* isInsideDirectory(directory, versionsDirectory)) ||
        !(yield* isInsideDirectory(executablePath, directory)) ||
        !(yield* isInsideDirectory(recordPath, directory))
      ) {
        return yield* installationError(
          "activate",
          "The managed Antigravity runtime contains an unexpected symbolic link. Reinstall it.",
        );
      }
      yield* ensureLockHeld;
      yield* fs.chmod(executablePath, 0o555);
      yield* ensureLockHeld;
      yield* fs.chmod(recordPath, 0o400);
      yield* ensureLockHeld;
      yield* fs.chmod(directory, 0o500);
    });
    if (strict) {
      yield* apply;
    } else {
      yield* apply.pipe(Effect.ignore);
    }
  });

  const unlockDirectoryTree = Effect.fn("AntigravityInstallation.unlockDirectoryTree")(function* (
    directory: string,
    ensureLockHeld: LockGuard,
  ): Effect.fn.Return<void, AntigravityInstallationError> {
    if (platform === "win32") return;
    if (
      (yield* hasSymlinkedManagedRoot) ||
      (yield* isSymlink(directory)) ||
      !(yield* isInsideDirectory(directory, managedDirectory))
    ) {
      return;
    }
    const info = yield* fs.stat(directory).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") return;
    yield* ensureLockHeld;
    yield* fs.chmod(directory, 0o700).pipe(Effect.ignore);
    const entries = yield* fs.readDirectoryEntries(directory).pipe(Effect.orElseSucceed(() => []));
    for (const { name, type } of entries) {
      if (type === "Directory" || type === "Unknown")
        yield* unlockDirectoryTree(path.join(directory, name), ensureLockHeld);
    }
  });

  // A recursive delete cannot be cancelled. Detach the tree so a new lock owner can reuse its path.
  const removeManagedTree = Effect.fn("AntigravityInstallation.removeManagedTree")(function* (
    directory: string,
    ensureLockHeld: LockGuard,
  ) {
    const detached = path.join(path.dirname(directory), `.remove-${yield* random.uuidV4()}`);
    const removeDetached = fs
      .remove(detached, { recursive: true, force: true })
      .pipe(retryWhileWindowsHoldsHandles);
    const restoreForRetry = Effect.gen(function* () {
      if (directory === managedDirectory) {
        pendingRootRemoval = removeDetached;
        yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      }
      if ((yield* fs.exists(directory)) || (yield* isSymlink(directory))) return;
      yield* ensureLockHeld;
      yield* fs.rename(detached, directory);
      if (directory === managedDirectory) pendingRootRemoval = undefined;
    });
    yield* ensureLockHeld.pipe(
      Effect.andThen(fs.rename(directory, detached)),
      retryWhileWindowsHoldsHandles,
      Effect.andThen(
        removeDetached.pipe(Effect.onError(() => restoreForRetry.pipe(Effect.ignore))),
      ),
      Effect.catchIf(
        (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
        () => Effect.void,
      ),
      Effect.uninterruptible,
    );
  });

  const removeReleaseDirectory = Effect.fn("AntigravityInstallation.removeReleaseDirectory")(
    function* (directory: string, ensureLockHeld: LockGuard) {
      yield* unlockDirectoryTree(directory, ensureLockHeld);
      yield* removeManagedTree(directory, ensureLockHeld);
    },
  );

  // Serialize resolve, publish, activation, pruning, and removal across server instances sharing managedDirectory.
  // Locking managedDirectory places the lock directory beside it so remove() can delete managedDirectory safely.
  const withManagedLock = <A, E, R>(
    operation: "activate" | "remove" | "resolve",
    effect: (ensureLockHeld: LockGuard) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | AntigravityInstallationError, R> =>
    Effect.scoped(
      Effect.gen(function* () {
        const lostError = (cause?: unknown) =>
          installationError(
            operation,
            "Lost the lock on the managed Antigravity directory. Try again.",
            cause,
          );
        const lost = yield* Deferred.make<never, AntigravityInstallationError>();
        yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () =>
              lock(managedDirectory, {
                realpath: false,
                stale: 30_000,
                update: 10_000,
                retries: { retries: 60, minTimeout: 25, maxTimeout: 150 },
                onCompromised: (cause) => {
                  Deferred.doneUnsafe(lost, Effect.fail(lostError(cause)));
                },
              }),
            catch: (cause) =>
              installationError(
                operation,
                Predicate.isObject(cause) &&
                  Predicate.hasProperty(cause, "code") &&
                  cause.code === "ELOCKED"
                  ? "Another Antigravity installation is already in progress. Try again."
                  : "Could not lock the managed Antigravity directory. Try again.",
                cause,
              ),
          }),
          (release) =>
            Deferred.isDoneUnsafe(lost)
              ? Effect.void
              : Effect.promise(() => release().catch(() => undefined)),
        );
        const ensureLockHeld = Effect.suspend(() =>
          Deferred.isDoneUnsafe(lost) ? Deferred.await(lost) : Effect.void,
        );
        return yield* Effect.raceFirst(effect(ensureLockHeld), Deferred.await(lost));
      }),
    );

  const inspectManagedFile = Effect.fn("AntigravityInstallation.inspectManagedFile")(function* (
    filePath: string,
    expectedBytes: number,
  ) {
    if (yield* isSymlink(filePath)) return "incomplete" as const;
    const info = yield* fs.stat(filePath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (
      info === null ||
      info.type !== "File" ||
      (platform !== "win32" && (info.mode & 0o111) === 0)
    ) {
      return "incomplete" as const;
    }
    return Number(info.size) === expectedBytes ? ("ok" as const) : ("changed" as const);
  });

  const inspectRelease = Effect.fn("AntigravityInstallation.inspectRelease")(function* (
    version: string,
  ) {
    const incomplete = () =>
      ({
        _tag: "repairable",
        error: installationError(
          "resolve",
          "The managed Antigravity runtime is incomplete. Reinstall it.",
        ),
      }) as const;
    const invalidRecord = (cause?: unknown) =>
      ({
        _tag: "repairable",
        error: installationError(
          "resolve",
          "The managed runtime record is invalid. Reinstall Antigravity.",
          cause,
        ),
      }) as const;
    if ((yield* hasSymlinkedManagedRoot) || !RELEASE_VERSION_PATTERN.test(version)) {
      return incomplete();
    }
    const directory = path.join(versionsDirectory, version);
    if (yield* isSymlink(directory)) return incomplete();
    const directoryInfo = yield* fs.stat(directory).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (directoryInfo === null || directoryInfo.type !== "Directory") return incomplete();
    const recordPath = path.join(directory, RELEASE_RECORD);
    if (yield* isSymlink(recordPath)) return incomplete();
    const recordInfo = yield* fs.stat(recordPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (recordInfo === null) return incomplete();
    if (recordInfo.type !== "File" || Number(recordInfo.size) > RECORD_MAX_BYTES) {
      return invalidRecord();
    }
    const readResult = yield* fs.readFileString(recordPath).pipe(
      Effect.map((contents) => ({ _tag: "ok" as const, contents })),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed({ _tag: "missing" as const }),
      ),
      Effect.catchIf(
        (error) => error.reason._tag === "PermissionDenied",
        (error) => Effect.succeed({ _tag: "unreadable" as const, error }),
      ),
    );
    if (readResult._tag === "missing") return incomplete();
    if (readResult._tag === "unreadable") return invalidRecord(readResult.error);
    const decoded = yield* decodeInstalledRelease(readResult.contents).pipe(Effect.option);
    if (Option.isNone(decoded)) return invalidRecord();
    const record = decoded.value;
    if (
      record.version !== version ||
      record.executable.name !== names.cli ||
      !Number.isSafeInteger(record.executable.bytes) ||
      record.executable.bytes <= 0
    ) {
      return incomplete();
    }
    const executablePath = path.join(directory, record.executable.name);
    const executableStatus = yield* inspectManagedFile(executablePath, record.executable.bytes);
    if (executableStatus === "incomplete") return incomplete();
    if (executableStatus === "changed") {
      return {
        _tag: "repairable" as const,
        error: installationError(
          "resolve",
          "The managed Antigravity runtime changed on disk. Reinstall it in Antigravity setup.",
        ),
      };
    }
    return {
      _tag: "valid" as const,
      sha512: record.sha512,
      executable: {
        executablePath,
        harnessPath: null,
        source: "managed" as const,
        version: record.version,
        managedVersionDirectory: directory,
      } satisfies AntigravityExecutable,
    };
  });

  const completedRelease = Effect.fn("AntigravityInstallation.completedRelease")(function* (
    version: string,
  ) {
    const inspected = yield* inspectRelease(version);
    if (inspected._tag === "repairable") return yield* inspected.error;
    return inspected.executable;
  });

  // active.json can change outside this process (another server or a manual rollback). Keep the
  // in-memory state behind setup aligned with what resolves on disk.
  const syncManagedState = Effect.fn("AntigravityInstallation.syncManagedState")(function* (
    installed: AntigravityExecutable | null,
  ) {
    const canRemove = installed === null ? yield* holdsManagedRuntime : true;
    const next =
      installed === null
        ? { source: null, installedVersion: null, executablePath: null }
        : {
            source: "managed" as const,
            installedVersion: installed.version,
            executablePath: installed.executablePath,
          };
    const current = yield* SubscriptionRef.get(state);
    if (
      isRunning(current) ||
      ((current.source ?? null) === next.source &&
        current.installedVersion === next.installedVersion &&
        (current.executablePath ?? null) === next.executablePath &&
        current.canRemove === canRemove)
    ) {
      return;
    }
    yield* SubscriptionRef.update(state, (latest) =>
      isRunning(latest)
        ? latest
        : ({ ...latest, ...next, canRemove } satisfies ProviderInstallState),
    );
  });

  const readActiveVersion = readRecord(activePath, StoredActiveRelease).pipe(
    Effect.flatMap((active) =>
      "version" in active
        ? Effect.succeed(active.version)
        : Effect.fail(installationError("resolve", LEGACY_RUNTIME_MESSAGE)),
    ),
  );

  const isManagedVersionCandidate = Effect.fn("AntigravityInstallation.isManagedVersionCandidate")(
    function* (executablePath: string) {
      const realVersions = yield* fs.realPath(versionsDirectory).pipe(Effect.option);
      const directory = path.dirname(executablePath);
      return (
        Option.isSome(realVersions) &&
        path.dirname(directory) === realVersions.value &&
        RELEASE_VERSION_PATTERN.test(path.basename(directory))
      );
    },
  );

  const fromExternal = Effect.fn("AntigravityInstallation.fromExternal")(function* (
    candidate: string,
    source: "override" | "path",
  ) {
    if (!(yield* executableFile(candidate))) return null;
    const executablePath = yield* fs.realPath(candidate);
    if (yield* isManagedVersionCandidate(executablePath)) {
      const installed = yield* completedRelease(path.basename(path.dirname(executablePath)));
      return { ...installed, executablePath, source } satisfies AntigravityExecutable;
    }
    if (isAntigravityCli(candidate, executablePath)) {
      return {
        executablePath: candidate,
        harnessPath: null,
        source,
        version: null,
        managedVersionDirectory: null,
      } satisfies AntigravityExecutable;
    }
    const harnessPath = path.join(path.dirname(executablePath), names.harness);
    if (!(yield* executableFile(harnessPath))) return null;
    return {
      executablePath,
      harnessPath,
      source,
      version: null,
      managedVersionDirectory: null,
    } satisfies AntigravityExecutable;
  });

  // Resolve a verified external CLI outside versions/ without taking the managed lock, so a
  // read-only managed parent or active repair does not block unrelated external executables.
  const findVerifiedExternal = Effect.fn("AntigravityInstallation.findVerifiedExternal")(function* (
    candidates: ReadonlyArray<string>,
    source: "override" | "path",
  ) {
    for (const candidate of candidates) {
      if (!(yield* executableFile(candidate))) continue;
      const resolved = yield* fs.realPath(candidate).pipe(Effect.option);
      if (Option.isNone(resolved)) return null;
      const executablePath = resolved.value;
      if (yield* isManagedVersionCandidate(executablePath)) return null;
      if (isAntigravityCli(candidate, executablePath)) {
        return {
          executablePath: candidate,
          harnessPath: null,
          source,
          version: null,
          managedVersionDirectory: null,
        } satisfies AntigravityExecutable;
      }
      const harnessPath = path.join(path.dirname(executablePath), names.harness);
      if (yield* executableFile(harnessPath)) {
        return {
          executablePath,
          harnessPath,
          source,
          version: null,
          managedVersionDirectory: null,
        };
      }
    }
    return null;
  });

  const commandPath = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.map((resolved) => (resolved === null ? null : path.resolve(resolved))),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const commandCandidates = Effect.fn("AntigravityInstallation.commandCandidates")(function* (
    command: string,
    processEnvironment = environment,
  ) {
    if (command.includes("/") || command.includes("\\")) {
      const resolved = yield* commandPath(command, processEnvironment);
      return resolved === null ? [] : [resolved];
    }
    // Copy only what the PATH search reads: copying process.env scans the environment per key.
    const searchEnvironment: NodeJS.ProcessEnv = {};
    let pathValue: string | undefined;
    if (platform === "win32") {
      const keys = Object.keys(processEnvironment);
      const pathKey = keys.findLast((key) => key.toUpperCase() === "PATH");
      pathValue = pathKey === undefined ? undefined : processEnvironment[pathKey];
      for (const key of keys) {
        if (key.toUpperCase() === "PATHEXT") searchEnvironment[key] = processEnvironment[key];
      }
    } else {
      pathValue = processEnvironment.PATH;
    }
    const candidates: string[] = [];
    for (const directory of (pathValue ?? "").split(platform === "win32" ? ";" : ":")) {
      const entry = directory.trim().replace(/^"|"$/gu, "");
      if (entry.length === 0) continue;
      const resolved = yield* commandPath(command, { ...searchEnvironment, PATH: entry });
      if (resolved !== null) candidates.push(resolved);
    }
    return candidates;
  });

  const resolveUnlocked = Effect.fn("AntigravityInstallation.resolveUnlocked")(function* (
    binaryPath?: string,
    processEnvironment?: NodeJS.ProcessEnv,
  ) {
    const override = expandHomePath(binaryPath?.trim() ?? "", yield* HostProcess.HomeDirectory);
    if (override) {
      for (const candidate of yield* commandCandidates(override, processEnvironment)) {
        const selected = yield* fromExternal(candidate, "override");
        if (selected) return selected;
      }
      return yield* installationError(
        "resolve",
        "The custom Antigravity executable is missing or not executable, or it needs a localharness_external sibling. The agy CLI does not.",
      );
    }
    if (yield* fs.exists(activePath)) {
      yield* ensureRealManagedRoot("resolve");
      const installed = yield* completedRelease(yield* readActiveVersion);
      yield* syncManagedState(installed);
      return installed;
    }
    yield* syncManagedState(null);
    for (const command of [names.executable, "agy"]) {
      for (const candidate of yield* commandCandidates(command, processEnvironment)) {
        const selected = yield* fromExternal(candidate, "path");
        if (selected) return selected;
      }
    }
    return yield* installationError(
      "resolve",
      manifestUrl
        ? "The Antigravity CLI is not installed. Install it in this environment's provider settings or set a custom executable path."
        : `Google does not publish the Antigravity CLI for ${platform}-${arch}. Use a supported environment or a custom executable.`,
    );
  });

  const resolve: AntigravityInstallationService["resolve"] = Effect.fn(
    "AntigravityInstallation.resolve",
  )(
    function* (binaryPath?: string, processEnvironment?: NodeJS.ProcessEnv) {
      const override = expandHomePath(binaryPath?.trim() ?? "", yield* HostProcess.HomeDirectory);
      if (override) {
        const external = yield* findVerifiedExternal(
          yield* commandCandidates(override, processEnvironment),
          "override",
        );
        if (external !== null) return external;
      }
      const lookup = resolveUnlocked(binaryPath, processEnvironment);
      if (!(yield* fs.exists(managedDirectory))) return yield* lookup;
      return yield* withManagedLock("resolve", () => lookup).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (!override && !(yield* fs.exists(activePath))) {
              const external = yield* findVerifiedExternal(
                yield* commandCandidates("agy", processEnvironment),
                "path",
              );
              if (external !== null) return external;
            }
            return yield* cause;
          }),
        ),
      );
    },
    Effect.mapError(
      wrapFailure(
        "resolve",
        "Could not read the Antigravity installation. Reinstall it or set a custom executable path.",
      ),
    ),
  );

  const acquire = (binaryPath?: string, processEnvironment?: NodeJS.ProcessEnv) =>
    Effect.acquireRelease(
      gate.withPermit(
        Effect.gen(function* () {
          const executable = yield* resolve(binaryPath, processEnvironment);
          const directory = executable.managedVersionDirectory;
          if (directory) leases.set(directory, (leases.get(directory) ?? 0) + 1);
          return executable;
        }),
      ),
      (executable) =>
        gate.withPermit(
          Effect.sync(() => {
            const directory = executable.managedVersionDirectory;
            if (!directory) return;
            const remaining = (leases.get(directory) ?? 1) - 1;
            if (remaining > 0) leases.set(directory, remaining);
            else leases.delete(directory);
          }),
        ),
    );

  const validate =
    options.validate ??
    Effect.fn("AntigravityInstallation.validate")(
      function* (executable: AntigravityExecutable, expectedVersion: string) {
        const validationScope = yield* Effect.scope;
        const profileDirectory = yield* Effect.acquireRelease(
          fs.makeTempDirectory({ prefix: "t3-antigravity-validate-" }),
          (directory) =>
            fs.remove(directory, { recursive: true, force: true }).pipe(
              // Windows may retain DLL handles briefly after taskkill returns.
              Effect.retry({
                times: platform === "win32" ? 10 : 0,
                schedule: Schedule.spaced("100 millis"),
                while: (error) =>
                  error.reason._tag === "PermissionDenied" ||
                  error.reason._tag === "Busy" ||
                  error.reason._tag === "Unknown",
              }),
              Effect.orDie,
            ),
        );
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          platform,
          baseEnv: environment,
        });
        const runtime = yield* makeAntigravityAcpRuntime({
          spawn: buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd: profileDirectory,
            baseEnv: environment,
          }),
          cwd: profileDirectory,
          childProcessSpawner:
            platform === "win32"
              ? ChildProcessSpawner.make(
                  Effect.fnUntraced(function* (command) {
                    const child = yield* spawner.spawn(command);
                    // Stop PyInstaller's tree before ACP closes pipes; after launcher exit, taskkill cannot reach children holding DLLs open.
                    yield* Scope.addFinalizer(
                      validationScope,
                      child.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore),
                    );
                    return child;
                  }),
                )
              : spawner,
        });
        const initialized = yield* runtime.initialize();
        if (
          !["Antigravity ACP Server", "antigravity-acp"].includes(
            initialized.agentInfo?.name ?? "",
          ) ||
          initialized.agentInfo?.version !== expectedVersion ||
          // Antigravity 1.1.1 may report protocol 2 with legacy ACP; choose wire format from the response shape.
          (initialized.protocolVersion !== 1 && initialized.protocolVersion !== 2) ||
          initialized.agentCapabilities?.loadSession !== true ||
          !initialized.agentCapabilities.sessionCapabilities?.resume ||
          !initialized.agentCapabilities.auth?.logout ||
          !initialized.authMethods?.some((method) => method.id === "oauth-personal")
        ) {
          return yield* installationError(
            "verify",
            "The downloaded Antigravity CLI did not identify as the expected Google release.",
          );
        }
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.mapError((cause) => {
        if (isInstallationError(cause)) return cause;
        const detail =
          isAcpProcessExitedError(cause) &&
          /\b(?:AF_INET6|enforce_kernel_ipv6_support)\b/.test(cause.stderr ?? "")
            ? "Antigravity requires IPv6 socket support. Enable IPv6 in this environment. On WSL, remove ipv6.disable=1 from .wslconfig and run wsl --shutdown."
            : "The downloaded Antigravity CLI could not start in this environment.";
        return installationError("verify", detail, cause);
      }),
    );

  // Each update lands in its own directory. Keep versions still used by active sessions.
  const pruneInactiveReleasesBody = Effect.fn("AntigravityInstallation.pruneInactiveReleasesBody")(
    function* (ensureLockHeld: LockGuard) {
      if ((yield* isSymlink(managedDirectory)) || (yield* isSymlink(versionsDirectory))) return;
      const active = yield* readActiveVersion;
      for (const entry of yield* fs.readDirectory(versionsDirectory)) {
        if (entry === active || entry.startsWith(".")) continue;
        const directory = path.join(versionsDirectory, entry);
        if (leases.has(directory)) continue;
        yield* ensureLockHeld;
        yield* removeReleaseDirectory(directory, ensureLockHeld).pipe(Effect.ignore);
      }
    },
  );

  const runTar = Effect.fn("AntigravityInstallation.runTar")(function* (
    args: ReadonlyArray<string>,
  ) {
    const resolved = yield* resolveSpawnCommand(
      providerArchiveTarCommand(platform, environment),
      args,
    ).pipe(Effect.provideService(HostProcess.Platform, platform));
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, { shell: resolved.shell }),
    );
    const [output, , exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.runDrain),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) {
      return yield* installationError("extract", "Could not unpack the Antigravity CLI download.");
    }
    return output;
  }, Effect.scoped);

  const latestRelease = Effect.fn("AntigravityInstallation.latestRelease")(
    function* (url: string) {
      const manifest = yield* http
        .execute(HttpClientRequest.get(url))
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(AntigravityCliManifest)),
          Effect.timeout(RELEASE_CHECK_TIMEOUT),
        );
      const release = antigravityCliRelease(manifest, platform);
      if (release === null) {
        return yield* installationError(
          "release",
          "Google's Antigravity CLI release information is not in the expected format. Try again later.",
        );
      }
      if (!antigravityServesCox(release.version)) {
        return yield* installationError(
          "release",
          `The latest Antigravity CLI (${release.version}) is older than Cox supports. Try again later.`,
        );
      }
      return release;
    },
    Effect.mapError(
      wrapFailure(
        "release",
        "Could not check the latest Antigravity CLI release. Check your internet connection, then try again.",
      ),
    ),
  );

  const install = Effect.fn("AntigravityInstallation.install")(
    function* (release: AntigravityCliRelease) {
      yield* resolveNodeExecutable("Antigravity", environment).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.mapError((cause) =>
          installationError("verify", nodeRuntimeUnavailableMessage("Antigravity"), cause),
        ),
      );
      const report = (phase: ProviderInstallState["phase"], message: string | null) =>
        SubscriptionRef.update(state, (current) => ({ ...current, phase, message }));
      yield* ensureRealManagedRoot("install");
      yield* fs.makeDirectory(versionsDirectory, { recursive: true });
      yield* ensureRealManagedRoot("install");
      yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      const destination = path.join(versionsDirectory, release.version);
      const writeAndActivate = Effect.fn("AntigravityInstallation.writeAndActivate")(function* (
        pointerDirectory: string,
        ensureLockHeld: LockGuard,
      ) {
        yield* ensureRealManagedRoot("activate");
        const inspected = yield* inspectRelease(release.version);
        if (inspected._tag !== "valid" || inspected.sha512 !== release.sha512) {
          return yield* installationError(
            "activate",
            "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
          );
        }
        yield* lockReleaseDirectory(
          destination,
          inspected.executable.executablePath,
          ensureLockHeld,
          true,
        );
        const pointerPath = path.join(pointerDirectory, "contents.tmp");
        yield* ensureLockHeld;
        yield* fs.writeFileString(
          pointerPath,
          yield* encodeActiveRelease({ version: release.version }),
          { flag: "wx", mode: 0o600 },
        );
        yield* ensureLockHeld;
        yield* fs.rename(pointerPath, activePath);
        yield* pruneInactiveReleasesBody(ensureLockHeld).pipe(Effect.ignore);
        yield* SubscriptionRef.update(
          state,
          (current) =>
            ({
              ...current,
              phase: "succeeded",
              source: "managed",
              installedVersion: release.version,
              executablePath: inspected.executable.executablePath,
              message: null,
            }) satisfies ProviderInstallState,
        );
      });
      const activate = Effect.fn("AntigravityInstallation.activate")(
        function* () {
          const pointerDirectory = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: "active.json.",
          });
          yield* gate.withPermit(
            withManagedLock("activate", (ensureLockHeld) =>
              writeAndActivate(pointerDirectory, ensureLockHeld).pipe(Effect.uninterruptible),
            ),
          );
        },
        Effect.scoped,
        Effect.mapError(
          wrapFailure(
            "activate",
            "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
          ),
        ),
      );

      if ((yield* fs.exists(destination)) || (yield* isSymlink(destination))) {
        const existing = yield* inspectRelease(release.version);
        if (existing._tag === "valid" && existing.sha512 === release.sha512) {
          yield* report("verifying", "Checking the installed Antigravity CLI.");
          yield* validate(existing.executable, release.version).pipe(
            Effect.scoped,
            Effect.timeout(VALIDATION_TIMEOUT),
          );
          yield* activate();
          return;
        }
      }

      const staging = yield* fs.makeTempDirectoryScoped({
        directory: versionsDirectory,
        prefix: ".install-",
      });
      yield* Effect.addFinalizer(() =>
        unlockDirectoryTree(staging, Effect.void).pipe(Effect.ignore),
      );
      const downloadPath = path.join(
        staging,
        release.packaging === "tar.gz" ? "download.tar.gz" : "download.exe",
      );
      const runtimeDirectory = path.join(staging, "runtime");
      yield* fs.makeDirectory(runtimeDirectory);
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      const downloadAttempt = Effect.gen(function* () {
        const resumeFrom = (yield* fs.exists(downloadPath))
          ? Number((yield* fs.stat(downloadPath)).size)
          : 0;
        const request = HttpClientRequest.get(release.url);
        const response = yield* http
          .execute(
            resumeFrom > 0
              ? HttpClientRequest.setHeader(request, "range", `bytes=${resumeFrom}-`)
              : request,
          )
          .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
        // A server that ignores Range answers 200 with the whole file, so start over.
        const resumed =
          resumeFrom > 0 &&
          response.status === 206 &&
          response.headers["content-range"]?.startsWith(`bytes ${resumeFrom}-`) === true;
        downloadedBytes = resumed ? resumeFrom : 0;
        const contentLength = response.headers["content-length"];
        const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
        const expectedBytes =
          (contentEncoding === undefined || contentEncoding === "identity") &&
          contentLength !== undefined &&
          /^\d+$/u.test(contentLength)
            ? downloadedBytes + Number(contentLength)
            : null;
        if (expectedBytes !== null && expectedBytes > DOWNLOAD_MAX_BYTES) {
          return yield* installationError(
            "download",
            "The Antigravity CLI download is larger than expected. Nothing was installed.",
          );
        }
        const available = yield* Effect.tryPromise(() =>
          NodeFSP.statfs(versionsDirectory, { bigint: true }),
        ).pipe(Effect.option);
        const required = (expectedBytes ?? 0) * 4 + FREE_SPACE_MARGIN;
        if (
          Option.isSome(available) &&
          available.value.bavail * available.value.bsize < BigInt(required)
        ) {
          return yield* installationError(
            "download",
            `Antigravity needs at least ${Math.ceil(required / 1024 / 1024)} MiB of free space to install.`,
          );
        }
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          totalBytes: expectedBytes,
        }));
        const limit = expectedBytes ?? DOWNLOAD_MAX_BYTES;
        yield* response.stream.pipe(
          Stream.tap((chunk) =>
            Effect.gen(function* () {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > limit) {
                return yield* installationError(
                  "download",
                  "The Antigravity CLI download exceeded its expected size. Nothing was installed.",
                );
              }
              const now = yield* Clock.currentTimeMillis;
              if (now - lastProgressAt >= 250) {
                lastProgressAt = now;
                yield* SubscriptionRef.update(state, (current) => ({
                  ...current,
                  downloadedBytes,
                }));
              }
            }),
          ),
          Stream.run(fs.sink(downloadPath, { flag: resumed ? "a" : "w", mode: 0o600 })),
        );
        if (expectedBytes !== null && downloadedBytes !== expectedBytes) {
          return yield* installationError(
            "download",
            "The Antigravity CLI download was incomplete. Nothing was installed.",
          );
        }
      });
      // A dropped connection resumes right away while bytes keep arriving; attempts
      // that make no progress back off and give up after DOWNLOAD_STALLED_RETRIES.
      const downloadWithRetry = (stalledAttempts: number): typeof downloadAttempt =>
        Effect.suspend(() => {
          const before = downloadedBytes;
          return downloadAttempt.pipe(
            Effect.catchIf(isInterruptedTransfer, (error) => {
              const stalled = downloadedBytes > before ? 0 : stalledAttempts + 1;
              return stalled > DOWNLOAD_STALLED_RETRIES
                ? Effect.fail(error)
                : Effect.sleep(Duration.seconds(2 ** stalled - 1)).pipe(
                    Effect.andThen(downloadWithRetry(stalled)),
                  );
            }),
          );
        });
      yield* downloadWithRetry(0).pipe(
        Effect.timeout(DOWNLOAD_TIMEOUT),
        Effect.mapError((cause) =>
          HttpClientError.isHttpClientError(cause) || Cause.isTimeoutError(cause)
            ? installationError(
                "download",
                "Could not download the Antigravity CLI. Check your network connection and try again.",
                cause,
              )
            : cause,
        ),
      );
      yield* SubscriptionRef.update(state, (current) => ({ ...current, downloadedBytes }));
      const hash = NodeCrypto.createHash("sha512");
      yield* fs
        .stream(downloadPath)
        .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
      if (hash.digest("hex") !== release.sha512) {
        return yield* installationError(
          "download",
          "The Antigravity CLI download failed its SHA-512 check. Nothing was installed.",
        );
      }

      const executablePath = path.join(runtimeDirectory, names.cli);
      if (release.packaging === "tar.gz") {
        yield* report("extracting", "Extracting the verified Antigravity CLI.");
        const entries = (yield* runTar(["-tzf", downloadPath])).split(/\r?\n/u).filter(Boolean);
        const types = (yield* runTar(["-tvzf", downloadPath])).split(/\r?\n/u).filter(Boolean);
        if (
          entries.length !== 1 ||
          entries[0] !== CLI_ARCHIVE_MEMBER ||
          types.length !== 1 ||
          !types[0]?.startsWith("-")
        ) {
          return yield* installationError(
            "extract",
            "The Antigravity CLI archive contains unexpected entries. Nothing was installed.",
          );
        }
        yield* runTar(["-xzf", downloadPath, "-C", runtimeDirectory, CLI_ARCHIVE_MEMBER]);
        yield* fs.remove(downloadPath);
      } else {
        yield* fs.rename(downloadPath, executablePath);
      }
      if ((yield* isSymlink(executablePath)) || (yield* fs.stat(executablePath)).type !== "File") {
        return yield* installationError(
          "extract",
          "The Antigravity CLI archive did not contain a regular executable. Nothing was installed.",
        );
      }
      if (platform !== "win32") yield* fs.chmod(executablePath, 0o755);
      if (platform === "darwin" && arch === "x64") {
        const exitCode = yield* spawner
          .spawn(
            ChildProcess.make("/usr/bin/codesign", ["--force", "--sign", "-", executablePath], {
              stdout: "ignore",
              stderr: "ignore",
            }),
          )
          .pipe(
            Effect.flatMap((child) => child.exitCode),
            Effect.scoped,
          );
        if (exitCode !== 0) {
          return yield* installationError(
            "extract",
            "Could not prepare the Antigravity CLI for this Mac. Check that codesign is available.",
          );
        }
      }
      yield* report("verifying", "Checking the downloaded Antigravity CLI.");
      yield* validate(
        {
          executablePath,
          harnessPath: null,
          source: "managed",
          version: release.version,
          managedVersionDirectory: runtimeDirectory,
        },
        release.version,
      ).pipe(Effect.scoped, Effect.timeout(VALIDATION_TIMEOUT));
      const record: InstalledRelease = {
        version: release.version,
        sha512: release.sha512,
        executable: { name: names.cli, bytes: Number((yield* fs.stat(executablePath)).size) },
      };
      yield* fs.writeFileString(
        path.join(runtimeDirectory, RELEASE_RECORD),
        yield* encodeInstalledRelease(record),
        { flag: "wx", mode: 0o600 },
      );
      // Lock files read-only before publishing; the directory itself is locked after cross-parent rename
      // because macOS requires write permission on a moved directory to update its `..` entry.
      if (platform !== "win32") {
        yield* fs.chmod(executablePath, 0o555);
        yield* fs.chmod(path.join(runtimeDirectory, RELEASE_RECORD), 0o400);
      }
      const published = yield* Effect.scoped(
        Effect.gen(function* () {
          const pointerDirectory = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: "active.json.",
          });
          return yield* gate.withPermit(
            withManagedLock("activate", (ensureLockHeld) =>
              Effect.gen(function* () {
                yield* ensureRealManagedRoot("activate");
                const rename = (from: string, to: string) =>
                  ensureLockHeld.pipe(
                    Effect.andThen(fs.rename(from, to)),
                    retryWhileWindowsHoldsHandles,
                  );
                const destinationExisted =
                  (yield* fs.exists(destination)) || (yield* isSymlink(destination));
                if (!destinationExisted) {
                  const renameError = yield* rename(runtimeDirectory, destination).pipe(
                    Effect.as(null),
                    Effect.catch((cause) => Effect.succeed(cause)),
                  );
                  if (renameError === null) {
                    const activateError = yield* writeAndActivate(
                      pointerDirectory,
                      ensureLockHeld,
                    ).pipe(
                      Effect.as(null),
                      Effect.catch((cause) => Effect.succeed(cause)),
                    );
                    if (activateError !== null) {
                      yield* removeReleaseDirectory(destination, ensureLockHeld).pipe(
                        Effect.ignore,
                      );
                      return yield* activateError;
                    }
                    return { _tag: "published" as const };
                  }
                  if (isInstallationError(renameError)) return yield* renameError;
                  if (!(yield* fs.exists(destination)) && !(yield* isSymlink(destination))) {
                    return yield* installationError(
                      "activate",
                      "Could not publish the Antigravity runtime. The previous release is unchanged. Try again.",
                      renameError,
                    );
                  }
                }
                const inspected = yield* inspectRelease(release.version);
                if (inspected._tag === "valid" && inspected.sha512 === release.sha512) {
                  return { _tag: "existing" as const, executable: inspected.executable };
                }
                // acquire() cannot lease a broken release, but an already-running session may hold one.
                if (leases.has(destination)) {
                  return yield* installationError(
                    "activate",
                    "Stop Antigravity sessions and sign-in flows before reinstalling its managed runtime.",
                  );
                }
                // Move the damaged release aside into staging so failure can restore it.
                const displaced = path.join(staging, "displaced");
                yield* unlockDirectoryTree(destination, ensureLockHeld);
                yield* rename(destination, displaced).pipe(
                  Effect.mapError(
                    wrapFailure(
                      "activate",
                      "Could not replace the damaged Antigravity runtime. Check for open processes and try again.",
                    ),
                  ),
                );
                const publishError = yield* rename(runtimeDirectory, destination).pipe(
                  Effect.as(null),
                  Effect.catch((cause) => Effect.succeed(cause)),
                );
                if (publishError !== null) {
                  if (isInstallationError(publishError)) return yield* publishError;
                  const restored = yield* rename(displaced, destination).pipe(
                    Effect.as(true),
                    Effect.orElseSucceed(() => false),
                  );
                  return yield* installationError(
                    "activate",
                    restored
                      ? "Could not replace the damaged Antigravity runtime. The previous files were restored. Try again."
                      : "Could not replace the damaged Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
                    publishError,
                  );
                }
                const activateError = yield* writeAndActivate(
                  pointerDirectory,
                  ensureLockHeld,
                ).pipe(
                  Effect.as(null),
                  Effect.catch((cause) => Effect.succeed(cause)),
                );
                if (activateError !== null) {
                  yield* ensureLockHeld;
                  const rolledBack = yield* Effect.gen(function* () {
                    yield* removeReleaseDirectory(destination, ensureLockHeld);
                    yield* rename(displaced, destination);
                  }).pipe(
                    Effect.as(true),
                    Effect.orElseSucceed(() => false),
                  );
                  return yield* installationError(
                    "activate",
                    rolledBack
                      ? "Could not activate the repaired Antigravity runtime. The previous files were restored. Try again."
                      : "Could not activate the repaired Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
                    activateError,
                  );
                }
                return { _tag: "published" as const };
              }).pipe(
                Effect.mapError((error) =>
                  isInstallationError(error)
                    ? error
                    : installationError(
                        "activate",
                        "Could not publish the Antigravity runtime. The previous release is unchanged. Try again.",
                        error,
                      ),
                ),
                Effect.uninterruptible,
              ),
            ),
          );
        }),
      );
      if (published._tag === "existing") {
        yield* validate(published.executable, release.version).pipe(
          Effect.scoped,
          Effect.timeout(VALIDATION_TIMEOUT),
        );
        yield* activate();
      }
    },
    Effect.scoped,
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Antigravity. Check free disk space and directory access, then try again.",
      ),
    ),
  );

  const start = gate
    .withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current)) return current;
        if (!manifestUrl) {
          return yield* installationError(
            "start",
            `Google does not publish the Antigravity CLI for ${platform}-${arch}. Use a supported remote environment or a custom executable.`,
          );
        }
        const operationId = yield* random.uuidV4();
        const next: ProviderInstallState = {
          ...current,
          operationId,
          phase: "downloading",
          downloadedBytes: 0,
          totalBytes: null,
          message: "Checking the latest Antigravity CLI release.",
        };
        yield* SubscriptionRef.set(state, next);
        const work = latestRelease(manifestUrl).pipe(
          Effect.tap((release) =>
            SubscriptionRef.update(state, (value) => ({
              ...value,
              version: release.version,
              message: "Downloading Google's official Antigravity CLI.",
            })),
          ),
          Effect.flatMap(install),
          Effect.onError((cause) =>
            SubscriptionRef.update(state, (value) => {
              if (value.operationId !== operationId || value.phase === "succeeded") return value;
              const error = Cause.findErrorOption(cause);
              const cancelled = Cause.hasInterruptsOnly(cause);
              return {
                ...value,
                phase: cancelled ? "cancelled" : "failed",
                message: cancelled
                  ? "Installation cancelled. The previous runtime is unchanged."
                  : Option.isSome(error)
                    ? error.value.detail
                    : "Could not finish the Antigravity installation. Check disk space and directory access.",
              } satisfies ProviderInstallState;
            }),
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (running?.operationId === operationId) running = undefined;
            }),
          ),
        );
        const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
        running = { operationId, fiber };
        return next;
      }).pipe(Effect.uninterruptible),
    )
    .pipe(Effect.mapError(wrapFailure("start", "Could not start the Antigravity installation.")));

  const cancel = Effect.fn("AntigravityInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* installationError(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const remove = Effect.fn("AntigravityInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases.size > 0) {
            return yield* installationError(
              "remove",
              "Stop Antigravity sessions and sign-in flows before removing its managed runtime.",
            );
          }
          if (pendingRootRemoval) {
            yield* pendingRootRemoval;
            pendingRootRemoval = undefined;
          }
          if ((yield* fs.exists(managedDirectory)) || (yield* isSymlink(managedDirectory))) {
            const homeDirectory = yield* HostProcess.HomeDirectory;
            yield* withManagedLock("remove", (ensureLockHeld) =>
              Effect.gen(function* () {
                const managedIsSymlink = yield* isSymlink(managedDirectory);
                if (!managedIsSymlink) {
                  const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
                  if (Option.isSome(realManaged)) {
                    for (const binaryPath of protectedBinaryPaths) {
                      const trimmed = binaryPath.trim();
                      if (!trimmed) continue;
                      const selected = yield* resolveUnlocked(trimmed).pipe(Effect.option);
                      if (Option.isSome(selected) && selected.value.managedVersionDirectory) {
                        return yield* installationError(
                          "remove",
                          "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                        );
                      }
                      const expanded = expandHomePath(trimmed, homeDirectory);
                      const resolved = yield* fs.realPath(expanded).pipe(Effect.option);
                      const candidate = Option.getOrElse(resolved, () => path.resolve(expanded));
                      if (candidate.startsWith(`${realManaged.value}${path.sep}`)) {
                        return yield* installationError(
                          "remove",
                          "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                        );
                      }
                    }
                  }
                  if (!(yield* isSymlink(versionsDirectory))) {
                    yield* unlockDirectoryTree(versionsDirectory, ensureLockHeld);
                  }
                }
                yield* removeManagedTree(managedDirectory, ensureLockHeld);
              }),
            );
          }
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                totalBytes: null,
                installedVersion: null,
                executablePath: null,
                source: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove the managed Antigravity runtime. Check for open processes and try again.",
      ),
    ),
  );

  yield* Effect.gen(function* () {
    const canRemove = yield* holdsManagedRuntime;
    yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove }));
    if (!(yield* fs.exists(activePath))) return;
    yield* gate.withPermit(
      withManagedLock("activate", (ensureLockHeld) =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(activePath))) {
            const canRemove = yield* holdsManagedRuntime;
            yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove }));
            return;
          }
          yield* ensureRealManagedRoot("activate");
          const active = yield* readRecord(activePath, StoredActiveRelease);
          if (!("version" in active)) {
            yield* SubscriptionRef.update(state, (current) => ({
              ...current,
              message: LEGACY_RUNTIME_MESSAGE,
            }));
            return;
          }
          const installed = yield* completedRelease(active.version);
          if (installed.managedVersionDirectory !== null) {
            yield* lockReleaseDirectory(
              installed.managedVersionDirectory,
              installed.executablePath,
              ensureLockHeld,
              false,
            );
          }
          yield* SubscriptionRef.update(state, (current) => ({
            ...current,
            installedVersion: installed.version,
            executablePath: installed.executablePath,
            source: "managed" as const,
          }));
        }),
      ),
    );
  }).pipe(
    Effect.catch((cause) =>
      isLockContentionError(cause)
        ? Effect.void
        : SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                phase: "failed",
                message: isInstallationError(cause)
                  ? cause.detail
                  : "The managed Antigravity runtime is incomplete. Remove it and reinstall.",
              }) satisfies ProviderInstallState,
          ),
    ),
  );

  return AntigravityInstallation.of({
    managedDirectory,
    resolve,
    acquire,
    latestVersion: manifestUrl
      ? latestRelease(manifestUrl).pipe(
          Effect.tap((release) =>
            SubscriptionRef.update(state, (value) =>
              isRunning(value) ? value : { ...value, version: release.version },
            ),
          ),
          Effect.map((release) => release.version),
          Effect.orElseSucceed(() => null),
        )
      : Effect.succeed(null),
    start,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    remove,
  });
});

export const managedAntigravityMaintenance = (
  installation: AntigravityInstallation["Service"],
): ProviderMaintenanceCapabilities => ({
  ...makeManualOnlyProviderMaintenanceCapabilities({ provider: DRIVER, packageName: null }),
  lookupLatestVersion: installation.latestVersion,
  latestVersionCacheKey: "antigravity-cli-manifest",
});
