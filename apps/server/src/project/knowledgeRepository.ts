// @effect-diagnostics nodeBuiltinImport:off - repository files require lstat, exclusive creation and no-follow file descriptors.
import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { KnowledgeEntry } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const maxEntries = 2_000;
const maxRepositoryBytes = 16 * 1024 * 1024;
export const maxKnowledgeBytes = 8 * 1024 * 1024;
const maxPlanLength = 128_000;
const isPlanId = Schema.is(KnowledgeEntry.fields.id);
const conflictMarker = /^<{7,}(?:[ \t]|$)/m;
const decodeRepository = Schema.decodeSync(
  Schema.fromJsonString(Schema.Array(KnowledgeEntry).check(Schema.isMaxLength(maxEntries))),
  { onExcessProperty: "error" },
);
const encodeEntry = Schema.encodeSync(Schema.fromJsonString(KnowledgeEntry));

async function inspect(file: string): Promise<Stats | null> {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

async function directoryExists(directory: string): Promise<boolean> {
  const stat = await inspect(directory);
  if (!stat) return false;
  if (!stat.isDirectory()) {
    throw new Error(`Knowledge directory ${path.basename(directory)} cannot be a symlink or file.`);
  }
  return true;
}

async function prepareDirectory(directory: string, create: boolean): Promise<boolean> {
  if (!path.isAbsolute(directory) || directory.split(path.sep).includes("..")) {
    throw new Error("Expected an absolute knowledge directory without traversal.");
  }
  const parent = path.dirname(directory);
  if (path.basename(parent) === ".cox") {
    if (!(await prepareDirectory(parent, create))) return false;
  } else if (!(await directoryExists(parent))) {
    if (!create) return false;
    if (path.basename(directory) === ".cox") throw new Error("Project directory is missing.");
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  }
  if (await directoryExists(directory)) return true;
  if (!create) return false;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await directoryExists(directory))) throw changed(directory);
  return true;
}

function sameVersion(previous: Stats | null, current: Stats | null): boolean {
  if (!previous || !current) return previous === current;
  return (
    previous.dev === current.dev &&
    previous.ino === current.ino &&
    previous.size === current.size &&
    previous.ctimeMs === current.ctimeMs &&
    previous.mtimeMs === current.mtimeMs
  );
}

function changed(file: string) {
  return new Error(
    `${path.basename(file)} changed on disk. Refresh project knowledge and try again.`,
  );
}

async function readFile(file: string, limit: number, skipPrefix?: Buffer) {
  const stat = await inspect(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new Error(`${path.basename(file)} must be a regular file without links.`);
  }
  if (stat.size > limit) throw new Error(`${path.basename(file)} is too large.`);
  const handle = await fs.open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!sameVersion(stat, await handle.stat())) throw changed(file);
    if (skipPrefix && stat.size >= skipPrefix.length) {
      const prefix = Buffer.alloc(skipPrefix.length);
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      if (bytesRead === prefix.length && prefix.equals(skipPrefix)) return undefined;
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw changed(file);
      offset += bytesRead;
    }
    if (!sameVersion(stat, await handle.stat())) throw changed(file);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { stat, text };
  } finally {
    await handle.close();
  }
}

export async function readKnowledgeState(
  file: string,
  skipPrefix?: Buffer,
): Promise<string | null | undefined> {
  const current = await readFile(file, maxKnowledgeBytes + 1024 * 1024, skipPrefix);
  return current === undefined ? undefined : (current?.text ?? null);
}

async function replaceFile(file: string, previous: Stats | null, text: string): Promise<void> {
  const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
  const handle = await fs.open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!sameVersion(previous, await inspect(file))) throw changed(file);
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

function validateEntries(entries: readonly KnowledgeEntry[]) {
  if (entries.length > maxEntries) throw new Error("Too many notes and todos in notes-todos.json.");
  const ids = new Set<string>();
  for (const entry of entries) {
    if ((entry.kind !== "note" && entry.kind !== "todo") || entry.personal) {
      throw new Error("Only project notes and todos can be stored in notes-todos.json.");
    }
    const id = entry.id.toLowerCase();
    if (ids.has(id)) throw new Error("Duplicate entry ID in notes-todos.json.");
    ids.add(id);
  }
}

