// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  StoredCapture,
  captureView,
  commitCapture,
  configureCapture,
  reserveCapture,
  type CaptureCursor,
  type CaptureDirection,
} from "./capturePolicy.ts";
import {
  AgentDirectory,
  AgentDirectoryWrite,
  TeamProfiles,
  type TeamProfile,
  type TaskTeamInput,
  type TaskRole,
  KnowledgeChange,
  KnowledgeEntry,
  KnowledgeSnapshot,
  KnowledgeSource,
  KnowledgeTodoTask,
  MemoryMaintenanceSettings,
  type MemoryCaptureSettings,
  MemorySuggestion,
  isUnsafeKnowledgeMemory,
  type MemoryAgent,
  type ProjectId,
  type ProjectTaskSummary,
  type MemoryMaintenanceState,
  type WorkflowRun,
  ThreadId,
} from "@t3tools/contracts";
import { captureTeamLesson } from "./TeamLessons.ts";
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

import {
  type FileCopy,
  TaskFileError,
  originalTaskFile,
  planTaskCopies,
  planTaskFiles,
  removedTaskFiles,
  taskFiles,
  withoutTaskFile,
} from "./TaskFiles.ts";

export type KnowledgeScope = {
  readonly attachmentsDir?: string;
  readonly stateDir: string;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
};

const StoredSettings = Schema.Struct({
  schedule: Schema.optionalKey(MemoryMaintenanceSettings.fields.schedule),
  autoApply: Schema.optionalKey(MemoryMaintenanceSettings.fields.autoApply),
  agent: Schema.optionalKey(MemoryMaintenanceSettings.fields.agent),
  allowAgentThread: Schema.optionalKey(Schema.Boolean),
  endpoint: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.Unknown),
});
type StoredSettings = typeof StoredSettings.Type;
type MaintenanceSettings = {
  readonly schedule: MemoryMaintenanceSettings["schedule"];
  readonly autoApply: boolean;
  readonly agent: MemoryAgent | null;
  readonly agentScheduleAllowed: boolean;
  readonly endpoint?: string;
};
const MaintenanceBeforeEntry = Schema.Struct({
  index: Schema.Int,
  entry: KnowledgeEntry,
});
const MaintenanceBefore = Schema.Struct({
  entries: Schema.Array(MaintenanceBeforeEntry),
  createdIds: Schema.Array(Schema.String),
  binding: Schema.String,
  order: Schema.optionalKey(Schema.Array(Schema.String)),
});
const StoredMaintenance = Schema.Struct({
  version: Schema.optionalKey(Schema.Literal(1)),
  settings: Schema.optionalKey(StoredSettings),
  suggestions: Schema.optionalKey(Schema.Array(MemorySuggestion)),
  lastRunAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lastRunId: Schema.optionalKey(Schema.String),
  binding: Schema.optionalKey(Schema.NullOr(Schema.String)),
  resultIds: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  before: Schema.optionalKey(Schema.NullOr(MaintenanceBefore)),
});
type StoredMaintenance = typeof StoredMaintenance.Type;
type MaintenanceBefore = typeof MaintenanceBefore.Type;
type MaintenanceBeforeEntry = typeof MaintenanceBeforeEntry.Type;

const Local = Schema.Struct({
  snapshot: KnowledgeSnapshot,
  links: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      source: Schema.NullOr(KnowledgeSource),
      threadId: Schema.NullOr(ThreadId),
      task: Schema.optionalKey(KnowledgeTodoTask),
    }),
  ),
  baseline: Schema.Record(Schema.String, Schema.String),
  maintenance: Schema.optionalKey(StoredMaintenance),
  capture: Schema.optionalKey(StoredCapture),
});
type Local = typeof Local.Type;
const decodeLocal = Schema.decodeUnknownSync(Schema.fromJsonString(Local));
const decodePersonal = Schema.decodeUnknownSync(
  Schema.fromJsonString(KnowledgeSnapshot.fields.entries),
);
const decodeChange = Schema.decodeUnknownSync(KnowledgeChange);
const decodeCapturedEntry = Schema.decodeUnknownSync(KnowledgeEntry);
const decodeSettings = Schema.decodeUnknownSync(MemoryMaintenanceSettings);
const decodeSuggestions = Schema.decodeUnknownSync(Schema.Array(MemorySuggestion));
const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const validSnapshot = Schema.is(KnowledgeSnapshot);
const empty: Local = {
  snapshot: {
    entries: [],
    pins: [],
    repositoryEnabled: false,
    toolsEnabled: true,
    memoryEnabled: false,
    revision: "initial",
  },
  links: [],
  baseline: {},
};

export type MaintenanceMutation =
  | {
      readonly type: "capture";
      readonly settings: MemoryCaptureSettings;
      readonly at: string;
    }
  | {
      readonly type: "captureReserve";
      readonly direction: CaptureDirection;
      readonly at: string;
      readonly runId?: string;
    }
  | {
      readonly type: "captureResult";
      readonly direction: CaptureDirection;
      readonly cursor: CaptureCursor;
      readonly facts: readonly { title: string; body: string }[];
      readonly at: string;
    }
  | { readonly type: "captureFailure"; readonly error: string }
  | {
      readonly type: "settings";
      readonly settings: MemoryMaintenanceSettings;
      readonly endpoint?: string;
      readonly allowAgentThread?: boolean;
    }
  | {
      readonly type: "result";
      readonly suggestions: readonly MemorySuggestion[];
      readonly at: string;
    }
  | { readonly type: "failure"; readonly error: string; readonly at: string }
  | { readonly type: "thread"; readonly at: string; readonly runId: string }
  | { readonly type: "apply"; readonly indexes: readonly number[] }
  | { readonly type: "undo" }
  | { readonly type: "dismiss" };

const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

function timestampMs(value: string) {
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toEpochMillis(parsed.value) : null;
}

const defaultSettings: MaintenanceSettings = {
  schedule: "off",
  autoApply: false,
  agent: null,
  agentScheduleAllowed: false,
};

function normalizeSettings(raw: StoredSettings | undefined): MaintenanceSettings {
  const legacyModel =
    raw !== undefined &&
    !Object.hasOwn(raw, "agent") &&
    raw.model !== undefined &&
    raw.model !== null;
  const agent = raw?.agent ?? null;
  const storedSchedule = raw?.schedule ?? defaultSettings.schedule;
  const consented = raw?.allowAgentThread === true;
  const schedule =
    legacyModel || (agent !== null && storedSchedule !== "off" && !consented)
      ? "off"
      : storedSchedule;
  return {
    schedule,
    autoApply: raw?.autoApply ?? defaultSettings.autoApply,
    agent,
    agentScheduleAllowed: agent !== null && schedule !== "off" && consented,
    ...(raw !== undefined && agent !== null && raw.endpoint !== undefined
      ? { endpoint: raw.endpoint }
      : {}),
  };
}

function normalizeMaintenance(raw: StoredMaintenance | undefined) {
  return {
    version: 1 as const,
    settings: normalizeSettings(raw?.settings),
    suggestions: raw?.suggestions ?? [],
    lastRunAt: raw?.lastRunAt ?? null,
    error: raw?.error ?? null,
    ...(raw?.lastRunId !== undefined ? { lastRunId: raw.lastRunId } : {}),
    binding: raw?.binding ?? null,
    resultIds: raw?.resultIds ?? null,
    before: raw?.before ?? null,
  };
}

type NormalizedMaintenance = ReturnType<typeof normalizeMaintenance>;

const localFileLimit = maxKnowledgeBytes + 1024 * 1024;

function localBytes(value: unknown) {
  return Buffer.byteLength(stringify(value));
}

function maintenanceRecord(maintenance: NormalizedMaintenance): StoredMaintenance {
  const { schedule, autoApply, agent, agentScheduleAllowed, endpoint } = maintenance.settings;
  return {
    version: 1,
    settings: {
      schedule,
      autoApply,
      agent,
      ...(agentScheduleAllowed && agent !== null && schedule !== "off"
        ? { allowAgentThread: true }
        : {}),
      ...(endpoint !== undefined ? { endpoint } : {}),
    },
    suggestions: maintenance.suggestions,
    lastRunAt: maintenance.lastRunAt,
    error: maintenance.error,
    ...(maintenance.lastRunId !== undefined ? { lastRunId: maintenance.lastRunId } : {}),
    binding: maintenance.binding,
    resultIds: maintenance.resultIds,
    before: maintenance.before,
  };
}

