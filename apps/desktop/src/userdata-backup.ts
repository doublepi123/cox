import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";

const suffixes = ["-wal", "-shm", "-journal"] as const;

interface BackupEntry {
  readonly path: string;
  readonly mode: number;
  readonly files: ReadonlyArray<string | null>;
}

function isErrnoCode(error: unknown, codes: ReadonlyArray<string>): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return typeof error.code === "string" && codes.includes(error.code);
}

function parseManifest(raw: string): ReadonlyArray<BackupEntry> {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Invalid symlinked userdata backup manifest.");
  return parsed.map((obj: unknown) => {
    if (
      !obj ||
      typeof obj !== "object" ||
      Array.isArray(obj) ||
      !("path" in obj) ||
      typeof obj.path !== "string" ||
      !("mode" in obj) ||
      typeof obj.mode !== "number" ||
      !("files" in obj) ||
      !Array.isArray(obj.files) ||
      !obj.files.every((f) => f === null || typeof f === "string")
    ) {
      throw new Error("Invalid symlinked userdata backup entry.");
    }
    return { path: obj.path, mode: obj.mode, files: obj.files };
  });
}

async function collectSymlinks(directory: string, output: string[]): Promise<void> {
  for (const name of await readdir(directory)) {
    const path = join(directory, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) output.push(path);
    else if (info.isDirectory()) await collectSymlinks(path, output);
  }
}

export async function snapshotUserdataSymlinks(data: string, container: string): Promise<void> {
  const directory = join(container, "symlinked-files");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const realData = await realpath(data);
  const links: string[] = [];
  await collectSymlinks(data, links);
  const seenTargets = new Set<string>();
  const entries: BackupEntry[] = [];
  for (const link of links) {
    let target: string;
    try {
      target = await realpath(link);
    } catch (error) {
      if (isErrnoCode(error, ["ENOENT", "ELOOP", "ENOTDIR"])) continue;
      throw error;
    }
    if (target === realData || target.startsWith(realData + sep) || seenTargets.has(target)) {
      continue;
    }
    const info = await stat(target);
    if (!info.isFile()) continue;
    seenTargets.add(target);
    const index = String(entries.length);
    const paths = [target, ...suffixes.map((suffix) => target + suffix)];
    const saved: Array<string | null> = [];
    for (let offset = 0; offset < paths.length; offset++) {
      const candidate = paths[offset];
      if (candidate === undefined) continue;
      if (offset > 0) {
        try {
          if (!(await stat(candidate)).isFile()) {
            saved.push(null);
            continue;
          }
        } catch (error) {
          if (isErrnoCode(error, ["ENOENT"])) {
            saved.push(null);
            continue;
          }
          throw error;
        }
      }
      const name = String(index) + "-" + String(offset);
      await writeFile(join(directory, name), await readFile(candidate), { mode: 0o600 });
      saved.push(name);
    }
    entries.push({ path: target, mode: info.mode & 0o7777, files: saved });
  }
  await writeFile(join(directory, "manifest.json"), JSON.stringify(entries), { mode: 0o600 });
}

export async function restoreUserdataSymlinks(container: string): Promise<void> {
  const directory = join(container, "symlinked-files");
  const entries = await readFile(join(directory, "manifest.json"), "utf8")
    .then(parseManifest)
    .catch((error: unknown) => {
      if (isErrnoCode(error, ["ENOENT"])) return [] as ReadonlyArray<BackupEntry>;
      throw error;
    });
  for (const entry of entries) {
    const paths = [entry.path, ...suffixes.map((suffix) => entry.path + suffix)];
    for (let offset = 0; offset < paths.length; offset++) {
      const targetPath = paths[offset];
      const name = entry.files[offset];
      if (targetPath === undefined) continue;
      if (name === null || name === undefined) {
        if (offset > 0) await rm(targetPath, { force: true });
        continue;
      }
      const bytes = await readFile(join(directory, name));
      const mode = offset === 0 ? entry.mode : 0o600;
      const temporary = join(dirname(targetPath), "." + randomUUID() + ".cox-restore");
      await writeFile(temporary, bytes, { mode });
      if (offset === 0) await chmod(temporary, entry.mode);
      try {
        await rename(temporary, targetPath);
      } catch (error) {
        if (!isErrnoCode(error, ["EXDEV", "EPERM", "EACCES"])) {
          await rm(temporary, { force: true });
          throw error;
        }
        await writeFile(targetPath, bytes, { mode });
        await rm(temporary, { force: true });
      }
    }
  }
}
