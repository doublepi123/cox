import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ServerCommand as OrchestrationCommand,
  PullRequestOperationError,
  type OrchestrationProjectShell,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestReviewGuideResult,
  type ThreadPullRequestLink,
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../../../config.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as GitManager from "../../../git/GitManager.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as PullRequestSyncReactor from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import {
  type PullRequestTestThread,
  v2PullRequestThread,
} from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as PullRequestReviewGuideService from "../../../pullRequest/PullRequestReviewGuideService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { listThreadPullRequests } from "./handlers.ts";
import * as PullRequestsHandlers from "./handlers.ts";
import { CHILD_PULL_REQUEST_REPORT_NEXT, PullRequestsToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(7));

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
  insideThread = true,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: insideThread
    ? {
        threadId: THREAD_ID,
        providerSessionId: "provider-session-1",
        providerInstanceId: ProviderInstanceId.make("codex"),
      }
    : undefined,
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

function makeProject(
  repositoryIdentity: OrchestrationProjectShell["repositoryIdentity"] = {
    canonicalKey: "github.com/t3tools/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:T3Tools/T3Code.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "T3Tools/T3Code",
    owner: "T3Tools",
    name: "T3Code",
  },
): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function makeThread(pullRequests: ReadonlyArray<ThreadPullRequestLink>): PullRequestTestThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
  };
}

function makeLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> & {
    readonly headBranch?: string;
    readonly baseBranch?: string;
  } = {},
): ThreadPullRequestLink {
  const { headBranch, baseBranch, ...rest } = overrides;
  return {
    host: "github.com",
    repository: "t3tools/t3code",
    number,
    url: `https://github.com/t3tools/t3code/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot:
      headBranch === undefined
        ? null
        : {
            state: "open",
            title: `PR ${number}`,
            headBranch,
            baseBranch: baseBranch ?? "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-08-27T00:00:00.000Z",
          },
    stack: null,
    ...rest,
  };
}

interface HarnessOptions {
  readonly baseDir?: string;
  readonly diff?: PullRequestService.PullRequestService["Service"]["diff"];
  readonly summary?: PullRequestService.PullRequestService["Service"]["summary"];
  readonly thread?: PullRequestTestThread | null;
  readonly project?: OrchestrationProjectShell | null;
  readonly reject?: (command: OrchestrationCommand) => string | null;
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly git?: Partial<GitManager.GitManager["Service"]>;
  readonly generate?: (
    input: PullRequestRef,
  ) => Effect.Effect<
    PullRequestReviewGuideResult & { started: boolean },
    PullRequestOperationError
  >;
}

const NO_GUIDE: PullRequestReviewGuideResult = { guide: null, run: null, currentHeadSha: "head-1" };

const OPEN_PR = {
  url: "https://github.com/t3tools/t3code/pull/43",
  baseBranch: "main",
  headBranch: "tools",
  number: 43,
};

const DETAIL = {
  state: "open",
  isDraft: false,
  title: "Add tools",
  body: "Adds tools.",
  headBranch: "tools",
  baseBranch: "main",
  headSha: "abc123",
  labels: [{ name: "skip", color: null }],
  mergeability: "mergeable",
  additions: 1,
  deletions: 2,
  changedFiles: 3,
  updatedAt: "2026-11-30T00:00:00.000Z",
} as unknown as PullRequestDetail;

const makeHarness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
    const guideRequests = yield* Ref.make<ReadonlyArray<PullRequestRef>>([]);
    const syncRequests = yield* Ref.make<ReadonlyArray<number>>([]);
    const thread = options.thread === undefined ? makeThread([]) : options.thread;
    const project = options.project === undefined ? makeProject() : options.project;
    const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) =>
      Effect.gen(function* () {
        const rejection = options.reject?.(command) ?? null;
        if (rejection !== null)
          return yield* new Orchestrator.OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: rejection,
          });
        yield* Ref.update(commands, (recorded) => [...recorded, command]);
        return { sequence: 1, storedEvents: [] };
      });
    const layerDependencies = Layer.mergeAll(
      Layer.succeed(
        PullRequestSyncReactor.PullRequestSyncReactor,
        PullRequestSyncReactor.PullRequestSyncReactor.of({
          start: () => Effect.die("unused"),
          drain: Effect.void,
          requestSync: (key) => Ref.update(syncRequests, (recorded) => [...recorded, key.number]),
        }),
      ),
      Layer.mock(ProjectService.ProjectService)({
        getShell: () => Effect.succeed(Option.fromNullishOr(project)),
        listShells: () => Effect.succeed(options.projects ?? (project ? [project] : [])),
      }),
      Layer.mock(PullRequestService.PullRequestService)({
        ...(options.diff && { diff: options.diff }),
        addressedProject: (id) =>
          Effect.succeed(
            (options.projects ?? (project ? [project] : [])).find((item) => item.id === id),
          ),
        summary:
          options.summary ??
          (() =>
            Effect.fail(
              new PullRequestOperationError({
                operation: "summary",
                detail: "Unavailable in fixture",
              }),
            )),
        detail: () =>
          Effect.fail(
            new PullRequestOperationError({
              operation: "detail",
              detail: "Unavailable in fixture",
            }),
          ),
      }),
      Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({
        get: () => Effect.succeed(NO_GUIDE),
        generate: (input) =>
          Ref.update(guideRequests, (recorded) => [...recorded, input]).pipe(
            Effect.andThen(
              options.generate?.(input) ??
                Effect.succeed({
                  ...NO_GUIDE,
                  run: {
                    _tag: "Running" as const,
                    headSha: "head-1",
                    startedAt: "2026-10-11T00:00:00.000Z",
                  },
                  started: true,
                }),
            ),
          ),
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadShell: (id) =>
          Effect.succeed(id === thread?.id ? v2PullRequestThread(thread) : null),
        dispatch,
      }),
      Layer.mock(GitManager.GitManager)(options.git ?? {}),
      Layer.succeed(SecureRandom.SecureRandom, testCrypto),
      McpToolAccessTestkit.liveThreadsLayer,
      options.baseDir === undefined
        ? NodeServices.layer
        : ServerConfig.layerTest("/workspace", options.baseDir).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
    );
    const toolkit = yield* PullRequestsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer).pipe(
          Layer.provide(layerDependencies),
        ),
      ),
    );
    const call = <Name extends keyof typeof PullRequestsToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
      capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["pull-requests"],
      insideThread = true,
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map(
          (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof PullRequestsToolkit.tools)[Name]>,
        ),
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          invocation(capabilities, insideThread),
        ),
        Effect.provide(layerDependencies),
      );
    return { commands, guideRequests, syncRequests, call };
  });

describe("pull request toolkit handlers", () => {
  it.effect("says when repository is not owner/repo on a known host", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ project: makeProject() });
      const error = yield* harness
        .call("link_pull_request", { repository: "github.com/org/repo", number: 1 })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestRepositoryInvalidError" });
      expect(error.message).toContain("owner/repo");
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );
  it.effect("refuses a credential without the pull-requests capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_pull_requests", {}, ["preview"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "McpCapabilityUnavailableError",
        capability: "pull-requests",
        threadId: THREAD_ID,
      });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("points a bare thread uuid at the mcp: thread it belongs to", () =>
    Effect.gen(function* () {
      const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
      const harness = yield* makeHarness({
        thread: { ...makeThread([]), id: ThreadId.make(`mcp:${bareId}`) },
      });
      const error = yield* harness
        .call("link_pull_request", { threadId: bareId, number: 123 })
        .pipe(Effect.flip);
      expect(error.message).toBe(`Thread ${bareId} was not found. Did you mean \`mcp:${bareId}\`?`);
      expect(error).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "thread_not_found" });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
      });
      expect(result).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 123,
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.pull-request.link",
          threadId: THREAD_ID,
          host: "github.com",
          repository: "t3tools/t3code",
          number: 123,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect("watching an unlinked pull request links it first", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("watch_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/9",
      });
      expect(result).toMatchObject({ number: 9, watching: false, wasWatching: false });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.pull-request.watch",
          number: 9,
          watching: true,
          link: { url: "https://github.com/t3tools/t3code/pull/9", source: "agent" },
        },
      ]);
    }),
  );

  it.effect("watches and unwatches the branch PR when the call names none", () =>
    Effect.gen(function* () {
      const branchThread = {
        ...makeThread([]),
        branch: "tools",
        branchPullRequest: {
          projectId: PROJECT_ID,
          repository: "t3tools/t3code",
          number: 42,
          url: "https://github.com/t3tools/t3code/pull/42",
        },
      };
      const harness = yield* makeHarness({ thread: branchThread });
      expect(yield* harness.call("watch_pull_request", {})).toMatchObject({ number: 42 });
      expect(yield* harness.call("unwatch_pull_request", {})).toMatchObject({ number: 42 });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", number: 42, watching: true },
        { type: "thread.pull-request.watch", number: 42, watching: false },
      ]);

      // A repository alone names no pull request, and may not be the branch's.
      expect(
        yield* harness.call("unwatch_pull_request", { repository: "acme/web" }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "PullRequestTargetIncompleteError" });

      const none = yield* makeHarness({ thread: makeThread([]) });
      expect(yield* none.call("unwatch_pull_request", {}).pipe(Effect.flip)).toMatchObject({
        _tag: "PullRequestBranchHasNoneError",
      });
    }),
  );

  it.effect("keeps a watch stopped when its first host read completes after unwatching", () =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        summary: () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(
              Effect.fail(
                new PullRequestOperationError({
                  operation: "summary",
                  detail: "Unavailable in fixture",
                }),
              ),
            ),
          ),
      });
      const target = { repository: "t3tools/t3code", number: 9 };
      const starting = yield* harness.call("watch_pull_request", target).pipe(Effect.forkChild);
      yield* Deferred.await(reading);
      yield* harness.call("unwatch_pull_request", target);
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(starting)).watching).toBe(false);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", watching: false },
      ]);

      yield* harness.call("watch_pull_request", target);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", watching: false },
        { type: "thread.pull-request.watch", watching: true },
      ]);
    }),
  );

  it.effect("reports passing checks when a watch starts", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        summary: (target) =>
          Effect.succeed({
            provider: SourceControlProviderKind.make("github"),
            projectId: target.projectId,
            repository: "t3tools/t3code",
            number: 9,
            title: "Passing PR",
            url: "https://github.com/t3tools/t3code/pull/9",
            state: "open",
            headBranch: "feature",
            baseBranch: "main",
            updatedAt: "2026-08-01T00:00:00.000Z",
            checksState: "passing",
          }),
      });
      const result = yield* harness.call("watch_pull_request", {
        repository: "t3tools/t3code",
        number: 9,
      });
      expect(result.checksState).toBe("passing");
      expect(result.next).toContain("no wake will come");
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", watching: true },
      ]);
    }),
  );

  it.effect("reports an already merged pull request and stops an existing watch", () =>
    Effect.gen(function* () {
      const watch = {
        startedAt: "2026-08-20T00:00:00.000Z",
        headSha: null,
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: "2026-08-20T00:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const merged = makeLink(1, { headBranch: "done" });
      const harness = yield* makeHarness({
        thread: makeThread([
          { ...merged, snapshot: merged.snapshot && { ...merged.snapshot, state: "merged" } },
          makeLink(2, { headBranch: "idle" }),
          makeLink(3, { headBranch: "watched", watch }),
        ]),
      });
      const result = yield* harness.call("watch_pull_request", {
        repository: "t3tools/t3code",
        number: 1,
      });
      expect(result).toMatchObject({ state: "merged", watching: false, wasWatching: false });
      expect(result.next).toContain("already merged");
      expect(
        yield* harness.call("unwatch_pull_request", { repository: "t3tools/t3code", number: 3 }),
      ).toMatchObject({ wasWatching: true });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", number: 3, watching: false },
      ]);
    }),
  );

  it.effect("watches a pull request saved as closed, since it may have reopened", () =>
    Effect.gen(function* () {
      const closed = makeLink(1, { headBranch: "closed" });
      const harness = yield* makeHarness({
        thread: makeThread([
          { ...closed, snapshot: closed.snapshot && { ...closed.snapshot, state: "closed" } },
        ]),
      });
      yield* harness.call("watch_pull_request", { repository: "t3tools/t3code", number: 1 });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", number: 1, watching: true },
      ]);
    }),
  );

  it.effect("refuses a watch from a subagent thread, whose parent owns the pull request", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: {
          ...makeThread([makeLink(1, { headBranch: "feature" })]),
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        },
      });
      const error = yield* harness
        .call("watch_pull_request", { repository: "t3tools/t3code", number: 1 })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestWatchFromSubagentError" });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("asks a subagent thread to end with its PR report after it links", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: {
          ...makeThread([]),
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        },
      });
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/124",
      });
      expect(result).toMatchObject({ number: 124, next: CHILD_PULL_REQUEST_REPORT_NEXT });
    }),
  );

  it.effect("canonicalizes GitCafe links independently of the thread's project host", () =>
    Effect.gen(function* () {
      for (const host of ["git.cafe", "staging.git.cafe"]) {
        for (const project of [makeProject(), makeProject(null)]) {
          for (const target of [
            { host, repository: "PingDotGG/T3Code", number: 21353 },
            { url: `https://${host}/PingDotGG/T3Code/pull/21353` },
            { url: `https://${host}/PingDotGG/T3Code/pulls/21353` },
          ]) {
            const harness = yield* makeHarness({ project });
            const result = yield* harness.call("link_pull_request", target);
            const url = `https://${host}/pingdotgg/t3code/pulls/21353`;
            expect(result).toMatchObject({
              host,
              repository: "pingdotgg/t3code",
              number: 21353,
              url,
            });
            expect(yield* Ref.get(harness.commands)).toMatchObject([
              {
                type: "thread.pull-request.link",
                host,
                repository: "pingdotgg/t3code",
                number: 21353,
                url,
              },
            ]);
          }
        }
      }
    }),
  );

  it.effect("links an Azure PR by bare repository name and number", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "dev.azure.com/contoso/project/_git/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://contoso@dev.azure.com/contoso/project/_git/repo",
          },
          provider: SourceControlProviderKind.make("azure-devops"),
          displayName: "contoso/project/_git/repo",
          owner: "contoso",
          name: "repo",
        }),
      });
      expect(
        yield* harness.call("link_pull_request", { repository: "repo", number: 123 }),
      ).toMatchObject({
        host: "dev.azure.com",
        repository: "contoso/project/_git/repo",
        number: 123,
        url: "https://dev.azure.com/contoso/project/_git/repo/pullrequest/123",
      });
    }),
  );

  it.effect("builds the URL in the project host's own shape", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "gitlab.com/group/sub/project",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "git@gitlab.com:group/sub/project.git",
          },
          provider: SourceControlProviderKind.make("gitlab"),
          displayName: "group/sub/project",
        }),
      });
      const result = yield* harness.call("link_pull_request", {
        repository: "group/sub/project",
        number: 42,
      });
      expect(result.url).toBe("https://gitlab.com/group/sub/project/-/merge_requests/42");
      expect(result.host).toBe("gitlab.com");
      const other = yield* harness.call("link_pull_request", {
        host: "gitlab.example.test",
        repository: "team/repo",
        number: 7,
      });
      expect(other.url).toBe("https://gitlab.example.test/team/repo/-/merge_requests/7");
      const onGitHub = yield* harness.call("link_pull_request", {
        host: "github.com",
        repository: "acme/web",
        number: 9,
      });
      expect(onGitHub.url).toBe("https://github.com/acme/web/pull/9");
    }),
  );

  it.effect("links a URL but not a bare number when the project's host is unknown", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "scm.example.test/tfs/collection/project/_git/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "http://dummy:secret@scm.example.test:8080/tfs/Collection/Project/_git/Repo",
          },
          provider: SourceControlProviderKind.make("unknown"),
          displayName: "tfs/collection/project/_git/repo",
        }),
      });
      const error = yield* harness
        .call("link_pull_request", { repository: "tfs/Collection/Project/_git/Repo", number: 124 })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestUrlUnavailableError" });

      const supplied = "https://scm.example.test/tfs/Collection/Project/_git/Repo/pullrequest/123";
      const fromUrl = yield* harness.call("link_pull_request", { url: supplied });
      expect(fromUrl).toEqual({
        host: "scm.example.test",
        repository: "tfs/collection/project/_git/repo",
        number: 123,
        url: supplied,
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.link", number: 123, url: supplied },
      ]);
    }),
  );

  it.effect("treats a duplicate link as alreadyLinked and refreshes its state", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(123)]),
        reject: (command) =>
          command.type === "thread.pull-request.link" ? "already linked" : null,
      });
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/123",
      });
      expect(result.alreadyLinked).toBe(true);
      // regression: #58810 a settled thread's link kept the state it had at settle time
      expect(yield* Ref.get(harness.syncRequests)).toEqual([123]);
    }),
  );

  it.effect("unlinks a linked pull request and reports a missing one as wasLinked=false", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(5)]),
        reject: (command) =>
          command.type === "thread.pull-request.unlink" && command.number !== 5
            ? "not linked"
            : null,
      });
      const linked = yield* harness.call("unlink_pull_request", {
        repository: "t3tools/t3code",
        number: 5,
      });
      expect(linked).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 5,
        wasLinked: true,
      });
      const missing = yield* harness.call("unlink_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/9",
      });
      expect(missing.wasLinked).toBe(false);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.unlink", number: 5 },
      ]);
    }),
  );

  it.effect("reports a dismissed stack member as already unlinked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(9, { source: "stack-dismissed" })]),
      });
      const result = yield* harness.call("unlink_pull_request", {
        repository: "t3tools/t3code",
        number: 9,
      });
      expect(result.wasLinked).toBe(false);
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("unlinks a PR named by number alone in the project's repository", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ thread: makeThread([makeLink(5)]) });
      expect(yield* harness.call("unlink_pull_request", { number: 5 })).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 5,
        wasLinked: true,
      });
      expect(
        yield* harness
          .call("unlink_pull_request", { host: "gitlab.com", number: 5 })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "PullRequestTargetIncompleteError" });
    }),
  );

  it.effect("links several pull requests in one call", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(1), { ...makeLink(2), source: "stack-dismissed" }]),
      });
      const url = (number: number) => `https://github.com/t3tools/t3code/pull/${number}`;
      const result = yield* harness.call("link_pull_requests", {
        urls: [url(1), url(2), url(3), url(3), "https://example.com/not-a-pr"],
      });
      expect(result).toEqual({
        linked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [2, 3] }],
        alreadyLinked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [1] }],
        linkedCount: 3,
        invalidUrls: ["https://example.com/not-a-pr"],
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.link", number: 2, source: "agent" },
        { type: "thread.pull-request.link", number: 3, source: "agent" },
      ]);
      expect(yield* Ref.get(harness.syncRequests)).toEqual([1]);
    }),
  );

  it.effect("unlinks every visible pull request in the given states in one call", () =>
    Effect.gen(function* () {
      const withState = (number: number, state: "open" | "closed" | "merged") => {
        const link = makeLink(number, { headBranch: `branch-${number}` });
        return { ...link, snapshot: { ...link.snapshot!, state } };
      };
      const harness = yield* makeHarness({
        thread: makeThread([
          withState(1, "merged"),
          withState(2, "open"),
          withState(3, "closed"),
          makeLink(4),
          { ...withState(5, "merged"), source: "stack-dismissed" },
        ]),
      });
      const result = yield* harness.call("unlink_pull_requests", {
        states: ["closed", "merged"],
      });
      expect(result).toEqual({
        unlinked: [
          { host: "github.com", repository: "t3tools/t3code", state: "merged", numbers: [1] },
          { host: "github.com", repository: "t3tools/t3code", state: "closed", numbers: [3] },
        ],
        unlinkedCount: 2,
        remaining: 2,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.unlink", number: 1 },
        { type: "thread.pull-request.unlink", number: 3 },
      ]);
    }),
  );

  describe("pull_request_create", () => {
    it.effect("pushes and opens the PR from this thread's checkout, then links it", () =>
      Effect.gen(function* () {
        const asked: Array<Parameters<GitManager.GitManager["Service"]["createPullRequest"]>[0]> =
          [];
        const harness = yield* makeHarness({
          thread: { ...makeThread([]), branch: "tools", worktreePath: "/workspace/worktree" },
          git: {
            createPullRequest: (input) =>
              Effect.sync(() => {
                asked.push(input);
                return {
                  status: "created" as const,
                  ...OPEN_PR,
                  title: input.title,
                };
              }),
          },
        });
        const result = yield* harness.call("pull_request_create", {
          title: "Add tools",
          body: "Adds tools.",
          base: "main",
          head: "tools",
        });
        expect(result).toEqual({
          host: "github.com",
          repository: "t3tools/t3code",
          number: 43,
          url: OPEN_PR.url,
          headBranch: "tools",
          created: true,
        });
        expect(asked).toEqual([
          {
            cwd: "/workspace/worktree",
            headBranch: "tools",
            projectId: PROJECT_ID,
            title: "Add tools",
            body: "Adds tools.",
            baseBranch: "main",
          },
        ]);
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.link", number: 43, source: "created" },
        ]);
      }),
    );

    it.effect("returns the branch's open PR without linking it twice", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: makeThread([makeLink(43, { headBranch: "tools", source: "created" })]),
          git: {
            createPullRequest: () =>
              Effect.succeed({
                status: "opened_existing" as const,
                ...OPEN_PR,
                title: "Add tools",
              }),
          },
        });
        expect(
          yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." }),
        ).toMatchObject({ number: 43, created: false });
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
    );

    it.effect("links the PR it opened and says when its labels were not added", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: makeThread([]),
          git: {
            createPullRequest: (input) =>
              Effect.succeed({
                status: "created" as const,
                ...OPEN_PR,
                title: input.title,
                labelsAdded: false,
              }),
          },
        });
        const result = yield* harness.call("pull_request_create", {
          title: "Add tools",
          body: "Adds tools.",
          labels: ["skip"],
        });
        expect(result).toMatchObject({ number: 43, note: expect.stringContaining("labels") });
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.link", number: 43, source: "created" },
        ]);
      }),
    );

    it.effect("links the PR it opened and says when it could not be made a draft", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: makeThread([]),
          git: {
            createPullRequest: () =>
              Effect.succeed({
                status: "created" as const,
                ...OPEN_PR,
                title: "Add tools",
                notDrafted: "This host cannot draft a change request.",
              }),
          },
        });
        const result = yield* harness.call("pull_request_create", {
          title: "Add tools",
          body: "Adds tools.",
          draft: true,
        });
        expect(result).toMatchObject({
          number: 43,
          url: OPEN_PR.url,
          created: true,
          note: "It is open, and was not made a draft: This host cannot draft a change request. Say so, and leave it open.",
        });
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.link", number: 43, source: "created" },
        ]);
      }),
    );

    it.effect("says when the host accepted the PR but does not list it yet", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: makeThread([]),
          git: {
            createPullRequest: () =>
              Effect.succeed({
                status: "created" as const,
                baseBranch: "main",
                headBranch: "tools",
                title: "Add tools",
                notDrafted: "The host does not list it yet.",
              }),
          },
        });
        const error = yield* harness
          .call("pull_request_create", { title: "Add tools", body: "Adds tools.", draft: true })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PullRequestCreateFailedError" });
        expect(error.message).toBe(
          "The host accepted the PR but does not list it yet. Find it on the host. It was not made a draft.",
        );
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
    );

    it.effect("says the branch was pushed and why the PR did not open", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: makeThread([]),
          git: {
            createPullRequest: () =>
              Effect.fail(
                new GitManager.GitPullRequestNotOpenedError({
                  cwd: "/repo",
                  branch: "tools",
                  push: "pushed",
                  pushedTo: "origin/tools",
                  cause: new SourceControlProviderError({
                    provider: SourceControlProviderKind.make("github"),
                    operation: "listChangeRequests",
                    cwd: "/repo",
                    detail:
                      "GitHub API rate limit exceeded. Requests resume at 2026-11-30 18:05:00 UTC.",
                  }),
                }),
              ),
          },
        });
        const error = yield* harness
          .call("pull_request_create", { title: "Add tools", body: "Adds tools." })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PullRequestCreateFailedError" });
        expect(error.message).toContain(
          "Pushed tools to origin/tools, but could not open the pull request.",
        );
        expect(error.message).toContain("Requests resume at 2026-11-30 18:05:00 UTC.");
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
    );

    it.effect("asks a subagent to end with its PR report", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          thread: {
            ...makeThread([]),
            lineage: {
              rootThreadId: ThreadId.make("parent"),
              parentThreadId: ThreadId.make("parent"),
              relationshipToParent: "subagent",
            },
          },
          git: {
            createPullRequest: () =>
              Effect.succeed({ status: "created" as const, ...OPEN_PR, title: "Add tools" }),
          },
        });
        expect(
          yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." }),
        ).toMatchObject({ number: 43, next: CHILD_PULL_REQUEST_REPORT_NEXT });
      }),
    );
  });

  describe("pull_request_read", () => {
    it.effect("returns a large diff by file and follows its cursor to an inline page", () =>
      Effect.gen(function* () {
        const patch = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+${"x".repeat(16_000)}\n`;
        const fs = yield* FileSystem.FileSystem;
        const harness = yield* makeHarness({
          baseDir: yield* fs.makeTempDirectoryScoped({ prefix: "cox-read-patch-" }),
          git: { pullRequestDetail: () => Effect.succeed(DETAIL) },
          diff: ({ cursor }) =>
            Effect.succeed(
              cursor === "page-two"
                ? { patch: "remaining", truncated: false, nextCursor: null }
                : { patch, truncated: true, nextCursor: "page-two" },
            ),
        });
        const first = yield* harness.call("pull_request_read", { number: 43, include: ["diff"] });
        expect(first.diff).toMatchObject({
          files: "1\t1\ta.ts",
          truncated: true,
          nextCursor: "page-two",
        });
        expect(first.diff?.patch).toBeUndefined();
        const file = first.diff?.patchFile;
        if (!file) return yield* Effect.die(new Error("Expected a saved patch"));
        expect(yield* fs.readFileString(file)).toBe(patch);
        const last = yield* harness.call("pull_request_read", { number: 43, cursor: "page-two" });
        expect(last.diff).toEqual({ patch: "remaining", truncated: false, nextCursor: null });
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("uses a unique visible link to resolve a number without a project host", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          project: { ...makeProject(), repositoryIdentity: null },
          thread: makeThread([
            makeLink(43, { source: "stack-dismissed", repository: "other/repo" }),
            makeLink(43),
          ]),
          git: { pullRequestDetail: () => Effect.succeed(DETAIL) },
        });
        const result = yield* harness.call("pull_request_read", { number: 43 });
        expect(result).toMatchObject({ number: 43, url: OPEN_PR.url, host: "github.com" });
      }),
    );

    it.effect("reads the detail through the thread's checkout", () =>
      Effect.gen(function* () {
        const asked: Array<{ readonly cwd: string; readonly reference: PullRequestRef }> = [];
        const harness = yield* makeHarness({
          thread: { ...makeThread([]), branch: "tools", worktreePath: "/workspace/worktree" },
          git: {
            pullRequestDetail: (input) =>
              Effect.sync(() => {
                asked.push(input);
                return {
                  ...DETAIL,
                  headSha: input.cwd === "/workspace/worktree" ? "def456" : "",
                };
              }),
          },
        });
        const result = yield* harness.call("pull_request_read", {
          url: OPEN_PR.url,
        });
        expect(result).toEqual({
          host: "github.com",
          repository: "t3tools/t3code",
          number: 43,
          url: OPEN_PR.url,
          state: "open",
          isDraft: false,
          title: "Add tools",
          body: "Adds tools.",
          headBranch: "tools",
          baseBranch: "main",
          headSha: "def456",
          labels: ["skip"],
          mergeability: "mergeable",
          additions: 1,
          deletions: 2,
          changedFiles: 3,
          updatedAt: "2026-11-30T00:00:00.000Z",
        });
        expect(asked).toEqual([
          {
            cwd: "/workspace/worktree",
            reference: {
              projectId: PROJECT_ID,
              host: "github.com",
              repository: "t3tools/t3code",
              number: 43,
            },
          },
        ]);
      }),
    );

    it.effect(
      "reads the thread's branch PR when no target is given, and says when it has none",
      () =>
        Effect.gen(function* () {
          const asked: Array<PullRequestRef> = [];
          const harness = yield* makeHarness({
            thread: {
              ...makeThread([
                makeLink(7, { headBranch: "other", source: "created" }),
                makeLink(43, { headBranch: "tools", source: "created" }),
              ]),
              branch: "tools",
            },
            git: {
              pullRequestDetail: ({ reference }) =>
                Effect.sync(() => {
                  asked.push(reference);
                  return DETAIL;
                }),
            },
          });
          expect((yield* harness.call("pull_request_read", {})).number).toBe(43);
          expect(asked).toMatchObject([{ repository: "t3tools/t3code", number: 43 }]);
          const none = yield* makeHarness({ thread: makeThread([]) });
          expect(yield* none.call("pull_request_read", {}).pipe(Effect.flip)).toMatchObject({
            _tag: "PullRequestBranchHasNoneError",
          });
        }),
    );

    it.effect("says why the host could not be read", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          git: {
            pullRequestDetail: () =>
              Effect.fail(
                new PullRequestOperationError({
                  operation: "detail",
                  detail: "GitHub API rate limit exceeded.",
                }),
              ),
          },
        });
        const error = yield* harness
          .call("pull_request_read", { url: OPEN_PR.url })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PullRequestReadFailedError" });
        expect(error.message).toContain("GitHub API rate limit exceeded.");
      }),
    );
  });

  it("reports an older Forgejo link's HTTP port when listing thread links", () => {
    const result = listThreadPullRequests(
      makeThread([
        makeLink(42, {
          host: "forge.example",
          url: "http://forge.example:3000/t3tools/t3code/pulls/42",
        }),
      ]),
    );
    expect(result.pullRequests[0]?.host).toBe("forge.example:3000");
  });

  it.effect("lists visible links with host state and derived chain order", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([
          makeLink(3, { headBranch: "feat-c", baseBranch: "feat-b", source: "agent" }),
          makeLink(1, { headBranch: "feat-a", baseBranch: "main", source: "created" }),
          makeLink(2, { headBranch: "feat-b", baseBranch: "feat-a", source: "agent" }),
          makeLink(9, { source: "stack-dismissed" }),
          makeLink(10),
        ]),
      });
      const result = yield* harness.call("list_thread_pull_requests", {});
      expect(result.pullRequests.map((entry) => entry.number)).toEqual([3, 1, 2, 10]);
      expect(result.pullRequests[0]).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 3,
        url: "https://github.com/t3tools/t3code/pull/3",
        source: "agent",
        watching: false,
        state: "open",
        title: "PR 3",
        headBranch: "feat-c",
        baseBranch: "feat-b",
        isDraft: false,
        stack: { kind: "derived", position: 3, size: 3 },
      });
      expect(result.pullRequests[3]).toMatchObject({
        number: 10,
        state: null,
        title: null,
        headBranch: null,
        stack: null,
      });
      expect(result.chains).toEqual([
        { kind: "derived", numbers: [1, 2, 3] },
        { kind: "derived", numbers: [10] },
      ]);
    }),
  );
});

describe("listThreadPullRequests", () => {
  it("reports a native stack position for each member", () => {
    const stack = {
      kind: "native" as const,
      id: "stack-1",
      number: 1,
      url: "https://github.com/t3tools/t3code/stack/1",
      base: "main",
      layers: [
        { number: 1, headBranch: "a", state: "open" as const },
        { number: 2, headBranch: "b", state: "open" as const },
      ],
    };
    const result = listThreadPullRequests({
      pullRequests: [
        makeLink(2, { stack, source: "stack" }),
        makeLink(1, { stack, source: "created" }),
      ],
    });
    expect(result.pullRequests.map((entry) => [entry.number, entry.stack])).toEqual([
      [2, { kind: "native", position: 2, size: 2 }],
      [1, { kind: "native", position: 1, size: 2 }],
    ]);
    expect(result.chains).toEqual([{ kind: "native", numbers: [1, 2] }]);
  });

  it("gives pull requests built on the same one the same position", () => {
    const result = listThreadPullRequests({
      pullRequests: [
        makeLink(1, { headBranch: "feat-a", baseBranch: "main" }),
        makeLink(2, { headBranch: "feat-b", baseBranch: "feat-a" }),
        makeLink(3, { headBranch: "feat-c", baseBranch: "feat-a" }),
      ],
    });
    expect(result.pullRequests.map((entry) => [entry.number, entry.stack])).toEqual([
      [1, { kind: "derived", position: 1, size: 3 }],
      [2, { kind: "derived", position: 2, size: 3 }],
      [3, { kind: "derived", position: 2, size: 3 }],
    ]);
    expect(result.chains).toEqual([{ kind: "derived", numbers: [1, 2, 3] }]);
  });
});

describe("pull request guide tools", () => {
  it.effect("reads the branch PR's guide when the call names none", () =>
    Effect.gen(function* () {
      const branchThread = {
        ...makeThread([]),
        branch: "tools",
        branchPullRequest: {
          projectId: PROJECT_ID,
          repository: "t3tools/t3code",
          number: 42,
          url: "https://github.com/t3tools/t3code/pull/42",
        },
      };
      const harness = yield* makeHarness({ thread: branchThread });
      expect(yield* harness.call("read_pull_request_guide", {})).toMatchObject({
        repository: "t3tools/t3code",
        number: 42,
      });

      const none = yield* makeHarness();
      expect(yield* none.call("read_pull_request_guide", {}).pipe(Effect.flip)).toMatchObject({
        _tag: "PullRequestBranchHasNoneError",
      });

      // Unlinking and starting a run must not guess, and a client outside a thread has no branch.
      const unlink = yield* harness.call("unlink_pull_request", {}).pipe(Effect.flip);
      const outside = yield* harness
        .call("read_pull_request_guide", {}, ["pull-requests"], false)
        .pipe(Effect.flip);
      expect(outside.message).toBe(unlink.message);
      const { guides } = yield* harness.call("write_pull_request_guides", { pullRequests: [{}] });
      expect(guides).toMatchObject([{ outcome: "failed", detail: unlink.message }]);
      expect(yield* Ref.get(harness.commands)).toEqual([]);
      expect(yield* Ref.get(harness.guideRequests)).toEqual([]);
    }),
  );

  it.effect(
    "writes guides through the project whose checkout is each pull request's repository",
    () =>
      Effect.gen(function* () {
        const other = {
          ...makeProject({
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "git@github.com:acme/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            owner: "acme",
            name: "web",
          }),
          id: ProjectId.make("project-web"),
        };
        // A fork's canonical key follows its upstream; its own repository is `origin`.
        const fork = {
          ...makeProject({
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/acme/web.git",
            },
            origin: {
              canonicalKey: "github.com/someone/web",
              remoteUrl: "https://github.com/someone/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            owner: "acme",
            name: "web",
          }),
          id: ProjectId.make("project-fork"),
        };
        const harness = yield* makeHarness({ projects: [makeProject(), other, fork] });
        const result = yield* harness.call("write_pull_request_guides", {
          pullRequests: [
            { url: "https://github.com/acme/web/pull/7" },
            { repository: "t3tools/t3code", number: 12 },
            { url: "https://github.com/someone/else/pull/1" },
            { url: "https://github.com/someone/web/pull/3" },
          ],
        });
        expect(
          result.guides.map((guide) => [guide.repository, guide.number, guide.outcome]),
        ).toEqual([
          ["acme/web", 7, "started"],
          ["t3tools/t3code", 12, "started"],
          ["someone/else", 1, "failed"],
          ["someone/web", 3, "started"],
        ]);
        expect(result.guides[2]?.detail).toContain("No project in this environment");
        expect(
          (yield* Ref.get(harness.guideRequests)).map((ref) => [ref.projectId, ref.number]),
        ).toEqual([
          ["project-web", 7],
          [PROJECT_ID, 12],
          ["project-fork", 3],
        ]);
      }),
  );

  it.effect("reports an unreadable entry on its own and still writes the rest of the batch", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("write_pull_request_guides", {
        pullRequests: [
          { url: "https://example.com/not-a-pull-request" },
          { repository: "t3tools/t3code" },
          { repository: "t3tools/t3code", number: 5 },
        ],
      });
      expect(result.guides.map((guide) => guide.outcome)).toEqual(["failed", "failed", "started"]);
      expect(result.guides[0]?.detail).toContain("not a recognised pull request URL");
      expect(result.guides[1]?.detail).toContain("Pass either url");
      expect((yield* Ref.get(harness.guideRequests)).map((ref) => ref.number)).toEqual([5]);
    }),
  );

  it.effect("finds an Azure DevOps checkout for a pull request named by its full path", () =>
    Effect.gen(function* () {
      const azure = {
        ...makeProject({
          canonicalKey: "dev.azure.com/org/project/_git/web",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://dev.azure.com/org/project/_git/web",
          },
          provider: SourceControlProviderKind.make("azure-devops"),
          displayName: "org/project/_git/web",
          owner: "org",
          name: "web",
        }),
        id: ProjectId.make("project-azure"),
      };
      const harness = yield* makeHarness({ projects: [makeProject(), azure] });
      const result = yield* harness.call("write_pull_request_guides", {
        pullRequests: [{ host: "dev.azure.com", repository: "org/project/_git/web", number: 9 }],
      });
      expect(result.guides.map((guide) => guide.outcome)).toEqual(["started"]);
      expect((yield* Ref.get(harness.guideRequests)).map((ref) => ref.projectId)).toEqual([
        "project-azure",
      ]);
    }),
  );
});