function fitStoredLocal(stored: Local, trimMaintenance: boolean): Local {
  if (localBytes(stored) <= localFileLimit) return stored;
  if (!trimMaintenance || !stored.maintenance)
    throw new KnowledgeFailure("Project knowledge exceeds the local storage limit.");
  const maintenance = normalizeMaintenance(stored.maintenance);
  const candidates: NormalizedMaintenance[] = [
    { ...maintenance, before: null },
    { ...maintenance, before: null, suggestions: [], binding: null },
    { ...maintenance, before: null, suggestions: [], binding: null, resultIds: null },
  ];
  for (const candidate of candidates) {
    const next: Local = { ...stored, maintenance: maintenanceRecord(candidate) };
    if (localBytes(next) <= localFileLimit) return next;
  }
  throw new KnowledgeFailure("Project knowledge exceeds the local storage limit.");
}

class KnowledgeFailure extends Error {}

let pending = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work).catch((error: unknown) => {
    if (error instanceof KnowledgeFailure || error instanceof TaskFileError) throw error;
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
    files: { originals: Path.join(project, "task-files"), uploads: scope.attachmentsDir },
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

const decodeGlobals = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ roles: AgentDirectory.fields.globals, teams: TeamProfiles }),
  ),
);
const decodeAgentWrite = Schema.decodeUnknownSync(AgentDirectoryWrite);
const globalFile = (stateDir: string) => Path.join(stateDir, "knowledge", "teams.json");

async function globalDirectory(stateDir: string) {
  const text = await readKnowledgeState(globalFile(stateDir));
  return text ? decodeGlobals(text) : { roles: [], teams: [] };
}

function directory(stateDir: string, scope?: KnowledgeScope) {
  return Promise.all([
    globalDirectory(stateDir),
    scope ? loadLocal(locations(scope).local) : empty,
  ]).then(([{ roles: globals, teams: globalTeams }, stored]) => {
    const local = stored.snapshot.taskRoles ?? [];
    const teams = stored.snapshot.teams ?? [];
    return {
      globals,
      local,
      teams,
      globalTeams,
      revision: digest([scope?.projectId, globals, local, teams, globalTeams]),
    };
  });
}

export function readAgentDirectory(stateDir: string, scope?: KnowledgeScope) {
  return serialize(() => directory(stateDir, scope));
}

function resolveOwners(
  entries: readonly KnowledgeEntry[],
  agents: readonly TaskRole[],
  teams?: readonly TeamProfile[],
) {
  const ids = new Set(agents.map((role) => role.id));
  const available = teams && new Set(teams.map((team) => team.id));
  return entries.map((entry) => {
    if (available && entry.task?.ownerTeamId) {
      const { ownerTeamId, collaboratorTeamIds, ...task } = entry.task;
      if (!available.has(ownerTeamId)) return { ...entry, task };
      const collaborators = collaboratorTeamIds?.filter((id) => available.has(id));
      if (collaborators && collaborators.length !== collaboratorTeamIds?.length)
        return { ...entry, task: { ...task, ownerTeamId, collaboratorTeamIds: collaborators } };
    }
    if (!entry.task?.ownerId || ids.has(entry.task.ownerId)) return entry;
    const { ownerId: _owner, ...task } = entry.task;
    return { ...entry, task };
  });
}

function usesRole(team: TeamProfile, id: string) {
  return team.leadId === id || team.members.some((member) => member.roleId === id);
}

function checkTeamUsage(teams: readonly TeamProfile[] | undefined, id: string) {
  if (teams?.some((team) => usesRole(team, id)))
    throw new KnowledgeFailure("Remove this role from its teams first.");
}

function saveProfile<T extends TaskRole | TeamProfile>(records: T[], value: T) {
  const index = records.findIndex((row) => row.id === value.id);
  const name = value.name.trim();
  if (records.some((row, i) => i !== index && row.name.trim().toLowerCase() === name.toLowerCase()))
    throw new KnowledgeFailure("This name already exists in this scope.");
  if (index === -1 && records.length >= 32) throw new KnowledgeFailure("Directory limit reached.");
  records[index === -1 ? records.length : index] = { ...value, name };
}

export function writeAgentDirectory(
  stateDir: string,
  input: AgentDirectoryWrite,
  scope?: KnowledgeScope,
) {
  return serialize(async () => {
    const { revision, change, projectId, scope: placement } = decodeAgentWrite(input);
    const global = placement === "global";
    if (
      scope?.projectId !== projectId ||
      (!scope && !global) ||
      (scope && scope.stateDir !== stateDir)
    )
      throw new KnowledgeFailure("Invalid agent scope.");
    const current = await directory(stateDir, scope);
    if (current.revision !== revision)
      throw new KnowledgeFailure("The team changed. Refresh before saving.");
    const original = global ? current.globals : current.local;
    const roles = [...original];
    const teams = [...(global ? current.globalTeams : current.teams)];
    switch (change.type) {
      case "save":
        saveProfile(roles, change.role);
        break;
      case "remove": {
        const index = roles.findIndex((role) => role.id === change.roleId);
        if (index < 0) throw new KnowledgeFailure("Agent not found.");
        checkTeamUsage(teams, change.roleId);
        roles.splice(index, 1);
        break;
      }
      case "saveTeam": {
        const { team } = change;
        for (const role of change.roles ?? []) {
          if (!usesRole(team, role.id) || roles.some((r) => r.id === role.id))
            throw new KnowledgeFailure("Only new roles used by this team may be added.");
          saveProfile(roles, role);
        }
        const available = new Set([...roles, ...(global ? [] : current.globals)].map((r) => r.id));
        if (
          (team.leadId && !available.has(team.leadId)) ||
          team.members.some((m) => !available.has(m.roleId))
        )
          throw new KnowledgeFailure("Unknown role in this scope.");
        if (team.isDefault) {
          for (const [i, row] of teams.entries()) {
            if (row.isDefault) teams[i] = { ...row, isDefault: false };
          }
        }
        saveProfile(teams, team);
        break;
      }
      case "removeTeam": {
        const index = teams.findIndex((team) => team.id === change.teamId);
        if (index < 0) throw new KnowledgeFailure("Team not found.");
        teams.splice(index, 1);
        break;
      }
    }
    const newRoles = new Set(
      roles.filter((role) => !original.some((r) => r.id === role.id)).map((r) => r.id),
    );
    const teamId = change.type === "saveTeam" ? change.team.id : undefined;
    if (global) {
      const file = globalFile(stateDir);
      if (newRoles.size || teamId || change.type === "remove") {
        await Fs.mkdir(Path.dirname(file), { recursive: true, mode: 0o700 });
        for (const dir of await Fs.readdir(Path.dirname(file), { withFileTypes: true })) {
          if (!dir.isDirectory() || !/^[a-f0-9]{64}$/.test(dir.name)) continue;
          const stored = await loadLocal(Path.join(Path.dirname(file), dir.name, "knowledge.json"));
          if (stored.snapshot.taskRoles?.some((r) => newRoles.has(r.id)))
            throw new KnowledgeFailure("Conflicting agent ID.");
          if (stored.snapshot.teams?.some((team) => team.id === teamId))
            throw new KnowledgeFailure("Conflicting team ID.");
          if (change.type === "remove") checkTeamUsage(stored.snapshot.teams, change.roleId);
        }
      }
      if (localBytes({ roles, teams }) > 1024 * 1024)
        throw new KnowledgeFailure("Agent directory is too large.");
      await saveFile(file, { roles, teams });
    } else if (scope) {
      if (current.globals.some((r) => newRoles.has(r.id)))
        throw new KnowledgeFailure("Conflicting agent ID.");
      if (current.globalTeams.some((team) => team.id === teamId))
        throw new KnowledgeFailure("Conflicting team ID.");
      const path = locations(scope).local;
      const stored = await loadLocal(path);
      const snapshot = {
        ...stored.snapshot,
        taskRoles: roles,
        teams,
        revision: NodeCrypto.randomUUID(),
      };
      checkSnapshotSize(snapshot);
      await saveFile(path, fitStoredLocal({ ...stored, snapshot }, false));
    }
    return directory(stateDir, scope);
  });
}

function portable(entry: KnowledgeEntry) {
  return entry.kind === "note" || entry.kind === "todo";
}

