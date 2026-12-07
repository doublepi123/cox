import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { PULL_REQUEST_ACTIVITY_STALE_TIME_MS } from "@t3tools/client-runtime/state/pull-requests";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type PullRequestDetailView,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { CommandDialog, CommandDialogPopup } from "../ui/command";
import { ToastProvider } from "../ui/toast";
import { expect, it, vi } from "vite-plus/test";
import appCss from "~/index.css?inline";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { readPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, fakeTimers, render } from "../../../test/render";

const { command, executeQuery, newThread, permissions, prepareThread, shown } = vi.hoisted(() => ({
  command: vi.fn(),
  executeQuery: vi.fn(),
  newThread: vi.fn(),
  prepareThread: vi.fn(),
  shown: { detail: null as PullRequestDetailView | null },
  permissions: { checkout: true, operate: true },
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  executeAtomQuery: ((...args: unknown[]) => executeQuery(...args)) as never,
}));

const emptyList = {
  data: null,
  error: null,
  isPending: false,
  observations: [],
  refresh: () => {},
  retry: () => {},
};
const emptyStats = { stats: null, isPending: false, refresh: () => {} };
vi.mock(import("~/state/pullRequests"), async (original) => ({
  ...(await original()),
  usePullRequestList: () => emptyList as never,
  usePullRequestListStats: () => emptyStats as never,
  usePullRequestTurnRefreshes: () => [],
  useSharedPullRequestSummary: () => null,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () =>
    ({
      environments: [
        {
          environmentId,
          label: "Local",
          connection: { phase: "connected" },
          serverConfig: {
            environment: { capabilities: { pullRequests: true }, platform: { machine: "linux" } },
          },
        },
      ],
    }) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [linkedProject] as never,
  useAllEnvironmentShellsBootstrapped: () => true,
}));

vi.mock(import("~/hooks/useHandleNewThread"), () => ({
  useNewThreadHandler: (() => newThread) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
  readEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    isAllowed: permissions.checkout,
    run: prepareThread,
    error: null,
  })) as never,
}));
vi.mock(import("./usePullRequestDetail"), async (original) => ({
  ...(await original()),
  usePullRequestDetail: (() => ({
    canWriteSourceControl: permissions.checkout,
    detailQuery: { isPending: false, refresh: vi.fn() },
    activityQuery: { isPending: false, refresh: vi.fn(), error: null, dataUpdatedAt: 100 },
    activity: null,
    sharedSummary: shown.detail ?? detail,
    coreDetail: shown.detail ?? detail,
    detail: shown.detail ?? detail,
  })) as never,
}));
vi.mock(import("~/state/usePullRequestStack"), async (original) => ({
  ...(await original()),
  usePullRequestStack: (() => ({
    data: null,
    isFresh: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => command) as never,
}));

import { PullRequestDetailPanel } from "./PullRequestDetailPanel";
import { PullRequestsPage } from "./PullRequestsPage";
import { validatePullRequestsSearch } from "../../routes/_chat.pull-requests";
import { useRightPanelStore } from "../../rightPanelStore";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "Original description",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "conflicting",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "Unit tests", status: "success", description: null, url: null }],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

const environmentId = EnvironmentId.make("environment");
const draftId = DraftId.make("conflicts-draft");
const linkedProject = {
  id: detail.projectId,
  environmentId,
  name: "repo",
  workspaceRoot: "/workspace",
  isScratch: false,
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/owner/repo",
    displayName: "owner/repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
  },
};
const panel = (
  attach = false,
  reference = detail,
  shortcutsEnabled = false,
  tabOnPage = false,
  revealUrl?: string,
) => (
  <PullRequestDetailPanel
    environmentId={environmentId}
    reference={reference}
    context="page"
    shortcutsEnabled={shortcutsEnabled}
    tabOnPage={tabOnPage}
    getShortcutContext={() => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    })}
    {...(attach ? { composerDraftTarget: draftId } : {})}
    {...(revealUrl === undefined ? {} : { revealUrl })}
  />
);

function setup() {
  permissions.checkout = true;
  permissions.operate = true;
  shown.detail = null;
  command.mockReset();
  executeQuery.mockReset();
  newThread.mockReset();
  prepareThread.mockReset();
  appAtomRegistry.set(
    pullRequestEnvironment.activity({ environmentId, input: detail }),
    AsyncResult.initial(false),
  );
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
}

it.each([AuthSourceControlWriteScope, AuthOrchestrationOperateScope])(
  "disables conflict checkout when the connection loses %s",
  async (scope) => {
    setup();
    await using screen = await render(panel());
    const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
    await expect.element(resolve).toBeEnabled();
    if (scope === AuthSourceControlWriteScope) permissions.checkout = false;
    else permissions.operate = false;
    await screen.rerender(panel());
    await expect.element(resolve).toBeDisabled();
  },
);

