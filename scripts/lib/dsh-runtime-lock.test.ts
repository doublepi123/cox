import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  checkDshRuntimeLock,
  DSH_RUNTIME_LOCK_PATH,
  DSH_RUNTIME_REGISTRY,
  updateDshRuntimeLock,
  validateDshRuntimeLock,
  type NpmRunner,
} from "./dsh-runtime-lock.ts";
type Raw = Record<string, unknown>;
type Lock = { name: string; lockfileVersion: number; readonly packages: Record<string, Raw> };
const dshPath = "node_modules/@deepseek-ai/dsh";
const bridgePath = "node_modules/dsh-acp-plus";
const dshAgent = "node_modules/@deepseek-ai/dsh-agent";
const dshSession = "node_modules/@deepseek-ai/dsh-session";
const realLockText = readFileSync(DSH_RUNTIME_LOCK_PATH, "utf8");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function scratchDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "cox-dsh-runtime-lock-test-"));
  roots.push(root);
  return root;
}
function existingLock(): [root: string, lockPath: string] {
  const root = scratchDirectory();
  const lockPath = join(root, "runtime-lock.json");
  writeFileSync(lockPath, "existing\n");
  return [root, lockPath];
}
const freshLock = (): Lock => JSON.parse(realLockText) as Lock;
const packageEntry = (lock: Lock, path: string): Raw => lock.packages[path]!;
function manifestDependencies(cwd: string): string[] | null {
  const path = join(cwd, "package.json");
  return existsSync(path)
    ? Object.keys(
        ((JSON.parse(readFileSync(path, "utf8")) as Raw).dependencies as Raw | undefined) ?? {},
      )
    : null;
}
function setVersion(lock: Lock, path: string, version: string): void {
  const entry = packageEntry(lock, path),
    name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  entry.version = version;
  entry.resolved = `${DSH_RUNTIME_REGISTRY}${name}/-/${name.replace(/^@[^/]+\//u, "")}-${version}.tgz`;
}
const cloneTo =
  (target: string, source: string, version?: string) =>
  (lock: Lock): void => {
    lock.packages[target] = structuredClone(packageEntry(lock, source));
    if (version !== undefined) setVersion(lock, target, version);
  };
const drop =
  (path: string) =>
  (lock: Lock): void => {
    delete lock.packages[path];
  };
const rewrite =
  (path: string, fn: (source: string) => string) =>
  (lock: Lock): void => {
    const entry = packageEntry(lock, path);
    entry.resolved = fn(String(entry.resolved));
  };
const pinnedVersion = String(packageEntry(freshLock(), dshPath).version);
const mismatchedVersions = ["0.0.0-0", "0.0.0-1", "0.0.0-2"].filter(
  (version) => version !== pinnedVersion,
);
const mismatchVersion = mismatchedVersions[0]!;
const driftVersion = mismatchedVersions[1]!;

