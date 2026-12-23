import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  workflow: null as unknown,
  reorder: vi.fn<(input: unknown) => Promise<unknown>>(),
  commandCalls: 0,
}));

vi.mock(import("@t3tools/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadProjection: (() => state.projection) as never,
  useQuietThreadShellSelector: ((target: unknown, select: (shell: unknown) => unknown) =>
    select(
      target === null
        ? null
        : {
            title: "Release lead",
            lineage: {
              rootThreadId: ThreadId.make("thread:test"),
              parentThreadId: null,
              relationshipToParent: null,
            },
          },
    )) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    environment: { platform: { os: "linux" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => config) as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: unknown) =>
    command === threadEnvironment.reorderQueuedRun
      ? state.reorder
      : async () => {
          state.commandCalls += 1;
          return undefined;
        }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { act, fakeTimers, render as renderUi } from "../../../test/render";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";
import { threadEnvironment } from "../../state/threads";

function setup() {
  state.projection = null;
  state.workflow = null;
  state.reorder.mockReset().mockResolvedValue(undefined);
  state.commandCalls = 0;
}

function setupReorderQueue() {
  setup();
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "active-run" },
    canPromoteToSteer: true,
    queuedRuns: ["first", "second", "third"].map((name) => ({
      run: { id: `run:${name}`, userMessageId: `message:${name}` },
      text: name,
      attachments: [],
    })),
  };
}

it("reorders queued messages using actual delivery targets and disables boundary moves", async () => {
  setupReorderQueue();
  await using screen = await renderQueue();
  const moveUp = screen.getByRole("button", { name: "Move queued message up", exact: true });
  const moveDown = screen.getByRole("button", { name: "Move queued message down", exact: true });
  await expect.element(moveUp.nth(0)).toBeDisabled();
  await expect.element(moveDown.nth(2)).toBeDisabled();
  await moveUp.nth(1).click();
  expect(state.reorder).toHaveBeenLastCalledWith({
    environmentId: baseProps.environmentId,
    input: { threadId: baseProps.threadId, runId: "run:second", beforeRunId: "run:first" },
  });
  await moveDown.nth(0).click();
  expect(state.reorder).toHaveBeenLastCalledWith({
    environmentId: baseProps.environmentId,
    input: { threadId: baseProps.threadId, runId: "run:first", beforeRunId: "run:third" },
  });
  await moveDown.nth(1).click();
  expect(state.reorder).toHaveBeenLastCalledWith({
    environmentId: baseProps.environmentId,
    input: { threadId: baseProps.threadId, runId: "run:second", beforeRunId: null },
  });
});

it("locks queue actions while a reorder is pending and unlocks after failure", async () => {
  setupReorderQueue();
  let resolveReorder: (result: unknown) => void = () => undefined;
  state.reorder.mockReturnValue(
    new Promise((resolve) => {
      resolveReorder = resolve;
    }),
  );
  await using screen = await renderQueue();
  const moveUp = screen.getByRole("button", { name: "Move queued message up", exact: true });
  await moveUp.nth(1).click();
  await expect.element(moveUp.nth(1)).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Remove queued message", exact: true }).nth(0))
    .toBeDisabled();
  resolveReorder({ _tag: "Failure" });
  await expect.element(moveUp.nth(1)).toBeEnabled();
  expect(state.reorder).toHaveBeenCalledOnce();
});

