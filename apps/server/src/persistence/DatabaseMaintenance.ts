import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeOS from "node:os";
import { getBuiltinModule } from "node:process";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { isSqlError } from "effect/sql/SqlError";

import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { rebuildMessageSearch } from "../orchestration-v2/messageSearchIndex.ts";
import * as ServerOwnership from "../serverOwnership.ts";

export class DatabaseMissingError extends Schema.TaggedError<DatabaseMissingError>()(
  "DatabaseMissingError",
  { path: Schema.String },
) {
  override get message() {
    return "No existing Cox database was found in this data directory.";
  }
}

export class DatabaseInUseError extends Schema.TaggedError<DatabaseInUseError>()(
  "DatabaseInUseError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "Stop the Cox server before repairing the database.";
  }
}

export class DatabaseProjectionsInvalidError extends Schema.TaggedError<DatabaseProjectionsInvalidError>()(
  "DatabaseProjectionsInvalidError",
  { path: Schema.String },
) {
  override get message() {
    return "Database projections need repair before compaction. Start Cox once so it rebuilds them, then run doctor again. If this CLI is older than the one that wrote the database, update Cox first.";
  }
}

export class DatabaseInspectError extends Schema.TaggedError<DatabaseInspectError>()(
  "DatabaseInspectError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "Could not read the database. Check that this user can open it.";
  }
}

export class DatabaseCompactError extends Schema.TaggedError<DatabaseCompactError>()(
  "DatabaseCompactError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "Database compaction failed. Check that no other process has the database open and enough disk space is available.";
  }
}

export class LegacyDatabaseRemoveError extends Schema.TaggedError<LegacyDatabaseRemoveError>()(
  "LegacyDatabaseRemoveError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "Could not delete the database from before 0.1.0. Check that this user can write to the data directory.";
  }
}

class DatabaseRepairChangedError extends Schema.TaggedError<DatabaseRepairChangedError>()(
  "DatabaseRepairChangedError",
  { path: Schema.String },
) {
  override get message() {
    return "The database changed. Check storage and try again.";
  }
}

class DatabaseRepairExpiredError extends Schema.TaggedError<DatabaseRepairExpiredError>()(
  "DatabaseRepairExpiredError",
  { path: Schema.String },
) {
  override get message() {
    return "The repair request expired. Request a new repair in Settings.";
  }
}

// Pick the unit after rounding, so a size just under 1 GiB reads "1.00 GiB", not "1024.0 MiB".
export const formatDatabaseBytes = (bytes: number) => {
  const mebibytes = (bytes / 1024 ** 2).toFixed(1);
  const kibibytes = Math.ceil(bytes / 1024);
  return Number(mebibytes) >= 1024
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : kibibytes >= 1024
      ? `${mebibytes} MiB`
      : `${kibibytes} KiB`;
};

export class DiskSpaceCheckError extends Schema.TaggedError<DiskSpaceCheckError>()(
  "DiskSpaceCheckError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not check free disk space at ${this.path}. Check access and try again.`;
  }
}

export class DatabaseInsufficientSpaceError extends Schema.TaggedError<DatabaseInsufficientSpaceError>()(
  "DatabaseInsufficientSpaceError",
  {
    path: Schema.String,
    directory: Schema.String,
    neededBytes: Schema.Number,
    freeBytes: Schema.Number,
  },
) {
  override get message() {
    return `Reclaiming needs ${formatDatabaseBytes(this.neededBytes)} of free disk space in ${this.directory}. ${formatDatabaseBytes(this.freeBytes)} is free.`;
  }
}

type RepairTarget = {
  readonly file: FileSystem.File.Info;
  readonly autoVacuum: number;
};

type ReclaimRequest = RepairTarget & {
  readonly requestedAt: number;
  readonly restart: Effect.Effect<void>;
};

