import {
  CommandId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  type ThreadLinkedPullRequest,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../serverActivation.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";

class ThreadPullRequestServiceV2 extends Context.Service<
  ThreadPullRequestServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("cox/orchestration-v2/ThreadPullRequestService/ThreadPullRequestServiceV2") {}

function samePullRequest(
  left: ThreadLinkedPullRequest | null | undefined,
  right: ThreadLinkedPullRequest | null,
): boolean {
  if (left == null || right === null) return left == null && right === null;
  return (
    left.projectId === right.projectId &&
    left.repository.toLowerCase() === right.repository.toLowerCase() &&
    left.number === right.number &&
    left.url === right.url
  );
}

function pullRequestMatchesProject(
  pullRequest: GitManager.GitBranchPullRequest,
  project: OrchestrationProjectShell,
): boolean {
  return (
    pullRequest.repositoryKey !== null &&
    project.repositoryIdentity != null &&
    sourceControlDefinitions.canonicalRepositoryKey(pullRequest.repositoryKey) ===
      sourceControlDefinitions.canonicalRepositoryKey(project.repositoryIdentity.canonicalKey)
  );
}

const resolveProjectForPullRequestDiscovery = Effect.fn(
  "ThreadPullRequestServiceV2.resolveProject",
)(function* (
  project: OrchestrationProjectShell,
  repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"],
  options?: { readonly refresh?: boolean },
) {
  // Post-turn discovery refreshes 15-minute identity caches because agents may add remotes.
  const repositoryIdentity = yield* repositoryIdentities
    .resolve(project.workspaceRoot, { refresh: options?.refresh ?? false })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    project: { ...project, repositoryIdentity },
    repository: sourceControlDefinitions.repositorySelector(repositoryIdentity),
  };
});

export function projectWorkspaceMatchesSnapshot(
  currentProject: Option.Option<Pick<OrchestrationProjectShell, "workspaceRoot">>,
  expectedWorkspaceRoot: string,
): boolean {
  return (
    Option.isSome(currentProject) && currentProject.value.workspaceRoot === expectedWorkspaceRoot
  );
}

const BACKFILL_ATTEMPTS = 5;
const BACKFILL_THREADS = 64;
const REPOSITORY_LOOKUP_CONCURRENCY = 4;

interface RefreshRequest {
  readonly threadId: ThreadId | null;
  readonly refresh: boolean;
  readonly backfill?: boolean;
  /** Checks only the thread's tracked repositories, not its own branch. */
  readonly repositoriesOnly?: boolean;
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitManager.GitManager;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const pendingBackfill = new Map<ThreadId, number>();