function withoutLinks(entry: KnowledgeEntry): KnowledgeEntry {
  const { task: _task, ...rest } = entry;
  return { ...rest, source: null, threadId: null };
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
  const [local, privatePlans, sharedPlans, globals] = await Promise.all([
    loadLocal(paths.local),
    listKnowledgePlans(paths.privatePlans, remaining),
    listKnowledgePlans(paths.sharedPlans, remaining),
    globalDirectory(scope.stateDir),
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
    ...(globals.roles.length ? { globalTaskRoles: globals.roles } : {}),
    ...(globals.teams.length ? { globalTeams: globals.teams } : {}),
    entries: resolveOwners(
      detachMissingPlans(entries),
      [...(settings.taskRoles ?? []), ...globals.roles],
      [...(settings.teams ?? []), ...globals.teams],
    ),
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
    globals,
  ]);
  return { local, snapshot: { ...snapshot, revision }, repository };
}

type TaskMutation = Extract<KnowledgeChange, { type: "task" }>;
type TaskEvent = NonNullable<KnowledgeTodoTask["history"]>[number];

function updateTask(
  snapshot: KnowledgeSnapshot,
  target: KnowledgeEntry,
  change: TaskMutation,
  time: string,
): KnowledgeSnapshot {
  if (target.kind !== "todo") throw new KnowledgeFailure("Expected a project todo.");
  const task = target.task ?? {};
  const roles = snapshot.taskRoles ?? [];
  const allRoles = [...roles, ...(snapshot.globalTaskRoles ?? [])];
  const { submittedAt, rejectReason: _reason, ...rest } = task;
  const { entries } = snapshot;
  const replace = (next: KnowledgeTodoTask, done = target.done): KnowledgeSnapshot => ({
    ...snapshot,
    entries: entries.map((entry) => (entry === target ? { ...entry, task: next, done } : entry)),
  });
  const record = (state: KnowledgeTodoTask, event: TaskEvent) => ({
    ...state,
    history: [...(state.history ?? []), event].slice(-200),
  });
  switch (change.action) {
    case "collaborators": {
      const teams = [...(snapshot.teams ?? []), ...(snapshot.globalTeams ?? [])];
      if (
        !task.ownerTeamId ||
        change.teamIds.some(
          (id) => id === task.ownerTeamId || !teams.some((team) => team.id === id),
        )
      )
        throw new KnowledgeFailure("Choose an owner and distinct teams available in this project.");
      return replace({ ...task, collaboratorTeamIds: change.teamIds });
    }
    case "archive": {
      if (Boolean(task.archivedAt) === change.archived) return snapshot;
      const { archivedAt: _archivedAt, ...active } = task;
      return replace(change.archived ? { ...task, archivedAt: time } : active);
    }
    case "bind": {
      const { workflow: _old, ...base } = task;
      return replace(change.workflow ? { ...base, workflow: change.workflow } : base);
    }
    case "run": {
      const owner = entries.find((e) => e.task?.runs?.some((r) => r.id === change.runId));
      if (owner === target) return snapshot;
      if (owner) throw new KnowledgeFailure("Workflow run already assigned to a task.");
      if (change.dispatchKey && task.runs?.some((run) => run.dispatchKey === change.dispatchKey))
        throw new KnowledgeFailure("This dispatch is already linked.");
      return replace({
        ...task,
        runs: [
          ...(task.runs ?? []),
          {
            id: change.runId,
            title: change.title,
            at: time,
            ...(change.teamId ? { teamId: change.teamId } : {}),
            ...(change.dispatchKey ? { dispatchKey: change.dispatchKey } : {}),
          },
        ],
      });
    }
    case "role": {
      const role = change.role;
      if (snapshot.globalTaskRoles?.some((r) => r.id === role.id))
        throw new KnowledgeFailure("Conflicting agent ID.");
      if (
        roles.some(
          (r) => r.id !== role.id && r.name.trim().toLowerCase() === role.name.trim().toLowerCase(),
        )
      )
        throw new KnowledgeFailure("Duplicate task role.");
      return {
        ...snapshot,
        taskRoles: roles.some((r) => r.id === role.id)
          ? roles.map((r) => (r.id === role.id ? role : r))
          : [...roles, role],
      };
    }
    case "removeRole": {
      checkTeamUsage(snapshot.teams, change.roleId);
      const taskRoles = roles.filter((r) => r.id !== change.roleId);
      return {
        ...snapshot,
        taskRoles,
        entries: resolveOwners(entries, [...taskRoles, ...(snapshot.globalTaskRoles ?? [])]),
      };
    }
    case "owner": {
      const { ownerId: _owner, ownerTeamId: _team, collaboratorTeamIds, ...others } = task;
      if (change.teamId) {
        if (
          change.roleId ||
          ![...(snapshot.teams ?? []), ...(snapshot.globalTeams ?? [])].some(
            (team) => team.id === change.teamId,
          )
        )
          throw new KnowledgeFailure("Unknown or ambiguous task team.");
        const remaining = collaboratorTeamIds?.filter((id) => id !== change.teamId);
        return replace({
          ...others,
          ownerTeamId: change.teamId,
          ...(remaining?.length ? { collaboratorTeamIds: remaining } : {}),
        });
      }
      if (change.roleId === null) return replace(others);
      const role = allRoles.find((r) => r.id === change.roleId);
      if (!role) throw new KnowledgeFailure("Unknown task role.");
      return replace({
        ...others,
        ownerId: role.id,
        ...(!task.budget && role.budget ? { budget: { softTokenLimit: role.budget } } : {}),
      });
    }
    case "reserve": {
      const role = allRoles.find((r) => r.id === change.roleId);
      if (
        !role ||
        target.done ||
        task.archivedAt ||
        task.submittedAt ||
        target.dependsOn.some((id) => !entries.some((e) => e.id === id && e.done))
      )
        throw new KnowledgeFailure("Task or role unavailable.");
      const cutoff = Date.parse(time) - 120000;
      const held = entries
        .flatMap((e) => e.task?.reservations ?? [])
        .filter((r) => Date.parse(r.at) > cutoff);
      if (
        held.some((r) => r.messageId === change.messageId) ||
        held.filter((r) => r.roleId === role.id).length >= role.concurrency
      )
        throw new KnowledgeFailure("Task role is busy.");
      return replace({
        ...task,
        reservations: [
          ...(task.reservations ?? []).filter((r) => Date.parse(r.at) > cutoff),
          { roleId: role.id, messageId: change.messageId, at: time },
        ],
      });
    }
    case "release":
      return replace({
        ...task,
        reservations: (task.reservations ?? []).filter((r) => r.messageId !== change.messageId),
      });
    case "note":
      return replace({
        ...task,
        notes: [
          ...(task.notes ?? []),
          {
            at: time,
            text: change.text,
            ...(change.attachments?.length ? { attachments: change.attachments } : {}),
          },
        ],
      });
    case "removeAttachment":
      return replace(withoutTaskFile(task, change.attachmentId));
    case "document": {
      const ids = task.documentIds ?? [];
      if (
        change.linked &&
        !entries.some(
          (entry) =>
            entry.id === change.documentId &&
            (entry.kind === "note" || entry.kind === "decision") &&
            !entry.personal,
        )
      )
        throw new KnowledgeFailure("Document is unavailable in this project.");
      if (ids.includes(change.documentId) === change.linked) return snapshot;
      return replace({
        ...task,
        documentIds: change.linked
          ? [...ids, change.documentId]
          : ids.filter((id) => id !== change.documentId),
      });
    }
    case "saveResult": {
      const document = newEntry(
        change.kind,
        change.title.trim(),
        "user",
        NodeCrypto.randomUUID(),
        time,
      );
      const linked = replace({ ...task, documentIds: [...(task.documentIds ?? []), document.id] });
      return {
        ...linked,
        entries: [
          ...linked.entries,
          { ...document, body: change.body, source: change.source ?? null },
        ],
      };
    }
    case "references": {
      if (
        new Set(change.links.map((link) => JSON.stringify([link.kind, link.id]))).size !==
        change.links.length
      )
        throw new KnowledgeFailure("Duplicate task reference.");
      return replace({ ...task, references: change.links });
    }
    case "budget": {
      const { budget: _budget, ...withoutBudget } = task;
      return replace(
        change.limit === null
          ? withoutBudget
          : { ...task, budget: { softTokenLimit: change.limit } },
      );
    }
    case "acceptance": {
      if (target.done || submittedAt)
        throw new KnowledgeFailure("Reopen or return the task first.");
      const { acceptance: _acceptance, ...withoutPolicy } = task;
      return replace(change.enabled ? { ...task, acceptance: "user" } : withoutPolicy);
    }
    case "submit":
    case "approve":
    case "reject": {
      if (target.done || !task.acceptance || Boolean(submittedAt) !== (change.action !== "submit"))
        throw new KnowledgeFailure("Task review is no longer available.");
      if (change.action === "reject") {
        return replace(
          record(
            { ...rest, rejectReason: change.reason },
            { action: "reject", at: time, reason: change.reason },
          ),
        );
      }
      if (
        target.dependsOn.some(
          (id) => !entries.some((e) => e.id === id && e.done && e.planId === target.planId),
        )
      )
        throw new KnowledgeFailure("Complete dependencies before submitting or accepting.");
      const approve = change.action === "approve";
      return replace(
        record(approve ? rest : { ...rest, submittedAt: time }, {
          action: change.action,
          at: time,
        }),
        approve,
      );
    }
    case "reopen":
      if (!target.done) throw new KnowledgeFailure("Task is already open.");
      return replace(record(rest, { action: "reopen", at: time }), false);
    case "assign":
    case "unassign": {
      const { threadId, messageId } = change;
      const matches = (ref: { threadId: ThreadId; messageId: string }) =>
        ref.threadId === threadId && ref.messageId === messageId;
      const owner = entries.find((e) => e.task?.executions?.some(matches));
      const assigning = change.action === "assign";
      if (assigning && owner === target) return snapshot;
      if ((owner?.id ?? null) !== (assigning ? change.fromId : target.id))
        throw new KnowledgeFailure("Task assignment changed. Refresh before transferring.");
      return {
        ...snapshot,
        entries: entries.map((entry) => {
          const previous = entry.task ?? {};
          if (entry === owner) {
            return {
              ...entry,
              task: record(
                {
                  ...previous,
                  executions: previous.executions?.filter((ref) => !matches(ref)) ?? [],
                },
                {
                  action: "unassign",
                  at: time,
                  threadId,
                  messageId,
                  ...(assigning ? { otherId: target.id } : {}),
                },
              ),
            };
          }
          if (assigning && entry === target) {
            return {
              ...entry,
              task: record(
                {
                  ...previous,
                  ...(previous.reservations
                    ? {
                        reservations: previous.reservations.filter(
                          (r) => r.messageId !== messageId,
                        ),
                      }
                    : {}),
                  executions: [
                    ...(previous.executions ?? []),
                    ...(change.request
                      ? [{ threadId, messageId, at: time, request: change.request }]
                      : [{ threadId, messageId }]),
                  ],
                },
                {
                  action: "assign",
                  at: time,
                  threadId,
                  messageId,
                  ...(owner ? { otherId: owner.id } : {}),
                },
              ),
            };
          }
          return entry;
        }),
      };
    }
  }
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
      change.type === "teamMessage" ||
      change.type === "pin" ||
      change.type === "task" ||
      change.type === "archiveCompleted" ||
      change.type === "sharePlan")
  ) {
    throw new KnowledgeFailure("Agent project knowledge access denied.");
  }
  const { entries, pins } = snapshot;
  const time = DateTime.formatIso(DateTime.nowUnsafe());
  if (change.type === "teamMessage") {
    const { message } = change;
    const messages = snapshot.teamMessages ?? [];
    const prior = messages.find((m) => m.id === message.id);
    if (prior) {
      const { at: _at, ...saved } = prior;
      if (digest(saved) === digest(message)) return snapshot;
      throw new KnowledgeFailure("This team message already exists.");
    }
    if (
      ![...(snapshot.teams ?? []), ...(snapshot.globalTeams ?? [])].some(
        (team) => team.id === message.teamId,
      )
    )
      throw new KnowledgeFailure("Team unavailable in this project.");
    if (message.kind === "consult" ? !message.runId || message.taskId : message.runId)
      throw new KnowledgeFailure("Invalid team consultation.");
    if (message.kind === "task" && !message.taskId)
      throw new KnowledgeFailure("A task message requires a task.");
    if (message.taskId) {
      const entry = entries.find((e) => e.kind === "todo" && e.id === message.taskId);
      if (
        !entry ||
        (entry.task?.ownerTeamId !== message.teamId &&
          !entry.task?.collaboratorTeamIds?.includes(message.teamId))
      )
        throw new KnowledgeFailure("Task unavailable to this team.");
    }
    if (messages.length >= 2000) throw new KnowledgeFailure("Team conversation storage is full.");
    return { ...snapshot, teamMessages: [...messages, { ...message, at: time }] };
  }
  if (change.type === "settings") {
    return {
      ...snapshot,
      memoryEnabled: change.memoryEnabled ?? snapshot.memoryEnabled,
      repositoryEnabled: change.repositoryEnabled ?? snapshot.repositoryEnabled,
      toolsEnabled: change.toolsEnabled ?? snapshot.toolsEnabled,
    };
  }
  if (change.type === "archiveCompleted") {
    const ids = new Set(change.ids);
    const updated = entries.map((entry) => {
      if (!ids.delete(entry.id)) return entry;
      if (entry.kind !== "todo" || !entry.done || entry.task?.archivedAt)
        throw new KnowledgeFailure("Completed tasks changed. Refresh before archiving.");
      return { ...entry, task: { ...entry.task, archivedAt: time } };
    });
    if (ids.size) throw new KnowledgeFailure("Project knowledge entry not found.");
    return { ...snapshot, entries: updated };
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
    if (
      (change.requestId || change.requireAcceptance !== undefined || change.manualTitle) &&
      (author !== "user" || kind !== "todo")
    )
      throw new KnowledgeFailure("Only users may configure a delivery.");
    if (change.requestId && entries.some((e) => e.task?.requestId === change.requestId))
      throw new KnowledgeFailure("This task request was already used.");
    if (kind === "memory" && !snapshot.memoryEnabled)
      throw new KnowledgeFailure("Memory is disabled.");
    const source = change.fromTeamRun;
    if (source) {
      if (author !== "user" || kind !== "todo" || change.attachments?.length)
        throw new KnowledgeFailure("Only a user can convert a team run to a task.");
      if (
        entries.some(
          (item) =>
            item.id === source.taskId || item.task?.runs?.some((r) => r.id === source.runId),
        )
      )
        throw new KnowledgeFailure("Workflow run already assigned to a task.");
    }
    const entry = newEntry(kind, title, author, source?.taskId ?? NodeCrypto.randomUUID(), time);
    const item = {
      ...entry,
      ...change.fields,
      title: title.trim(),
      ...(change.attachments?.length ||
      source ||
      change.requestId ||
      change.requireAcceptance ||
      change.manualTitle
        ? {
            task: {
              ...(change.manualTitle ? { manualTitle: true as const } : {}),
              ...(change.attachments?.length ? { attachments: change.attachments } : {}),
              ...(source
                ? { runs: [{ id: source.runId, title: title.slice(0, 512), at: time }] }
                : {}),
              ...(change.requestId ? { requestId: change.requestId } : {}),
              ...(change.requireAcceptance ? { acceptance: "user" as const } : {}),
            },
          }
        : {}),
    };
    const created = { ...snapshot, entries: [...entries, item] };
    if (!change.ownerId && !change.ownerTeamId) return created;
    if (author !== "user") throw new KnowledgeFailure("Agent project knowledge access denied.");
    return updateTask(
      created,
      item,
      {
        type: "task",
        id: entry.id,
        action: "owner",
        roleId: change.ownerId ?? null,
        ...(change.ownerTeamId ? { teamId: change.ownerTeamId } : {}),
      },
      time,
    );
  }
  const target = entries.find((entry) => entry.id === change.id);
  if (!target) throw new KnowledgeFailure("Project knowledge entry not found.");
  if (change.type === "task") return updateTask(snapshot, target, change, time);
  if (
    target.task?.acceptance &&
    change.type === "update" &&
    change.fields.done !== undefined &&
    change.fields.done !== target.done
  ) {
    throw new KnowledgeFailure("This task requires an explicit review decision.");
  }
  if (
    change.type === "delete" &&
    author === "agent" &&
    (target.task?.acceptance || taskFiles(target.task).length)
  )
    throw new KnowledgeFailure("Only the user can remove a reviewed task or a task with files.");
  if (
    change.type === "update" &&
    !target.done &&
    change.fields.done &&
    (change.fields.dependsOn ?? target.dependsOn).some(
      (id) => !entries.some((e) => e.id === id && e.done),
    )
  ) {
    throw new KnowledgeFailure("Complete dependencies first.");
  }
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
      ...(snapshot.teamMessages
        ? { teamMessages: snapshot.teamMessages.filter((m) => m.taskId !== target.id) }
        : {}),
      entries: entries
        .filter((entry) => entry !== target)
        .map((entry) => {
          if (entry.task?.documentIds?.includes(target.id))
            return {
              ...entry,
              task: {
                ...entry.task,
                documentIds: entry.task.documentIds.filter((id) => id !== target.id),
              },
            };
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
  const renamedTask =
    change.type === "update" &&
    target.kind === "todo" &&
    target.title !== change.fields.title.trim();
  const patch =
    change.type === "sharePlan"
      ? { shared: change.shared }
      : {
          ...change.fields,
          title: change.fields.title.trim(),
          ...(change.attachments || renamedTask
            ? {
                task: {
                  ...target.task,
                  ...(change.attachments ? { attachments: change.attachments } : {}),
                  ...(renamedTask ? { manualTitle: true as const } : {}),
                },
              }
            : {}),
        };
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
      merged.push({
        ...remote,
        source: current.source,
        threadId: current.threadId,
        ...(current.task ? { task: current.task } : {}),
      });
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

export async function readTaskList(scope: KnowledgeScope): Promise<readonly ProjectTaskSummary[]> {
  return summarizeTasks(await readKnowledge(scope));
}

export function summarizeTasks(snapshot: KnowledgeSnapshot): readonly ProjectTaskSummary[] {
  const { entries, taskRoles, globalTaskRoles, teams, globalTeams, taskTitles } = snapshot;
  const teamNames = new Map(
    [...(teams ?? []), ...(globalTeams ?? [])].map((team) => [team.id, team.name]),
  );
  const roles = new Map(
    [...(taskRoles ?? []), ...(globalTaskRoles ?? [])].map((r) => [r.id, r.name]),
  );
  const byId = indexEntries(entries);
  return entries.flatMap((entry) => {
    if (entry.kind !== "todo") return [];
    const { archivedAt, submittedAt, executions, runs, ownerId, ownerTeamId, attachments } =
      entry.task ?? {};
    const owner = ownerTeamId ? teamNames.get(ownerTeamId) : ownerId && roles.get(ownerId);
    const displayTitle = taskTitles?.[entry.id];
    return [
      {
        id: entry.id,
        title: entry.title,
        ...(displayTitle ? { displayTitle } : {}),
        ...(entry.done || archivedAt ? { revision: snapshot.revision } : {}),
        ...(owner ? { owner } : {}),
        ...(attachments?.length ? { attachmentCount: attachments.length } : {}),
        priority: entry.priority,
        done: entry.done,
        blocked: !entry.done && entry.dependsOn.some((id) => !byId.get(id)?.done),
        plan: entry.planId ? (byId.get(entry.planId)?.title ?? null) : null,
        task: {
          ...(archivedAt ? { archivedAt } : {}),
          ...(ownerTeamId ? { ownerTeamId } : {}),
          ...(entry.task?.collaboratorTeamIds
            ? { collaboratorTeamIds: entry.task.collaboratorTeamIds }
            : {}),
          ...(submittedAt ? { submittedAt } : {}),
          ...(executions
            ? { executions: executions.map(({ threadId, messageId }) => ({ threadId, messageId })) }
            : {}),
          ...(runs ? { runs: runs.map(({ id }) => ({ id })) } : {}),
        },
      },
    ];
  });
}

export async function readPendingReviews(scope: KnowledgeScope) {
  const local = await loadLocal(locations(scope).local);
  const selected = local.snapshot.repositoryEnabled ? local.links : local.snapshot.entries;
  if (!selected.some((entry) => entry.task?.submittedAt)) return [];
  const snapshot = await readKnowledge(scope);
  return snapshot.entries.flatMap((entry) =>
    entry.kind === "todo" && !entry.done && entry.task?.submittedAt && !entry.task.archivedAt
      ? [{ id: entry.id, title: entry.title, submittedAt: entry.task.submittedAt }]
      : [],
  );
}

function revisionOf(scope: KnowledgeScope, local: Local) {
  return digest({
    scope: [scope.projectId, scope.workspaceRoot],
    snapshot: local.snapshot,
    links: local.links,
    baseline: local.baseline,
    maintenance: normalizeMaintenance(local.maintenance),
    capture: local.capture,
  });
}

function eligibleMemories(
  entries: readonly KnowledgeEntry[],
  pins: Local["snapshot"]["pins"],
  memoryEnabled: boolean,
) {
  if (!memoryEnabled) return [];
  const pinned = new Set(pins.map((pin) => pin.entryId));
  return entries.filter(
    (entry) =>
      entry.kind === "memory" &&
      !entry.personal &&
      !entry.shared &&
      !pinned.has(entry.id) &&
      entry.source === null &&
      entry.threadId === null &&
      entry.comments.length === 0 &&
      !isUnsafeKnowledgeMemory(entry),
  );
}

function unsafeOutput(title: string, body: string) {
  const probe = newEntry(
    "memory",
    title || "x",
    "agent",
    "00000000-0000-4000-8000-000000000000",
    "1970-01-01T00:00:00.000Z",
  );
  return isUnsafeKnowledgeMemory({ ...probe, body });
}

function checkCardinality(suggestion: MemorySuggestion) {
  if (suggestion.kind === "distill" || suggestion.kind === "archive") {
    if (suggestion.ids.length !== 1)
      throw new KnowledgeFailure(`${suggestion.kind} suggestions require exactly one memory ID.`);
    return;
  }
  if (suggestion.ids.length < 2)
    throw new KnowledgeFailure(`${suggestion.kind} suggestions require at least two memory IDs.`);
}

function validateSuggestionList(
  raw: readonly MemorySuggestion[],
  eligible: readonly KnowledgeEntry[],
): MemorySuggestion[] {
  if (!Array.isArray(raw)) throw new KnowledgeFailure("Invalid memory maintenance suggestions.");
  const used = new Set<string>();
  for (const item of raw) {
    if (!item || !Array.isArray(item.ids) || item.ids.length === 0)
      throw new KnowledgeFailure("Invalid memory maintenance suggestions.");
    const seen = new Set<string>();
    for (const id of item.ids) {
      if (typeof id !== "string" || !id)
        throw new KnowledgeFailure("Invalid memory maintenance suggestions.");
      if (seen.has(id)) throw new KnowledgeFailure("Suggestion memory IDs must be unique.");
      if (used.has(id)) throw new KnowledgeFailure("Suggestion memory IDs must be disjoint.");
      seen.add(id);
    }
    for (const id of item.ids) used.add(id);
  }
  let decoded: readonly MemorySuggestion[];
  try {
    decoded = decodeSuggestions(raw);
  } catch {
    throw new KnowledgeFailure("Invalid memory maintenance suggestions.");
  }
  const eligibleIds = new Set(eligible.map((entry) => entry.id));
  for (const suggestion of decoded) {
    checkCardinality(suggestion);
    for (const id of suggestion.ids) {
      if (!eligibleIds.has(id))
        throw new KnowledgeFailure("Suggestions must reference eligible project memories.");
    }
    if (unsafeOutput(suggestion.title, suggestion.body) || unsafeOutput(suggestion.reason, ""))
      throw new KnowledgeFailure("Suggestion output is unsafe.");
  }
  return [...decoded];
}

function sameAgent(left: MemoryAgent | null, right: MemoryAgent | null) {
  return left === right || (left !== null && right !== null && digest(left) === digest(right));
}

function decodeSettingsSafe(settings: MemoryMaintenanceSettings): MemoryMaintenanceSettings {
  try {
    return decodeSettings(settings);
  } catch {
    throw new KnowledgeFailure("Invalid memory maintenance settings.");
  }
}

function checkAt(at: string) {
  if (typeof at !== "string" || !at.trim()) throw new KnowledgeFailure("Invalid maintenance time.");
  return at;
}

type AppliedSelection = {
  entries: KnowledgeEntry[];
  before: MaintenanceBefore;
  remaining: MemorySuggestion[];
};

function applySelected(
  local: Local,
  eligible: readonly KnowledgeEntry[],
  suggestions: readonly MemorySuggestion[],
  indexes: readonly number[],
  now: string,
): AppliedSelection {
  if (!indexes.length) throw new KnowledgeFailure("Select at least one maintenance suggestion.");
  const selected = new Set<number>();
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= suggestions.length)
      throw new KnowledgeFailure("Unknown maintenance suggestion.");
    if (selected.has(index))
      throw new KnowledgeFailure("Duplicate maintenance suggestion selection.");
    selected.add(index);
  }
  const eligibleById = indexEntries(eligible);
  const entries = local.snapshot.entries;
  const touched = new Set<string>();
  const removed = new Set<string>();
  const updates = new Map<string, KnowledgeEntry>();
  for (const index of selected) {
    const suggestion = suggestions[index];
    if (!suggestion) throw new KnowledgeFailure("Unknown maintenance suggestion.");
    checkCardinality(suggestion);
    for (const id of suggestion.ids) {
      if (touched.has(id)) throw new KnowledgeFailure("Overlapping maintenance suggestions.");
      if (!eligibleById.has(id))
        throw new KnowledgeFailure(
          "Memory changed since maintenance suggestions were created. Refresh before applying.",
        );
      touched.add(id);
    }
    if (suggestion.kind === "archive") {
      for (const id of suggestion.ids) removed.add(id);
      continue;
    }
    const targetId = suggestion.ids[0];
    const target = targetId ? eligibleById.get(targetId) : undefined;
    if (!target || !targetId) throw new KnowledgeFailure("Unknown maintenance suggestion.");
    const title = suggestion.title.trim();
    if (!title) throw new KnowledgeFailure("Suggestion title cannot be blank.");
    updates.set(targetId, { ...target, title, body: suggestion.body, updatedAt: now });
    for (const id of suggestion.ids.slice(1)) removed.add(id);
  }
  const beforeEntries: MaintenanceBeforeEntry[] = [];
  for (const id of touched) {
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0)
      throw new KnowledgeFailure(
        "Memory changed since maintenance suggestions were created. Refresh before applying.",
      );
    beforeEntries.push({ index, entry: entries[index]! });
  }
  beforeEntries.sort((left, right) => left.index - right.index);
  const nextEntries: KnowledgeEntry[] = [];
  for (const entry of entries) {
    if (removed.has(entry.id)) continue;
    nextEntries.push(updates.get(entry.id) ?? entry);
  }
  const remaining = suggestions.filter((_, index) => !selected.has(index));
  const binding = digest(
    eligibleMemories(nextEntries, local.snapshot.pins, local.snapshot.memoryEnabled),
  );
  return {
    entries: nextEntries,
    before: {
      entries: beforeEntries,
      createdIds: [],
      binding,
      order: entries.map((entry) => entry.id),
    },
    remaining,
  };
}

