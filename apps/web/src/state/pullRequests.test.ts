import { SourceControlProviderKind } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  type PullRequestDetail,
  type PullRequestListEntry,
  type PullRequestListInput,
  type PullRequestListResult,
  type PullRequestSummary,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

const listAnswers = vi.hoisted(
  () => new Map<string, Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>>(),
);

const registry = await vi.hoisted(async () =>
  (await import("effect/reactivity")).AtomRegistry.make(),
);

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: Atom.Atom<unknown>) => registry.get(atom),
}));
vi.mock("../rpc/atomRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rpc/atomRegistry")>()),
  appAtomRegistry: registry,
}));
vi.mock("@t3tools/client-runtime/state/pull-requests", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@t3tools/client-runtime/state/pull-requests")>();
  return {
    ...actual,
    createPullRequestEnvironmentAtoms: (
      ...args: Parameters<typeof actual.createPullRequestEnvironmentAtoms>
    ) => ({
      ...actual.createPullRequestEnvironmentAtoms(...args),
      list: ({ environmentId }: { readonly environmentId: string }) =>
        listAnswers.get(environmentId),
    }),
  };
});

import {
  readPullRequestDetailSnapshot,
  writePullRequestDetailSnapshot,
} from "../components/pullRequest/pullRequestDetail.logic";
import { environmentProjects } from "./projects";
import {
  deriveSavedPullRequestSummaries,
  newestPullRequestObservation,
  observedPullRequestSummary,
  observePullRequestChecks,
  observePullRequestMetadata,
  newestPullRequestSummary,
  rememberPullRequestListAnswer,
  restorePullRequestList,
  restoredPullRequestList,
  threadPullRequestLinkToSummary,
  linkedThreadPullRequestReference,
  pullRequestObservationReference,
  usePullRequestList,
  useSharedPullRequestSummary,
} from "./pullRequests";

function summary(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    provider: SourceControlProviderKind.make("github"),
    projectId: ProjectId.make("pull-request-cache-test"),
    repository: "acme/widget",
    number: 7,
    title: "Improve widget",
    url: "https://github.com/acme/widget/pull/7",
    state: "open",
    isDraft: false,
    headBranch: "improve-widget",
    baseBranch: "main",
    updatedAt: "2026-09-10T00:00:00Z",
    author: { login: "oliver", name: null, avatarUrl: null },
    mergeability: "mergeable",
    checksState: "passing",
    ...overrides,
  };
}

const observed = (value: PullRequestSummary, observedAt: number) => ({
  summary: value,
  observedAt,
});

