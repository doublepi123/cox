import * as NodeServices from "@effect/platform-node/NodeServices";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import { check, lock } from "proper-lockfile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

export interface ProviderMaintenanceCommandCoordinatorShape<E> {
  readonly withCommandLock: <A, R>(input: {
    readonly targetKey: string;
    readonly lockKey: string;
    readonly onQueued?: Effect.Effect<void, E, R>;
    readonly run: Effect.Effect<A, E, R>;
  }) => Effect.Effect<A, E, R>;
}

class MachineLockError extends Schema.TaggedError<MachineLockError>()("MachineLockError", {
  cause: Schema.optional(Schema.Unknown),
}) {}

const lockDirectory = () =>
  `${process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? "/tmp"}/cox-provider-updates`;
const hash = (value: string) => hashTelemetryId(value).slice(0, 32);
const machineLockFile = (path: Path.Path, lockKey: string) =>
  path.join(lockDirectory(), hash(lockKey));

const acquireMachineLock = (fileSystem: FileSystem.FileSystem, path: Path.Path, lockKey: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const file = machineLockFile(path, lockKey);
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
      return yield* Effect.tryPromise({
        try: () => lock(file, { realpath: false, stale: 30_000, update: 10_000 }),
        catch: (cause) => new MachineLockError({ cause }),
      });
    }),
    (unlock) => Effect.promise(() => unlock().catch(() => undefined)),
  );

const isMachineLockError = Schema.is(MachineLockError);
const heldByInstaller = (error: unknown) =>
  isMachineLockError(error) &&
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause &&
  error.cause.code === "ELOCKED";

export const runUnlessUpdating = Effect.fn("runUnlessUpdating")(function* <E, R>(
  key: string,
  run: Effect.Effect<void, E, R>,
) {
  const available = yield* acquireMachineLock(
    yield* FileSystem.FileSystem,
    yield* Path.Path,
    key,
  ).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      heldByInstaller(error)
        ? Effect.succeed(false)
        : Effect.logWarning("Could not lock provider refresh", error).pipe(Effect.as(false)),
    ),
  );
  if (available) yield* run;
  return available;
}, Effect.scoped);

const withMachineLock = <A, E, R>(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  lockKey: string,
  run: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      while (true) {
        const result = yield* acquireMachineLock(fileSystem, path, lockKey).pipe(Effect.result);
        if (result._tag === "Success") break;
        if (!heldByInstaller(result.failure)) {
          yield* Effect.logWarning("Could not lock provider installation", result.failure);
          break;
        }
        yield* Effect.sleep("250 millis");
      }
      return yield* run;
    }),
  );

const WORK_LEASE_PREFIX = "work-";
const WORK_LEASE_STALE_MS = 60_000;

export const workLease = Effect.fn("providerMaintenanceCommandCoordinator.workLease")(function* (
  directory: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = directory ?? lockDirectory();
  let onLost = () => {};
  const lost = new Promise<void>((resolve) => {
    onLost = resolve;
  });
  yield* Effect.acquireRelease(
    Effect.gen(function* () {
      yield* fileSystem.makeDirectory(target, { recursive: true });
      return yield* Effect.tryPromise({
        try: () =>
          lock(path.join(target, WORK_LEASE_PREFIX + SecureRandom.uuidV4Unsafe()), {
            realpath: false,
            stale: WORK_LEASE_STALE_MS,
            update: 10_000,
            onCompromised: () => onLost(),
          }),
        catch: (cause) => new MachineLockError({ cause }),
      });
    }),
    (release) => Effect.promise(() => release().catch(() => undefined)),
  );
  return { lost: Effect.promise(() => lost) };
}, Effect.provide(NodeServices.layer));

export const machineHasWork = Effect.fn("providerMaintenanceCommandCoordinator.machineHasWork")(
  function* (directory: string | undefined) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = directory ?? lockDirectory();
    yield* fileSystem
      .makeDirectory(target, { recursive: true })
      .pipe(Effect.orElseSucceed(() => undefined));
    const names = yield* fileSystem.readDirectory(target).pipe(Effect.orElseSucceed(() => null));
    if (names === null) return true;
    const live = yield* Effect.forEach(
      names.filter((name) => name.startsWith(WORK_LEASE_PREFIX)),
      (name) =>
        Effect.tryPromise({
          try: () =>
            check(path.join(target, name.replace(/\.lock$/, "")), {
              realpath: false,
              stale: WORK_LEASE_STALE_MS,
            }),
          catch: (cause) => new MachineLockError({ cause }),
        }).pipe(Effect.orElseSucceed(() => true)),
      { concurrency: 8 },
    );
    return live.includes(true);
  },
  Effect.provide(NodeServices.layer),
  Effect.orElseSucceed(() => true),
);

