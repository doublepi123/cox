// @effect-diagnostics nodeBuiltinImport:off
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import {
  activateLocalServiceUpdate,
  prepareLocalServiceUpdate,
  readLocalServiceReceipt,
  waitForVersion,
} from "./operation.ts";
import { runLocalServiceCommand } from "./process.ts";

vi.mock("./process.ts", () => ({ runLocalServiceCommand: vi.fn() }));

async function createUpdateHistory(root: string) {
  const entries: { operation: string; name: string }[] = [];
  const names = ["linked", "old", "middle", "recent", "pending", "recovery", "manual", "mismatch"];
  for (const [index, name] of names.entries()) {
    const id = `${1700000000000 - index}-c7a92ba6-15ef-4faa-a2b0-a7e6ddc7d0bd`;
    const operation = join(root, name === "manual" ? "1700000000000-manual" : id);
    if (name === "linked") {
      const external = join(root, "..", "external");
      await mkdir(root, { recursive: true });
      await mkdir(external);
      await symlink(external, operation, "dir");
    }
    const backupDirectory = join(operation, "backup");
    const databaseBackup = join(backupDirectory, "statev2.sqlite");
    await mkdir(backupDirectory, { recursive: true });
    await writeFile(databaseBackup, name);
    const path = join(operation, "receipt.json");
    const status = name === "recovery" ? "recovery-failed" : "healthy";
    if (name !== "pending") {
      await writeFile(
        path,
        JSON.stringify({
          schema: 1,
          targetVersion: "0.2.29",
          status,
          message: null,
          backupDirectory: name === "mismatch" ? root : backupDirectory,
          databaseBackup,
        }),
      );
      await utimes(path, 100 + index, 100 + index);
    }
    entries.push({ operation, name });
  }
  return async () => {
    const removed = [];
    for (const { operation, name } of entries) {
      if (!(await readdir(operation)).includes("backup")) removed.push(name);
    }
    return removed;
  };
}