describe("pull request summary cache", () => {
  it("resolves linked references to the project that owns the host repository", () => {
    const environmentId = EnvironmentId.make("linked-reference-env");
    const threadProjectId = ProjectId.make("thread-project");
    const owningProjectId = ProjectId.make("owning-project");
    const project = (id: ProjectId, canonicalKey: string) =>
      ({
        id,
        environmentId,
        repositoryIdentity: {
          provider: SourceControlProviderKind.make("github"),
          canonicalKey,
          displayName: canonicalKey.slice("github.com/".length),
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `https://${canonicalKey}.git`,
          },
        },
      }) as EnvironmentProject;
    const projects = [
      project(threadProjectId, "github.com/acme/other"),
      project(owningProjectId, "github.com/acme/repo"),
    ];
    expect(
      linkedThreadPullRequestReference(projects, environmentId, threadProjectId, {
        host: "github.com",
        repository: "acme/repo",
        number: 7,
      }),
    ).toEqual({
      projectId: owningProjectId,
      host: "github.com",
      repository: "acme/repo",
      number: 7,
    });
  });

  it("normalizes bare checkout selectors to the matching hosted reference", () => {
    const project = {
      provider: SourceControlProviderKind.make("github"),
      canonicalKey: "github.com/acme/repo",
      displayName: "acme/repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/repo.git",
      },
    };
    expect(
      pullRequestObservationReference(
        { projectId: ProjectId.make("project-1"), repository: "repo", number: 7 },
        project,
      ),
    ).toEqual({
      projectId: ProjectId.make("project-1"),
      repository: "repo",
      number: 7,
      host: "github.com",
    });
  });

  it("orders same-dated snapshots by the server's read time, not by arrival", () => {
    const stale = observed(summary({ observedAt: 200 }), 500);
    const held = observed(
      summary({ mergeability: "conflicting", checksState: "failing", observedAt: 300 }),
      100,
    );
    expect(newestPullRequestObservation(stale, held)?.summary).toMatchObject({
      mergeability: "conflicting",
      checksState: "failing",
      observedAt: 300,
    });
    expect(newestPullRequestObservation(held, stale)).toBe(held);
    expect(newestPullRequestObservation(held, { ...held, observedAt: 900 })).toBe(held);
  });

  it("uses arrival order only when neither snapshot carries a server read time", () => {
    const first = observed(summary(), 100);
    const later = observed(summary({ checksState: "failing" }), 200);
    expect(newestPullRequestObservation(first, later)).toMatchObject({ observedAt: 200 });
    expect(newestPullRequestObservation(later, first)).toBe(later);
    const stamped = observed(summary({ observedAt: 50 }), 1);
    expect(newestPullRequestObservation(later, stamped)?.summary.observedAt).toBe(50);
    expect(newestPullRequestObservation(stamped, later)).toBe(stamped);
  });

  it("keeps known status when a newer snapshot omits it, and clears it when told to", () => {
    const list = observed(summary({ reviewDecision: "approved", observedAt: 100 }), 100);
    const sparse = observed(
      summary({ checksState: undefined, reviewDecision: undefined, observedAt: 200 }),
      200,
    );
    expect(newestPullRequestObservation(list, sparse)?.summary).toMatchObject({
      checksState: "passing",
      reviewDecision: "approved",
    });
    const cleared = observed(summary({ checksState: null, observedAt: 300 }), 300);
    expect(newestPullRequestObservation(list, cleared)?.summary.checksState).toBeNull();
  });

  it("treats merged as final and otherwise prefers the later host update", () => {
    const merged = summary({ state: "merged", updatedAt: "2026-09-01T00:00:00Z" });
    const reopened = summary({ updatedAt: "2026-09-12T00:00:00Z", observedAt: 900 });
    expect(newestPullRequestSummary(merged, reopened)).toBe(merged);
    expect(newestPullRequestSummary(reopened, merged)).toBe(merged);
    const older = summary({ updatedAt: "2026-09-11T00:00:00Z", observedAt: 999 });
    expect(newestPullRequestSummary(older, reopened)).toBe(reopened);
    expect(newestPullRequestSummary(reopened, older)).toBe(reopened);
  });

  it("reuses saved thread state while detail is stale and lets newer detail replace it", () => {
    const stale = summary();
    const link = {
      host: "github.com",
      repository: stale.repository,
      number: stale.number,
      url: stale.url,
      source: "manual" as const,
      linkedAt: stale.updatedAt,
      stack: null,
      snapshot: {
        ...stale,
        state: "closed" as const,
        isDraft: false,
        updatedAt: "2026-09-11T00:00:00Z",
        syncedAt: "2026-09-12T00:00:00Z",
      },
    };
    const saved = threadPullRequestLinkToSummary(link, stale.projectId);
    expect(newestPullRequestSummary(stale, saved)?.state).toBe("closed");
    const fresh = summary({ isDraft: true, updatedAt: "2026-09-13T00:00:00Z" });
    expect(newestPullRequestSummary(fresh, saved)).toBe(fresh);
    expect(threadPullRequestLinkToSummary({ ...link, snapshot: null }, stale.projectId)).toBeNull();
    expect(
      threadPullRequestLinkToSummary(
        { ...link, snapshot: { ...link.snapshot, updatedAt: null } },
        stale.projectId,
      )?.updatedAt,
    ).toBe("1970-01-01T00:00:00.000Z");
  });
});

