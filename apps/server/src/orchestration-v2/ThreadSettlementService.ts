import {
  backgroundWorkHoldsCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveProjectScripts, settleProjectScript } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import {
  CommandId,
  isOrchestrationV2WorkActive,
  type RunId,
  type ThreadId,
  type ThreadPullRequestSnapshot,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitManager from "../git/GitManager.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makeForegroundWorkTracker } from "./foregroundWork.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  legacyThreadPullRequestKey,
  resolveThreadPullRequestChains,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
} from "../sourceControl/threadPullRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

type SettlementPullRequest = Pick<ThreadPullRequestSnapshot, "state" | "closedAt" | "mergedAt"> & {
  readonly explicitlyLinkedKey?: string;
};

const DAY_MS = 24 * 60 * 60 * 1_000;
const SETTLE_SCRIPT_SLOT_TIMEOUT = "5 minutes";

function toMillis(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function latestMillis(values: ReadonlyArray<number | null>): number | null {
  let latest: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

function pullRequestMatchesProject(
  pullRequest: GitManager.GitBranchPullRequest,
  project: {
    readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
  },
): boolean {
  return (
    pullRequest.repositoryKey !== null &&
    project.repositoryIdentity != null &&
    sourceControlDefinitions.canonicalRepositoryKey(pullRequest.repositoryKey) ===
      sourceControlDefinitions.canonicalRepositoryKey(project.repositoryIdentity.canonicalKey)
  );
}

function branchPullRequestKey(pullRequest: GitManager.GitBranchPullRequest): string | null {
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(pullRequest.url)?.link;
  if (parsed !== undefined && parsed.number === pullRequest.number) {
    return threadPullRequestKeyOf(parsed);
  }
  const separator = pullRequest.repositoryKey?.indexOf("/") ?? -1;
  if (pullRequest.repositoryKey == null || separator <= 0) return null;
  return threadPullRequestKeyOf({
    host: pullRequest.repositoryKey.slice(0, separator),
    repository: pullRequest.repositoryKey.slice(separator + 1),
    number: pullRequest.number,
  });
}

function branchSettlementResult(
  pullRequest: GitManager.GitBranchPullRequest | null,
  explicitlyLinked: ReadonlySet<string>,
): SettlementPullRequest | null {
  if (pullRequest === null || pullRequest.state === "open") return pullRequest;
  const key = branchPullRequestKey(pullRequest);
  if (key === null || !explicitlyLinked.has(key)) return pullRequest;
  return { ...pullRequest, explicitlyLinkedKey: key };
}

type SettlementPullRequestLink = NonNullable<
  ProjectionStore.ProjectionSettlementCandidate["pullRequests"]
>[number];

function terminalTimeMs(value: string | null | undefined): number {
  if (value == null) return Number.NEGATIVE_INFINITY;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
}

/** When the linked pull request merged or closed, or -Infinity if it has not. */
function linkTerminalAtMs({ snapshot }: SettlementPullRequestLink): number {
  return terminalTimeMs(snapshot?.state === "merged" ? snapshot.mergedAt : snapshot?.closedAt);
}

/** Exclude links added after merge or close; they record completed work rather than outcomes this thread awaits. */
function settlementPullRequestLinks(
  links: ReadonlyArray<SettlementPullRequestLink>,
): ReadonlyArray<SettlementPullRequestLink> {
  return visibleThreadPullRequests(links).filter((link) => {
    if (link.snapshot === null || link.snapshot.state === "open") return true;
    const linkedAtMs = Date.parse(link.linkedAt);
    return Number.isNaN(linkedAtMs) || linkTerminalAtMs(link) >= linkedAtMs;
  });
}

function threadOwnsPullRequest(
  thread: ProjectionStore.ProjectionSettlementCandidate,
  branchLink?: SettlementPullRequestLink,
) {
  const branch = thread.branchPullRequest && legacyThreadPullRequestKey(thread.branchPullRequest);
  return (link: SettlementPullRequestLink) =>
    link === branchLink ||
    link.source === "created" ||
    link.source === "manual" ||
    link.reviewTarget === true ||
    (branch != null && threadPullRequestKeysEqual(link, branch));
}

function latestOwnedPullRequest(
  thread: ProjectionStore.ProjectionSettlementCandidate,
  links: ReadonlyArray<SettlementPullRequestLink>,
  branchLink: SettlementPullRequestLink | undefined,
) {
  const owns = threadOwnsPullRequest(thread, branchLink);
  if (!links.some(owns)) return null;
  const candidates = links.every(owns)
    ? links
    : resolveThreadPullRequestChains(links).flatMap(({ layers }) =>
        layers.some(owns) ? layers : [],
      );
  return candidates.reduce((current, candidate) =>
    linkTerminalAtMs(candidate) > linkTerminalAtMs(current) ? candidate : current,
  ).snapshot;
}

function needsPullRequestLookup(thread: ProjectionStore.ProjectionSettlementCandidate): boolean {
  const links = visibleThreadPullRequests(thread.pullRequests ?? []);
  if (links.length === 0) return true;
  if (thread.linkedPullRequest != null) return false;
  const owns = threadOwnsPullRequest(thread);
  return links.every(
    (link) => link.snapshot !== null && link.snapshot.state !== "open" && !owns(link),
  );
}

/** Absolute age bounds clock skew in both directions and expires stale pre-adoption data. */
export function threadHasQueuedTurnStart(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "latestUserMessageAt"
    | "latestRunRequestedAt"
    | "latestRunStartedAt"
    | "latestRunCompletedAt"
    | "latestRunId"
    | "status"
  >,
  nowMs: number,
): boolean {
  const messageAtMs = toMillis(thread.latestUserMessageAt);
  if (messageAtMs === null || thread.status === "failed") return false;
  const age = nowMs - messageAtMs;
  if (Number.isNaN(age) || Math.abs(age) > Orchestrator.QUEUED_TURN_START_GRACE_MS) return false;
  if (thread.latestRunId === null) return true;
  return [
    toMillis(thread.latestRunRequestedAt),
    toMillis(thread.latestRunStartedAt),
    toMillis(thread.latestRunCompletedAt),
  ].every((value) => value === null || value < messageAtMs);
}

function pullRequestSettles(
  thread: Pick<
    ProjectionStore.ProjectionSettlementCandidate,
    "createdAt" | "latestResumingMessageAt" | "settledOverride" | "snoozedAt"
  >,
  pullRequest: SettlementPullRequest,
  autoSettleOnMerge: boolean,
): boolean {
  if (pullRequest.state !== "closed" && (pullRequest.state !== "merged" || !autoSettleOnMerge)) {
    return false;
  }
  const terminalAt = pullRequest.state === "merged" ? pullRequest.mergedAt : pullRequest.closedAt;
  if (terminalAt == null) return false;
  const userAnchorMs = latestMillis([
    toMillis(thread.createdAt),
    toMillis(thread.latestResumingMessageAt),
    thread.settledOverride === "active" ? toMillis(thread.snoozedAt) : null,
  ]);
  if (userAnchorMs === null) return false;
  const pullRequestAtMs = Date.parse(terminalAt);
  if (Number.isNaN(pullRequestAtMs)) return false;
  return pullRequestAtMs >= userAnchorMs;
}

export function isAutoSettlementCandidate(
  thread: Omit<ProjectionStore.ProjectionSettlementCandidate, "latestResumingMessageAt">,
  nowMs: number,
): boolean {
  if (thread.archivedAt !== null || thread.settledOverride === "settled") return false;
  if (
    thread.settledOverride === "active" &&
    (thread.snoozedAt == null || !isSnoozed(thread, nowMs))
  ) {
    return false;
  }
  if (thread.pinnedAt != null || thread.autoSettleDisabledAt != null) return false;
  if (thread.pendingRuntimeRequest !== null) return false;
  // A guest is waiting on the owner; settling would hide the Request.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return false;
  if (thread.activityRunStatus != null) return false;
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])) return false;
  return !threadHasQueuedTurnStart(thread, nowMs);
}

