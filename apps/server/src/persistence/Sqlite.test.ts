// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { vi } from "vite-plus/test";

import { cli } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const workers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workers.push(this);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect("keeps writes moving past a 48 MiB WAL while a reader retains its snapshot", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-burst-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = SqlitePersistence.layerFromPath(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const checkpointWorker = workers.at(-1)!;
    yield* sql`CREATE TABLE burst_probe(id INTEGER PRIMARY KEY, payload BLOB)`;
    yield* sql`INSERT INTO burst_probe VALUES (1, NULL)`;
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(dbPath, { readOnly: true })),
      (database) => Effect.sync(() => database.close()),
    );
    reader.exec("BEGIN");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);

    yield* sql.withTransaction(
      sql`INSERT INTO burst_probe VALUES (2, zeroblob(${48 * 1024 * 1024}))`,
    );
    const state = yield* Effect.callback<{
      readonly log: number;
      readonly checkpointed: number;
      readonly blocked: boolean;
    }>((resume) => {
      const onMessage = (message: {
        readonly type?: string;
        readonly log?: number;
        readonly checkpointed?: number;
        readonly blocked?: boolean;
      }) => {
        if (
          message.type === "checkpoint" &&
          typeof message.log === "number" &&
          message.log > 10_000 &&
          typeof message.checkpointed === "number" &&
          typeof message.blocked === "boolean"
        ) {
          checkpointWorker.off("message", onMessage);
          resume(
            Effect.succeed({
              log: message.log,
              checkpointed: message.checkpointed,
              blocked: message.blocked,
            }),
          );
        }
      };
      checkpointWorker.on("message", onMessage);
      checkpointWorker.ref();
      checkpointWorker.postMessage("barrier", []);
      return Effect.sync(() => checkpointWorker.off("message", onMessage));
    });
    assert.isBelow(state.checkpointed, state.log);
    assert.isFalse(state.blocked);

    yield* sql.withTransaction(sql`INSERT INTO burst_probe VALUES (3, NULL)`);
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);
    reader.exec("COMMIT");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 3);
  }).pipe(
    Effect.scoped,
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

// Linux names an open, already-deleted file "<path> (deleted)" in /proc/self/fd.
// SQLite names its temp files "etilqs_*" and, without TMPDIR, puts them in
// /var/tmp while os.tmpdir() is /tmp, so match the name, not the directory.
const openDeletedTempFiles = () =>
  NodeFS.readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = NodeFS.readlinkSync(`/proc/self/fd/${fd}`);
      return target.includes("/etilqs_") && target.endsWith(" (deleted)") ? [target] : [];
    } catch {
      return [];
    }
  });

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "keeps a write transaction's statement journal off the temp directory",
  () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-temp-"));
    const persistence = SqlitePersistence.layerFromPath(
      NodePath.join(tempDir, "state.sqlite"),
    ).pipe(Layer.provide(NodeServices.layer));

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE journal_probe(id INTEGER PRIMARY KEY, payload TEXT NOT NULL)`;
      for (let id = 0; id < 64; id++) {
        yield* sql`INSERT INTO journal_probe VALUES (${id}, ${"x".repeat(4096)})`;
      }
      const before = new Set(openDeletedTempFiles());
      const opened = yield* sql.withTransaction(
        Effect.gen(function* () {
          // A multi-row update can fail halfway, so SQLite journals every page
          // it changes, here well past the 64 KiB it holds in memory by default.
          yield* sql`UPDATE journal_probe SET payload = payload || 'y'`;
          return openDeletedTempFiles().filter((target) => !before.has(target));
        }),
      );
      assert.deepEqual(opened, []);
    }).pipe(
      Effect.provide(persistence),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  },
);

it.effect("drops planner statistics a database already has", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-stats-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = () =>
    SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE walk_probe(node_id TEXT PRIMARY KEY, parent_node_id TEXT)`;
      yield* sql`INSERT INTO walk_probe VALUES ('node-1', NULL), ('node-2', 'node-1')`;
      yield* sql`ANALYZE walk_probe`;
    }).pipe(Effect.provide(persistence()));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stats = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM sqlite_stat1
      `;
      assert.equal(stats[0]?.count, 0);
      // A connection still using the old stats scans the table at each step.
      const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        WITH RECURSIVE retained(node_id) AS (
          SELECT 'node-2'
          UNION
          SELECT parent.parent_node_id FROM walk_probe AS parent
          INNER JOIN retained ON parent.node_id = retained.node_id
        )
        SELECT node_id FROM retained
      `;
      assert.include(
        plan.map((row) => row.detail),
        "SEARCH parent USING INDEX sqlite_autoindex_walk_probe_1 (node_id=?)",
      );
    }).pipe(Effect.provide(persistence()));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("serves with in-memory temp storage after running migrations", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-temp-store-"));
  const persistence = SqlitePersistence.layerFromPath(NodePath.join(tempDir, "state.sqlite")).pipe(
    Layer.provide(NodeServices.layer),
  );
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly temp_store: number }>`PRAGMA temp_store`;
    assert.equal(rows[0]?.temp_store, 2);
  }).pipe(
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  TestConsole.layer,
);
const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(Effect.provide(layerCliRuntime));