function restoreBefore(local: Local, before: MaintenanceBefore) {
  const affected = new Set(before.entries.map((item) => item.entry.id));
  const created = new Set(before.createdIds);
  const restored = local.snapshot.entries.filter(
    (entry) => !created.has(entry.id) && !affected.has(entry.id),
  );
  const ordered = [...before.entries].sort((left, right) => left.index - right.index);
  const order = before.order;
  for (const item of ordered) {
    if (order) {
      const position = order.indexOf(item.entry.id);
      let target: number | null = null;
      for (let index = position - 1; index >= 0; index--) {
        const anchor = order[index];
        const found = anchor ? restored.findIndex((entry) => entry.id === anchor) : -1;
        if (found >= 0) {
          target = found + 1;
          break;
        }
      }
      if (target === null) {
        for (let index = position + 1; index < order.length; index++) {
          const anchor = order[index];
          const found = anchor ? restored.findIndex((entry) => entry.id === anchor) : -1;
          if (found >= 0) {
            target = found;
            break;
          }
        }
      }
      if (target !== null) {
        restored.splice(Math.max(0, Math.min(target, restored.length)), 0, item.entry);
        continue;
      }
    }
    const index = Math.max(0, Math.min(item.index, restored.length));
    restored.splice(index, 0, item.entry);
  }
  return restored;
}

