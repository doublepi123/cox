import type { OrchestrationV2NativeSideQuestionRecord } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./PanelLayoutControls";
import { NativeSideQuestionPanel } from "./NativeSideQuestionPanel";
import "~/index.css";

const records: readonly OrchestrationV2NativeSideQuestionRecord[] = [
  {
    id: "complete",
    leafId: null,
    question: "Summarize the rollout plan",
    answer:
      "## Recommended rollout\n\n1. **Stage** the change behind a flag.\n2. Verify the metrics.\n\n```ts\nconst ready = true;\n```",
    status: "complete",
    createdAt: 1,
    updatedAt: 2,
    inject: "Use the staged rollout and keep the rollback ready.",
    followUps: [
      {
        question: "What about rollback?",
        answer: "Keep the **rollback** ready until the metrics stay healthy.",
        status: "complete",
        createdAt: 3,
        updatedAt: 4,
      },
    ],
  },
  {
    id: "running",
    leafId: null,
    question: "Check the final diff",
    answer:
      "### Live review\n\nI found **two** items to check.\n\n```diff\n- old behavior\n+ new behavior\n```",
    status: "running",
    createdAt: 5,
    updatedAt: 6,
  },
];

function PanelHarness({
  ask = vi.fn(async () => true),
  cancel = vi.fn(async () => undefined),
  sendToMain = vi.fn(async () => true),
  close = vi.fn(),
  pollError = null,
  retry = vi.fn(),
  reserveTitlebarControls = true,
}: {
  readonly ask?: (question: string, recordId?: string) => Promise<boolean>;
  readonly cancel?: (recordId?: string) => Promise<void>;
  readonly sendToMain?: (text: string) => Promise<boolean>;
  readonly close?: () => void;
  readonly pollError?: string | null;
  readonly retry?: () => void;
  readonly reserveTitlebarControls?: boolean;
}) {
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>("complete");
  const [visibleRecords, setVisibleRecords] = useState<
    readonly OrchestrationV2NativeSideQuestionRecord[]
  >(records.slice(0, 1));
  return (
    <AppAtomRegistryProvider>
      <NativeSideQuestionPanel
        records={visibleRecords}
        selectedRecordId={selectedRecordId}
        busy={false}
        error={null}
        pollError={pollError}
        onSelect={setSelectedRecordId}
        onAsk={async (question, recordId) => {
          const started = await ask(question, recordId);
          if (started) setVisibleRecords(records);
          return started;
        }}
        onCancel={cancel}
        onRetry={retry}
        onSendToMain={sendToMain}
        onClose={close}
        reserveTitlebarControls={reserveTitlebarControls}
      />
    </AppAtomRegistryProvider>
  );
}

function panelContainer(width: number, height: number) {
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  container.style.margin = "0 auto";
  container.style.background = "var(--background)";
  container.style.overflow = "hidden";
  return container;
}

function expectSeparateHitBoxes(
  elements: readonly Element[],
  viewportWidth: number,
  viewportHeight: number,
) {
  const boxes = elements.map((element) => element.getBoundingClientRect());
  for (const box of boxes) {
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(viewportWidth);
    expect(box.bottom).toBeLessThanOrEqual(viewportHeight);
  }
  for (const [index, box] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      const overlaps =
        box.left < other.right &&
        other.left < box.right &&
        box.top < other.bottom &&
        other.top < box.bottom;
      expect(overlaps).toBe(false);
    }
  }
}