it("opens checks from a standalone pull-request URL at phone width", async () => {
  setup();
  const panels = useRightPanelStore.getState();
  using _restore = { [Symbol.dispose]: () => useRightPanelStore.setState(panels, true) };
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const pullRequests = createRoute({
    getParentRoute: () => chat,
    path: "pull-requests",
    validateSearch: validatePullRequestsSearch,
    component: PullRequestsPage,
  });
  const qs = new URLSearchParams({
    repository: detail.repository,
    number: String(detail.number),
    selectedProjectId: detail.projectId,
    selectedEnvironmentId: environmentId,
    selectedHost: "github.com",
    selectedUrl: `${detail.url}/checks`,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([pullRequests])]),
    history: createMemoryHistory({ initialEntries: [`/pull-requests?${qs}`] }),
    disableGlobalCatchBoundary: true,
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await expect
    .element(screen.getByRole("button", { name: "Checks", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Unit tests", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(router.state.location.search).not.toHaveProperty("selectedUrl"));
});

it("can still add conflict resolution to an existing composer without checkout scopes", async () => {
  setup();
  permissions.checkout = false;
  permissions.operate = false;
  await using screen = await render(panel(true));
  const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
  await expect.element(resolve).toBeEnabled();
  await act(() => resolve.click());
  const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
  expect(draft?.prompt).toContain("conflicts");
  expect(draft?.prompt).toContain(detail.url);
});

it("sends the commit displayed in the merge request", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  shown.detail = {
    ...detail,
    headSha: "shown-head",
    mergeability: "mergeable",
    mergeCapabilities: { merge: false, squash: true, rebase: false },
    capabilities: { ...detail.capabilities, actions: ["merge"], mergeMethods: ["squash"] },
    viewerPermissions: { ...detail.viewerPermissions!, actions: ["merge"] },
  };
  await using screen = await render(panel());
  await screen.getByRole("button", { name: "Squash and merge" }).click();
  await screen.getByRole("button", { name: "Confirm merge?" }).click();
  await vi.waitFor(() =>
    expect(command).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ action: "merge", expectedHeadSha: "shown-head" }),
      }),
    ),
  );
});

it("keeps a merge and a review on the head the reader was shown until they load new commits", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const at = (headSha: string): PullRequestDetailView => ({
    ...detail,
    headSha,
    mergeability: "mergeable",
    mergeCapabilities: { merge: false, squash: true, rebase: false },
    capabilities: {
      ...detail.capabilities,
      actions: ["merge"],
      mergeMethods: ["squash"],
      review: { ...detail.capabilities.review, verdicts: ["approve"] },
    },
    viewerPermissions: { ...detail.viewerPermissions, actions: ["merge"], verdicts: ["approve"] },
  });
  const sent = (key: "action" | "verdict") =>
    command.mock.calls.flatMap(([call]) =>
      call?.input?.[key] === undefined ? [] : [call.input.expectedHeadSha],
    );
  const merge = async () => {
    await screen.getByRole("button", { name: "Squash and merge" }).click();
    await screen.getByRole("button", { name: "Confirm merge?" }).click();
  };
  shown.detail = at("shown-head");
  await using screen = await render(panel());
  await expect.element(screen.getByRole("button", { name: "Squash and merge" })).toBeVisible();
  // A background refresh brings a push the reader has not looked at.
  shown.detail = at("pushed-head");
  await screen.rerender(panel());
  await expect.element(screen.getByText(/still applies to shown-h/)).toBeVisible();
  await merge();
  await screen.getByRole("button", { name: "Review pull request" }).click();
  // The composer popup is portalled outside the rendered tree.
  await page.getByRole("button", { name: "Submit review" }).click();
  await vi.waitFor(() => expect(sent("verdict")).toEqual(["shown-head"]));
  expect(sent("action")).toEqual(["shown-head"]);

  await screen.getByRole("button", { name: "Load new commits" }).click();
  await merge();
  await vi.waitFor(() => expect(sent("action")).toEqual(["shown-head", "pushed-head"]));
});