const baseProps = {
  canOperateThread: true,
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("keeps queued edits available while a missing workspace blocks send now", async () => {
  setupReorderQueue();
  const onEditQueuedRun = vi.fn();
  await using screen = await renderQueue({ workspaceMissing: true, onEditQueuedRun });
  await expect.element(screen.getByText("first", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Send now" }).first())
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Edit queued message" }).first().click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "first" }),
  );
});

it("renders assistant citation chips and preserves the citation when editing", async () => {
  setup();
  const quotedText = "Cache the parsed config per worktree.";
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId: EnvironmentId.make("environment:test"),
    threadId: ThreadId.make("thread:test"),
    messageId: MessageId.make("message:assistant"),
    text: quotedText,
    start: 0,
    end: quotedText.length,
    prefix: "",
    suffix: "",
  });
  const quoteAndText = `${quote}\n\nWhy per worktree?`;
  const inlineImage = formatComposerContextReference({
    kind: "image",
    contextId: toComposerContextId("header"),
    label: "header.png",
  });
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:quote-only", userMessageId: "message:quote-only" },
        text: quote,
        attachments: [],
      },
      {
        run: { id: "run:quote-and-text", userMessageId: "message:quote-and-text" },
        text: quoteAndText,
        attachments: [],
      },
      {
        run: { id: "run:inline-image", userMessageId: "message:inline-image" },
        text: `Make the header look like ${inlineImage} and keep the logo.`,
        attachments: [{ type: "image", id: "attachment:header", name: "header.png" }],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ onEditQueuedRun });

  const chips = page.getByRole("button", {
    name: /^Quoted assistant text: Cache the parsed config per worktree\./,
  });
  await expect.element(chips.nth(0)).toBeVisible();
  await expect.element(chips.nth(1)).toBeVisible();
  await expect.element(page.getByText(/Why per worktree\?/)).toBeVisible();
  await chips.nth(0).click();
  const source = page.getByRole("link", { name: "Go to source" });
  await expect.element(source).toBeVisible();
  expect(source.element().getAttribute("href")).toContain("#assistant-citation=");
  await userEvent.keyboard("{Escape}");
  await expect
    .element(
      page.getByText("Make the header look like header.png and keep the logo.", { exact: true }),
    )
    .toBeVisible();

  await page.getByRole("button", { name: "Edit queued message", exact: true }).nth(1).click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: quoteAndText }),
  );
});

it("shows who sent a queued message and folds automation and agent prompts", async () => {
  setup();
  const message = (id: string, fields: Record<string, unknown>) => ({
    id,
    role: "user",
    createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
    ...fields,
  });
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      [
        "run:automation",
        "GitHub labeled a pull request.\nFollow the runbook.",
        {
          createdBy: "agent",
          scheduledTaskId: "task:webhook",
        },
      ],
      [
        "run:agent",
        "Review finished.",
        {
          createdBy: "agent",
          creationSource: "provider",
          senderThreadId: "thread:lead",
        },
      ],
      [
        "run:server",
        "Continue where you left off.",
        {
          createdBy: "agent",
          creationSource: "server",
        },
      ],
    ].map(([runId, text, fields]) => ({
      run: { id: runId, userMessageId: `${runId}:message` },
      text,
      attachments: [],
      message: message(`${runId}:message`, { text, ...(fields as object) }),
    })),
  };
  const onOpenThread = vi.fn();
  await using _screen = await renderQueue({ onOpenThread });

  const automation = page.getByRole("button", { name: /PR dispatcher/ });
  await expect.element(automation).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText(/Follow the runbook/)).not.toBeInTheDocument();
  await automation.click();
  await expect.element(page.getByText(/Follow the runbook/)).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open automation" })).toBeInTheDocument();

  await expect.element(page.getByRole("button", { name: /Release lead/ })).toBeVisible();
  await page.getByRole("button", { name: "Open thread" }).click({ force: true });
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("thread:lead");

  await expect.element(page.getByText("Sent by Cox")).toBeVisible();
  await expect.element(page.getByText("Continue where you left off.")).toBeVisible();
});

it("stays inside the timeline scroller instead of growing the chat column", async () => {
  setup();
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Later",
        attachments: [],
      },
    ],
  };
  // Mirrors ChatView: a scrollable column, a positioned wrapper, then a non-positioned scroller.
  await using screen = await renderUi(
    <div data-testid="column" style={{ height: 200, overflowY: "auto" }}>
      <div style={{ position: "relative", height: "100%" }}>
        <div style={{ height: "100%", overflowY: "auto" }}>
          <div style={{ height: 1000 }} />
          <QueuedRunsControl {...baseProps} />
        </div>
      </div>
    </div>,
  );
  await expect.element(page.getByText("Later", { exact: true })).toBeInTheDocument();
  const column = screen.getByTestId("column").element();
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("shows file names in queued message previews", async () => {
  setup();
  const fileLink = serializeComposerFileLink("src/components/ChatView.tsx");
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "active-run" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:file", userMessageId: "message:file" },
        text: `Review ${fileLink}`,
        attachments: [],
      },
    ],
  };
  await using screen = await renderQueue();
  await expect.element(screen.getByText("Review ChatView.tsx", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain(fileLink);
});

