import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type DesktopComputerUseState,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const persisted = vi.hoisted(() => ({ title: "", openMenu: vi.fn() }));
const openMenu = persisted.openMenu;
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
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
import { setLanguagePreference } from "../../i18n";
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

function header(
  title: string,
  computerControlAgentSupported = false,
  activeProject: EnvironmentProject | null = null,
  isServerThread = true,
) {
  return (
    <>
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
      />
      <div tabIndex={0}>Outside rename</div>
    </>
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
