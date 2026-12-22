// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  KnowledgeChange,
  KnowledgeEntry,
  KnowledgeSnapshot,
  KnowledgeSource,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  deleteKnowledgePlan,
  listKnowledgePlans,
  maxKnowledgeBytes,
  readKnowledgePlan,
  readKnowledgeRepository,
  readKnowledgeState,
  writeKnowledgePlan,
  writeKnowledgeRepository,
} from "./knowledgeRepository.ts";

export type KnowledgeScope = {
  readonly stateDir: string;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
};

const Local = Schema.Struct({
  snapshot: KnowledgeSnapshot,
  links: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      source: Schema.NullOr(KnowledgeSource),
      threadId: Schema.NullOr(ThreadId),
    }),
  ),
  baseline: Schema.Record(Schema.String, Schema.String),
});
type Local = typeof Local.Type;
const decodeLocal = Schema.decodeUnknownSync(Schema.fromJsonString(Local));
const decodePersonal = Schema.decodeUnknownSync(
  Schema.fromJsonString(KnowledgeSnapshot.fields.entries),
);
const decodeChange = Schema.decodeUnknownSync(KnowledgeChange);
const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const validSnapshot = Schema.is(KnowledgeSnapshot);
const empty: Local = {
  snapshot: {
    entries: [],
    pins: [],
    repositoryEnabled: false,
    toolsEnabled: true,
    memoryEnabled: true,
    revision: "initial",
  },
  links: [],
  baseline: {},
};

class KnowledgeFailure extends Error {}

let pending = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work).catch((error: unknown) => {
    if (error instanceof KnowledgeFailure) throw error;
    throw new Error(
      "Cannot access project knowledge. Check file permissions, format and repository conflicts.",
      { cause: error },
    );
  });
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function digest(value: unknown) {
  return NodeCrypto.createHash("sha256").update(stringify(value)).digest("hex");
}

function locations(scope: KnowledgeScope) {
  const home = Path.join(scope.stateDir, "knowledge");
  const project = Path.join(home, digest(scope.projectId));
  return {
    local: Path.join(project, "knowledge.json"),
    personal: Path.join(home, "personal.json"),
    privatePlans: Path.join(project, "plans"),
    sharedPlans: Path.join(scope.workspaceRoot, ".cox", "plans"),
  };
}

const inactivePrefix = Buffer.from('{"snapshot":{"memoryEnabled":false,"pins":[],');

async function loadLocal(file: string, forTurn = false): Promise<Local> {
  const text = await readKnowledgeState(file, forTurn ? inactivePrefix : undefined);
  if (text === undefined)
    return { ...empty, snapshot: { ...empty.snapshot, memoryEnabled: false } };
  return text === null ? empty : decodeLocal(text);
}

async function loadPersonal(file: string) {
  const text = await readKnowledgeState(file);
  if (text === null || text === undefined) return [];
  const entries = decodePersonal(text);
  if (
    entries.some(
      (entry) => !entry.personal || entry.kind !== "memory" || entry.source || entry.threadId,
    )
  ) {
    throw new KnowledgeFailure("Invalid personal memory storage scope.");
  }
  return entries;
}

async function saveFile(file: string, data: unknown) {
  await Fs.mkdir(Path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await Fs.writeFile(temp, stringify(data), { mode: 0o600, flag: "wx", flush: true });
    await Fs.rename(temp, file);
  } finally {
    await Fs.rm(temp, { force: true });
  }
}

function portable(entry: KnowledgeEntry) {
  return entry.kind === "note" || entry.kind === "todo";
}

function withoutLinks(entry: KnowledgeEntry): KnowledgeEntry {
  return { ...entry, source: null, threadId: null };
}

function indexEntries(entries: readonly KnowledgeEntry[]) {
  const index = new Map(entries.map((entry) => [entry.id, entry]));
  if (index.size !== entries.length)
    throw new KnowledgeFailure("Conflicting project knowledge IDs.");
  return index;
}

function checkSnapshotSize(snapshot: KnowledgeSnapshot) {
  const revisionBytes = 64;
  let bytes =
    revisionBytes +
    Buffer.byteLength(stringify({ ...snapshot, revision: "", entries: [], pins: [] }));
  for (const records of [snapshot.entries, snapshot.pins]) {
    bytes += Math.max(0, records.length - 1);
    for (const record of records) {
      bytes += Buffer.byteLength(stringify(record));
      if (bytes > maxKnowledgeBytes)
        throw new KnowledgeFailure("Project knowledge exceeds the 8 MiB snapshot limit.");
    }
  }
}

