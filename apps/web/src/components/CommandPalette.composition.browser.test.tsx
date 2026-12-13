import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { act, render, stubGlobal } from "../../test/render";
import { CommandPalette } from "./CommandPalette";
import { toastManager } from "./ui/toast";
import { openCommandPalette } from "../commandPaletteBus";
import { primaryServerKeybindingsAtom } from "../state/server";
import { projectEnvironment } from "../state/projects";
import { sourceControlEnvironment } from "../state/sourceControl";
import { AsyncResult } from "effect/reactivity";

const discovery = vi.hoisted(() => ({
  value: undefined as unknown,
  lookupRepository: vi.fn(),
  isBrowsePending: false,
  openDraft: vi.fn<() => Promise<void>>(),
  createNewProject: vi.fn<() => Promise<boolean>>(),
  addProject: vi.fn(async () => ({ _tag: "Success", value: { projectId: "existing-project" } })),
}));
const githubAvailable = {
  versionControlSystems: [],
  sourceControlProviders: [
    {
      kind: "github",
      label: "GitHub",
      status: "available",
      version: { _tag: "None" },
      installHint: "Install GitHub CLI",
      detail: { _tag: "None" },
      auth: {
        status: "authenticated",
        account: { _tag: "Some", value: "demo" },
        host: { _tag: "None" },
        detail: { _tag: "None" },
      },
    },
  ],
};

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: unknown) =>
    atom === primaryServerKeybindingsAtom ? DEFAULT_RESOLVED_KEYBINDINGS : [],
}));
vi.mock("../hooks/useTheme", () => ({
  useRenderedAppearance: () => "light",
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("../hooks/useCustomThemes", () => ({ useCustomThemes: () => [] }));
vi.mock("../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../hooks/useSettings")>()),
  useClientSettings: () => DEFAULT_CLIENT_SETTINGS,
}));
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => null,
    scratchWorkspaceRootFor: () => null,
  }),
}));
vi.mock("../hooks/useNewProject", () => ({ useNewProject: () => discovery.createNewProject }));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    handleNewThread: discovery.openDraft,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (action: unknown) =>
    action === projectEnvironment.create
      ? discovery.addProject
      : async () => ({ _tag: "Success", value: { projectId: "existing-project" } }),
}));
vi.mock("../state/use-atom-query-runner", () => ({
  // Doubles as the add-project folder scan, which finds nothing to track.
  useAtomQueryRunner: (family: unknown) =>
    family === sourceControlEnvironment.repository
      ? discovery.lookupRepository
      : async () => ({ _tag: "Success", value: { folders: [] } }),
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "local",
        label: "Local",
        connection: { phase: "connected" },
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
        serverConfig: {
          environment: { platform: { os: "linux" }, capabilities: { projectCloneTracking: true } },
          settings: { addProjectBaseDirectory: "/workspace/" },
          newProjectsRoot: "/workspace",
        },
      },
    ],
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => scopes.projects,
  useThreadShells: () => [],
  useServerConfigs: () => new Map(),
  waitForProject: async () => undefined,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
    isSettled: true,
    failed: false,
  }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: () => ({
    data: discovery.value,
    isLoading: false,
    isPending: discovery.isBrowsePending,
  }),
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

it.each([
  { isBrowsePending: false, leavesInput: true },
  { isBrowsePending: true, leavesInput: false },
])(
  "Tab with nothing to complete in the folder path: %j",
  async ({ isBrowsePending, leavesInput }) => {
    discovery.isBrowsePending = isBrowsePending;
    using _pending = {
      [Symbol.dispose]: () => {
        discovery.isBrowsePending = false;
      },
    };
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() => openCommandPalette({ open: "add-project" }));
    await page.getByText("Local folder", { exact: true }).click();
    const input = page.getByRole("combobox");
    await input.fill("/workspace/zzz");
    await userEvent.keyboard("{Tab}");
    if (leavesInput) {
      await expect.element(input).not.toHaveFocus();
      expect(page.getByRole("dialog").element().contains(document.activeElement)).toBe(true);
    } else await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("/workspace/zzz");
  },
);

