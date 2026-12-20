import type { OrchestrationV2NativeSideQuestionRecord } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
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
}: {
  readonly ask?: (question: string, recordId?: string) => Promise<boolean>;
  readonly cancel?: (recordId?: string) => Promise<void>;
  readonly sendToMain?: (text: string) => Promise<boolean>;
  readonly close?: () => void;
  readonly pollError?: string | null;
  readonly retry?: () => void;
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
