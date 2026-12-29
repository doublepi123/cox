import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { GUEST_PAGE_PATH } from "~/guestPage";
import { act, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import { DraftId, type DraftThreadState } from "../composerDraftStore";
import { environmentSession } from "../state/session";
import type { ThreadRouteTarget } from "../threadRoutes";
import { makeThreadFixture } from "../test-fixtures";
import { useRightPanelStore } from "../rightPanelStore";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type Project,
  type Thread,
} from "../types";
import { CommandPalette } from "./CommandPalette";
import { filterCommandPaletteGroups } from "./CommandPalette.logic";
import { useKnowledgeRequest } from "./knowledge/knowledgeEvents";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: null as Thread | null,
  activeDraftThread: null as DraftThreadState | null,
  routeTarget: null as ThreadRouteTarget | null,
  workflowEnvironmentIds: [] as ReadonlyArray<EnvironmentId>,
  handleNewThread: vi.fn(async () => undefined),
  preloadThreadPullRequestsPanel: vi.fn(),
}));
vi.mock("./CommandPalette.logic", { spy: true });
vi.mock("./chat/rightPanelSurfacePreload", async (original) => ({
  ...(await original<typeof import("./chat/rightPanelSurfacePreload")>()),
  preloadThreadPullRequestsPanel: entities.preloadThreadPullRequestsPanel,
}));
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts");
  const jumpBindings = compileResolvedKeybindingsConfig(
    THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(jumpBindings) };
});
vi.mock("../hooks/useHandleNewThread", async (original) => {
  const actual = await original<typeof import("../hooks/useHandleNewThread")>();
  return {
    ...actual,
    useHandleNewThread: () => {
      const value = actual.useHandleNewThread();
      return {
        ...value,
        activeThread: entities.activeThread,
        activeDraftThread: entities.activeDraftThread ?? value.activeDraftThread,
        handleNewThread: entities.handleNewThread,
      };
    },
  };
});
vi.mock("../hooks/useThreadRouteTarget", () => ({
  useThreadRouteTarget: () => entities.routeTarget,
}));
vi.mock("./workflows/useWorkflowEnvironmentIds", async (original) => ({
  ...(await original<typeof import("./workflows/useWorkflowEnvironmentIds")>()),
  useWorkflowEnvironmentIds: () => entities.workflowEnvironmentIds,
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => entities.projects,
  usePaletteThreadShells: () => entities.threads,
  readThreadShells: () => entities.threads,
  useServerConfigs: () =>
    new Map([[EnvironmentId.make("local"), { environment: { capabilities: {} } }]]),
}));

function setup(state: { projects?: ReadonlyArray<Project>; threads?: ReadonlyArray<Thread> } = {}) {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.activeThread = null;
  entities.activeDraftThread = null;
  entities.routeTarget = null;
  entities.workflowEnvironmentIds = [];
  entities.handleNewThread.mockClear();
  entities.preloadThreadPullRequestsPanel.mockClear();
  useKnowledgeRequest.setState({ request: null });
}

function setupThreadWithLinkedPullRequest() {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        source: "manual",
        linkedAt: "2026-03-01T00:00:00.000Z",
        snapshot: null,
        stack: null,
      },
    ],
  });
  setup({ threads: [thread] });
  entities.activeThread = thread;
}

/** Newest first, so `alpha N` is the Nth search result. */
function makeSearchableThreads(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeThreadFixture({
      id: ThreadId.make(`alpha-${index}`),
      environmentId: EnvironmentId.make("local"),
      title: `alpha ${index}`,
      updatedAt: new Date(Date.UTC(2026, 2, 1, 0, count - index)).toISOString(),
    }),
  );
}

function makeProject(title: string): Project {
  return {
    id: ProjectId.make(title),
    environmentId: EnvironmentId.make("local"),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    scripts: [],
  };
}