it("rejects a picked POSIX folder whose name ends in a space instead of adding its sibling", async () => {
  setup();
  scopes.projects = [
    {
      id: ProjectId.make("demo"),
      environmentId,
      title: "demo",
      workspaceRoot: "/workspace/demo",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
  ];
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    pickFolder: async () => "/workspace/demo ",
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  using toast = vi.spyOn(toastManager, "add");
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  await act(() =>
    (page.getByRole("button", { name: /Open in/ }).element() as HTMLButtonElement).click(),
  );

  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description:
          "This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again.",
      }),
    ),
  );
  expect(scopes.addProject).not.toHaveBeenCalled();
  expect(scopes.openDraft).not.toHaveBeenCalled();
});

it.each([
  { source: "New project", input: "new-project" },
  { source: "Local folder", input: "/workspace/existing" },
])("keeps a reopened palette open when $source finishes late", async ({ source, input }) => {
  let resolveFinished!: (value: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    resolveFinished = resolve;
  });
  const finished = { promise, resolve: resolveFinished };
  discovery.createNewProject.mockReturnValueOnce(finished.promise);
  discovery.openDraft.mockImplementationOnce(async () => {
    await finished.promise;
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText(source, { exact: true }).click();
  const search = page.getByRole("combobox");
  await search.fill(input);
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await act(() => openCommandPalette());
  await search.fill("another search");
  await act(async () => {
    finished.resolve(true);
    await finished.promise;
  });
  await expect.element(search).toHaveValue("another search");
});

// The real palette and Base UI input must agree that confirming composition is typing.
describe.each(["repository", "folder", "destination"] as const)("add-project %s", (step) => {
  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ])("keeps Enter in the input during composition: %j", async (composition) => {
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() => openCommandPalette({ open: "add-project" }));
    await page.getByText(step === "folder" ? "Local folder" : "Git URL", { exact: true }).click();
    const input = () => page.getByRole("combobox");
    if (step === "destination") {
      await input().fill("https://example.com/team/project.git");
      await userEvent.keyboard("{Enter}");
    }
    const value = step === "repository" ? "https://example.com/team/計画.git" : "/workspace/計画";
    await input().fill(value);
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...composition,
    });
    await act(() => input().element().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    await expect.element(input()).toHaveValue(value);
    if (step === "repository") {
      await userEvent.keyboard("{Enter}");
      await expect.element(input()).toHaveValue("/workspace/計画");
    } else {
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("combobox")).not.toBeInTheDocument();
    }
  });
});

it("resolves a pasted shell-quoted folder from the add-project path field", async () => {
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  const input = page.getByRole("combobox");
  await expect.element(input).toHaveValue("/workspace/");
  await input.fill('/workspace/"/tmp/say \\"hi\\""');
  await expect.element(input).toHaveValue('/tmp/say "hi"');
});

it("keeps the caret in place when an edit briefly makes the folder path not a path", async () => {
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  const input = () => page.getByRole("combobox");
  await input().fill("/workspace/project");
  await userEvent.keyboard("{Home}{ArrowRight}{Backspace}");
  await expect.element(input()).toHaveValue("workspace/project");
  await userEvent.keyboard("/");
  await expect.element(input()).toHaveValue("/workspace/project");
  await userEvent.keyboard("w");
  await expect.element(input()).toHaveValue("/wworkspace/project");
});

it("tells screen readers whether a new project will be published", async () => {
  discovery.value = githubAvailable;
  using _cleanup = {
    [Symbol.dispose]: () => {
      discovery.value = undefined;
    },
  };
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("New project", { exact: true }).click();
  await page.getByRole("combobox").fill("demo-project");
  const option = page.getByRole("option", { name: /Create private repository/ });
  await expect.element(option).toHaveAttribute("aria-checked", "false");
  await option.click();
  await expect.element(option).toHaveAttribute("aria-checked", "true");
});

