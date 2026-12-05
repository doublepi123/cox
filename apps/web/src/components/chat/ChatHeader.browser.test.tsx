import { EnvironmentId, ThreadId, type DesktopComputerUseState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

import { render, stubGlobal } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { ChatHeader } from "./ChatHeader";

function englishLanguage() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

function header(title: string, computerControlAgentSupported = false) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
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