function validate(snapshot: KnowledgeSnapshot) {
  checkSnapshotSize(snapshot);
  if (!validSnapshot(snapshot))
    throw new KnowledgeFailure("Invalid project knowledge or size limit exceeded.");
  const index = indexEntries(snapshot.entries);
  const active = new Set<string>();
  const visited = new Set<string>();
  function visit(entry: KnowledgeEntry) {
    if (visited.has(entry.id)) return;
    if (active.has(entry.id)) throw new KnowledgeFailure("Todo dependencies cannot form a cycle.");
    active.add(entry.id);
    for (const id of entry.dependsOn) {
      const target = index.get(id);
      if (
        entry.kind !== "todo" ||
        !entry.planId ||
        target?.kind !== "todo" ||
        target.planId !== entry.planId
      ) {
        throw new KnowledgeFailure("Dependencies must be todos in the same plan.");
      }
      visit(target);
    }
    active.delete(entry.id);
    visited.add(entry.id);
  }
  for (const entry of snapshot.entries) {
    if (entry.personal && (entry.kind !== "memory" || entry.source || entry.threadId)) {
      throw new KnowledgeFailure("Only memory without project links can be personal.");
    }
    if (entry.kind !== "plan" && (entry.shared || entry.comments.length)) {
      throw new KnowledgeFailure("Only plans support sharing and line comments.");
    }
    if (entry.kind !== "todo" && entry.done)
      throw new KnowledgeFailure("Only todos can be completed.");
    if (entry.planId && (!portable(entry) || index.get(entry.planId)?.kind !== "plan")) {
      throw new KnowledgeFailure("Notes and todos must link to an existing plan.");
    }
    visit(entry);
  }
}

function newEntry(
  kind: KnowledgeEntry["kind"],
  title: string,
  author: KnowledgeEntry["author"],
  id: string,
  time: string,
): KnowledgeEntry {
  return {
    id,
    kind,
    title,
    author,
    createdAt: time,
    updatedAt: time,
    body: "",
    category: "",
    source: null,
    planId: null,
    dependsOn: [],
    priority: "normal",
    done: false,
    threadId: null,
    personal: false,
    shared: false,
    comments: [],
  };
}

function detachMissingPlans(entries: readonly KnowledgeEntry[]) {
  const plans = new Set(entries.filter((entry) => entry.kind === "plan").map((entry) => entry.id));
  return entries.map((entry) =>
    entry.planId && !plans.has(entry.planId) ? { ...entry, planId: null, dependsOn: [] } : entry,
  );
}

