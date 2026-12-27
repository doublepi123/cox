import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  CheckpointRef,
  CheckpointScopeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type AssetResource,
  type ClientSettings,
  type OrchestrationGetTurnDiffResult,
  type ProjectTrackedFolder,
  type ReviewBranchCommitsResult,
  type ReviewDiffPreviewResult,
  type ReviewDiffPreviewSource,
  type ScopedThreadRef,
  type VcsListRefsResult,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { type ReactNode, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render, stubGlobal } from "../../test/render";
import { makeThreadFixture } from "~/test-fixtures";

type ResultAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, Error>>;
type PatchAtom = Atom.Writable<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>;

const state = vi.hoisted(() => ({
  thread: null as ReturnType<typeof makeThreadFixture> | null,
  threadRef: null as ScopedThreadRef | null,
  previews: new Map<string | null, ResultAtom<ReviewDiffPreviewResult>>(),
  patch: null as unknown as ResultAtom<ReviewDiffPreviewSource>,
  filePatches: new Map<string, PatchAtom>(),
  fileContextMenu: vi.fn(),
  requestedPaths: new Set<string>(),
  diffFilesCollapsed: false,
  diffLayout: "stacked" as ClientSettings["diffLayout"],
  codeViewMounts: 0,
  project: {
    workspaceRoot: "/project",
    repositoryIdentity: null as { rootPath: string } | null,
    trackedFolders: [] as ReadonlyArray<ProjectTrackedFolder>,
  },
  toolCallItem: null as unknown,
  config: null as unknown as Atom.Atom<null>,
  status: null as unknown as ResultAtom<VcsStatusResult>,
  statusByCwd: new Map<string, ResultAtom<VcsStatusResult>>(),
  localRefs: null as unknown as ResultAtom<VcsListRefsResult>,
  remoteRefs: null as unknown as ResultAtom<VcsListRefsResult>,
  commits: null as unknown as ResultAtom<ReviewBranchCommitsResult>,
  checkpoints: [] as unknown[],
  checkpointDiff: null as Partial<OrchestrationGetTurnDiffResult> | null,
  taskFolder: null as unknown as ResultAtom<unknown>,
  editorOpens: [] as Array<{
    target: string;
    options: { readonly exactPath?: boolean } | undefined;
  }>,
  checkpointDiffReads: 0,
  turnItemDetailReads: 0,
}));