describe("Native side questions", () => {
  it("renders Markdown, history, streaming state and all actions", async () => {
    setLanguagePreference("en");
    await page.viewport(1100, 900);
    const ask = vi.fn(async () => true);
    const cancel = vi.fn(async () => undefined);
    const sendToMain = vi.fn(async () => true);
    const close = vi.fn();
    document.documentElement.classList.remove("dark");
    try {
      await using screen = await render(
        <PanelHarness ask={ask} cancel={cancel} sendToMain={sendToMain} close={close} />,
        {
          container: panelContainer(384, 860),
        },
      );
      await expect
        .element(screen.getByRole("complementary", { name: "Side questions" }))
        .toBeVisible();
      await expect.element(screen.getByText("Recommended rollout")).toBeVisible();
      await expect.element(screen.getByText("Stage", { exact: true })).toBeVisible();
      expect(screen.container.querySelector("pre")?.textContent).toContain("const ready = true;");
      await vi.waitFor(() => {
        expect(screen.container.querySelector(".chat-markdown-shiki")?.textContent).toContain(
          "const ready = true;",
        );
      });
      await screen.getByRole("button", { name: "Send to main task" }).click();
      expect(sendToMain).toHaveBeenCalledExactlyOnceWith(
        "Use the staged rollout and keep the rollback ready.",
      );
      await expect
        .element(screen.getByRole("status").filter({ hasText: "Sent to the main task." }))
        .toBeVisible();
      await screen.getByRole("textbox", { name: "Ask a follow-up" }).fill("Can we shorten this?");
      await screen.getByRole("button", { name: "Ask follow-up" }).click();
      expect(ask).toHaveBeenCalledExactlyOnceWith("Can we shorten this?", "complete");
      await screen.getByRole("button", { name: /Check the final diff/ }).click();
      await expect
        .element(screen.getByRole("button", { name: "Cancel", exact: true }))
        .toBeVisible();
      await expect.element(screen.getByText("Live review")).toBeVisible();
      expect(screen.container.querySelector("[data-streaming]")).not.toBeNull();
      expect(screen.container.querySelector("pre")?.textContent).toContain("new behavior");
      document.documentElement.classList.add("dark");
      await vi.waitFor(() => {
        expect(screen.container.querySelector(".chat-markdown-shiki")?.textContent).toContain(
          "new behavior",
        );
      });
      await screen.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(cancel).toHaveBeenCalledExactlyOnceWith("running");
      await screen.getByRole("button", { name: "Close side questions" }).click();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("keeps the Chinese panel inside a 390px mobile viewport", async () => {
    setLanguagePreference("zh");
    await page.viewport(390, 900);
    await using screen = await render(<PanelHarness />, {
      container: panelContainer(390, 860),
    });
    await expect.element(screen.getByRole("complementary", { name: "侧边提问" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "发送到主任务" })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "追问" })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  });

  it.each([
    { width: 1280, compact: false },
    { width: 641, compact: false },
    { width: 390, compact: true },
    { width: 320, compact: true },
  ])("keeps header controls separate at $width px", async ({ width, compact }) => {
    setLanguagePreference("zh");
    await page.viewport(width, 900);
    document.documentElement.classList.add("dark");
    try {
      const ask = vi.fn(async () => true);
      const close = vi.fn();
      const onToggleTerminal = vi.fn();
      const onToggleThreadPanel = vi.fn();
      const onToggleRightPanel = vi.fn();
      const container = panelContainer(width, 900);
      if (compact) container.setAttribute("data-compact-phone", "");
      await using screen = await render(
        <>
          <WorkspaceTitlebarControls
            showMaximizeControl={false}
            rightPanelOpen={false}
            animationsActive={false}
            maximized={false}
            onToggleMaximized={vi.fn()}
          >
            <PanelLayoutControls
              terminalAvailable
              terminalOpen={false}
              terminalShortcutLabel={null}
              threadPanelOpen={false}
              threadPanelPresentation="inline"
              threadPanelShortcutLabel={null}
              rightPanelAvailable
              rightPanelOpen={false}
              rightPanelShortcutLabel={null}
              onToggleTerminal={onToggleTerminal}
              onToggleThreadPanel={onToggleThreadPanel}
              onToggleRightPanel={onToggleRightPanel}
            />
          </WorkspaceTitlebarControls>
          <div className="flex h-full w-full justify-end">
            <PanelHarness ask={ask} close={close} reserveTitlebarControls />
          </div>
        </>,
        { container },
      );
      const aside = screen.getByRole("complementary", { name: "侧边提问" });
      await expect.element(aside).toBeVisible();
      const header = aside.element().firstElementChild;
      if (!(header instanceof HTMLElement)) {
        throw new Error("Expected a side question header element.");
      }
      const headerElement = header;
      const headerBadge = () => {
        const badge = headerElement.querySelector<HTMLElement>('[data-slot="badge"]');
        if (badge === null) throw new Error("Expected a side question header badge.");
        return badge;
      };
      const closeButton = screen.getByRole("button", { name: "关闭侧边提问", exact: true });
      const layoutButtons = compact
        ? [screen.getByRole("button", { name: "工具", exact: true }).element()]
        : [
            screen.getByRole("button", { name: "切换对话详情面板", exact: true }).element(),
            screen.getByRole("button", { name: "切换终端抽屉", exact: true }).element(),
            screen.getByRole("button", { name: "切换右侧面板", exact: true }).element(),
          ];
      expect(headerBadge().textContent).toContain("已完成");
      expectSeparateHitBoxes([headerBadge(), closeButton.element(), ...layoutButtons], width, 900);
      await screen.getByRole("textbox", { name: "追问" }).fill("Can we shorten this?");
      await screen.getByRole("button", { name: "发送追问" }).click();
      expect(ask).toHaveBeenCalledExactlyOnceWith("Can we shorten this?", "complete");
      await screen.getByRole("button", { name: /Check the final diff/ }).click();
      await expect.element(screen.getByRole("button", { name: "取消", exact: true })).toBeVisible();
      await vi.waitFor(() => {
        expect(headerBadge().textContent).toContain("运行中");
      });
      const runningBadge = headerBadge();
      expect(runningBadge.querySelector('[role="status"]')).not.toBeNull();
      expect(runningBadge.querySelector("svg")).not.toBeNull();
      expectSeparateHitBoxes([runningBadge, closeButton.element(), ...layoutButtons], width, 900);
      await closeButton.click();
      expect(close).toHaveBeenCalledOnce();
      if (compact) {
        await screen.getByRole("button", { name: "工具", exact: true }).click();
        for (const name of ["对话详情", "终端", "右侧面板"]) {
          const item = page.getByRole("menuitemcheckbox", { name, exact: true });
          await expect.element(item).toBeVisible();
          const box = item.element().getBoundingClientRect();
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(width);
        }
        await page.getByRole("menuitemcheckbox", { name: "对话详情", exact: true }).click();
        expect(onToggleThreadPanel).toHaveBeenCalledOnce();
      } else {
        for (const toggle of [
          { name: "切换对话详情面板", onToggle: onToggleThreadPanel },
          { name: "切换终端抽屉", onToggle: onToggleTerminal },
          { name: "切换右侧面板", onToggle: onToggleRightPanel },
        ]) {
          await screen.getByRole("button", { name: toggle.name, exact: true }).click();
          expect(toggle.onToggle).toHaveBeenCalledOnce();
        }
      }
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("offers retry after a terminal history polling error", async () => {
    setLanguagePreference("en");
    await page.viewport(1100, 900);
    const retry = vi.fn();
    await using screen = await render(
      <PanelHarness
        pollError="This thread has no live session for a side question."
        retry={retry}
      />,
      { container: panelContainer(384, 860) },
    );
    await expect
      .element(screen.getByText("This thread has no live session for a side question."))
      .toBeVisible();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(retry).toHaveBeenCalledOnce();
  });
});