describe("DSH runtime lock", () => {
  it("validates the committed real lock offline with npm ci", async () => {
    expect(() => validateDshRuntimeLock(freshLock())).not.toThrow();
    await expect(checkDshRuntimeLock()).resolves.toEqual({
      lockPath: DSH_RUNTIME_LOCK_PATH,
      dshVersion: pinnedVersion,
    });
  });
  it("rejects path-hostile package versions even when resolved matches", () => {
    for (const version of ["../escape", "1.0.0/../../escape", "1.0.0%2f..%2fescape", ".."]) {
      const lock = freshLock();
      setVersion(lock, "node_modules/zod", version);
      expect(() => validateDshRuntimeLock(lock)).toThrow();
    }
  });
  it("rejects unreadable, corrupt, hostile, and peer-invalid locks", async () => {
    const [, lockPath] = existingLock();
    for (const text of [
      null,
      "{not json",
      JSON.stringify({ name: freshLock().name, lockfileVersion: 3 }),
    ]) {
      if (text === null) rmSync(lockPath, { force: true });
      else writeFileSync(lockPath, text);
      await expect(checkDshRuntimeLock({ lockPath })).rejects.toThrow();
    }
    const mutations: Array<(lock: Lock) => void> = [
      (lock) => {
        lock.lockfileVersion = 2;
      },
      (lock) => {
        lock.name = "other";
      },
      (lock) => {
        (packageEntry(lock, "").dependencies as Raw).extra = "1.0.0";
      },
      (lock) => {
        (packageEntry(lock, "").dependencies as Raw)["@deepseek-ai/dsh"] = mismatchVersion;
      },
      (lock) => {
        setVersion(lock, dshPath, mismatchVersion);
      },
      cloneTo(`node_modules/example/${dshAgent}`, dshAgent, mismatchVersion),
      cloneTo(`node_modules/example/${dshPath}`, dshPath),
      rewrite(dshPath, () => `https://evil.example/@deepseek-ai/dsh/-/dsh-${pinnedVersion}.tgz`),
      rewrite(dshPath, (source) => source.replace("https://", "https://user:secret@")),
      rewrite(bridgePath, (source) => source.replace(/[0-9a-f]{40}$/u, "f".repeat(40))),
      drop(bridgePath),
      drop(dshPath),
      (lock) => {
        delete packageEntry(lock, dshSession).integrity;
      },
      (lock) => {
        packageEntry(lock, dshSession).integrity = "sha1-deadbeef";
      },
      (lock) => {
        packageEntry(lock, dshSession).link = true;
      },
      cloneTo("node_modules/../escape", dshSession),
      cloneTo("other/@deepseek-ai/dsh", dshSession),
      drop(dshAgent),
      (lock) => {
        setVersion(lock, "node_modules/zod", "3.0.0");
      },
    ];
    for (const mutate of mutations) {
      const lock = freshLock();
      mutate(lock);
      writeFileSync(lockPath, JSON.stringify(lock));
      await expect(checkDshRuntimeLock({ lockPath })).rejects.toThrow();
    }
  });
  it("regenerates in isolation and replaces the lock atomically", async () => {
    const [root, lockPath] = existingLock();
    const calls: Array<{
      args: readonly string[];
      cwd: string;
      dependencies: string[] | null;
      hadLock: boolean;
    }> = [];
    const runNpm: NpmRunner = (args, { cwd }) => {
      calls.push({
        args: [...args],
        cwd,
        dependencies: manifestDependencies(cwd),
        hadLock: existsSync(join(cwd, "package-lock.json")),
      });
      if (args[0] === "view") return `${pinnedVersion}\n`;
      if (args[0] === "install") {
        writeFileSync(join(cwd, "package-lock.json"), realLockText);
        return "";
      }
      if (args[0] === "ci") return "";
      throw new Error(`Unexpected npm command: ${args.join(" ")}`);
    };
    await expect(updateDshRuntimeLock({ lockPath, runNpm })).resolves.toEqual({
      lockPath,
      dshVersion: pinnedVersion,
    });
    expect(calls.map((call) => call.args[0])).toEqual(["view", "install", "install", "ci"]);
    expect(calls[0]!.args).toEqual(
      expect.arrayContaining(["@deepseek-ai/dsh", "dist-tags.latest", "--prefer-online"]),
    );
    expect(calls.map((call) => [call.dependencies, call.hadLock])).toEqual([
      [null, false],
      [["@deepseek-ai/dsh"], false],
      [["@deepseek-ai/dsh", "dsh-acp-plus"], true],
      [["@deepseek-ai/dsh", "dsh-acp-plus"], true],
    ]);
    expect(calls.slice(1).every((call) => call.cwd !== root && !existsSync(call.cwd))).toBe(true);
    expect(readFileSync(lockPath, "utf8")).toBe(realLockText);
    expect(readdirSync(root)).toEqual(["runtime-lock.json"]);
  });
  it("preserves the existing lock when latest drifts, regeneration fails, or ci fails", async () => {
    const scenarios: Array<{ latest?: string; mutate?: (lock: Lock) => void; failAtCi?: boolean }> =
      [
        { latest: mismatchVersion },
        { latest: driftVersion },
        { latest: "not-a-version" },
        { mutate: (lock) => setVersion(lock, dshPath, mismatchVersion) },
        { failAtCi: true },
      ];
    for (const scenario of scenarios) {
      const [root, lockPath] = existingLock();
      const calls: string[] = [];
      const runNpm: NpmRunner = (args, { cwd }) => {
        calls.push(args[0] ?? "");
        if (args[0] === "view") return `${scenario.latest ?? pinnedVersion}\n`;
        if (args[0] === "install") {
          const lock = freshLock();
          scenario.mutate?.(lock);
          writeFileSync(join(cwd, "package-lock.json"), JSON.stringify(lock));
          return "";
        }
        if (args[0] === "ci") {
          if (scenario.failAtCi) throw new Error("npm ci verification failed");
          return "";
        }
        throw new Error(`Unexpected npm command: ${args.join(" ")}`);
      };
      await expect(updateDshRuntimeLock({ lockPath, runNpm })).rejects.toThrow();
      if (scenario.latest !== undefined) expect(calls).toEqual(["view"]);
      expect(readFileSync(lockPath, "utf8")).toBe("existing\n");
      expect(readdirSync(root)).toEqual(["runtime-lock.json"]);
    }
  });
});