it("keeps the send shortcut without sending while editing the first queued message", async () => {
  setup();
  state.projection = { projection: { messages: [] } };
  const firstRunId = RunId.make("run:first");
  const secondRunId = RunId.make("run:second");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: firstRunId, userMessageId: "message:first" },
        text: "First follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
      {
        run: { id: secondRunId, userMessageId: "message:second" },
        text: "Second follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref, editingRunId: firstRunId });

  await expect.element(page.getByText("First follow up", { exact: true })).toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(true);
  expect(state.commandCalls).toBe(0);

  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} editingRunId={secondRunId} />);
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.commandCalls).toBe(1);
  const moveDown = page.getByRole("button", { name: "Move down" });
  await expect.element(moveDown).toBeEnabled();
  await screen.rerender(<QueuedRunsControl {...baseProps} canOperateThread={false} />);
  await expect.element(moveDown).not.toBeInTheDocument();
});

it("shares the hover tooltip between Remove and Edit and keeps it when Edit is disabled", async () => {
  setup();
  const reason = "Answer the question to edit queued messages";
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Follow up",
        attachments: [],
      },
    ],
  };
  await using screen = await renderUi(
    <SharedTooltipProvider>
      <QueuedRunsControl {...baseProps} editBlockedReason={reason} />
    </SharedTooltipProvider>,
  );
  using _timers = fakeTimers();

  const editButton = screen.getByRole("button", { name: "Edit queued message", exact: true });
  const removeButton = screen.getByRole("button", { name: "Remove queued message", exact: true });
  expect(editButton.element()).toBeDisabled();

  await userEvent.hover(editButton.element().parentElement!);
  await act(() => vi.advanceTimersByTime(600));
  expect(page.getByText(reason).element()).toBeVisible();

  await userEvent.hover(removeButton);
  await act(() => vi.advanceTimersByTime(50));
  expect(page.getByText("Remove from queue").element()).toBeVisible();
  expect(page.getByText(reason).query()).toBeNull();

  await screen.rerender(
    <SharedTooltipProvider>
      <QueuedRunsControl {...baseProps} />
    </SharedTooltipProvider>,
  );
  await userEvent.hover(editButton);
  await act(() => vi.advanceTimersByTime(50));
  expect(page.getByText("Edit in the composer").element()).toBeVisible();
  expect(page.getByText("Remove from queue").query()).toBeNull();
});

it("lays out mixed Hebrew and English queued text from right to left", async () => {
  setup();
  state.projection = { projection: { messages: [] } };
  const text = "PR נפתח עם תיקון חשוב.";
  state.workflow = {
    activeRun: null,
    queuedRuns: [
      { run: { id: "run:queued", userMessageId: "message:queued" }, text, attachments: [] },
    ],
  };
  await using _screen = await renderQueue();
  const preview = page.getByText(text, { exact: true }).element();
  const textNode = preview.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 2);
  const openingWord = range.getBoundingClientRect();
  range.setStart(textNode, text.length - 1);
  range.setEnd(textNode, text.length);
  expect(range.getBoundingClientRect().right).toBeLessThan(openingWord.left);
});

it("shows model mentions in a queued message as chips", async () => {
  setup();
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: "run:mention", userMessageId: "message:mention" },
        text: "Compare with model:codex/gpt-6.1 next",
        attachments: [],
      },
    ],
  };
  await using _screen = await renderQueue();

  await expect
    .element(page.getByRole("button", { name: "Model GPT-6.1. Show details" }))
    .toBeVisible();
  await expect
    .element(page.getByText("model:codex/gpt-6.1", { exact: false }))
    .not.toBeInTheDocument();
});