// Only the server run that accepted the request may act on it. A crash drops the request.
export const ReclaimOnExit = Context.Reference<Deferred.Deferred<ReclaimRequest> | null>(
  "cox/persistence/DatabaseMaintenance/ReclaimOnExit",
  { defaultValue: () => null },
);

export class DatabaseMaintenance extends Context.Service<
  DatabaseMaintenance,
  {
    readonly inspect: (databasePath: string) => Effect.Effect<
      RepairTarget & {
        readonly databaseBytes: number;
        readonly reclaimableBytes: number;
        readonly incrementalVacuumEnabled: boolean;
        /** Size of the database from before 0.1.0 still kept beside it, or null. */
        readonly legacyDatabaseBytes: number | null;
      },
      DatabaseMissingError | DatabaseInspectError
    >;
    /**
     * Compacts history, then VACUUMs into incremental auto_vacuum. Refuses while a server has it open.
     * A target from `inspect` or a Settings reclaim request also refuses a database that changed
     * underneath it; without one, doctor deliberately repairs whatever is there.
     */
    readonly compact: (
      databasePath: string,
      target?: RepairTarget | ReclaimRequest,
    ) => Effect.Effect<
      {
        readonly beforeBytes: number;
        readonly afterBytes: number;
        readonly deletedEventCount: number;
        readonly deletedReceiptCount: number;
      },
      | DatabaseMissingError
      | DatabaseInUseError
      | DatabaseProjectionsInvalidError
      | DatabaseRepairChangedError
      | DatabaseRepairExpiredError
      | DiskSpaceCheckError
      | DatabaseInsufficientSpaceError
      | DatabaseCompactError
    >;
    /** Deletes only the pre-0.1.0 database; earlier versions still use it. */
    readonly removeLegacyDatabase: (
      databasePath: string,
    ) => Effect.Effect<void, DatabaseInUseError | LegacyDatabaseRemoveError>;
  }
>()("cox/persistence/DatabaseMaintenance") {}

const isDomainError = Schema.is(
  Schema.Union([
    DatabaseMissingError,
    DatabaseInUseError,
    DatabaseProjectionsInvalidError,
    DatabaseRepairChangedError,
    DatabaseRepairExpiredError,
    DiskSpaceCheckError,
    DatabaseInsufficientSpaceError,
  ]),
);

export const readStorage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pages = yield* sql<{ readonly page_count: number }>`PRAGMA page_count`;
  const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
  const size = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
  const mode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
  if (!pages[0] || !free[0] || !size[0] || !mode[0]) {
    return yield* Effect.die(new Error("Missing SQLite storage information"));
  }
  const pageSize = size[0].page_size;
  return {
    databaseBytes: pages[0].page_count * pageSize,
    reclaimableBytes: free[0].freelist_count * pageSize,
    autoVacuum: mode[0].auto_vacuum,
  };
});

// Node can report ctime as birthtime, so a checkpoint can change it on the same inode.
export const sameDatabase = (a: FileSystem.File.Info, b: FileSystem.File.Info) =>
  a.type === "File" &&
  b.type === "File" &&
  a.dev === b.dev &&
  Option.isSome(a.ino) &&
  Equal.equals(a.ino, b.ino) &&
  Equal.equals(a.uid, b.uid);

const OFFLINE_CACHE_MIN_KIB = 64 * 1024;
const OFFLINE_CACHE_MAX_KIB = 512 * 1024;

// Offline repair holds the only connection, so it can trade memory and per-commit syncs for speed.
// temp_store stays on disk: VACUUM builds its whole temp copy there.
const applyOfflinePragmas = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  yield* sql`PRAGMA synchronous = NORMAL`;
  const cacheKiB = Math.min(
    OFFLINE_CACHE_MAX_KIB,
    Math.max(OFFLINE_CACHE_MIN_KIB, Math.floor(NodeOS.totalmem() / 1024 / 8)),
  );
  yield* sql.unsafe(`PRAGMA cache_size = -${cacheKiB}`);
  yield* sql.unsafe(`PRAGMA threads = ${Math.min(8, Math.max(1, NodeOS.availableParallelism()))}`);
});

