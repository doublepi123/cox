import { WorkerPoolManager } from "@pierre/diffs/worker";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestDiffResult,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { RegistryProvider } from "@effect/atom-react";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { expect, it, vi } from "vite-plus/test";
import { Checkbox } from "../ui/checkbox";

import "~/index.css";

const {
  diffAtom,
  onlyTestFilesDiffAtom,
  pagedDiffAtom,
  orderDiffAtom,
  reviewDiffAtom,
  viewedFilesAtom,
  leadingSpaceDiffAtom,
} = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const filePatch = (path: string) =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -1,6 +1,6 @@",
      "-before()",
      "+after()",
      " one()",
      " two()",
      " three()",
      " four()",
      " five()",
      "",
    ].join("\n");
  const firstPage: PullRequestDiffResult = {
    patch: filePatch("a.ts"),
    truncated: false,
    nextCursor: null,
  };
  const pages: Record<string, PullRequestDiffResult> = {
    first: {
      patch: Array.from({ length: 40 }, (_, index) => filePatch(`early-${index}.ts`)).join(""),
      truncated: true,
      nextCursor: "page-2",
    },
    "page-2": { patch: filePatch("late.ts"), truncated: false, nextCursor: null },
  };
  return {
    // An environment query whose refetch returns equal content hands back the previous value
    // itself, so a refresh publishes a new result around the very same page.
    diffAtom: Atom.make(() => AsyncResult.success(firstPage)),
    viewedFilesAtom: Atom.make(() =>
      AsyncResult.success({
        files: mocks.viewedFixture ? [{ path: "a.ts", state: "viewed" }] : [],
        truncated: false,
      }),
    ),
    onlyTestFilesDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.test.ts") }),
    ),
    leadingSpaceDiffAtom: Atom.make(
      AsyncResult.success({
        ...firstPage,
        patch: [" note.txt", "note.txt"]
          .map((path) =>
            [
              `diff --git a/${path} b/${path}`,
              "new file mode 100644",
              "--- /dev/null",
              `+++ b/${path}`,
              "@@ -0,0 +1 @@",
              `+Added ${JSON.stringify(path)}`,
              "",
            ].join("\n"),
          )
          .join(""),
      }),
    ),
    reviewDiffAtom: Atom.make(() =>
      AsyncResult.success(
        mocks.refreshed ? { ...firstPage, patch: firstPage.patch + filePatch("b.ts") } : firstPage,
      ),
    ),
    orderDiffAtom: Atom.make(() =>
      AsyncResult.success({
        patch: [
          "src/c.browser.test.tsx",
          "src/b.test.ts",
          "src/a.logic.test.ts",
          "src/c.tsx",
          "src/b.ts",
          "src/a.logic.ts",
        ]
          .map(filePatch)
          .join(""),
        truncated: false,
        nextCursor: null,
      }),
    ),
    pagedDiffAtom: Atom.family((cursor: string) =>
      Atom.make(() => AsyncResult.success(pages[cursor]!)),
    ),
  };
});

const mocks = vi.hoisted(() => ({
  paged: false,
  holdNextPage: false,
  orderFixture: false,
  onlyTestFiles: false,
  reviewFixture: false,
  viewedFixture: false,
  withLeadingSpaceFile: false,
  refreshed: false,
  diffCommits: [] as Array<string | undefined>,
}));