it.each([
  ["slow migration", true, "0.2.31", 420, 420],
  ["stalled migration", true, "0.2.31", 1900, 1800],
  ["ordinary restart", false, "0.2.31", 180, 120],
  ["rollback", true, "0.2.30", 180, 120],
  ["replaced process", true, "0.2.31", 420, 120],
  ["unhealthy endpoint", true, "0.2.31", 0, 120],
] as const)(
  "bounds the health check for %s",
  async (scenario, migrateDatabase, version, readyAt, expected) => {
    const directory = await mkdtemp(join(tmpdir(), "cox-update-health-"));
    const plan = {
      schema: 1 as const,
      fromVersion: "0.2.30",
      targetVersion: "0.2.31",
      pid: 123,
      serviceUnit: "cox.service",
      node: process.execPath,
      entry: join(directory, "candidate.mjs"),
      dropIn: join(directory, "90-cox-update.conf"),
      baseDir: directory,
      stateDir: directory,
      databasePath: join(directory, "statev2.sqlite"),
      migrateDatabase,
      runtimeStatePath: join(directory, "runtime.json"),
      environmentId: "test",
      operation: directory,
      nextUnit: "",
    };
    let elapsed = 0;
    const publish = () =>
      writeFile(plan.runtimeStatePath, JSON.stringify({ pid: 124, origin: "http://localhost" }));
    try {
      if (!readyAt) await publish();
      vi.mocked(runLocalServiceCommand).mockImplementation(async () =>
        scenario === "replaced process" && elapsed >= 120 ? "125" : "124",
      );
      vi.stubGlobal("fetch", async () =>
        Response.json({
          serverVersion: version,
          environmentId: scenario === "unhealthy endpoint" ? "other" : "test",
        }),
      );
      const result = waitForVersion(plan, version, {
        now: () => elapsed * 1000,
        pause: async () => {
          elapsed += 10;
          if (elapsed === readyAt) await publish();
        },
      });
      if (scenario === "slow migration") await expect(result).resolves.toBeUndefined();
      else
        await expect(result).rejects.toThrow(
          scenario === "replaced process" ? /does not own/ : /did not become healthy/,
        );
      expect(elapsed).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
      vi.resetAllMocks();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each([true, false])(
  "migrates the database from a stopped-service snapshot (new version healthy: %s)",
  async (healthy) => {
    const directory = await mkdtemp(join(tmpdir(), "cox-update-migration-"));
    const root = join(directory, "local-service-update", "operations");
    const operation = join(root, "1798195259209-c7a92ba6-15ef-4faa-a2b0-a7e6ddc7d0bd");
    const databasePath = join(directory, "statev2.sqlite");
    const runtimeStatePath = join(directory, "runtime.json");
    const entry = join(directory, "candidate.mjs");
    const node = process.execPath;
    const nextUnit = `[Service]\nExecStart=\nExecStart="${node}" "${entry}"\n`;
    const rows = (path: string) => {
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return {
          values: database.prepare("SELECT value FROM example ORDER BY value").all(),
          migrated: database.prepare("SELECT name FROM sqlite_master WHERE name = 'migrated'").all()
            .length,
        };
      } finally {
        database.close();
      }
    };
    try {
      const live = new DatabaseSync(databasePath);
      live.exec(
        "PRAGMA journal_mode = WAL; CREATE TABLE example (value TEXT); INSERT INTO example VALUES ('prepared')",
      );
      live.close();
      await writeFile(entry, "#!/usr/bin/env node\n");
      const plan = {
        schema: 1 as const,
        fromVersion: "0.2.30",
        targetVersion: "0.2.31",
        pid: 123,
        serviceUnit: "cox.service",
        node,
        entry,
        dropIn: join(directory, "90-cox-update.conf"),
        baseDir: directory,
        stateDir: directory,
        databasePath,
        backupDatabase: true,
        migrateDatabase: true,
        runtimeStatePath,
        environmentId: "test",
        operation,
        nextUnit,
      };
      const history = await createUpdateHistory(root);
      await prepareLocalServiceUpdate(plan);
      const later = new DatabaseSync(databasePath);
      later.exec("INSERT INTO example VALUES ('written after prepare')");
      later.close();

      let pid = 123;
      let running = true;
      const commands: string[] = [];
      const start = async () => {
        running = true;
        pid++;
        await writeFile(runtimeStatePath, JSON.stringify({ pid, origin: "http://localhost" }));
      };
      vi.mocked(runLocalServiceCommand).mockImplementation(async (command, args) => {
        if (command === "systemctl") {
          if (args.includes("--property=MainPID")) return running ? String(pid) : "0";
          const action = args[1] ?? "";
          commands.push(action);
          if (action === "stop") running = false;
          if (action === "restart") await start();
          if (action === "start") {
            const migrating = new DatabaseSync(databasePath);
            migrating.exec("CREATE TABLE migrated (id INTEGER)");
            migrating.close();
            if (!healthy) throw new Error("The new Cox service failed to start.");
            await start();
          }
          return "";
        }
        if (args.includes("GetUnit"))
          return JSON.stringify({
            type: "o",
            data: ["/org/freedesktop/systemd1/unit/cox_2eservice"],
          });
        if (args.includes("DropInPaths"))
          return JSON.stringify({ type: "as", data: [plan.dropIn] });
        if (args.includes("ExecStart"))
          return JSON.stringify({
            type: "a(sasbttttuii)",
            data: [[node, [node, entry], false, 0, 0, 0, 0, 0, 0, 0]],
          });
        throw new Error("Unexpected systemd command");
      });
      vi.stubGlobal("fetch", async () =>
        Response.json({
          serverVersion: healthy ? plan.targetVersion : plan.fromVersion,
          environmentId: "test",
        }),
      );

      await activateLocalServiceUpdate(plan);

      expect(await history()).toEqual(healthy ? ["old", "middle"] : []);
      const receipt = await readLocalServiceReceipt(join(operation, "receipt.json"));
      const backup = join(operation, "backup", "statev2.sqlite");
      expect(rows(backup)).toEqual({
        values: [{ value: "prepared" }, { value: "written after prepare" }],
        migrated: 0,
      });
      if (healthy) {
        expect(receipt).toMatchObject({ status: "healthy", databaseBackup: backup });
        expect(commands).toEqual(["daemon-reload", "stop", "start"]);
        expect(rows(databasePath).migrated).toBe(1);
      } else {
        expect(receipt).toMatchObject({
          status: "rolled-back",
          message: expect.stringContaining("failed to start"),
        });
        expect(commands).toEqual([
          "daemon-reload",
          "stop",
          "start",
          "daemon-reload",
          "stop",
          "reset-failed",
          "restart",
        ]);
        expect(rows(databasePath)).toEqual(rows(backup));
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetAllMocks();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each([false, true])(
  "verifies the systemd update before restart (ExecStart conflict: %s)",
  async (conflict) => {
    const root = await mkdtemp(join(tmpdir(), "cox-update-systemd-"));
    const directory = join(root, conflict ? "home" : "resolved home");
    const home = join(root, "home");
    const operations = join(directory, "local-service-update", "operations");
    const operation = join(operations, "1798195259209-c7a92ba6-15ef-4faa-a2b0-a7e6ddc7d0bd");
    const entry = join(directory, "candidate $one % two.mjs");
    const node = process.execPath;
    const dropIn = join(home, "90-cox-update.conf");
    const resolvedDropIn = join(directory, "90-cox-update.conf");
    const override = join(directory, "zz-npm-runtime.conf");
    const runtimeStatePath = join(directory, "runtime.json");
    const files = conflict ? [resolvedDropIn, override] : [resolvedDropIn];
    try {
      await mkdir(join(operation, "backup"), { recursive: true });
      const history = await createUpdateHistory(operations);
      if (!conflict) await symlink(directory, home);
      await writeFile(entry, "#!/usr/bin/env node\n");
      await writeFile(join(operation, "backup", "settings.json"), "{}");
      if (conflict) {
        await writeFile(dropIn, "[Service]\nExecStart=/usr/bin/false\n");
        await writeFile(override, "[Service]\nExecStart=\nExecStart=/usr/bin/true\n");
      }
      let pid = 123;
      const systemd = vi.mocked(runLocalServiceCommand);
      systemd.mockImplementation(async (command, args) => {
        if (command === "systemctl") {
          if (args.includes("--property=MainPID")) return String(pid);
          if (args.includes("--property=DropInPaths")) return files.join(" ");
          if (args.includes("restart")) {
            pid++;
            await writeFile(runtimeStatePath, JSON.stringify({ pid, origin: "http://localhost" }));
          }
          return "";
        }
        if (args.includes("GetUnit")) {
          return JSON.stringify({
            type: "o",
            data: ["/org/freedesktop/systemd1/unit/cox_2eservice"],
          });
        }
        if (args.includes("DropInPaths")) return JSON.stringify({ type: "as", data: files });
        if (args.includes("ExecStart")) {
          const executable = conflict ? "/usr/bin/true" : node;
          const argv = conflict
            ? [executable]
            : [node, entry.replace("$", () => "$$"), "--no-browser"];
          return JSON.stringify({
            type: "a(sasbttttuii)",
            data: [[executable, argv, false, 0, 0, 0, 0, 0, 0, 0]],
          });
        }
        throw new Error("Unexpected systemd command");
      });
      vi.stubGlobal("fetch", async () =>
        Response.json({ serverVersion: "0.2.17", environmentId: "test" }),
      );

      await activateLocalServiceUpdate({
        schema: 1,
        fromVersion: "0.2.16",
        targetVersion: "0.2.17",
        backupDatabase: false,
        pid: 123,
        serviceUnit: "cox.service",
        node,
        entry,
        dropIn,
        baseDir: directory,
        stateDir: directory,
        databasePath: join(directory, "statev2.sqlite"),
        runtimeStatePath,
        environmentId: "test",
        operation,
        nextUnit:
          '[Service]\nExecStart=\nExecStart="' +
          node +
          '" "' +
          entry.replace("$", () => "$$").replace("%", "%%") +
          '" "--no-browser"\n',
      });

      const receipt = await readLocalServiceReceipt(join(operation, "receipt.json"));
      expect(await history()).toEqual(conflict ? [] : ["old"]);
      if (conflict) {
        expect(receipt?.status).toBe("rolled-back");
        expect(receipt?.message).toContain(override);
        expect(pid).toBe(123);
        expect(await readFile(dropIn, "utf8")).toBe("[Service]\nExecStart=/usr/bin/false\n");
      } else {
        expect(receipt?.status).toBe("healthy");
        expect(pid).toBe(124);
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  },
);