  const finishBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) pendingBackfill.delete(thread.id);
  };
  const failBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) {
      const remaining = pendingBackfill.get(thread.id);
      if (remaining === undefined) continue;
      if (remaining <= 1) pendingBackfill.delete(thread.id);
      else pendingBackfill.set(thread.id, remaining - 1);
    }
  };

  const readThreadSnapshot = ({ threadId, backfill }: RefreshRequest) =>
    threadId === null
      ? Effect.gen(function* () {
          const snapshot = yield* orchestrator
            .getShellSnapshot({
              location: "active",
              unsettledOnly: !backfill,
            })
            .pipe(NodeSqliteClient.readOnly);
          if (backfill || pendingBackfill.size === 0) return snapshot;
          const active = new Set(snapshot.threads.map((thread) => thread.id));
          const settled = yield* Effect.forEach(
            [...pendingBackfill.keys()].filter((id) => !active.has(id)),
            (id) => orchestrator.getThreadShell(id),
          );
          return {
            ...snapshot,
            threads: [
              ...snapshot.threads,
              ...settled.flatMap((thread) =>
                thread !== null && thread.archivedAt === null ? [thread] : [],
              ),
            ],
          };
        })
      : Effect.gen(function* () {
          // Read sequence first so guarded sync rejects intervening changes.
          const snapshotSequence = yield* orchestrator.getThreadEventSequence(threadId);
          const thread = yield* orchestrator.getThreadShell(threadId);
          return { snapshotSequence, threads: thread === null ? [] : [thread] };
        });

  // Tracked repositories checked out in a thread's own worktrees have their own branch, so an
  // open pull request there is linked like one the thread opened. Shared project checkouts
  // (cwd === repositoryPath) are skipped because another thread or user can move them at any time.
  const linkRepositoryPullRequests = Effect.fn(
    "ThreadPullRequestServiceV2.linkRepositoryPullRequests",
  )(function* (
    thread: Pick<
      OrchestrationV2ThreadShell,
      "id" | "worktreePath" | "branch" | "archivedAt" | "pullRequests" | "linkedPullRequest"
    >,
    project: OrchestrationProjectShell,
    refresh: boolean,
  ) {
    const tracked = project.trackedFolders ?? [];
    if (tracked.length === 0 || thread.archivedAt !== null) return;
    const { checkpointScopes } = yield* orchestrator.getThreadRecords(thread.id, [
      "checkpointScopes",
    ]);
    const cwds = new Set(
      checkpointScopes.flatMap((scope) =>
        typeof scope.repositoryPath === "string" &&
        scope.cwd !== scope.repositoryPath &&
        tracked.some((folder) => folder.path === scope.repositoryPath)
          ? [scope.cwd]
          : [],
      ),
    );
    yield* Effect.forEach(
      cwds,
      (cwd) =>
        Effect.gen(function* () {
          const branch = yield* git.readNonDefaultBranch(cwd);
          if (branch === null) return;
          // A worktree thread's repositories follow its branch; skip checkouts switched elsewhere.
          if (thread.worktreePath !== null && branch !== thread.branch) return;
          const detected = yield* git.branchPullRequest({ cwd, branch }, { refresh });
          if (detected === null || detected.state !== "open") return;
          const key = sourceControlDefinitions.parseChangeRequestUrl(detected.url)?.link;
          // A link the user removed stays as a tombstone and is not added back.
          if (
            key === undefined ||
            threadPullRequestsOf(thread).some((link) => threadPullRequestKeysEqual(link, key))
          ) {
            return;
          }
          yield* orchestrator.dispatch({
            type: "thread.pull-request.link",
            // Stable per thread and PR so discovery links it at most once and cannot race an unlink.
            commandId: CommandId.make(
              `server:thread-repository-pull-request:${thread.id}:${threadPullRequestKeyOf(key)}`,
            ),
            threadId: thread.id,
            host: key.host,
            repository: key.repository,
            number: key.number,
            url: detected.url,
            source: "created",
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("repository pull request lookup failed", {
                threadId: thread.id,
                cwd,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
      { concurrency: REPOSITORY_LOOKUP_CONCURRENCY, discard: true },
    );
  });

  const synchronize = Effect.fn("ThreadPullRequestServiceV2.synchronize")(function* (
    request: RefreshRequest,
  ) {
    const { threads: sweptThreads, snapshotSequence } = yield* readThreadSnapshot(request);
    // Subagent children refresh after their own runs; sweeping them costs a lookup each per minute.
    const snapshotThreads =
      request.threadId === null
        ? sweptThreads.filter((thread) => thread.lineage.relationshipToParent !== "subagent")
        : sweptThreads;
    const requested =
      request.threadId === null
        ? undefined
        : snapshotThreads.find((thread) => thread.id === request.threadId);
    // A thread without a branch can still link pull requests from its tracked folders.
    const projectShells =
      request.threadId === null
        ? yield* projectStore.listShells()
        : requested?.archivedAt === null
          ? yield* projectStore.listShells({ projectIds: [requested.projectId] })
          : [];
    const projects = new Map(projectShells.map((project) => [project.id, project]));
    if (request.backfill) {
      // Nothing records a lookup that found no pull request, so every start repeats this.
      // Only the most recently updated threads are read; older ones wait for their own events.
      const candidates = snapshotThreads.filter(
        (thread) =>
          thread.archivedAt === null &&
          thread.branch !== null &&
          (thread.settledOverride === "settled" || thread.settledAt !== null) &&
          thread.branchPullRequest == null,
      );
      const recent = candidates
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )
        .slice(0, BACKFILL_THREADS);
      for (const thread of recent) {
        pendingBackfill.set(thread.id, BACKFILL_ATTEMPTS);
      }
    }
    const visibleThreadIds = new Set(
      snapshotThreads.filter((thread) => thread.branch !== null).map((thread) => thread.id),
    );
    const checkedIds = request.threadId === null ? [...pendingBackfill.keys()] : [request.threadId];
    for (const threadId of checkedIds) {
      if (!visibleThreadIds.has(threadId)) pendingBackfill.delete(threadId);
    }
    const threads = snapshotThreads.filter(
      (thread) =>
        request.repositoriesOnly !== true &&
        thread.archivedAt === null &&
        ((thread.settledOverride !== "settled" && thread.settledAt === null) ||
          request.threadId !== null ||
          pendingBackfill.has(thread.id)) &&
        (thread.branch !== null || thread.branchPullRequest != null),
    );
    // Threads whose worktree is gone fall back to the project root, so they share its lookup.
    // A worktree folder can outlive its .git, and git there fails with not_a_repository.
    // An unreadable .git keeps the worktree rather than failing the whole group.
    const lookupCwds = new Map<ThreadId, string | null>();
    yield* Effect.forEach(
      threads,
      (thread) =>
        Effect.gen(function* () {
          const project = projects.get(thread.projectId);
          const cwd =
            thread.worktreePath !== null &&
            (yield* fileSystem
              .exists(path.join(thread.worktreePath, ".git"))
              .pipe(Effect.orElseSucceed(() => true)))
              ? thread.worktreePath
              : (project?.workspaceRoot ?? null);
          lookupCwds.set(thread.id, cwd);
        }),
      { concurrency: 32, discard: true },
    );
    const groups = Map.groupBy(threads, (thread) =>
      JSON.stringify([thread.projectId, lookupCwds.get(thread.id), thread.branch]),
    );

    yield* Effect.forEach(
      groups.values(),
      (group) =>
        Effect.gen(function* () {
          const first = group[0]!;
          const project = projects.get(first.projectId);
          if (project === undefined) return finishBackfill(group);
          const { project: resolvedProject, repository } =
            yield* resolveProjectForPullRequestDiscovery(project, repositoryIdentities, {
              refresh: request.refresh,
            });
          if (first.branch !== null && repository === null) return finishBackfill(group);
          const cwd = lookupCwds.get(first.id) ?? project.workspaceRoot;
          const detected =
            first.branch === null
              ? null
              : yield* git.branchPullRequest(
                  { cwd, branch: first.branch },
                  { refresh: request.refresh },
                );
          if (detected !== null && !pullRequestMatchesProject(detected, resolvedProject)) {
            return finishBackfill(group);
          }
          const detectedReference =
            detected !== null && repository !== null
              ? {
                  projectId: project.id,
                  repository,
                  number: detected.number,
                  url: detected.url,
                }
              : null;

          const plans = yield* Effect.forEach(group, (thread) =>
            Effect.gen(function* () {
              let branchPullRequest = detectedReference;
              if (
                branchPullRequest === null &&
                thread.branch !== null &&
                thread.worktreePath === null &&
                thread.branchPullRequest != null
              ) {
                const previous = yield* pullRequests.summary(thread.branchPullRequest, {
                  recoverTransientFailure: false,
                });
                if (
                  previous.headBranch === thread.branch &&
                  (previous.state === "merged" || previous.state === "closed")
                ) {
                  branchPullRequest = thread.branchPullRequest;
                }
              }

              let replacement: ThreadLinkedPullRequest | undefined;
              if (
                (thread.pullRequests ?? []).length === 0 &&
                thread.linkedPullRequest != null &&
                detected?.state === "open" &&
                detectedReference !== null &&
                !samePullRequest(thread.linkedPullRequest, detectedReference)
              ) {
                const linked = yield* pullRequests.summary(thread.linkedPullRequest, {
                  recoverTransientFailure: false,
                });
                if (linked.state === "merged" || linked.state === "closed") {
                  replacement = detectedReference;
                }
              }
              if (
                samePullRequest(thread.branchPullRequest, branchPullRequest) &&
                replacement === undefined
              ) {
                pendingBackfill.delete(thread.id);
                return null;
              }
              return { thread, branchPullRequest, replacement };
            }).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.logWarning("thread pull request discovery failed", {
                    threadId: thread.id,
                    cause: Cause.pretty(cause),
                  }).pipe(
                    Effect.tap(() => Effect.sync(() => failBackfill([thread]))),
                    Effect.as(null),
                  ),
              ),
            ),
          );
          const updates = plans.filter((plan) => plan !== null);
          if (updates.length === 0) return;

          if (detected !== null && first.branch !== null) {
            const current = yield* git.branchPullRequest(
              { cwd, branch: first.branch },
              { freshGitState: true },
            );
            const currentIdentity = yield* repositoryIdentities
              .resolve(project.workspaceRoot, { refresh: true })
              .pipe(Effect.orElseSucceed(() => null));
            if (
              current === null ||
              current.number !== detected.number ||
              current.url !== detected.url ||
              current.state !== detected.state ||
              current.repositoryKey !== detected.repositoryKey ||
              !pullRequestMatchesProject(current, {
                ...project,
                repositoryIdentity: currentIdentity,
              })
            ) {
              return failBackfill(updates.map((update) => update.thread));
            }
          }

          yield* Effect.forEach(
            updates,
            ({ thread, branchPullRequest, replacement }) =>
              Effect.gen(function* () {
                // Discovery yields to network I/O; recheck the project at commit to reject deleted projects or changed checkouts.
                const currentProject = yield* projectStore.getShell(project.id);
                if (!projectWorkspaceMatchesSnapshot(currentProject, project.workspaceRoot)) {
                  return failBackfill([thread]);
                }
                const uuid = yield* random.uuidV4();
                yield* orchestrator.dispatch({
                  type: "thread.pull-request.sync",
                  commandId: CommandId.make(`server:thread-pull-request:${thread.id}:${uuid}`),
                  threadId: thread.id,
                  projectId: project.id,
                  snapshotSequence: snapshotSequence,
                  expected: {
                    workspaceRoot: project.workspaceRoot,
                    branch: thread.branch,
                    worktreePath: thread.worktreePath,
                    linkedPullRequest: thread.linkedPullRequest ?? null,
                    branchPullRequest: thread.branchPullRequest ?? null,
                  },
                  branchPullRequest,
                  ...(replacement === undefined ? {} : { linkedPullRequest: replacement }),
                });
                pendingBackfill.delete(thread.id);
              }).pipe(
                Effect.catchCauseIf(
                  (cause) => !Cause.hasInterruptsOnly(cause),
                  (cause) =>
                    Effect.logWarning("thread pull request update failed", {
                      threadId: thread.id,
                      cause: Cause.pretty(cause),
                    }).pipe(Effect.tap(() => Effect.sync(() => failBackfill([thread])))),
                ),
              ),
            { discard: true },
          );
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("thread branch pull request lookup failed", {
                threadIds: group.map((thread) => thread.id),
                cause: Cause.pretty(cause),
              }).pipe(Effect.tap(() => Effect.sync(() => failBackfill(group)))),
          ),
        ),
      // Batch concurrent branch lookups into one GitHub GraphQL document.
      { concurrency: 32, discard: true },
    );

    const requestedProject =
      requested === undefined ? undefined : projects.get(requested.projectId);
    if (requested !== undefined && requestedProject !== undefined) {
      yield* linkRepositoryPullRequests(requested, requestedProject, request.refresh).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("repository pull request discovery failed", {
              threadId: requested.id,
              cause: Cause.pretty(cause),
            }),
        ),
      );
    }
  });

  const queuedThreadRequests = new Map<
    ThreadId,
    { threadId: ThreadId; refresh: boolean; repositoriesOnly: boolean }
  >();
  const worker = yield* makeDrainableWorker((request: RefreshRequest) =>
    Effect.suspend(() => {
      if (request.threadId !== null) queuedThreadRequests.delete(request.threadId);
      return synchronize(request);
    }).pipe(
      Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
      Effect.provideService(VcsProcess.BackgroundForgeRead, true),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("thread pull request refresh failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  const enqueueThread = (threadId: ThreadId, refresh: boolean, repositoriesOnly = false) =>
    Effect.suspend(() => {
      const queued = queuedThreadRequests.get(threadId);
      if (queued !== undefined) {
        queued.refresh ||= refresh;
        queued.repositoriesOnly &&= repositoriesOnly;
        return Effect.void;
      }
      const request = { threadId, refresh, repositoriesOnly };
      queuedThreadRequests.set(threadId, request);
      return worker.enqueue(request);
    });

  const processEvent = (event: OrchestrationV2DomainEvent, listeningSince: DateTime.Utc) => {
    switch (event.type) {
      case "thread.created":
      case "thread.unarchived":
      case "thread.metadata-updated":
        return enqueueThread(event.threadId, false);
      case "thread.unsettled":
        return enqueueThread(event.threadId, true);
      case "checkpoint.captured":
        // A rollback marks checkpoints stale; a turn's own capture follows its run's lookup.
        if (event.payload.status === "stale") return enqueueThread(event.threadId, true);
        break;
      case "checkpoint-scope.created":
        // Capture records a tracked repository after the run's own lookup could have read it.
        if (typeof event.payload.repositoryPath === "string") {
          return enqueueThread(event.threadId, true, true);
        }
        break;
      case "run.updated":
        if (
          event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "cancelled" ||
          event.payload.status === "interrupted"
        ) {
          // Capture repeats a settled run's update to add its checkpoint. A run from before this
          // server listened may settle, or be seen settled, only there. Delegated task updates
          // carry `delegatedCompletion`; capture omits it.
          if (
            event.payload.checkpointId !== null &&
            event.payload.delegatedCompletion === undefined &&
            DateTime.isGreaterThanOrEqualTo(event.payload.requestedAt, listeningSince)
          ) {
            return Effect.void;
          }
          return enqueueThread(event.threadId, true);
        }
        break;
    }
    return Effect.void;
  };

  const start: ThreadPullRequestServiceV2["Service"]["start"] = Effect.fn(
    "ThreadPullRequestServiceV2.start",
  )(function* () {
    yield* forkParked(
      Effect.gen(function* () {
        const listeningSince = yield* DateTime.now;
        yield* Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
          processEvent(event, listeningSince),
        );
      }),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* worker.enqueue({ threadId: null, refresh: false, backfill: true });
        yield* worker.drain;
        yield* Effect.gen(function* () {
          // The sweep only catches pull requests opened outside a turn, which
          // nobody sees without a client. Thread events still refresh headless work.
          if (!(yield* backgroundPolicy.shouldRunOpportunisticWork)) return;
          yield* worker.enqueue({ threadId: null, refresh: false });
          yield* worker.drain;
        }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.delay("1 minute"));
      }).pipe(Effect.asVoid),
    );
  });

  return { start, drain: worker.drain } satisfies ThreadPullRequestServiceV2["Service"];
});
