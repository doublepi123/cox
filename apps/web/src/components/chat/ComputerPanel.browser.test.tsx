import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ComputerPanelAction,
  type ComputerPanelSnapshot,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { useComposerDraftStore } from "../../composerDraftStore";
import { setLanguagePreference } from "../../i18n";
import { act, render, stubGlobal } from "../../../test/render";
import { ComputerPanel } from "./ComputerPanel";
import "~/index.css";

function englishLanguage() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("panel-thread"));

function baseSnapshot(overrides: Partial<ComputerPanelSnapshot> = {}): ComputerPanelSnapshot {
  return {
    threadId: "panel-thread",
    mode: "active",
    owner: "Cox agent",
    activities: [{ step: "click", state: "running", at: 1_700_000_000_000 }],
    windowId: "win-1",
    app: "Calculator",
    title: "Calculator main window",
    icon: "data:image/png;base64,aWNvbg==",
    image: "data:image/png;base64,cHJldmlldw==",
    point: { x: 0.25, y: 0.5, kind: "click" },
    bounds: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
    foreground: true,
    ...overrides,
  };
}

it("shows an unowned session without a target as idle and omits focus claims", async () => {
  using _language = englishLanguage();
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel: async (): Promise<ComputerPanelSnapshot> => ({
      threadId: "panel-thread",
      mode: "active",
      owner: null,
      activities: [],
      foreground: false,
    }),
    controlComputerPanel: vi.fn(async () => {}),
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-thread"
      threadRef={threadRef}
      onClose={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  await expect.element(page.getByText("Idle", { exact: true })).toBeVisible();
  expect(document.body.textContent).not.toContain("Target window is");
});

it("shows the live preview, pointer, highlight and activity while shown", async () => {
  using _language = englishLanguage();
  const getComputerPanel = vi.fn(async () => baseSnapshot());
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel,
    controlComputerPanel: vi.fn(async () => {}),
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-thread"
      threadRef={threadRef}
      onClose={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  const dialog = page.getByRole("dialog", { name: "Computer control" });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByText("Calculator main window")).toBeVisible();
  expect(document.querySelector("[data-computer-app-icon]")?.getAttribute("src")).toBe(
    "data:image/png;base64,aWNvbg==",
  );
  const pointer = document.querySelector<HTMLElement>("[data-computer-pointer='click']");
  expect(pointer).not.toBeNull();
  expect(pointer?.style.left).toBe("25%");
  expect(pointer?.style.top).toBe("50%");
  expect(document.querySelector("[data-computer-click-ripple]")).not.toBeNull();
  const highlight = document.querySelector<HTMLElement>("[data-computer-window-highlight]");
  expect(highlight?.style.left).toBe("10%");
  expect(highlight?.style.width).toBe("50%");
  await expect.element(page.getByText("Clicking")).toBeVisible();
  await expect.element(page.getByText("Calculator", { exact: true }).first()).toBeVisible();
  await expect.element(page.getByText("Target window is in the foreground")).toBeVisible();
  expect(getComputerPanel).toHaveBeenCalledWith("panel-thread", true);
});

it("toggles preview and pointer overlays off and requests a non-preview snapshot", async () => {
  using _language = englishLanguage();
  const getComputerPanel = vi.fn(async () => baseSnapshot());
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel,
    controlComputerPanel: vi.fn(async () => {}),
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-thread"
      threadRef={threadRef}
      onClose={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  const showPreview = page.getByRole("button", { name: "Show preview" });
  const showOverlay = page.getByRole("button", { name: "Show pointer and highlight" });
  await expect.element(showPreview).toHaveAttribute("aria-pressed", "true");
  await showOverlay.click();
  await expect.element(showOverlay).toHaveAttribute("aria-pressed", "false");
  expect(document.querySelector("[data-computer-pointer]")).toBeNull();
  expect(document.querySelector("[data-computer-window-highlight]")).toBeNull();
  await showOverlay.click();
  expect(document.querySelector("[data-computer-pointer='click']")).not.toBeNull();

  await showPreview.click();
  await expect.element(showPreview).toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByText("Preview hidden")).toBeVisible();
  await vi.waitFor(() => expect(getComputerPanel).toHaveBeenLastCalledWith("panel-thread", false));
  expect(document.querySelector("[data-computer-preview]")).toBeNull();

  await showPreview.click();
  await vi.waitFor(() => expect(getComputerPanel).toHaveBeenLastCalledWith("panel-thread", true));
  expect(document.querySelector("[data-computer-preview]")).not.toBeNull();
});

it("runs controls and requires review before resuming an uncertain receipt", async () => {
  using _language = englishLanguage();
  let current = baseSnapshot({
    receipt: {
      status: "paused",
      completed: 2,
      total: 4,
      uncertain: true,
      resumeId: "resume-3",
    },
  });
  const controlComputerPanel = vi.fn(async (_threadId: string, action: ComputerPanelAction) => {
    if (action.kind === "pause") current = { ...current, mode: "paused" };
    if (action.kind === "takeover") current = { ...current, mode: "user" };
    if (action.kind === "resume") current = { ...current, mode: "active" };
    if (action.kind === "stop") current = { ...current, mode: "stopped" };
  });
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel: vi.fn(async () => current),
    controlComputerPanel,
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-thread"
      threadRef={threadRef}
      onClose={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  await expect.element(page.getByText("Completed 2 of 4")).toBeVisible();
  await expect.element(page.getByText("Resume reference: resume-3")).toBeVisible();
  const resume = page.getByRole("button", { name: "Resume" });
  await expect.element(resume).toBeDisabled();

  await page.getByRole("button", { name: "Pause" }).click();
  await vi.waitFor(() =>
    expect(controlComputerPanel).toHaveBeenCalledWith("panel-thread", { kind: "pause" }),
  );
  await expect.element(page.getByText("Paused")).toBeVisible();
  await expect.element(resume).toBeDisabled();

  await page.getByRole("checkbox", { name: "I reviewed the uncertain steps" }).click();
  await expect.element(resume).toBeEnabled();
  const takeOver = page.getByRole("button", { name: "Take over" });
  await expect.element(takeOver).toBeEnabled();
  await takeOver.click();
  await vi.waitFor(() =>
    expect(controlComputerPanel).toHaveBeenCalledWith("panel-thread", { kind: "takeover" }),
  );
  await expect.element(page.getByText("You are in control")).toBeVisible();
  await expect.element(resume).toBeEnabled();
  await resume.click();
  await vi.waitFor(() =>
    expect(controlComputerPanel).toHaveBeenCalledWith("panel-thread", { kind: "resume" }),
  );
  await expect.element(page.getByText("Active")).toBeVisible();
  const stop = page.getByRole("button", { name: "Stop" });
  await expect.element(stop).toBeEnabled();
  await stop.click();
  await vi.waitFor(() =>
    expect(controlComputerPanel).toHaveBeenCalledWith("panel-thread", { kind: "stop" }),
  );
  await expect.element(page.getByText("Stopped")).toBeVisible();
});

it("shows no app access section or approval actions", async () => {
  using _language = englishLanguage();
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel: vi.fn(async () => baseSnapshot()),
    controlComputerPanel: vi.fn(async () => {}),
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-thread"
      threadRef={threadRef}
      onClose={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  const dialog = page.getByRole("dialog", { name: "Computer control" });
  await expect.element(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Take over" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Abandon and replan" })).toBeVisible();
  expect(dialog.getByText("App access").query()).toBeNull();
  expect(dialog.getByText("Observe only").query()).toBeNull();
  expect(dialog.getByText("Ask each time").query()).toBeNull();
  expect(dialog.getByText("Revoke").query()).toBeNull();
  expect(document.querySelector("[data-computer-grant]")).toBeNull();
});

it("abandons and drafts a replan prompt in the composer without sending", async () => {
  using _language = englishLanguage();
  const target = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("panel-abandon"));
  act(() => useComposerDraftStore.getState().setPrompt(target, "Existing draft"));
  const controlComputerPanel = vi.fn(async () => {});
  const onClose = vi.fn();
  using _bridge = stubGlobal("coxDesktop", {
    getComputerPanel: vi.fn(async () => baseSnapshot({ threadId: "panel-abandon" })),
    controlComputerPanel,
  });
  await using _screen = await render(
    <ComputerPanel
      open
      threadId="panel-abandon"
      threadRef={target}
      onClose={onClose}
      onOpenSettings={() => {}}
    />,
  );
  await page.getByRole("button", { name: "Abandon and replan" }).click();
  await vi.waitFor(() =>
    expect(controlComputerPanel).toHaveBeenCalledWith("panel-abandon", { kind: "abandon" }),
  );
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  const prompt = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
  expect(prompt).toContain("Existing draft");
  expect(prompt).toContain("Replan the remaining work");
  expect(controlComputerPanel).toHaveBeenCalledTimes(1);
});