function storeMaintenance(
  local: Local,
  maintenance: NormalizedMaintenance,
  entries: readonly KnowledgeEntry[],
): Local {
  return {
    ...local,
    snapshot: { ...local.snapshot, entries, revision: NodeCrypto.randomUUID() },
    maintenance: maintenanceRecord(maintenance),
  };
}

function autoApplicable(
  suggestion: MemorySuggestion,
  eligibleById: ReadonlyMap<string, KnowledgeEntry>,
  atMs: number | null,
) {
  if (suggestion.kind === "archive") {
    if (suggestion.ids.length !== 1) return false;
    const targetId = suggestion.ids[0];
    const target = targetId ? eligibleById.get(targetId) : undefined;
    if (!target || target.priority !== "low") return false;
    const updatedAt = timestampMs(target.updatedAt);
    return atMs !== null && updatedAt !== null && atMs - updatedAt > ninetyDaysMs;
  }
  if (suggestion.kind !== "merge") return false;
  if (suggestion.ids.length < 2) return false;
  const entries = suggestion.ids.map((id) => eligibleById.get(id));
  const first = entries[0];
  if (!first || entries.some((entry) => !entry)) return false;
  if (suggestion.title !== first.title || suggestion.body !== first.body) return false;
  return entries.every(
    (entry) =>
      entry !== undefined &&
      entry.title === first.title &&
      entry.body === first.body &&
      entry.category === first.category &&
      entry.priority === first.priority &&
      entry.author === first.author,
  );
}