function makeDraftSession(environmentId: EnvironmentId, projectId: ProjectId): DraftThreadState {
  return {
    threadId: ThreadId.make("knowledge-draft"),
    environmentId,
    projectId,
    logicalProjectKey: `${environmentId}:${projectId}`,
    createdAt: "2026-03-01T00:00:00.000Z",
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    branch: null,
    worktreePath: null,
    envMode: "local",
    startFromOrigin: false,
  };
}

function knowledgeSession(permissions: readonly AuthEnvironmentScope[]) {
  const session: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "loopback-browser",
      loginMode: "local",
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "session",
    },
    permissions: [...permissions],
  };
  return vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(Atom.make(AsyncResult.success(session)) as never);
}

function atGuestPage() {
  const url = window.location.href;
  const state: unknown = window.history.state;
  window.history.replaceState(state, "", GUEST_PAGE_PATH);
  return {
    [Symbol.dispose]() {
      window.history.replaceState(state, "", url);
    },
  };
}

describe("CommandPalette open intents", () => {
  it.each(["Enter", "1"])("uses the current project filter on immediate %s", async (key) => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    openCommandPalette({ open: "new-thread-in" });
    const search = page.getByPlaceholder("Search...");
    await expect.element(search).toHaveFocus();
    await expect.element(page.getByRole("option", { name: /server/ })).toBeVisible();
    const input = search.element() as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "li");
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code: key === "1" ? "Digit1" : "Enter",
        ctrlKey: key === "1",
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("lima"),
      }),
    );
  });

  it("drags a searched thread into the current composer without navigating", async () => {
    const environmentId = EnvironmentId.make("remote");
    const threadId = ThreadId.make("dragged-thread");
    setup({
      threads: [makeThreadFixture({ environmentId, id: threadId, title: "Drag this thread" })],
    });
    const onDrop = vi.fn();
    await using screen = await render(
      <CommandPalette>
        <div
          data-thread-context-drop="true"
          ref={(node) => {
            node?.addEventListener("t3-thread-context-drop", onDrop);
          }}
          style={{ position: "fixed", bottom: 0, width: 300, height: 100 }}
        >
          Composer
        </div>
      </CommandPalette>,
    );
    const pathname = screen.router?.state.location.pathname;
    openCommandPalette({ query: "Drag this thread" });
    const row = page.getByRole("option", { name: /Drag this thread/ });
    await expect.element(row).toBeVisible();
    const bounds = row.element().getBoundingClientRect();
    const pointer = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      });
    await act(() => {
      row.element().dispatchEvent(pointer("pointerdown", bounds.x + 20, bounds.y + 10));
      document.dispatchEvent(pointer("pointermove", bounds.x + 30, bounds.y + 20));
    });
    expect(useCommandPaletteStore.getState().open).toBe(false);
    await act(() => {
      document.dispatchEvent(pointer("pointermove", 50, window.innerHeight - 30));
      document.dispatchEvent(pointer("pointerup", 50, window.innerHeight - 30));
    });
    expect(onDrop).toHaveBeenCalledOnce();
    expect((onDrop.mock.calls[0]![0] as CustomEvent).detail).toEqual([
      { environmentId, threadId, title: "Drag this thread" },
    ]);
    expect(screen.router?.state.location.pathname).toBe(pathname);
  });

  it("opens New thread in... with focus in the search input, not the Back button", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
  });

  it("highlights the first project when New thread in... opens from the root list", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = (id: string, title: string): Project => ({
      id: ProjectId.make(id),
      environmentId,
      title,
      workspaceRoot: `/work/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    });
    setup({
      projects: [project("acme", "Acme"), project("beta", "Beta"), project("gamma", "Gamma")],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect
      .element(page.getByPlaceholder("Search commands, projects, and threads..."))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
    await expect.element(page.getByRole("option").first()).toHaveAttribute("data-highlighted");
    await expect.element(page.getByRole("option").nth(1)).not.toHaveAttribute("data-highlighted");
  });

  it("opens a search intent with its query in the focused input", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "acme" });

    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("acme");
  });

  it("opens a searched project's latest listed thread, not a newer subagent, delegated task, or parked thread", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    setup({
      projects: [
        {
          id: projectId,
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          repositoryIdentity: null,
          defaultModelSelection: null,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          scripts: [],
        },
      ],
      threads: [
        makeThreadFixture({
          id: parentId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("subagent"),
          environmentId,
          projectId,
          updatedAt: "2026-03-03T00:00:00.000Z",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeThreadFixture({
          id: delegatedId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-04T00:00:00.000Z",
          delegatedFrom: {
            environmentId,
            threadId: parentId,
            title: "Parent",
          },
        }),
        makeThreadFixture({
          id: ThreadId.make("settled"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-05T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThreadFixture({
          id: ThreadId.make("snoozed"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-06T00:00:00.000Z",
          snoozedUntil: "2999-01-01T00:00:00.000Z",
        }),
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Acme" });
    await page.getByRole("option", { name: /Acme/ }).first().click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/parent"));
  });

  it("starts a thread in an open copy when the current project's copy is archived", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example/acme",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/acme.git",
      },
    };
    const archived = {
      ...makeProject("acme"),
      repositoryIdentity,
      archivedAt: "2026-03-02T00:00:00.000Z",
    };
    const open = {
      ...makeProject("acme"),
      environmentId: EnvironmentId.make("remote"),
      repositoryIdentity,
    };
    setup({ projects: [archived, open] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await page.getByRole("option", { name: /acme/i }).click();

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: open.environmentId,
        projectId: open.id,
      }),
    );
  });

  it("numbers filtered New thread in... rows from 1 and jumps to them", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await userEvent.fill(page.getByPlaceholder("Search..."), "li");
    await expect.element(page.getByRole("option", { name: /server/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /lima/ })).toMatchTextContent("Ctrl1");
    await userEvent.keyboard("{Control>}1{/Control}");

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("lima"),
      }),
    );
  });

  it("leaves a submenu only on a fresh, unmodified Backspace", async () => {
    setup({ projects: [makeProject("Acme"), makeProject("Beta")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const rootInput = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(rootInput).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    const submenuInput = page.getByPlaceholder("Search...");
    await expect.element(submenuInput).toHaveFocus();

    for (const init of [
      { repeat: true },
      { ctrlKey: true },
      { isComposing: true },
    ] satisfies ReadonlyArray<KeyboardEventInit>) {
      const event = new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      await act(() => submenuInput.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(submenuInput).toBeVisible();
    }

    await userEvent.keyboard("{Backspace}");
    await expect.element(rootInput).toHaveFocus();
  });

  it("steps back from a submenu on Escape before closing", async () => {
    setup({ projects: [makeProject("Acme"), makeProject("Beta")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const rootInput = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(rootInput).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(rootInput).toHaveFocus();
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByTestId("command-palette")).not.toBeInTheDocument();
  });

  it("ignores repeated Escape keydowns after stepping back from file search", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const palette = page.getByTestId("command-palette");
    await expect.element(palette).toHaveAttribute("data-palette-mode", "command");

    await act(() => {
      dispatchCommandPalette({
        _tag: "OpenChildSearch",
        mode: "files",
        context: { query: "", linkedThreadSearch: null },
      });
    });
    await expect.element(palette).toHaveAttribute("data-palette-mode", "files");

    await userEvent.keyboard("{Escape}");
    await expect.element(palette).toHaveAttribute("data-palette-mode", "command");
    await expect
      .element(page.getByPlaceholder("Search commands, projects, and threads..."))
      .toHaveFocus();

    await act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(useCommandPaletteStore.getState().open).toBe(true);
    await expect.element(palette).toHaveAttribute("data-palette-mode", "command");

    await userEvent.keyboard("{Escape}");
    await expect.element(palette).not.toBeInTheDocument();
  });

  it("leaves a submenu only on a fresh, unmodified Backspace", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    const rootInput = page.getByPlaceholder("Search commands, projects, and threads...");

    const submenuInput = page.getByPlaceholder("Search...");
    await expect.element(submenuInput).toHaveFocus();

    for (const init of [
      { repeat: true },
      { ctrlKey: true },
      { isComposing: true },
    ] satisfies ReadonlyArray<KeyboardEventInit>) {
      const event = new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      await act(() => submenuInput.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(submenuInput).toBeVisible();
    }

    await userEvent.keyboard("{Backspace}");
    await expect.element(rootInput).toHaveFocus();
  });

  it("opens New thread in... with focus in the search input, not the Back button", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
  });

  it("opens a search intent with its query in the focused input", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "acme" });

    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("acme");
  });

  it("opens a searched project's latest listed thread when newer threads are parked or hidden", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    setup({
      projects: [
        {
          id: projectId,
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          repositoryIdentity: null,
          defaultModelSelection: null,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          scripts: [],
        },
      ],
      threads: [
        makeThreadFixture({
          id: parentId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("settled"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-05T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThreadFixture({
          id: ThreadId.make("snoozed"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-06T00:00:00.000Z",
          snoozedUntil: "2099-01-01T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("subagent"),
          environmentId,
          projectId,
          updatedAt: "2026-03-03T00:00:00.000Z",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Acme" });
    await page.getByRole("option", { name: /Acme/ }).first().click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/parent"));
  });

  it("shows the environment label on scratch threads without a project", async () => {
    const environmentId = EnvironmentId.make("remote");
    setup({
      projects: [],
      threads: [
        makeThreadFixture({
          id: ThreadId.make("scratch-thread"),
          environmentId,
          projectId: ProjectId.make("missing-scratch-project"),
          title: "Scratchpad investigation",
          branch: null,
        }),
      ],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Scratchpad" });

    const option = page.getByRole("option", { name: /Scratchpad investigation/ });
    await expect.element(option).toBeVisible();
    await expect.element(option.getByText("Remote")).toBeVisible();
  });

  it("preloads the linked items panel when hover after typing highlights its row", async () => {
    setupThreadWithLinkedPullRequest();
    using _activeThread = {
      [Symbol.dispose]: () => {
        entities.activeThread = null;
      },
    };
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "linked");
    const option = page.getByRole("option", { name: /Show linked pull requests/ });
    await option.hover();

    await expect.element(option).toHaveAttribute("data-highlighted");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("highlights the first row after typing, and one ArrowDown reaches and preloads the second", async () => {
    setupThreadWithLinkedPullRequest();
    using _activeThread = {
      [Symbol.dispose]: () => {
        entities.activeThread = null;
      },
    };
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "stack");
    const rows = page.getByRole("option");
    await expect.element(rows.nth(1)).toMatchTextContent("Show linked pull requests");
    await expect.element(rows.first()).toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}");

    await expect.element(rows.nth(1)).toHaveAttribute("data-active");
    await expect.element(rows.first()).not.toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("copies the active file surface from the command palette", async () => {
    const environmentId = EnvironmentId.make("local");
    const thread = makeThreadFixture({
      environmentId,
      id: ThreadId.make("active-copy-thread"),
      title: "Active copy thread",
    });
    setup({ projects: [makeProject(thread.projectId)], threads: [thread] });
    entities.activeThread = thread;
    const threadRef = scopeThreadRef(environmentId, thread.id);
    useRightPanelStore.getState().openFile(threadRef, "src/changed.ts");
    using _panel = {
      [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(threadRef),
    };
    using _activeThread = {
      [Symbol.dispose]: () => {
        entities.activeThread = null;
      },
    };
    const writeText = vi.fn(async (_value: string) => undefined);
    const navigatorWithClipboard = new Proxy(navigator, {
      get(target, property) {
        return property === "clipboard" ? { writeText } : Reflect.get(target, property, target);
      },
    });
    using _clipboard = stubGlobal("navigator", navigatorWithClipboard);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "copy" });
    const option = page.getByRole("option", { name: /changed\.ts/ });
    await expect.element(option).toBeVisible();
    await userEvent.click(option);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain("changed.ts");
  });

  it("moves the highlight without filtering again, and Enter opens the row it reached", async () => {
    setup({ threads: makeSearchableThreads(20) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    // Typing would leave a debounced message search to land among the moves.
    openCommandPalette({ query: "alpha" });
    const rows = page.getByRole("option", { name: /alpha/ });
    // The first move also records that the user reached the results.
    await rows.nth(1).hover();
    await expect.element(rows.nth(1)).toHaveAttribute("data-active");

    const filterPasses = vi.mocked(filterCommandPaletteGroups);
    filterPasses.mockClear();
    await rows.nth(2).hover();
    await expect.element(rows.nth(2)).toHaveAttribute("data-active");
    await userEvent.keyboard("{ArrowDown>15/}");

    const active = page.getByRole("option", { name: /alpha 17/ });
    await expect.element(active).toHaveAttribute("data-active");
    await expect.element(active).toBeInViewport();
    expect(document.querySelectorAll('[role="option"][data-active]')).toHaveLength(1);
    expect(filterPasses.mock.calls.length, "redundant palette filter passes").toBe(0);

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/alpha-17"));
  });

  it("opens project knowledge for the current saved chat project when filesystem reads are allowed", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = makeProject("Acme");
    const thread = makeThreadFixture({
      id: ThreadId.make("knowledge-thread"),
      environmentId,
      projectId: project.id,
      title: "Knowledge thread",
    });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.routeTarget = {
      kind: "server",
      threadRef: scopeThreadRef(environmentId, thread.id),
    };
    using _knowledgeRequest = {
      [Symbol.dispose]: () => useKnowledgeRequest.setState({ request: null }),
    };
    using _session = knowledgeSession([AuthFilesystemReadScope]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "memories" });
    const option = page.getByRole("option", { name: /Project knowledge/ });
    await expect.element(option).toBeVisible();
    await userEvent.click(option);

    expect(useKnowledgeRequest.getState().request).toEqual({
      environmentId,
      projectId: project.id,
    });
  });

  it("opens project knowledge for the current draft project", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = makeProject("Draft project");
    setup({ projects: [project] });
    entities.activeDraftThread = makeDraftSession(environmentId, project.id);
    entities.routeTarget = { kind: "draft", draftId: DraftId.make("knowledge-draft") };
    using _knowledgeRequest = {
      [Symbol.dispose]: () => useKnowledgeRequest.setState({ request: null }),
    };
    using _session = knowledgeSession([AuthFilesystemReadScope]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Project knowledge" });
    const option = page.getByRole("option", { name: /Project knowledge/ });
    await expect.element(option).toBeVisible();
    await userEvent.click(option);

    expect(useKnowledgeRequest.getState().request).toEqual({
      environmentId,
      projectId: project.id,
    });
  });

  it("hides project knowledge without filesystem read access", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = makeProject("No access");
    const thread = makeThreadFixture({ environmentId, projectId: project.id });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.routeTarget = {
      kind: "server",
      threadRef: scopeThreadRef(environmentId, thread.id),
    };
    using _session = knowledgeSession([]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Project knowledge" });
    await expect
      .element(page.getByRole("option", { name: /Project knowledge/ }))
      .not.toBeInTheDocument();
  });

  it("hides project knowledge on unrelated pages", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = makeProject("Unrelated");
    const thread = makeThreadFixture({ environmentId, projectId: project.id });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    using _session = knowledgeSession([AuthFilesystemReadScope]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Project knowledge" });
    await expect
      .element(page.getByRole("option", { name: /Project knowledge/ }))
      .not.toBeInTheDocument();
  });

  it("hides project knowledge on guest pages", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = makeProject("Guest");
    const thread = makeThreadFixture({ environmentId, projectId: project.id });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.routeTarget = {
      kind: "server",
      threadRef: scopeThreadRef(environmentId, thread.id),
    };
    using _guest = atGuestPage();
    using _session = knowledgeSession([AuthFilesystemReadScope]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Project knowledge" });
    await expect
      .element(page.getByRole("option", { name: /Project knowledge/ }))
      .not.toBeInTheDocument();
  });

  it("hides project knowledge for an archived project", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = {
      ...makeProject("Archived project"),
      archivedAt: "2026-03-02T00:00:00.000Z",
    };
    const thread = makeThreadFixture({ environmentId, projectId: project.id });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.routeTarget = {
      kind: "server",
      threadRef: scopeThreadRef(environmentId, thread.id),
    };
    using _session = knowledgeSession([AuthFilesystemReadScope]);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Project knowledge" });
    await expect
      .element(page.getByRole("option", { name: /Project knowledge/ }))
      .not.toBeInTheDocument();
  });

  it("opens workflows on the active chat environment when workflows are enabled there", async () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const project = { ...makeProject("Remote project"), environmentId: remote };
    const thread = makeThreadFixture({
      id: ThreadId.make("remote-workflow-chat"),
      environmentId: remote,
      projectId: project.id,
    });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.workflowEnvironmentIds = [local, remote];
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Open workflows" });
    const option = page.getByRole("option", { name: /Open workflows/ });
    await expect.element(option).toBeVisible();
    await userEvent.click(option);

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/workflows"));
    expect(screen.router?.state.location.search).toMatchObject({ env: remote });
  });

  it("opens workflows on the active draft environment when workflows are enabled there", async () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const project = { ...makeProject("Remote draft project"), environmentId: remote };
    setup({ projects: [project] });
    entities.activeDraftThread = makeDraftSession(remote, project.id);
    entities.workflowEnvironmentIds = [local, remote];
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Open workflows" });
    await page.getByRole("option", { name: /Open workflows/ }).click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/workflows"));
    expect(screen.router?.state.location.search).toMatchObject({ env: remote });
  });

  it("opens workflows without pinning an environment when the active chat environment has them off", async () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const project = { ...makeProject("Remote project"), environmentId: remote };
    const thread = makeThreadFixture({
      id: ThreadId.make("remote-disabled-workflow-chat"),
      environmentId: remote,
      projectId: project.id,
    });
    setup({ projects: [project], threads: [thread] });
    entities.activeThread = thread;
    entities.workflowEnvironmentIds = [local];
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Open workflows" });
    await page.getByRole("option", { name: /Open workflows/ }).click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/workflows"));
    expect(
      (screen.router?.state.location.search as { readonly env?: string } | undefined)?.env,
    ).toBeUndefined();
  });

  it.each([
    { name: "opens the typed thread", text: "alpha 7", opens: "/local/alpha-7" },
    {
      name: "keeps a mouse choice that still matches",
      settled: "alpha",
      text: "alpha 1",
      hover: /alpha 12/,
      opens: "/local/alpha-12",
    },
  ])("Enter before the rows follow the text $name", async (row) => {
    const { settled = "", text, hover, opens } = row;
    setup({ projects: [makeProject("server")], threads: makeSearchableThreads(20) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);
    openCommandPalette({ query: settled });
    const oldRow = page.getByRole("option", { name: hover ?? /New thread in\s*server/i });
    await expect.element(oldRow).toBeVisible();
    const oldRowElement = oldRow.element();

    // One task: the browser gets no chance to render the deferred rows between the events.
    const input = page.getByRole("combobox").element() as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    if (hover) oldRowElement.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );

    await expect.element(oldRow).not.toBeInTheDocument();
    expect(entities.handleNewThread).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(opens));
  });
});