vi.mock(import("~/lib/observeIntersection"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    observeIntersection: (...args: Parameters<typeof actual.observeIntersection>) =>
      mocks.holdNextPage ? () => {} : actual.observeIntersection(...args),
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const command = vi.fn();
  return { ...(await original()), useAtomCommand: (() => command) as never };
});
vi.mock(import("../ui/checkbox"), { spy: true });
vi.mock(import("./filesViewedStore"), async (original) => {
  const actual = await original();
  const { AsyncResult } = await import("effect/reactivity");
  const store = actual.createFilesViewedStore({
    flushDelayMs: 400,
    subscribeAnswers: () => () => {},
    send: async () => AsyncResult.success(undefined),
    refresh: () => {},
    reportFailure: () => {},
  });
  return { ...actual, filesViewedScope: store.scope };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      filesViewed: (() => viewedFilesAtom) as never,
      diff: (({ input }: { input: { cursor?: string; commit?: string } }) => {
        mocks.diffCommits.push(input.commit);
        if (mocks.onlyTestFiles) return onlyTestFilesDiffAtom;
        if (mocks.withLeadingSpaceFile) return leadingSpaceDiffAtom;
        if (mocks.reviewFixture) return reviewDiffAtom;
        return mocks.orderFixture
          ? orderDiffAtom
          : mocks.paged
            ? pagedDiffAtom(input.cursor ?? "first")
            : diffAtom;
      }) as never,
    },
  };
});

import { act, render } from "../../../test/render";
import PullRequestCodeTab from "./PullRequestCodeTab";