function retainCaptureTitles(
  capture: StoredCapture,
  entries: readonly KnowledgeEntry[],
  enabled: boolean,
): StoredCapture {
  const titles = new Set(
    entries.filter((e) => e.kind === "memory" && !e.personal).map((e) => e.title),
  );
  return {
    ...capture,
    view: {
      ...capture.view,
      lastTitles: capture.view.lastTitles.filter((title) => titles.has(title)),
      settings: enabled
        ? capture.view.settings
        : { ...capture.view.settings, enabled: false, history: false },
    },
  };
}

function maintenanceState(scope: KnowledgeScope, local: Local) {
  const maintenance = normalizeMaintenance(local.maintenance);
  const enabled = local.snapshot.memoryEnabled;
  const entries = eligibleMemories(
    local.snapshot.entries,
    local.snapshot.pins,
    local.snapshot.memoryEnabled,
  );
  const binding = digest(entries);
  const stale = maintenance.suggestions.length > 0 && maintenance.binding !== binding;
  const suggestions = enabled && !stale ? maintenance.suggestions : [];
  const eligibleById = new Map(entries.map((entry) => [entry.id, entry] as const));
  const seenOriginals = new Set<string>();
  const originals: KnowledgeEntry[] = [];
  for (const suggestion of suggestions) {
    for (const id of suggestion.ids) {
      if (seenOriginals.has(id)) continue;
      seenOriginals.add(id);
      const entry = eligibleById.get(id);
      if (entry) originals.push(entry);
    }
  }
  const baseline = maintenance.resultIds ? new Set(maintenance.resultIds) : null;
  const added = baseline
    ? entries.filter((entry) => !baseline.has(entry.id)).length
    : entries.length;
  const settings: MemoryMaintenanceSettings = {
    schedule: enabled ? maintenance.settings.schedule : "off",
    autoApply: maintenance.settings.autoApply,
    agent: maintenance.settings.agent,
  };
  const state: MemoryMaintenanceState = {
    ...(enabled && local.capture
      ? { capture: captureView(local.capture, DateTime.formatIso(DateTime.nowUnsafe())) }
      : {}),
    revision: revisionOf(scope, local),
    settings,
    suggestions,
    originals,
    lastRunAt: maintenance.lastRunAt,
    error: maintenance.error,
    ...(maintenance.lastRunId !== undefined ? { lastRunId: maintenance.lastRunId } : {}),
    canUndo: enabled && maintenance.before !== null && maintenance.before.binding === binding,
    added,
    running: false,
  };
  return { state, entries };
}

export function readMaintenance(scope: KnowledgeScope): Promise<{
  state: MemoryMaintenanceState;
  entries: readonly KnowledgeEntry[];
  toolsEnabled: boolean;
  capture?: StoredCapture;
  endpoint?: string;
}> {
  return serialize(async () => {
    const local = await loadLocal(locations(scope).local);
    const { endpoint } = normalizeMaintenance(local.maintenance).settings;
    return {
      ...maintenanceState(scope, local),
      toolsEnabled: local.snapshot.toolsEnabled,
      ...(local.snapshot.memoryEnabled && local.capture ? { capture: local.capture } : {}),
      ...(endpoint !== undefined ? { endpoint } : {}),
    };
  });
}