describe("pull request observations", () => {
  const fromSummary = (value: PullRequestSummary, observedAt: number) =>
    observePullRequestMetadata({ metadata: null, checks: null }, observed(value, observedAt));
  const checksRead = (
    checksState: "passing" | "failing" | "pending" | null,
    readAt: number | undefined,
    observedAt: number,
  ) => ({ checksState, readAt, observedAt });

  it("keeps a newer list's mergeability when a checks read lands after it", () => {
    const detail = summary({
      mergeability: "conflicting",
      checksState: "pending",
      observedAt: 100,
    });
    let state = fromSummary(detail, 1);
    state = observePullRequestMetadata(
      state,
      observed(summary({ mergeability: "mergeable", checksState: "pending", observedAt: 200 }), 2),
    );
    state = observePullRequestChecks(state, checksRead("passing", 300, 3));
    expect(observedPullRequestSummary(state)).toMatchObject({
      mergeability: "mergeable",
      checksState: "passing",
    });
  });

  it("keeps a newer checks read when an older list read lands after it", () => {
    let state = fromSummary(
      summary({ mergeability: "conflicting", checksState: "pending", observedAt: 100 }),
      1,
    );
    state = observePullRequestChecks(state, checksRead("passing", 300, 2));
    state = observePullRequestMetadata(
      state,
      observed(summary({ mergeability: "mergeable", checksState: "pending", observedAt: 250 }), 3),
    );
    expect(observedPullRequestSummary(state)).toMatchObject({
      mergeability: "mergeable",
      checksState: "passing",
    });
  });

  it("lets a newer read's checks replace an older checks read", () => {
    let state = fromSummary(summary({ checksState: "pending", observedAt: 100 }), 1);
    state = observePullRequestChecks(state, checksRead("passing", 300, 2));
    state = observePullRequestMetadata(
      state,
      observed(summary({ checksState: "failing", observedAt: 400 }), 3),
    );
    expect(observedPullRequestSummary(state)?.checksState).toBe("failing");
  });

  it("orders checks by arrival when the server reports no read time", () => {
    let state = fromSummary(summary({ checksState: "pending" }), 1);
    state = observePullRequestChecks(state, checksRead("passing", undefined, 2));
    expect(observedPullRequestSummary(state)?.checksState).toBe("passing");
    state = observePullRequestChecks(state, checksRead("failing", undefined, 1));
    expect(observedPullRequestSummary(state)?.checksState).toBe("passing");
  });

  it("keeps the summary object when a checks reread changes no state", () => {
    let state = fromSummary(summary({ checksState: "pending", observedAt: 100 }), 1);
    state = observePullRequestChecks(state, checksRead("passing", 300, 2));
    const shown = observedPullRequestSummary(state);
    state = observePullRequestChecks(state, checksRead("passing", 300, 3));
    expect(observedPullRequestSummary(state)).toBe(shown);
    state = observePullRequestChecks(state, checksRead("failing", 400, 4));
    expect(observedPullRequestSummary(state)?.checksState).toBe("failing");
  });

  it("shows nothing until some read has described the pull request", () => {
    const state = observePullRequestChecks(
      { metadata: null, checks: null },
      checksRead("failing", 1, 1),
    );
    expect(observedPullRequestSummary(state)).toBeNull();
  });
});

