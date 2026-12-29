// @effect-diagnostics nodeBuiltinImport:off - the worktree size walk needs one native realpath.
import { CheckpointScopeId } from "@t3tools/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import { checkpointRefForScopeOrdinal } from "./orchestration-v2/CheckpointService.ts";
import * as CheckpointCaptureIndex from "./vcs/checkpointCaptureIndex.ts";
import * as Exit from "effect/Exit";
import { readWorkspaceDirents } from "./workspace/WorkspaceEntries.ts";
import {
  GitCommandError,
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProviderSessionJson,
  StorageCleanupReportEntry,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  OrchestrationV2ThreadShell,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
  TerminalSummary,
  WorktreeCleanupRules,
  StorageCleanupReport,
  TaskFolder,
  ThreadId,
} from "@t3tools/contracts";
import { usageLimitNoticeResetAt } from "@t3tools/shared/orchestrationV2ThreadError";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { resolveWorktreeT3Home } from "@t3tools/shared/devHome";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as NodeFSP from "node:fs/promises";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as WorktreeBranchSync from "./orchestration-v2/WorktreeBranchSync.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as ThreadCommandExecutor from "./orchestration-v2/ThreadCommandExecutor.ts";
import { providerThreadLogPath } from "./provider/EventNdjsonLogger.ts";
import { threadHasQueuedTurnStart } from "./orchestration-v2/ThreadSettlementService.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import {
  linkedAdminDir,
  REMOVAL_MARK,
  removeLinkedWorktree,
  removeWorktreeRebuildableFolders,
  undoStoppedRemoval,
  WORKTREE_REMOVE_TIMEOUT_MS,
} from "./vcs/worktreeRemoval.ts";
import { scratchFolderRoot } from "./project/ManagedProjectFolders.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath, isWslSharePath } from "@t3tools/shared/path";

const decodeCleanupThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeCleanupSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);
const decodeWorktreeLeftovers = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ adminDir: Schema.String, entry: StorageCleanupReportEntry })),
  ),
);
// pnpm 11 writes this file as JSON, older versions as YAML.
const decodePnpmModulesManifest = Schema.decodeUnknownEffect(
  Schema.Struct({
    storeDir: Schema.String,
    virtualStoreDir: Schema.optional(Schema.String),
  }),
);

const DAY_MS = 86_400_000;
const formatNames = (names: Iterable<string>) => new Intl.ListFormat("en").format(names);
const formatDays = (count: number | null) => (count === 1 ? "1 day" : `${count} days`);
// Give settle scripts time to open terminals that protect the worktree.
const SETTLE_SCRIPT_GRACE_MS = 60_000;
// Worktree creation can precede its thread row, including review-guide checkouts.
const ORPHAN_WORKTREE_GRACE_MS = 60 * 60 * 1_000;
// What Git keeps in its directory while an operation is paused. Status can be clean meanwhile,
// with local edits only in the operation's autostash.
const PAUSED_OPERATION_STATES = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "MERGE_AUTOSTASH",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  // Holds the rest of a multi-commit pick or revert after `git commit` ends a conflict.
  "sequencer",
  "BISECT_LOG",
];

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const REPORT_ENTRY_LIMIT = 200;
const WORKTREE_BYTES_ENTRY_LIMIT = 2_000_000;
// Below this the space is not worth a reinstall. Packages that pnpm clones or hard links from its
// store measure near zero, so those installs stay.
const REBUILDABLE_MIN_BYTES = 50 * 1024 * 1024;
// https://bford.info/cachedir/: how Cargo, uv and others mark a folder they can fill again.
const CACHE_TAG_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
const CACHE_TAG_MAX_BYTES = 4096n;
const isGitCommandError = Schema.is(GitCommandError);

function cleanupFailureReason(error: { readonly message: string }) {
  return isGitCommandError(error)
    ? `${error.command}: ${error.detail.split(/\r?\n/)[0]}${error.reason ? ` (${error.reason})` : ""}`
    : (error.message.split(/\r?\n/)[0] ?? error.message);
}

function reclaimableFileBytes(stat: FileSystem.File.Info) {
  // Removing a shared hardlink leaves its blocks allocated.
  if (Option.getOrElse(stat.nlink, () => 1n) !== 1n) return 0;
  return Option.match(stat.blocks, {
    onNone: () => Number(stat.size),
    onSome: (blocks) => Number(blocks * 512n),
  });
}

const worktreeCleanupEnabled = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeSettledAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

function anyWorktreePolicy(
  settings: ServerSettings,
  predicate: (rules: WorktreeCleanupRules) => boolean,
): boolean {
  return (
    predicate(resolveWorktreeCleanup(settings, null)) ||
    Object.keys(settings.projectSettingsOverrides).some((projectId) =>
      predicate(resolveWorktreeCleanup(settings, projectId as ProjectId)),
    )
  );
}

function sameProjectWorktreePolicies(left: ServerSettings, right: ServerSettings): boolean {
  return [
    ...new Set([
      ...Object.keys(left.projectSettingsOverrides),
      ...Object.keys(right.projectSettingsOverrides),
    ]),
  ].every((projectId) =>
    Equal.equals(
      left.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
      right.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
    ),
  );
}

type LimitRecoverySettings = Pick<
  ServerSettings,
  "autoResumeLimitedThreads" | "snoozeLimitedThreads"
>;

export function storageCleanupThreadIdle(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  return thread.worktreePath !== null && threadIdle(thread, now, settings);
}

function threadIdle(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  return (
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now) &&
    !heldForLimitRecovery(thread, now, settings)
  );
}

// A run held for its usage-limit reset has its work still ahead of it, and a
// fresh worktree would otherwise look unchanged and be removed before it runs.
function heldForLimitRecovery(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled"
  )
    return false;
  const stoppedAtMs = DateTime.toEpochMillis(
    thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
  );
  const recovery = thread.limitRecovery;
  const resetAt = usageLimitNoticeResetAt({
    runId: thread.latestRunId,
    resetAt: thread.usageLimitResetAt,
    stoppedAtMs,
    recovery,
    snoozedUntilMs: thread.snoozedUntil ? DateTime.toEpochMillis(thread.snoozedUntil) : null,
    nowMs: now,
  });
  if (!resetAt) return false;
  const resetMs = Date.parse(resetAt);
  if (recovery?.runId === thread.latestRunId && recovery.resetAt === resetAt)
    // An auto-resume holds until its continuation replaces the failed run.
    return recovery.autoResume || (recovery.snooze === true && resetMs > now);
  // The recovery worker arms this failure on a later tick; hold it until then.
  // Like the worker, skip a reset that had already passed when the run ended.
  if (!Number.isFinite(resetMs) || resetMs <= stoppedAtMs) return false;
  return settings.autoResumeLimitedThreads || (settings.snoozeLimitedThreads && resetMs > now);
}

/** PR metadata refreshes must not reset the inactivity clock. */
export function storageCleanupActivityAt(thread: OrchestrationV2ThreadShell): number {
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );
}

/** Only a complete subagent or side chat chain within this worktree shares ownership. */
function worktreeOwner<T extends Pick<OrchestrationV2ThreadShell, "id" | "lineage">>(
  threads: ReadonlyArray<T>,
) {
  if (threads.length === 1) return threads[0];
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const tops = threads.filter((thread) => !byId.has(thread.lineage.parentThreadId!));
  if (tops.length !== 1) return undefined;
  const owner = tops[0]!;
  for (const thread of threads) {
    let current = thread;
    const seen = new Set<string>();
    while (current.id !== owner.id) {
      if (
        seen.has(current.id) ||
        (current.lineage.relationshipToParent !== "subagent" &&
          current.lineage.sideChat !== true) ||
        current.lineage.rootThreadId !== owner.lineage.rootThreadId
      )
        return undefined;
      seen.add(current.id);
      const parent = byId.get(current.lineage.parentThreadId!);
      if (parent === undefined) return undefined;
      current = parent;
    }
  }
  return owner;
}

function worktreeSettlementChain(
  thread: OrchestrationV2ThreadShell,
  byId: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
  now: number,
  settings: LimitRecoverySettings,
) {
  const chain = [thread];
  let current = thread;
  while (current.settledAt === null) {
    if (
      current.lineage.relationshipToParent !== "subagent" ||
      current.settledOverride === "active" ||
      current.pinnedAt != null
    )
      return [];
    const parent = byId.get(current.lineage.parentThreadId!);
    if (
      parent === undefined ||
      chain.some((member) => member.id === parent.id) ||
      parent.projectId !== thread.projectId ||
      parent.lineage.rootThreadId !== thread.lineage.rootThreadId ||
      !threadIdle(parent, now, settings)
    )
      return [];
    chain.push(parent);
    current = parent;
  }
  return chain;
}

/** Squash/rebase merges require the merged PR to name this exact head commit. */
export function storageCleanupPullRequestMerged(
  pullRequest: Pick<
    GitManager.GitBranchPullRequest,
    "state" | "headRef" | "baseRef" | "headSha"
  > | null,
  worktree: {
    readonly branch: string;
    readonly defaultBranch: string;
    readonly headSha: string;
    readonly integrated: boolean;
    /** T3 checked this pull request out onto the branch, under a fork-safe name. */
    readonly checkedOut?: boolean;
  },
): boolean {
  return (
    pullRequest?.state === "merged" &&
    (worktree.integrated ||
      ((pullRequest.headRef === worktree.branch || worktree.checkedOut === true) &&
        pullRequest.baseRef === worktree.defaultBranch &&
        pullRequest.headSha === worktree.headSha))
  );
}

export class StorageCleanup extends Context.Service<
  StorageCleanup,
  {
    readonly runNow: Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly latestReport: Effect.Effect<StorageCleanupReport | null>;
    readonly reports: Stream.Stream<StorageCleanupReport | null>;
    readonly drain: Effect.Effect<void>;
  }