async function loadRepository(file: string) {
  const current = await readFile(file, maxRepositoryBytes);
  if (!current) return { stat: null, entries: [] };
  if (conflictMarker.test(current.text))
    throw new Error("Resolve merge conflicts in notes-todos.json.");
  let entries: readonly KnowledgeEntry[];
  try {
    entries = decodeRepository(current.text);
  } catch (cause) {
    throw new Error("Invalid .cox/notes-todos.json. Repair the file before editing knowledge.", {
      cause,
    });
  }
  validateEntries(entries);
  return { stat: current.stat, entries };
}

export async function readKnowledgeRepository(root: string): Promise<readonly KnowledgeEntry[]> {
  const directory = path.join(root, ".cox");
  if (!(await prepareDirectory(directory, false))) return [];
  return (await loadRepository(path.join(directory, "notes-todos.json"))).entries;
}

export async function writeKnowledgeRepository(
  root: string,
  entries: readonly KnowledgeEntry[],
): Promise<void> {
  validateEntries(entries);
  const lines: string[] = [];
  let bytes = 3;
  for (const entry of entries) {
    const line = encodeEntry(entry);
    bytes += Buffer.byteLength(line) + 4;
    if (bytes > maxRepositoryBytes) throw new Error("notes-todos.json is too large.");
    lines.push(line);
  }
  const directory = path.join(root, ".cox");
  await prepareDirectory(directory, true);
  const file = path.join(directory, "notes-todos.json");
  const { stat } = await loadRepository(file);
  await replaceFile(file, stat, lines.length ? `[\n  ${lines.join(",\n  ")}\n]\n` : "[]\n");
}

function planPath(directory: string, id: string): string {
  if (!isPlanId(id)) throw new Error("Expected a UUID for the knowledge plan ID.");
  return path.join(directory, `${id}.md`);
}

function validatePlan(body: string) {
  if (body.length > maxPlanLength) throw new Error("Knowledge plan is too large.");
  if (body.includes("\0") || !body.isWellFormed()) throw new Error("Invalid knowledge plan text.");
  if (conflictMarker.test(body)) throw new Error("Resolve merge conflicts in the plan.");
}

async function loadPlan(file: string) {
  const current = await readFile(file, maxPlanLength * 3);
  if (current) validatePlan(current.text);
  return current;
}

export async function readKnowledgePlan(directory: string, id: string): Promise<string | null> {
  const file = planPath(directory, id);
  if (!(await prepareDirectory(directory, false))) return null;
  return (await loadPlan(file))?.text ?? null;
}

export async function writeKnowledgePlan(
  directory: string,
  id: string,
  body: string,
): Promise<void> {
  const file = planPath(directory, id);
  validatePlan(body);
  await prepareDirectory(directory, true);
  const current = await loadPlan(file);
  if (current?.text !== body) await replaceFile(file, current?.stat ?? null, body);
}

export async function deleteKnowledgePlan(directory: string, id: string): Promise<void> {
  const file = planPath(directory, id);
  if (!(await prepareDirectory(directory, false))) return;
  const current = await loadPlan(file);
  if (!current) return;
  if (!sameVersion(current.stat, await inspect(file))) throw changed(file);
  await fs.unlink(file);
}

export async function listKnowledgePlans(
  directory: string,
  remaining = { bytes: maxKnowledgeBytes, entries: maxEntries },
): Promise<readonly { id: string; body: string }[]> {
  if (!(await prepareDirectory(directory, false))) return [];
  const plans: { id: string; body: string }[] = [];
  const ids = new Set<string>();
  for await (const entry of await fs.opendir(directory)) {
    if (!entry.name.endsWith(".md")) continue;
    const id = entry.name.slice(0, -3);
    if (!isPlanId(id)) continue;
    if (ids.has(id.toLowerCase())) throw new Error("Duplicate knowledge plan ID.");
    ids.add(id.toLowerCase());
    if (--remaining.entries < 0) throw new Error("Too many knowledge plans.");
    const current = await loadPlan(path.join(directory, entry.name));
    if (!current) continue;
    remaining.bytes -= current.stat.size;
    if (remaining.bytes < 0) throw new Error("Knowledge plans are too large.");
    plans.push({ id, body: current.text });
  }
  return plans.sort((a, b) => a.id.localeCompare(b.id));
}