it("keeps a screen reader's place when scrolling the description condenses the header", async () => {
  setup();
  shown.detail = {
    ...detail,
    body: Array.from({ length: 80 }, (_, line) => `Line ${line}`).join("\n\n"),
  };
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  using _shown = {
    [Symbol.dispose]: () => {
      shown.detail = null;
    },
  };
  const controller = createWorkspaceFocusController(document);
  using _controller = { [Symbol.dispose]: () => controller.dispose() };
  await using screen = await render(
    <div {...workspaceAreaProps("pull-requests", 1)} className="flex h-[600px] flex-col">
      {panel()}
    </div>,
  );
  const openOnHost = screen.getByRole("button", { name: "Open pull request #1 on host" });
  await expect.element(openOnHost).toBeVisible();
  const expanded = openOnHost.element() as HTMLButtonElement;
  expanded.focus();
  await expect.element(screen.getByText("Line 79")).toBeInTheDocument();
  let scroller = screen.getByText("Line 79").element().parentElement;
  while (scroller && getComputedStyle(scroller).overflowY !== "auto") {
    scroller = scroller.parentElement;
  }
  using _timers = fakeTimers();
  using moves = vi.spyOn(HTMLElement.prototype, "focus");
  // Browse mode scrolls a heading into view without moving DOM focus.
  await act(() => {
    scroller!.scrollTop = scroller!.scrollHeight;
  });
  await vi.waitFor(() => expect(expanded.closest("[inert]")).not.toBeNull());
  await act(() => vi.advanceTimersToNextFrame());
  // A programmatic focus() pulls the screen reader's browse cursor back to the header.
  expect(moves).not.toHaveBeenCalled();
});

it("closes the pull request composer when a command dialog opens and keeps the draft", async () => {
  setup();
  shown.detail = {
    ...detail,
    capabilities: { ...detail.capabilities, comment: true },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const view = (dialogOpen: boolean) => (
    <>
      {panel()}
      <CommandDialog open={dialogOpen}>
        <CommandDialogPopup aria-label="Command palette" />
      </CommandDialog>
    </>
  );
  await using screen = await render(view(false));

  const trigger = page.getByRole("button", { name: "Comment on pull request" });
  await userEvent.click(trigger);
  const commentField = page.getByLabelText("Comment on this pull request");
  await expect.element(commentField).toBeVisible();
  await userEvent.type(commentField, "Draft comment check");
  await expect.element(commentField).toHaveValue("Draft comment check");

  await screen.rerender(view(true));
  await vi.waitFor(() => {
    const composer = document.querySelector('[aria-label="Pull request composer"]');
    expect(composer).not.toBeNull();
    expect(composer).not.toHaveAttribute("data-open");
  });

  await screen.rerender(view(false));
  await vi.waitFor(() => {
    expect(document.querySelector('[data-slot="command-dialog-popup"]')).toBeNull();
  });
  await userEvent.click(trigger);
  await expect.element(commentField).toBeVisible();
  await expect.element(commentField).toHaveValue("Draft comment check");
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("stops a detail-panel checkout handoff when its loading toast is dismissed", async () => {
  setup();
  const checkoutDraftId = DraftId.make("detail-dismiss-draft");
  const checkoutThreadId = ThreadId.make("detail-dismiss-thread");
  const prepared = deferred<{
    _tag: "Success";
    value: {
      branch: string;
      worktreePath: string;
      isOnPullRequestHead: boolean;
      pullRequest: { url: string };
    };
  }>();
  newThread.mockImplementation(async (projectRef) => {
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, checkoutDraftId, {
        threadId: checkoutThreadId,
      });
    return { draftId: checkoutDraftId, threadId: checkoutThreadId };
  });
  prepareThread.mockReturnValueOnce(prepared.promise);

  await using screen = await render(<ToastProvider>{panel()}</ToastProvider>);
  const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
  await userEvent.click(resolve);
  const toast = page.getByRole("dialog", { name: "Preparing the pull request checkout..." });
  await expect.element(toast).toBeVisible();
  await vi.waitFor(() => {
    expect(prepareThread).toHaveBeenCalledTimes(1);
  });
  const waitingSend = readPendingWorkspaceDefault(checkoutDraftId);
  expect(waitingSend).not.toBeNull();
  await userEvent.click(toast.getByText("Preparing the pull request checkout..."));
  await expect.element(toast).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(toast).not.toBeInTheDocument();
  await expect(waitingSend).resolves.toBe(false);
  expect(readPendingWorkspaceDefault(checkoutDraftId)).toBeNull();

  await act(async () => {
    prepared.resolve({
      _tag: "Success",
      value: {
        branch: "feature",
        worktreePath: "/workspace-worktrees/feature",
        isOnPullRequestHead: true,
        pullRequest: { url: detail.url },
      },
    });
    await prepared.promise;
  });

  await expect.element(resolve).toBeEnabled();
  await vi.waitFor(() => {
    expect(
      useComposerDraftStore.getState().getDraftSession(checkoutDraftId)?.branch ?? null,
    ).toBeNull();
    expect(useComposerDraftStore.getState().getComposerDraft(checkoutDraftId)?.prompt ?? "").toBe(
      "",
    );
  });
});

it("closes the base-branch freshness popover when scrolling swaps the header", async () => {
  setup();
  const staleDetail: PullRequestDetailView = {
    ...detail,
    number: 42,
    url: "https://github.com/owner/repo/pull/42",
    mergeability: "mergeable",
    baseComparison: "behind",
    behindBy: 3,
    body: Array.from({ length: 80 }, (_, line) => `Line ${line}`).join("\n\n"),
    capabilities: { ...detail.capabilities, updateMethods: ["merge"] },
    viewerPermissions: { ...detail.viewerPermissions, updateMethods: ["merge"] },
  };
  shown.detail = staleDetail;
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await using screen = await render(
    <div className="flex h-[600px] flex-col">{panel(false, staleDetail)}</div>,
  );
  const triggers = screen.getByRole("button", {
    name: "This branch is out-of-date with main by 3 commits.",
  });
  const condensedTrigger = triggers.nth(0);
  const expandedTrigger = triggers.nth(1);
  await expect.element(expandedTrigger).toBeVisible();
  const expandedButton = expandedTrigger.element();
  const condensedButton = condensedTrigger.element();
  await expect.element(screen.getByText("Line 79")).toBeInTheDocument();
  let scroller = screen.getByText("Line 79").element().parentElement;
  while (scroller && getComputedStyle(scroller).overflowY !== "auto") {
    scroller = scroller.parentElement;
  }
  const popover = page.getByText("Changes can be cleanly merged.");
  const scrollTo = (top: number) =>
    act(() => {
      scroller!.scrollTop = top;
    });

  await userEvent.click(expandedTrigger);
  await expect.element(popover).toBeVisible();

  await scrollTo(scroller!.scrollHeight);
  await vi.waitFor(() => expect(expandedButton.closest("[inert]")).not.toBeNull());
  await expect.element(popover).not.toBeInTheDocument();
  await userEvent.hover(screen.getByText("Line 79"));

  await scrollTo(0);
  await vi.waitFor(() => expect(expandedButton.closest("[inert]")).toBeNull());
  await expect.element(popover).not.toBeInTheDocument();

  await scrollTo(scroller!.scrollHeight);
  await vi.waitFor(() => expect(condensedButton.closest("[inert]")).toBeNull());
  await expect.element(condensedTrigger).toBeVisible();
  await userEvent.click(condensedTrigger);
  await expect.element(popover).toBeVisible();

  await scrollTo(0);
  await vi.waitFor(() => expect(condensedButton.closest("[inert]")).not.toBeNull());
  await expect.element(popover).not.toBeInTheDocument();
  await userEvent.hover(screen.getByText("Line 0"));

  await scrollTo(scroller!.scrollHeight);
  await vi.waitFor(() => expect(condensedButton.closest("[inert]")).toBeNull());
  await expect.element(popover).not.toBeInTheDocument();
});

it("does not refresh a host for a missing reveal anchor while the thread is hidden", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const revealUrl = `${detail.url}#issuecomment-999`;
  const view = (background: boolean) => (
    <BackgroundThreadContext value={background}>
      {panel(false, detail, false, false, revealUrl)}
    </BackgroundThreadContext>
  );

  await using screen = await render(view(true));
  await act(async () => {
    await Promise.resolve();
  });
  expect(command).not.toHaveBeenCalled();
  await screen.rerender(view(false));
  await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(1));
});

