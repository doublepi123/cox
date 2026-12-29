import * as DateTime from "effect/DateTime";
import {
  CommandId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type PullRequestRef,
  type PullRequestSummary,
  type SourceControlProviderKind,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { canonicalizeGitCafePullRequestUrl } from "@t3tools/source-control-definitions/registry";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../../config.ts";
import * as GitManager from "../../../git/GitManager.ts";
import { INLINE_PATCH_MAX_CHARS, patchFileName, patchFiles, savePatch } from "./patchFile.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as PullRequestSyncReactor from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as PullRequestReviewGuideService from "../../../pullRequest/PullRequestReviewGuideService.ts";
import {
  ownPullRequestRepositories,
  pullRequestSyncKey,
} from "../../../pullRequest/pullRequestSyncKey.ts";
import { sourceControlDefinitions } from "../../../sourceControl/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../../../sourceControl/threadPullRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { threadNotFound } from "../../threadAccess.ts";
import {
  type ListThreadPullRequestsResult,
  PullRequestLinkFailedError,
  PullRequestUrlInvalidError,
  PullRequestTargetIncompleteError,
  PullRequestHostRequiredError,
  PullRequestUrlUnavailableError,
  PullRequestRepositoryInvalidError,
  PullRequestUnlinkFailedError,
  PullRequestListFailedError,
  type PullRequestTargetInput,
  PullRequestWatchFailedError,
  PullRequestWatchFromSubagentError,
  PullRequestThreadRequiredError,
  PullRequestGuideFailedError,
  PullRequestCiFailedError,
  PullRequestCreateFailedError,
  PullRequestReadFailedError,
  PullRequestBranchHasNoneError,
  PullRequestProjectNotFoundError,
  PullRequestsToolkit,
  type ThreadPullRequestEntry,
  CHILD_PULL_REQUEST_REPORT_NEXT,
} from "./tools.ts";

interface ResolvedTarget {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

const isPullRequestNotOpened = Schema.is(GitManager.GitPullRequestNotOpenedError);

const LABELS_NOT_ADDED = "Its labels could not be added. Add them on the host.";

function projectHostAndProvider(project: OrchestrationProjectShell | undefined): {
  readonly host: string | null;
  readonly kind: SourceControlProviderKind | null;
} {
  const identity = project?.repositoryIdentity;
  const kind = identity?.provider ?? null;
  if (!identity || kind === null) return { host: null, kind: null };
  return {
    host: sourceControlDefinitions.changeRequestHost(identity, kind),
    kind,
  };
}

const resolveTarget = Effect.fn("PullRequestsToolkit.resolveTarget")(function* (
  input: PullRequestTargetInput,
  project: OrchestrationProjectShell | undefined,
) {
  if (input.url !== undefined) {
    const parsed = sourceControlDefinitions.parseChangeRequestUrl(input.url)?.link;
    if (parsed === undefined) {
      return yield* new PullRequestUrlInvalidError({});
    }
    return {
      ...normalizeThreadPullRequestKey(parsed),
      url: canonicalizeGitCafePullRequestUrl(input.url),
    } satisfies ResolvedTarget;
  }
  // A bare number names a PR in the project's own repository.
  const projectHost = projectHostAndProvider(project);
  const onProjectHost =
    input.host === undefined ||
    projectHost.host === null ||
    URL.parse(`https://${input.host}`)?.hostname ===
      URL.parse(`https://${projectHost.host}`)?.hostname;
  const inputRepository =
    input.repository ??
    (project?.repositoryIdentity != null && onProjectHost
      ? (sourceControlDefinitions.repositorySelector(project.repositoryIdentity) ?? undefined)
      : undefined);
  if (inputRepository === undefined || input.number === undefined) {
    return yield* new PullRequestTargetIncompleteError({});
  }
  const own =
    project?.repositoryIdentity == null || inputRepository.includes("/")
      ? null
      : pullRequestSyncKey(
          {
            projectId: project.id,
            host: input.host,
            repository: inputRepository,
            number: input.number,
          },
          project.repositoryIdentity,
        );
  const host = (own?.host ?? input.host ?? projectHost.host)?.toLowerCase();
  if (host === undefined) {
    return yield* new PullRequestHostRequiredError({});
  }
  const repository = (own?.repository ?? inputRepository).toLowerCase();
  // Without a URL, a public forge host says what shape its change request URLs take;
  // any other host is taken to run the project's own forge.
  const recognizedKind = sourceControlDefinitions.recognizeRemote(`https://${host}`)?.kind;
  const kind =
    sourceControlDefinitions.findByPublicHost(host)?.kind ??
    (recognizedKind === "gitcafe" ? recognizedKind : projectHost.kind);
  const definition = kind === null ? null : sourceControlDefinitions.get(kind);
  const url =
    definition?.changeRequestUrl({
      host,
      repository,
      number: input.number,
      remoteUrl: project?.repositoryIdentity?.locator.remoteUrl,
    }) ?? null;
  if (url === null) {
    return yield* definition === null || definition.kind === "unknown"
      ? new PullRequestUrlUnavailableError({})
      : new PullRequestRepositoryInvalidError({});
  }
  const key =
    definition?.canonicalRepositoryKey?.(`${host}/${repository}`, true) ?? `${host}/${repository}`;
  const separator = key.indexOf("/");
  return {
    ...normalizeThreadPullRequestKey({
      host: key.slice(0, separator),
      repository: key.slice(separator + 1),
      number: input.number,
      url,
    }),
    url: canonicalizeGitCafePullRequestUrl(url),
  } satisfies ResolvedTarget;
});

/** Whether a call names a pull request, even incompletely. One that does never gets a default. */
const namesPullRequest = (input: PullRequestTargetInput) =>
  input.url !== undefined ||
  input.repository !== undefined ||
  input.number !== undefined ||
  input.host !== undefined;

/** The PR of the thread's branch, for a call that names none. */
const resolveBranchTarget = Effect.fn("PullRequestsToolkit.resolveBranchTarget")(function* <E>(
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell | undefined,
  readSummary: (ref: PullRequestRef) => Effect.Effect<PullRequestSummary, E>,
) {
  // Status sync sets branchPullRequest later, so a PR this thread just opened counts too,
  // unless it is another branch's.
  const opened =
    thread.branchPullRequest == null
      ? threadPullRequestsOf(thread).findLast(
          (link) =>
            link.source === "created" &&
            (link.snapshot === null || link.snapshot.headBranch === thread.branch),
        )
      : undefined;
  const known = thread.branchPullRequest ?? opened;
  if (known == null) return yield* new PullRequestBranchHasNoneError();
  // Its own URL names its host, which a project without a recognised remote cannot.
  const target = yield* resolveTarget(
    { url: known.url, repository: known.repository, number: known.number },
    project,
  );
  if (opened !== undefined && opened.snapshot === null) {
    // Not synced yet, so only the host knows which branch it was opened from.
    const summary = yield* readSummary({
      projectId: thread.projectId,
      host: target.host,
      repository: target.repository,
      number: target.number,
    });
    if (summary.headBranch !== thread.branch) return yield* new PullRequestBranchHasNoneError();
  }
  return target;
});

function entryOf(
  link: ThreadPullRequestLink,
  chains: ReturnType<typeof resolveThreadPullRequestChains>,
): ThreadPullRequestEntry {
  const key = threadPullRequestKeyOf(link);
  let stack: ThreadPullRequestEntry["stack"] = null;
  for (const chain of chains) {
    if (chain.layers.length < 2) continue;
    const index = chain.layers.findIndex((layer) => threadPullRequestKeyOf(layer) === key);
    if (index !== -1) {
      stack = { kind: chain.kind, position: chain.depths[index]! + 1, size: chain.layers.length };
      break;
    }
  }
  return {
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
    url: link.url,
    source: link.source,
    watching: link.watch !== undefined,
    state: link.snapshot?.state ?? null,
    title: link.snapshot?.title ?? null,
    headBranch: link.snapshot?.headBranch ?? null,
    baseBranch: link.snapshot?.baseBranch ?? null,
    isDraft: link.snapshot?.isDraft ?? null,
    stack,
  };
}

export function listThreadPullRequests(
  thread: Pick<OrchestrationV2ThreadShell, "pullRequests">,
): ListThreadPullRequestsResult {
  const chains = resolveThreadPullRequestChains(thread.pullRequests ?? []);
  return {
    pullRequests: visibleThreadPullRequests(thread.pullRequests ?? []).map((link) =>
      entryOf(link, chains),
    ),
    chains: chains.map((chain) => ({
      kind: chain.kind,
      numbers: chain.layers.map((layer) => layer.number),
    })),
  };
}

function projectForPullRequest(
  projects: ReadonlyArray<OrchestrationProjectShell>,
  target: { readonly host: string; readonly repository: string },
  preferred: OrchestrationProjectShell | undefined,
): OrchestrationProjectShell | undefined {
  // Match the guide service's host-level repository key, including Azure DevOps org/project/_git/repo.
  const matches = (project: OrchestrationProjectShell) => {
    const own = pullRequestSyncKey(
      { projectId: project.id, host: target.host, repository: target.repository, number: 1 },
      project.repositoryIdentity ?? undefined,
    );
    return (
      own !== null &&
      ownPullRequestRepositories(project.repositoryIdentity).some(
        ({ key }) => own.host === key.host && own.repository === key.repository,
      )
    );
  };
  if (preferred !== undefined && matches(preferred)) return preferred;
  return projects.find(matches);
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
  const git = yield* GitManager.GitManager;
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pullRequestSync = yield* Effect.serviceOption(
    PullRequestSyncReactor.PullRequestSyncReactor,
  );
  const requestPullRequestSync = (target: ResolvedTarget) =>
    Option.isNone(pullRequestSync) ? Effect.void : pullRequestSync.value.requestSync(target);

  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;

  let watchCall = 0;
  const activeWatchCalls = new Set<number>();
  const stopCalls = new Map<string, number>();
  const lastStops = new Map<
    string,
    { readonly call: number; readonly through: number; readonly endedStartedAt: string }
  >();
  const dispatchLocks = yield* KeyedLock.make<string>();

  const commandId = (tag: string, threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:${tag}:${threadId}:${uuid}`)),
    );

  const requireThread = Effect.fn("PullRequestsToolkit.requireThread")(function* (
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestListFailedError
      | typeof PullRequestWatchFailedError
      | typeof PullRequestCreateFailedError
      | typeof PullRequestReadFailedError,
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) {
      return yield* new PullRequestThreadRequiredError();
    }
    const thread = yield* engine.getThreadShell(threadId).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError((cause) => new Failure({ cause })),
    );
    if (Option.isNone(thread) || thread.value.deletedAt !== null) {
      return yield* threadNotFound(engine, threadId, `Thread ${threadId} was not found.`);
    }
    return thread.value;
  });

  const projectOf = (
    thread: OrchestrationV2ThreadShell,
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestWatchFailedError
      | typeof PullRequestCreateFailedError
      | typeof PullRequestReadFailedError,
  ) =>
    pullRequests
      .addressedProject(thread.projectId)
      .pipe(Effect.mapError((cause) => new Failure({ cause })));

  const dispatchFailure =
    (
      Failure:
        | typeof PullRequestLinkFailedError
        | typeof PullRequestUnlinkFailedError
        | typeof PullRequestWatchFailedError,
    ) =>
    <E>(
      cause: Cause.Cause<E>,
    ): Effect.Effect<
      never,
      PullRequestLinkFailedError | PullRequestUnlinkFailedError | PullRequestWatchFailedError
    > =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause as Cause.Cause<never>)
        : Effect.fail(new Failure({ cause }));

  const setWatching = Effect.fn("PullRequestsToolkit.setWatching")(function* (
    input: PullRequestTargetInput,
    watching: boolean,
  ) {
    const call = ++watchCall;
    activeWatchCalls.add(call);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        activeWatchCalls.delete(call);
        const oldest = activeWatchCalls.values().next().value ?? Infinity;
        for (const [key, stop] of stopCalls) if (stop < oldest) stopCalls.delete(key);
        for (const [key, stop] of lastStops) if (stop.through < oldest) lastStops.delete(key);
      }),
    );
    const thread = yield* requireThread(PullRequestWatchFailedError, input.threadId);
    const project = yield* projectOf(thread, PullRequestWatchFailedError);
    const target = namesPullRequest(input)
      ? yield* resolveTarget(input, project)
      : yield* resolveBranchTarget(thread, project, (ref) =>
          pullRequests
            .summary(ref)
            .pipe(Effect.mapError((cause) => new PullRequestWatchFailedError({ cause }))),
        );
    const visibleLinks = threadPullRequestsOf(thread).filter(
      (link) => link.source !== "stack-dismissed",
    );
    const before =
      visibleLinks.find((link) => threadPullRequestKeysEqual(link, target)) ??
      visibleLinks.find((link) => {
        const named = sourceControlDefinitions.parseChangeRequestUrl(link.url)?.link;
        return named !== undefined && threadPullRequestKeysEqual(named, target);
      });
    const identity = before ?? target;
    const watchedLink = (shell: Parameters<typeof threadPullRequestsOf>[0]) =>
      threadPullRequestsOf(shell).find(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, identity),
      );
    if (watching && thread.lineage.relationshipToParent === "subagent") {
      return yield* new PullRequestWatchFromSubagentError();
    }
    const wasWatching = before?.watch !== undefined;
    const alreadyEnded = (state: "merged" | "closed") => ({
      ...target,
      watching: false,
      wasWatching,
      state,
      next: `This PR is already ${state}, so there is nothing to watch. Report that and end your turn.`,
    });
    if (watching && before?.snapshot?.state === "merged") return alreadyEnded("merged");
    const summary =
      watching && !wasWatching
        ? yield* pullRequests
            .summary(
              { projectId: thread.projectId, ...target, allowStale: false },
              { recoverTransientFailure: false },
            )
            .pipe(
              Effect.catchTag("PullRequestOperationError", () => Effect.undefined),
              Effect.mapError((cause) => new PullRequestWatchFailedError({ cause })),
            )
        : undefined;
    if (summary?.state === "merged" || summary?.state === "closed") {
      return alreadyEnded(summary.state);
    }
    const id = yield* commandId("mcp-pr-watch", thread.id);
    const key = `${thread.id}\u0000${threadPullRequestKeyOf(identity)}`;
    const stopCall = stopCalls.get(key);
    if (watching && (stopCall ?? 0) > call) {
      const after = yield* requireThread(PullRequestWatchFailedError, thread.id);
      return { ...target, watching: watchedLink(after)?.watch !== undefined, wasWatching };
    }
    const stop = lastStops.get(key);
    const expectedEndedWatch =
      before?.watch !== undefined &&
      stop !== undefined &&
      stop.call < call &&
      stop.through >= call &&
      stop.endedStartedAt === before.watch.startedAt
        ? before.watch.startedAt
        : (before?.endedWatch?.startedAt ?? null);
    if (!watching) stopCalls.set(key, Math.max(stopCalls.get(key) ?? 0, call));
    const update = Effect.gen(function* () {
      if (watching && (stopCalls.get(key) ?? 0) > call) return;
      const result = yield* engine
        .dispatch({
          type: "thread.pull-request.watch",
          commandId: id,
          threadId: thread.id,
          host: identity.host,
          repository: identity.repository,
          number: identity.number,
          watching,
          ...(watching
            ? { link: { url: target.url, source: "agent" as const }, expectedEndedWatch }
            : {}),
        })
        .pipe(Effect.catchCause(dispatchFailure(PullRequestWatchFailedError)));
      if (watching || result.replayed) return;
      for (const { event } of result.storedEvents) {
        if (event.type !== "thread.pull-request-synced") continue;
        const link = watchedLink(event.payload);
        if (link?.watch === undefined && link?.endedWatch) {
          lastStops.set(key, {
            call,
            through: watchCall,
            endedStartedAt: link.endedWatch.startedAt,
          });
        }
      }
    });
    const after = yield* dispatchLocks.withLock(
      key,
      (watching ? update : Effect.uninterruptible(update)).pipe(
        Effect.andThen(requireThread(PullRequestWatchFailedError, thread.id)),
      ),
    );
    return {
      host: target.host,
      repository: target.repository,
      number: target.number,
      url: target.url,
      watching: watchedLink(after)?.watch !== undefined,
      wasWatching,
      ...(!watching && after.snoozedUntil != null
        ? {
            snoozedUntil: DateTime.formatIso(after.snoozedUntil),
            next: `This thread stays snoozed until ${DateTime.formatIso(after.snoozedUntil)}. If you hand the work back, say the thread is snoozed.`,
          }
        : {}),
      ...(summary?.checksState == null ? {} : { checksState: summary.checksState }),
      ...(summary?.checksState === "passing"
        ? {
            next: "Checks already pass on this head, so no wake will come for them. Act on that now; the watch still wakes you on later changes.",
          }
        : {}),
    };
  }, Effect.scoped);

  const locateAll = Effect.fn("PullRequestsToolkit.locateAll")(function* (
    targets: ReadonlyArray<Omit<PullRequestTargetInput, "threadId">>,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const callerThread =
      scope.thread === undefined
        ? undefined
        : yield* engine.getThreadShell(scope.thread.threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((shell) => shell ?? undefined),
          );
    const known = yield* projects
      .listShells()
      .pipe(Effect.mapError((cause) => new PullRequestListFailedError({ cause })));
    const callerProject =
      callerThread === undefined
        ? undefined
        : yield* pullRequests
            .addressedProject(callerThread.projectId)
            .pipe(Effect.mapError((cause) => new PullRequestListFailedError({ cause })));
    // A pull request named by host and repository builds its URL through the project that holds
    // it, which need not be the caller's.
    const urlProject = (input: PullRequestTargetInput) =>
      input.url === undefined && input.host !== undefined && input.repository !== undefined
        ? (projectForPullRequest(
            known,
            { host: input.host, repository: input.repository },
            callerProject,
          ) ?? callerProject)
        : callerProject;
    return yield* Effect.forEach(targets, (input) =>
      Effect.gen(function* () {
        const project = urlProject(input);
        const addressed =
          project === undefined || project === callerProject
            ? project
            : yield* pullRequests.addressedProject(project.id);
        return yield* resolveTarget(input, addressed);
      }).pipe(
        Effect.map((target) => ({
          input,
          target,
          project: projectForPullRequest(known, target, callerProject),
          failure: null,
        })),
        Effect.catch((error) =>
          Effect.succeed({ input, target: null, project: undefined, failure: error.message }),
        ),
      ),
    );
  });

  const guideReference = (
    project: OrchestrationProjectShell,
    target: { readonly host: string; readonly repository: string; readonly number: number },
  ) => ({
    projectId: project.id,
    host: target.host,
    repository: target.repository,
    number: target.number,
  });

  const locateCiTarget = Effect.fn("PullRequestsToolkit.locateCiTarget")(function* (
    input: PullRequestTargetInput,
  ) {
    const [entry] = yield* locateAll([input]);
    if (entry?.target === null) {
      return yield* new PullRequestCiFailedError({
        detail: entry.failure ?? "Could not resolve the pull request.",
      });
    }
    if (!entry?.target || !entry.project) {
      return yield* new PullRequestProjectNotFoundError({
        repository: entry?.target?.repository ?? input.repository ?? "",
      });
    }
    return { target: entry.target, ref: guideReference(entry.project, entry.target) };
  });

  const guideFailureDetail = (error: { readonly message: string }) =>
    "detail" in error && typeof error.detail === "string" ? error.detail : error.message;

  const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
    handle: (params: P) => Effect.Effect<A, E, R>,
  ) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

  /** Links the target unless the thread already holds it; answers whether it was linked before. */
  const linkToThread = Effect.fn("PullRequestsToolkit.linkToThread")(function* (
    thread: OrchestrationV2ThreadShell,
    target: ResolvedTarget,
    source: "agent" | "created",
  ) {
    if (
      threadPullRequestsOf(thread).some(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
      )
    ) {
      // The sweep skips settled threads, so a relink is how an agent refreshes a stale state.
      yield* requestPullRequestSync(target);
      return true;
    }
    yield* engine
      .dispatch({
        type: "thread.pull-request.link",
        commandId: yield* commandId("mcp-pr-link", thread.id),
        threadId: thread.id,
        host: target.host,
        repository: target.repository,
        number: target.number,
        url: target.url,
        source,
      })
      .pipe(Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)));
    return false;
  });

  const readDiff = Effect.fn("PullRequestsToolkit.readDiff")(function* (
    ref: PullRequestRef,
    headSha: string | null,
    cursor: string | undefined,
  ) {
    const diff = yield* pullRequests
      .diff({ ...ref, ...(cursor && { cursor }) })
      .pipe(
        Effect.mapError(
          (cause) => new PullRequestReadFailedError({ detail: cause.message, cause }),
        ),
      );
    const page = { truncated: diff.truncated, nextCursor: diff.nextCursor };
    const inline = { patch: diff.patch, ...page };
    const large = diff.patch.length > INLINE_PATCH_MAX_CHARS;
    const files =
      large || (diff.omittedFileStats?.length ?? 0) > 0
        ? patchFiles(diff.patch, diff.omittedFileStats)
        : undefined;
    if (!large) return files === undefined ? inline : { ...inline, files };
    if (Option.isNone(config)) return { ...inline, ...(files === undefined ? {} : { files }) };
    const name = patchFileName({ ...ref, headSha, cursor });
    return yield* savePatch(config.value.attachmentsDir, name, diff.patch).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.map((patchFile) => ({
        ...(files === undefined ? {} : { files }),
        patchFile,
        ...page,
      })),
      Effect.catch((cause) =>
        Effect.logWarning("Could not save the pull request diff", { cause }).pipe(
          Effect.as(files === undefined ? inline : { ...inline, files }),
        ),
      ),
    );
  });

  /** The PR the input names, or the thread's branch PR when it names none. */
  const readTarget = Effect.fn("PullRequestsToolkit.readTarget")(function* (
    input: PullRequestTargetInput,
    thread: OrchestrationV2ThreadShell,
    project: OrchestrationProjectShell | undefined,
  ) {
    if (input.url === undefined && input.number !== undefined) {
      const host = (input.host ?? projectHostAndProvider(project).host)?.toLowerCase();
      const matches = visibleThreadPullRequests(threadPullRequestsOf(thread)).filter(
        (link) =>
          link.number === input.number &&
          (host === undefined || link.host.toLowerCase() === host) &&
          (input.repository === undefined ||
            link.repository.toLowerCase() === input.repository.toLowerCase()),
      );
      if (matches.length === 1 && matches[0] !== undefined) {
        return yield* resolveTarget({ url: matches[0].url }, project);
      }
    }
    if (namesPullRequest(input)) {
      return yield* resolveTarget(input, project);
    }
    return yield* resolveBranchTarget(thread, project, (ref) =>
      pullRequests
        .summary(ref)
        .pipe(Effect.mapError((cause) => new PullRequestReadFailedError({ cause }))),
    );
  });

  return {
    link_pull_request: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestLinkFailedError, input.threadId);
        const next =
          thread.lineage.relationshipToParent === "subagent"
            ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
            : {};
        const project = yield* projectOf(thread, PullRequestLinkFailedError);
        const target = yield* resolveTarget(input, project);
        const alreadyLinked = yield* linkToThread(thread, target, "agent");
        return { ...target, alreadyLinked, ...next };
      }),
    ),
    link_pull_requests: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestLinkFailedError, input.threadId);
        const targets: Array<ResolvedTarget> = [];
        const invalidUrls: Array<string> = [];
        for (const url of input.urls) {
          const target = yield* resolveTarget({ url }, undefined).pipe(Effect.option);
          if (Option.isNone(target)) invalidUrls.push(url);
          else if (!targets.some((seen) => threadPullRequestKeysEqual(seen, target.value)))
            targets.push(target.value);
        }
        const links = threadPullRequestsOf(thread);
        const isLinked = (target: ResolvedTarget) =>
          links.some(
            (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
          );
        const fresh = targets.filter((target) => !isLinked(target));
        const alreadyLinked = targets.filter(isLinked);
        yield* Effect.forEach(fresh, (target) =>
          Effect.gen(function* () {
            yield* engine.dispatch({
              type: "thread.pull-request.link",
              commandId: yield* commandId("mcp-pr-link", thread.id),
              threadId: thread.id,
              host: target.host,
              repository: target.repository,
              number: target.number,
              url: target.url,
              source: "agent",
            });
          }).pipe(Effect.catchCause(dispatchFailure(PullRequestLinkFailedError))),
        );
        yield* Effect.forEach(alreadyLinked, requestPullRequestSync, { discard: true });
        const byRepository = (prs: ReadonlyArray<ResolvedTarget>) =>
          [...Map.groupBy(prs, (pr) => `${pr.host}/${pr.repository}`).values()].map((group) => ({
            host: group[0]!.host,
            repository: group[0]!.repository,
            numbers: group.map((pr) => pr.number),
          }));
        return {
          linked: byRepository(fresh),
          alreadyLinked: byRepository(alreadyLinked),
          linkedCount: targets.length,
          ...(invalidUrls.length > 0 ? { invalidUrls } : {}),
          ...(thread.lineage.relationshipToParent === "subagent"
            ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
            : {}),
        };
      }),
    ),
    unlink_pull_request: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestUnlinkFailedError, input.threadId);
        const project = yield* projectOf(thread, PullRequestUnlinkFailedError);
        const target = yield* resolveTarget(input, project);
        if (
          !threadPullRequestsOf(thread).some(
            (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
          )
        )
          return {
            host: target.host,
            repository: target.repository,
            number: target.number,
            wasLinked: false,
          };
        const wasLinked = yield* engine
          .dispatch({
            type: "thread.pull-request.unlink",
            commandId: yield* commandId("mcp-pr-unlink", thread.id),
            threadId: thread.id,
            host: target.host,
            repository: target.repository,
            number: target.number,
          })
          .pipe(
            Effect.as(true),

            Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError)),
          );
        return {
          host: target.host,
          repository: target.repository,
          number: target.number,
          wasLinked,
        };
      }),
    ),
    unlink_pull_requests: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestUnlinkFailedError, input.threadId);
        const visible = visibleThreadPullRequests(threadPullRequestsOf(thread));
        const matching = visible.flatMap((link) => {
          const state = link.snapshot?.state;
          return state !== undefined && input.states.includes(state)
            ? [{ ...normalizeThreadPullRequestKey(link), state }]
            : [];
        });
        yield* Effect.forEach(matching, ({ host, repository, number }) =>
          Effect.gen(function* () {
            yield* engine.dispatch({
              type: "thread.pull-request.unlink",
              commandId: yield* commandId("mcp-pr-unlink", thread.id),
              threadId: thread.id,
              host,
              repository,
              number,
            });
          }).pipe(Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError))),
        );
        // Numbers grouped by repository and state keep a large batch's result small.
        const groups = Map.groupBy(matching, (pr) => `${pr.host}/${pr.repository}/${pr.state}`);
        return {
          unlinked: [...groups.values()].map((prs) => ({
            host: prs[0]!.host,
            repository: prs[0]!.repository,
            state: prs[0]!.state,
            numbers: prs.map((pr) => pr.number),
          })),
          unlinkedCount: matching.length,
          remaining: visible.length - matching.length,
        };
      }),
    ),
    list_thread_pull_requests: McpToolAccess.reads((input) =>
      requireThread(PullRequestListFailedError, input.threadId).pipe(
        Effect.map(listThreadPullRequests),
      ),
    ),
    pull_request_read: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestReadFailedError, input.threadId);
        const project = yield* projectOf(thread, PullRequestReadFailedError);
        const target = yield* readTarget(input, thread, project);
        if (project === undefined) {
          return yield* new PullRequestProjectNotFoundError({ repository: target.repository });
        }
        const reference = {
          projectId: project.id,
          host: target.host,
          repository: target.repository,
          number: target.number,
        };
        const detail = yield* git
          .pullRequestDetail({
            cwd: thread.worktreePath ?? project.workspaceRoot,
            reference,
          })
          .pipe(
            Effect.mapError(
              (cause) => new PullRequestReadFailedError({ detail: cause.message, cause }),
            ),
          );
        return {
          host: target.host,
          repository: target.repository,
          number: target.number,
          url: target.url,
          state: detail.state,
          isDraft: detail.isDraft,
          title: detail.title,
          body: detail.body,
          headBranch: detail.headBranch,
          baseBranch: detail.baseBranch,
          headSha: detail.headSha ?? null,
          labels: detail.labels.map((label) => label.name),
          mergeability: detail.mergeability,
          additions: detail.additions,
          deletions: detail.deletions,
          changedFiles: detail.changedFiles,
          updatedAt: detail.updatedAt,
          ...((input.include?.includes("diff") || input.cursor !== undefined) && {
            diff: yield* readDiff(reference, detail.headSha ?? null, input.cursor),
          }),
        };
      }),
    ),
    pull_request_create: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(PullRequestCreateFailedError, input.threadId);
        const project = yield* projectOf(thread, PullRequestCreateFailedError);
        if (project === undefined) {
          return yield* new PullRequestCreateFailedError({
            detail:
              "This thread's project has no recognised source-control host to open a pull request on.",
          });
        }
        const created = yield* git
          .createPullRequest({
            cwd: thread.worktreePath ?? project.workspaceRoot,
            headBranch: input.head,
            projectId: project.id,
            title: input.title,
            body: input.body,
            baseBranch: input.base,
            draft: input.draft,
            labels: input.labels,
          })
          .pipe(
            Effect.mapError((error) =>
              isPullRequestNotOpened(error)
                ? new PullRequestCreateFailedError({
                    detail: `${error.message} ${error.cause.message}`,
                    cause: error,
                  })
                : new PullRequestCreateFailedError({ detail: error.message, cause: error }),
            ),
          );
        if (created.url === undefined) {
          return yield* new PullRequestCreateFailedError({
            detail: `The host accepted the PR but does not list it yet. Find it on the host.${created.notDrafted === undefined ? "" : " It was not made a draft."}`,
          });
        }
        const target = yield* resolveTarget({ url: created.url }, project);
        yield* linkToThread(thread, target, "created");
        // The pull request is open by now, so what could not be done to it is only noted.
        const notes = [
          ...(created.labelsAdded === false ? [LABELS_NOT_ADDED] : []),
          ...(created.notDrafted === undefined
            ? []
            : [
                `It is open, and was not made a draft: ${created.notDrafted} Say so, and leave it open.`,
              ]),
        ];
        return {
          host: target.host,
          repository: target.repository,
          number: target.number,
          url: target.url,
          headBranch: created.headBranch,
          created: created.status === "created",
          ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
          ...(thread.lineage.relationshipToParent === "subagent"
            ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
            : {}),
        };
      }),
    ),
    watch_pull_request: writesThread((input) => setWatching(input, true)),
    unwatch_pull_request: writesThread((input) => setWatching(input, false)),
    ci_logs: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { target, ref } = yield* locateCiTarget(input);
        const checks = yield* pullRequests
          .checkLogs({
            ...ref,
            tailLines: input.tailLines ?? 200,
            ...(input.check === undefined ? {} : { check: input.check }),
          })
          .pipe(
            Effect.mapError(
              (cause) => new PullRequestCiFailedError({ detail: guideFailureDetail(cause), cause }),
            ),
          );
        return { ...target, checks };
      }),
    ),
    ci_rerun: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const { target, ref } = yield* locateCiTarget(input);
        const checks = yield* pullRequests
          .rerunChecks({
            ...ref,
            ...(input.check === undefined ? {} : { check: input.check }),
          })
          .pipe(
            Effect.mapError(
              (cause) => new PullRequestCiFailedError({ detail: guideFailureDetail(cause), cause }),
            ),
          );
        return { ...target, checks };
      }),
    ),
    write_pull_request_guides: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const located = yield* locateAll(input.pullRequests);
        const guides = yield* Effect.forEach(
          located,
          (entry) =>
            Effect.gen(function* () {
              if (entry.target === null) {
                return {
                  host: entry.input.host ?? "",
                  repository: entry.input.repository ?? "",
                  number: entry.input.number ?? 0,
                  url: entry.input.url ?? "",
                  outcome: "failed" as const,
                  detail: entry.failure,
                };
              }
              const identity = {
                host: entry.target.host,
                repository: entry.target.repository,
                number: entry.target.number,
                url: entry.target.url,
              };
              if (entry.project === undefined) {
                return {
                  ...identity,
                  outcome: "failed" as const,
                  detail: new PullRequestProjectNotFoundError({
                    repository: entry.target.repository,
                  }).message,
                };
              }
              return yield* reviewGuides.generate(guideReference(entry.project, entry.target)).pipe(
                Effect.map((result) => ({
                  ...identity,
                  outcome: result.started ? ("started" as const) : ("running" as const),
                  detail: null,
                })),
                Effect.catch((error) =>
                  Effect.succeed({
                    ...identity,
                    outcome: "failed" as const,
                    detail: guideFailureDetail(error),
                  }),
                ),
              );
            }),
          { concurrency: 4 },
        );
        return { guides };
      }),
    ),
    read_pull_request_guide: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
        let named: Parameters<typeof locateAll>[0][number] = input;
        if (scope.thread !== undefined && !namesPullRequest(input)) {
          const thread = yield* requireThread(PullRequestReadFailedError, undefined);
          named = yield* resolveBranchTarget(
            thread,
            yield* projectOf(thread, PullRequestReadFailedError),
            (ref) =>
              pullRequests
                .summary(ref)
                .pipe(Effect.mapError((cause) => new PullRequestReadFailedError({ cause }))),
          );
        }
        const [entry] = yield* locateAll([named]);
        if (entry !== undefined && entry.target === null) {
          return yield* new PullRequestGuideFailedError({ detail: entry.failure ?? "" });
        }
        if (entry === undefined || entry.target === null || entry.project === undefined) {
          return yield* new PullRequestProjectNotFoundError({
            repository: entry?.target.repository ?? input.repository ?? "",
          });
        }
        const result = yield* reviewGuides.get(guideReference(entry.project, entry.target)).pipe(
          Effect.mapError(
            (error) =>
              new PullRequestGuideFailedError({
                detail: guideFailureDetail(error),
                cause: error,
              }),
          ),
        );
        return {
          host: entry.target.host,
          repository: entry.target.repository,
          number: entry.target.number,
          url: entry.target.url,
          guide: result.guide,
          run: result.run,
          currentHeadSha: result.currentHeadSha,
          stale:
            result.guide !== null &&
            result.currentHeadSha !== null &&
            result.guide.headSha !== result.currentHeadSha,
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof PullRequestsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(PullRequestsToolkit, make);