>()("cox/storageCleanup") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const reconcileBranch = yield* WorktreeBranchSync.makeReconcile;
  const terminals = yield* TerminalManager.TerminalManager;
  const pendingSettleScripts = yield* PendingSettleScripts.PendingSettleScripts;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const orphanSizes = new Map<string, number | null>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };

  const platform = yield* HostProcess.Platform;
  const isWindows = platform === "win32";
  // Node's callback realpath lstats every ancestor on each call; on Linux the native one does
  // a single lookup. Other platforms keep the adapter, whose case handling the walk relies on.
  const canonicalDirectory = (target: string) =>
    platform === "linux"
      ? Effect.promise(() => NodeFSP.realpath(target)).pipe(
          Effect.catchDefect(() => fs.realPath(target)),
        )
      : fs.realPath(target);
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const insideKey = (rootKey: string, targetKey: string) =>
    targetKey.length > rootKey.length &&
    targetKey.startsWith(rootKey) &&
    (rootKey.endsWith(path.sep) || targetKey[rootKey.length] === path.sep);
  const inside = (root: string, target: string) => insideKey(pathKey(root), pathKey(target));
  // Most stored worktree paths are long gone, and off Windows realPath lstats every ancestor
  // before it fails, so one lookup settles those first. Untraced: it runs for every thread.
  const realPathIfPresent = Effect.fnUntraced(function* (target: string) {
    if (!(yield* fs.exists(target).pipe(Effect.orElseSucceed(() => true)))) return null;
    return yield* fs.realPath(target).pipe(Effect.orElseSucceed(() => target));
  });
  const hasTerminal = (worktreePath: string) =>
    [...liveTerminals.values()]
      .flatMap((entries) => [...entries.values()])
      .some((terminal) => {
        if (terminal.status !== "starting" && terminal.status !== "running") return false;
        const cwd = path.resolve(terminal.cwd);
        return (
          (terminal.worktreePath !== null &&
            pathKey(terminal.worktreePath) === pathKey(worktreePath)) ||
          pathKey(cwd) === pathKey(worktreePath) ||
          inside(worktreePath, cwd)
        );
      });

  // pnpm imports packages by clone or reflink when its store shares a device
  // with the worktree. Those files have one link but share blocks with the
  // store, so removing them frees almost nothing. A store on another device
  // forces real copies, which still count.
  const sharedPnpmVirtualStore = Effect.fnUntraced(
    function* (root: string) {
      const nodeModules = path.join(root, "node_modules");
      const text = yield* fs.readFileString(path.join(nodeModules, ".modules.yaml"));
      const { parse: parseYaml } = yield* Effect.promise(() => import("yaml"));
      const manifest = yield* decodePnpmModulesManifest(yield* Effect.try(() => parseYaml(text)));
      // An agent can write this manifest, and statting a network path makes
      // Windows sign in to its host with the user's NTLM credentials.
      if (isNetworkPath(manifest.storeDir) || isNetworkPath(manifest.virtualStoreDir ?? "")) {
        return null;
      }
      const virtualStore = path.resolve(nodeModules, manifest.virtualStoreDir ?? ".pnpm");
      const [store, virtual] = yield* Effect.all([
        fs.stat(manifest.storeDir),
        fs.stat(virtualStore),
      ]);
      return store.dev === virtual.dev ? virtualStore : null;
    },
    Effect.orElseSucceed(() => null),
  );

  const BARE_REPOSITORY_MARKERS = ["head", "objects", "refs"];
  // A bare-repository layout committed by the checkout (a test fixture) is its tracked content.
  // Asked from the parent: Git run inside the folder would open it as the repository.
  const isTrackedBareFixture = Effect.fn("StorageCleanup.isTrackedBareFixture")(
    function* (directory: string, names: ReadonlyArray<string>) {
      const markers = names.filter((name) => BARE_REPOSITORY_MARKERS.includes(name.toLowerCase()));
      const folder = path.basename(directory);
      const tracked = yield* git.execute({
        operation: "StorageCleanup.trackedBareFixture",
        cwd: path.dirname(directory),
        args: [
          "--literal-pathspecs",
          "ls-files",
          "-z",
          "--",
          ...markers.map((marker) => `${folder}/${marker}`),
        ],
        maxOutputBytes: 64 * 1024,
      });
      const files = tracked.stdout.split("\0").filter(Boolean);
      // Without exclude rules this lists ignored files too: a local ref or object Git status hides.
      const untracked = yield* git.execute({
        operation: "StorageCleanup.trackedBareFixture",
        cwd: path.dirname(directory),
        args: ["--literal-pathspecs", "ls-files", "-z", "--others", "--", folder],
        maxOutputBytes: 1024,
      });
      if (untracked.stdout.length > 0) return false;
      return markers.every((marker) =>
        files.some(
          (file) => file === `${folder}/${marker}` || file.startsWith(`${folder}/${marker}/`),
        ),
      );
    },
    Effect.orElseSucceed(() => false),
  );

  const nestedRepositoryReason = Effect.fn("StorageCleanup.nestedRepositoryReason")(
    function* (root: string) {
      const pending = [root];
      let directories = 0;
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (++directories > WORKTREE_BYTES_ENTRY_LIMIT)
          return "nested repository inspection exceeded its limit";
        const entries = yield* Effect.tryPromise(() => readWorkspaceDirents(current));
        if (current !== root) {
          const names = entries.map((entry) => entry.name);
          const markers = new Set(names.map((name) => name.toLowerCase()));
          if (
            BARE_REPOSITORY_MARKERS.every((marker) => markers.has(marker)) &&
            !(yield* isTrackedBareFixture(current, names))
          )
            return "contains a nested Git repository";
        }
        for (const entry of entries) {
          if (entry.name === ".git") {
            if (current !== root && entry.isDirectory()) return "contains a nested Git repository";
            continue;
          }
          if (entry.isDirectory()) pending.push(path.join(current, entry.name));
        }
      }
      return null;
    },
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() => "unable to inspect nested repositories"),
  );

  const measureWorktree = Effect.fn("storageCleanup.measureWorktree")(
    function* (
      worktreePath: string,
      nestedCheckouts: ReadonlySet<string> = new Set(),
      /** Measure only these folders inside the worktree. They must not hold any repository. */
      folders?: ReadonlyArray<string>,
    ) {
      const root = yield* fs.realPath(worktreePath);
      const skipped = yield* sharedPnpmVirtualStore(root);
      const pending = [...(folders ?? [root])];
      let entries = 1;
      let bytes = 0;
      // Untraced: this runs once per entry, and a worktree can hold millions.
      const inspect = Effect.fnUntraced(function* (target: string) {
        if (target === skipped) return { target, bytes: 0, names: [] };
        const isLink = yield* fs.readLink(target).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) =>
              error.cause instanceof Error &&
              "code" in error.cause &&
              error.cause.code === "EINVAL",
            () => Effect.succeed(false),
          ),
        );
        if (isLink) return { target, bytes: 0, names: [] };
        const stat = yield* fs.lstat(target);
        if (stat.type === "Directory") {
          // Only directories are walked further, so only they need the symlinked-parent check.
          if ((yield* canonicalDirectory(target)) !== target) return null;
          return { target, bytes: 0, names: yield* fs.readDirectory(target) };
        }
        if (stat.type !== "File") return { target, bytes: 0, names: [] };
        return { target, bytes: reclaimableFileBytes(stat), names: [] };
      });
      while (pending.length > 0) {
        const targets = pending.splice(-128);
        const inspected: Array<Effect.Success<ReturnType<typeof inspect>>> = [];
        const queue = targets.entries();
        // A few workers share the batch, so one slow path does not idle the rest or fork per path.
        const worker = Effect.gen(function* () {
          for (const [index, target] of queue) inspected[index] = yield* inspect(target);
        });
        yield* Effect.all(
          Array.from({ length: Math.min(8, targets.length) }, () => worker),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
        for (const result of inspected) {
          if (result === null) return null;
          if (folders && result.names.length > 0) {
            const markers = new Set(result.names.map((name) => name.toLowerCase()));
            if (
              markers.has(".git") ||
              BARE_REPOSITORY_MARKERS.every((marker) => markers.has(marker))
            ) {
              return null;
            }
          }
          bytes += result.bytes;
          entries += result.names.length;
          if (entries > WORKTREE_BYTES_ENTRY_LIMIT) return null;
          for (const name of result.names) {
            const child = path.join(result.target, name);
            if (!inside(root, child)) return null;
            if (!nestedCheckouts.has(path.relative(root, child).split(path.sep).join("/")))
              pending.push(child);
          }
        }
      }
      return bytes;
    },
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() => null),
  );

  // Large snapshots take seconds; use the reader worker instead of blocking the event loop.
  const readThreads = Effect.fn("StorageCleanup.readThreads")(function* () {
    const snapshot = yield* projections.getShellSnapshot().pipe(NodeSqliteClient.readOnly);
    const projects = yield* projectStore.listShells();
    return { projects, threads: [...snapshot.threads, ...snapshot.archivedThreads] };
  });

  const containsProjectRoot = Effect.fn("StorageCleanup.containsProjectRoot")(function* (
    worktreePath: string,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    for (const project of projects) {
      const projectPath = path.resolve(project.workspaceRoot);
      if (pathKey(projectPath) === pathKey(worktreePath) || inside(worktreePath, projectPath))
        return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (pathKey(realPath) === pathKey(worktreePath) || inside(worktreePath, realPath))
        return true;
    }
    return false;
  });

  const reportOrphanWorktrees = Effect.fn("StorageCleanup.reportOrphanWorktrees")(function* (
    roots: ReadonlyArray<string>,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
    entries: StorageCleanupReportEntry[],
    scratchRoot: string | null,
    trigger: StorageCleanupReport["trigger"],
  ) {
    const rows = yield* sql<{ worktreePath: string }>`
      SELECT json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads
      WHERE CASE WHEN json_valid(payload_json) THEN lower(rtrim(replace(trim(json_extract(payload_json, '$.worktreePath')), '\\', '/'), '/')) END > ''
    `.pipe(NodeSqliteClient.readOnly);
    const referenced = new Set<string>();
    yield* Effect.forEach(
      new Set(rows.map((row) => row.worktreePath)),
      Effect.fnUntraced(function* (worktreePath) {
        const resolved = path.resolve(worktreePath);
        referenced.add(pathKey(resolved));
        if (isWslSharePath(worktreePath)) return;
        const realPath = yield* realPathIfPresent(resolved);
        if (realPath !== null) referenced.add(pathKey(realPath));
      }),
      { concurrency: 8, discard: true },
    );
    const referencedAncestors = new Set<string>();
    const scannedRoots = scratchRoot === null ? roots : [...roots, scratchRoot];
    for (let ancestor of referenced) {
      while (scannedRoots.some((root) => inside(root, ancestor))) {
        ancestor = pathKey(path.dirname(ancestor));
        referencedAncestors.add(ancestor);
      }
    }
    const resolvedProjects = yield* Effect.forEach(
      yield* Effect.filter(projects, (project) =>
        fs.exists(path.resolve(project.workspaceRoot)).pipe(Effect.orElseSucceed(() => true)),
      ),
      (project) => {
        const resolved = path.resolve(project.workspaceRoot);
        return fs.realPath(resolved).pipe(
          Effect.orElseSucceed(() => resolved),
          Effect.map((realPath) => ({ resolved, realPath })),
        );
      },
    );
    const projectRoots = resolvedProjects.flatMap(({ resolved, realPath }) => [resolved, realPath]);
    const inProject = (target: string, managedRoot: string) =>
      projectRoots.some(
        (root) =>
          !inside(root, managedRoot) && (pathKey(root) === pathKey(target) || inside(root, target)),
      );
    const directories = Effect.fnUntraced(function* (parent: string, managedRoot: string) {
      if (inProject(parent, managedRoot)) return [];
      const result: string[] = [];
      for (const { name, type } of yield* fs
        .readDirectoryEntries(parent)
        .pipe(Effect.orElseSucceed(() => []))) {
        if (type !== "Directory" && type !== "Unknown") continue;
        const target = path.join(parent, name);
        if (!inside(parent, target) || inProject(target, managedRoot)) continue;
        const directory = yield* Effect.gen(function* () {
          if (pathKey(yield* fs.realPath(target)) !== pathKey(target)) return false;
          return (yield* fs.stat(target)).type === "Directory";
        }).pipe(Effect.orElseSucceed(() => false));
        if (directory) result.push(target);
      }
      return result;
    });
    const now = yield* Clock.currentTimeMillis;
    const reported = new Map<string, { path: string; reason: string }>();
    const report = Effect.fnUntraced(
      function* (worktreePath: string) {
        const key = pathKey(worktreePath);
        if (
          reported.has(key) ||
          referenced.has(key) ||
          referencedAncestors.has(key) ||
          projectRoots.some((root) => pathKey(root) === key || inside(worktreePath, root))
        )
          return;
        const modified = Option.getOrNull((yield* fs.stat(worktreePath)).mtime);
        if (modified !== null && modified.getTime() > now - ORPHAN_WORKTREE_GRACE_MS) return;
        const gitPath = path.join(worktreePath, ".git");
        const linked = (yield* fs.exists(gitPath)) && (yield* fs.stat(gitPath)).type === "File";
        reported.set(key, {
          reason: linked
            ? "No thread uses this worktree"
            : "No thread uses this folder, and it isn't a git worktree",
          path: worktreePath,
        });
      },
      Effect.orElseSucceed(() => undefined),
    );
    const gitRepositoryRoot = Effect.fnUntraced(function* (root: string) {
      let current = path.resolve(root);
      while (true) {
        if (yield* fs.exists(path.join(current, ".git")).pipe(Effect.orElseSucceed(() => false))) {
          return current;
        }
        const parent = path.dirname(current);
        if (parent === current) return null;
        current = parent;
      }
    });
    const isLinkedWorktree = (worktree: string) =>
      fs.stat(path.join(worktree, ".git")).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      );
    const steps: Array<
      { readonly target: string } | { readonly folder: string; readonly managedRoot: string }
    > = [];
    const plainFolders: string[] = [];
    for (const root of roots) {
      // Worktrees can be <root>/<repository>/<branch> or explicitly <root>/<name>.
      for (const projectDirectory of yield* directories(root, root)) {
        yield* Effect.gen(function* () {
          if (referenced.has(pathKey(projectDirectory))) return;
          const gitPath = path.join(projectDirectory, ".git");
          if (yield* fs.exists(gitPath)) {
            if (yield* isLinkedWorktree(projectDirectory)) steps.push({ target: projectDirectory });
            return;
          }
          for (const folder of yield* directories(projectDirectory, root)) {
            if (yield* fs.exists(path.join(folder, ".git"))) {
              steps.push({ target: folder });
              continue;
            }
            plainFolders.push(folder);
            steps.push({ folder, managedRoot: root });
          }
        }).pipe(Effect.orElseSucceed(() => undefined));
      }
    }
    // Only registrations inside a plain folder can matter, so Git probes just those.
    let registered: ReadonlyArray<string> = [];
    if (plainFolders.length > 0) {
      const gitRoots = new Map<string, string>();
      for (const { realPath } of resolvedProjects) {
        const gitRoot = yield* gitRepositoryRoot(realPath);
        if (gitRoot === null) continue;
        const key = pathKey(gitRoot);
        if (!gitRoots.has(key)) gitRoots.set(key, realPath);
      }
      const inPlainFolder = (worktree: string) =>
        plainFolders.some((folder) => inside(folder, worktree));
      registered = (yield* Effect.forEach(gitRoots.values(), (root) =>
        git.listWorktreePaths(root, inPlainFolder).pipe(Effect.orElseSucceed((): string[] => [])),
      )).flat();
    }
    for (const step of steps) {
      if ("target" in step) {
        yield* report(step.target);
        continue;
      }
      // Locked registrations outlive their directory, whose path may since hold something else.
      const nested = yield* Effect.filter(
        registered.filter(
          (worktree) => inside(step.folder, worktree) && !inProject(worktree, step.managedRoot),
        ),
        (worktree) =>
          Effect.gen(function* () {
            if (pathKey(yield* fs.realPath(worktree)) !== pathKey(worktree)) return false;
            return yield* isLinkedWorktree(worktree);
          }).pipe(Effect.orElseSucceed(() => false)),
      );
      for (const target of nested.length > 0 ? nested : [step.folder]) yield* report(target);
    }
    const refresh = trigger === "manual" ? [...orphanSizes] : [];
    const deadline = (yield* Clock.currentTimeMillis) + 30_000;
    let firstMeasurement = true;
    for (const [key, orphan] of reported) {
      if (orphanSizes.has(key)) continue;
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      if (!firstMeasurement && remaining <= 0) break;
      const measured = yield* measureWorktree(orphan.path).pipe(
        firstMeasurement ? Effect.asSome : Effect.timeoutOption(remaining),
      );
      firstMeasurement = false;
      if (Option.isSome(measured)) orphanSizes.set(key, measured.value);
    }
    for (const [key, bytes] of refresh) {
      const orphan = reported.get(key);
      if (orphan === undefined) continue;
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      if (remaining <= 0) break;
      const measured = yield* measureWorktree(orphan.path).pipe(Effect.timeoutOption(remaining));
      orphanSizes.delete(key);
      orphanSizes.set(key, Option.getOrNull(measured) ?? bytes);
    }
    for (const [key, orphan] of reported) {
      entries.push({
        ...orphan,
        kind: "worktree",
        outcome: "kept",
        projectPath: null,
        threadId: null,
        threadTitle: null,
        bytes: orphanSizes.get(key) ?? null,
        files: null,
      });
    }
    for (const key of orphanSizes.keys()) {
      if (!reported.has(key)) orphanSizes.delete(key);
    }
  });

  // Use two small Git reads: statusDetailsLocal also diffs and counts for every worktree.
  const branchChanged = Effect.fn("StorageCleanup.branchChanged")(function* (
    cwd: string,
    branch: string | null | undefined,
    mergedHead?: string,
  ) {
    const failure = (detail: string) =>
      new GitCommandError({
        operation: "StorageCleanup.branchChanged",
        command: "git",
        cwd,
        detail,
      });
    // Return null for missing/non-repository cwd; force untranslated git diagnostics for matching.
    const read = Effect.fnUntraced(function* (args: string[], allowedExitCode?: number) {
      const result = yield* git
        .execute({
          operation: "StorageCleanup.branchChanged",
          cwd,
          args,
          env: { LC_ALL: "C" },
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(fs.exists(cwd), (exists) =>
              exists ? Effect.fail(error) : Effect.succeed(null),
            ),
          ),
        );
      if (result === null) return null;
      if (result.exitCode === 0 || result.exitCode === allowedExitCode) return result;
      if (/not a git repository|gitfile does not point to a valid repository/i.test(result.stderr))
        return null;
      return yield* failure(
        result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      );
    });
    const paths = yield* read([
      "rev-parse",
      "--git-path",
      "index",
      "--git-path",
      "reftable",
      ...PAUSED_OPERATION_STATES.flatMap((name) => ["--git-path", name]),
    ]);
    if (paths === null) return true;
    const [index, reftable, ...states] = paths.stdout.trimEnd().split(/\r?\n/);
    if (!index || !reftable || states.length !== PAUSED_OPERATION_STATES.length) return true;
    if (yield* fs.exists(`${path.resolve(cwd, index)}.lock`))
      return yield* failure(
        "Git index is locked. Status will resume when the index lock is removed.",
      );
    for (const state of states) {
      if (yield* fs.exists(path.resolve(cwd, state))) return true;
    }
    if ((yield* fs.exists(path.resolve(cwd, reftable))) && (yield* pausedOperationRef(cwd)))
      return true;
    // Detached HEAD exits 1; full refs avoid shortening when a tag shares the branch name.
    const head = yield* read(["symbolic-ref", "--quiet", "HEAD"], 1);
    if (head === null) return true;
    // Removal keeps branches but drops a detached HEAD, so only commits held elsewhere are safe.
    if (head.exitCode !== 0) {
      const unreachable = yield* read([
        "rev-list",
        "--max-count=1",
        "HEAD",
        "--not",
        "--branches",
        "--remotes",
      ]);
      if (unreachable === null) return true;
      // The first commit listed is HEAD itself: a reachable HEAD has no unreachable ancestor.
      const detachedHead = unreachable.stdout.trim();
      if (detachedHead === "") return branch !== null;
      return detachedHead !== mergedHead && "detached";
    }
    const ref = head.exitCode === 0 ? trimAsciiWhitespace(head.stdout) : "";
    // A deleted branch ref leaves HEAD unborn: nothing can resolve its commit.
    const born = yield* read(["rev-parse", "--verify", "--quiet", ref], 1);
    if (born === null) return true;
    if (born.exitCode !== 0) return "unborn";
    const refName = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
    const name = refName?.startsWith("(") ? null : refName;
    return branch === undefined ? name === null : name !== branch;
  });

  type Gitlink = { readonly repository: string; readonly file: string };

  const collectGitlinks = Effect.fn("StorageCleanup.collectGitlinks")(function* (
    cwd: string,
    gitlinks: Gitlink[],
  ) {
    let overflow = false;
    yield* git.execute({
      operation: "StorageCleanup.gitlinks",
      cwd,
      args: ["-c", "core.quotePath=false", "ls-files", "-s"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
      keepLineCallbacksAfterTruncation: true,
      progress: {
        onStdoutLine: (line) =>
          Effect.sync(() => {
            const match = /^160000 [0-9a-f]+ \d\t(.*)$/s.exec(line);
            if (match === null) return;
            const file = match[1]!;
            if (gitlinks.length >= 10_000) overflow = true;
            else
              gitlinks.push({
                repository: cwd,
                file: file.startsWith('"') ? unquoteGitPatchPath(file) : file,
              });
          }),
      },
    });
    return overflow ? "submodule inspection exceeded the limit" : null;
  });

  const localChangesReason = Effect.fn("StorageCleanup.localChangesReason")(function* (
    cwd: string,
    rules: WorktreeCleanupRules,
    /** Paths of checkouts inspected on their own; a gitlink there may differ only on disk. */
    nestedCheckouts: ReadonlySet<string> = new Set(),
    /** Reuse the streamed index listing when submodule inspection follows. */
    gitlinks?: Gitlink[],
  ) {
    const status = yield* git.execute({
      operation: "StorageCleanup.localChanges",
      cwd,
      args: [
        "status",
        "--porcelain=v1",
        "-z",
        "--ignore-submodules=none",
        rules.worktreeKeepWhen === "tracked-changes"
          ? "--untracked-files=no"
          : "--untracked-files=normal",
      ],
      maxOutputBytes: 64 * 1024,
    });
    if (status.stdoutTruncated) return "local changes exceed the inspection limit";
    const records = status.stdout.split("\0").filter(Boolean);
    let count = 0;
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      if (record[0] === " " && nestedCheckouts.has(record.slice(3))) continue;
      count++;
      if (/^[RC]|^.[RC]/.test(record)) i++;
    }
    if (count > 0) return `has uncommitted changes (${count} ${count === 1 ? "file" : "files"})`;
    if (gitlinks !== undefined && rules.worktreeKeepWhen !== "tracked-changes") {
      const overflow = yield* collectGitlinks(cwd, gitlinks);
      if (overflow !== null) return overflow;
    }
    if (rules.worktreeKeepWhen !== "any-local-files") return null;
    const file = yield* Effect.scoped(
      Effect.gen(function* () {
        const found = yield* Deferred.make<string | null, GitCommandError>();
        const fiber = yield* git
          .execute({
            operation: "StorageCleanup.ignoredFiles",
            cwd,
            args: [
              "-c",
              "core.quotePath=false",
              "ls-files",
              "--others",
              "--ignored",
              "--exclude-standard",
              "--directory",
            ],
            maxOutputBytes: 64 * 1024,
            appendTruncationMarker: true,
            keepLineCallbacksAfterTruncation: true,
            progress: {
              onStdoutLine: (line) => {
                const entry = line.startsWith('"') ? unquoteGitPatchPath(line) : line;
                return entry === "" || /(^|\/)node_modules\/$/.test(entry)
                  ? Effect.void
                  : Deferred.succeed(found, entry).pipe(Effect.asVoid);
              },
            },
          })
          .pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Deferred.succeed(found, null)
                : Deferred.failCause(found, exit.cause),
            ),
            Effect.forkScoped,
          );
        const firstIgnored = yield* Deferred.await(found);
        yield* Fiber.interrupt(fiber);
        return firstIgnored;
      }),
    );
    return file === null ? null : `has ignored files (${file})`;
  });

  // Ignored `node_modules`, and ignored folders their own tool tagged as a cache. Any other may be
  // handmade. Git lists only folders that track nothing, never a symlink or a repository. HEAD
  // counts as tracked too: after `git rm --cached`, an edit to the file exists only on disk.
  // Folders are grouped by what has to go together.
  const rebuildableFolders = Effect.fn("StorageCleanup.rebuildableFolders")(function* (
    root: string,
    rules: WorktreeCleanupRules,
  ) {
    // Bound to this folder, so `core.worktree` can't make Git answer for another one.
    const env = { GIT_DIR: path.join(root, ".git"), GIT_WORK_TREE: root };
    const ignored = yield* git.execute({
      operation: "StorageCleanup.rebuildableFolders",
      cwd: root,
      args: [
        "-c",
        "core.quotePath=true",
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
        "--with-tree=HEAD",
      ],
      env,
      maxOutputBytes: 16 * 1024 * 1024,
      appendTruncationMarker: true,
    });
    if (ignored.stdoutTruncated) return [];
    // By the path Git is asked about below.
    const packages = new Map<string, string>();
    const caches = new Map<string, string>();
    for (const line of ignored.stdout.split("\n")) {
      const entry = line.startsWith('"') ? unquoteGitPatchPath(line) : line;
      // A name that is not valid UTF-8 decodes to text that is not the path on disk.
      if (!entry.endsWith("/") || entry.includes("\uFFFD")) continue;
      const name = entry.slice(0, -1);
      const folder = path.join(root, name);
      // Windows Git lists a junction as a folder, and its target can be anywhere.
      const real = yield* canonicalDirectory(folder).pipe(Effect.orElseSucceed(() => null));
      if (real !== folder) continue;
      if (path.basename(folder) === "node_modules") {
        packages.set(name, folder);
        continue;
      }
      // This rule promises to keep every ignored file outside node_modules.
      if (rules.worktreeKeepWhen === "any-local-files") continue;
      const tagged = yield* Effect.gen(function* () {
        const tag = path.join(folder, "CACHEDIR.TAG");
        const { type, size } = yield* fs.lstat(tag);
        if (type !== "File" || size > CACHE_TAG_MAX_BYTES) return false;
        const start = (yield* fs.readFile(tag)).subarray(0, CACHE_TAG_SIGNATURE.length);
        return Buffer.from(start).toString("latin1") === CACHE_TAG_SIGNATURE;
      }).pipe(Effect.orElseSucceed(() => false));
      if (tagged) caches.set(name, folder);
    }
    const found = [...packages.keys(), ...caches.keys()];
    if (found.length === 0) return [];
    // Git also lists a folder its rules keep when everything inside happens to be ignored, such as
    // a lone .env. Only a rule for the folder itself says that all of it can go.
    const checked = yield* git.execute({
      operation: "StorageCleanup.ignoredFolders",
      cwd: root,
      args: ["check-ignore", "-z", "--stdin"],
      env,
      stdin: found.map((name) => `${name}\0`).join(""),
      allowNonZeroExit: true,
      maxOutputBytes: 16 * 1024 * 1024,
    });
    const names = checked.stdout.split("\0");
    const installed = names.flatMap((name) => packages.get(name) ?? []);
    const cached = names.flatMap((name) => (caches.has(name) ? [[caches.get(name)!]] : []));
    return installed.length === 0 ? cached : [installed, ...cached];
  });

  // A delete that was cut short left its rest here (see `removeRebuildableFolders`).
  const holdsCutDelete = (folder: string) =>
    fs.readDirectory(folder).pipe(
      Effect.map((names) => names.some((name) => name.startsWith(".removing-"))),
      Effect.orElseSucceed(() => true),
    );
  // Remembers folders that had to stay, so the hourly sweep does not walk them again until the
  // thread is used. A manual run always looks.
  const keptRebuildable = new Map<string, string>();
  /** The rebuildable folders worth deleting, and the space they free as far as it was measured. */
  const measureRebuildable = Effect.fn("StorageCleanup.measureRebuildable")(function* (
    root: string,
    rules: WorktreeCleanupRules,
    activityAt: number,
    trigger: StorageCleanupReport["trigger"],
  ) {
    const chosen = { folders: new Array<string>(), bytes: 0 };
    for (const group of yield* rebuildableFolders(root, rules)) {
      const modified = yield* Effect.forEach(group, (folder) =>
        Effect.map(
          fs.stat(folder),
          ({ mtime }) => `${folder}:${Option.getOrNull(mtime)?.getTime()}`,
        ),
      );
      const fingerprint = [activityAt, ...modified].join("\0");
      if (trigger === "automatic" && keptRebuildable.get(group[0]!) === fingerprint) continue;
      const bytes = yield* measureWorktree(root, undefined, group);
      const worthIt =
        bytes !== null &&
        (bytes >= REBUILDABLE_MIN_BYTES ||
          (yield* Effect.filter(group, holdsCutDelete)).length > 0);
      if (!worthIt) {
        keptRebuildable.set(group[0]!, fingerprint);
        continue;
      }
      chosen.folders.push(...group);
      chosen.bytes += bytes ?? 0;
    }
    return chosen;
  });

  // The only trace in the thread of why its packages are gone: setup runs again for a recreated
  // worktree, but not here, where it could overwrite the local files the worktree was kept for.
  const noteFreed = Effect.fn("StorageCleanup.noteFreed")(
    function* (thread: OrchestrationV2ThreadShell, names: Iterable<string>) {
      const runId = thread.latestRunId;
      if (runId === null) return;
      const threadId = thread.id;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId, signal: "storage-cleanup" }),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position, after the run's existing items.
              ordinal: 0,
              status: "completed",
              title: "Worktree cleaned up",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "info",
              message: `Cleanup deleted ${formatNames(names)} to save space. Reinstall or rebuild to continue. Your local changes were kept.`,
            },
          },
        ],
      });
    },
    Effect.catch((error) =>
      Effect.logWarning("storage cleanup could not note deleted packages in the thread", { error }),
    ),
  );

  // Git removes a worktree whose nested checkout's gitlink is gone only with force. Force only
  // then: status cannot see files inside any other gitlink directory.
  const nestedGitlinksOnly = Effect.fn("StorageCleanup.nestedGitlinksOnly")(function* (
    cwd: string,
    nestedCheckouts: ReadonlySet<string>,
  ) {
    if (nestedCheckouts.size === 0) return false;
    const index = yield* git.execute({
      operation: "StorageCleanup.nestedGitlinks",
      cwd,
      args: ["ls-files", "--stage", "-z"],
      maxOutputBytes: 16 * 1024 * 1024,
      appendTruncationMarker: true,
    });
    if (index.stdoutTruncated) return false;
    let nested = false;
    for (const entry of index.stdout.split("\0")) {
      if (!entry.startsWith("160000 ")) continue;
      const file = entry.slice(entry.indexOf("\t") + 1);
      if (nestedCheckouts.has(file)) nested = true;
      else if (yield* fs.exists(path.join(cwd, file))) return false;
    }
    return nested;
  });

  // Reftable repositories store a single stopped pick or revert as a ref, with no file.
  const pausedOperationRef = Effect.fn("StorageCleanup.pausedOperationRef")(function* (
    cwd: string,
    repositoryArgs: ReadonlyArray<string> = [],
  ) {
    for (const ref of ["CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      const result = yield* git.execute({
        operation: "StorageCleanup.pausedOperationRef",
        cwd,
        args: [...repositoryArgs, "show-ref", "--exists", ref],
        allowNonZeroExit: true,
      });
      // Exit code 2 means the ref is missing. Keep the worktree on any other failure.
      if (result.exitCode !== 2) return true;
    }
    return false;
  });

  const submoduleRemoval = Effect.fn("StorageCleanup.submoduleRemoval")(
    function* (
      cwd: string,
      rules: WorktreeCleanupRules,
      gitlinks: Gitlink[],
      nestedCheckouts?: ReadonlySet<string>,
    ) {
      const inspect = (args: string[]) =>
        git.execute({
          operation: "StorageCleanup.submodules",
          cwd,
          args,
          maxOutputBytes: 64 * 1024,
          appendTruncationMarker: true,
        });
      const admin = yield* inspect(["rev-parse", "--absolute-git-dir"]);
      if (admin.stdoutTruncated || admin.stderrTruncated)
        return { force: false, reason: "submodule inspection exceeded the limit" };
      const modules = path.join(admin.stdout.replace(/\n$/, ""), "modules");
      const stored = yield* fs.exists(modules);
      let paths: string[] = [];
      if (stored || (yield* fs.exists(path.join(cwd, ".gitmodules")))) {
        const populated = yield* inspect([
          "submodule",
          "foreach",
          "--recursive",
          "--quiet",
          'printf "%s\\0" "$toplevel/$sm_path"',
        ]);
        if (populated.stdoutTruncated || populated.stderrTruncated)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        paths = populated.stdout.split("\0").filter(Boolean);
      } else if (gitlinks.length === 0) {
        return { force: false, reason: null };
      }
      const pending = [modules];
      for (const submodule of paths) {
        const directory = yield* inspect(["-C", submodule, "rev-parse", "--absolute-git-dir"]);
        if (directory.stdoutTruncated || directory.stderrTruncated)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        pending.push(directory.stdout.replace(/\n$/, ""));
      }
      const visited = new Set<string>();
      while (pending.length > 0) {
        const directory = pending.pop()!;
        if (!(yield* fs.exists(directory))) continue;
        const canonical = yield* fs.realPath(directory);
        if (visited.has(canonical)) continue;
        visited.add(canonical);
        if (visited.size > 10_000)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        if ((yield* fs.stat(directory)).type !== "Directory")
          return { force: false, reason: "submodule repository could not be inspected" };
        if (yield* fs.exists(path.join(directory, "HEAD"))) {
          const unpushed = yield* inspect([
            "--git-dir",
            directory,
            "--work-tree",
            cwd,
            "rev-list",
            "--max-count=1",
            "HEAD",
            // Checkpoint refs hold workspace snapshots, not commits a user could lose.
            "--exclude=refs/t3/*",
            "--all",
            "--reflog",
            "--not",
            "--remotes",
          ]);
          if (unpushed.stdoutTruncated || unpushed.stderrTruncated)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          if (unpushed.stdout.trim() !== "")
            return { force: false, reason: "submodule has commits not on a remote-tracking ref" };
          for (const state of PAUSED_OPERATION_STATES) {
            if (yield* fs.exists(path.join(directory, state)))
              return { force: false, reason: "submodule has a git operation in progress" };
          }
          if (
            (yield* fs.exists(path.join(directory, "reftable"))) &&
            (yield* pausedOperationRef(cwd, ["--git-dir", directory, "--work-tree", cwd]))
          )
            return { force: false, reason: "submodule has a git operation in progress" };
          pending.push(path.join(directory, "modules"));
        } else {
          for (const name of yield* fs.readDirectory(directory))
            pending.push(path.join(directory, name));
        }
      }
      // Check files after walking stored history to shorten the gap before forced removal.
      for (const submodule of paths) {
        const changes = yield* localChangesReason(submodule, rules, undefined, gitlinks);
        if (changes !== null) return { force: false, reason: `submodule ${changes}` };
      }
      const force = stored || paths.length > 0;
      if (gitlinks.length > 0) {
        const root = yield* fs.realPath(cwd);
        // Status and foreach omit files in gitlinks that were never initialized or were deinitialized.
        const populatedPaths = new Set(paths.map(pathKey));
        const unchecked: string[] = [];
        for (const { repository, file } of gitlinks) {
          const submodule = path.resolve(repository === cwd ? root : repository, file);
          if (file.includes("\uFFFD") || !inside(root, submodule))
            return { force: false, reason: "submodules could not be inspected" };
          if (repository === cwd && nestedCheckouts?.has(file)) continue;
          if (!populatedPaths.has(pathKey(submodule)) && (yield* fs.exists(submodule)))
            unchecked.push(submodule);
        }
        let inspected = unchecked.length;
        while (unchecked.length > 0) {
          if (inspected > 10_000)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          const target = unchecked.pop()!;
          if (
            (yield* fs.realPath(target)) !== path.resolve(target) ||
            (yield* fs.stat(target)).type !== "Directory"
          )
            return { force: false, reason: "submodule has local files" };
          if (path.basename(target) === "node_modules") continue;
          const names = yield* fs.readDirectory(target);
          inspected += names.length;
          for (const name of names) unchecked.push(path.join(target, name));
        }
      }
      return { force, reason: null };
    },
    Effect.orElseSucceed(() => ({ force: false, reason: "submodules could not be inspected" })),
  );

  const cleanupGit = Effect.fn("StorageCleanup.cleanupGit")(function* (
    args: ReadonlyArray<string>,
    cwd: string,
  ) {
    const result = yield* git.execute({
      operation: "StorageCleanup.cleanupGit",
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
      appendTruncationMarker: true,
    });
    if (result.exitCode !== 0)
      return yield* new GitCommandError({
        operation: "StorageCleanup.cleanupGit",
        command: "git worktree remove",
        cwd,
        detail: result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      });
  });

  // Git deletes a checkout before its metadata under `<repository>/.git/worktrees`. When the
  // metadata then cannot be deleted, no checkout is left for a sweep to find and Git may no longer
  // list the worktree, so the leftover is written down here and retried until it is gone.
  const leftoversPath = path.join(config.stateDir, "storage-cleanup-leftovers.json");
  // Only a missing file is empty: an unreadable one may hold records a write would replace.
  const readLeftovers = fs.readFileString(leftoversPath).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("[]")),
    Effect.flatMap(decodeWorktreeLeftovers),
  );
  const writeLeftovers = (
    leftovers: ReadonlyArray<{
      readonly adminDir: string;
      readonly entry: StorageCleanupReportEntry;
    }>,
  ) =>
    leftovers.length === 0
      ? fs.remove(leftoversPath, { force: true })
      : writeFileStringAtomically({
          filePath: leftoversPath,
          contents: `${JSON.stringify(leftovers, null, 2)}\n`,
        });
  const worktreeAdminDir = Effect.fn("StorageCleanup.worktreeAdminDir")(function* (
    worktreePath: string,
  ) {
    const gitDir = yield* git.execute({
      operation: "StorageCleanup.worktreeAdminDir",
      cwd: worktreePath,
      args: ["rev-parse", "--absolute-git-dir"],
    });
    return gitDir.stdout.trim();
  });
  const noteLeftover = Effect.fn("StorageCleanup.noteLeftover")(
    function* (adminDir: string, entry: StorageCleanupReportEntry) {
      if (entry.path === null || path.basename(path.dirname(adminDir)) !== "worktrees") return;
      // A removal Git refused keeps its checkout, and the next sweep looks at it again.
      if (yield* fs.exists(entry.path).pipe(Effect.orElseSucceed(() => true))) return;
      if (!(yield* fs.exists(adminDir).pipe(Effect.orElseSucceed(() => true)))) return;
      const others = (yield* readLeftovers).filter((leftover) => leftover.adminDir !== adminDir);
      yield* writeLeftovers([...others, { adminDir, entry }]);
    },
    Effect.catch((error) =>
      Effect.logWarning("storage cleanup could not record leftover git metadata", { error }),
    ),
  );
  const removeLeftover = Effect.fn("StorageCleanup.removeLeftover")(function* (adminDir: string) {
    // Pruning by hand frees the name, and a worktree recreated since may have taken it.
    const gitFile = yield* fs.readFileString(path.join(adminDir, "gitdir")).pipe(
      Effect.map((gitdir) => path.resolve(adminDir, gitdir.trim())),
      Effect.option,
    );
    if (Option.isSome(gitFile) && (yield* fs.exists(gitFile.value))) {
      const current = yield* worktreeAdminDir(path.dirname(gitFile.value));
      if ((yield* fs.realPath(current)) === (yield* fs.realPath(adminDir))) return false;
    }
    yield* fs.remove(adminDir, { recursive: true });
    return true;
  });
  const retryLeftovers = Effect.fn("StorageCleanup.retryLeftovers")(function* (
    entries: StorageCleanupReportEntry[],
  ) {
    const leftovers = yield* readLeftovers;
    const remaining: Array<(typeof leftovers)[number]> = [];
    for (const leftover of leftovers) {
      const { adminDir, entry } = leftover;
      if (!(yield* fs.exists(adminDir).pipe(Effect.orElseSucceed(() => true)))) continue;
      const failure = yield* removeLeftover(adminDir).pipe(
        Effect.map((removed) => {
          if (removed)
            entries.push({
              ...entry,
              outcome: "removed",
              reason: "Deleted git metadata an earlier cleanup left behind",
            });
          return null;
        }),
        Effect.catch((error) => Effect.succeed(error)),
      );
      if (failure === null) continue;
      remaining.push(leftover);
      entries.push({
        ...entry,
        outcome: "failed",
        reason: `Git metadata at ${adminDir} could not be deleted: ${cleanupFailureReason(failure)}`,
      });
      yield* Effect.logWarning("storage cleanup failed for leftover git metadata", {
        threadId: entry.threadId,
        error: failure,
      });
    }
    if (remaining.length !== leftovers.length)
      yield* writeLeftovers(remaining).pipe(
        Effect.catch((error) =>
          Effect.logWarning("storage cleanup could not update leftover git metadata", { error }),
        ),
      );
  });

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
    entries: StorageCleanupReportEntry[],
    trigger: StorageCleanupReport["trigger"],
  ) {
    if (!anyWorktreePolicy(serverSettings, worktreeCleanupEnabled))
      return { waiting: false, kept: [] };
    let waiting = false;
    const kept: string[] = [];
    const roots: Array<string> = [];
    const isWorktreeDevHome =
      (yield* resolveWorktreeT3Home(config.baseDir)) === path.resolve(config.baseDir);
    for (const directory of isWorktreeDevHome
      ? [config.worktreesDir]
      : managedWorktreesDirectories(
          serverSettings,
          config.worktreesDir,
          path,
          yield* HostProcess.HomeDirectory,
        )) {
      const root = yield* fs.exists(directory).pipe(
        Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
        Effect.orElseSucceed(() => null),
      );
      if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
    }
    const scratchRoot = yield* fs
      .realPath(scratchFolderRoot(config.baseDir, path))
      .pipe(Effect.orElseSucceed(() => null));
    const worktreePathReason = Effect.fn("StorageCleanup.worktreePathReason")(function* (
      worktreePath: string,
    ) {
      const realPath = yield* fs.realPath(worktreePath);
      const realParent = yield* fs.realPath(path.dirname(worktreePath));
      if (realPath !== path.join(realParent, path.basename(worktreePath)))
        return "worktree is a symbolic link";
      if (!roots.some((root) => inside(root, realPath)))
        return "outside the managed worktree folder";
      if ((yield* fs.stat(path.join(worktreePath, ".git"))).type !== "File")
        return "not a linked worktree";
      return null;
    });
    // The project checkout passed the rule at `projectHead`; any other checkout's commits must
    // be on a remote or on its repository's own branch, or removing it loses them.
    const unshippedReason = Effect.fn("StorageCleanup.unshippedReason")(function* (
      taskFolder: TaskFolder,
      checkout: { readonly worktreePath: string; readonly repositoryPath: string },
      projectHead: string,
      trackedHeads: ReadonlyMap<string, string> | null,
    ) {
      const checkoutHead = (yield* git.resolveCommit({
        cwd: checkout.worktreePath,
        revision: "HEAD",
      })).commitSha;
      // A merged pull request vouches for one commit only; a later one may be pushed but unmerged.
      const checkedHead =
        checkout.worktreePath === taskFolder.projectPath
          ? projectHead
          : trackedHeads?.get(checkout.worktreePath);
      if (checkedHead !== undefined)
        return checkoutHead === checkedHead ? null : "commit changed since check";
      const pushed = yield* git.execute({
        operation: "StorageCleanup.checkoutPushed",
        cwd: checkout.worktreePath,
        args: [
          "for-each-ref",
          "--count=1",
          "--format=%(refname)",
          "--contains",
          checkoutHead,
          "refs/remotes",
        ],
      });
      if (pushed.stdout.trim() !== "") return null;
      const merged = yield* git.execute({
        operation: "StorageCleanup.checkoutMerged",
        cwd: checkout.repositoryPath,
        args: ["merge-base", "--is-ancestor", checkoutHead, "HEAD"],
        allowNonZeroExit: true,
      });
      return merged.exitCode === 0 ? null : "has commits that are not merged or pushed";
    });

    const deletedRows = yield* sql<{ payload_json: string; workspaceRoot: string }>`
          SELECT t.payload_json, p.workspace_root AS "workspaceRoot"
          FROM orchestration_v2_projection_threads t
            INDEXED BY orchestration_v2_projection_threads_deleted_worktree_idx
          JOIN projection_projects p ON p.project_id = t.project_id
          WHERE t.deleted_at IS NOT NULL
            AND CASE WHEN json_valid(t.payload_json)
              THEN json_extract(t.payload_json, '$.worktreePath') END IS NOT NULL
        `.pipe(NodeSqliteClient.readOnly);
    const deletedThreads = (yield* Effect.forEach(deletedRows, (row) =>
      decodeCleanupThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, workspaceRoot: row.workspaceRoot })),
      ),
    )).filter((thread) => thread.worktreePath !== null && thread.branch !== null);
    const snapshot = yield* readThreads();
    const threadsById = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
    const liveKeys = snapshot.threads
      .filter((thread) => thread.worktreePath !== null)
      .map((thread) => path.resolve(thread.worktreePath!));
    // Threads may store one checkout through different symlinked spellings; compare real paths.
    // Resolved once per sweep, so vanished worktrees are not probed again for every candidate.
    const canonicalPaths = new Map<string, string | null>();
    const missingPaths = new Set<string>();
    const canonical = Effect.fnUntraced(function* (target: string) {
      if (isWslSharePath(target)) return target;
      const resolved = path.resolve(target);
      if (canonicalPaths.has(resolved)) return canonicalPaths.get(resolved) ?? null;
      const realPath = yield* realPathIfPresent(resolved);
      if (realPath === null) missingPaths.add(resolved);
      canonicalPaths.set(resolved, realPath);
      return realPath;
    });
    yield* Effect.forEach(
      new Set([...liveKeys, ...deletedThreads.map((thread) => path.resolve(thread.worktreePath!))]),
      canonical,
      { concurrency: 8, discard: true },
    );
    const refreshedDefaultRefs = new Map<string, Set<string>>();
    const defaultBranches = new Map<string, string | null>();
    const resolveDefaultBranch = Effect.fnUntraced(function* (
      repositoryCwd: string,
      remote: string,
    ) {
      const defaultBranchKey = `${repositoryCwd}\0${remote}`;
      let branch = defaultBranches.get(defaultBranchKey);
      if (branch !== undefined) return branch;
      branch = yield* git.resolveDefaultBranchName(repositoryCwd, remote);
      // Without a local HEAD ref, only the remote can identify its default;
      // a conventional name may be a feature branch.
      if (branch === null) {
        branch = yield* git
          .execute({
            operation: "StorageCleanup.resolveDefaultBranch",
            cwd: repositoryCwd,
            args: ["ls-remote", "--symref", "--", remote, "HEAD"],
            timeoutMs: 20_000,
          })
          .pipe(
            Effect.map(
              (result) => /^ref: refs\/heads\/(.+)\tHEAD\r?$/m.exec(result.stdout)?.[1] ?? null,
            ),
            Effect.orElseSucceed(() => null),
          );
      }
      defaultBranches.set(defaultBranchKey, branch);
      return branch;
    });
    const groups = Map.groupBy(
      snapshot.threads.filter((thread) => thread.worktreePath !== null),
      (thread) => path.resolve(thread.worktreePath!),
    );
    const deletedByPath = Map.groupBy(deletedThreads, (thread) =>
      path.resolve(thread.worktreePath!),
    );
    const candidates = [
      ...[...groups].map(
        ([worktreePath, group]) =>
          // A deleted thread still owns the worktree its remaining subagents share,
          // but only deletion cleanup acts on it; otherwise the live rules apply.
          deletedByPath
            .get(worktreePath)
            ?.find(
              (deleted) =>
                resolveWorktreeCleanup(serverSettings, deleted.projectId).worktreeOnDelete &&
                worktreeOwner([deleted, ...group]) === deleted,
            ) ??
          worktreeOwner(group) ??
          group[0]!,
      ),
      ...deletedThreads.filter((thread) => !groups.has(path.resolve(thread.worktreePath!))),
    ];
    // A cwd in a deleted folder cannot be resolved, so stored spellings are compared too.
    const occupiesKey = (
      worktreeKeys: ReadonlyArray<string>,
      targetKey: string,
      canonicalKey: string,
    ) => {
      for (const worktreeKey of worktreeKeys) {
        if (
          targetKey === worktreeKey ||
          canonicalKey === worktreeKey ||
          insideKey(worktreeKey, targetKey) ||
          insideKey(worktreeKey, canonicalKey)
        )
          return true;
      }
      return false;
    };
    // Deleted threads can share a checkout. Reuse only reasons to keep it, never permission to remove it.
    const dirtyWorktrees = new Map<string, string>();
    for (const thread of candidates) {
      const settings = resolveWorktreeCleanup(serverSettings, thread.projectId);
      if (!worktreeCleanupEnabled(settings)) continue;
      const worktreePath = path.resolve(thread.worktreePath!);
      const group = groups.get(worktreePath) ?? [];
      const activityAt = Math.max(...group.map(storageCleanupActivityAt));
      const deleted = "workspaceRoot" in thread;
      const settlementChain = deleted
        ? []
        : worktreeSettlementChain(thread, threadsById, now, serverSettings);
      const settledThread = settlementChain.at(-1);
      const members = deleted ? [thread, ...group] : group;
      const project = deleted
        ? { workspaceRoot: thread.workspaceRoot }
        : snapshot.projects.find((entry) => entry.id === thread.projectId);
      const entry: StorageCleanupReportEntry = {
        kind: "worktree",
        outcome: "kept",
        reason: "",
        path: worktreePath,
        projectPath: project?.workspaceRoot ?? null,
        threadId: thread.id,
        threadTitle: thread.title,
        bytes: null,
        files: null,
      };
      const keep = (reason: string) => {
        if (deleted && settings.worktreeOnDelete) kept.push(worktreePath);
        entries.push({ ...entry, reason: sentence(reason) });
      };
      // Reasons a provider session stop or finished deletion work can clear.
      const waitForStop = (reason: string) => {
        if (deleted && settings.worktreeOnDelete) waiting = true;
        return reason;
      };
      yield* Effect.gen(function* () {
        if (canonicalPaths.get(worktreePath) === null) return;
        if (!(yield* fs.exists(worktreePath))) return;
        const taskFolder = yield* taskFolders.find(worktreePath);
        // Terminals, sessions and project folders anywhere in a task folder protect all of it.
        const guardedPath = taskFolder?.root ?? worktreePath;
        if (missingPaths.has(path.resolve(guardedPath))) return;
        const guardedKeys = [
          ...new Set([
            pathKey(guardedPath),
            pathKey((yield* canonical(guardedPath)) ?? guardedPath),
          ]),
        ];
        if (deleted && !settings.worktreeOnDelete) return keep("no rules apply");
        // A key is resolved again on first use: its folder may since have become a link into this one.
        // Untraced, and reads the cache directly: it visits every thread for every folder on disk.
        const threadsElsewhereInFolder = Effect.fnUntraced(function* (keys: ReadonlyArray<string>) {
          let count = 0;
          for (const key of keys) {
            const targetKey = pathKey(key);
            if (targetKey === pathKey(worktreePath)) continue;
            const resolved = path.resolve(key);
            const latest = canonicalPaths.has(resolved)
              ? (canonicalPaths.get(resolved) ?? key)
              : ((yield* canonical(key)) ?? key);
            if (occupiesKey(guardedKeys, targetKey, pathKey(latest))) count++;
          }
          return count;
        });
        const elsewhere = yield* threadsElsewhereInFolder(liveKeys);

        if (elsewhere > 0 || (members.length > 1 && worktreeOwner(members) === undefined))
          return keep(`shared by ${members.length + elsewhere} threads`);
        if (project === undefined) return keep("project is unavailable");
        if (!group.every((member) => storageCleanupThreadIdle(member, now, serverSettings)))
          return keep(waitForStop("thread is running or has pending work"));
        if (thread.branch === null) return keep("thread has no branch");
        if (group.some((member) => member.branch !== thread.branch))
          return keep("a subagent thread's branch differs from this worktree's branch");
        if (hasTerminal(guardedPath)) return keep(waitForStop("open terminal"));
        if (members.some((member) => pendingSettleScripts.has(member.id)))
          return keep(waitForStop("settle script is queued"));
        if (
          [...group, ...settlementChain.slice(1)].some(
            (member) =>
              member.settledAt !== null &&
              now - Math.max(DateTime.toEpochMillis(member.updatedAt), activityAt) <
                SETTLE_SCRIPT_GRACE_MS,
          )
        )
          return keep(waitForStop("settled moments ago"));
        const old =
          !deleted &&
          settings.worktreeAfterDays !== null &&
          activityAt < now - settings.worktreeAfterDays * DAY_MS;
        const settledFor =
          settledThread?.settledAt == null
            ? null
            : now - Math.max(DateTime.toEpochMillis(settledThread.settledAt), activityAt);
        const settledDays = settledFor === null ? null : Math.floor(settledFor / DAY_MS);
        const settled =
          settledFor !== null &&
          settings.worktreeSettledAfterDays !== null &&
          settledFor >= settings.worktreeSettledAfterDays * DAY_MS;
        let eligible = deleted || old || settled;
        const unchangedApplies =
          settings.worktreeUnchanged && (settledThread !== undefined || thread.archivedAt !== null);
        let removalReason = deleted
          ? "thread was deleted"
          : old
            ? `inactive for ${formatDays(Math.floor((now - activityAt) / DAY_MS))}`
            : `settled for ${formatDays(settledDays)}`;
        const notDueReason =
          !deleted && settings.worktreeAfterDays !== null
            ? `inactive for ${Math.floor((now - activityAt) / DAY_MS)} of ${formatDays(settings.worktreeAfterDays)}`
            : settings.worktreeSettledAfterDays !== null
              ? settledFor === null
                ? "not settled"
                : `settled for ${settledDays} of ${formatDays(settings.worktreeSettledAfterDays)}`
              : settings.worktreeOnMerge
                ? "not merged"
                : unchangedApplies
                  ? "has commits beyond the default branch"
                  : settings.worktreeUnchanged
                    ? "not settled"
                    : "no rules apply";
        if (!eligible && !unchangedApplies && !settings.worktreeOnMerge) return keep(notDueReason);
        const pathReason = yield* worktreePathReason(worktreePath);
        if (pathReason !== null) return keep(pathReason);
        if (yield* containsProjectRoot(guardedPath, [project, ...snapshot.projects]))
          return keep("contains a project checkout");
        // Re-read this path's threads and sessions so new activity cancels removal; full per-worktree snapshots take seconds.
        const blockedSinceCheck = Effect.fnUntraced(function* () {
          const latestProjects = yield* projectStore.listShells();
          if (yield* containsProjectRoot(guardedPath, [project, ...latestProjects]))
            return "contains a project checkout";
          const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
          if (
            (yield* threadsElsewhereInFolder(
              bindings.map((entry) => path.resolve(entry.worktreePath)),
            )) > 0
          )
            return "shared worktree changed since check";
          const latest = bindings.filter(
            (entry) => path.resolve(entry.worktreePath) === worktreePath,
          );
          if (hasTerminal(guardedPath)) return waitForStop("open terminal");
          if (latest.some((binding) => pendingSettleScripts.has(binding.threadId)))
            return waitForStop("settle script is queued");
          if (deleted) {
            if (
              !resolveWorktreeCleanup(yield* settingsService.getSettings, thread.projectId)
                .worktreeOnDelete
            )
              return "thread or cleanup settings changed since check";
            // Durable deletion cleanup must succeed or be explicitly cancelled before removing its checkout.
            const pendingCleanup = yield* sql<{ status: string }>`
              SELECT status FROM orchestration_v2_effect_outbox
              WHERE thread_id = ${thread.id} AND status NOT IN ('succeeded', 'cancelled')
            `.pipe(NodeSqliteClient.readOnly);
            // Failed effects never retry, so only running work can finish and free the path.
            if (pendingCleanup.some((row) => row.status !== "failed"))
              return waitForStop("thread deletion is still pending");
            if (pendingCleanup.length > 0) return "thread deletion is still pending";
          }
          const latestShells = yield* Effect.forEach(latest, (entry) =>
            projections.getThreadShell(entry.threadId),
          );
          const latestGroup = latestShells.filter((shell) => shell !== null);
          const latestOwner = worktreeOwner(deleted ? [thread, ...latestGroup] : latestGroup);
          if (
            latestGroup.length !== group.length ||
            latestOwner?.id !== thread.id ||
            latestOwner?.branch !== thread.branch ||
            latestGroup.some((shell) => {
              const previous = group.find((member) => member.id === shell.id);
              return (
                previous === undefined ||
                shell.branch !== thread.branch ||
                !Equal.equals(shell.settledAt, previous.settledAt) ||
                (shell.settledAt !== null && !Equal.equals(shell.updatedAt, previous.updatedAt)) ||
                !storageCleanupThreadIdle(shell, now, serverSettings) ||
                path.resolve(shell.worktreePath!) !== worktreePath ||
                storageCleanupActivityAt(shell) !== storageCleanupActivityAt(previous)
              );
            })
          )
            return waitForStop("thread activity or shared worktree changed since check");
          if (settlementChain.length > 1) {
            const ancestors = yield* Effect.forEach(settlementChain.slice(1), (ancestor) =>
              projections.getThreadShell(ancestor.id),
            );
            const latestSettlement = worktreeSettlementChain(
              latestGroup.find((shell) => shell.id === thread.id)!,
              new Map(
                [...latestGroup, ...ancestors.filter((ancestor) => ancestor !== null)].map(
                  (ancestor) => [ancestor.id, ancestor],
                ),
              ),
              now,
              serverSettings,
            ).at(-1);
            if (
              latestSettlement?.id !== settledThread?.id ||
              !Equal.equals(latestSettlement?.settledAt, settledThread?.settledAt) ||
              !Equal.equals(latestSettlement?.updatedAt, settledThread?.updatedAt)
            )
              return "parent settlement changed since check";
          }
          // Sessions can outlive their run and can be shared across app threads.
          const sessionRows = yield* sql<{ payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_provider_sessions
            WHERE rowid IN (
              SELECT rowid FROM orchestration_v2_projection_provider_sessions
                INDEXED BY orchestration_v2_projection_provider_sessions_instance_status_idx
              WHERE status <> 'stopped'
            )
          `.pipe(NodeSqliteClient.readOnly);
          const sessions = yield* Effect.forEach(sessionRows, (row) =>
            decodeCleanupSession(row.payload_json),
          );
          // Ready persisted sessions may have released their runtime; only live sessions protect the path.
          for (const session of sessions) {
            const cwd = path.resolve(session.cwd);
            if (
              (pathKey(cwd) === pathKey(guardedPath) || inside(guardedPath, cwd)) &&
              (yield* providerSessions.isLive(session.id))
            )
              return waitForStop("provider session is still open");
          }
          return null;
        });
        const settingsChangedSinceCheck = Effect.gen(function* () {
          const currentSettings = yield* settingsService.getSettings;
          const current = resolveWorktreeCleanup(currentSettings, thread.projectId);
          return (
            currentSettings.autoResumeLimitedThreads !== serverSettings.autoResumeLimitedThreads ||
            currentSettings.snoozeLimitedThreads !== serverSettings.snoozeLimitedThreads ||
            Object.keys(settings).some(
              (key) =>
                current[key as keyof typeof settings] !== settings[key as keyof typeof settings],
            )
          );
        });
        const freedNames = new Set<string>();
        // A worktree that stays for its local changes still gives back what can be reinstalled.
        const keepAndFree = Effect.fnUntraced(function* (
          checkoutPath: string,
          reason: string,
          /** The commit that passed the rules. */
          checkedHead: string,
          /** As `branchChanged` takes them. */
          branch: string | null | undefined,
          mergedHead?: string,
        ) {
          const blocked = Effect.fnUntraced(function* () {
            if ((yield* worktreePathReason(checkoutPath)) !== null) return true;
            // A lock asks Git to leave the worktree alone, and removal honors it.
            const adminDir = yield* worktreeAdminDir(checkoutPath).pipe(Effect.option);
            if (Option.isSome(adminDir) && (yield* fs.exists(path.join(adminDir.value, "locked"))))
              return true;
            return (yield* blockedSinceCheck()) !== null || (yield* settingsChangedSinceCheck);
          });
          const freed = yield* Effect.gen(function* () {
            if (yield* blocked()) return null;
            const root = yield* fs.realPath(checkoutPath);
            const chosen = yield* measureRebuildable(root, settings, activityAt, trigger);
            const { folders } = chosen;
            if (folders.length === 0) return null;
            return yield* withWorkspaceLease(
              worktreePath,
              Effect.gen(function* () {
                // The walk takes time: a turn may have started, or a file may have entered Git.
                if (yield* blocked()) return null;
                if (yield* branchChanged(root, branch, mergedHead)) return "changed" as const;
                const head = yield* git.resolveCommit({ cwd: root, revision: "HEAD" });
                if (head.commitSha !== checkedHead) return null;
                const current = new Set((yield* rebuildableFolders(root, settings)).flat());
                if (!folders.every((folder) => current.has(folder))) return null;
                const whole = yield* Effect.filter(folders, (folder) =>
                  Effect.map(holdsCutDelete(folder), (cut) => !cut),
                );
                yield* removeWorktreeRebuildableFolders(root, folders).pipe(
                  // Once it starts deleting, a delete that fails still took the install.
                  Effect.tapError(() =>
                    Effect.map(Effect.filter(whole, holdsCutDelete), (cut) => {
                      for (const folder of cut) freedNames.add(path.basename(folder));
                    }),
                  ),
                );
                yield* Effect.logInfo("storage cleanup freed a kept worktree", {
                  threadId: thread.id,
                  folders: folders.length,
                });
                return chosen;
              }),
            );
          }).pipe(Effect.result);
          const keptEntry = { ...entry, path: checkoutPath, reason: sentence(reason) };
          if (freed._tag === "Failure") {
            entries.push({
              ...keptEntry,
              outcome: "failed",
              reason: `${keptEntry.reason}. ${cleanupFailureReason(freed.failure)}`,
            });
            yield* Effect.logWarning("storage cleanup could not free a kept worktree", {
              threadId: thread.id,
              error: freed.failure,
            });
            return;
          }
          if (freed.success === null) {
            entries.push(keptEntry);
            return;
          }
          if (freed.success === "changed") {
            entries.push({ ...keptEntry, reason: sentence("repository or branch changed") });
            return;
          }
          const names = new Set(freed.success.folders.map((folder) => path.basename(folder)));
          for (const name of names) freedNames.add(name);
          entries.push({
            ...keptEntry,
            reason: `${keptEntry.reason}. Deleted ${formatNames(names)} to free disk space`,
            ...(freed.success.bytes > 0 ? { bytesFreed: freed.success.bytes } : {}),
          });
        });
        const noteFreedInThread = Effect.suspend(() => {
          const shell = group.find((member) => member.id === thread.id);
          return shell === undefined || freedNames.size === 0
            ? Effect.void
            : noteFreed(shell, freedNames);
        });
        const removeTaskFolder = Effect.fnUntraced(function* (
          taskFolder: TaskFolder,
          projectHead: string | null,
          mergedHead?: string,
          trackedHeads: ReadonlyMap<string, string> | null = null,
        ) {
          const blocked = yield* blockedSinceCheck();
          if (blocked !== null) return keep(blocked);
          const bytes = yield* measureWorktree(taskFolder.root);
          const latestSettings = yield* settingsService.getSettings;
          if (
            latestSettings.autoResumeLimitedThreads !== serverSettings.autoResumeLimitedThreads ||
            latestSettings.snoozeLimitedThreads !== serverSettings.snoozeLimitedThreads ||
            !Equal.equals(resolveWorktreeCleanup(latestSettings, thread.projectId), settings)
          )
            return keep("settings changed since check");
          const checkoutBytes = new Map<string, number | null>();
          const adminDirs = new Map<string, string>();
          const freeableCheckouts = new Map<string, string>();
          const keptChanged: Array<Parameters<typeof keepAndFree>> = [];
          yield* withWorkspaceLease(
            worktreePath,
            Effect.gen(function* () {
              const removed = yield* taskFolders.remove({
                root: taskFolder.root,
                force: false,
                forget: deleted,
                resumeBranch: deleted ? undefined : thread.branch,
                projectCommands: "permitted",
                authorizedWorktreeBindings: group.map((member) => ({
                  threadId: member.id,
                  worktreePath,
                })),
                inspect: Effect.fnUntraced(
                  function* (checkout, phase) {
                    const nested = new Set(
                      taskFolder.repositories
                        .filter((other) => inside(checkout.worktreePath, other.worktreePath))
                        .map((other) =>
                          path
                            .relative(checkout.worktreePath, other.worktreePath)
                            .split(path.sep)
                            .join("/"),
                        ),
                    );
                    const changed = yield* branchChanged(
                      checkout.worktreePath,
                      undefined,
                      checkout.worktreePath === taskFolder.projectPath ? mergedHead : undefined,
                    );
                    if (changed) return { keep: "repository or branch changed", force: false };
                    // Its missing files would count as local changes and keep it forever.
                    const adminDir = Option.getOrNull(yield* linkedAdminDir(checkout.worktreePath));
                    if (adminDir !== null)
                      yield* undoStoppedRemoval(checkout.worktreePath, adminDir);
                    const gitlinks: Gitlink[] = [];
                    const keepReason = yield* localChangesReason(
                      checkout.worktreePath,
                      settings,
                      nested,
                      gitlinks,
                    );
                    if (keepReason !== null) {
                      // Unshipped commits mean the rule does not apply here, so its packages stay too.
                      const unshipped =
                        projectHead === null
                          ? null
                          : yield* unshippedReason(taskFolder, checkout, projectHead, trackedHeads);
                      if (unshipped === null)
                        freeableCheckouts.set(
                          checkout.worktreePath,
                          (yield* git.resolveCommit({
                            cwd: checkout.worktreePath,
                            revision: "HEAD",
                          })).commitSha,
                        );
                      return { keep: keepReason, force: false };
                    }
                    if (projectHead !== null) {
                      const unshipped = yield* unshippedReason(
                        taskFolder,
                        checkout,
                        projectHead,
                        trackedHeads,
                      );
                      if (unshipped !== null) return { keep: unshipped, force: false };
                    }
                    yield* worktreeAdminDir(checkout.worktreePath).pipe(
                      Effect.tap((adminDir) =>
                        Effect.sync(() => {
                          adminDirs.set(checkout.worktreePath, adminDir);
                        }),
                      ),
                      Effect.ignore,
                    );
                    checkoutBytes.set(
                      checkout.worktreePath,
                      yield* measureWorktree(
                        checkout.worktreePath,
                        phase === "teardown" ? nested : undefined,
                      ),
                    );
                    const afterMeasure = yield* settingsService.getSettings;
                    if (
                      afterMeasure.autoResumeLimitedThreads !==
                        serverSettings.autoResumeLimitedThreads ||
                      afterMeasure.snoozeLimitedThreads !== serverSettings.snoozeLimitedThreads ||
                      !Equal.equals(
                        resolveWorktreeCleanup(afterMeasure, thread.projectId),
                        settings,
                      )
                    )
                      return { keep: "settings changed since check", force: false };
                    const blocked = yield* blockedSinceCheck();
                    if (blocked !== null) return { keep: blocked, force: false };
                    const submodules = yield* submoduleRemoval(
                      checkout.worktreePath,
                      settings,
                      gitlinks,
                      phase === "teardown" ? nested : undefined,
                    );
                    if (submodules.reason !== null)
                      return { keep: submodules.reason, force: false };
                    const force =
                      submodules.force ||
                      (yield* nestedGitlinksOnly(checkout.worktreePath, nested));
                    return {
                      keep: force
                        ? yield* localChangesReason(checkout.worktreePath, settings, nested)
                        : null,
                      force,
                      allowUntracked: settings.worktreeKeepWhen === "tracked-changes",
                    };
                  },
                  (effect) =>
                    effect.pipe(
                      Effect.provideService(FileSystem.FileSystem, fs),
                      Effect.provideService(Path.Path, path),
                      Effect.orElseSucceed(() => ({
                        keep: "could not inspect repository",
                        force: false,
                      })),
                    ),
                ),
              });
              const rootKept = removed.kept.find(
                (repository) =>
                  repository.path === taskFolder.root || repository.path === worktreePath,
              );
              const rootFreeable = rootKept !== undefined && freeableCheckouts.has(rootKept.path);
              if (rootKept && !rootFreeable) {
                entries.push({
                  ...entry,
                  path: taskFolder.root,
                  reason: sentence(rootKept.reason),
                });
              } else if (rootKept === undefined && removed.kept.length > 0) {
                entries.push({
                  ...entry,
                  path: taskFolder.root,
                  reason: sentence("holds a repository that was kept"),
                });
              }
              if (removed.kept.length > 0 && deleted && settings.worktreeOnDelete)
                kept.push(worktreePath);
              for (const repository of removed.kept) {
                const checkedHead = freeableCheckouts.get(repository.path);
                if (checkedHead !== undefined) {
                  keptChanged.push([
                    repository.path,
                    repository.reason,
                    checkedHead,
                    undefined,
                    repository.path === taskFolder.projectPath ? mergedHead : undefined,
                  ]);
                  continue;
                }
                const adminDir = adminDirs.get(repository.path);
                if (adminDir !== undefined)
                  yield* noteLeftover(adminDir, { ...entry, path: repository.path });
                if (repository.path !== taskFolder.root && repository.path !== worktreePath)
                  entries.push({
                    ...entry,
                    path: repository.path,
                    reason: sentence(repository.reason),
                  });
              }
              for (const removedPath of removed.removed) {
                if (removedPath !== taskFolder.root && removedPath !== worktreePath)
                  entries.push({
                    ...entry,
                    path: removedPath,
                    outcome: "removed",
                    reason: sentence(removalReason),
                    bytes: checkoutBytes.get(removedPath) ?? null,
                  });
              }
              if (!rootKept && removed.kept.length === 0)
                entries.push({
                  ...entry,
                  path: taskFolder.root,
                  outcome: "removed",
                  reason: sentence(removalReason),
                  bytes,
                });
              yield* gitManager.invalidateStatus(project.workspaceRoot);
            }),
          );
          // After the lease: measuring packages takes time, and a starting turn waits on it.
          for (const checkout of keptChanged) yield* keepAndFree(...checkout);
          yield* noteFreedInThread;
        });
        if (taskFolder !== null && eligible) return yield* removeTaskFolder(taskFolder, null);
        // Moving a project breaks its worktrees' Git link, which would read as a changed branch.
        if (!eligible && !(yield* fs.exists(path.resolve(project.workspaceRoot))))
          return keep("project folder is missing");
        // The merge and unchanged rules read the thread's branch in the project checkout.
        if (taskFolder !== null && !taskFolder.projectIsWorktree) return keep(notDueReason);
        // Only the task folder's root was checked above; its checkout may already be gone.
        if (taskFolder !== null && !(yield* fs.exists(worktreePath))) return;
        const checkoutKey = `${thread.projectId}\0${thread.branch}\0${pathKey(worktreePath)}`;
        const dirtyReason = dirtyWorktrees.get(checkoutKey);
        if (dirtyReason !== undefined) return keep(dirtyReason);
        const changed = yield* branchChanged(worktreePath, thread.branch);
        if (changed === "unborn") return keep("branch ref is missing");
        const detached = changed === "detached" && !eligible && settings.worktreeOnMerge;
        const keepChanged = Effect.gen(function* () {
          if (!deleted) {
            yield* Effect.gen(function* () {
              const cwd = yield* fs.realPath(worktreePath);
              yield* reconcileBranch({ cwd, refName: yield* gitWorkflow.currentBranch(cwd) });
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to reconcile worktree branch", {
                  cwd: worktreePath,
                  cause,
                }),
              ),
            );
          }
          return keep("repository or branch changed");
        });
        if (changed && !detached) return yield* keepChanged;
        const keepNotDue = (reason: string) =>
          detached ? keepChanged : Effect.sync(() => keep(reason));
        const head = yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" });
        const owner = yield* git.execute({
          operation: "StorageCleanup.worktreeRepository",
          cwd: worktreePath,
          args: ["rev-parse", "--git-common-dir"],
        });
        const commonDir = path.resolve(worktreePath, owner.stdout.replace(/\r?\n$/, ""));
        const repositoryCwd =
          path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;
        let trackedHeads: ReadonlyMap<string, string> | null = null;
        if (!eligible) {
          const remotes = yield* git.execute({
            operation: "StorageCleanup.listRemotes",
            cwd: repositoryCwd,
            args: ["remote"],
          });
          const remote =
            remotes.stdout.trim() === ""
              ? null
              : yield* git.resolvePrimaryRemoteName(repositoryCwd);
          let branch: string | null | undefined;
          let defaultRef: string;
          // The project checkout has nothing of its own to ship and no pull request to wait for.
          let trackedPullRequests = false;
          if (remote === null) {
            if (!unchangedApplies)
              return yield* keepNotDue(
                settings.worktreeUnchanged
                  ? notDueReason
                  : "no remote is configured for merged-worktree cleanup",
              );
            const projectHead = yield* git.execute({
              operation: "StorageCleanup.resolveProjectBranch",
              cwd: repositoryCwd,
              args: ["symbolic-ref", "--quiet", "HEAD"],
              allowNonZeroExit: true,
            });
            if (projectHead.exitCode !== 0)
              return yield* keepNotDue("project branch is unavailable");
            defaultRef = trimAsciiWhitespace(projectHead.stdout);
            branch = defaultRef.slice("refs/heads/".length);
          } else {
            branch = yield* resolveDefaultBranch(repositoryCwd, remote);
            if (branch === null) return yield* keepNotDue("default branch is unavailable");
            defaultRef = `refs/remotes/${remote}/${branch}`;
            const refreshed = refreshedDefaultRefs.get(repositoryCwd) ?? new Set<string>();
            if (!refreshed.has(defaultRef)) {
              yield* git.fetchRemoteTrackingBranch({
                cwd: repositoryCwd,
                remoteName: remote,
                remoteBranch: branch,
              });
              refreshed.add(defaultRef);
              refreshedDefaultRefs.set(repositoryCwd, refreshed);
            }
          }
          const base = yield* git.resolveCommit({
            cwd: worktreePath,
            revision: defaultRef,
          });
          const ancestor = yield* git.execute({
            operation: "StorageCleanup.integratedBranch",
            cwd: worktreePath,
            args: ["merge-base", "--is-ancestor", head.commitSha, base.commitSha],
            allowNonZeroExit: true,
          });
          // A rebase or cherry-pick land rewrites SHAs; patch-equivalent commits still count.
          // Merge commits have no patch id, so `--cherry-pick` never drops them.
          const integrated =
            ancestor.exitCode === 0 ||
            (yield* git
              .execute({
                operation: "StorageCleanup.integratedPatches",
                cwd: worktreePath,
                args: [
                  "rev-list",
                  "--cherry-pick",
                  "--right-only",
                  `${base.commitSha}...${head.commitSha}`,
                ],
                allowNonZeroExit: true,
                appendTruncationMarker: true,
              })
              .pipe(
                Effect.map(
                  (result) =>
                    result.exitCode === 0 &&
                    !result.stdoutTruncated &&
                    trimAsciiWhitespace(result.stdout) === "",
                ),
              ));
          eligible = !detached && integrated && unchangedApplies;
          if (eligible)
            removalReason =
              remote === null
                ? "no commits beyond the project branch"
                : "no commits beyond the default branch";
          // A subagent's isolated branch ships through its parent's pull request or a direct
          // merge, never a pull request of its own, so a finished one counts once on the default.
          const subagentFinished =
            settings.worktreeOnMerge &&
            thread.lineage.relationshipToParent === "subagent" &&
            settledThread !== undefined;
          if (!eligible && !detached && integrated && remote !== null && subagentFinished) {
            eligible = true;
            removalReason = "work is on the default branch";
          }
          if (!eligible && remote === null)
            return yield* keepNotDue(
              integrated ? notDueReason : "has commits beyond the project branch",
            );
          if (detached && remote !== null) {
            // A review checkout sits on the pull request's head, under a branch name of its own.
            const pullRequest = yield* gitManager.commitPullRequest({
              cwd: worktreePath,
              commit: head.commitSha,
            });
            eligible = storageCleanupPullRequestMerged(pullRequest, {
              branch: pullRequest?.headRef ?? "",
              defaultBranch: branch,
              headSha: head.commitSha,
              integrated: false,
            });
            if (eligible) removalReason = "pull request was merged";
          } else if (!eligible && settings.worktreeOnMerge && thread.branch !== null) {
            const pullRequest = yield* gitManager.branchPullRequest(
              { cwd: worktreePath, branch: thread.branch },
              { refresh: true, retryFailure: trigger === "manual", includeHeadRepository: true },
            );
            const checkedOut =
              pullRequest?.state === "merged" &&
              pullRequest.headRef !== thread.branch &&
              (yield* gitManager.checkedOutPullRequest({
                cwd: worktreePath,
                branch: thread.branch,
                url: pullRequest.url,
              }));
            eligible = storageCleanupPullRequestMerged(pullRequest, {
              branch: thread.branch,
              defaultBranch: branch,
              headSha: head.commitSha,
              integrated,
              checkedOut,
            });
            if (eligible) removalReason = "pull request was merged";
            trackedPullRequests = !eligible && pullRequest === null && integrated;
          }
          // A task's pull request can be in a tracked repository while the project checkout has
          // no commits. Each tracked checkout with a pull request needs it merged at its HEAD.
          if (trackedPullRequests && thread.branch !== null && taskFolder !== null) {
            const merged = new Map<string, string>();
            let unmerged = false;
            for (const checkout of taskFolder.repositories) {
              if (!(yield* fs.exists(checkout.worktreePath))) continue;
              const checkoutRemotes = yield* git.execute({
                operation: "StorageCleanup.listRemotes",
                cwd: checkout.worktreePath,
                args: ["remote"],
              });
              if (checkoutRemotes.stdout.trim() === "") continue;
              unmerged = (yield* branchChanged(checkout.worktreePath, thread.branch)) !== false;
              if (unmerged) break;
              // Read before the lookup, so a commit made during it cannot pass as the merged one.
              const checkoutHead = (yield* git.resolveCommit({
                cwd: checkout.worktreePath,
                revision: "HEAD",
              })).commitSha;
              const pullRequest = yield* gitManager.branchPullRequest(
                { cwd: checkout.worktreePath, branch: thread.branch },
                { refresh: true, retryFailure: trigger === "manual", includeHeadRepository: true },
              );
              if (pullRequest === null) continue;
              const checkoutDefault =
                pullRequest.state === "merged"
                  ? yield* resolveDefaultBranch(
                      checkout.repositoryPath,
                      yield* git.resolvePrimaryRemoteName(checkout.repositoryPath),
                    )
                  : null;
              unmerged =
                checkoutDefault === null ||
                !storageCleanupPullRequestMerged(pullRequest, {
                  branch: thread.branch,
                  defaultBranch: checkoutDefault,
                  headSha: checkoutHead,
                  integrated: false,
                });
              if (unmerged) break;
              merged.set(checkout.worktreePath, checkoutHead);
            }
            if (!unmerged && merged.size > 0) {
              eligible = true;
              removalReason = "pull request was merged";
              trackedHeads = merged;
            }
          }
          // Squash and rebase merges leave a subagent's commits off the default branch, so
          // its work counts as shipped when a parent's merged pull request head contains it.
          if (!eligible && !detached && subagentFinished && remote !== null) {
            const seen = new Set<string>([thread.id]);
            let child: Pick<OrchestrationV2ThreadShell, "lineage"> = thread;
            while (!eligible && child.lineage.relationshipToParent === "subagent") {
              const parent = threadsById.get(child.lineage.parentThreadId!);
              if (parent === undefined || seen.has(parent.id)) break;
              seen.add(parent.id);
              child = parent;
              if (parent.branch === null || parent.branch === thread.branch) continue;
              const pullRequest = yield* gitManager.branchPullRequest(
                { cwd: worktreePath, branch: parent.branch },
                { refresh: true, retryFailure: trigger === "manual", includeHeadRepository: true },
              );
              const headSha = pullRequest?.headSha;
              if (
                pullRequest?.state !== "merged" ||
                pullRequest.baseRef !== branch ||
                typeof headSha !== "string" ||
                !/^[0-9a-f]{40,64}$/i.test(headSha)
              )
                continue;
              const shipped = yield* git.execute({
                operation: "StorageCleanup.shippedThroughParent",
                cwd: worktreePath,
                args: ["merge-base", "--is-ancestor", head.commitSha, headSha],
                allowNonZeroExit: true,
              });
              eligible = shipped.exitCode === 0;
              if (eligible) removalReason = "parent's pull request was merged";
            }
          }
        }
        if (!eligible) return yield* keepNotDue(notDueReason);
        const mergedHead = detached ? head.commitSha : undefined;
        if (taskFolder !== null)
          return yield* removeTaskFolder(taskFolder, head.commitSha, mergedHead, trackedHeads);
        // Its missing files would count as local changes and keep it forever.
        const stoppedAdminDir = Option.getOrNull(yield* linkedAdminDir(worktreePath));
        if (
          stoppedAdminDir !== null &&
          (yield* fs.exists(path.join(stoppedAdminDir, REMOVAL_MARK)))
        )
          yield* withWorkspaceLease(
            worktreePath,
            undoStoppedRemoval(worktreePath, stoppedAdminDir),
          );
        // A full status walks the whole checkout, so only a removable worktree pays for it.
        const changes = yield* localChangesReason(worktreePath, settings);
        if (changes !== null) {
          dirtyWorktrees.set(checkoutKey, changes);
          if (deleted && settings.worktreeOnDelete) kept.push(worktreePath);
          yield* keepAndFree(worktreePath, changes, head.commitSha, thread.branch, mergedHead);
          return yield* noteFreedInThread;
        }
        const blocked = yield* blockedSinceCheck();
        if (blocked !== null) return keep(blocked);
        const nestedReason = yield* nestedRepositoryReason(worktreePath);
        if (nestedReason !== null) return keep(nestedReason);
        const bytes = yield* measureWorktree(worktreePath);
        yield* withWorkspaceLease(
          worktreePath,
          Effect.gen(function* () {
            const blockedWhileMeasuring = yield* blockedSinceCheck();
            if (blockedWhileMeasuring !== null) return keep(blockedWhileMeasuring);
            if (yield* branchChanged(worktreePath, thread.branch, mergedHead))
              return keep("repository or branch changed since check");
            if (
              (yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" })).commitSha !==
              head.commitSha
            )
              return keep("commit changed since check");
            const gitlinks: Gitlink[] = [];
            const finalChanges = yield* localChangesReason(
              worktreePath,
              settings,
              undefined,
              gitlinks,
            );
            if (finalChanges !== null) return keep(finalChanges);
            const currentSettings = yield* settingsService.getSettings;
            const current = resolveWorktreeCleanup(currentSettings, thread.projectId);
            if (
              currentSettings.autoResumeLimitedThreads !==
                serverSettings.autoResumeLimitedThreads ||
              currentSettings.snoozeLimitedThreads !== serverSettings.snoozeLimitedThreads ||
              Object.keys(settings).some(
                (key) =>
                  current[key as keyof typeof settings] !== settings[key as keyof typeof settings],
              )
            )
              return keep("settings changed since check");
            const submodules = yield* submoduleRemoval(worktreePath, settings, gitlinks);
            if (submodules.reason !== null) return keep(submodules.reason);
            if (submodules.force) {
              const changes = yield* localChangesReason(worktreePath, settings);
              if (changes !== null) return keep(changes);
            }
            const adminDir = yield* worktreeAdminDir(worktreePath);
            const removal = removeLinkedWorktree({
              operation: "StorageCleanup.cleanupGit",
              cwd: repositoryCwd,
              worktreePath,
              // Git requires force for submodules; recursive checks above cannot make removal atomic.
              force: submodules.force,
              allowUntracked: settings.worktreeKeepWhen === "tracked-changes",
              execute: git.execute,
              run: cleanupGit,
            }).pipe(Effect.tapError(() => noteLeftover(adminDir, entry)));
            yield* deleted
              ? removal
              : git.removeKeepingHead({ path: worktreePath, branch: thread.branch }, removal);
            entries.push({ ...entry, outcome: "removed", reason: sentence(removalReason), bytes });
            yield* gitManager.invalidateStatus(project.workspaceRoot);
            if (repositoryCwd !== path.resolve(project.workspaceRoot)) {
              yield* gitManager.invalidateStatus(repositoryCwd);
            }
            // Preserve branch/path so ProviderTurnStartService can recreate the checkout on resume.
            yield* Effect.logInfo("storage cleanup removed worktree", { threadId: thread.id });
          }),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            entries.push({
              ...entry,
              outcome: "failed",
              reason: cleanupFailureReason(error),
            });
            if (deleted && settings.worktreeOnDelete) kept.push(worktreePath);
            yield* Effect.logWarning("storage cleanup failed for worktree", {
              threadId: thread.id,
              error,
            });
          }),
        ),
      );
    }
    yield* reportOrphanWorktrees(
      roots,
      yield* projectStore.list({ includeDeleted: true }),
      entries,
      scratchRoot,
      trigger,
    );
    return { waiting, kept };
  });

  const CHECKPOINT_ROW_BATCH_SIZE = 50;
  type Owner = { threadId: ThreadId; parentThreadId: ThreadId | null };
  // Re-import takes the same thread lock. Follow-up commands lock parents before children.
  const withOwnerLocks = <A, E, R>(owners: Owner[], effect: Effect.Effect<A, E, R>) => {
    const pending = new Map(owners.map((owner) => [owner.threadId, owner]));
    const ordered: ThreadId[] = [];
    for (const id of [...pending.keys()].sort()) {
      const chain: ThreadId[] = [];
      let owner = pending.get(id);
      while (owner) {
        pending.delete(owner.threadId);
        chain.push(owner.threadId);
        owner = owner.parentThreadId === null ? undefined : pending.get(owner.parentThreadId);
      }
      ordered.push(...chain.reverse());
    }
    return ordered.reduceRight((locked, id) => threadCommands.withLock(id, locked), effect);
  };

  const deleteCheckpointRows = Effect.fn("StorageCleanup.deleteCheckpointRows")(function* (
    cleaned: string[],
  ) {
    for (let start = 0; start < cleaned.length; start += CHECKPOINT_ROW_BATCH_SIZE) {
      const batch = cleaned.slice(start, start + CHECKPOINT_ROW_BATCH_SIZE);
      const stillDeleted = (table: string) => sql`EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads t
        WHERE t.thread_id = ${sql(table)}.thread_id AND t.deleted_at IS NOT NULL
      )`;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM orchestration_v2_projection_checkpoints
            WHERE ${sql.in("scope_id", batch)}
              AND ${stillDeleted("orchestration_v2_projection_checkpoints")}
          `;
          yield* sql`
            DELETE FROM orchestration_v2_projection_checkpoint_scopes
            WHERE ${sql.in("scope_id", batch)}
              AND ${stillDeleted("orchestration_v2_projection_checkpoint_scopes")}
          `;
        }),
      );
      yield* Effect.yieldNow;
    }
  });

  const cleanCheckpointRefs = Effect.fn("StorageCleanup.cleanCheckpointRefs")(function* () {
    // Forks display their source history even after its thread is deleted. Keep
    // that ancestry, including deleted intermediate forks and archived children.
    const candidates = sql<{
      threadId: ThreadId;
      parentThreadId: ThreadId | null;
      deletedAt: string;
      worktreePath: string | null;
      workspaceRoot: string | null;
      scopeId: string | null;
      cwd: string | null;
      repositoryScope: number | null;
    }>`
      WITH RECURSIVE retained_checkpoint_threads(thread_id) AS MATERIALIZED (
        -- Only deleted threads are cleaned, so seed from what live run forks show.
        SELECT CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.forkedFrom.threadId') END
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json)
            THEN json_extract(payload_json, '$.forkedFrom.type') END) = 'run'
        UNION
        SELECT CASE WHEN json_valid(t.payload_json)
          THEN CASE WHEN json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
            THEN json_extract(t.payload_json, '$.forkedFrom.threadId') END
          -- A damaged fork row no longer names its source, but the transfer that made the fork does.
          ELSE (
            SELECT transfer.source_thread_id
            FROM orchestration_v2_projection_context_transfers AS transfer
            WHERE transfer.type = 'fork' AND transfer.target_thread_id = t.thread_id
          ) END
        FROM orchestration_v2_projection_threads t
        JOIN retained_checkpoint_threads retained ON retained.thread_id = t.thread_id
      )
      SELECT t.thread_id AS "threadId", t.deleted_at AS "deletedAt",
        json_extract(t.payload_json, '$.lineage.parentThreadId') AS "parentThreadId",
        json_extract(t.payload_json, '$.worktreePath') AS "worktreePath",
        p.workspace_root AS "workspaceRoot", s.scope_id AS "scopeId",
        json_extract(s.payload_json, '$.cwd') AS cwd,
        json_type(s.payload_json, '$.repositoryPath') = 'text' AS "repositoryScope"
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_checkpoint_scopes s
        ON s.thread_id = t.thread_id AND json_valid(s.payload_json)
      WHERE t.deleted_at IS NOT NULL
        -- One unreadable row must not fail the sweep for every other deleted thread.
        AND json_valid(t.payload_json)
        AND t.thread_id NOT IN (
          SELECT thread_id FROM retained_checkpoint_threads WHERE thread_id IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox e
          WHERE e.thread_id = t.thread_id AND e.status IN ('pending', 'running')
        )
    `.pipe(NodeSqliteClient.readOnly);
    const rows = yield* candidates;
    const deletedAt = new Map(rows.map((row) => [row.threadId, row.deletedAt]));
    const stillEligible = candidates.pipe(
      Effect.map((current) => {
        const ids = new Set<ThreadId>();
        for (const row of current) {
          if (deletedAt.get(row.threadId) === row.deletedAt) ids.add(row.threadId);
        }
        return ids;
      }),
    );
    const targets = new Map<string, Set<string>>();
    // A scope's rows are the only record of its ref prefix, so they go only once a complete
    // listing of the repository holding its refs has been cleaned. Git answers from an enclosing
    // repository when a nested one is gone, so that repository must be the checkout rooted at
    // the scope's cwd or, for a thread worktree that no longer exists, at the project's.
    const ownerByPrefix = new Map<string, Owner>();
    const ownerByScope = new Map<string, Owner>();
    const scopeIdByPrefix = new Map<string, string>();
    const checkouts = new Map<string, Array<{ scopeId: string; removedWorktree: string | null }>>();
    const cleanedScopeIds = new Set<string>();
    for (const row of rows) {
      const prefixes = [`refs/t3/checkpoints/${Base64Url.encode(row.threadId)}/turn/`];
      if (row.scopeId !== null) {
        prefixes.push(
          (yield* checkpointRefForScopeOrdinal({
            scopeId: CheckpointScopeId.make(row.scopeId),
            ordinalWithinScope: 0,
          })).slice(0, -1),
        );
        scopeIdByPrefix.set(prefixes[1]!, row.scopeId);
        ownerByScope.set(row.scopeId, row);
        if (row.cwd !== null && !isWslSharePath(row.cwd)) {
          const scopeCwd = path.resolve(row.cwd);
          const own = checkouts.get(scopeCwd) ?? [];
          own.push({ scopeId: row.scopeId, removedWorktree: null });
          checkouts.set(scopeCwd, own);
          if (
            !row.repositoryScope &&
            row.worktreePath !== null &&
            row.workspaceRoot !== null &&
            !isWslSharePath(row.workspaceRoot) &&
            path.resolve(row.worktreePath) === scopeCwd
          ) {
            const root = path.resolve(row.workspaceRoot);
            const shared = checkouts.get(root) ?? [];
            shared.push({ scopeId: row.scopeId, removedWorktree: scopeCwd });
            checkouts.set(root, shared);
          }
        }
      }
      for (const prefix of prefixes) ownerByPrefix.set(prefix, row);
      // A worktree may already be gone; its refs live in the shared repository.
      for (const cwd of [row.cwd, row.worktreePath, row.workspaceRoot]) {
        if (cwd === null || isWslSharePath(cwd)) continue;
        const key = path.resolve(cwd);
        const owned = targets.get(key) ?? new Set<string>();
        for (const prefix of prefixes) owned.add(prefix);
        targets.set(key, owned);
      }
    }
    const repositories = new Map<
      string,
      { cwd: string; prefixes: Set<string>; scopeIds: Set<string> }
    >();
    for (const [cwd, prefixes] of targets) {
      yield* Effect.gen(function* () {
        if (!(yield* fs.exists(cwd))) return;
        const result = yield* git.execute({
          operation: "StorageCleanup.checkpointRepository",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          allowNonZeroExit: true,
        });
        if (result.exitCode !== 0 || result.stdoutTruncated) return;
        const commonDir = yield* fs.realPath(result.stdout.replace(/\r?\n$/, ""));
        const repository = repositories.get(commonDir) ?? {
          cwd,
          prefixes: new Set<string>(),
          scopeIds: new Set<string>(),
        };
        for (const prefix of prefixes) repository.prefixes.add(prefix);
        repositories.set(commonDir, repository);
        const scopes = checkouts.get(cwd);
        if (scopes === undefined) return;
        const root = yield* git.execute({
          operation: "StorageCleanup.checkpointCheckoutRoot",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--show-toplevel"],
          allowNonZeroExit: true,
        });
        if (root.exitCode !== 0 || root.stdoutTruncated) return;
        if ((yield* fs.realPath(root.stdout.replace(/\r?\n$/, ""))) !== (yield* fs.realPath(cwd)))
          return;
        for (const { scopeId, removedWorktree } of scopes) {
          if (removedWorktree === null || !(yield* fs.exists(removedWorktree)))
            repository.scopeIds.add(scopeId);
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("checkpoint repository inspection failed", { cause }),
        ),
      );
    }
    for (const [commonDir, { cwd, prefixes, scopeIds }] of repositories) {
      // Small sets of deleted scopes need not enumerate active threads' refs.
      // For large sets, retain the single broad query rather than spawning
      // multiple Git processes or building an unbounded command line.
      const patterns =
        prefixes.size <= 64
          ? [...prefixes].map((prefix) => prefix.slice(0, -1))
          : ["refs/t3/checkpoints/", "refs/t3/orchestration-v2/checkpoints/"];
      // Live threads' refs can outgrow any output cap, so keep only owned refs as lines arrive.
      const ownedRefs: string[] = [];
      const result = yield* git
        .execute({
          operation: "StorageCleanup.listCheckpointRefs",
          cwd,
          args: ["for-each-ref", "--format=%(refname)", ...patterns],
          appendTruncationMarker: true,
          keepLineCallbacksAfterTruncation: true,
          progress: {
            onStdoutLine: (ref) => {
              if (prefixes.has(ref.slice(0, ref.lastIndexOf("/") + 1))) ownedRefs.push(ref);
              return Effect.void;
            },
          },
        })
        .pipe(
          Effect.catch((cause) => Effect.logWarning("checkpoint ref cleanup failed", { cause })),
        );
      if (!result) continue;
      const owners = [...prefixes].map((prefix) => ownerByPrefix.get(prefix)!);
      yield* Effect.gen(function* () {
        const current = yield* stillEligible;
        for (const prefix of prefixes) {
          if (!current.has(ownerByPrefix.get(prefix)!.threadId)) prefixes.delete(prefix);
        }
        yield* CheckpointCaptureIndex.removeForScopes(fs, path, commonDir, prefixes);
        const refs = ownedRefs.filter((ref) => {
          const ordinalStart = ref.lastIndexOf("/") + 1;
          return (
            prefixes.has(ref.slice(0, ordinalStart)) &&
            (/^(0|[1-9]\d*)$/.test(ref.slice(ordinalStart)) ||
              (scopeIdByPrefix.has(ref.slice(0, ordinalStart)) &&
                /^[1-9]\d*-(?:refused-)?start$/.test(ref.slice(ordinalStart))))
          );
        });
        if (refs.length > 0) {
          yield* git.execute({
            operation: "StorageCleanup.deleteCheckpointRefs",
            cwd,
            args: ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "-z", "--stdin"],
            stdin: refs.map((ref) => `delete ${ref}\0\0`).join(""),
          });
          yield* Effect.logInfo("storage cleanup removed checkpoint refs", {
            refCount: refs.length,
          });
        }
        for (const scopeId of scopeIds) {
          if (current.has(ownerByScope.get(scopeId)!.threadId)) cleanedScopeIds.add(scopeId);
        }
        // Refs found here prove this repository held the scope, wherever its cwd sat in it.
        for (const ref of refs) {
          const scopeId = scopeIdByPrefix.get(ref.slice(0, ref.lastIndexOf("/") + 1));
          if (scopeId !== undefined) cleanedScopeIds.add(scopeId);
        }
      }).pipe(
        (effect) => withOwnerLocks(owners, effect),
        Effect.catch((cause) => Effect.logWarning("checkpoint ref cleanup failed", { cause })),
      );
    }
    if (cleanedScopeIds.size === 0) return;
    const scopes = [...cleanedScopeIds];
    yield* withOwnerLocks(
      scopes.map((scope) => ownerByScope.get(scope)!),
      Effect.flatMap(stillEligible, (current) =>
        deleteCheckpointRows(
          scopes.filter((scope) => current.has(ownerByScope.get(scope)!.threadId)),
        ),
      ),
    );
  });

  // A deleted thread's base provider log is never rotated, so only its tombstone marks it as expired.
  const deletedThreadProviderLogs = Effect.fn("StorageCleanup.deletedThreadProviderLogs")(
    function* (logsRoot: string) {
      const rows = yield* sql<Owner & { deleted: number }>`
        SELECT thread_id AS "threadId", 0 AS deleted, NULL AS "parentThreadId"
        FROM orchestration_v2_projection_threads
          INDEXED BY orchestration_v2_projection_threads_project_settled_idx
        WHERE deleted_at IS NULL
        UNION ALL
        SELECT thread_id, 1, CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.lineage.parentThreadId') END
        FROM orchestration_v2_projection_threads
          INDEXED BY orchestration_v2_projection_threads_deleted_idx
        WHERE deleted_at IS NOT NULL
      `.pipe(NodeSqliteClient.readOnly);
      const relative = (threadId: string) =>
        path.relative(logsRoot, providerThreadLogPath(config.providerEventLogPath, threadId));
      // Thread ids that normalize to the same file name keep it while any of them is live.
      const live = new Set(rows.filter((row) => !row.deleted).map((row) => relative(row.threadId)));
      return Map.groupBy(
        rows.filter((row) => row.deleted && !live.has(relative(row.threadId))),
        (row) => relative(row.threadId),
      );
    },
  );

  const cleanFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (
    root: string,
    days: number | null,
    now: number,
    rotatedLogs: boolean,
    removed: { files: number; bytes: number },
  ) {
    if (days === null || !(yield* fs.exists(root))) return removed;
    const deletedThreadLogs = rotatedLogs ? yield* deletedThreadProviderLogs(root) : undefined;
    const expiredLogs: string[] = [];
    const logOwners = new Map<ThreadId, Owner>();
    // A symlinked parent (a linked T3 home) is fine; a symlinked folder is not.
    const realRoot = yield* fs.realPath(root);
    const realParent = yield* fs.realPath(path.dirname(root));
    if (realRoot !== path.join(realParent, path.basename(root))) return removed;
    const expired = (stat: FileSystem.File.Info) =>
      Option.exists(stat.mtime, (modified) => modified.getTime() < now - days * DAY_MS);
    const remove = Effect.fn("StorageCleanup.removeFile")(function* (
      target: string,
      stat: FileSystem.File.Info,
    ) {
      const current = (yield* settingsService.getSettings).storageCleanup;
      if ((rotatedLogs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days)
        return false;
      yield* fs.remove(target);
      removed.files++;
      removed.bytes += reclaimableFileBytes(stat);
      return true;
    });
    const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
      directory: string,
    ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
      for (const { name, type } of yield* fs.readDirectoryEntries(directory)) {
        const target = path.join(directory, name);
        if (!inside(realRoot, target)) continue;
        const owners = deletedThreadLogs?.get(path.relative(realRoot, target));
        const eligibleFile =
          !rotatedLogs || /\.(?:log|ndjson)\.\d+$/.test(name) || owners !== undefined;
        if (type === "SymbolicLink" || (type === "File" && !eligibleFile)) continue;
        const stat = yield* fs.lstat(target);
        if (stat.type === "SymbolicLink") continue;
        if ((yield* fs.realPath(target)) !== target) continue;
        if (stat.type === "Directory" && rotatedLogs) {
          yield* visit(target);
        } else if (stat.type === "File" && eligibleFile && expired(stat)) {
          if (owners) {
            expiredLogs.push(target);
            for (const owner of owners) logOwners.set(owner.threadId, owner);
          } else if (!(yield* remove(target, stat))) return;
        }
      }
    });
    yield* visit(realRoot);
    if (expiredLogs.length > 0) {
      yield* withOwnerLocks(
        [...logOwners.values()],
        Effect.gen(function* () {
          const current = yield* deletedThreadProviderLogs(root);
          for (const target of expiredLogs) {
            // Leave newly colliding owners for the next sweep unless we locked them all.
            const owners = current.get(path.relative(realRoot, target));
            if (!owners?.every((owner) => logOwners.has(owner.threadId))) continue;
            const stat = yield* fs
              .lstat(target)
              .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
            if (stat?.type !== "File" || !expired(stat)) continue;
            const real = yield* fs
              .realPath(target)
              .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
            if (real === target && !(yield* remove(target, stat))) return;
          }
        }),
      );
    }
    return removed;
  });

  const reportRef = yield* SubscriptionRef.make<StorageCleanupReport | null>(null);
  // Only deleted threads' worktrees wait on session stops: any stop while one waits, or a stop inside one kept for another reason.
  // A deletion stays pending until a sweep that started after it finishes.
  let deletedWorktreeWaits = true;
  let keptDeletedWorktrees: ReadonlyArray<string> = [];
  let deletions = 0;
  let sweptDeletions = 0;
  const sweep = Effect.fn("StorageCleanup.sweep")(function* (
    trigger: StorageCleanupReport["trigger"],
  ) {
    const deletionsAtStart = deletions;
    const now = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const entries: StorageCleanupReportEntry[] = [];
    yield* cleanCheckpointRefs().pipe(
      Effect.catch((cause) => Effect.logWarning("checkpoint ref cleanup failed", { cause })),
    );
    yield* retryLeftovers(entries).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          entries.push({
            kind: "worktree",
            outcome: "failed",
            reason: `Could not read the record of leftover git metadata: ${cleanupFailureReason(error)}`,
            path: leftoversPath,
            projectPath: null,
            threadId: null,
            threadTitle: null,
            bytes: null,
            files: null,
          });
          yield* Effect.logWarning("storage cleanup could not read leftover git metadata", {
            error,
          });
        }),
      ),
    );
    const deletedWorktrees = yield* cleanWorktrees(serverSettings, now, entries, trigger).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          entries.push({
            kind: "worktree",
            outcome: "failed",
            reason: cleanupFailureReason(error),
            path: null,
            projectPath: null,
            threadId: null,
            threadTitle: null,
            bytes: null,
            files: null,
          });
          yield* Effect.logWarning("worktree cleanup failed", { error });
          return { waiting: true, kept: [] };
        }),
      ),
    );
    deletedWorktreeWaits = deletedWorktrees.waiting;
    keptDeletedWorktrees = deletedWorktrees.kept;
    sweptDeletions = deletionsAtStart;
    for (const category of [
      {
        kind: "browser-artifacts" as const,
        root: config.browserArtifactsDir,
        days: settings.browserArtifactsAfterDays,
        label: "browser artifacts",
        singularLabel: "browser artifact",
      },
      {
        kind: "logs" as const,
        root: config.logsDir,
        days: settings.logsAfterDays,
        label: "rotated logs",
        singularLabel: "rotated log",
      },
    ]) {
      if (category.days === null) continue;
      const removed = { files: 0, bytes: 0 };
      yield* cleanFiles(category.root, category.days, now, category.kind === "logs", removed).pipe(
        Effect.map(({ files, bytes }) =>
          entries.push({
            kind: category.kind,
            outcome: files > 0 ? "removed" : "kept",
            reason:
              files === 0
                ? "No expired files"
                : `Removed ${files} ${files === 1 ? category.singularLabel : category.label}`,
            path: null,
            projectPath: null,
            threadId: null,
            threadTitle: null,
            bytes: files > 0 ? bytes : null,
            files: files > 0 ? files : null,
          }),
        ),
        Effect.catch((error) =>
          Effect.gen(function* () {
            entries.push({
              kind: category.kind,
              outcome: "failed",
              reason: cleanupFailureReason(error),
              path: null,
              projectPath: null,
              threadId: null,
              threadTitle: null,
              bytes: removed.files > 0 ? removed.bytes : null,
              files: removed.files > 0 ? removed.files : null,
            });
            yield* Effect.logWarning("storage file cleanup failed", { kind: category.kind, error });
          }),
        ),
      );
    }
    const counts = { removed: 0, kept: 0, failed: 0 };
    let bytesFreed = 0;
    for (const entry of entries) {
      counts[entry.outcome]++;
      bytesFreed += entry.bytesFreed ?? (entry.outcome === "kept" ? 0 : (entry.bytes ?? 0));
    }
    const priority = (entry: StorageCleanupReportEntry) =>
      entry.outcome === "failed"
        ? 0
        : entry.outcome === "removed" || entry.bytesFreed !== undefined
          ? 1
          : entry.kind === "worktree" && entry.threadId === null
            ? 2
            : 3;
    const latestReport: StorageCleanupReport = {
      trigger,
      startedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      entries: entries.sort((a, b) => priority(a) - priority(b)).slice(0, REPORT_ENTRY_LIMIT),
      counts,
      bytesFreed,
      omittedCount: Math.max(0, entries.length - REPORT_ENTRY_LIMIT),
    };
    yield* SubscriptionRef.set(reportRef, latestReport);
    return latestReport;
  });
  const automaticSweepQueued = yield* Ref.make(false);
  const worker = yield* makeDrainableWorker(
    (completion: Deferred.Deferred<StorageCleanupReport, ServerSettingsError> | undefined) =>
      (completion === undefined ? Ref.set(automaticSweepQueued, false) : Effect.void).pipe(
        Effect.andThen(sweep(completion === undefined ? "automatic" : "manual")),
        Effect.exit,
        Effect.flatMap((exit) =>
          completion === undefined
            ? exit.pipe(
                Effect.asVoid,
                Effect.catchCause((cause) =>
                  Effect.logWarning("storage cleanup failed", { cause }),
                ),
              )
            : Deferred.done(completion, exit).pipe(Effect.asVoid),
        ),
      ),
  );
  const requestSweep = Ref.getAndSet(automaticSweepQueued, true).pipe(
    Effect.flatMap((queued) => (queued ? Effect.void : worker.enqueue(undefined))),
  );
  const runNow = Effect.gen(function* () {
    const completion = yield* Deferred.make<StorageCleanupReport, ServerSettingsError>();
    yield* worker.enqueue(completion);
    return yield* Deferred.await(completion);
  });

  const start = Effect.fn("StorageCleanup.start")(function* () {
    const unsubscribe = yield* terminals.subscribeMetadata((event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") {
          liveTerminals.clear();
          for (const terminal of event.terminals) noteTerminal(terminal);
        } else if (event.type === "upsert") {
          noteTerminal(event.terminal);
        } else {
          const threadTerminals = liveTerminals.get(event.threadId);
          threadTerminals?.delete(event.terminalId);
          if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
        }
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const changes = yield* settingsService.subscribeChanges;
    const events = engine.streamReactorEvents("lifecycle");
    let lastSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      requestSweep.pipe(
        Effect.andThen(worker.drain),
        Effect.repeat(Schedule.spaced("1 hour")),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        if (
          Equal.equals(settings.storageCleanup, lastSettings.storageCleanup) &&
          Equal.equals(settings.worktreeCleanup, lastSettings.worktreeCleanup) &&
          sameProjectWorktreePolicies(settings, lastSettings)
        )
          return Effect.void;
        lastSettings = settings;
        return requestSweep;
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        if (event.type === "thread.deleted") deletions++;
        else if (
          event.type !== "provider-session.updated" ||
          (event.payload.status !== "stopped" && event.payload.status !== "error")
        )
          return Effect.void;
        else if (!deletedWorktreeWaits && deletions === sweptDeletions) {
          const cwd = pathKey(event.payload.cwd);
          if (
            !keptDeletedWorktrees.some(
              (worktreePath) => pathKey(worktreePath) === cwd || inside(worktreePath, cwd),
            )
          )
            return Effect.void;
        }
        if (!anyWorktreePolicy(lastSettings, (rules) => rules.worktreeOnDelete)) return Effect.void;
        return event.type === "provider-session.updated" && event.payload.status === "error"
          ? providerSessions
              .isLive(event.payload.id)
              .pipe(Effect.flatMap((live) => (live ? Effect.void : requestSweep)))
          : requestSweep;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  yield* start();
  return StorageCleanup.of({
    runNow,
    latestReport: SubscriptionRef.get(reportRef),
    reports: SubscriptionRef.changes(reportRef),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(StorageCleanup, make);