export function writeMaintenance(
  scope: KnowledgeScope,
  revision: string,
  change: MaintenanceMutation,
): Promise<MemoryMaintenanceState> {
  return serialize(async () => {
    const paths = locations(scope);
    const local = await loadLocal(paths.local);
    if (revision !== revisionOf(scope, local))
      throw new KnowledgeFailure("Memory maintenance changed. Refresh before saving.");
    const current = normalizeMaintenance(local.maintenance);
    const enabled = local.snapshot.memoryEnabled;
    const eligible = eligibleMemories(
      local.snapshot.entries,
      local.snapshot.pins,
      local.snapshot.memoryEnabled,
    );
    let next: NormalizedMaintenance = current;
    let nextEntries: readonly KnowledgeEntry[] = local.snapshot.entries;
    let shouldValidate = false;
    let capture = local.capture;
    if (change.type === "capture") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      capture = configureCapture(capture, change.settings, checkAt(change.at));
    } else if (change.type === "captureReserve") {
      if (!enabled || !capture) throw new KnowledgeFailure("Memory is disabled.");
      capture = reserveCapture(capture, checkAt(change.at), change.direction, change.runId);
    } else if (change.type === "captureFailure") {
      if (!enabled || !capture || !capture.view.lastRunAt)
        throw new KnowledgeFailure("Memory is disabled.");
      capture = {
        ...capture,
        view: {
          ...capture.view,
          error: change.error,
        },
      };
    } else if (change.type === "captureResult") {
      if (!enabled || !capture || !capture.view.lastRunAt)
        throw new KnowledgeFailure("Memory is disabled.");
      const keys = new Set<string>();
      const unique = (title: string, body: string) => {
        const values = [title, body].map((text) =>
          text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " "),
        );
        const exists = values.some((value) => value && keys.has(value));
        for (const value of values) if (value) keys.add(value);
        return !exists;
      };
      for (const entry of local.snapshot.entries)
        if (entry.kind === "memory") unique(entry.title, entry.body);
      const at = checkAt(change.at);
      const additions = change.facts.flatMap(({ title, body }) => {
        if (!body.trim() || unsafeOutput(title, body) || !unique(title, body)) return [];
        return [
          decodeCapturedEntry({
            ...newEntry("memory", title, "agent", NodeCrypto.randomUUID(), at),
            body,
          }),
        ];
      });
      capture = commitCapture(capture, at, change.direction, change.cursor);
      capture = {
        ...capture,
        view: {
          ...capture.view,
          saved: capture.view.saved + additions.length,
          lastTitles: additions.length ? additions.map((e) => e.title) : capture.view.lastTitles,
        },
      };
      if (additions.length) {
        nextEntries = [...nextEntries, ...additions];
        next = {
          ...current,
          before: {
            entries: [],
            createdIds: additions.map((e) => e.id),
            binding: digest([...eligible, ...additions]),
          },
        };
        shouldValidate = true;
      }
    } else if (change.type === "settings") {
      const settings = decodeSettingsSafe(change.settings);
      const switched = !sameAgent(current.settings.agent, settings.agent);
      const endpoint = settings.agent
        ? (change.endpoint ?? (switched ? undefined : current.settings.endpoint))
        : undefined;
      const activeAgent = settings.agent !== null && settings.schedule !== "off";
      const unchanged = settings.schedule === current.settings.schedule && !switched;
      const preserved = activeAgent && unchanged && current.settings.agentScheduleAllowed;
      const denied = activeAgent && !preserved && change.allowAgentThread === false;
      const schedule = denied ? "off" : settings.schedule;
      const agentScheduleAllowed =
        activeAgent && !denied && (preserved || change.allowAgentThread !== false);
      next = {
        ...current,
        settings: {
          ...settings,
          schedule,
          agentScheduleAllowed,
          ...(endpoint !== undefined ? { endpoint } : {}),
        },
        ...(switched ? { error: null } : {}),
      };
      if (switched && capture) capture = { ...capture, view: { ...capture.view, error: null } };
    } else if (change.type === "result") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      const at = checkAt(change.at);
      const suggestions = validateSuggestionList(change.suggestions, eligible);
      const baselineIds = eligible.map((entry) => entry.id);
      const currentBinding = digest(eligible);
      let remaining: MemorySuggestion[] = suggestions;
      let before =
        current.before !== null && current.before.binding === currentBinding
          ? current.before
          : null;
      let entries: readonly KnowledgeEntry[] = local.snapshot.entries;
      if (current.settings.autoApply) {
        const eligibleById = new Map(eligible.map((entry) => [entry.id, entry] as const));
        const atMs = timestampMs(at);
        const autoIndexes = suggestions.flatMap((suggestion, index) =>
          autoApplicable(suggestion, eligibleById, atMs) ? [index] : [],
        );
        if (autoIndexes.length) {
          const applied = applySelected(
            local,
            eligible,
            suggestions,
            autoIndexes,
            DateTime.formatIso(DateTime.nowUnsafe()),
          );
          entries = applied.entries;
          before = applied.before;
          remaining = applied.remaining;
          shouldValidate = true;
        }
      }
      const binding = digest(
        eligibleMemories(entries, local.snapshot.pins, local.snapshot.memoryEnabled),
      );
      next = {
        ...current,
        suggestions: remaining,
        lastRunAt: at,
        error: null,
        binding,
        resultIds: baselineIds,
        before,
      };
      nextEntries = entries;
    } else if (change.type === "failure") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      const at = checkAt(change.at);
      next = { ...current, lastRunAt: at, error: change.error };
    } else if (change.type === "thread") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      const at = checkAt(change.at);
      if (typeof change.runId !== "string" || !change.runId.trim())
        throw new KnowledgeFailure("Invalid maintenance run ID.");
      next = {
        ...current,
        suggestions: [],
        lastRunAt: at,
        error: null,
        lastRunId: change.runId,
        binding: digest(eligible),
        resultIds: eligible.map((entry) => entry.id),
        before: null,
      };
    } else if (change.type === "apply") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      const binding = digest(eligible);
      if (current.suggestions.length > 0 && current.binding !== binding)
        throw new KnowledgeFailure(
          "Memory changed since maintenance suggestions were created. Refresh before applying.",
        );
      const applied = applySelected(
        local,
        eligible,
        current.suggestions,
        change.indexes,
        DateTime.formatIso(DateTime.nowUnsafe()),
      );
      nextEntries = applied.entries;
      shouldValidate = true;
      next = {
        ...current,
        suggestions: applied.remaining,
        binding: digest(
          eligibleMemories(applied.entries, local.snapshot.pins, local.snapshot.memoryEnabled),
        ),
        before: applied.before,
      };
    } else if (change.type === "undo") {
      if (!enabled) throw new KnowledgeFailure("Memory is disabled.");
      if (!current.before) throw new KnowledgeFailure("Nothing to undo.");
      if (current.before.binding !== digest(eligible))
        throw new KnowledgeFailure(
          "Memory changed since the maintenance change. Refresh before undoing.",
        );
      const restored = restoreBefore(local, current.before);
      nextEntries = restored;
      shouldValidate = true;
      next = {
        ...current,
        before: null,
        binding: digest(
          eligibleMemories(restored, local.snapshot.pins, local.snapshot.memoryEnabled),
        ),
      };
    } else if (change.type === "dismiss") {
      next = { ...current, suggestions: [], binding: null };
    } else {
      throw new KnowledgeFailure("Unknown memory maintenance change.");
    }
    if (shouldValidate) {
      const { snapshot } = await load(scope);
      validate({
        ...snapshot,
        entries: [
          ...snapshot.entries.filter((entry) => entry.kind !== "memory" || entry.personal),
          ...nextEntries.filter((entry) => entry.kind === "memory" && !entry.personal),
        ],
      });
    }
    const stored = fitStoredLocal(
      storeMaintenance(
        {
          ...local,
          ...(capture ? { capture: retainCaptureTitles(capture, nextEntries, enabled) } : {}),
        },
        next,
        nextEntries,
      ),
      false,
    );
    await saveFile(paths.local, stored);
    return maintenanceState(scope, await loadLocal(paths.local)).state;
  });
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

async function checkFile(path: string, size: number) {
  const info = await Fs.lstat(path).catch((error: unknown) => {
    throw new TaskFileError("Attachment is unavailable. Select the file again.", { cause: error });
  });
  if (!info.isFile() || info.size !== size)
    throw new TaskFileError("The attachment is missing or has changed.");
}

async function withFileCopies<T>(copies: readonly FileCopy[], commit: () => Promise<T>) {
  const written: string[] = [];
  try {
    for (const copy of copies) {
      await checkFile(copy.source, copy.size);
      await Fs.mkdir(Path.dirname(copy.destination), { recursive: true, mode: 0o700 });
      await Fs.copyFile(copy.source, copy.destination, Fs.constants.COPYFILE_EXCL);
      written.push(copy.destination);
      await checkFile(copy.destination, copy.size);
    }
    return await commit();
  } catch (error) {
    await Promise.all(written.map((file) => Fs.rm(file, { force: true })));
    throw error;
  }
}