let setupCounter = 0;
let environmentId = EnvironmentId.make("environment");

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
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
    edit: { changeRequest: false, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

function setup({ paged }: { paged: boolean }) {
  environmentId = EnvironmentId.make(`environment-${(setupCounter += 1)}`);
  mocks.paged = paged;
  mocks.holdNextPage = false;
  mocks.withLeadingSpaceFile = false;
  mocks.diffCommits = [];
  return { environmentId, tab };
}

const tab = (
  refreshToken: number,
  revealRequest: { readonly path: string; readonly nonce: number } | null = null,
  withViewed = false,
  revealUrl?: string,
) => (
  <PullRequestCodeTab
    scrollerRef={() => {}}
    environmentId={environmentId}
    reference={detail}
    detail={
      withViewed
        ? { ...detail, capabilities: { ...detail.capabilities, viewedFiles: "environment" } }
        : {
            ...detail,
            changedFiles: mocks.paged ? 41 : mocks.withLeadingSpaceFile ? 2 : detail.changedFiles,
          }
    }
    selectedCommitOid={null}
    onSelectedCommitChange={() => {}}
    onRefresh={() => {}}
    refreshToken={refreshToken}
    revealRequest={revealRequest}
    revealUrl={revealUrl}
  />
);

it("can show test files again from the narrow Code tab empty state", async () => {
  setup({ paged: false });
  mocks.onlyTestFiles = true;
  using _fixture = {
    [Symbol.dispose]: () => {
      mocks.onlyTestFiles = false;
    },
  };
  const container = document.createElement("div");
  container.className = "h-[700px] w-[429px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Hide test files", exact: true }).click();

  await expect.element(screen.getByText("1 test file hidden", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Show test files", exact: true }).click();
  await expect.element(screen.getByText("a.test.ts", { exact: true }).first()).toBeVisible();
});

it("folds only the diff whose title has a leading space", async () => {
  setup({ paged: false });
  mocks.withLeadingSpaceFile = true;
  using _fixture = {
    [Symbol.dispose]: () => {
      mocks.withLeadingSpaceFile = false;
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Expand all files", exact: true }).click();

  const toggles = screen.getByRole("button", { name: /^(Expand|Collapse) diff$/ });
  await expect.element(toggles.nth(0)).toHaveAttribute("aria-expanded", "true");
  await expect.element(toggles.nth(1)).toHaveAttribute("aria-expanded", "true");
  const titles = await vi.waitFor(() => {
    const elements = toggles
      .elements()
      .map((toggle) =>
        toggle.closest("diffs-container")?.shadowRoot?.querySelector<HTMLElement>("[data-title]"),
      );
    expect(elements.map((title) => title?.textContent)).toEqual([" note.txt", "note.txt"]);
    return elements;
  });

  await act(() => {
    titles[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
  });

  await expect.element(toggles.nth(0)).toHaveAttribute("aria-expanded", "false");
  await expect.element(toggles.nth(1)).toHaveAttribute("aria-expanded", "true");
});

it("keeps tests in source order when a source basename contains a dot", async () => {
  setup({ paged: false });
  mocks.orderFixture = true;
  using _restore = {
    [Symbol.dispose]: () => {
      mocks.orderFixture = false;
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Show file tree" }).click();
  try {
    await vi.waitFor(() => {
      const tree = container.querySelector('[aria-label="Pull request #1 files"]');
      const paths = Array.from(
        tree?.shadowRoot?.querySelectorAll("[data-item-path]") ?? [],
        (row) => row.getAttribute("data-item-path"),
      ).filter((path) => path?.includes(".test."));
      expect(paths).toEqual(["src/a.logic.test.ts", "src/b.test.ts", "src/c.browser.test.tsx"]);
    });
  } finally {
    await screen.getByRole("button", { name: "Hide file tree" }).click();
  }
});

it("hides viewed files and restores them from the empty state", async () => {
  setup({ paged: false });
  mocks.viewedFixture = true;
  using _fixture = {
    [Symbol.dispose]: () => {
      mocks.viewedFixture = false;
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0, null, true), { container });
  await screen.getByRole("button", { name: "Hide viewed files", exact: true }).click();
  try {
    await expect.element(screen.getByText("Viewed files are hidden.")).toBeVisible();
  } finally {
    await screen.getByRole("button", { name: "Show viewed files", exact: true }).first().click();
    await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).toBeVisible();
  }
});

it("only redraws the changed Viewed control and keeps Shift ranges current", async () => {
  setup({ paged: false });
  mocks.orderFixture = true;
  using _fixture = {
    [Symbol.dispose]: () => {
      mocks.orderFixture = false;
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[1000px] w-[900px]";
  await using screen = await render(tab(0, null, true), { container });
  const checkboxes = screen.getByRole("checkbox", { name: "Viewed" });
  await expect.element(checkboxes.nth(3)).toBeInTheDocument();
  const click = (index: number, shiftKey = false) =>
    checkboxes
      .nth(index)
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey }));
  vi.mocked(Checkbox).mockClear();
  click(1);
  await expect.element(checkboxes.nth(1)).toBeChecked();
  const rendered = vi
    .mocked(Checkbox)
    .mock.calls.filter(([props]) => props["aria-label"] === "Viewed");
  expect(rendered.length).toBeGreaterThan(0);
  expect(rendered.every(([props]) => props.checked)).toBe(true);
  click(3, true);
  await expect.element(checkboxes.nth(2)).toBeChecked();
  await expect.element(checkboxes.nth(3)).toBeChecked();
  await expect.element(checkboxes.nth(0)).not.toBeChecked();
});

it("gives the Viewed checkbox a full touch target when the label is hidden", async () => {
  setup({ paged: false });
  const { innerWidth, innerHeight } = window;
  await page.viewport(400, 700);
  try {
    const container = document.createElement("div");
    container.className = "flex h-[600px] w-[390px]";
    await using screen = await render(tab(0, null, true), { container });
    const checkbox = screen.getByRole("checkbox", { name: "Viewed" });
    await expect.element(checkbox).toBeVisible();
    const target = checkbox.element().closest("[data-viewed-toggle]")?.getBoundingClientRect();
    expect(target?.width).toBeGreaterThanOrEqual(44);
    expect(target?.height).toBeGreaterThanOrEqual(44);
  } finally {
    await page.viewport(innerWidth, innerHeight);
  }
});

// regression: #42199 an agent's push re-keyed every file and dropped the comment being typed
it("keeps an unfinished inline comment when a background refresh changes another file", async () => {
  setup({ paged: false });
  mocks.reviewFixture = true;
  mocks.refreshed = false;
  using _fixture = {
    [Symbol.dispose]() {
      mocks.reviewFixture = false;
      mocks.refreshed = false;
    },
  };
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable = {
    ...detail,
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, inlineComment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  const header = screen.getByText("a.ts", { exact: true }).first();
  await expect.element(header).toBeVisible();
  const root = header.element().getRootNode() as ShadowRoot;
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  const input = () => screen.getByRole("textbox", { name: "Comment on lines a.ts:1" });
  await input().fill("Unsent review note");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("2 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent review note");
});

// regression: a source file's fold was keyed by the whole patch's hash, so any refresh dropped it
it("keeps a source file expanded when a background refresh changes another file", async () => {
  setup({ paged: false });
  mocks.reviewFixture = true;
  mocks.refreshed = false;
  using _fixture = {
    [Symbol.dispose]() {
      mocks.reviewFixture = false;
      mocks.refreshed = false;
    },
  };
  // Its own registry, so the refreshed patch an earlier test cached is not the starting diff.
  const backgroundTab = (backgroundRefreshToken: number) => (
    <RegistryProvider>
      <PullRequestCodeTab
        scrollerRef={() => {}}
        environmentId={environmentId}
        reference={detail}
        detail={detail}
        selectedCommitOid={null}
        onSelectedCommitChange={() => {}}
        onRefresh={() => {}}
        backgroundRefreshToken={backgroundRefreshToken}
      />
    </RegistryProvider>
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(backgroundTab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  const diffToggle = async (path: string) => {
    const header = screen.getByText(path, { exact: true }).first();
    await expect.element(header).toBeVisible();
    const { host } = header.element().getRootNode() as ShadowRoot;
    return page.elementLocator(host).getByRole("button", { name: /^(Expand|Collapse) diff$/ });
  };
  const toggle = await diffToggle("a.ts");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");

  mocks.refreshed = true;
  await screen.rerender(backgroundTab(1));

  await expect.element(screen.getByText("2 files", { exact: true })).toBeVisible();
  await expect.element(await diffToggle("a.ts")).toHaveAttribute("aria-expanded", "true");
});

it("keeps the diff after a refresh that brings back the same page", async () => {
  setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();

  await screen.rerender(tab(1));

  await expect
    .element(screen.getByText("This pull request has no file changes."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
});

function pagedContainer() {
  const container = document.createElement("div");
  container.className = "flex h-[500px] w-[900px]";
  return container;
}

// Rows are virtualized, so a header far down is not rendered until the view scrolls to it.
async function expectFileHeaderShown(
  screen: Awaited<ReturnType<typeof render>>,
  container: HTMLElement,
  path: string,
) {
  const header = screen.getByText(path, { exact: true }).first();
  await expect.element(header).toBeInTheDocument();
  await vi.waitFor(() => {
    const top = header.element().getBoundingClientRect().top;
    const bounds = container.getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(bounds.top);
    expect(top).toBeLessThan(bounds.top + bounds.height / 2);
  });
}

it("scrolls to a file asked for as the tab opens", async () => {
  setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0, { path: "early-39.ts", nonce: 1 }), { container });

  await expectFileHeaderShown(screen, container, "early-39.ts");
});

it("pages forward to a file asked for that is not loaded yet, then scrolls to it", async () => {
  setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("early-0.ts", { exact: true }).first()).toBeVisible();
  await expect.element(screen.getByText("41 files", { exact: true })).toBeVisible();

  await screen.rerender(tab(0, { path: "late.ts", nonce: 1 }));

  await expectFileHeaderShown(screen, container, "late.ts");
  await expect.element(screen.getByText("41 files", { exact: true })).toBeVisible();
});

it("pages forward and opens a file targeted by a PR diff link", async () => {
  setup({ paged: true });
  const container = pagedContainer();
  const url = `${detail.url}/files#diff-9463d44334045076ca77b68ac6743a022c4dff2aaa3f1b2d1b619682563b6328`;
  await using screen = await render(tab(0, null, false, url), { container });
  await expectFileHeaderShown(screen, container, "late.ts");
});

it("places the plus right after the file count while more diff pages remain", async () => {
  setup({ paged: true });
  mocks.holdNextPage = true;
  const partialDetail: PullRequestDetailView = {
    ...detail,
    changedFiles: 0,
    capabilities: { ...detail.capabilities, viewedFiles: "environment" },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={partialDetail}
      detail={partialDetail}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />,
    { container },
  );

  await expect.element(screen.getByText("40+ files", { exact: true })).toBeVisible();
});

it("never requests the diff of a selected commit the pull request no longer has", async () => {
  setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  // The timeline can open a commit that a force-push removed from the pull request.
  await using screen = await render(
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={detail}
      detail={{
        ...detail,
        commits: [
          {
            oid: "kept",
            messageHeadline: "Kept commit",
            committedDate: "2026-09-01T00:00:00Z",
          },
        ],
      }}
      selectedCommitOid="gone"
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />,
    { container },
  );

  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Diff scope: All commits" }))
    .toBeVisible();
  expect(mocks.diffCommits).not.toContain("gone");
});

it("hands panel focus from the loading diff to the diff once the diff workers start", async () => {
  setup({ paged: false });
  let ready = false;
  let start = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  using _isInitialized = vi
    .spyOn(WorkerPoolManager.prototype, "isInitialized")
    .mockImplementation(() => ready);
  using initialize = vi.spyOn(WorkerPoolManager.prototype, "initialize").mockReturnValue(started);
  using _isWorking = vi.spyOn(WorkerPoolManager.prototype, "isWorkingPool").mockReturnValue(true);
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  // A conversation off the diff puts a panel where the loading body was, which could reuse its node.
  const withOrphan: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread",
        path: "gone.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
  };
  await using screen = await render(
    <div {...workspaceAreaProps("panel", 4, "Workspace panel")} className="flex flex-1">
      <PullRequestCodeTab
        scrollerRef={() => {}}
        environmentId={environmentId}
        reference={detail}
        detail={withOrphan}
        selectedCommitOid={null}
        onSelectedCommitChange={() => {}}
        onRefresh={() => {}}
      />
    </div>,
    { container },
  );
  const focus = createWorkspaceFocusController(document);
  using _focus = { [Symbol.dispose]: focus.dispose };
  await expect.element(screen.getByText("Loading pull request diff...")).toBeVisible();
  const loading = container.querySelector("[data-workspace-focus-default]");
  expect(loading).not.toBeNull();
  expect(initialize).toHaveBeenCalled();
  expect(focus.focus("panel")).toBe(true);
  expect(document.activeElement).toBe(loading);

  await act(async () => {
    ready = true;
    start();
    await started;
  });
  await expect.poll(() => container.querySelector(".diff-render-surface:focus")).not.toBeNull();
});

it("keeps an unsent reply to a review conversation through a background diff refresh", async () => {
  setup({ paged: false });
  mocks.reviewFixture = true;
  mocks.refreshed = false;
  using _fixture = {
    [Symbol.dispose]() {
      mocks.reviewFixture = false;
      mocks.refreshed = false;
    },
  };
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "a.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, reply: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await input().fill("Unsent reply");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));
  await expect.element(screen.getByText("2 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent reply");

  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  mocks.refreshed = false;
  await screen.rerender(reviewTab(2));
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await expect.element(input()).not.toBeInTheDocument();
});

it("keeps an expanded file expanded when remounted, as after a thread switch", async () => {
  const { tab } = setup({ paged: false });
  {
    const container = document.createElement("div");
    container.className = "flex h-[700px] w-[900px]";
    await using screen = await render(tab(0), { container });
    const expand = screen.getByRole("button", { name: "Expand diff", exact: true });
    await expect.element(expand).toHaveAttribute("aria-expanded", "false");
    await expand.click();
    await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  }

  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

it("comes back at the diff scroll position it left when remounted", async () => {
  const { tab } = setup({ paged: true });
  const surface = () => document.querySelector<HTMLElement>(".diff-render-surface")!;
  {
    await using screen = await render(tab(0), { container: pagedContainer() });
    await expect.element(screen.getByText("early-0.ts", { exact: true })).toBeVisible();
    surface().scrollTop = 600;
    surface().dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
  }

  await using screen = await render(tab(0), { container: pagedContainer() });
  await expect.element(screen.getByText(/\.ts$/).first()).toBeInTheDocument();
  await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
});
