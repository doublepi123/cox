import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ComputerPanelSnapshot,
  type DesktopComputerUseState,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const persisted = vi.hoisted(() => ({
  title: "",
  openMenu: vi.fn(),
  primaryEnvironmentId: null as string | null,
}));
const openMenu = persisted.openMenu;
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimaryEnvironmentId: () => persisted.primaryEnvironmentId as never,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock("~/hooks/useThreadActionMenu", () => ({
  useThreadActionMenu: () => ({
    openMenu: persisted.openMenu,
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

vi.mock("../knowledge/useProjectKnowledge", () => ({
  useKnowledgeReadPermission: (environmentId: string) => environmentId !== "guest",
  useKnowledgePins: () => [pin],
  useProjectKnowledge: () => ({
    data: knowledge,
    error: null,
    loading: false,
    saving: false,
    canWrite: false,
    refresh: vi.fn(),
    mutate: vi.fn(),
  }),
}));

import { act, render, stubGlobal } from "../../../test/render";
import { openKnowledge, useKnowledgeRequest } from "../knowledge/knowledgeEvents";
import { setLanguagePreference, translateCurrent } from "../../i18n";
import { formatShortcutLabel } from "../../keybindings";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ChatHeader } from "./ChatHeader";

function englishLanguage() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

const project: EnvironmentProject = {
  environmentId: EnvironmentId.make("environment"),
  id: ProjectId.make("project"),
  title: "Example",
  workspaceRoot: "/work/example",
  scripts: [],
  defaultModelSelection: null,
  projectIcon: { kind: "monogram", text: "EX", color: "blue" },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const pin: KnowledgeEntry = {
  id: "903204c2-a18c-4322-8232-88f9efb47701",
  title: "Release checklist",
  kind: "note",
  body: "Verify backups.",
  category: "",
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
  author: "user",
  comments: [],
  source: null,
  threadId: null,
  personal: false,
  shared: false,
  done: false,
  planId: null,
  priority: "normal",
  dependsOn: [],
};
const knowledge: KnowledgeSnapshot = {
  entries: [pin],
  pins: [{ entryId: pin.id, threadId: ThreadId.make("thread") }],
  revision: "initial",
  memoryEnabled: false,
  toolsEnabled: true,
  repositoryEnabled: false,
};

function knowledgeSession() {
  const { innerWidth, innerHeight } = window;
  return {
    [Symbol.asyncDispose]() {
      useKnowledgeRequest.setState({ request: null });
      return page.viewport(innerWidth, innerHeight);
    },
  };
}

async function closePinnedNote() {
  const sheet = page.getByRole("dialog", { name: "Project knowledge" });
  await expect.element(sheet).toBeVisible();
  await expect.element(sheet.getByRole("heading", { name: pin.title })).toBeVisible();
  await sheet.getByRole("button", { name: "Close project knowledge" }).click();
  await expect.element(sheet).not.toBeInTheDocument();
}

interface BrowserHeaderOptions {
  readonly available?: boolean;
  readonly operate?: boolean;
  readonly open?: boolean;
  readonly opening?: boolean;
  readonly shortcut?: string | null;
  readonly onToggle?: () => void;
  readonly embedded?: boolean;
}

function primaryEnvironment(environmentId: string | null) {
  const previous = persisted.primaryEnvironmentId;
  persisted.primaryEnvironmentId = environmentId;
  return {
    [Symbol.dispose]() {
      persisted.primaryEnvironmentId = previous;
    },
  };
}

function linkedChromeBridge() {
  return {
    platform: "linux",
    startBrowserLink: vi.fn(async () => ({
      endpoint: "http://127.0.0.1:5555/cox-browser-link",
      pairingCode: "one-time-code",
    })),
    browserLinkStatus: vi.fn(async () => ({ paired: false, origin: null })),
    revokeBrowserLink: vi.fn(async () => {}),
    openBrowserLinkExtensionFolder: vi.fn(async () => {}),
  };
}
function header(
  title: string,
  computerControlAgentSupported = false,
  activeProject: EnvironmentProject | null = null,
  isServerThread = true,
  browser: BrowserHeaderOptions = {},
) {
  return (
    <SharedTooltipProvider>
      <ChatHeader
        activeThreadEnvironmentId={
          activeProject?.environmentId ?? EnvironmentId.make("environment")
        }
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread={isServerThread}
        activeProject={activeProject}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
        computerControlAgentSupported={computerControlAgentSupported}
        browserAvailable={browser.available ?? false}
        canOperatePreview={browser.operate ?? false}
        browserOpen={browser.open ?? false}
        browserOpening={browser.opening ?? false}
        browserShortcutLabel={browser.shortcut ?? null}
        onToggleBrowser={browser.onToggle}
        embedded={browser.embedded ?? false}
      />
      <div tabIndex={0}>Outside rename</div>
    </SharedTooltipProvider>
  );
}

it("opens project knowledge for a draft, but not for a guest or a different project", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(1280, 800);
  const guest = { ...project, environmentId: EnvironmentId.make("guest") };
  await using screen = await render(header("Draft", false, guest, false));
  const trigger = screen.getByRole("button", { name: "Project knowledge" });
  const sheet = page.getByRole("dialog", { name: "Project knowledge" });
  expect(trigger).not.toBeInTheDocument();
  await screen.rerender(header("Draft", false, project, false));
  await expect.element(trigger).toBeVisible();
  await act(() => openKnowledge({ environmentId: guest.environmentId, projectId: project.id }));
  expect(sheet).not.toBeInTheDocument();
  await act(() =>
    openKnowledge({ environmentId: project.environmentId, projectId: ProjectId.make("other") }),
  );
  expect(sheet).not.toBeInTheDocument();
  await trigger.click();
  await expect.element(sheet).toBeVisible();
  await expect
    .element(sheet.getByRole("button", { name: "Close project knowledge" }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(sheet).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();

  await trigger.click();
  await expect.element(sheet).toBeVisible();
  await screen.rerender(header("Draft", false, guest, false));
  await expect.element(sheet).not.toBeInTheDocument();
  await screen.rerender(header("Draft", false, project, false));
  await expect.element(trigger).toBeVisible();
  expect(sheet).not.toBeInTheDocument();
});

it("opens knowledge from a link without title bar buttons on a compact phone", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(390, 844);
  await using screen = await render(header("Release", false, project));
  expect(screen.getByRole("button", { name: "Project knowledge" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Pinned to this thread: 1" })).not.toBeInTheDocument();
  await act(() =>
    openKnowledge({ environmentId: project.environmentId, projectId: project.id, entryId: pin.id }),
  );
  await closePinnedNote();
});

it("keeps the browser toggle out of the compact phone header", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(390, 844);
  const onToggle = vi.fn();
  await using screen = await render(
    header("Compact", false, project, true, { available: true, operate: true, onToggle }),
  );
  expect(screen.getByRole("button", { name: "Browser", exact: true })).not.toBeInTheDocument();
});

it("lists pinned titles on a noncompact phone and hides thread pins on a draft", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(641, 844);
  await using screen = await render(header("Release", false, project));
  const pins = screen.getByRole("button", { name: "Pinned to this thread: 1" });
  const entry = page.getByRole("button", { name: pin.title });
  await pins.click();
  await expect.element(entry).toBeVisible();
  await entry.click();
  await closePinnedNote();
  await pins.click();
  await expect.element(entry).toBeVisible();
  await screen.rerender(header("Draft", false, project, false));
  await expect.element(pins).not.toBeInTheDocument();
  await expect.element(page.getByText(pin.title)).not.toBeInTheDocument();
});

it("toggles the browser panel before project knowledge with a pressed busy state", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(1280, 800);
  const onToggle = vi.fn();
  const shortcut = formatShortcutLabel({
    key: "j",
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    modKey: true,
  });
  const browser: BrowserHeaderOptions = {
    available: true,
    operate: true,
    shortcut,
    onToggle,
  };
  await using screen = await render(header("Browser", false, project, true, browser));
  const trigger = screen.getByRole("button", { name: "Browser", exact: true });
  const knowledge = screen.getByRole("button", { name: "Project knowledge", exact: true });
  await expect.element(trigger).toBeVisible();
  await expect.element(knowledge).toBeVisible();
  expect(trigger.element().nextElementSibling).toBe(knowledge.element());
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await trigger.click();
  expect(onToggle).toHaveBeenCalledTimes(1);

  await screen.rerender(header("Browser", false, project, true, { ...browser, open: true }));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  await knowledge.hover();
  await trigger.hover();
  await expect
    .element(
      page.getByText(
        translateCurrent("{label} ({shortcut})", {
          label: translateCurrent("Browser"),
          shortcut,
        }),
        { exact: true },
      ),
    )
    .toBeVisible();

  const opening = vi.fn();
  await screen.rerender(
    header("Browser", false, project, true, {
      ...browser,
      open: true,
      opening: true,
      onToggle: opening,
    }),
  );
  const busy = screen.getByRole("button", { name: "Browser", exact: true });
  await expect.element(busy).toBeDisabled();
  await expect.element(busy).toHaveAttribute("aria-busy", "true");
  await busy.click({ force: true });
  expect(opening).not.toHaveBeenCalled();
});

it("hides the browser toggle without preview capability, operate scope or an embedded panel", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  await page.viewport(1280, 800);
  const onToggle = vi.fn();
  const browser: BrowserHeaderOptions = { available: true, operate: true, onToggle };
  await using screen = await render(
    header("No browser", false, project, true, { ...browser, available: false }),
  );
  expect(screen.getByRole("button", { name: "Browser", exact: true })).not.toBeInTheDocument();
  await screen.rerender(header("No scope", false, project, true, { ...browser, operate: false }));
  expect(screen.getByRole("button", { name: "Browser", exact: true })).not.toBeInTheDocument();
  await screen.rerender(header("Embedded", false, project, true, { ...browser, embedded: true }));
  expect(screen.getByRole("button", { name: "Browser", exact: true })).not.toBeInTheDocument();
  await screen.rerender(header("Scratch", false, { ...project, isScratch: true }, true, browser));
  await expect.element(screen.getByRole("button", { name: "Browser", exact: true })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Project knowledge", exact: true }),
  ).not.toBeInTheDocument();
});

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("returns focus to the title when Escape cancels a rename", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  const title = screen.getByRole("button", { name: "Thread actions for New thread" });
  await title.dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");
  await userEvent.keyboard("{Escape}");
  await expect.element(input).not.toBeInTheDocument();
  await expect.element(title).toHaveFocus();
  expect(persisted.title).toBe("New thread");
});

it("shows the Windows computer-control indicator and capability names", async () => {
  using _language = englishLanguage();
  const state: DesktopComputerUseState = {
    supported: true,
    enabled: true,
    engine: "ready",
    engineMessage: null,
    permissions: { screenRecording: "denied", accessibility: "granted", input: "denied" },
    appName: "Cox",
    appPath: "C:\\Program Files\\Cox\\Cox.exe",
    macosVersion: null,
    restartRequired: false,
    stopped: false,
    ready: false,
  };
  using _bridge = stubGlobal("coxDesktop", {
    platform: "win32",
    getComputerUse: vi.fn(async () => state),
    onComputerUse: vi.fn(() => () => {}),
  });
  await using screen = await render(header("Windows control", true));
  const indicator = screen.getByRole("button", {
    name: "Open computer control settings: Computer control waiting for setup",
    exact: true,
  });
  await expect.element(indicator).toBeVisible();
  await indicator.hover();
  await expect
    .element(page.getByText("Not ready: Screen capture, Input and stop shortcut", { exact: false }))
    .toBeVisible();
});

it("opens the computer panel from the header status and keeps settings accessible", async () => {
  using _language = englishLanguage();
  const state: DesktopComputerUseState = {
    supported: true,
    enabled: true,
    engine: "ready",
    engineMessage: null,
    permissions: { screenRecording: "denied", accessibility: "granted", input: "denied" },
    appName: "Cox",
    appPath: "C:\\Program Files\\Cox\\Cox.exe",
    macosVersion: null,
    restartRequired: false,
    stopped: false,
    ready: false,
  };
  const snapshot: ComputerPanelSnapshot = {
    threadId: "thread",
    mode: "active",
    owner: "Cox agent",
    activities: [],
    grants: [],
    foreground: false,
  };
  const getComputerPanel = vi.fn(async () => snapshot);
  const openSettings = vi.fn(async () => {});
  using _bridge = stubGlobal("coxDesktop", {
    platform: "win32",
    getComputerUse: vi.fn(async () => state),
    onComputerUse: vi.fn(() => () => {}),
    getComputerPanel,
    controlComputerPanel: vi.fn(async () => {}),
    openSettings,
  });
  await using screen = await render(header("Panel", true));
  const indicator = screen.getByRole("button", {
    name: "Open computer control panel: Computer control waiting for setup",
    exact: true,
  });
  await expect.element(indicator).toBeVisible();
  await indicator.click();
  const dialog = page.getByRole("dialog", { name: "Computer control" });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByText("Owner: Cox agent")).toBeVisible();
  expect(getComputerPanel).toHaveBeenCalledWith("thread", true);

  await page.getByRole("button", { name: "Computer control settings" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(openSettings).toHaveBeenCalledWith("/settings/tools#computer-control");
});

it("falls back to settings from the header status when the panel API is absent", async () => {
  using _language = englishLanguage();
  const state: DesktopComputerUseState = {
    supported: true,
    enabled: true,
    engine: "ready",
    engineMessage: null,
    permissions: { screenRecording: "denied", accessibility: "granted", input: "denied" },
    appName: "Cox",
    appPath: "C:\\Program Files\\Cox\\Cox.exe",
    macosVersion: null,
    restartRequired: false,
    stopped: false,
    ready: false,
  };
  const openSettings = vi.fn(async () => {});
  using _bridge = stubGlobal("coxDesktop", {
    platform: "win32",
    getComputerUse: vi.fn(async () => state),
    onComputerUse: vi.fn(() => () => {}),
    openSettings,
  });
  await using screen = await render(header("Fallback", true));
  await screen
    .getByRole("button", {
      name: "Open computer control settings: Computer control waiting for setup",
      exact: true,
    })
    .click();
  expect(openSettings).toHaveBeenCalledWith("/settings/tools#computer-control");
  expect(page.getByRole("dialog", { name: "Computer control" })).not.toBeInTheDocument();
});

it("unifies the local browser toggle and Linked Chrome into one split button", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  using _primary = primaryEnvironment("environment");
  using _bridge = stubGlobal("coxDesktop", linkedChromeBridge());
  await page.viewport(1280, 800);
  const onToggle = vi.fn();
  const shortcut = formatShortcutLabel({
    key: "j",
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    modKey: true,
  });
  await using screen = await render(
    header("Split browser", false, project, true, {
      available: true,
      operate: true,
      shortcut,
      onToggle,
    }),
  );
  const browserButton = screen.getByRole("button", { name: "Browser", exact: true });
  const linkedMenu = screen.getByRole("button", { name: "Linked Chrome", exact: true });
  const knowledge = screen.getByRole("button", { name: "Project knowledge", exact: true });
  await expect.element(browserButton).toBeVisible();
  await expect.element(linkedMenu).toBeVisible();
  await expect.element(knowledge).toBeVisible();
  expect(linkedMenu.all()).toHaveLength(1);
  expect(browserButton.element().parentElement?.nextElementSibling).toBe(knowledge.element());

  await knowledge.hover();
  await browserButton.hover();
  await expect
    .element(
      page.getByText(
        translateCurrent("{label} ({shortcut})", {
          label: translateCurrent("Browser"),
          shortcut,
        }),
        { exact: true },
      ),
    )
    .toBeVisible();

  await browserButton.click();
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(page.getByRole("dialog", { name: "Linked Chrome" })).not.toBeInTheDocument();

  await linkedMenu.click();
  await page.getByRole("menuitem", { name: "Linked Chrome" }).click();
  await expect.element(page.getByRole("dialog", { name: "Linked Chrome" })).toBeVisible();
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("keeps a plain browser button without Linked Chrome on a remote environment", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  using _primary = primaryEnvironment("another-environment");
  using _bridge = stubGlobal("coxDesktop", linkedChromeBridge());
  await page.viewport(1280, 800);
  const onToggle = vi.fn();
  await using screen = await render(
    header("Remote browser", false, project, true, {
      available: true,
      operate: true,
      onToggle,
    }),
  );
  const browserButton = screen.getByRole("button", { name: "Browser", exact: true });
  const knowledge = screen.getByRole("button", { name: "Project knowledge", exact: true });
  await expect.element(browserButton).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Linked Chrome", exact: true }),
  ).not.toBeInTheDocument();
  expect(screen.container.querySelector("[data-browser-split]")).toBeNull();
  expect(browserButton.element().nextElementSibling).toBe(knowledge.element());
  await browserButton.click();
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("keeps the compact phone browser restriction while Linked Chrome stays reachable", async () => {
  using _language = englishLanguage();
  await using _session = knowledgeSession();
  using _primary = primaryEnvironment("environment");
  using _bridge = stubGlobal("coxDesktop", linkedChromeBridge());
  await page.viewport(390, 844);
  const onToggle = vi.fn();
  await using screen = await render(
    header("Compact linked", false, project, true, {
      available: true,
      operate: true,
      onToggle,
    }),
  );
  expect(screen.getByRole("button", { name: "Browser", exact: true })).not.toBeInTheDocument();
  expect(screen.container.querySelector("[data-browser-split]")).toBeNull();
  const linked = screen.getByRole("button", { name: "Linked Chrome", exact: true });
  await expect.element(linked).toBeVisible();
  await linked.click();
  await expect.element(page.getByRole("dialog", { name: "Linked Chrome" })).toBeVisible();
});