export const isSnoozed = ProjectionStore.isSnoozed;

export function worktreeUsedByOtherThread(
  threadId: ThreadId,
  worktree: {
    readonly threads: ReadonlyArray<
      Pick<OrchestrationV2ThreadShell, "id" | "settledOverride" | "lineage">
    >;
    readonly archivedThreads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>;
  },
): boolean {
  const ids = new Set([...worktree.threads, ...worktree.archivedThreads].map(({ id }) => id));
  return worktree.threads.some(
    (other) =>
      other.id !== threadId &&
      other.settledOverride !== "settled" &&
      (other.lineage.parentThreadId === null || !ids.has(other.lineage.parentThreadId)),
  );
}

export function resolveAutoSettlementAt(input: {
  readonly thread: ProjectionStore.ProjectionSettlementCandidate;
  readonly pullRequest: SettlementPullRequest | null;
  readonly nowMs: number;
  readonly autoSettleAfterDays: number | null;
  readonly autoSettleOnMerge: boolean;
  readonly autoSettleKeepPullRequests?: boolean;
}): DateTime.Utc | null {
  const { thread } = input;
  let pullRequest = input.pullRequest;
  let savedLinks = thread.pullRequests ?? [];
  let branchLink: SettlementPullRequestLink | undefined;
  if (pullRequest?.explicitlyLinkedKey !== undefined) {
    // Threads share a branch lookup, not its ownership. Use the lookup's terminal
    // time before filtering late links: the saved snapshot may not have it yet.
    const key = pullRequest.explicitlyLinkedKey;
    const index = savedLinks.findIndex((link) => threadPullRequestKeyOf(link) === key);
    const link = savedLinks[index];
    if (!link?.snapshot || link.snapshot.state === "open") return null;
    // Either read can predate a reopen. A merge is final; otherwise use the latest close.
    const { snapshot } = link;
    branchLink = {
      ...link,
      snapshot: {
        ...snapshot,
        state: snapshot.state === "merged" ? "merged" : pullRequest.state,
        mergedAt: snapshot.mergedAt ?? pullRequest.mergedAt,
        closedAt:
          terminalTimeMs(snapshot.closedAt) > terminalTimeMs(pullRequest.closedAt)
            ? snapshot.closedAt
            : pullRequest.closedAt,
      },
    };
    savedLinks = savedLinks.with(index, branchLink);
  }
  const links = settlementPullRequestLinks(savedLinks);
  if (branchLink && !links.includes(branchLink)) return null;
  // An open or never-synced link means the pull request may not have finished,
  // so only inactivity can settle the thread, never a merged or closed lookup.
  const hasUnfinishedLink = links.some(
    (link) => link.snapshot === null || link.snapshot.state === "open",
  );
  if (hasUnfinishedLink) {
    pullRequest = null;
  } else if (links.length > 0) {
    pullRequest = latestOwnedPullRequest(thread, links, branchLink) ?? input.pullRequest;
  }
  if (!isAutoSettlementCandidate(thread, input.nowMs)) return null;
  const activityAtMs =
    latestMillis([
      toMillis(thread.latestUserMessageAt),
      toMillis(thread.latestRunRequestedAt),
      toMillis(thread.latestRunStartedAt),
      toMillis(thread.latestRunCompletedAt),
    ]) ?? DateTime.toEpochMillis(thread.createdAt);
  if (pullRequest !== null && pullRequestSettles(thread, pullRequest, input.autoSettleOnMerge)) {
    return DateTime.makeUnsafe(activityAtMs);
  }
  if (isSnoozed(thread, input.nowMs)) return null;
  const hasPullRequest =
    links.length > 0 ||
    pullRequest !== null ||
    thread.linkedPullRequest != null ||
    thread.branchPullRequest != null;
  if (input.autoSettleKeepPullRequests === true && hasPullRequest) return null;
  if (input.autoSettleAfterDays === null) return null;
  const snoozedUntilMs = toMillis(thread.snoozedUntil);
  const timerWakeAtMs =
    snoozedUntilMs !== null && snoozedUntilMs <= input.nowMs ? snoozedUntilMs : null;
  const inactivityAtMs =
    latestMillis([activityAtMs, toMillis(thread.lastSnoozeWakeAt), timerWakeAtMs]) ?? activityAtMs;
  return inactivityAtMs < input.nowMs - input.autoSettleAfterDays * DAY_MS
    ? DateTime.makeUnsafe(inactivityAtMs)
    : null;
}