describe("pull request list answers across a reload", () => {
  const makeStorage = () => {
    const held = new Map<string, string>();
    return {
      held,
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
      key: (index: number) => [...held.keys()][index] ?? null,
      get length() {
        return held.size;
      },
    };
  };
  const listEntry = (number: number, updatedAt = "2026-07-02T00:00:00Z") =>
    ({
      provider: SourceControlProviderKind.make("github"),
      host: "github.com",
      projectId: ProjectId.make("project-1"),
      projectTitle: "t3code",
      repository: "pingdotgg/t3code",
      number,
      title: `Pull request ${number}`,
      url: `https://github.com/pingdotgg/t3code/pull/${number}`,
      author: { login: "octocat", name: null, avatarUrl: null },
      headBranch: `feat/branch-${number}`,
      baseBranch: "main",
      state: "open",
      isDraft: false,
      mergeability: "mergeable",
      additions: 1,
      deletions: 0,
      createdAt: "2026-07-01T00:00:00Z",
      updatedAt,
      viewerReviewRequested: false,
      labels: [],
    }) as PullRequestListEntry;
  const answer = (entries: ReadonlyArray<PullRequestListEntry>, host = "github.com") =>
    ({
      entries,
      viewers: { [host]: "Bilal" },
      providers: [
        {
          host,
          kind: SourceControlProviderKind.make("github"),
          searchesOnHost: true,
          projectCount: 1,
          configured: true,
          detail: null,
        },
      ],
      errors: [{ projectId: ProjectId.make("project-1"), projectTitle: "t3code", message: "boom" }],
      truncated: true,
      nextCursors: { "pingdotgg/t3code": "cursor-1" },
    }) as PullRequestListResult;
  const local = EnvironmentId.make("env-local");
  const remote = EnvironmentId.make("env-remote");
  const input: PullRequestListInput = { state: "open", involvement: "all", limit: 99 };
  const linkedEnvironment = EnvironmentId.make("linked-cache-env");
  const linkedProjectId = ProjectId.make("project-1");
  const linkedHosted = {
    projectId: linkedProjectId,
    host: "gitlab.com",
    repository: "acme/repo",
    number: 7,
  };
  const linkedCheckout = { ...linkedHosted, host: undefined };
  const openDetail = {
    ...listEntry(7),
    provider: SourceControlProviderKind.make("gitlab"),
    repository: "acme/repo",
    url: "https://gitlab.com/acme/repo/-/merge_requests/7",
    workspaceRoot: "/repo",
    body: "",
    changedFiles: 1,
    closedAt: null,
    mergedAt: null,
    reviewers: [],
    checks: [],
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    capabilities: {
      diff: true,
      comment: false,
      search: true,
      actions: [],
      mergeMethods: [],
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: false,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    },
  } satisfies PullRequestDetail;
  const project: EnvironmentProject = {
    id: linkedProjectId,
    environmentId: linkedEnvironment,
    title: "repo",
    workspaceRoot: "/repo",
    repositoryIdentity: {
      provider: openDetail.provider,
      canonicalKey: "gitlab.com/acme/repo",
      displayName: "acme/repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://gitlab.com/acme/repo.git",
      },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: openDetail.createdAt,
    updatedAt: openDetail.updatedAt,
  };

  it("shares the newest cached detail between hosted and checkout references", () => {
    const storage = makeStorage();
    const mergedAt = "2026-07-03T00:00:00Z";
    const mergedDetail = {
      ...openDetail,
      state: "merged",
      updatedAt: mergedAt,
      closedAt: mergedAt,
      mergedAt,
    } satisfies PullRequestDetail;
    writePullRequestDetailSnapshot(storage, linkedEnvironment, linkedHosted, openDetail);
    writePullRequestDetailSnapshot(storage, linkedEnvironment, linkedCheckout, mergedDetail);
    expect(readPullRequestDetailSnapshot(storage, linkedEnvironment, linkedHosted)?.state).toBe(
      "open",
    );
    expect(readPullRequestDetailSnapshot(storage, linkedEnvironment, linkedCheckout)?.state).toBe(
      "merged",
    );
    const projectLookup = vi
      .spyOn(environmentProjects, "projectAtom")
      .mockReturnValue(Atom.make(project));
    vi.stubGlobal("window", { localStorage: storage });
    try {
      expect(
        useSharedPullRequestSummary(linkedEnvironment, linkedHosted, { restoreDetail: true })
          ?.state,
      ).toBe("merged");
      expect(
        useSharedPullRequestSummary(linkedEnvironment, linkedCheckout, { restoreDetail: true })
          ?.state,
      ).toBe("merged");
    } finally {
      vi.unstubAllGlobals();
      projectLookup.mockRestore();
    }
  });

  it("names the environment whose list failed while the others' rows still show", () => {
    listAnswers.set(local, Atom.make(AsyncResult.success(answer([listEntry(1)]))));
    listAnswers.set(
      remote,
      Atom.make(
        AsyncResult.failure(
          Cause.fail(
            new Error("Could not reach the environment endpoint (endpoint_request_failed)."),
          ),
        ),
      ),
    );

    const view = usePullRequestList([
      { environmentId: local, input },
      { environmentId: remote, input },
    ]);

    expect(view.data?.entries.map((row) => [row.environmentId, row.number])).toEqual([[local, 1]]);
    expect(view.error).toEqual({
      environmentId: remote,
      message: "Could not reach the environment endpoint (endpoint_request_failed).",
    });
  });

  it("restores every environment's first page as one merged list without stale failures or cursors", () => {
    const storage = makeStorage();
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input },
      answer([listEntry(1, "2026-07-01T00:00:00Z")]),
    );
    rememberPullRequestListAnswer(
      storage,
      { environmentId: remote, input },
      answer([listEntry(2, "2026-07-03T00:00:00Z")], "gitlab.com"),
    );
    const restored = restorePullRequestList(storage, [
      { environmentId: local, input },
      { environmentId: remote, input },
    ]);
    expect(restored?.entries.map((row) => [row.environmentId, row.number])).toEqual([
      [remote, 2],
      [local, 1],
    ]);
    expect(restored?.viewers).toEqual({
      "env-local github.com": "Bilal",
      "env-remote gitlab.com": "Bilal",
    });
    expect(restored?.providers.map((provider) => provider.host)).toEqual([
      "github.com",
      "gitlab.com",
    ]);
    expect(restored?.errors).toEqual([]);
    expect(restored?.nextCursors).toEqual({});
  });

  it("falls back to a fresh read when the browser blocks storage", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    try {
      expect(restoredPullRequestList([{ environmentId: local, input }])).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a page of rows and only first-page reads", () => {
    const storage = makeStorage();
    const rows = Array.from({ length: 120 }, (_, index) => listEntry(index + 1));
    rememberPullRequestListAnswer(storage, { environmentId: local, input }, answer(rows));
    const searched = { ...input, query: "fix" };
    rememberPullRequestListAnswer(storage, { environmentId: local, input: searched }, answer(rows));
    const continued = { ...input, cursors: { "pingdotgg/t3code": "cursor-1" } };
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input: continued },
      answer(rows),
    );
    expect(
      restorePullRequestList(storage, [{ environmentId: local, input }])?.entries,
    ).toHaveLength(99);
    expect(restorePullRequestList(storage, [{ environmentId: local, input: searched }])).toBeNull();
    expect(
      restorePullRequestList(storage, [{ environmentId: local, input: continued }]),
    ).toBeNull();
  });

  it("restores answers kept under a project assignment for a cold start that has none yet", () => {
    const storage = makeStorage();
    rememberPullRequestListAnswer(
      storage,
      {
        environmentId: local,
        input: { ...input, projectIds: [ProjectId.make("project-1")] },
      },
      answer([listEntry(1)]),
    );
    rememberPullRequestListAnswer(
      storage,
      {
        environmentId: remote,
        input: { ...input, projectIds: [ProjectId.make("project-2")] },
      },
      answer([listEntry(2, "2026-07-03T00:00:00Z")]),
    );
    const restored = restorePullRequestList(storage, [
      { environmentId: local, input },
      { environmentId: remote, input },
    ]);
    expect(restored?.entries.map((row) => [row.environmentId, row.number])).toEqual([
      [remote, 2],
      [local, 1],
    ]);
  });

  it("shows a pull request once when answers from before a reassignment overlap", () => {
    const storage = makeStorage();
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input },
      answer([listEntry(1, "2026-07-01T00:00:00Z")]),
    );
    rememberPullRequestListAnswer(
      storage,
      { environmentId: remote, input },
      answer([listEntry(1, "2026-07-03T00:00:00Z")]),
    );
    const restored = restorePullRequestList(storage, [
      { environmentId: local, input },
      { environmentId: remote, input },
    ]);
    expect(restored?.entries.map((row) => [row.environmentId, row.updatedAt])).toEqual([
      [remote, "2026-07-03T00:00:00Z"],
    ]);
  });

  it("keeps a shared repository's rows when it moves to an environment that has not answered yet", () => {
    const storage = makeStorage();
    const own = ProjectId.make("project-own");
    const shared = { ...listEntry(2), projectId: ProjectId.make("project-shared") };
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input },
      answer([{ ...listEntry(1), projectId: own }, shared]),
    );
    rememberPullRequestListAnswer(
      storage,
      { environmentId: remote, input },
      answer([listEntry(3, "2026-07-03T00:00:00Z")]),
    );
    // The shared repository now belongs to the remote environment, which has not answered yet.
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input: { ...input, projectIds: [own] } },
      answer([{ ...listEntry(1), projectId: own }]),
    );
    const restored = restorePullRequestList(storage, [
      { environmentId: local, input },
      { environmentId: remote, input },
    ]);
    expect(restored?.entries.map((row) => row.number).toSorted()).toEqual([1, 2, 3]);
  });

  it("keeps one page per environment when retained rows join a partial answer", () => {
    const storage = makeStorage();
    const own = ProjectId.make("project-own");
    const shared = ProjectId.make("project-shared");
    const rows = (projectId: ProjectId, first: number) =>
      Array.from({ length: 99 }, (_, index) => ({ ...listEntry(first + index), projectId }));
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input },
      answer(rows(shared, 1)),
    );
    rememberPullRequestListAnswer(
      storage,
      { environmentId: local, input: { ...input, projectIds: [own] } },
      answer(rows(own, 101)),
    );
    const restored = restorePullRequestList(storage, [{ environmentId: local, input }]);
    expect(restored?.entries).toHaveLength(99);
    expect(restored?.entries.every((row) => row.projectId === own)).toBe(true);
  });

  it("does not keep grown pages", () => {
    const storage = makeStorage();
    const grown = { ...input, limit: 198 };
    rememberPullRequestListAnswer(storage, { environmentId: local, input: grown }, answer([]));
    expect(restorePullRequestList(storage, [{ environmentId: local, input: grown }])).toBeNull();
  });

  it("forgets whole scopes, never one environment of a scope that is kept", () => {
    const storage = makeStorage();
    const scoped = (projectIndex: number) => ({
      ...input,
      projectId: ProjectId.make(`p-${projectIndex}`),
    });
    for (let projectIndex = 0; projectIndex < 9; projectIndex++) {
      for (const [offset, environmentId] of [local, remote].entries()) {
        rememberPullRequestListAnswer(
          storage,
          { environmentId, input: scoped(projectIndex) },
          answer([listEntry(projectIndex * 2 + offset + 1, `2026-07-0${2 - offset}T00:00:00Z`)]),
        );
      }
    }
    const restore = (projectIndex: number) =>
      restorePullRequestList(storage, [
        { environmentId: local, input: scoped(projectIndex) },
        { environmentId: remote, input: scoped(projectIndex) },
      ]);
    expect(restore(0)).toBeNull();
    for (let projectIndex = 1; projectIndex < 9; projectIndex++) {
      expect(restore(projectIndex)?.entries.map((row) => row.environmentId)).toEqual([
        local,
        remote,
      ]);
    }
  });

  it("retries only the environment whose list failed, leaving one still loading to finish", () => {
    const requests: string[] = [];
    const read = (environmentId: string, answer: Effect.Effect<never, string>) =>
      Atom.make(
        Effect.suspend(() => {
          requests.push(environmentId);
          return answer;
        }),
      );
    const slow = EnvironmentId.make("env-slow");
    const failing = EnvironmentId.make("env-failing");
    const reads = [read(slow, Effect.never), read(failing, Effect.fail("Unreachable"))] as const;
    listAnswers.set(slow, reads[0]);
    listAnswers.set(failing, reads[1]);
    const unmounts = reads.map((atom) => registry.mount(atom));
    try {
      const view = usePullRequestList([
        { environmentId: slow, input },
        { environmentId: failing, input },
      ]);
      expect(view).toMatchObject({ isPending: true, error: { environmentId: failing } });

      view.retry();

      expect(requests).toEqual([slow, failing, failing]);
    } finally {
      for (const unmount of unmounts) unmount();
    }
  });

  it("removes the composite snapshots it replaced", () => {
    const storage = makeStorage();
    storage.held.set("t3.pullRequests.list:env-local,env-remote", "{}");
    storage.held.set("t3.pullRequests.list:env-local", "{}");
    storage.held.set("t3.other", "kept");
    rememberPullRequestListAnswer(storage, { environmentId: local, input }, answer([]));
    expect(
      [...storage.held.keys()].filter((key) => key.startsWith("t3.pullRequests.list:")),
    ).toEqual([]);
    expect(storage.held.get("t3.other")).toBe("kept");
  });

  it("reuses saved PR summary state when thread shells change without PR link changes", () => {
    const projectId = ProjectId.make("pull-request-cache-test");
    const pullRequests = [
      {
        host: "github.com",
        repository: "acme/widget",
        number: 7,
        url: "https://github.com/acme/widget/pull/7",
        source: "manual" as const,
        linkedAt: "2026-09-10T00:00:00Z",
        stack: null,
        snapshot: {
          title: "Improve widget",
          state: "open" as const,
          isDraft: false,
          headBranch: "improve-widget",
          baseBranch: "main",
          updatedAt: "2026-09-10T00:00:00Z",
          syncedAt: "2026-09-10T00:00:00Z",
          author: { login: "oliver", name: null, avatarUrl: null },
          mergeability: "mergeable" as const,
          checksState: "passing" as const,
        },
      },
    ];
    const first = deriveSavedPullRequestSummaries(
      [
        { environmentId: local, projectId, pullRequests: undefined },
        { environmentId: local, projectId, pullRequests },
      ],
      null,
    );
    expect(first.summaries.size).toBe(1);

    // Adding or updating threads without PR links, or keeping the same pullRequests reference,
    // preserves the exact state and summary Map reference.
    const unchanged = deriveSavedPullRequestSummaries(
      [
        { environmentId: local, projectId, pullRequests: [] },
        { environmentId: local, projectId, pullRequests },
        { environmentId: remote, projectId, pullRequests: undefined },
      ],
      first,
    );
    expect(unchanged).toBe(first);

    // Updating a thread's pullRequests array or clearing it rebuilds summaries.
    const updated = deriveSavedPullRequestSummaries(
      [
        {
          environmentId: local,
          projectId,
          pullRequests: [
            {
              ...pullRequests[0]!,
              snapshot: { ...pullRequests[0]!.snapshot, title: "Improve widget v2" },
            },
          ],
        },
      ],
      unchanged,
    );
    expect(updated).not.toBe(unchanged);
    expect([...updated.summaries.values()][0]?.title).toBe("Improve widget v2");

    const cleared = deriveSavedPullRequestSummaries(
      [{ environmentId: local, projectId, pullRequests: [] }],
      updated,
    );
    expect(cleared.summaries.size).toBe(0);
  });

  it("does not treat a retry after a failure as a first load", () => {
    const answer = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(
      AsyncResult.failure(Cause.fail("offline"), { waiting: true }),
    );
    listAnswers.set(local, answer);
    const unmount = registry.mount(answer);
    try {
      const retrying = usePullRequestList([{ environmentId: local, input }]);
      expect(retrying).toMatchObject({ isPending: true, awaitingFirstAnswer: false });

      registry.set(answer, AsyncResult.initial(true));
      const first = usePullRequestList([{ environmentId: local, input }]);
      expect(first).toMatchObject({ isPending: true, awaitingFirstAnswer: true });
    } finally {
      unmount();
    }
  });
});