/**
 * Holds an exclusive lock on the connection's database. In WAL mode this is
 * refused while any other connection has the file open, even an idle one,
 * which is how a running server is detected.
 */
const lockExclusively = Effect.fn("DatabaseMaintenance.lockExclusively")(function* (
  databasePath: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA busy_timeout = 0`;
  yield* sql`PRAGMA locking_mode = EXCLUSIVE`;
  yield* sql`BEGIN EXCLUSIVE`.pipe(
    Effect.mapError((cause) =>
      isSqlError(cause) && cause.reason._tag === "LockTimeoutError"
        ? new DatabaseInUseError({ path: databasePath, cause })
        : cause,
    ),
  );
  yield* sql`COMMIT`;
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const legacyPath = (databasePath: string) =>
    path.join(path.dirname(databasePath), "state.sqlite");

  const locate = Effect.fn("DatabaseMaintenance.locate")(function* (databasePath: string) {
    if (!(yield* fs.exists(databasePath))) {
      return yield* new DatabaseMissingError({ path: databasePath });
    }
    const resolved = yield* fs.realPath(databasePath);
    return { resolved, file: yield* fs.stat(resolved) };
  });

  const inspect = Effect.fn("DatabaseMaintenance.inspect")(
    function* (databasePath: string) {
      const { resolved, file } = yield* locate(databasePath);
      const storage = yield* readStorage.pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: resolved, readonly: true })),
      );
      const legacy = legacyPath(databasePath);
      const legacyDatabaseBytes = (yield* fs.exists(legacy))
        ? Number((yield* fs.stat(legacy)).size)
        : null;
      return {
        ...storage,
        incrementalVacuumEnabled: storage.autoVacuum === 2,
        file,
        legacyDatabaseBytes,
      };
    },
    (effect, databasePath) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isDomainError(cause) ? cause : new DatabaseInspectError({ path: databasePath, cause }),
        ),
      ),
  );

  const compact = Effect.fn("DatabaseMaintenance.compact")(
    function* (databasePath: string, target?: RepairTarget | ReclaimRequest) {
      const { resolved, file } = yield* locate(databasePath);
      if (target !== undefined && !sameDatabase(target.file, file)) {
        return yield* new DatabaseRepairChangedError({ path: databasePath });
      }
      const onExit = target !== undefined && "requestedAt" in target;
      const beforeBytes = Number(file.size);
      const result = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* lockExclusively(databasePath);
        const storage = yield* readStorage;
        if (target !== undefined && storage.autoVacuum !== target.autoVacuum) {
          return yield* new DatabaseRepairChangedError({ path: databasePath });
        }
        yield* checkReclaimSpace(databasePath, storage.databaseBytes - storage.reclaimableBytes);
        if (target !== undefined && !sameDatabase(target.file, yield* fs.stat(databasePath))) {
          return yield* new DatabaseRepairChangedError({ path: databasePath });
        }
        if (onExit) {
          const age = (yield* Clock.currentTimeMillis) - target.requestedAt;
          if (age < 0 || age > Duration.toMillis(Duration.minutes(5))) {
            return yield* new DatabaseRepairExpiredError({ path: databasePath });
          }
        }
        const rewrite = Effect.gen(function* () {
          const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
          if (!(yield* maintenance.verify).valid) {
            return yield* new DatabaseProjectionsInvalidError({ path: databasePath });
          }
          yield* applyOfflinePragmas(sql);
          const summary = yield* maintenance.compactEventStore(Effect.void, { offline: true });
          if (!(yield* maintenance.verify).valid) {
            return yield* new DatabaseProjectionsInvalidError({ path: databasePath });
          }
          // VACUUM is required to enable incremental auto_vacuum on existing databases.
          yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
          yield* sql`VACUUM`;
          yield* rebuildMessageSearch(sql);
          // Reclaim pages freed by the FTS5 rebuild. NodeSqliteClient drains only bounded batches.
          while ((yield* sql`PRAGMA incremental_vacuum(4096)`).length > 0) {
            yield* Effect.yieldNow;
          }
          yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
          return summary;
        });
        // A stop can cancel the checks. Once shutdown starts writing, finish through search and checkpoint.
        return yield* onExit ? Effect.uninterruptible(rewrite) : rewrite;
      }).pipe(
        Effect.provide(
          ProjectionMaintenance.layer.pipe(
            Layer.provide(
              Layer.merge(
                EventStore.layer,
                ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
              ),
            ),
            Layer.provideMerge(NodeSqliteClient.layer({ filename: resolved })),
          ),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const afterBytes = Number((yield* fs.stat(databasePath)).size);
      return {
        beforeBytes,
        afterBytes,
        deletedEventCount: result.deletedEventCount,
        deletedReceiptCount: result.deletedReceiptCount,
      };
    },
    (effect, databasePath) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isDomainError(cause) ? cause : new DatabaseCompactError({ path: databasePath, cause }),
        ),
      ),
  );

  const removeLegacyDatabase = Effect.fn("DatabaseMaintenance.removeLegacyDatabase")(
    function* (databasePath: string) {
      const legacy = legacyPath(databasePath);
      if (!(yield* fs.exists(legacy))) return;
      // Delete the database before WAL to preserve commits on failure.
      const removeFiles = Effect.forEach(
        ["", "-wal", "-shm"],
        (suffix) => fs.remove(legacy + suffix, { force: true }),
        { discard: true },
      );
      const connection = NodeSqliteClient.layer({ filename: legacy });
      if ((yield* HostProcess.Platform) === "win32") {
        yield* lockExclusively(legacy).pipe(Effect.provide(connection));
        yield* removeFiles;
      } else {
        yield* lockExclusively(legacy).pipe(
          Effect.andThen(removeFiles),
          Effect.provide(connection),
        );
      }
    },
    (effect, databasePath) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause._tag === "DatabaseInUseError"
            ? cause
            : new LegacyDatabaseRemoveError({ path: legacyPath(databasePath), cause }),
        ),
      ),
  );

  return DatabaseMaintenance.of({ inspect, compact, removeLegacyDatabase });
});

export const layer = Layer.effect(DatabaseMaintenance, make);

export const reclaimFailurePath = (path: Path.Path, databasePath: string) =>
  path.join(path.dirname(databasePath), "reclaim-failed");

type RepairPaths = { readonly dbPath: string; readonly serverRuntimeStatePath: string };

const runRequestedReclaim = Effect.fn("DatabaseMaintenance.runRequestedReclaim")(
  function* (paths: RepairPaths, request: ReclaimRequest) {
    const fs = yield* FileSystem.FileSystem;
    const failure = reclaimFailurePath(yield* Path.Path, paths.dbPath);
    yield* Effect.logInfo("Reclaiming database space before the restart. This can take minutes.");
    const maintenance = yield* DatabaseMaintenance;
    yield* ServerOwnership.holdServerOwnershipLock(paths.serverRuntimeStatePath).pipe(
      Effect.catchTags({
        ServerAlreadyRunningError: (cause) =>
          Effect.fail(new DatabaseInUseError({ path: paths.dbPath, cause })),
      }),
      Effect.andThen(maintenance.compact(paths.dbPath, request)),
      Effect.scoped,
      // Worker threads and agent processes can hold the file for a moment after the server stops.
      Effect.retry({
        times: 10,
        while: (error) => error._tag === "DatabaseInUseError",
        schedule: Schedule.spaced("1 second"),
      }),
      Effect.matchEffect({
        onSuccess: (result) =>
          fs
            .remove(failure, { force: true })
            .pipe(Effect.andThen(Effect.logInfo("Reclaimed database space", result))),
        onFailure: (error) =>
          fs
            .writeFileString(
              failure,
              error._tag === "DatabaseInUseError"
                ? "Another program kept the database open. Close other Cox apps and cox commands on this machine, then try again."
                : error.message,
            )
            .pipe(
              Effect.andThen(Effect.logWarning("Database space reclamation failed", { error })),
            ),
      }),
    );
  },
  Effect.catchCause((cause) => Effect.logWarning("Database space reclamation failed", { cause })),
);

// Untraced like runServerCommand. Only a Settings restart can win this race with a request.
export const withReclaimOnExit = Effect.fnUntraced(function* <E, R>(
  paths: RepairPaths,
  server: Effect.Effect<never, E, R>,
) {
  const pending = yield* Deferred.make<ReclaimRequest>();
  const request = yield* Effect.raceFirst(
    server.pipe(Effect.provideService(ReclaimOnExit, pending)),
    // Give the RPC time to reply before the race interrupts the server and closes its database.
    Deferred.await(pending).pipe(Effect.tap(() => Effect.sleep("500 millis"))),
  );
  yield* runRequestedReclaim(paths, request).pipe(Effect.provide(layer));
  yield* request.restart;
});

// SQLite's search order for its temporary files (unixTempFileDir in os_unix.c).
const sqliteTempDirectory = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) === "win32") return NodeOS.tmpdir();
  const NodeFSP = getBuiltinModule("node:fs/promises");
  const fs = yield* FileSystem.FileSystem;
  const env = yield* HostProcess.Environment;
  for (const directory of [env.SQLITE_TMPDIR, env.TMPDIR, "/var/tmp", "/usr/tmp", "/tmp"]) {
    if (directory === undefined || directory === "") continue;
    const info = yield* fs.stat(directory).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") continue;
    // SQLite skips directories it cannot write to and search: osAccess(zDir, 03).
    const usable = yield* Effect.tryPromise({
      try: () => NodeFSP.access(directory, NodeFSP.constants.W_OK | NodeFSP.constants.X_OK),
      catch: (cause) => new DiskSpaceCheckError({ path: directory, cause }),
    }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (usable) return directory;
  }
  return ".";
});

const readVolume = Effect.fn("DatabaseMaintenance.readVolume")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const checkError = (cause: unknown) => new DiskSpaceCheckError({ path: directory, cause });
  const { dev } = yield* fs.stat(directory).pipe(Effect.mapError(checkError));
  const stats = yield* Effect.tryPromise({
    try: () => getBuiltinModule("node:fs/promises").statfs(directory),
    catch: checkError,
  });
  return { dev, freeBytes: stats.bavail * stats.bsize };
});

/**
 * VACUUM copies the live pages to a temporary file, then writes them again to the WAL.
 * Check both volumes before stopping the server and again under the exclusive lock.
 */
export const checkReclaimSpace = Effect.fn("DatabaseMaintenance.checkReclaimSpace")(function* (
  databasePath: string,
  liveBytes: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // SQLite keeps the VACUUM copy and WAL beside the resolved file, not beside a symlink to it.
  const resolvedPath = yield* fs
    .realPath(databasePath)
    .pipe(Effect.mapError((cause) => new DiskSpaceCheckError({ path: databasePath, cause })));
  const databaseDirectory = path.dirname(resolvedPath);
  const tempDirectory = yield* sqliteTempDirectory;
  const copyBytes = Math.ceil(liveBytes * 1.1);
  const database = yield* readVolume(databaseDirectory);
  const temp = yield* readVolume(tempDirectory);
  const neededBytes = database.dev === temp.dev ? 2 * copyBytes : copyBytes;
  if (database.freeBytes < neededBytes) {
    return yield* new DatabaseInsufficientSpaceError({
      path: databasePath,
      directory: databaseDirectory,
      neededBytes,
      freeBytes: database.freeBytes,
    });
  }
});