vi.mock("~/state/server", () => ({
  serverEnvironment: { configValueAtom: () => state.config },
}));
vi.mock("~/state/review", () => ({
  reviewEnvironment: {
    diffPreview: ({ input }: { input: { baseRef?: string } }) =>
      state.previews.get(input.baseRef ?? null)!,
    branchCommits: () => state.commits,
    diffFilePatch: ({ input }: { input: { request: { file: { path: string } } } }) => {
      const path = input.request.file.path;
      state.requestedPaths.add(path);
      return state.filePatches.get(path) ?? state.patch;
    },
    diffFileContents: {},
  },
}));
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {
    status: ({ input }: { input: { cwd: string } }) =>
      state.statusByCwd.get(input.cwd) ?? state.status,
    listRefs: ({ input }: { input: { refKind: "local" | "remote" } }) =>
      input.refKind === "local" ? state.localRefs : state.remoteRefs,
  },
}));
vi.mock("~/state/entities", () => ({
  useThreadWorkspace: () =>
    state.thread === null
      ? null
      : { projectId: state.thread.projectId, worktreePath: state.thread.worktreePath },
  useProject: () => state.project,
  useThreadCheckpointSummaries: () => state.checkpoints,
  useQuietThreadVisibleTurnItems: () => [],
  useQuietThreadProjection: () => null,
  useEnvironmentSupportsReviewFileGroups: () => false,
}));
vi.mock("~/state/filesystem", () => ({
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
  filesystemEnvironment: { taskFolder: () => state.taskFolder },
}));
vi.mock("~/hooks/useThreadRouteTarget", () => ({ useThreadRouteRef: () => state.threadRef }));
vi.mock("~/hooks/useSettings", () => {
  const settings = () => ({
    ...DEFAULT_CLIENT_SETTINGS,
    diffFilesCollapsed: state.diffFilesCollapsed,
    diffLayout: state.diffLayout,
  });
  return {
    useClientSettings: (select: (settings: ClientSettings) => unknown) => select(settings()),
    getClientSettings: settings,
    ensureClientSettingsHydrated: async () => {},
    updateClientSettings: async () => {},
  };
});
vi.mock("~/hooks/useTheme", () => ({
  useRenderedAppearance: () => "dark",
  getRenderedAppearance: () => "dark",
  subscribeRenderedAppearance: () => () => {},
  useTheme: () => ({ resolvedTheme: "dark" }),
}));
vi.mock("~/state/queries", () => ({
  useCheckpointDiff: (_input: unknown, options?: { readonly enabled?: boolean }) => {
    if (options?.enabled) state.checkpointDiffReads += 1;
    return { data: state.checkpointDiff, error: null, isPending: false };
  },
  useTurnItemDetail: (target: unknown) => {
    if (target !== null) state.turnItemDetailReads += 1;
    return {
      data: state.toolCallItem ? { item: state.toolCallItem } : null,
      error: null,
      isPending: false,
    };
  },
  useDebouncedValue: <A,>(value: A) => value,
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => async () => {} }));
vi.mock("~/editorPreferences", () => ({
  useOpenInPreferredEditor:
    () => async (target: string, options?: { readonly exactPath?: boolean }) => {
      state.editorOpens.push({ target, options });
      return { _tag: "Success" };
    },
}));
vi.mock("~/fileContextMenu", () => ({ useFileContextMenuHandler: () => state.fileContextMenu }));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => async () => {} }));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (
    environmentId: EnvironmentId | null,
    resource: AssetResource | null,
    revision?: string | null,
  ) => {
    if (
      state.thread === null &&
      (environmentId !== "environment" ||
        resource?._tag !== "draft-workspace-file" ||
        resource.cwd !== cwd ||
        !resource.path.startsWith(cwd + "/"))
    ) {
      return { _tag: "Failure" as const };
    }
    return {
      _tag: "Success" as const,
      url: `data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==#${revision ?? ""}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
  },
}));
vi.mock("./DiffFilePathCopyButton", () => ({ DiffFilePathCopyButton: () => null }));
vi.mock("./diffs/StyledDiffCodeView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./diffs/StyledDiffCodeView")>();
  const { createElement, useEffect } = await import("react");
  return {
    ...actual,
    StyledDiffCodeView: (props: Parameters<typeof actual.StyledDiffCodeView>[0]) => {
      useEffect(() => {
        state.codeViewMounts += 1;
      }, []);
      return createElement(actual.StyledDiffCodeView, props);
    },
  };
});

import DiffPanel from "./DiffPanel";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import { PreviewPanelShell, type PreviewPanelMode } from "./preview/PreviewPanelShell";
import type { PreviewPanelInlineSize } from "~/hooks/usePreviewPanelInlineSize";
import { useDiffPanelSessionStore, useDiffPanelStore } from "~/diffPanelStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

type TestRightPanelTabsProps = {
  readonly mode: PreviewPanelMode;
  readonly maximized?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly inlineSize: PreviewPanelInlineSize;
  readonly layoutControls: ReactNode;
  readonly children: ReactNode;
};

vi.mock("./RightPanelTabs", () => ({
  RightPanelTabs: (props: TestRightPanelTabsProps) => (
    <PreviewPanelShell
      mode={props.mode}
      maximized={props.maximized ?? false}
      open={props.open ?? true}
      inlineSize={props.inlineSize}
    >
      <div className="flex min-h-12 shrink-0 items-center justify-end">{props.layoutControls}</div>
      {props.children}
    </PreviewPanelShell>
  ),
}));

const cwd = "/project-worktree";
const errorMessage = "Could not find a common commit between 'origin/orphan' and HEAD.";

function preview(): ReviewDiffPreviewResult {
  return {
    cwd,
    generatedAt: DateTime.makeUnsafe("2026-10-30T00:00:00Z"),
    sources: [
      {
        id: "branch",
        kind: "branch-range",
        title: "Changes",
        baseRef: "main",
        headRef: "dev",
        diff: "",
        diffHash: "empty",
        truncated: false,
        patchesDeferred: true,
        files: [],
      },
    ],
  };
}

function setup(failedBaseRef: string | null, threadId = "thread") {
  const reset = () => {
    useDiffPanelStore.setState({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
      keepSelectionOnOpenThreadKey: null,
    });
    useDiffPanelSessionStore.setState({
      collapsedFileKeysByScopeKey: {},
      knownFileKeysByScopeKey: {},
    });
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
  };
  reset();
  localStorage.removeItem("t3code.diffFileTreeOpen");
  state.filePatches.clear();
  state.requestedPaths.clear();
  state.statusByCwd.clear();
  state.diffFilesCollapsed = false;
  state.diffLayout = DEFAULT_CLIENT_SETTINGS.diffLayout;
  state.codeViewMounts = 0;
  state.project = { workspaceRoot: "/project", repositoryIdentity: null, trackedFolders: [] };
  state.editorOpens = [];
  state.checkpointDiffReads = 0;
  state.turnItemDetailReads = 0;
  useRightPanelStore.setState({ byThreadKey: {} });
  state.taskFolder = Atom.make(AsyncResult.success({ taskFolder: null }));
  state.toolCallItem = null;
  state.checkpoints = [];
  state.checkpointDiff = null;
  const patch = Atom.make<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>(
    AsyncResult.initial(),
  );
  state.patch = patch;
  state.threadRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make(threadId),
  };
  state.thread = makeThreadFixture({
    ...state.threadRef,
    id: state.threadRef.threadId,
    projectId: ProjectId.make("project"),
    branch: "dev",
    worktreePath: cwd,
  });
  state.previews.clear();
  state.previews.set(null, Atom.make(AsyncResult.success(preview())));
  state.previews.set("main", Atom.make(AsyncResult.success(preview())));
  state.previews.set(failedBaseRef, Atom.make(AsyncResult.fail(new Error(errorMessage))));
  state.config = Atom.make(null);
  state.status = Atom.make(
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "dev",
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    }),
  );
  const refs = (names: string[], isRemote: boolean): VcsListRefsResult => ({
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: null,
    totalCount: names.length,
    refs: names.map((name) => ({
      name,
      isRemote,
      ...(isRemote ? { remoteName: "origin" } : {}),
      current: name === "dev",
      isDefault: name === "main",
      worktreePath: null,
    })),
  });
  state.localRefs = Atom.make(AsyncResult.success(refs(["dev", "main"], false)));
  state.remoteRefs = Atom.make(AsyncResult.success(refs(["origin/orphan"], true)));
  state.commits = Atom.make(AsyncResult.success({ commits: [], truncated: false }));
  useDiffPanelStore.getState().selectBranchBaseRef(state.threadRef, failedBaseRef);
  const registry = AtomRegistry.make();
  return {
    registry,
    patch,
    threadRef: state.threadRef,
    [Symbol.dispose]() {
      registry.dispose();
      reset();
    },
  };
}

it.each([
  {
    name: "a saved unrelated branch",
    failedBaseRef: "origin/orphan",
    recovery: "Automatic",
    baseRef: null,
  },
  {
    name: "an automatic base with unrelated history",
    failedBaseRef: null,
    recovery: "main",
    baseRef: "main",
  },
])(
  "recovers from $name without leaving the diff panel",
  async ({ failedBaseRef, recovery, baseRef }) => {
    using context = setup(failedBaseRef);
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText(errorMessage, { exact: true })).toBeVisible();
    const selector = screen.getByRole("combobox", { name: /Change comparison target/ });
    await vi.waitFor(() => expect(selector.query()).not.toBeNull());
    await userEvent.click(selector);
    await expect.element(page.getByRole("option", { name: "main", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: recovery, exact: true }));
    await expect.element(screen.getByText("No net changes in this selection.")).toBeVisible();
    await expect.element(screen.getByText(errorMessage, { exact: true })).not.toBeInTheDocument();
    const key = scopedThreadKey(context.threadRef);
    await vi.waitFor(() => {
      expect(useDiffPanelStore.getState().byThreadKey[key]).toEqual({ kind: "branch", baseRef });
      expect(useDiffPanelStore.getState().branchBaseRefByThreadKey[key]).toBe(baseRef);
    });
  },
);

// A repository the picker selects in a plain task folder has a status of its own.
it.each([
  { checkout: "the thread folder", repository: null },
  { checkout: "a selected repository", repository: `${cwd}/api` },
])("rereads the Uncommitted list after the Git menu commits $checkout", async ({ repository }) => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setup(null);
  const path = "committed.txt";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    kind: "working-tree" as const,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  let reads = 0;
  state.previews.set(
    null,
    Atom.readable(() => {
      reads += 1;
      return AsyncResult.success({ ...metadata, sources: [source] });
    }),
  );
  const dirty = (insertions: number) =>
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "dev",
      hasWorkingTreeChanges: insertions > 0,
      workingTree: { rootPath: cwd, files: [], insertions, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    });
  const status = Atom.make(dirty(1));
  if (repository === null) {
    state.status = status;
  } else {
    state.status = Atom.make(
      AsyncResult.success({
        ...AsyncResult.getOrThrow(dirty(0)),
        isRepo: false,
        refName: null,
        workingTree: { files: [], insertions: 0, deletions: 0 },
      }),
    );
    state.statusByCwd.set(repository, status);
    state.project = { ...state.project, trackedFolders: [{ path: "api", name: "api" }] };
    state.taskFolder = Atom.make(
      AsyncResult.success({
        taskFolder: {
          root: cwd,
          repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
        },
      }),
    );
  }
  useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => {
    const title = [...screen.container.querySelectorAll("diffs-container")]
      .map((block) => block.shadowRoot?.querySelector<HTMLElement>("[data-title]"))
      .find((candidate) => candidate?.textContent === path);
    expect(title).toBeDefined();
  });
  const readsBeforeCommit = reads;
  context.registry.set(status, dirty(0));
  await vi.waitFor(() => expect(reads).toBeGreaterThan(readsBeforeCommit));
});

it("shows a type change's aggregate counts only in the panel summary", async () => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setup("origin/orphan");
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path: "entry", previousPath: null, additions: 1, deletions: 2 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  const countStats = () =>
    screen.container.querySelectorAll('[role="group"][aria-label="1 addition, 2 deletions"]')
      .length;
  await vi.waitFor(() => expect(countStats()).toBe(2));
  await userEvent.click(screen.getByRole("button", { name: "Expand entry", exact: true }));
  await act(() =>
    context.registry.set(
      context.patch,
      AsyncResult.success({
        ...source,
        diff:
          "diff --git a/entry b/entry\ndeleted file mode 100644\n--- a/entry\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-old 1\n-old 2\n" +
          "diff --git a/entry b/entry\nnew file mode 120000\n--- /dev/null\n+++ b/entry\n@@ -0,0 +1 @@\n+target\n\\ No newline at end of file\n",
      }),
    ),
  );
  await vi.waitFor(() => {
    const blocks = [...screen.container.querySelectorAll("diffs-container")].map(
      (block) => block.shadowRoot?.textContent ?? "",
    );
    expect(blocks.join("\n")).toContain("old 2");
    expect(blocks.join("\n")).toContain("target");
    expect(countStats()).toBe(1);
  });
});

it.each([false, true])(
  "expands an unloaded file on the first click with default collapse %s",
  async (collapsed) => {
    using context = setup("origin/orphan");
    state.diffFilesCollapsed = collapsed;
    const path = `pending-${collapsed}.txt`;
    const metadata = preview();
    const source = {
      ...metadata.sources[0]!,
      files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
    };
    state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
    useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
        </div>
      </RegistryContext.Provider>,
    );
    const toggle = screen.getByRole("button", { name: `Expand ${path}`, exact: true });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    act(() =>
      context.registry.set(
        context.patch,
        AsyncResult.success({
          ...source,
          diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
        }),
      ),
    );
    const loadedToggle = screen.getByRole("button", { name: `Collapse ${path}`, exact: true });
    await expect.element(loadedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("after", { exact: true })).toBeVisible();
    await userEvent.click(loadedToggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  },
);

it("keeps a file that appears later collapsed after another one was expanded", async () => {
  using context = setup("origin/orphan");
  state.diffFilesCollapsed = true;
  const metadata = preview();
  const stat = (path: string) => ({ path, previousPath: null, additions: 1, deletions: 1 });
  const diff = (path: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`;
  const source = { ...metadata.sources[0]!, files: [stat("first.txt")], diff: diff("first.txt") };
  const previewAtom = Atom.make(
    AsyncResult.success({ ...metadata, sources: [{ ...source, patchesDeferred: false }] }),
  );
  state.previews.set("main", previewAtom);
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Expand first.txt", exact: true }));
  await act(() =>
    context.registry.set(
      previewAtom,
      AsyncResult.success({
        ...metadata,
        sources: [
          {
            ...source,
            patchesDeferred: false,
            files: [stat("first.txt"), stat("second.txt")],
            diff: diff("first.txt") + diff("second.txt"),
          },
        ],
      }),
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: "Expand second.txt", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
});

function setupFiles(paths: string[], threadId = "thread") {
  const context = setup("origin/orphan", threadId);
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: paths.map((path) => ({ path, previousPath: null, additions: 1, deletions: 1 })),
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  for (const path of paths) {
    state.filePatches.set(
      path,
      Atom.make<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>(AsyncResult.initial()),
    );
  }
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  return {
    ...context,
    load(path: string, lineCount = 1) {
      const before = Array.from({ length: lineCount }, (_, index) => `-before-${path}-${index}`);
      const after = Array.from({ length: lineCount }, (_, index) => `+after-${path}-${index}`);
      return act(() =>
        context.registry.set(
          state.filePatches.get(path)!,
          AsyncResult.success({
            ...source,
            files: source.files.filter((file) => file.path === path),
            diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,${lineCount} +1,${lineCount} @@\n${[...before, ...after].join("\n")}\n`,
          }),
        ),
      );
    },
  };
}

async function viewportScope(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

function controlledIntersectionObserver() {
  const targets = new Map<Element, ControlledIntersectionObserver>();
  class ControlledIntersectionObserver {
    readonly root: Element | Document | null;
    readonly rootMargin: string;
    readonly thresholds: ReadonlyArray<number>;
    constructor(
      readonly callback: IntersectionObserverCallback,
      options: IntersectionObserverInit = {},
    ) {
      this.root = options.root ?? null;
      this.rootMargin = options.rootMargin ?? "0px";
      const threshold = options.threshold ?? 0;
      this.thresholds = Array.isArray(threshold) ? threshold : [threshold];
    }
    observe(target: Element) {
      targets.set(target, this);
    }
    unobserve(target: Element) {
      if (targets.get(target) === this) targets.delete(target);
    }
    disconnect() {
      for (const [target, owner] of targets) {
        if (owner === this) targets.delete(target);
      }
    }
    takeRecords() {
      return [];
    }
    intersect(target: Element, isIntersecting: boolean) {
      if (targets.get(target) !== this) throw new Error("Target is not observed.");
      this.callback(
        [{ target, isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
  }
  const stub = stubGlobal("IntersectionObserver", ControlledIntersectionObserver);
  return {
    intersect(target: Element, isIntersecting: boolean) {
      const observer = targets.get(target);
      if (!observer) throw new Error("Target is not observed.");
      observer.intersect(target, isIntersecting);
    },
    isObserved(target: Element) {
      return targets.has(target);
    },
    [Symbol.dispose]() {
      stub[Symbol.dispose]();
    },
  };
}

function coarsePointerScope() {
  const matchMedia = window.matchMedia.bind(window);
  return stubGlobal("matchMedia", (query: string) => {
    const media = matchMedia(query);
    if (query === "(pointer: coarse)") {
      Object.defineProperty(media, "matches", { value: true });
    }
    return media;
  });
}

const shortcutContext = {
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
};

function ChatDiffPanel({
  context,
  maximized = false,
}: {
  readonly context: ReturnType<typeof setupFiles>;
  readonly maximized?: boolean;
}) {
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  return (
    <RegistryContext.Provider value={context.registry}>
      <div
        ref={setWorkspaceLayoutElement}
        className="flex h-[800px] w-full min-w-0 overflow-hidden"
      >
        <div className="min-w-0 flex-1">Chat</div>
        <ChatRightPanel
          threadRef={context.threadRef}
          sheet={false}
          maximized={maximized}
          workspaceLayoutElement={workspaceLayoutElement}
          widthStorageKey="test-mobile-diff-panel-width"
          sheetAnimationDurationMs={0}
          onCloseSheet={() => {}}
          open
          keybindings={[]}
          getShortcutContext={() => shortcutContext}
          layoutControls={null}
          surfaces={[{ id: "diff", kind: "diff" }]}
          environmentId={context.threadRef.environmentId}
          activeSurfaceId="diff"
          pendingSurfaceIds={new Set()}
          terminalLabelsById={new Map()}
          onActivate={() => {}}
          onCloseSurface={() => {}}
          onCloseSelectedSurfaces={() => {}}
          onCloseOtherSurfaces={() => {}}
          onCloseSurfacesToRight={() => {}}
          onCloseAllSurfaces={() => {}}
          onCopyFilePath={() => {}}
          onAddBrowser={() => {}}
          onAddBrowserInProfile={() => {}}
          onAddTerminal={() => {}}
          onAddDiff={() => {}}
          onAddFiles={() => {}}
          onAddPullRequest={() => {}}
          onAddPullRequests={() => {}}
          browserAvailable={false}
          terminalAvailable={false}
          diffAvailable
          filesAvailable={false}
          pullRequestAvailable={false}
          pullRequestsAvailable={false}
          sideChatAvailable={false}
        >
          <DiffPanel
            mode="embedded"
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </ChatRightPanel>
      </div>
    </RegistryContext.Provider>
  );
}

function previewPanel() {
  const element = document.querySelector("[data-preview-panel-mode]");
  if (!(element instanceof HTMLElement)) throw new Error("Missing preview panel");
  return element;
}

it("defaults to an overflow-free unified diff with touch targets at 360px", async () => {
  await using _viewport = await viewportScope(360, 800);
  using _pointer = coarsePointerScope();
  using context = setupFiles(["mobile.ts"]);
  state.diffLayout = "split";
  await using _screen = await render(<ChatDiffPanel context={context} maximized />);
  await context.load("mobile.ts");
  await expect.element(page.getByText("after-mobile.ts-0", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Stacked diff view", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => {
    const diff = document
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector("[data-diff-type]");
    expect(diff?.getAttribute("data-diff-type")).toBe("single");
  });
  const close = page.getByRole("button", { name: "Close panel", exact: true }).element();
  const closeRect = close.getBoundingClientRect();
  expect(closeRect.width).toBeGreaterThanOrEqual(44);
  expect(closeRect.height).toBeGreaterThanOrEqual(44);
  const collapse = page
    .getByRole("button", { name: "Collapse mobile.ts", exact: true })
    .element()
    .getBoundingClientRect();
  expect(collapse.width).toBeGreaterThanOrEqual(44);
  expect(collapse.height).toBeGreaterThanOrEqual(44);
  expect(previewPanel().getBoundingClientRect().width).toBe(360);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
});

it("switches the active file from the mobile file selector", async () => {
  await using _viewport = await viewportScope(360, 800);
  using _pointer = coarsePointerScope();
  using context = setupFiles(["first.ts", "second.ts"]);
  state.diffFilesCollapsed = true;
  await using _screen = await render(<ChatDiffPanel context={context} />);
  await context.load("first.ts");
  await context.load("second.ts");
  const selector = page.getByRole("combobox", { name: "Jump to changed file", exact: true });
  await expect.element(selector).toHaveValue("first.ts");
  await expect
    .element(page.getByRole("button", { name: "Expand second.ts", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  await selector.selectOptions("second.ts");
  await expect.element(selector).toHaveValue("second.ts");
  await expect
    .element(page.getByRole("button", { name: "Collapse second.ts", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("after-second.ts-0", { exact: true })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
});

it("moves between resizable inline and full-width sheet layouts across resizes", async () => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setupFiles(["resize.ts"]);
  state.diffLayout = "split";
  await using _screen = await render(<ChatDiffPanel context={context} />);
  await context.load("resize.ts");
  await expect.element(page.getByText("after-resize.ts-0", { exact: true })).toBeVisible();
  expect(previewPanel().dataset.previewPanelMode).toBe("inline");
  expect(previewPanel().getBoundingClientRect().width).toBeGreaterThan(360);
  await expect
    .element(page.getByRole("button", { name: "Split diff view", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  await page.viewport(360, 800);
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await vi.waitFor(() => {
    expect(previewPanel().dataset.previewPanelMode).toBe("sheet");
    expect(previewPanel().getBoundingClientRect().width).toBe(360);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  });
  await expect
    .element(page.getByRole("button", { name: "Stacked diff view", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  await page.viewport(1280, 800);
  await vi.waitFor(() => {
    expect(previewPanel().dataset.previewPanelMode).toBe("inline");
    expect(previewPanel().getBoundingClientRect().width).toBeGreaterThan(360);
  });
  await expect
    .element(page.getByRole("button", { name: "Split diff view", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

it("refreshes Uncommitted when Git status replaces a file at the same totals", async () => {
  using context = setup(null);
  const initial = AsyncResult.getOrThrow(context.registry.get(state.status));
  const statusFor = (path: string) =>
    AsyncResult.success({
      ...initial,
      hasWorkingTreeChanges: true,
      workingTree: {
        rootPath: cwd,
        files: [{ path, insertions: 1, deletions: 1 }],
        insertions: 1,
        deletions: 1,
      },
    });
  const status = Atom.make<AsyncResult.AsyncResult<VcsStatusResult, Error>>(statusFor("first.ts"));
  state.status = status;
  let changedPath = "first.ts";
  const metadata = preview();
  state.previews.set(
    null,
    Atom.make(() =>
      AsyncResult.success({
        ...metadata,
        sources: [
          {
            ...metadata.sources[0]!,
            kind: "working-tree" as const,
            diffHash: changedPath,
            files: [{ path: changedPath, previousPath: null, additions: 1, deletions: 1 }],
          },
        ],
      }),
    ),
  );
  useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByRole("button", { name: /^(Expand|Collapse) first[.]ts$/ }))
    .toBeVisible();
  changedPath = "second.ts";
  await act(() => context.registry.set(status, statusFor(changedPath)));
  await expect
    .element(screen.getByRole("button", { name: /^(Expand|Collapse) second[.]ts$/ }))
    .toBeVisible();
});

it("loads deferred patches visible near the viewport and clears the footer", async () => {
  await using _viewport = await viewportScope(1280, 800);
  const paths = Array.from({ length: 9 }, (_, index) => `file-${index + 1}.txt`);
  using context = setupFiles(paths, "near-viewport-thread");
  // The browser may deliver the first intersection before render() resolves.
  // Snapshot the initial batch before the real callback can request more.
  let initialBatch: string[] | undefined;
  using _observer = stubGlobal(
    "IntersectionObserver",
    class extends IntersectionObserver {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, observer) => {
          if (options?.rootMargin === "600px" && entries.some((entry) => entry.isIntersecting))
            initialBatch ??= [...state.requestedPaths];
          callback(entries, observer);
        }, options);
      }
    },
  );
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => expect(initialBatch).toEqual(paths.slice(0, 4)));
  await vi.waitFor(() => expect([...state.requestedPaths].toSorted()).toEqual(paths.toSorted()));
  for (const path of paths) await context.load(path, 80);
  await expect
    .element(screen.getByRole("button", { name: "Collapse file-1.txt", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByRole("status", { name: "Loading diff…" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show file tree", exact: true }));
  await userEvent.click(screen.getByRole("treeitem", { name: paths[8]!, exact: true }));
  await expect
    .element(screen.getByRole("button", { name: `Collapse ${paths[8]}`, exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await context.load(paths[8]!, 1);
  await expect.element(screen.getByText("after-file-9.txt-0", { exact: true })).toBeVisible();
});

it("requests far deferred patches only after the loading boundary reaches the viewport", async () => {
  await using _viewport = await viewportScope(1280, 800);
  const paths = Array.from({ length: 12 }, (_, index) => `remote-${index + 1}.txt`);
  using context = setupFiles(paths, "far-viewport-thread");
  using observer = controlledIntersectionObserver();
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  expect([...state.requestedPaths]).toEqual(paths.slice(0, 4));
  await expect.element(screen.getByRole("status", { name: "Loading diff…" })).toBeInTheDocument();
  const footer = screen.getByRole("status", { name: "Loading diff…" });
  expect(observer.isObserved(footer.element())).toBe(true);
  for (const path of paths.slice(0, 4)) await context.load(path, 80);
  expect([...state.requestedPaths]).toEqual(paths.slice(0, 4));
  expect(state.requestedPaths.has(paths[11]!)).toBe(false);
  await act(() => observer.intersect(footer.element(), true));
  await vi.waitFor(() => expect([...state.requestedPaths]).toEqual(paths.slice(0, 8)));
  expect(state.requestedPaths.has(paths[11]!)).toBe(false);
  for (const path of paths.slice(4, 8)) await context.load(path, 80);
  await vi.waitFor(() => expect([...state.requestedPaths].toSorted()).toEqual(paths.toSorted()));
  expect(state.requestedPaths.has(paths[11]!)).toBe(true);
  for (const path of paths.slice(8)) await context.load(path, 80);
  await expect
    .element(screen.getByRole("status", { name: "Loading diff…" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show file tree", exact: true }));
  await userEvent.click(screen.getByRole("treeitem", { name: paths[11]!, exact: true }));
  await expect
    .element(screen.getByRole("button", { name: `Collapse ${paths[11]}`, exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await context.load(paths[11]!, 1);
  await expect.element(screen.getByText(`after-${paths[11]}-0`, { exact: true })).toBeVisible();
});

it("selects an unloaded file by path from the tree without requesting the intervening files", async () => {
  await using _viewport = await viewportScope(1280, 800);
  const paths = Array.from({ length: 6 }, (_, index) => `tree-${index + 1}.txt`);
  using context = setupFiles(paths);
  state.diffFilesCollapsed = true;
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  expect([...state.requestedPaths]).toEqual(paths.slice(0, 4));
  await userEvent.click(screen.getByRole("button", { name: "Show file tree", exact: true }));
  await userEvent.click(screen.getByRole("treeitem", { name: paths[5]!, exact: true }));
  await vi.waitFor(() =>
    expect([...state.requestedPaths]).toEqual([...paths.slice(0, 4), paths[5]!]),
  );
  await context.load(paths[5]!);
  const toggle = screen.getByRole("button", { name: `Collapse ${paths[5]}`, exact: true });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("after-tree-6.txt-0", { exact: true })).toBeVisible();
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("button", { name: `Expand ${paths[5]}`, exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  expect(state.requestedPaths.has(paths[4]!)).toBe(false);
});

it("shows a turn's repositories in a folder that is not a Git repository", async () => {
  using context = setup("origin/orphan");
  state.status = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    }),
  );
  const patch = (path: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`;
  const repository = (name: string) => ({
    scopeId: CheckpointScopeId.make(`scope-${name}`),
    name,
    repositoryPath: `${cwd}/${name}`,
    cwd: `${cwd}/${name}`,
    relativePath: name,
    files: [{ path: "README.md", kind: "modified", additions: 1, deletions: 1 }],
    baselineMissing: false,
  });
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "missing",
      files: [],
      repositories: [repository("api"), repository("web")],
      assistantMessageId: null,
      completedAt: "2026-11-10T00:00:00.000Z",
    },
  ];
  state.checkpointDiff = {
    threadId: context.threadRef.threadId,
    fromTurnCount: 0,
    toTurnCount: 1,
    diff: "",
    repositories: ["api", "web"].map((name) => ({
      name,
      repositoryPath: `${cwd}/${name}`,
      relativePath: name,
      diff: patch("README.md"),
    })),
  };
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, width: 390, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          mode="embedded"
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  const api = screen.getByRole("button", { name: "Collapse api/README.md", exact: true });
  const web = screen.getByRole("button", { name: "Collapse web/README.md", exact: true });
  await expect.element(api).toBeVisible();
  await expect.element(web).toBeVisible();
  // Both pickers keep their labels in a phone-width panel.
  await expect.element(screen.getByText("Latest turn", { exact: true })).toBeVisible();
  const picker = screen.getByRole("button", { name: "Repository: All repositories" });
  await expect.element(picker.getByText("All repositories")).toBeVisible();
  await userEvent.click(picker);
  await userEvent.click(page.getByRole("menuitemradio", { name: "web" }));
  await expect.element(web).toBeVisible();
  await expect.element(api).not.toBeInTheDocument();
});

// Paths as git's numstat reports them; the parsed patch trims the trailing space from its name.
it.each([
  { path: " leading.ts", name: " leading.ts" },
  { path: "src/trailing.ts ", name: "src/trailing.ts" },
])("reveals the turn file $path picked from the changed files", async ({ path, name }) => {
  using context = setup("origin/orphan");
  state.diffFilesCollapsed = true;
  state.checkpoints = [
    {
      runId: "run",
      checkpointTurnCount: 1,
      checkpointRef: "ref",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  state.checkpointDiff = {
    diff: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\t\n@@ -0,0 +1 @@\n+revealed\n`,
  };
  useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run"), path);
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByRole("button", { name: `Collapse ${name}`, exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

it.each(["/repo/apps/web", "/repo/apps/we\tb", '/repo/apps/we"b'])(
  "opens a tool-call diff file relative to workspace %s",
  async (root) => {
    await using _viewport = await viewportScope(1280, 800);
    using context = setup("origin/orphan");
    state.diffFilesCollapsed = true;
    state.thread = { ...state.thread!, worktreePath: null };
    state.project = {
      ...state.project,
      workspaceRoot: root,
      repositoryIdentity: { rootPath: "/repo" },
    };
    const status = AsyncResult.getOrThrow(context.registry.get(state.status));
    state.status = Atom.make(
      AsyncResult.success({ ...status, workingTree: { ...status.workingTree, rootPath: "/repo" } }),
    );
    state.toolCallItem = {
      type: "file_change",
      fileName: root === "/repo/apps/web" ? "src/a.ts" : root + "/src/a.ts",
      diffStr:
        root === "/repo/apps/web"
          ? "--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@\n-before\n+after\n"
          : "@@ -1 +1 @@\n-before\n+after\n",
    };
    useDiffPanelStore.getState().selectToolCall(context.threadRef, {
      threadId: context.threadRef.threadId,
      itemId: TurnItemId.make("edit"),
      revision: "1",
    });
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div className="flex h-[600px] flex-col">
          <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
        </div>
      </RegistryContext.Provider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Collapse src/a.ts", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByText("src/a.ts", { exact: true }));
    await vi.waitFor(() =>
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
      ).toMatchObject({ activeSurfaceId: "file:src/a.ts" }),
    );
  },
);

it("reuses the mounted code view when collapsing and expanding all files", async () => {
  using context = setupFiles(["mount.ts"]);
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await context.load("mount.ts");
  await expect.element(screen.getByText("after-mount.ts-0", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(state.codeViewMounts).toBeGreaterThan(0));
  const mounts = state.codeViewMounts;

  await userEvent.click(screen.getByRole("button", { name: "Collapse all files", exact: true }));
  await expect
    .element(screen.getByRole("button", { name: "Expand all files", exact: true }))
    .toBeVisible();
  expect(state.codeViewMounts).toBe(mounts);

  await userEvent.click(screen.getByRole("button", { name: "Expand all files", exact: true }));
  await expect
    .element(screen.getByRole("button", { name: "Collapse all files", exact: true }))
    .toBeVisible();
  expect(state.codeViewMounts).toBe(mounts);
});

it("keeps repeated diff blocks independent when surrounding content changes", async () => {
  using context = setup("origin/orphan");
  state.thread = { ...state.thread!, worktreePath: null };
  const patch = (blocks: [string, string][]) =>
    blocks
      .map(([path, content]) =>
        [
          `diff --git a/${path} b/${path}`,
          `--- a/${path}`,
          `+++ b/${path}`,
          "@@ -1 +1 @@",
          "-before",
          `+${content}`,
          "",
        ].join("\n"),
      )
      .join("");
  state.toolCallItem = {
    type: "file_change",
    fileName: "same.ts",
    diffStr: patch([
      ["same.ts", "first"],
      ["same.ts", "second"],
      ["same.ts", "second"],
    ]),
  };
  useDiffPanelStore.getState().selectToolCall(context.threadRef, {
    threadId: context.threadRef.threadId,
    itemId: TurnItemId.make("repeated"),
    revision: "1",
  });
  const panel = () => (
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(panel());
  const blocks = () => [...screen.container.querySelectorAll("diffs-container")];
  const body = (index: number) => blocks()[index]?.shadowRoot?.querySelector("[data-diff]");
  const expanded = () => blocks().map((_, index) => body(index) != null);
  const fileKey = (index: number) =>
    blocks()[index]?.querySelector("[data-diff-file-key]")?.getAttribute("data-diff-file-key");
  const clickHeader = async (index: number) => {
    const header = blocks()[index]?.shadowRoot?.querySelector("[data-diffs-header]");
    if (!header) throw new Error(`Missing diff header ${String(index)}`);
    await act(async () =>
      header.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true })),
    );
  };
  await vi.waitFor(() => {
    expect(blocks()).toHaveLength(3);
    expect(expanded()).toEqual([true, true, true]);
  });
  await vi.waitFor(() => {
    expect(body(0)?.textContent).toContain("first");
    expect(body(1)?.textContent).toContain("second");
    expect(body(2)?.textContent).toContain("second");
  });

  await clickHeader(1);
  await vi.waitFor(() => expect(expanded()).toEqual([true, false, true]));
  const collapsedFileKey = fileKey(1);
  if (!collapsedFileKey) throw new Error("Missing collapsed diff file key");
  state.toolCallItem = {
    type: "file_change",
    fileName: "same.ts",
    diffStr: patch([
      ["unrelated.ts", "new"],
      ["same.ts", "first"],
      ["same.ts", "updated second"],
      ["same.ts", "second"],
    ]),
  };
  await screen.rerender(panel());
  await vi.waitFor(() => expect(blocks()).toHaveLength(4));
  const collapsedIndex = blocks().findIndex((_, index) => fileKey(index) === collapsedFileKey);
  expect(collapsedIndex).toBeGreaterThanOrEqual(0);
  expect(expanded()).toEqual(blocks().map((_, index) => index !== collapsedIndex));
  await clickHeader(collapsedIndex);
  await vi.waitFor(() => {
    expect(expanded()).toEqual([true, true, true, true]);
    expect(body(collapsedIndex)?.textContent).toContain("updated second");
  });
});

it("explains a branch diff whose only changes are hidden test files", async () => {
  using context = setup("origin/orphan");
  using _hideTestFiles = {
    [Symbol.dispose]() {
      window.localStorage.removeItem("t3code.diffHideTestFiles");
    },
  };
  const path = "math.test.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() =>
    expect(screen.getByText(path, { exact: true }).all().length).toBeGreaterThan(0),
  );
  await userEvent.click(screen.getByRole("button", { name: "Hide test files", exact: true }));
  await expect.element(screen.getByText(path, { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("1 test file hidden", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show test files", exact: true }));
  await vi.waitFor(() =>
    expect(screen.getByText(path, { exact: true }).all().length).toBeGreaterThan(0),
  );
});

it.each([
  { repository: `${cwd}/api`, surface: "file:api/report.txt:12" },
  { repository: `${cwd}/~`, surface: null },
  { repository: `${cwd}/api\\..`, surface: null },
  { repository: `${cwd}/a:repo`, surface: "file:a:repo/report.txt:12" },
  { repository: "/elsewhere/api", surface: null },
])("opens a selected repository's changed file at $repository", async ({ repository, surface }) => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setup(null);
  const path = "report.txt:12";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    kind: "working-tree" as const,
    patchesDeferred: false,
    diff: "diff --git a/report.txt:12 b/report.txt:12\n--- a/report.txt:12\n+++ b/report.txt:12\n@@ -1,1 +1,2 @@\n base\n+note\n",
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set(null, Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  const threadFolderStatus = AsyncResult.getOrThrow(context.registry.get(state.status));
  state.status = Atom.make(AsyncResult.success({ ...threadFolderStatus, isRepo: false }));
  state.project = { ...state.project, trackedFolders: [{ name: "api", path: repository }] };
  state.taskFolder = Atom.make(
    AsyncResult.success({
      taskFolder: {
        root: cwd,
        repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
      },
    }),
  );
  useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  const title = await vi.waitFor(() => {
    const element = [...screen.container.querySelectorAll("diffs-container")]
      .map((block) => block.shadowRoot?.querySelector<HTMLElement>("[data-title]"))
      .find((candidate) => candidate?.textContent === path);
    expect(element).toBeDefined();
    return element!;
  });
  await act(() => title.click());
  const { activeSurfaceId } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    context.threadRef,
  );
  expect(activeSurfaceId?.startsWith("file:") ? activeSurfaceId : null).toBe(surface);
  expect(state.editorOpens).toEqual(
    surface === null ? [{ target: `${repository}/${path}`, options: { exactPath: true } }] : [],
  );
});

it("opens a repository-relative file from a nested project without a remote", async () => {
  await using _viewport = await viewportScope(1280, 800);
  const path = "project/back\\slash.txt";
  using context = setupFiles([path]);
  state.thread = { ...state.thread!, worktreePath: null };
  const status = AsyncResult.getOrThrow(context.registry.get(state.status));
  state.status = Atom.make(
    AsyncResult.success({ ...status, workingTree: { ...status.workingTree, rootPath: "/" } }),
  );
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await context.load(path);
  await userEvent.click(screen.getByText(path, { exact: true }));
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
    ).toMatchObject({ activeSurfaceId: "file:back\\slash.txt" }),
  );
});

it("passes the exact filename to the diff header context menu", async () => {
  await using _viewport = await viewportScope(1280, 800);
  const path = " notes.txt";
  using context = setupFiles([path]);
  state.fileContextMenu.mockClear();
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await context.load(path);
  const title = () =>
    Array.from(screen.container.querySelectorAll("diffs-container"))
      .map((block) => block.shadowRoot?.querySelector("[data-title]"))
      .find((candidate) => candidate?.textContent === path);
  await vi.waitFor(() => expect(title()).toBeDefined());
  await act(async () =>
    title()!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true })),
  );
  expect(state.fileContextMenu).toHaveBeenCalledWith(
    expect.objectContaining({ filePath: path }),
    expect.anything(),
  );
});

it.each([
  { label: "an existing thread", draft: false, path: "changed.png" },
  { label: "a new thread", draft: true, path: "draft-changed.png" },
])("previews a changed image on $label when its file row is expanded", async ({ draft, path }) => {
  using context = setup("origin/orphan");
  let composerDraftTarget: ScopedThreadRef | DraftId = context.threadRef;
  if (draft) {
    state.threadRef = null;
    state.thread = null;
    const draftId = DraftId.make("draft-image-preview");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        scopeProjectRef(context.threadRef.environmentId, ProjectId.make("project")),
        draftId,
        { threadId: context.threadRef.threadId, worktreePath: cwd },
      );
    composerDraftTarget = draftId;
  }
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 0, deletions: 0 }],
  };
  const previewAtom = Atom.make(
    AsyncResult.success({ ...metadata, sources: [source] }, { timestamp: 1 }),
  );
  state.previews.set("main", previewAtom);
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={composerDraftTarget} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: `Expand ${path}`, exact: true }));
  await act(() =>
    context.registry.set(
      context.patch,
      AsyncResult.success({
        ...source,
        diff: `diff --git a/${path} b/${path}\nindex 19fc4a5..fd0af9e 100644\nBinary files a/${path} and b/${path} differ\n`,
      }),
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: `Collapse ${path}`, exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  const image = screen.getByRole("img", { name: path });
  await expect.element(image).toBeVisible();
  const firstSrc = image.element().getAttribute("src") ?? "";

  // Replacing a binary file keeps the diff metadata identical; a refetch must still re-read it.
  await act(() =>
    context.registry.set(
      previewAtom,
      AsyncResult.success({ ...metadata, sources: [source] }, { timestamp: 2 }),
    ),
  );
  await expect.element(image).not.toHaveAttribute("src", firstSrc);
});

const longFileLines = Array.from({ length: 300 }, (_, index) => `SELECT ${index + 1};`);

async function renderLongFileDiff(context: ReturnType<typeof setup>, path: string) {
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: longFileLines.length, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
        </div>
        <textarea aria-label="Paste target" />
      </RegistryContext.Provider>,
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: `Expand ${path}`, exact: true }));
  await act(() =>
    context.registry.set(
      context.patch,
      AsyncResult.success({
        ...source,
        diff: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${longFileLines.length} @@\n${longFileLines.map((line) => `+${line}\n`).join("")}`,
      }),
    ),
  );
  await expect.element(screen.getByText(longFileLines[0]!, { exact: true })).toBeVisible();
  const pasteTarget = screen
    .getByRole("textbox", { name: "Paste target" })
    .element() as HTMLTextAreaElement;
  // A copy that writes nothing must not pass with an earlier test's clipboard.
  pasteTarget.value = "nothing was copied";
  pasteTarget.select();
  await userEvent.copy();
  pasteTarget.value = "";
  return {
    screen: stack.move(),
    row: (line: number) =>
      screen.container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector<HTMLElement>(`[data-line="${line}"]`) ?? null,
    scroller: screen.container.querySelector<HTMLElement>(".diff-render-surface")!,
    copiedRows: async () => {
      await userEvent.copy();
      pasteTarget.focus();
      await userEvent.paste();
      return pasteTarget.value.trimEnd().split("\n");
    },
  };
}

it("copies every row of a long file after select all inside its diff", async () => {
  using context = setup("origin/orphan");
  const diff = await renderLongFileDiff(context, "select-all.sql");
  await using _screen = diff.screen;
  await userEvent.click(diff.row(2)!);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  expect(await diff.copiedRows()).toEqual(longFileLines);
});

it("copies a selection whose first row has scrolled out of the mounted rows", async () => {
  using context = setup("origin/orphan");
  const diff = await renderLongFileDiff(context, "scrolled-selection.sql");
  await using _screen = diff.screen;
  await userEvent.click(diff.row(1)!);
  const last = diff.row(20)!;
  const selected = new Promise((resolve) =>
    document.addEventListener("selectionchange", resolve, { once: true }),
  );
  document.getSelection()!.setBaseAndExtent(diff.row(1)!, 0, last, last.childNodes.length);
  await selected;
  diff.scroller.scrollTop = 4000;
  await vi.waitFor(() => {
    expect(diff.row(205)).not.toBeNull();
    expect(diff.row(1)).toBeNull();
  });
  expect(await diff.copiedRows()).toEqual(longFileLines.slice(0, 20));
});

it("says a turn diff cut off at the server's size limit is incomplete", async () => {
  using context = setup("origin/orphan");
  state.checkpoints = [
    {
      runId: "run",
      checkpointTurnCount: 1,
      checkpointRef: "ref",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  state.checkpointDiff = {
    diff: "diff --git a/first.txt b/first.txt\n--- a/first.txt\n+++ b/first.txt\n@@ -0,0 +1 @@\n+visible\n\n[truncated]",
  };
  useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run"));
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      </div>
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("option", { name: "first.txt" })).toBeInTheDocument();
  await expect
    .element(screen.getByText("This preview exceeds the size limit. Changes shown are incomplete."))
    .toBeVisible();
});

it("filters base-ref dropdown rows against the search query", async () => {
  using context = setup("origin/orphan");
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("combobox", { name: /Change comparison target/ }));
  const searchInput = page.getByPlaceholder("Search refs...");
  const automaticOption = page.getByRole("option", { name: "Automatic", exact: true });
  const mainOption = page.getByRole("option", { name: "main", exact: true });
  const remoteOption = page.getByRole("option", { name: /origin\/orphan/ });

  await expect.element(automaticOption).toBeVisible();
  await expect.element(mainOption).toBeVisible();
  await expect.element(remoteOption).toBeVisible();

  await userEvent.fill(searchInput, "zzz-no-match");
  await expect.element(page.getByText("No matching refs.", { exact: true })).toBeVisible();
  await expect.element(automaticOption).not.toBeInTheDocument();
  await expect.element(mainOption).not.toBeInTheDocument();
  await expect.element(remoteOption).not.toBeInTheDocument();

  await userEvent.fill(searchInput, "main");
  await expect.element(mainOption).toBeVisible();
  await expect.element(automaticOption).not.toBeInTheDocument();
  await expect.element(remoteOption).not.toBeInTheDocument();

  await userEvent.clear(searchInput);
  await expect.element(automaticOption).toBeVisible();
  await expect.element(mainOption).toBeVisible();
  await expect.element(remoteOption).toBeVisible();
});

it("selects the first matching base ref on Enter after searching", async () => {
  using context = setup("origin/orphan");
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("combobox", { name: /Change comparison target/ }));
  const searchInput = page.getByPlaceholder("Search refs...");
  await userEvent.type(searchInput, "orphan");
  await expect.element(page.getByRole("option", { name: /origin\/orphan/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(searchInput).not.toBeInTheDocument();
  const key = scopedThreadKey(context.threadRef);
  await vi.waitFor(() => {
    expect(useDiffPanelStore.getState().byThreadKey[key]).toEqual({
      kind: "branch",
      baseRef: "origin/orphan",
    });
    expect(useDiffPanelStore.getState().branchBaseRefByThreadKey[key]).toBe("origin/orphan");
  });
});

it.each([null, `${cwd}/api`])(
  "removes committed files from Uncommitted for checkout %s",
  async (repository) => {
    using context = setup("origin/orphan");
    const base = preview();
    const path = "committed.txt";
    const insertions = 1;
    const file = { path, insertions, deletions: 0 };
    const status = AsyncResult.getOrThrow(context.registry.get(state.status));
    const dirty = {
      ...status,
      hasWorkingTreeChanges: true,
      workingTree: { ...status.workingTree, files: [file], insertions },
    };
    const statusAtom = Atom.make<AsyncResult.AsyncResult<VcsStatusResult, Error>>(
      AsyncResult.success(dirty),
    );
    let committed = false;
    state.previews.set(
      null,
      Atom.readable(() =>
        AsyncResult.success({
          ...base,
          sources: [
            {
              ...base.sources[0]!,
              kind: "working-tree",
              files: committed
                ? []
                : [{ path, previousPath: null, additions: insertions, deletions: 0 }],
            },
          ],
        }),
      ),
    );
    if (repository === null) {
      state.status = statusAtom;
    } else {
      state.status = Atom.make(AsyncResult.success({ ...status, isRepo: false, refName: null }));
      state.statusByCwd.set(repository, statusAtom);
      state.project = { ...state.project, trackedFolders: [{ name: "api", path: repository }] };
      state.taskFolder = Atom.make(
        AsyncResult.success({
          taskFolder: {
            root: cwd,
            repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
          },
        }),
      );
    }
    useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
        </div>
      </RegistryContext.Provider>,
    );
    const option = screen.getByRole("option", { name: path, exact: true });
    await expect.element(option).toBeInTheDocument();
    committed = true;
    await act(() => context.registry.set(statusAtom, AsyncResult.success(status)));
    await expect.element(option).not.toBeInTheDocument();
  },
);

it("shows the checked-out branch changes when Changes becomes visible", async () => {
  using context = setup("origin/orphan");
  const base = preview();
  let branch = "dev";
  const status = (refName: string) =>
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName,
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    });
  const statusAtom = Atom.make(status(branch));
  state.status = statusAtom;
  state.previews.set(
    "main",
    Atom.readable(() =>
      AsyncResult.success({
        ...base,
        sources: [
          {
            ...base.sources[0]!,
            files: [{ path: branch + ".txt", previousPath: null, additions: 1, deletions: 0 }],
          },
        ],
      }),
    ),
  );
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  const renderPanel = (visible: boolean) => (
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible={visible}
        />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(renderPanel(true));
  await expect
    .element(screen.getByRole("option", { name: "dev.txt", exact: true }))
    .toBeInTheDocument();
  await screen.rerender(renderPanel(false));
  branch = "next";
  await act(() => context.registry.set(statusAtom, status(branch)));
  await screen.rerender(renderPanel(true));
  await expect
    .element(screen.getByRole("option", { name: "next.txt", exact: true }))
    .toBeInTheDocument();
});

it("refreshes branch changes when HEAD moves with the same totals", async () => {
  using context = setup("origin/orphan");
  const base = preview();
  let head = "sha-a";
  const status = () =>
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "dev",
      headSha: head,
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    });
  const statusAtom = Atom.make(status());
  state.status = statusAtom;
  state.previews.set(
    "main",
    Atom.readable(() =>
      AsyncResult.success({
        ...base,
        sources: [
          {
            ...base.sources[0]!,
            files: [{ path: head + ".txt", previousPath: null, additions: 1, deletions: 0 }],
          },
        ],
      }),
    ),
  );
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  const renderPanel = (visible: boolean) => (
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible={visible}
        />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(renderPanel(true));
  await expect
    .element(screen.getByRole("option", { name: "sha-a.txt", exact: true }))
    .toBeInTheDocument();
  await screen.rerender(renderPanel(false));
  head = "sha-b";
  await act(() => context.registry.set(statusAtom, status()));
  await screen.rerender(renderPanel(true));
  await expect
    .element(screen.getByRole("option", { name: "sha-b.txt", exact: true }))
    .toBeInTheDocument();
});

it("keeps a selected commit in its repository when Diff is remounted", async () => {
  using context = setup("origin/orphan");
  const repository = cwd + "/api";
  state.project = { ...state.project, trackedFolders: [{ name: "api", path: repository }] };
  state.taskFolder = Atom.make(
    AsyncResult.success({
      taskFolder: {
        root: cwd,
        repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
      },
    }),
  );
  state.commits = Atom.make(
    AsyncResult.success({
      commits: [
        { sha: "abc123", subject: "Add API notes", committedAt: "2026-11-10T00:00:00.000Z" },
      ],
      truncated: false,
    }),
  );
  const base = preview();
  state.previews.set(
    null,
    Atom.make(
      AsyncResult.success({
        ...base,
        sources: [
          ...base.sources,
          {
            ...base.sources[0]!,
            kind: "commit" as const,
            headRef: "abc123",
            commitSubject: "Add API notes",
            files: [{ path: "api-notes.txt", previousPath: null, additions: 1, deletions: 0 }],
          },
        ],
      }),
    ),
  );
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, null);
  const panel = (show: boolean) => (
    <RegistryContext.Provider value={context.registry}>
      {show && (
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
      )}
    </RegistryContext.Provider>
  );
  await using screen = await render(panel(true));
  await userEvent.click(screen.getByRole("button", { name: /^Repository:/ }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "api", exact: true }));
  await userEvent.click(screen.getByRole("button", { name: /^Diff scope:/ }));
  await userEvent.hover(page.getByRole("menuitem", { name: "Commits", exact: true }));
  await userEvent.click(page.getByRole("menuitemradio", { name: /Add API notes/ }));
  await expect
    .element(screen.getByRole("button", { name: "Diff scope: Add API notes" }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Repository: api" })).toBeVisible();
  await screen.rerender(panel(false));
  await screen.rerender(panel(true));
  await expect.element(screen.getByRole("button", { name: "Repository: api" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Diff scope: Add API notes" }))
    .toBeVisible();
});

it("hides the Turn submenu in the diff scope menu until a turn completes", async () => {
  using context = setup("origin/orphan");
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
    </RegistryContext.Provider>,
  );

  const scopeButton = screen.getByRole("button", { name: "Diff scope: Changes" });
  await userEvent.click(scopeButton);
  await expect
    .element(page.getByRole("menuitemradio", { name: "Changes", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Latest turn", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("menuitem", { name: "Turn", exact: true }))
    .not.toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
    </RegistryContext.Provider>,
  );

  await userEvent.click(scopeButton);
  await expect
    .element(page.getByRole("menuitemradio", { name: "Latest turn", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Turn", exact: true })).toBeVisible();
});
it("skips diff, patch, status, checkpoint, and ref queries while hidden and loads them on show", async () => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setup("origin/orphan");
  const path = "changed.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  let previewReads = 0;
  let patchReads = 0;
  let statusReads = 0;
  let localRefReads = 0;
  let remoteRefReads = 0;
  let commitReads = 0;
  const statusValue = context.registry.get(state.status);
  const localRefsValue = context.registry.get(state.localRefs);
  const remoteRefsValue = context.registry.get(state.remoteRefs);
  const commitsValue = context.registry.get(state.commits);

  state.previews.set(
    "main",
    Atom.readable(() => {
      previewReads += 1;
      return AsyncResult.success({ ...metadata, sources: [source] });
    }),
  );
  state.patch = Atom.readable(() => {
    patchReads += 1;
    return AsyncResult.success({
      ...source,
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
    });
  });
  state.status = Atom.readable(() => {
    statusReads += 1;
    return statusValue;
  });
  state.localRefs = Atom.readable(() => {
    localRefReads += 1;
    return localRefsValue;
  });
  state.remoteRefs = Atom.readable(() => {
    remoteRefReads += 1;
    return remoteRefsValue;
  });
  state.commits = Atom.readable(() => {
    commitReads += 1;
    return commitsValue;
  });
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-1"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );

  // Mutations and selection changes while hidden must fire zero diff/VCS/checkpoint/ref queries.
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await act(() => {
    useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run-1"));
  });
  await act(() => {
    useDiffPanelStore.getState().selectToolCall(context.threadRef, {
      threadId: context.threadRef.threadId,
      itemId: TurnItemId.make("edit"),
      revision: "1",
    });
  });
  expect({
    previewReads,
    patchReads,
    statusReads,
    localRefReads,
    remoteRefReads,
    commitReads,
    checkpointDiffReads: state.checkpointDiffReads,
    turnItemDetailReads: state.turnItemDetailReads,
  }).toEqual({
    previewReads: 0,
    patchReads: 0,
    statusReads: 0,
    localRefReads: 0,
    remoteRefReads: 0,
    commitReads: 0,
    checkpointDiffReads: 0,
    turnItemDetailReads: 0,
  });

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId="mut-2" visible />
      </div>
    </RegistryContext.Provider>,
  );
  expect(state.turnItemDetailReads).toBeGreaterThan(0);

  await act(() => {
    useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  });

  await expect.element(screen.getByText(path, { exact: true })).toBeVisible();
  expect(previewReads).toBeGreaterThan(0);
  expect(patchReads).toBeGreaterThan(0);
  expect(statusReads).toBeGreaterThan(0);
  expect(localRefReads).toBe(0);
  expect(remoteRefReads).toBe(0);
  expect(commitReads).toBe(0);

  await userEvent.click(screen.getByRole("button", { name: /^Diff scope:/ }));
  await vi.waitFor(() => expect(commitReads).toBeGreaterThan(0));
});

it("defers listRefs queries until the base-ref picker is opened", async () => {
  using context = setup("origin/orphan");
  let localRefReads = 0;
  let remoteRefReads = 0;
  const localRefsValue = context.registry.get(state.localRefs);
  const remoteRefsValue = context.registry.get(state.remoteRefs);
  state.localRefs = Atom.readable(() => {
    localRefReads += 1;
    return localRefsValue;
  });
  state.remoteRefs = Atom.readable(() => {
    remoteRefReads += 1;
    return remoteRefsValue;
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId={null} visible />
    </RegistryContext.Provider>,
  );

  const combobox = screen.getByRole("combobox", { name: /Change comparison target/ });
  await expect.element(combobox).toBeVisible();
  expect(localRefReads).toBe(0);
  expect(remoteRefReads).toBe(0);

  await userEvent.click(combobox);
  await expect.element(page.getByRole("option", { name: "main", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /origin\/orphan/ })).toBeVisible();
  expect(localRefReads).toBeGreaterThan(0);
  expect(remoteRefReads).toBeGreaterThan(0);
});

it("preserves unsaved annotation drafts across hide and reopen without reading while hidden", async () => {
  await using _viewport = await viewportScope(1280, 800);
  using context = setup("origin/orphan");
  const path = "annotated.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
  };
  let previewReads = 0;
  let patchReads = 0;
  state.previews.set(
    "main",
    Atom.readable(() => {
      previewReads += 1;
      return AsyncResult.success({ ...metadata, sources: [source] });
    }),
  );
  state.patch = Atom.readable(() => {
    patchReads += 1;
    return AsyncResult.success({
      ...source,
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
    });
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId="mut-1" visible />
      </div>
    </RegistryContext.Provider>,
  );

  const addedLine = screen.getByText("after", { exact: true });
  await expect.element(addedLine).toBeVisible();
  await userEvent.hover(addedLine);
  const gutterButton = await vi.waitFor(() => {
    const button = screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-utility-button]");
    expect(button).not.toBeNull();
    return button!;
  });
  await userEvent.click(gutterButton);

  const draftBox = screen.getByRole("textbox", { name: /Comment on lines/ });
  await expect.element(draftBox).toBeVisible();
  await userEvent.fill(draftBox, "Keep this unsaved comment");
  await expect.element(draftBox).toHaveValue("Keep this unsaved comment");

  const previewReadsBeforeHide = previewReads;
  const patchReadsBeforeHide = patchReads;

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-1"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );

  expect(previewReads).toBe(previewReadsBeforeHide);
  expect(patchReads).toBe(patchReadsBeforeHide);

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel composerDraftTarget={context.threadRef} workspaceMutationId="mut-2" visible />
      </div>
    </RegistryContext.Provider>,
  );

  await expect.element(draftBox).toBeVisible();
  await expect.element(draftBox).toHaveValue("Keep this unsaved comment");

  // Changing scope while hidden must drop the previous scope's retained preview instead of reusing it.
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await act(() => {
    useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  });
  await expect.element(draftBox).not.toBeInTheDocument();
});