it("reports activity fetch failures and refreshes expired findings data", async () => {
  setup();
  const now = 100_000;
  using _now = vi.spyOn(Date, "now").mockReturnValue(now);
  const activityAtom = pullRequestEnvironment.activity({ environmentId, input: detail });
  const freshFindingActivity = {
    comments: [],
    commentCount: 1,
    commentsTruncated: false,
    reviewThreads: [
      {
        id: "thread-1",
        path: "src/app.ts",
        line: 5,
        side: "right" as const,
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "fix null guard",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    commits: [],
  };
  const emptyActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: [],
  };
  executeQuery
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(new Error("Host rate limited")) })
    .mockResolvedValueOnce({ _tag: "Success", value: freshFindingActivity })
    .mockResolvedValueOnce({ _tag: "Success", value: emptyActivity });

  await using screen = await render(<ToastProvider>{panel(true)}</ToastProvider>);
  const openActions = () =>
    screen.getByRole("button", { name: "More pull request actions" }).click();
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await expect.element(page.getByText("Could not load pull request activity")).toBeVisible();
  await expect.element(page.getByText("Host rate limited")).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "").toBe("");

  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, { timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS }),
  );
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
    expect(draft?.reviewComments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ filePath: "src/app.ts", text: "reviewer: fix null guard" }),
      ]),
    );
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    2,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: true }),
  );

  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, {
      timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS + 1,
    }),
  );
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    3,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: false }),
  );
});