export class ThreadSettlementServiceV2 extends Context.Service<
  ThreadSettlementServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("cox/orchestration-v2/ThreadSettlementService/ThreadSettlementServiceV2") {}

function autoSettlementConfigured(settings: import("@t3tools/contracts").ServerSettings): boolean {
  if (settings.sidebarAutoSettleOnMerge || settings.sidebarAutoSettleAfterDays !== null) {
    return true;
  }
  return Object.values(settings.projectSettingsOverrides).some(
    (entry) =>
      entry.sidebarAutoSettleOnMerge === true ||
      (entry.sidebarAutoSettleAfterDays !== undefined && entry.sidebarAutoSettleAfterDays !== null),
  );
}

/** @internal Exported for tests. */
export function autoSettlementSettingsKey(
  settings: import("@t3tools/contracts").ServerSettings,
): string {
  return JSON.stringify([
    settings.sidebarAutoSettleOnMerge,
    settings.sidebarAutoSettleAfterDays,
    settings.sidebarAutoSettleKeepPullRequests,
    Object.entries(settings.projectSettingsOverrides)
      .filter(
        ([, entry]) =>
          entry.sidebarAutoSettleOnMerge !== undefined ||
          entry.sidebarAutoSettleAfterDays !== undefined ||
          entry.sidebarAutoSettleKeepPullRequests !== undefined,
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([projectId, entry]) => [
        projectId,
        entry.sidebarAutoSettleOnMerge ?? "inherit",
        entry.sidebarAutoSettleAfterDays === undefined
          ? "inherit"
          : entry.sidebarAutoSettleAfterDays,
        entry.sidebarAutoSettleKeepPullRequests ?? "inherit",
      ]),
  ]);
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitManager.GitManager;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // A shell merge or close sends no event, and the branch lookup caches an open pull request for
  // a minute, so these threads' next lookup reads the host fresh.
  const shellClosedThreads = new Set<ThreadId>();
  const terminals = yield* TerminalManager.TerminalManager;
  const projectScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  // Repeated thread.settled retains settledAt; run the action only once per settlement.
  // After a slot timeout several shells can cover the same settlement. Zero means completed.
  const settleActions = new Map<
    ThreadId,
    { at: number; pendingWrites: number; waiting: boolean }
  >();
  const completedRunIds = new Map<ThreadId, RunId>();

  const sweep = Effect.fn("ThreadSettlementServiceV2.sweep")(function* (
    mergedPullRequest: PullRequestService.PullRequestMergeEvent | null,
    threadId?: ThreadId,
  ) {
    const completedRunId = threadId === undefined ? undefined : completedRunIds.get(threadId);
    if (threadId !== undefined) completedRunIds.delete(threadId);
    const settlesWithoutTimer = (thread: ProjectionStore.ProjectionSettlementCandidate) =>
      thread.latestRunQuiet === true && thread.latestRunId === completedRunId;
    const settings = yield* settingsService.getSettings;
    const automaticSettlementEnabled = autoSettlementConfigured(settings);
    if (!automaticSettlementEnabled && completedRunId === undefined) return;
    const threads = yield* projections.getSettlementCandidates(threadId);
    if (threads.length === 0) return;
    let projectShells = threadId === undefined ? yield* projectStore.listShells() : [];
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);

    // Merge events resweep all candidates because unlinked threads settle through branch lookup.
    const candidates = threads.filter(
      (thread) =>
        (automaticSettlementEnabled || settlesWithoutTimer(thread)) &&
        isAutoSettlementCandidate(thread, nowMs),
    );

    // Runs per candidate thread, thousands per sweep on busy servers; the sweep owns the span.
    const settleThread = Effect.fnUntraced(
      function* (thread: (typeof candidates)[number], pullRequest: SettlementPullRequest | null) {
        // thread.auto-settle does not recheck settings, so read them per decision; reads are cached.
        const currentSettings = resolveProjectSettings(
          yield* settingsService.getSettings,
          thread.projectId,
        ).settings;
        const decisionNow = yield* DateTime.now;
        const settledAt =
          settlesWithoutTimer(thread) && !isSnoozed(thread, nowMs)
            ? decisionNow
            : resolveAutoSettlementAt({
                thread,
                pullRequest,
                nowMs: DateTime.toEpochMillis(decisionNow),
                autoSettleAfterDays: currentSettings.sidebarAutoSettleAfterDays,
                autoSettleOnMerge: currentSettings.sidebarAutoSettleOnMerge,
                autoSettleKeepPullRequests: currentSettings.sidebarAutoSettleKeepPullRequests,
              });
        if (settledAt === null) return thread;
        // A terminal still running a program keeps its thread open; a later sweep settles it.
        if (yield* terminals.hasActiveSubprocess({ threadId: thread.id })) return null;
        const uuid = yield* crypto.uuidV4();
        yield* orchestrator.dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make(`server:auto-settle:${thread.id}:${uuid}`),
          threadId: thread.id,
          snapshotAt: thread.updatedAt,
          settledAt,
        });
        return null;
      },
      (effect, thread) =>
        effect.pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("automatic thread settlement skipped", {
                threadId: thread.id,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
          ),
        ),
    );

    const deferred = new Set<ThreadId>();
    const lookupCandidates = (yield* Effect.forEach(
      candidates,
      (thread) => {
        if (settlesWithoutTimer(thread)) return settleThread(thread, null);
        const projectSettings = resolveProjectSettings(settings, thread.projectId).settings;
        const settledAt = resolveAutoSettlementAt({
          thread,
          pullRequest: null,
          nowMs,
          autoSettleAfterDays: projectSettings.sidebarAutoSettleAfterDays,
          autoSettleOnMerge: projectSettings.sidebarAutoSettleOnMerge,
          autoSettleKeepPullRequests: projectSettings.sidebarAutoSettleKeepPullRequests,
        });
        if (settledAt === null) return Effect.succeed(thread);
        if (
          projectSettings.sidebarAutoSettleKeepPullRequests &&
          thread.branch !== null &&
          visibleThreadPullRequests(thread.pullRequests ?? []).length === 0
        ) {
          deferred.add(thread.id);
          return Effect.succeed(thread);
        }
        return settleThread(thread, null);
      },
      { concurrency: 8 },
    ))
      .filter((thread) => thread !== null)
      .filter(needsPullRequestLookup)
      .filter(
        (thread) =>
          thread.branch !== null ||
          thread.linkedPullRequest != null ||
          thread.branchPullRequest != null,
      );
    const [lookup] = lookupCandidates;
    if (threadId !== undefined && lookup !== undefined) {
      // The checkout belongs to the thread, but its pull request can belong to another project.
      const reference = lookup.linkedPullRequest ?? lookup.branchPullRequest;
      const projectIds = [lookup.projectId];
      if (reference != null && reference.projectId !== lookup.projectId) {
        projectIds.push(reference.projectId);
      }
      projectShells = yield* projectStore.listShells({ projectIds });
    }
    const projects = new Map(projectShells.map((project) => [project.id, project]));
    const lookupCwdByThreadId = new Map<string, string>();
    yield* Effect.forEach(
      lookupCandidates,
      (thread) =>
        Effect.gen(function* () {
          const project = projects.get(thread.projectId);
          if (project === undefined || thread.branch === null) return;
          // A worktree folder can outlive its .git, and git there fails with not_a_repository.
          // An unreadable .git keeps the worktree, so git fails there and the thread is skipped.
          lookupCwdByThreadId.set(
            thread.id,
            thread.worktreePath !== null &&
              (yield* fileSystem
                .exists(path.join(thread.worktreePath, ".git"))
                .pipe(Effect.orElseSucceed(() => true)))
              ? thread.worktreePath
              : project.workspaceRoot,
          );
        }),
      { concurrency: 8, discard: true },
    );
    if (mergedPullRequest !== null) {
      // Invalidate checkout caches on merge; cached open branches would delay settlement beyond this sweep.
      const cwds = [...new Set(lookupCwdByThreadId.values())];
      yield* Effect.forEach(cwds, (cwd) => git.invalidateStatus(cwd), {
        concurrency: 8,
        discard: true,
      });
    }
    const lookupKey = (thread: (typeof lookupCandidates)[number]) => {
      const reference = thread.linkedPullRequest ?? thread.branchPullRequest;
      if (reference != null) {
        return JSON.stringify([
          thread.linkedPullRequest != null ? "linked" : "branch-reference",
          reference.projectId,
          reference.repository,
          reference.number,
          lookupCwdByThreadId.get(thread.id),
          thread.branch,
        ]);
      }
      const cwd = lookupCwdByThreadId.get(thread.id);
      return JSON.stringify(
        cwd === undefined ? ["missing-project", thread.id] : ["branch", cwd, thread.branch],
      );
    };
    const groups = Map.groupBy(lookupCandidates, lookupKey);
    // A thread with no link of its own does not settle from a pull request another thread links,
    // archived threads included.
    const explicitlyLinked = new Set(
      groups.size === 0
        ? []
        : (yield* projections.getThreadsWithPullRequests(undefined, {
            includeArchived: true,
          })).flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? []).map(threadPullRequestKeyOf),
          ),
    );

    // wouldSettle and pullRequestFor run per lookup group; the git and pull request reads they make carry the spans.
    const wouldSettle = Effect.fnUntraced(function* (
      group: ReadonlyArray<(typeof lookupCandidates)[number]>,
      pullRequest: SettlementPullRequest,
    ) {
      const currentSettings = yield* settingsService.getSettings;
      const decisionNow = yield* DateTime.now;
      return group.some((thread) => {
        const { settings } = resolveProjectSettings(currentSettings, thread.projectId);
        return (
          resolveAutoSettlementAt({
            thread,
            pullRequest,
            nowMs: DateTime.toEpochMillis(decisionNow),
            autoSettleAfterDays: settings.sidebarAutoSettleAfterDays,
            autoSettleOnMerge: settings.sidebarAutoSettleOnMerge,
            autoSettleKeepPullRequests: settings.sidebarAutoSettleKeepPullRequests,
          }) !== null
        );
      });
    });

    const pullRequestFor = Effect.fnUntraced(function* (
      group: ReadonlyArray<(typeof lookupCandidates)[number]>,
    ) {
      const thread = group[0]!;
      const reference = thread.linkedPullRequest ?? thread.branchPullRequest;
      if (
        thread.linkedPullRequest == null &&
        reference != null &&
        explicitlyLinked.has(threadPullRequestKeyOf(legacyThreadPullRequestKey(reference)))
      ) {
        return undefined;
      }
      if (reference != null) {
        // Only matching PR links settle from this merge event; unrelated links require fresh lookup.
        const matchesMerge =
          mergedPullRequest !== null &&
          reference.projectId === mergedPullRequest.projectId &&
          reference.repository.toLowerCase() === mergedPullRequest.repository.toLowerCase() &&
          reference.number === mergedPullRequest.number;
        if (!matchesMerge && !projects.has(reference.projectId)) {
          return yield* Effect.die(new Error("linked pull request project not found"));
        }
        const summary = matchesMerge
          ? ({
              state: "merged",
              closedAt: null,
              mergedAt: mergedPullRequest.mergedAt,
            } satisfies SettlementPullRequest)
          : yield* pullRequests.summary(
              {
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
              },
              { recoverTransientFailure: false },
            );
        const terminal = {
          state: summary.state,
          closedAt: summary.closedAt ?? null,
          mergedAt: summary.mergedAt ?? null,
        } satisfies SettlementPullRequest;
        const cwd = lookupCwdByThreadId.get(thread.id);
        if (summary.state !== "open" && thread.branch !== null && cwd !== undefined) {
          if (!(yield* wouldSettle(group, terminal))) return undefined;
          const current = yield* git.branchPullRequest(
            { cwd, branch: thread.branch },
            { refresh: true },
          );
          const project = projects.get(thread.projectId);
          if (current?.state === "open" && project !== undefined) {
            const repositoryIdentity = yield* repositoryIdentities
              .resolve(project.workspaceRoot, { refresh: true })
              .pipe(Effect.orElseSucceed(() => null));
            if (repositoryIdentity === null) return undefined;
            if (pullRequestMatchesProject(current, { repositoryIdentity })) {
              return current;
            }
          }
        }
        return terminal;
      }
      if (thread.branch === null) return null;
      const cwd = lookupCwdByThreadId.get(thread.id);
      if (cwd === undefined) {
        return yield* Effect.die(new Error("thread project not found"));
      }
      const refresh = group.filter((member) => shellClosedThreads.delete(member.id)).length > 0;
      const pullRequest = yield* git.branchPullRequest(
        { cwd, branch: thread.branch },
        { refresh, freshGitState: group.some((member) => deferred.has(member.id)) },
      );
      return branchSettlementResult(pullRequest, explicitlyLinked);
    });

    const settleDeferred = (group: ReadonlyArray<(typeof lookupCandidates)[number]>) =>
      Effect.forEach(
        group.filter((thread) => deferred.has(thread.id)),
        (thread) => settleThread(thread, null),
        { discard: true },
      );

    yield* Effect.forEach(
      groups.values(),
      (group) =>
        Effect.gen(function* () {
          // A thread of a project whose folder is not a repository has no branch pull request.
          const pullRequest = yield* pullRequestFor(group).pipe(
            Effect.catchIf(
              (error) => error._tag === "GitCommandError" && error.reason === "not_a_repository",
              () => Effect.void,
            ),
          );
          if (pullRequest === undefined) return yield* settleDeferred(group);
          yield* Effect.forEach(
            group,
            (thread) =>
              settleThread(
                thread,
                deferred.has(thread.id) && pullRequest?.state !== "open" ? null : pullRequest,
              ),
            { discard: true },
          );
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("automatic thread settlement skipped", {
                threadIds: group.map((thread) => thread.id),
                cause: Cause.pretty(cause),
              }).pipe(Effect.andThen(settleDeferred(group))),
          ),
        ),
      { concurrency: 8, discard: true },
    );
  });

  const runSweep = (
    mergedPullRequest: PullRequestService.PullRequestMergeEvent | null,
    threadId?: ThreadId,
  ) =>
    sweep(mergedPullRequest, threadId).pipe(
      Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
      Effect.provideService(VcsProcess.BackgroundForgeRead, true),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("automatic thread settlement sweep failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    );
  let fullSweepPending = false;
  // A thread that just stopped must not wait behind a full sweep or another thread's host
  // reads: clients hold it in Working only briefly, so a late settle makes it appear and then vanish.
  const fullSweeps = yield* makeDrainableWorker(() => {
    fullSweepPending = false;
    return runSweep(null);
  });
  const enqueueFullSweep = () =>
    Effect.suspend(() => {
      if (fullSweepPending) return Effect.void;
      fullSweepPending = true;
      return fullSweeps.enqueue(undefined);
    });
  const threadSweeps = yield* FiberSet.make<void>();
  const threadSweepSlots = yield* Semaphore.make(8);
  // One sweep per thread at a time; events during a running sweep coalesce into one more pass.
  const threadSweepStates = new Map<ThreadId, "queued" | "running" | "rerun">();
  const sweepThread = (
    threadId: ThreadId,
  ): Effect.Effect<void, Effect.Error<ReturnType<typeof runSweep>>> =>
    Effect.sync(() => threadSweepStates.set(threadId, "running")).pipe(
      Effect.andThen(runSweep(null, threadId)),
      threadSweepSlots.withPermits(1),
      Effect.andThen(
        Effect.suspend(() => {
          if (threadSweepStates.get(threadId) === "rerun") return sweepThread(threadId);
          threadSweepStates.delete(threadId);
          return Effect.void;
        }),
      ),
    );
  const enqueueThread = (threadId: ThreadId) =>
    Effect.suspend(() => {
      const state = threadSweepStates.get(threadId);
      if (state === "running") threadSweepStates.set(threadId, "rerun");
      if (state !== undefined) return Effect.void;
      threadSweepStates.set(threadId, "queued");
      return sweepThread(threadId).pipe(FiberSet.run(threadSweeps), Effect.asVoid);
    });

  // Settle scripts run one at a time: a script may clean up across the repository, and a burst of
  // settlements (a restart sweep, a bulk settle) would otherwise start one shell per thread at once.
  const settleScriptRuns = yield* FiberSet.make<void>();
  const settleScriptSlot = yield* Semaphore.make(1);
  const pendingSettleScripts = yield* PendingSettleScripts.PendingSettleScripts;
  const heldSettleScripts = new Map<
    ThreadId,
    { readonly worktreePath: string; readonly settledAt: DateTime.Utc }
  >();

  // Skip settle scripts in shared checkouts where other threads may still work.
  const runSettleScript = Effect.fn("ThreadSettlementServiceV2.runSettleScript")(
    function* (threadId: ThreadId, queuedAt: DateTime.Utc) {
      const action = settleActions.get(threadId);
      if (action?.at === DateTime.toEpochMillis(queuedAt)) {
        if (action.pendingWrites > 0) {
          action.waiting = true;
        } else if (pendingSettleScripts.isQueued(threadId, queuedAt)) {
          return yield* pendingSettleScripts.settle(threadId, queuedAt);
        }
        return;
      }
      // Leaving the script queued instead runs it again after a restart.
      const dequeue = pendingSettleScripts.settle(threadId, queuedAt);
      const held = heldSettleScripts.get(threadId);
      const heldIn =
        held !== undefined && DateTime.Equivalence(held.settledAt, queuedAt)
          ? held.worktreePath
          : undefined;
      if (heldIn !== undefined) heldSettleScripts.delete(threadId);
      if (!pendingSettleScripts.isQueued(threadId, queuedAt)) return;
      // Read the thread once the slot is held: it may have re-engaged, moved or gone while queued.
      const queued = yield* projections.getThread(threadId);
      if (queued.deletedAt !== null || queued.settledOverride !== "settled") return yield* dequeue;
      const worktreePath = queued.worktreePath;
      if (worktreePath === null) return yield* dequeue;
      if (heldIn !== undefined && heldIn !== worktreePath) return yield* dequeue;
      if (!(yield* pendingSettleScripts.isPersisted(threadId))) return yield* dequeue;
      if (!(yield* fileSystem.exists(worktreePath))) {
        yield* dequeue;
        // A settle script that tears something down would otherwise be skipped with no trace.
        const project = Option.getOrUndefined(yield* projectStore.getShell(queued.projectId));
        if (
          project !== undefined &&
          settleProjectScript(resolveProjectScripts(yield* settingsService.getSettings, project))
        ) {
          yield* Effect.logWarning(
            "settle script skipped: the thread's worktree no longer exists",
            { threadId, worktreePath },
          );
        }
        return;
      }
      // Recheck after worktree I/O; only live, settled threads may run scripts.
      const thread = yield* projections.getThread(threadId);
      if (thread.deletedAt !== null || thread.settledOverride !== "settled") return yield* dequeue;
      if (thread.worktreePath !== worktreePath) return yield* dequeue;
      const settledAt = thread.settledAt;
      const settledAtMs = toMillis(settledAt);
      if (settledAt === null || settledAtMs === null) return yield* dequeue;
      // The run that started this settlement's script dequeues it once its command is written.
      if (settleActions.get(threadId)?.at === settledAtMs) return;
      // The parent's worktree belongs to the parent; shared-worktree children
      // (subagents, forks, side chats) skip duplicate cleanup there.
      if (thread.lineage.parentThreadId !== null) {
        const parent = yield* projections.getThread(thread.lineage.parentThreadId).pipe(
          Effect.catchTags({
            ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
          }),
        );
        if (parent?.worktreePath === worktreePath) return yield* dequeue;
      }
      const worktree = yield* projections.getShellSnapshot({ worktreePath });
      if (worktreeUsedByOtherThread(threadId, worktree)) {
        heldSettleScripts.set(threadId, { worktreePath, settledAt: queuedAt });
        return;
      }
      const primary = { at: settledAtMs, pendingWrites: 1, waiting: false };
      // A ready shell can check permission before runForThread returns.
      settleActions.set(threadId, primary);
      const run = yield* projectScripts
        .runForThread({
          threadId,
          projectId: thread.projectId,
          worktreePath,
          trigger: "settle",
          observeCompletion: {},
          // A newer settlement can already be queued while this shell still holds the slot.
          canWriteCommand: Effect.sync(
            () =>
              settleActions.get(threadId) === primary &&
              primary.pendingWrites > 0 &&
              pendingSettleScripts.isQueued(threadId, settledAt),
          ),
        })
        .pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (settleActions.get(threadId) === primary) settleActions.delete(threadId);
            }),
          ),
        );
      // A link can be barred from running a script that another thread may run.
      if (run.status !== "started") {
        primary.pendingWrites = 0;
        return yield* pendingSettleScripts.settle(threadId, settledAt);
      }
      // A re-settlement can replace the map entry while the old shell still checks its action.
      const covered = [{ id: threadId, settledAt, action: primary }];
      // The snapshot can include a committed settlement before its event reaches the queue.
      // Claim those exact settlements while holding the slot, even if the shell is still starting.
      for (const other of [...worktree.threads, ...worktree.archivedThreads]) {
        if (other.id === threadId || other.settledAt === null) continue;
        const at = DateTime.toEpochMillis(other.settledAt);
        let action = settleActions.get(other.id);
        if (action?.at !== at) {
          action = { at, pendingWrites: 1, waiting: false };
          settleActions.set(other.id, action);
        } else if (action.pendingWrites > 0) {
          action.pendingWrites++;
        } else if (!pendingSettleScripts.isQueued(other.id, other.settledAt)) {
          // Only retry a completed action's dequeue if its row survived the earlier attempts.
          continue;
        }
        covered.push({ id: other.id, settledAt: other.settledAt, action });
      }
      yield* (run.commandWritten ?? Effect.succeed(true)).pipe(
        Effect.flatMap((written): Effect.Effect<void> => {
          if (!written) {
            // Release all claims before retrying only the siblings that yielded their turn.
            // Retrying every claimed thread would bounce failed writes between siblings.
            const waiting = covered.filter(({ id, action }) => {
              if (settleActions.get(id) !== action || action.pendingWrites === 0) return false;
              action.pendingWrites--;
              if (action.pendingWrites > 0) return false;
              settleActions.delete(id);
              return id !== threadId && action.waiting;
            });
            return Effect.forEach(
              waiting,
              ({ id, settledAt }) =>
                runSettleScript(id, settledAt).pipe(FiberSet.run(settleScriptRuns)),
              { discard: true },
            );
          }
          // A slower shell can fail during the first delete. Consume all claims before any I/O.
          for (const { id, action } of covered) {
            action.pendingWrites = 0;
            if (toMillis(heldSettleScripts.get(id)?.settledAt) === action.at) {
              heldSettleScripts.delete(id);
            }
          }
          return Effect.forEach(
            covered,
            ({ id, settledAt }) => pendingSettleScripts.settle(id, settledAt),
            { discard: true },
          );
        }),
        FiberSet.run(settleScriptRuns),
      );
      if (run.completion) {
        // Interrupting the completion closes the script's terminal, so only the wait is bounded:
        // a script that never finishes keeps running but stops holding back later settlements.
        const completion = yield* run.completion.pipe(Effect.forkDetach);
        const finished = yield* Fiber.await(completion).pipe(
          Effect.timeoutOption(SETTLE_SCRIPT_SLOT_TIMEOUT),
        );
        if (Option.isNone(finished)) {
          yield* Effect.logWarning("settle script still running; starting the next one", {
            threadId,
            worktreePath,
            terminalId: run.terminalId,
          });
        }
      }
    },
    (effect, threadId, queuedAt) =>
      effect.pipe(
        // A failure would fail again on every start; only a shutdown leaves the script queued.
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("running a settle script failed", {
              threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.andThen(pendingSettleScripts.settle(threadId, queuedAt))),
        ),
        settleScriptSlot.withPermits(1),
        pendingSettleScripts.track(threadId),
      ),
  );

  const cleanUpSettledThread = Effect.fn("ThreadSettlementServiceV2.cleanUpSettledThread")(
    function* (threadId: ThreadId) {
      const settled = yield* projections.getThread(threadId);
      if (settled.deletedAt !== null || settled.settledOverride !== "settled") return;
      const settledAt =
        settled.worktreePath !== null &&
        settled.settledAt !== null &&
        // Even a claimed sibling needs a waiter in case the covering shell fails to write.
        (yield* pendingSettleScripts.enqueue(threadId, settled.settledAt))
          ? settled.settledAt
          : null;
      yield* terminals.closeOnSettle({ threadId });
      if (settledAt === null) return;
      yield* runSettleScript(threadId, settledAt).pipe(FiberSet.run(settleScriptRuns));
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("cleaning up a settled thread failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
        ),
      ),
  );

  const retryHeldSettleScripts = Effect.suspend(() =>
    Effect.forEach(
      [...heldSettleScripts],
      ([threadId, { settledAt }]) =>
        runSettleScript(threadId, settledAt).pipe(FiberSet.run(settleScriptRuns)),
      { discard: true },
    ),
  );

  const isForegroundItem = makeForegroundWorkTracker();
  const processEvent = (event: OrchestrationV2DomainEvent) => {
    const foreground = isForegroundItem(event);
    switch (event.type) {
      case "thread.settled":
        return cleanUpSettledThread(event.threadId).pipe(
          Effect.andThen(retryHeldSettleScripts),
          Effect.andThen(enqueueFullSweep()),
        );
      case "thread.archived":
      case "thread.deleted":
        return retryHeldSettleScripts.pipe(Effect.andThen(enqueueFullSweep()));
      case "thread.metadata-updated":
        return retryHeldSettleScripts;
      case "thread.pull-request-link-updated":
      case "thread.pull-request-synced":
      case "provider-session.detached":
      case "run.background-work-cancelled":
        return enqueueThread(event.threadId);
      // Sweep only when the work can have ended: progress updates cannot settle anything.
      case "subagent.updated":
        return isOrchestrationV2WorkActive(event.payload.status)
          ? Effect.void
          : enqueueThread(event.threadId);
      case "provider-thread.updated":
        return backgroundWorkHoldsCompletion(event.payload.pendingBackgroundTasks ?? [])
          ? Effect.void
          : enqueueThread(event.threadId);
      case "turn-item.updated": {
        const item = event.payload;
        if (
          item.type === "command_execution" &&
          !isOrchestrationV2WorkActive(item.status) &&
          sourceControlDefinitions.definitions.some(
            (definition) => definition.changeRequestCloseCommand?.test(item.input) === true,
          )
        ) {
          shellClosedThreads.add(event.threadId);
        }
        return !foreground && turnItemUpdateCanEndBackgroundWork(item)
          ? enqueueThread(event.threadId)
          : Effect.void;
      }
      case "provider-session.updated":
        return event.payload.status !== "starting" && event.payload.status !== "running"
          ? enqueueThread(event.threadId)
          : Effect.void;
      case "run.updated":
        if (event.payload.status === "completed") {
          completedRunIds.set(event.threadId, event.payload.id);
        }
        return ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
          event.payload.status,
        )
          ? enqueueThread(event.threadId)
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: ThreadSettlementServiceV2["Service"]["start"] = Effect.fn(
    "ThreadSettlementServiceV2.start",
  )(function* () {
    const settingsChanges = yield* settingsService.subscribeChanges;
    const mergedPullRequests = yield* pullRequests.subscribeMerges;
    const events = orchestrator.streamReactorEvents("withTurnItems");
    const initialSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    let lastSettlementSettings = autoSettlementSettingsKey(initialSettings);
    // Settlements whose script had not started before the last stop.
    yield* forkParked(
      Effect.forEach(pendingSettleScripts.unstarted, (script) =>
        runSettleScript(script.threadId, script.settledAt).pipe(FiberSet.run(settleScriptRuns)),
      ),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* enqueueFullSweep();
        yield* fullSweeps.drain;
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
    );
    yield* forkParked(
      Stream.runForEach(settingsChanges, (settings) => {
        const key = autoSettlementSettingsKey(settings);
        if (key === lastSettlementSettings) {
          return Effect.void;
        }
        lastSettlementSettings = key;
        return enqueueFullSweep();
      }),
    );
    yield* forkParked(Stream.runForEach(mergedPullRequests, (event) => runSweep(event)));
    yield* forkParked(
      Stream.runForEach(events, processEvent).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Thread settlement event stream failed", { cause }),
        ),
      ),
    );
  });

  return {
    start,
    drain: Effect.andThen(fullSweeps.drain, FiberSet.awaitEmpty(threadSweeps)),
  } satisfies ThreadSettlementServiceV2["Service"];
});