const makeConfig = (baseDir: string) =>
  Effect.gen(function* () {
    const derivedPaths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
    return {
      logLevel: "Info",
      traceMinLevel: "Info",
      traceTimingEnabled: true,
      traceBatchWindowMs: 200,
      traceMaxBytes: 10 * 1024 * 1024,
      traceMaxFiles: 10,
      otelEnvironment: OtelEnvironment.none,
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpLogsUrl: undefined,
      otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
      otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
      otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
      mode: "web",
      port: 0,
      host: "127.0.0.1",
      cwd: process.cwd(),
      baseDir,
      ...derivedPaths,
      staticDir: undefined,
      devUrl: undefined,
      devAllowedOrigins: [],
      noBrowser: true,
      startupPresentation: "browser",
      autoBootstrapProjectFromCwd: false,
      logWebSocketEvents: false,
    } satisfies ServerConfig.ServerConfig["Service"];
  });

const seedCliDatabaseWithStats = Effect.fn("SqliteTest.seedCliDatabaseWithStats")(function* (
  baseDir: string,
) {
  const config = yield* makeConfig(baseDir);
  const layer = SqlitePersistence.layerCliConfig.pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provide(ServerConfig.layer(config)),
    Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
  );
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE cli_stats_probe(id INTEGER PRIMARY KEY, value TEXT)`;
    yield* sql`CREATE INDEX cli_stats_probe_value ON cli_stats_probe(value)`;
    yield* sql`INSERT INTO cli_stats_probe VALUES (1, 'a'), (2, 'b')`;
    yield* sql`ANALYZE cli_stats_probe`;
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
  }).pipe(Effect.scoped, Effect.provide(layer));
  return config;
});

const readCliStats = (dbPath: string) => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all() as Array<{
      readonly tbl: string;
      readonly idx: string;
      readonly stat: string;
    }>;
  } finally {
    db.close();
  }
};

const readCliPragmas = (dbPath: string) => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    const journal = db.prepare("PRAGMA journal_mode").get() as { readonly journal_mode: string };
    const autoVacuum = db.prepare("PRAGMA auto_vacuum").get() as { readonly auto_vacuum: number };
    return { journalMode: journal.journal_mode, autoVacuum: autoVacuum.auto_vacuum };
  } finally {
    db.close();
  }
};

it.effect("CLI auth persistence keeps planner statistics and spawns no server workers", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-auth-stats-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
    );
    const config = yield* seedCliDatabaseWithStats(baseDir);
    const before = readCliStats(config.dbPath);
    assert.isAbove(before.length, 0);
    workers.length = 0;
    yield* runCli(["auth", "session", "list", "--base-dir", baseDir, "--json"]);
    assert.deepStrictEqual(readCliStats(config.dbPath), before);
    assert.lengthOf(workers, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("online project CLI keeps planner statistics and spawns no server workers", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-live-stats-"));
    const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-live-ws-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
        NodeFS.rmSync(workspaceRoot, { recursive: true, force: true });
      }),
    );
    const config = yield* seedCliDatabaseWithStats(baseDir);
    const before = readCliStats(config.dbPath);
    assert.isAbove(before.length, 0);
    yield* persistServerRuntimeState({
      path: config.serverRuntimeStatePath,
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    let liveRequests = 0;
    const fetch = (async (
      _input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      liveRequests += 1;
      return Response.json(
        init?.method === "POST"
          ? {
              id: "live-project",
              title: NodePath.basename(workspaceRoot),
              workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              deletedAt: null,
            }
          : { projects: [], updatedAt: "2026-01-01T00:00:00.000Z" },
      );
    }) as typeof globalThis.fetch;
    workers.length = 0;
    yield* runCli(["project", "add", workspaceRoot, "--base-dir", baseDir]).pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    assert.isAbove(liveRequests, 0);
    assert.deepStrictEqual(readCliStats(config.dbPath), before);
    assert.lengthOf(workers, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("offline project CLI keeps planner statistics and spawns no server workers", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-offline-stats-"));
    const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-offline-ws-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
        NodeFS.rmSync(workspaceRoot, { recursive: true, force: true });
      }),
    );
    const config = yield* seedCliDatabaseWithStats(baseDir);
    const before = readCliStats(config.dbPath);
    assert.isAbove(before.length, 0);
    workers.length = 0;
    yield* runCli(["project", "add", workspaceRoot, "--base-dir", baseDir]);
    assert.deepStrictEqual(readCliStats(config.dbPath), before);
    assert.lengthOf(workers, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("CLI persistence refuses pending migrations while a server owns the home", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-owned-db-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
    );
    const config = yield* seedCliDatabaseWithStats(baseDir);
    const db = new NodeSqlite.DatabaseSync(config.dbPath);
    db.exec(
      "DELETE FROM effect_sql_migrations WHERE migration_id = (SELECT MAX(migration_id) FROM effect_sql_migrations)",
    );
    db.close();
    const lockPath = NodePath.join(
      NodePath.dirname(config.serverRuntimeStatePath),
      "server-owner.sqlite",
    );
    const lock = new NodeSqlite.DatabaseSync(lockPath);
    lock.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
    yield* Effect.addFinalizer(() => Effect.sync(() => lock.close()));
    const error = yield* runCli(["auth", "session", "list", "--base-dir", baseDir, "--json"]).pipe(
      Effect.flip,
    );
    assert.include(String(error), "already owns");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "CLI persistence refuses a database missing an intermediate migration when the latest id is current",
  () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(
        NodePath.join(NodeOS.tmpdir(), "co-cli-missing-migration-"),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const config = yield* seedCliDatabaseWithStats(baseDir);
      const db = new NodeSqlite.DatabaseSync(config.dbPath);
      db.exec("DELETE FROM effect_sql_migrations WHERE migration_id = 100");
      db.close();
      const error = yield* runCli([
        "auth",
        "session",
        "list",
        "--base-dir",
        baseDir,
        "--json",
      ]).pipe(Effect.flip);
      assert.include(String(error), "would skip required schema migrations");
      assert.include(String(error), "100_");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("CLI persistence refuses a database with a mismatched migration name", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-wrong-migration-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
    );
    const config = yield* seedCliDatabaseWithStats(baseDir);
    const db = new NodeSqlite.DatabaseSync(config.dbPath);
    db.exec(
      "UPDATE effect_sql_migrations SET name = 'WrongMigrationName' WHERE migration_id = 100",
    );
    db.close();
    const error = yield* runCli(["auth", "session", "list", "--base-dir", baseDir, "--json"]).pipe(
      Effect.flip,
    );
    assert.include(String(error), "would skip required schema migrations");
    assert.include(String(error), "recorded: WrongMigrationName");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "CLI persistence leaves an existing database's journal mode unchanged when denied the lock",
  () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-lock-journal-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const config = yield* seedCliDatabaseWithStats(baseDir);
      const db = new NodeSqlite.DatabaseSync(config.dbPath);
      db.exec(
        "DELETE FROM effect_sql_migrations WHERE migration_id = (SELECT MAX(migration_id) FROM effect_sql_migrations)",
      );
      db.prepare("PRAGMA journal_mode = DELETE").get();
      db.close();
      const before = readCliPragmas(config.dbPath);
      assert.equal(before.journalMode, "delete");
      const lockPath = NodePath.join(
        NodePath.dirname(config.serverRuntimeStatePath),
        "server-owner.sqlite",
      );
      const lock = new NodeSqlite.DatabaseSync(lockPath);
      lock.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
      yield* Effect.addFinalizer(() => Effect.sync(() => lock.close()));
      const error = yield* runCli([
        "auth",
        "session",
        "list",
        "--base-dir",
        baseDir,
        "--json",
      ]).pipe(Effect.flip);
      assert.include(String(error), "already owns");
      assert.deepStrictEqual(readCliPragmas(config.dbPath), before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "CLI persistence leaves a new database's journal mode and auto_vacuum unchanged when denied the lock",
  () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "co-cli-lock-new-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const config = yield* makeConfig(baseDir);
      const stateDir = NodePath.dirname(config.serverRuntimeStatePath);
      NodeFS.mkdirSync(stateDir, { recursive: true });
      const lock = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, "server-owner.sqlite"));
      lock.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
      yield* Effect.addFinalizer(() => Effect.sync(() => lock.close()));
      const error = yield* runCli([
        "auth",
        "session",
        "list",
        "--base-dir",
        baseDir,
        "--json",
      ]).pipe(Effect.flip);
      assert.include(String(error), "already owns");
      assert.deepStrictEqual(readCliPragmas(config.dbPath), {
        journalMode: "delete",
        autoVacuum: 0,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