export const makeProviderMaintenanceCommandCoordinator = Effect.fn(
  "makeProviderMaintenanceCommandCoordinator",
)(function* <E>(input: { readonly makeAlreadyRunningError: (targetKey: string) => E }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runningTargetsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const locks = yield* KeyedLock.make<string>();

  const acquireTarget = Effect.fn("acquireTarget")(function* (targetKey: string) {
    return yield* Ref.modify(runningTargetsRef, (runningTargets) => {
      if (runningTargets.has(targetKey)) {
        return [false, runningTargets] as const;
      }
      const next = new Set(runningTargets);
      next.add(targetKey);
      return [true, next] as const;
    });
  });

  const releaseTarget = (targetKey: string) =>
    Ref.update(runningTargetsRef, (runningTargets) => {
      const next = new Set(runningTargets);
      next.delete(targetKey);
      return next;
    });

  const withCommandLock: ProviderMaintenanceCommandCoordinatorShape<E>["withCommandLock"] =
    Effect.fn("providerMaintenanceCommandCoordinator.withCommandLock")(function* ({
      targetKey,
      lockKey,
      onQueued,
      run,
    }) {
      const acquired = yield* acquireTarget(targetKey);
      if (!acquired) {
        return yield* Effect.fail(input.makeAlreadyRunningError(targetKey));
      }

      return yield* (onQueued ?? Effect.void).pipe(
        Effect.andThen(locks.withLock(lockKey, withMachineLock(fileSystem, path, lockKey, run))),
        Effect.ensuring(releaseTarget(targetKey)),
      );
    });

  return {
    withCommandLock,
  } satisfies ProviderMaintenanceCommandCoordinatorShape<E>;
}, Effect.provide(NodeServices.layer));

export interface InstallationMarkerIdentity {
  readonly provider: string;
  readonly location: string | null;
}

export interface LocatedInstallationMarkerIdentity extends InstallationMarkerIdentity {
  readonly location: string;
}

const INSTALLING_STALE_MS = 20_000;

export const fileInstallingMarker = (directory = lockDirectory()) => {
  const prefix = (installation: InstallationMarkerIdentity) =>
    `installing-${hash(installation.provider)}-`;
  const file = (path: Path.Path, installation: LocatedInstallationMarkerIdentity) =>
    path.join(directory, `${prefix(installation)}${hash(installation.location)}`);
  const isHeld = (lockedFile: string) =>
    Effect.tryPromise({
      try: () => check(lockedFile, { realpath: false, stale: INSTALLING_STALE_MS }),
      catch: (cause) => new MachineLockError({ cause }),
    }).pipe(Effect.orElseSucceed(() => false));
  return {
    isInstalling: Effect.fn("providerMaintenanceCommandCoordinator.isInstalling")(function* (
      installation: InstallationMarkerIdentity,
    ) {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { location } = installation;
      if (location !== null) return yield* isHeld(file(path, { ...installation, location }));
      const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
      const held = yield* Effect.forEach(
        names.filter((name) => name.startsWith(prefix(installation)) && name.endsWith(".lock")),
        (name) => isHeld(path.join(directory, name.slice(0, -".lock".length))),
        { concurrency: 4 },
      );
      return held.includes(true);
    }, Effect.provide(NodeServices.layer)),
    hold: (installation: LocatedInstallationMarkerIdentity) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem
            .makeDirectory(directory, { recursive: true })
            .pipe(Effect.orElseSucceed(() => undefined));
          return yield* Effect.tryPromise({
            try: () =>
              lock(file(path, installation), {
                realpath: false,
                stale: INSTALLING_STALE_MS,
                update: 5_000,
                onCompromised: () => {},
              }),
            catch: () => null,
          });
        }),
        (release) =>
          release === null ? Effect.void : Effect.promise(() => release().catch(() => undefined)),
      ).pipe(Effect.asVoid, Effect.provide(NodeServices.layer)),
  };
};