async function load(scope: KnowledgeScope) {
  const paths = locations(scope);
  const remaining = { bytes: maxKnowledgeBytes, entries: 2_000 };
  const [local, privatePlans, sharedPlans] = await Promise.all([
    loadLocal(paths.local),
    listKnowledgePlans(paths.privatePlans, remaining),
    listKnowledgePlans(paths.sharedPlans, remaining),
  ]);
  const settings = local.snapshot;
  const [personal, repository] = await Promise.all([
    settings.memoryEnabled ? loadPersonal(paths.personal) : [],
    settings.repositoryEnabled ? readKnowledgeRepository(scope.workspaceRoot) : [],
  ]);
  const metadata = indexEntries(settings.entries);
  const links = new Map(local.links.map((link) => [link.id, link]));
  const entries = settings.entries.filter(
    (entry) => entry.kind !== "plan" && (settings.memoryEnabled || entry.kind !== "memory"),
  );
  for (const entry of repository) {
    const link = links.get(entry.id);
    entries.push({ ...withoutLinks(entry), ...link });
  }
  for (const [files, shared] of [
    [privatePlans, false],
    [sharedPlans, true],
  ] as const) {
    for (const { id, body } of files) {
      const existing = metadata.get(id);
      const title =
        body
          .match(/^#\s+(.+)$/m)?.[1]
          ?.trim()
          .slice(0, 240) || id;
      const entry =
        existing?.kind === "plan" && existing.shared === shared
          ? existing
          : newEntry("plan", title, "user", id, "1970-01-01T00:00:00.000Z");
      entries.push({ ...entry, body, shared });
    }
  }
  entries.push(...personal);
  const ids = new Set(entries.map((entry) => entry.id));
  const snapshot: KnowledgeSnapshot = {
    ...settings,
    entries: detachMissingPlans(entries),
    pins: settings.pins.filter((pin) => ids.has(pin.entryId)),
  };
  validate(snapshot);
  const revision = digest([
    scope.projectId,
    scope.workspaceRoot,
    local,
    repository,
    privatePlans,
    sharedPlans,
    personal,
  ]);
  return { local, snapshot: { ...snapshot, revision }, repository };
}

function applyChange(
  snapshot: KnowledgeSnapshot,
  change: KnowledgeChange,
  author: KnowledgeEntry["author"],
): KnowledgeSnapshot {
  if (
    author === "agent" &&
    (!snapshot.toolsEnabled ||
      change.type === "settings" ||
      change.type === "pin" ||
      change.type === "sharePlan")
  ) {
    throw new KnowledgeFailure("Agent project knowledge access denied.");
  }
  const { entries, pins } = snapshot;
  const time = DateTime.formatIso(DateTime.nowUnsafe());
  if (change.type === "settings") {
    return {
      ...snapshot,
      memoryEnabled: change.memoryEnabled ?? snapshot.memoryEnabled,
      repositoryEnabled: change.repositoryEnabled ?? snapshot.repositoryEnabled,
      toolsEnabled: change.toolsEnabled ?? snapshot.toolsEnabled,
    };
  }
  if (change.type === "reorder") {
    const todos = indexEntries(entries.filter((entry) => entry.kind === "todo"));
    if (todos.size !== change.ids.length)
      throw new KnowledgeFailure("Reorder must include every todo.");
    let position = 0;
    return {
      ...snapshot,
      entries: entries.map((entry) => {
        if (entry.kind !== "todo") return entry;
        const id = change.ids[position++];
        const next = id && todos.get(id);
        if (!next) throw new KnowledgeFailure("Unknown or duplicate todo.");
        todos.delete(next.id);
        return next;
      }),
    };
  }
  if (change.type === "create") {
    const { kind, title } = change.fields;
    if (kind === "memory" && !snapshot.memoryEnabled)
      throw new KnowledgeFailure("Memory is disabled.");
    const entry = newEntry(kind, title, author, NodeCrypto.randomUUID(), time);
    return {
      ...snapshot,
      entries: [...entries, { ...entry, ...change.fields, title: title.trim() }],
    };
  }
  const target = entries.find((entry) => entry.id === change.id);
  if (!target) throw new KnowledgeFailure("Project knowledge entry not found.");
  if (change.type === "pin") {
    if (target.kind !== "note" && target.kind !== "decision" && target.kind !== "plan") {
      throw new KnowledgeFailure("Only notes, decisions and plans can be pinned.");
    }
    const next = pins.filter(
      (pin) => pin.entryId !== target.id || pin.threadId !== change.threadId,
    );
    if (change.pinned) next.push({ entryId: target.id, threadId: change.threadId });
    return { ...snapshot, pins: next };
  }
  if (change.type === "delete") {
    return {
      ...snapshot,
      entries: entries
        .filter((entry) => entry !== target)
        .map((entry) => {
          if (entry.planId === target.id)
            return { ...entry, planId: null, dependsOn: [], updatedAt: time };
          if (!entry.dependsOn.includes(target.id)) return entry;
          return {
            ...entry,
            dependsOn: entry.dependsOn.filter((id) => id !== target.id),
            updatedAt: time,
          };
        }),
      pins: pins.filter((pin) => pin.entryId !== target.id),
    };
  }
  if (change.type === "sharePlan" && target.kind !== "plan")
    throw new KnowledgeFailure("Only plans can be shared.");
  if (change.type === "update" && target.kind !== change.fields.kind)
    throw new KnowledgeFailure("Entry kind cannot change.");
  const patch =
    change.type === "sharePlan"
      ? { shared: change.shared }
      : { ...change.fields, title: change.fields.title.trim() };
  return {
    ...snapshot,
    entries: entries.map((entry) =>
      entry === target ? { ...entry, ...patch, updatedAt: time } : entry,
    ),
  };
}

function mergeRepository(
  snapshot: KnowledgeSnapshot,
  repository: readonly KnowledgeEntry[],
  baseline: Local["baseline"],
) {
  const local = indexEntries(snapshot.entries.filter(portable));
  const merged: KnowledgeEntry[] = [];
  for (const incoming of repository) {
    if (!portable(incoming)) throw new KnowledgeFailure("Invalid repository entry.");
    const remote = withoutLinks(incoming);
    const current = local.get(remote.id);
    local.delete(remote.id);
    const base = baseline[remote.id];
    const remoteHash = digest(remote);
    if (!current) {
      if (!base || base !== remoteHash) merged.push(remote);
      continue;
    }
    const localHash = digest(withoutLinks(current));
    if (localHash === remoteHash || remoteHash === base) merged.push(current);
    else if (localHash === base)
      merged.push({ ...remote, source: current.source, threadId: current.threadId });
    else
      throw new KnowledgeFailure(
        "Conflicting local and repository changes. Resolve them before enabling repository storage.",
      );
  }
  for (const entry of local.values()) {
    if (baseline[entry.id] !== digest(withoutLinks(entry))) merged.push(entry);
  }
  const entries = detachMissingPlans([
    ...snapshot.entries.filter((entry) => !portable(entry)),
    ...merged,
  ]);
  const ids = new Set(entries.map((entry) => entry.id));
  return { ...snapshot, entries, pins: snapshot.pins.filter((pin) => ids.has(pin.entryId)) };
}

export function readKnowledge(scope: KnowledgeScope): Promise<KnowledgeSnapshot> {
  return serialize(async () => (await load(scope)).snapshot);
}

export function readKnowledgeForTurn(
  scope: KnowledgeScope,
  threadId: ThreadId,
): Promise<KnowledgeSnapshot | null> {
  return serialize(async () => {
    const paths = locations(scope);
    const { snapshot } = await loadLocal(paths.local, true);
    const pins = snapshot.pins.filter((pin) => pin.threadId === threadId);
    if (!pins.length && !snapshot.memoryEnabled) return null;
    const unresolved = new Set(pins.map((pin) => pin.entryId));
    const entries: KnowledgeEntry[] = [];
    const plans: KnowledgeEntry[] = [];
    for (const entry of snapshot.entries) {
      if (entry.kind === "memory" && snapshot.memoryEnabled) entries.push(entry);
      if (!unresolved.delete(entry.id)) continue;
      if (entry.kind === "note" || entry.kind === "decision") entries.push(entry);
      if (entry.kind === "plan") plans.push(entry);
    }
    if (unresolved.size && snapshot.repositoryEnabled) {
      for (const entry of await readKnowledgeRepository(scope.workspaceRoot)) {
        if (entry.kind === "note" && unresolved.has(entry.id)) entries.push(withoutLinks(entry));
      }
    }
    let remaining = maxKnowledgeBytes;
    plans.sort((a, b) => Number(a.shared) - Number(b.shared) || a.id.localeCompare(b.id));
    for (const plan of plans) {
      const body = await readKnowledgePlan(
        plan.shared ? paths.sharedPlans : paths.privatePlans,
        plan.id,
      );
      if (body === null) continue;
      remaining -= Buffer.byteLength(body);
      if (remaining < 0) throw new KnowledgeFailure("Pinned plans are too large.");
      entries.push({ ...plan, body });
    }
    if (snapshot.memoryEnabled) entries.push(...(await loadPersonal(paths.personal)));
    if (!entries.length && !(snapshot.memoryEnabled && snapshot.toolsEnabled)) return null;
    const index = indexEntries(entries);
    const selected = { ...snapshot, entries, pins: pins.filter((pin) => index.has(pin.entryId)) };
    checkSnapshotSize(selected);
    return selected;
  });
}

export function writeKnowledge(
  scope: KnowledgeScope,
  revision: string,
  change: KnowledgeChange,
  author: KnowledgeEntry["author"],
): Promise<KnowledgeSnapshot> {
  return serialize(async () => {
    const paths = locations(scope);
    const { local, snapshot, repository } = await load(scope);
    if (revision !== snapshot.revision)
      throw new KnowledgeFailure("Project knowledge changed. Refresh before saving.");
    let next = applyChange(snapshot, decodeChange(change), author);
    const enabling = next.repositoryEnabled && !snapshot.repositoryEnabled;
    const remote = enabling ? await readKnowledgeRepository(scope.workspaceRoot) : repository;
    if (enabling) next = mergeRepository(next, remote, local.baseline);
    const hidden = snapshot.memoryEnabled
      ? []
      : local.snapshot.entries.filter((entry) => entry.kind === "memory");
    const revealed =
      !snapshot.memoryEnabled && next.memoryEnabled ? await loadPersonal(paths.personal) : [];
    validate(
      hidden.length || revealed.length
        ? { ...next, entries: [...next.entries, ...hidden, ...revealed] }
        : next,
    );
    const before = indexEntries(snapshot.entries);
    const after = indexEntries(next.entries);
    const planDir = (entry: KnowledgeEntry) =>
      entry.shared ? paths.sharedPlans : paths.privatePlans;
    for (const entry of snapshot.entries) {
      if (entry.kind !== "plan") continue;
      const updated = after.get(entry.id);
      if (
        (updated?.shared !== entry.shared || updated.body !== entry.body) &&
        (await readKnowledgePlan(planDir(entry), entry.id)) !== entry.body
      ) {
        throw new KnowledgeFailure("Plan changed on disk. Refresh before saving.");
      }
    }
    for (const entry of next.entries) {
      if (entry.kind !== "plan") continue;
      const old = before.get(entry.id);
      if (old?.shared !== entry.shared || old.body !== entry.body) {
        if (
          old?.shared !== entry.shared &&
          (await readKnowledgePlan(planDir(entry), entry.id)) !== null
        ) {
          throw new KnowledgeFailure("A plan already exists at the destination.");
        }
        await writeKnowledgePlan(planDir(entry), entry.id, entry.body);
      }
    }
    const synced = next.repositoryEnabled ? next.entries.filter(portable) : [];
    const previous = snapshot.repositoryEnabled ? snapshot.entries.filter(portable) : [];
    if (
      next.repositoryEnabled &&
      (enabling ||
        previous.length !== synced.length ||
        synced.some((entry, i) => previous[i] !== entry))
    ) {
      if (digest(remote) !== digest(await readKnowledgeRepository(scope.workspaceRoot))) {
        throw new KnowledgeFailure("Repository knowledge changed. Refresh before saving.");
      }
      await writeKnowledgeRepository(scope.workspaceRoot, synced.map(withoutLinks));
    }
    const privateEntries = next.entries
      .filter((entry) => !entry.personal && !(next.repositoryEnabled && portable(entry)))
      .map((entry) => (entry.kind === "plan" ? { ...entry, body: "" } : entry));
    privateEntries.push(...hidden);
    const { memoryEnabled, pins, ...settings } = next;
    const stored: Local = {
      snapshot: {
        memoryEnabled,
        pins,
        ...settings,
        entries: privateEntries,
        revision: NodeCrypto.randomUUID(),
      },
      links: next.repositoryEnabled
        ? synced
            .filter((entry) => entry.source || entry.threadId)
            .map(({ id, source, threadId }) => ({ id, source, threadId }))
        : [],
      baseline: next.repositoryEnabled
        ? {}
        : snapshot.repositoryEnabled
          ? Object.fromEntries(repository.map((entry) => [entry.id, digest(withoutLinks(entry))]))
          : local.baseline,
    };
    const personal = next.entries.filter((entry) => entry.personal);
    const previousPersonal = snapshot.entries.filter((entry) => entry.personal);
    const personalChanged =
      previousPersonal.length !== personal.length ||
      personal.some((entry, i) => previousPersonal[i] !== entry);
    if (personalChanged && personal.length >= previousPersonal.length)
      await saveFile(paths.personal, personal);
    await saveFile(paths.local, stored);
    if (personalChanged && personal.length < previousPersonal.length)
      await saveFile(paths.personal, personal);
    for (const entry of snapshot.entries) {
      if (entry.kind === "plan" && after.get(entry.id)?.shared !== entry.shared) {
        if ((await readKnowledgePlan(planDir(entry), entry.id)) !== entry.body) {
          throw new KnowledgeFailure(
            "Plan changed during the move or deletion. The original was retained.",
          );
        }
        await deleteKnowledgePlan(planDir(entry), entry.id);
      }
    }
    return (await load(scope)).snapshot;
  });
}