it("keeps the source list visible after a dismissed repository lookup succeeds", async () => {
  discovery.value = githubAvailable;
  const repository = AsyncResult.success({
    provider: "github",
    nameWithOwner: "example/slow",
    url: "https://github.com/example/slow",
    sshUrl: "git@github.com:example/slow.git",
  });
  let finishLookup: (value: typeof repository) => void = () => {};
  const lookup = new Promise<typeof repository>((resolve) => {
    finishLookup = resolve;
  });
  discovery.lookupRepository.mockReset().mockReturnValue(lookup);
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByRole("option", { name: /^GitHub repository/ }).click();
  await page.getByRole("combobox").fill("example/slow");
  await userEvent.keyboard("{Enter}");
  expect(discovery.lookupRepository).toHaveBeenCalledOnce();
  await page.getByRole("combobox").fill("");
  await userEvent.keyboard("{Backspace}");
  const sources = page.getByText("Git URL", { exact: true });
  await expect.element(sources).toBeVisible();

  await act(async () => {
    finishLookup(repository);
    await lookup;
  });
  expect(sources.element()).toBeVisible();
});

it("moves a draft to a project before its shell update arrives", async () => {
  const draftId = DraftId.make("late-project-draft");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(EnvironmentId.make("local"), ProjectId.make("starter")),
    draftId,
  );
  store.setPrompt(draftId, "Keep this draft");
  using _cleanup = {
    [Symbol.dispose]: () => store.clearDraftThread(draftId),
  };

  await using screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project", draftId }));
  await page.getByText("Local folder", { exact: true }).click();
  await page.getByRole("combobox").fill("/workspace/late-project");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`));
  expect(store.getComposerDraft(draftId)?.prompt).toBe("Keep this draft");
});

it("keeps the active thread when a folder add finishes after changing threads", async () => {
  let complete = () => {};
  const delayed = new Promise<void>((resolve) => {
    complete = resolve;
  });
  discovery.addProject.mockImplementationOnce(async () => {
    await delayed;
    return { _tag: "Success", value: { projectId: "project-added" } };
  });
  await using screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  await page.getByRole("combobox").fill("/workspace/next");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(discovery.addProject).toHaveBeenCalled());
  await act(() =>
    screen.router!.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: "local", threadId: "another-thread" },
    }),
  );
  await act(async () => {
    complete();
    await delayed;
  });
  expect(screen.router!.state.location.pathname).toBe("/local/another-thread");
  expect(discovery.openDraft).not.toHaveBeenCalled();
});

it("looks up a corrected repository name after the pending reply for the old one", async () => {
  discovery.value = githubAvailable;
  using _cleanup = {
    [Symbol.dispose]: () => {
      discovery.value = undefined;
    },
  };
  const repository = AsyncResult.success({
    provider: "github",
    nameWithOwner: "example/slow",
    url: "https://github.com/example/slow",
    sshUrl: "git@github.com:example/slow.git",
  });
  let finishLookup: (value: typeof repository) => void = () => {};
  const lookup = new Promise<typeof repository>((resolve) => {
    finishLookup = resolve;
  });
  discovery.lookupRepository
    .mockReset()
    .mockReturnValueOnce(lookup)
    .mockReturnValueOnce(new Promise<typeof repository>(() => {}));
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByRole("option", { name: /^GitHub repository/ }).click();
  const input = page.getByRole("combobox");
  await input.fill("example/slow");
  await userEvent.keyboard("{Enter}");
  expect(discovery.lookupRepository).toHaveBeenCalledOnce();
  await input.fill("example/corrected");

  await act(async () => {
    finishLookup(repository);
    await lookup;
  });
  expect(input.element()).toHaveValue("example/corrected");
  await userEvent.keyboard("{Enter}");
  expect(discovery.lookupRepository).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: { provider: "github", repository: "example/corrected" } }),
  );
});