function taskWithFiles(snapshot: KnowledgeSnapshot, taskId: string) {
  const task = snapshot.entries.find((entry) => entry.id === taskId && entry.kind === "todo")?.task;
  if (!task) throw new TaskFileError("Task attachment unavailable.");
  return task;
}

export function resolveTaskAttachment(scope: KnowledgeScope, taskId: string, id: string) {
  return serialize(async () => {
    const task = taskWithFiles((await load(scope)).snapshot, taskId);
    const file = taskFiles(task).find((item) => item.id === id);
    if (!file) throw new TaskFileError("Attachment not found on this task.");
    const path = originalTaskFile(locations(scope).files, id);
    await checkFile(path, file.sizeBytes);
    return Fs.realpath(path);
  });
}

export function prepareTaskAttachments(
  scope: KnowledgeScope,
  taskId: string,
  ids: readonly string[],
) {
  return serialize(async () => {
    const task = taskWithFiles((await load(scope)).snapshot, taskId);
    const { copies, pending } = planTaskCopies(locations(scope).files, task, ids);
    return withFileCopies(copies, async () => pending);
  });
}

export function writeKnowledge(
  scope: KnowledgeScope,
  revision: string,
  change: KnowledgeChange,
  author: KnowledgeEntry["author"],
  verifiedRun?: WorkflowRun,
): Promise<KnowledgeSnapshot> {
  return saveKnowledgeChange(scope, revision, change, author, verifiedRun);
}

export function recordTeamRun(
  scope: KnowledgeScope,
  input: TaskTeamInput,
  key: string,
  runId: string,
  consultation: boolean,
  displayText?: string,
) {
  if (scope.projectId !== input.projectId) throw new KnowledgeFailure("Team project mismatch.");
  const profile = input.team;
  if (consultation) {
    if (!profile) throw new KnowledgeFailure("Missing team.");
    return saveKnowledgeChange(
      scope,
      null,
      {
        type: "teamMessage",
        message: {
          id: key,
          teamId: profile.id,
          kind: "consult",
          text: displayText ?? input.brief.slice(0, 16000),
          runId,
        },
      },
      "user",
    );
  }
  return saveKnowledgeChange(
    scope,
    null,
    {
      type: "task",
      action: "run",
      id: input.taskId,
      runId,
      dispatchKey: key,
      title: (profile ? `${profile.name} · ${input.title}` : input.title).slice(0, 512),
      ...(profile ? { teamId: profile.id } : {}),
    },
    "user",
  );
}

function saveKnowledgeChange(
  scope: KnowledgeScope,
  revision: string | null,
  change: KnowledgeChange,
  author: KnowledgeEntry["author"],
  verifiedRun?: WorkflowRun,
): Promise<KnowledgeSnapshot> {
  return serialize(async () => {
    const paths = locations(scope);
    const { local, snapshot, repository } = await load(scope);
    if (
      change.type === "create" &&
      change.requestId &&
      author === "user" &&
      change.fields.kind === "todo"
    ) {
      const existing = snapshot.entries.find((e) => e.task?.requestId === change.requestId);
      if (
        existing &&
        existing.title === change.fields.title.trim() &&
        existing.body === (change.fields.body ?? "") &&
        existing.task?.acceptance === (change.requireAcceptance ? "user" : undefined) &&
        existing.planId === (change.fields.planId ?? null) &&
        digest(existing.dependsOn) === digest(change.fields.dependsOn ?? []) &&
        (!change.fields.priority || existing.priority === change.fields.priority) &&
        existing.task?.ownerTeamId === change.ownerTeamId &&
        existing.task?.ownerId === change.ownerId &&
        existing.threadId === (change.fields.threadId ?? null) &&
        !change.attachments?.length &&
        !change.fromTeamRun
      )
        return snapshot;
    }
    if (revision !== null && revision !== snapshot.revision)
      throw new KnowledgeFailure("Project knowledge changed. Refresh before saving.");
    const decoded = decodeChange(change);
    if (
      author === "agent" &&
      (decoded.type === "task" || ("attachments" in decoded && decoded.attachments))
    )
      throw new KnowledgeFailure("Agent project knowledge access denied.");
    const files = planTaskFiles(paths.files, decoded, snapshot.entries);
    let next = applyChange(snapshot, files.change, author);
    if (next === snapshot) return snapshot;
    if (
      author === "user" &&
      verifiedRun &&
      ((decoded.type === "task" && decoded.action === "approve") ||
        (decoded.type === "update" && decoded.fields.done && decoded.fields.kind === "todo")) &&
      snapshot.entries.some((entry) => entry.id === decoded.id && !entry.done)
    ) {
      const enriched = captureTeamLesson(
        next,
        { projectId: scope.projectId, taskId: decoded.id, run: verifiedRun },
        newEntry(
          "decision",
          "",
          "agent",
          NodeCrypto.randomUUID(),
          DateTime.formatIso(DateTime.nowUnsafe()),
        ),
      );
      if (enriched !== next && localBytes(enriched) <= maxKnowledgeBytes) next = enriched;
    }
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
      if (
        old?.shared !== entry.shared &&
        (await readKnowledgePlan(planDir(entry), entry.id)) !== null
      ) {
        throw new KnowledgeFailure("A plan already exists at the destination.");
      }
    }
    const synced = next.repositoryEnabled ? next.entries.filter(portable) : [];
    const previous = snapshot.repositoryEnabled ? snapshot.entries.filter(portable) : [];
    const repositoryChanged =
      next.repositoryEnabled &&
      (enabling ||
        previous.length !== synced.length ||
        synced.some(
          (entry, i) =>
            previous[i] !== entry &&
            (!previous[i] || digest(withoutLinks(previous[i])) !== digest(withoutLinks(entry))),
        ));
    if (
      repositoryChanged &&
      digest(remote) !== digest(await readKnowledgeRepository(scope.workspaceRoot))
    ) {
      throw new KnowledgeFailure("Repository knowledge changed. Refresh before saving.");
    }
    const privateEntries = next.entries
      .filter((entry) => !entry.personal && !(next.repositoryEnabled && portable(entry)))
      .map((entry) => (entry.kind === "plan" ? { ...entry, body: "" } : entry));
    privateEntries.push(...hidden);
    const {
      memoryEnabled,
      pins,
      globalTaskRoles: _global,
      globalTeams: _globalTeams,
      ...settings
    } = next;
    const baseStored: Local = {
      snapshot: {
        memoryEnabled,
        pins,
        ...settings,
        entries: privateEntries,
        revision: NodeCrypto.randomUUID(),
      },
      links: next.repositoryEnabled
        ? synced
            .filter((entry) => entry.source || entry.threadId || entry.task)
            .map(({ id, source, threadId, task }) => ({
              id,
              source,
              threadId,
              ...(task ? { task } : {}),
            }))
        : [],
      baseline: next.repositoryEnabled
        ? {}
        : snapshot.repositoryEnabled
          ? Object.fromEntries(repository.map((entry) => [entry.id, digest(withoutLinks(entry))]))
          : local.baseline,
      ...(local.maintenance !== undefined
        ? { maintenance: maintenanceRecord(normalizeMaintenance(local.maintenance)) }
        : {}),
      ...(local.capture
        ? { capture: retainCaptureTitles(local.capture, privateEntries, next.memoryEnabled) }
        : {}),
    };
    const stored = fitStoredLocal(baseStored, true);
    const personal = next.entries.filter((entry) => entry.personal);
    const previousPersonal = snapshot.entries.filter((entry) => entry.personal);
    const personalChanged =
      previousPersonal.length !== personal.length ||
      personal.some((entry, i) => previousPersonal[i] !== entry);
    await withFileCopies(files.copies, async () => {
      for (const entry of next.entries) {
        if (entry.kind !== "plan") continue;
        const old = before.get(entry.id);
        if (old?.shared !== entry.shared || old.body !== entry.body) {
          await writeKnowledgePlan(planDir(entry), entry.id, entry.body);
        }
      }
      if (repositoryChanged)
        await writeKnowledgeRepository(scope.workspaceRoot, synced.map(withoutLinks));
      if (personalChanged && personal.length >= previousPersonal.length)
        await saveFile(paths.personal, personal);
      await saveFile(paths.local, stored);
    });
    for (const file of removedTaskFiles(snapshot.entries, next.entries)) {
      await Fs.rm(originalTaskFile(paths.files, file.id), { force: true });
    }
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
