import { THOUGHT_PREVIEW_SOURCE_MAX_LENGTH } from "./TimelineWorkEntryRow.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { useTimelineFollow } from "./useTimelineFollow";
import { ScrollToEndButton } from "./TimelineOverlays";
import { flushSync } from "react-dom";
import { AudioPreview } from "../files/AudioPreview";
import { page, userEvent, cdp } from "vite-plus/test/browser";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
  type ServerProvider,
} from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  StrictMode,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  HTML_RENDER_SELECTION_SCRIPT,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";

import "~/index.css";

import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { setLanguagePreference } from "../../i18n";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { TimelineMinimap } from "./TimelineMinimap";
import { observeResize } from "~/lib/observeResize";
import { ChangedFilesCard } from "./ChangedFilesTree";
import { MessagesTimeline } from "./MessagesTimeline";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import { THOUGHT_PREVIEW_MAX_LENGTH } from "./TimelineWorkEntryRow.logic";
import { wordsHast } from "~/markdown/wordsHast";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { toastManager } from "../ui/toast";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import type { CitedHistory } from "./citationProcedure";
import type { TimelineNavigation } from "./timelineViewport";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found",
  data: null as unknown,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const audioAsset = vi.hoisted(() => ({ url: "", failed: false }));
const stubbedAsset = audioAsset;
vi.mock(import("~/assets/longLivedAssetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useLongLivedAssetUrl: (environmentId, resource) =>
      resource._tag === "attachment" && resource.attachmentId === "citation-preview"
        ? { _tag: "Success", url: stubbedAsset.url, expiresAt: Date.now() + 3_600_000 }
        : actual.useLongLivedAssetUrl(environmentId, resource),
  };
});
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      args[1] === null
        ? { _tag: "Loading" }
        : audioAsset.failed
          ? { _tag: "Failure", reason: "missing-file-access" }
          : audioAsset.url
            ? { _tag: "Success", url: audioAsset.url }
            : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      audioAsset.url
        ? args[1].map(() => audioAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

const previewAccess = vi.hoisted(() => ({ granted: false }));
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: ((...args) =>
      previewAccess.granted ||
      actual.isPreviewAvailableFor(...args)) as typeof actual.isPreviewAvailableFor,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readEnvironmentScope: ((...args) =>
      previewAccess.granted ||
      actual.readEnvironmentScope(...args)) as typeof actual.readEnvironmentScope,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function openThreadsAtLastUserMessage(): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, openThreadsAtLastUserMessage: true });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

describe("MessagesTimeline work rows", () => {
  it("keeps the expanded tool group usable when scroll height rounds one pixel up", async () => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
    if (!original?.get) throw new Error("Missing browser scrollHeight getter");
    const measure = original.get;
    Object.defineProperty(Element.prototype, "scrollHeight", {
      ...original,
      get(this: Element) {
        return Number(measure.call(this)) + (this.hasAttribute("data-tool-group-scroll") ? 1 : 0);
      },
    });
    using _restore = {
      [Symbol.dispose]: () => Object.defineProperty(Element.prototype, "scrollHeight", original),
    };
    await using screen = await renderTimeline(
      Array.from({ length: 13 }, (_, index) =>
        work(`tool-${index}`, {
          tone: "tool",
          itemType: "dynamic_tool",
          label: `Tool ${index}`,
          toolLifecycleStatus: "completed",
        }),
      ),
    );
    const toggle = await vi.waitFor(() => {
      const button = screen.container.querySelector<HTMLElement>(
        '[data-timeline-row-kind="work-toggle"] button',
      );
      expect(button).not.toBeNull();
      return page.elementLocator(button!);
    });
    await userEvent.click(toggle);
    await expect.element(screen.getByRole("region", { name: "Tool calls" })).toBeVisible();
    await expect
      .poll(() => screen.getByRole("region", { name: "Tool calls" }).element().clientHeight)
      .toBeGreaterThan(0);
    await userEvent.click(toggle);
    await expect
      .element(screen.getByRole("region", { name: "Tool calls" }))
      .not.toBeInTheDocument();
  });

  it("localizes an OMO memory warning while keeping the original diagnostic available", async () => {
    setup();
    setLanguagePreference("zh");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const title = "OMO automatic memory";
    const message = "Could not apply the supervisor env memory safety patch.";
    const projectedItem = v2Item("error", {
      title,
      status: "failed",
      failure: { class: "provider_error", message, retryable: false },
    });
    await using screen = await renderTimeline([
      work("memory-warning", { label: title, tone: "error", itemType: "error", projectedItem }),
    ]);
    await expect.element(screen.getByText("OMO 自动记忆异常")).toBeVisible();
    await expect.element(screen.getByText(message)).not.toBeVisible();
    await userEvent.click(screen.getByText("技术详情"));
    await expect.element(screen.getByText(message)).toBeVisible();
  });

  it("renders one localized expandable task list during active work", async () => {
    setup();
    setLanguagePreference("zh");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const item = v2Item("todo_list", {
      id: "task-list",
      status: "running",
      steps: [
        { id: "step-1", text: "Review user-authored content", status: "running" },
        { id: "step-2", text: "Run checks", status: "pending" },
      ],
    });
    await using screen = await renderTimeline(
      [
        work("task-list", {
          label: "Tasks 0/2 · Review user-authored content",
          runId: RunId.make("run-1"),
          tone: "info",
          itemType: "todo_list",
          toolLifecycleStatus: "inProgress",
          projectedItem: item,
        }),
      ],
      { isWorking: true, runningRunId: RunId.make("run-1") },
    );
    const label = "执行步骤 0/2 · Review user-authored content";
    await vi.waitFor(() => expect(screen.buttons(label)).toHaveLength(1));
    expect(screen.text().split("执行步骤 0/2")).toHaveLength(2);
    await click(screen.button(label));
    await expect.element(screen.getByText(/◉ Review user-authored content/)).toBeVisible();
    await expect.element(screen.getByText(/○ Run checks/)).toBeVisible();
    await act(() => setLanguagePreference("en"));
    await vi.waitFor(() =>
      expect(screen.buttons("Execution steps 0/2 · Review user-authored content")).toHaveLength(1),
    );
  });

  it("stays at the end when a shorter question reveals an unmeasured earlier reply", async () => {
    setup();
    const props = baseProps();
    const runId = RunId.make("active");
    const entries = [
      message("Run the checks.", {}, "earlier-prompt"),
      message("Previous result.\n\n".repeat(36), { role: "assistant" }, "earlier-reply"),
      message("Start another run.", { runId }, "prompt"),
      ...Array.from({ length: 12 }, (_, i) =>
        message(`Checking ${i}.`, { role: "assistant", runId }, `check-${i}`),
      ),
      work("question", {
        runId,
        label: "Input requested",
        itemType: "user_input_request",
        tone: "tool",
      }),
      message("Still working.", { role: "assistant", runId }, "last"),
    ];
    const initialInset = 500;
    const shrunkInset = 275;
    const timeline = (inset: number) => (
      <div style={{ height: 748, width: 900, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          timelineEntries={entries}
          isWorking
          runningRunId={runId}
          awaitingUser="input"
          contentInsetEndAdjustment={inset}
        />
      </div>
    );
    await using screen = await render(timeline(initialInset));
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distance = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Still working.");
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    const shortfalls: number[] = [];
    const settledScrollTop = viewport.scrollTop;
    const clampedScrollTop = settledScrollTop - (initialInset - shrunkInset);
    viewport.addEventListener("scroll", () => {
      const top = viewport.scrollTop;
      if (top !== settledScrollTop && top !== clampedScrollTop) shortfalls.push(distance());
    });

    await screen.rerender(timeline(shrunkInset));
    await vi.waitFor(() => {
      expect(viewport.textContent).toContain("Previous result.");
      expect(shortfalls.length).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    expect(Math.max(...shortfalls)).toBeLessThanOrEqual(1);
  });

  it("shows empty answers to a question in the row and its details", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("user_input_request", {
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            requestId: "question",
            questions: [
              {
                id: "target",
                header: "Target",
                question: "Which target?",
                options: [{ label: "Submit empty value", description: "", value: "" }],
              },
              {
                id: "extras",
                header: "Extras",
                question: "Which extras?",
                options: [],
                multiSelect: true,
              },
            ],
            questionAnswer: {
              requestId: "question",
              answers: { target: "", extras: [] },
              attachmentsByQuestionId: {},
              questionTextById: { target: "Which target?", extras: "Which extras?" },
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const row = screen.button(/Which target\?/);
    expect(row.textContent).toContain("Submit empty value · None selected");
    await click(row);
    await vi.waitFor(() => expect(screen.text()).toContain("Which extras?None selected"));
  });
  it("opens at the last user message and lets go of the end when the reply overflows", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const onIsAtEndChange = vi.fn();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={onIsAtEndChange}
        timelineEntries={[
          message("Earlier question.", {}, "question-0"),
          message("Earlier answer.\n\n".repeat(40), { role: "assistant" }, "answer-0"),
          message("Latest question.", {}, "question-1"),
          message("Latest answer.\n\n".repeat(80), { role: "assistant" }, "answer-1"),
        ]}
      />,
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const question = page.getByText("Latest question.").element();
      const offset = question.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(80);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(1);
      expect(onIsAtEndChange).toHaveBeenLastCalledWith(false);
    });
    expect(screen.text()).toContain("Latest answer.");
  });

  it("keeps a turn the reader expanded open when the next run starts", async () => {
    const readRunId = RunId.make("read-run");
    const nextRunId = RunId.make("next-run");
    const settled = { startedAt: CREATED_AT, completedAt: CREATED_AT };
    const entries = [
      message("Check the services", { runId: readRunId }, "prompt"),
      message("Interim findings", { role: "assistant", runId: readRunId }, "interim"),
      work("work-step", { runId: readRunId, label: "Ran check", tone: "tool" }),
      work("work-test", { runId: readRunId, label: "Ran tests", tone: "tool" }),
      message("Done", { role: "assistant", runId: readRunId }, "final"),
    ];
    const props = {
      ...baseProps(),
      latestRun: { runId: readRunId, status: "completed" as const, ...settled },
    };
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    await click(screen.button(/^Worked for/));
    expect(screen.text()).toContain("Interim findings");

    await screen.rerender(
      <MessagesTimeline
        {...props}
        isWorking
        runningRunId={nextRunId}
        latestRun={{
          runId: nextRunId,
          status: "running",
          startedAt: CREATED_AT,
          completedAt: null,
        }}
        timelineEntries={[...entries, message("Follow-up", { runId: nextRunId }, "follow-up")]}
      />,
    );

    expect(screen.text()).toContain("Follow-up");
    expect(screen.text()).toContain("Interim findings");
  });

  it("pins the live end immediately when the timeline narrows or shrinks during a turn", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const wrappedParagraph =
      "Narrowing the chat column during an active turn rewraps every mounted paragraph onto more lines and pushes the latest output below the viewport unless end pinning snaps instead of smooth scrolling. ".repeat(
        8,
      );
    const reply = (id: string) =>
      message(`${wrappedParagraph}\n\n${wrappedParagraph}`, { role: "assistant", runId }, id);
    const entries = [
      ...Array.from({ length: 6 }, (_, index) =>
        message(`Earlier context ${index}: ${wrappedParagraph}`, {}, `context-${index}`),
      ),
      reply("progress"),
    ];
    // The app shell subscribes to the shared resize observer before any list mounts, so it is
    // notified before Legend measures the resized viewport and rewrapped rows.
    const shell = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => shell.remove());
    onTestFinished(observeResize(shell, () => {}));
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    using scrollTo = vi.spyOn(viewport, "scrollTo");
    // LegendList 3.3.5 may follow a resize pin with its own queued scroll to the same end.
    const pinnedEnd = (behavior: ScrollBehavior) =>
      vi.waitFor(() => {
        if (behavior === "smooth") {
          expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior }));
        }
        expect(distanceFromEnd()).toBeLessThan(2);
      });

    // Read after Legend's resize observers and their microtasks, before the frame paints.
    const distanceAfterResize = (change: () => void) =>
      new Promise<number>((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve(distanceFromEnd());
        });
        observer.observe(viewport);
        change();
      });

    // Start a smooth streaming pin, then narrow the viewport while it is running.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={[...entries, reply("first")]} />,
    );
    await vi.waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" })),
    );
    expect(
      await distanceAfterResize(() => {
        container.style.width = "380px";
      }),
    ).toBeLessThan(2);
    await pinnedEnd("instant");

    // Normal streaming growth with a steady viewport still scrolls smoothly.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[...entries, reply("first"), reply("second")]}
      />,
    );
    await pinnedEnd("smooth");

    // Shrinking height (terminal drawer) pins immediately, including concurrent row growth
    // and while scrollToOffset temporarily clears Legend's isFollowingEnd.
    const newestRow = viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
    const lastRow = newestRow[newestRow.length - 1]!;
    expect(
      await distanceAfterResize(() => {
        lastRow.style.paddingBottom = "180px";
        container.style.height = "300px";
      }),
    ).toBeLessThan(2);
    expect(
      await distanceAfterResize(() => {
        void props.listRef.current!.scrollToOffset({
          offset: viewport.scrollHeight - viewport.clientHeight,
          animated: false,
        });
        container.style.width = "320px";
      }),
    ).toBeLessThan(2);

    // A reader scrolled up in history is never pulled back to the end on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(viewport.scrollTop).toBe(0));
    scrollTo.mockClear();
    expect(
      await distanceAfterResize(() => {
        container.style.width = "640px";
      }),
    ).toBeGreaterThan(500);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("opens each thread named in a grouped notice without toggling the row", async () => {
    setup();
    const onOpenThread = vi.fn();
    const summary = "2 delegated tasks finished: Review, Verify";
    await using screen = await renderTimeline(
      [
        work("finished", {
          label: summary,
          tone: "info",
          itemType: "notification",
          projectedItem: v2Item("notification", {
            source: { kind: "delegated_task", taskIds: ["a", "b"] },
            outcome: "completed",
            summary,
            threads: [
              { threadId: "one", title: "Review" },
              { threadId: "two", title: "Verify" },
            ],
          }),
        }),
      ],
      { onOpenThread },
    );
    await click(screen.button("Open thread for Verify"));
    await click(screen.button("Open thread for Review"));
    expect(onOpenThread.mock.calls).toEqual([["two"], ["one"]]);
    expect(screen.container.querySelector('[aria-expanded="true"]')).toBeNull();
  });

  it("keeps a long command notification's status visible past its truncated command", async () => {
    setup();
    const summary = `Command "${"pnpm --filter @t3tools/web exec vp test run ".repeat(6)}" failed (exit 1)`;
    await using screen = await renderTimeline([
      work("command-notice", {
        label: summary,
        tone: "info",
        itemType: "notification",
        projectedItem: v2Item("notification", {
          id: "command-notice",
          source: { kind: "command" },
          outcome: "failed",
          summary,
        }),
      }),
    ]);
    await vi.waitFor(() => {
      const suffix = Array.from(screen.container.querySelectorAll("span")).find(
        (span) => span.textContent === '" failed (exit 1)',
      );
      expect(suffix).toBeDefined();
      expect(suffix!.className).toContain("shrink-0");
    });
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title: "Simplify delivery",
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress"),
        task("continued", "completed", "Final implementation report"),
        task(
          "follow-up",
          "completed",
          "## Follow-up\n**Result:** `#` starts a comment in <Config>",
        ),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      if (source === "delegated") {
        expect(screen.text()).toContain("Final implementation report");
        // A result is Markdown: the row shows its text, and text that is not syntax stays.
        expect(screen.text()).toContain("Follow-up Result: # starts a comment in <Config>");
        expect(screen.text()).not.toContain("Old interrupted progress");
        await click(screen.buttons("Open Simplify delivery")[0]!);
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId);
      } else if (source === "legacy") {
        expect(screen.text()).toContain("Old interrupted progress");
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Old interrupted progress");
      }
    },
  );

  it("resolves a remote subagent tooltip against its child environment and drops the remote driver label when disconnected", async () => {
    const now = DateTime.makeUnsafe(CREATED_AT);
    const parentThreadId = ThreadId.make("thread-1");
    const remoteEnvId = EnvironmentId.make("environment-remote");
    const offlineEnvId = EnvironmentId.make("environment-offline");
    const remoteThreadId = ThreadId.make("remote-child");
    const parentProjectId = ProjectId.make("project-parent");
    const remoteProjectId = ProjectId.make("project-remote");
    const instanceId = ProviderInstanceId.make("codex-work");
    const provider = (
      id: ProviderInstanceId,
      driver: ProviderDriverKind,
      displayName: string,
      modelName: string,
    ): ServerProvider => ({
      instanceId: id,
      driver,
      displayName,
      status: "ready",
      enabled: true,
      installed: true,
      version: null,
      auth: { status: "authenticated" },
      checkedAt: CREATED_AT,
      models: [{ slug: "gpt-5.4", name: modelName, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    });

    const providersByEnv = new Map<EnvironmentId, Atom.Atom<ReadonlyArray<ServerProvider>>>([
      [
        ENVIRONMENT_ID,
        Atom.make([
          provider(
            instanceId,
            ProviderDriverKind.make("claudeAgent"),
            "Parent Stub",
            "Wrong Model",
          ),
        ]),
      ],
      [
        remoteEnvId,
        Atom.make([
          provider(
            ProviderInstanceId.make("codex"),
            ProviderDriverKind.make("codex"),
            "Codex",
            "GPT-5.4",
          ),
          provider(instanceId, ProviderDriverKind.make("codex"), "Work Codex", "GPT-5.4"),
        ]),
      ],
    ]);
    const missing = Atom.make(null);
    using _providers = vi
      .spyOn(serverEnvironment, "providersValueAtom")
      .mockImplementation((envId) => (providersByEnv.get(envId) ?? missing) as never);

    const shells = new Map([
      [
        `${ENVIRONMENT_ID}:${parentThreadId}`,
        Atom.make({
          source: {
            id: parentThreadId,
            projectId: parentProjectId,
            title: "Parent thread",
            branch: "main",
            worktreePath: "/workspace/parent",
          },
        }),
      ],
      [
        `${remoteEnvId}:${remoteThreadId}`,
        Atom.make({
          source: {
            id: remoteThreadId,
            projectId: remoteProjectId,
            title: "Verified remote checkout",
            branch: "feat/remote-branch",
            worktreePath: "/workspace/remote-wt",
          },
        }),
      ],
    ]);
    using _threadShell = vi
      .spyOn(environmentThreadShells, "threadShellAtom")
      .mockImplementation(
        (ref) => (shells.get(`${ref.environmentId}:${ref.threadId}`) ?? missing) as never,
      );

    const remoteProject = Atom.make({
      id: remoteProjectId,
      title: "Remote Repo",
      workspaceRoot: "/workspace/remote",
    });
    using _project = vi
      .spyOn(environmentProjects, "projectAtom")
      .mockImplementation(
        (ref) =>
          (ref.environmentId === remoteEnvId && ref.projectId === remoteProjectId
            ? remoteProject
            : missing) as never,
      );

    const makeSubagent = (
      id: string,
      remoteChild: { environmentId: EnvironmentId; threadId: ThreadId; label: string },
      title = "Initial prompt title",
    ): OrchestrationV2Subagent => ({
      id: NodeId.make(id),
      threadId: parentThreadId,
      runId: null,
      parentNodeId: NodeId.make("parent-root"),
      origin: "app_owned",
      createdBy: "agent",
      driver: ProviderDriverKind.make("remote"),
      providerInstanceId: instanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "Audit remote checkout",
      title,
      model: "gpt-5.4",
      status: "completed",
      result: "Checked remote files",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      remoteChild,
    });
    using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
      Atom.make({
        projection: {
          subagents: [
            makeSubagent("remote-connected", {
              environmentId: remoteEnvId,
              threadId: remoteThreadId,
              label: "Remote host",
            }),
            makeSubagent(
              "remote-offline",
              {
                environmentId: offlineEnvId,
                threadId: ThreadId.make("offline-child"),
                label: "Offline host",
              },
              "Offline prompt title",
            ),
          ],
        },
      }) as never,
    );
    const makeItem = (subagentId: string, title: string) =>
      ({
        id: TurnItemId.make(subagentId),
        threadId: parentThreadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "subagent",
        subagentId: NodeId.make(subagentId),
        origin: "app_owned",
        driver: ProviderDriverKind.make("remote"),
        providerInstanceId: instanceId,
        childThreadId: null,
        prompt: "Audit remote checkout",
        result: "Checked remote files",
      }) as const;

    await using screen = await render(
      <div>
        <V2LifecycleRow
          environmentId={ENVIRONMENT_ID}
          item={makeItem("remote-connected", "Initial prompt title")}
          runs={[]}
          onOpenThread={() => {}}
        />
        <V2LifecycleRow
          environmentId={ENVIRONMENT_ID}
          item={makeItem("remote-offline", "Offline prompt title")}
          runs={[]}
          onOpenThread={() => {}}
        />
      </div>,
    );

    const openPopup = () =>
      document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]:not([data-ending-style])');
    const rows = [
      ...screen.container.querySelectorAll<HTMLElement>('[data-v2-item-type="subagent"]'),
    ];
    expect(rows).toHaveLength(2);
    await userEvent.hover(rows[0]!);
    await vi.waitFor(() => {
      const text = openPopup()?.textContent ?? "";
      expect(text).toContain("Initial prompt title");
      expect(text).toContain("GPT-5.4 · Work Codex");
      expect(text).toContain("Remote Repo");
      expect(text).toContain("feat/remote-branch");
      expect(text).not.toContain("Wrong Model");
    });

    await userEvent.hover(rows[1]!.querySelector<HTMLElement>("[dir]")!);
    await vi.waitFor(() => {
      const popup = openPopup();
      const text = popup?.textContent ?? "";
      expect(text).toContain("Offline prompt title");
      expect(text).not.toContain("Wrong Model");
      const iconSlot = popup?.querySelector(".grid > div")?.firstElementChild;
      expect(iconSlot?.matches("svg.lucide-bot")).toBe(true);
      expect(iconSlot?.textContent).toBe("");
    });
  });

  it("keeps a right-to-left created thread title's opening words", async () => {
    setup();
    const title = "مراجعة الترحيل إلى الإصدار الجديد";
    const now = DateTime.makeUnsafe("2026-04-01T00:00:00.000Z");
    await using screen = await render(
      <V2LifecycleRow
        environmentId={ENVIRONMENT_ID}
        resourceSummary
        item={
          {
            id: TurnItemId.make("created-rtl"),
            threadId: ThreadId.make("parent-rtl"),
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "thread_created",
            targetThreadId: ThreadId.make("created-rtl-child"),
            targetRunId: null,
            targetProviderInstanceId: ProviderInstanceId.make("codex"),
            targetModel: "gpt-5.4",
          } as const
        }
        runs={[]}
        onOpenThread={() => {}}
      />,
    );
    await expect.element(screen.getByText(title, { exact: true })).toHaveAttribute("dir", "rtl");
  });

  it("keeps expanded tool output outside the row's toggle button", async () => {
    setup();
    await using screen = await renderTimeline([
      work("tool-command", {
        label: "Ran command",
        tone: "tool",
        itemType: "command_execution",
        command: "npm test",
        detail: "TOOL_OUTPUT_MARKER",
      }),
    ]);
    const toggle = screen.button(/npm test/);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const output = [...document.querySelectorAll("pre")].find((pre) =>
      pre.textContent?.includes("TOOL_OUTPUT_MARKER"),
    );
    expect(output).toBeDefined();
    expect(output!.closest('[role="button"]')).toBeNull();
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).toContain(output);
  });
  it("opens a web search result in the thread's Browser when links open in Cox", async () => {
    setup();
    previewAccess.granted = true;
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, browserLinkTarget: "app" });
    onTestFinished(() => {
      previewAccess.granted = false;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    });
    await using screen = await renderTimeline([
      work("web-search", {
        label: "https://example.com/",
        tone: "tool",
        itemType: "web_search",
        projectedItem: v2Item("web_search", {
          id: "web-search",
          patterns: ["https://example.com/"],
          results: [{ url: "https://example.com/", title: "Example Domain" }],
        }),
      }),
    ]);
    await click(screen.button("Web search"));
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Example Domain",
    );
    expect(link).toBeDefined();
    // A _blank click the app leaves to the browser goes to Electron's popup handler, which
    // sends it to the system browser.
    let followedNatively = true;
    await act(async () => {
      followedNatively = link!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(followedNatively).toBe(false);
  });

  it("offers no empty details for a file search whose label already shows its pattern", async () => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const searchRow = (fields: Record<string, unknown>) => {
      const projectedItem = v2Item("file_search", {
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
        ...fields,
      });
      const [derived] = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [projectedItem],
        optimisticMessages: [],
      });
      if (derived?.kind !== "work") throw new Error("Expected a work-log entry");
      const { label, detail, tone, itemType, toolTitle, toolLifecycleStatus } = derived.entry;
      return [
        work("search", {
          label,
          detail,
          tone,
          itemType,
          toolTitle,
          toolLifecycleStatus,
          projectedItem,
        }),
      ];
    };
    // ACP searches put the pattern in the title, so with no results there is nothing to expand.
    for (const [label, fields] of [
      ["Searched FIXME", { title: "Searched FIXME", pattern: "FIXME" }],
      ["Searched TODO", { status: "interrupted", title: "Searched TODO", pattern: "TODO" }],
    ] as const) {
      await using screen = await renderTimeline(searchRow(fields));
      await vi.waitFor(() => expect(screen.text()).toContain(label));
      const toggles = screen
        .buttons(new RegExp(label))
        .filter((button) => button.hasAttribute("aria-expanded"));
      expect(toggles, label).toHaveLength(0);
    }

    await using screen = await renderTimeline(
      searchRow({
        title: "Searched needle",
        pattern: "needle",
        results: [{ fileName: "src/a.ts", line: 3, preview: "const needle = 1;" }],
      }),
    );
    await click(screen.button(/Searched needle/));
    await vi.waitFor(() => expect(screen.text()).toContain("const needle = 1;"));
  });

  it("wraps fetched file reads and highlights more lines as they scroll into view", async () => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const path = "/repo/src/a/long/path/to/worker.ts";
    const firstLine = `    const workerName = "${"background worker ".repeat(6)}";`;
    const lines = [
      firstLine,
      "/* A multiline comment",
      ...Array.from({ length: 36 }, () => "    continue;"),
      "*/",
      "    continue;",
    ];
    const fields = {
      id: "read-source",
      runId: null,
      toolName: "read",
      input: { path },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [
        {
          type: "text",
          text: [
            `Read file ${path}, lines 2115-2154`,
            ...lines.map((text, index) => `${2115 + index}: ${text}`),
          ].join("\n"),
        },
      ],
    }) as { item: unknown };
    environmentQuery.error = "";
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    screen.container.style.width = "390px";
    const toggle = screen.button(/^Read .*worker\.ts/);
    await click(toggle);
    const output = await vi.waitFor(() => {
      const region = screen.container.querySelector<HTMLElement>('[aria-label="File contents"]');
      expect(region).not.toBeNull();
      return region!;
    });
    const codeLines = Array.from(output.querySelectorAll("code"));
    const [first, second] = codeLines;
    const last = codeLines.at(-1)!;
    expect(first?.textContent).toBe(firstLine);
    expect(first!.getBoundingClientRect().height).toBeGreaterThan(
      second!.getBoundingClientRect().height,
    );
    expect(output.scrollWidth).toBe(output.clientWidth);
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    expect(screen.text()).toContain("L2115-2154");
    expect(screen.text()).not.toContain("Read file ");

    await userEvent.hover(page.getByText("worker.ts", { exact: true }));
    await vi.waitFor(() => {
      const viewport = document.querySelector('[data-slot="tooltip-viewport"]');
      expect(viewport?.textContent).toBe(path);
      expect(viewport?.querySelectorAll(":scope > span > span")).toHaveLength(
        path.split("/").length,
      );
    });

    await vi.waitFor(() => expect(first?.querySelector("span")?.style.color).toBeTruthy());
    expect(last.querySelector("span")).toBeNull();
    await act(async () => {
      output.scrollTop = output.scrollHeight;
    });
    await vi.waitFor(() => expect(last.querySelector("span")?.style.color).toBeTruthy());
    expect(codeLines[37]?.querySelector("span")?.style.color).toBe(
      second?.querySelector("span")?.style.color,
    );
    expect(last.textContent).toBe(lines.at(-1));

    await click(output);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    expect(screen.container.contains(output)).toBe(false);
  });

  it("shows the absolute path once in an expanded missing-file error", async () => {
    setup();
    const relativePath = "opencode/missing.txt";
    const path = `/worktrees/feature/${relativePath}`;
    const fields = {
      id: "read-missing",
      runId: null,
      status: "failed",
      toolName: "read",
      input: { path: relativePath },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [{ type: "text", text: `File not found: ${relativePath}` }],
    }) as { item: unknown };
    environmentQuery.error = "";
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo", markdownCwd: "/worktrees/feature" },
    );
    const toggle = screen.button(/^Read .*missing\.txt/);
    await click(toggle);
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    await vi.waitFor(() => {
      expect(details?.textContent).toBe(`File not found: ${path}`);
    });
  });

  it.each([
    {
      provider: "Cursor SDK",
      path: "/repo/config.json",
      content: '{\n\n  "enabled": true\n}',
      output: { content: '{\n\n  "enabled": true\n}', totalLines: 4, fileSize: 22 },
    },
    {
      provider: "Grok ACP",
      path: "/repo/README.md",
      content: "# todo_list",
      // From the archived Grok 1.0.41 todo_list recording, with the workspace path resolved.
      output: {
        type: "ReadFile",
        FileContent: {
          content: "1→# todo_list\n",
          content_concise: "1→# todo_list\n",
          absolute_path: "/repo/README.md",
          offset: null,
          raw_output: "# todo_list\n",
          total_lines: 2,
        },
      },
    },
  ])(
    "opens a whole-file $provider read without a gutter or range",
    async ({ path, content, output }) => {
      setup();
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
      onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
      await using screen = await renderTimeline(
        deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: [
            v2Item("dynamic_tool", {
              id: "read-config",
              runId: null,
              toolName: "Read",
              input: { path },
              output,
              updatedAt: DateTime.makeUnsafe(CREATED_AT),
            }),
          ],
          optimisticMessages: [],
        }),
        { workspaceRoot: "/repo" },
      );
      const toggle = screen.button(/^Read /);
      await click(toggle);
      const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      const region = details?.querySelector('[aria-label="File contents"]');
      const lines = Array.from(region?.querySelectorAll("code") ?? []);
      expect(lines.map((line) => line.textContent)).toEqual(content.split("\n"));
      for (const line of lines) {
        expect(line.getBoundingClientRect().height).toBeGreaterThan(0);
      }
      expect(region?.querySelector('[aria-hidden="true"]')).toBeNull();
      expect(details?.textContent).not.toMatch(/L\d+-\d+/);
    },
  );
});

describe("MessagesTimeline messages", () => {
  function assistantReply(text: string, driver = "omo", streaming = false) {
    return deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        v2Item("assistant_message", {
          messageId: MessageId.make("reply"),
          nativeItemRef: { driver, nativeId: "reply", strength: "strong" },
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
          text,
          streaming,
          status: streaming ? "running" : "completed",
        }),
      ],
      optimisticMessages: [],
    });
  }

  it("puts the OMO progress first, folds the request and copies the original handoff", async () => {
    setup();
    const size = { width: window.innerWidth, height: window.innerHeight };
    onTestFinished(() => page.viewport(size.width, size.height));
    await page.viewport(1024, 768);
    setLanguagePreference("zh");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const text = [
      "Ask: 给开发环境设计一个反向代理 - wanted: 提供可落地的工程设计。",
      "For you: **7/7 已完成**，全部 3 项验收标准 PASS。见[设计笔记](https://example.com/notes)。",
      "Now: 无剩余任务",
      "Next: 无剩余任务",
      "",
      "## 完整方案",
      "",
      "保留原有路由。",
    ].join("\n");
    await using screen = await renderTimeline(assistantReply(text));
    const progress = screen.getByRole("region", { name: "任务进展" });
    await expect.element(progress.getByText("7/7 已完成")).toBeVisible();
    await expect.element(progress.getByRole("link", { name: "设计笔记" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "完整方案" })).toBeVisible();
    expect(progress.element().textContent).not.toContain("完整方案");
    expect(screen.text().split("无剩余任务")).toHaveLength(2);
    expect(progress.element().textContent).not.toContain("给开发环境设计一个反向代理");
    await userEvent.click(screen.getByRole("button", { name: "任务详情" }));
    await expect.element(screen.getByText("给开发环境设计一个反向代理")).toBeVisible();
    await expect.element(screen.getByText("提供可落地的工程设计。")).toBeVisible();
    await act(() => setLanguagePreference("en"));
    await expect.element(screen.getByText("Original request")).toBeVisible();
    await expect.element(screen.getByText("Goal")).toBeVisible();
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click(screen.button("Copy message"));
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(text));
  });

  it("wraps an inline OMO Task update and separates the current and next actions", async () => {
    setup();
    const task = `Review ${"long-path-".repeat(12)}`;
    const text = `**Task:** ${task} — **For you**：Tests passed. Now: Checking logs Next: Publish`;
    await using screen = await renderTimeline(assistantReply(text));
    screen.container.style.width = "320px";
    const progress = screen.getByRole("region", { name: "Task progress" });
    await expect.element(progress.getByText("Tests passed.")).toBeVisible();
    await expect.element(progress.getByText("Checking logs")).toBeVisible();
    await expect.element(progress.getByText("Publish")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Task details" }));
    await expect.element(progress.getByText(task)).toBeVisible();
    const card = progress.element();
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    expect(card.clientWidth).toBeLessThanOrEqual(320);
  });

  it("shows embedded OMO handoff between prose", async () => {
    setup();
    const size = { width: window.innerWidth, height: window.innerHeight };
    onTestFinished(() => page.viewport(size.width, size.height));
    await page.viewport(900, 700);
    setLanguagePreference("zh");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const after = "完成后会重新运行验证并汇报结果。";
    const text = [
      "ULTRAWORK MODE ENABLED!",
      "",
      "本次任务先确认本机 `Cox` 的路径与 `main` 分支，再检查登录状态，避免改动其他项目。",
      "",
      "Ask: 安装插件 - wanted: 为本机 `Cox` 安装插件。",
      "For you: 0/7 已完成；已确认 `main`。",
      "Now: verify-cox: 核实路径 — 避免误差",
      "Next: verify-auth: 检查登录 — 确认可用",
      "",
      after,
    ].join("\n");
    await using screen = await renderTimeline(assistantReply(text));
    const progress = screen.getByRole("region", { name: "任务进展" });
    await expect.element(progress).toBeVisible();
    const card = progress.element();
    const intro = screen.getByText(/本次任务先确认本机/).element();
    await expect.element(screen.getByText("ULTRAWORK MODE ENABLED!")).toBeVisible();
    await expect.element(screen.getByText(after)).toBeVisible();
    expect([...intro.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      "Cox",
      "main",
    ]);
    expect(screen.text()).toMatch(
      /ULTRAWORK MODE ENABLED![\s\S]*本次任务先确认本机[\s\S]*任务进展[\s\S]*完成后/,
    );
    for (const label of ["Ask:", "wanted:", "For you:", "Now:", "Next:"])
      expect(screen.text()).not.toContain(label);
    for (const hidden of ["ULTRAWORK", "本次任务先确认本机", after, "原始需求", "目标", "安装插件"])
      expect(card.textContent).not.toContain(hidden);
    for (const visible of [
      "任务进展",
      "当前",
      "下一步",
      "verify-cox: 核实路径 — 避免误差",
      "verify-auth: 检查登录 — 确认可用",
    ])
      await expect.element(progress.getByText(visible, { exact: true })).toBeVisible();
    await expect.element(progress.getByText(/0\/7 已完成/)).toBeVisible();
    await userEvent.click(progress.getByRole("button", { name: "任务详情" }));
    for (const visible of ["原始需求", "目标", "安装插件"])
      await expect.element(progress.getByText(visible, { exact: true })).toBeVisible();
    await expect.element(progress.getByText(/为本机/)).toBeVisible();
    expect(card.textContent).toContain("为本机 Cox 安装插件。");
    expect([...card.querySelectorAll("code")].map((code) => code.textContent)).toEqual(
      expect.arrayContaining(["Cox", "main"]),
    );
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click(screen.button("复制消息"));
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(text));
  });

  it("fits OMO handoff at 320px", async () => {
    setup();
    const long = "verify-".repeat(16);
    const text = [
      "确认本机 `Cox` 的路径。",
      "",
      "Ask: 安装插件 - wanted: 为本机 `Cox` 安装插件。",
      "For you: 0/7 已完成；已确认 `main`。",
      `Now: ${long}`,
      "Next: verify-auth: 检查登录 — 确认可用",
    ].join("\n");
    await using screen = await renderTimeline(assistantReply(text));
    screen.container.style.width = "320px";
    const progress = screen.getByRole("region", { name: "Task progress" });
    await expect.element(progress.getByText(/0\/7 已完成/)).toBeVisible();
    await expect.element(progress.getByText(long)).toBeVisible();
    const card = progress.element();
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    expect(card.clientWidth).toBeLessThanOrEqual(320);
  });

  it.each([
    ["omo", false, "Ask: Is this ready? Now: checking Next: publish"],
    ["omo", false, "```text\nAsk: example For you: tests Now: ready Next: publish\n```"],
    ["omo", false, "说明：\n\n```text\nAsk: example For you: tests Now: ready Next: publish\n```"],
    ["omo", true, "Ask: draft For you: tests Now: ready Next: publish"],
    ["omp", false, "Task: example For you: tests Now: ready Next: publish"],
  ] as const)(
    "keeps ordinary Markdown for %s streaming=%s (#%#)",
    async (driver, streaming, text) => {
      setup();
      await using screen = await renderTimeline(assistantReply(text, driver, streaming));
      await expect.element(screen.getByText(/Next: publish/)).toBeVisible();
      await expect
        .element(screen.getByRole("region", { name: "Task progress" }))
        .not.toBeInTheDocument();
    },
  );

  it("keeps the report and sign-off visible when OMP cleanup settles and on reopen", async () => {
    setup();
    const runId = RunId.make("run-1");
    const assistant = { role: "assistant", runId } as const;
    const progress = "Checking the remaining repositories.";
    const signoff = "Cleanup complete. See the report above.";
    const entries = [
      message("Review the repositories", { runId }),
      message(progress, assistant, "progress"),
      work("review", { runId, tone: "tool", itemType: "command_execution", label: "Review" }),
      message(
        `## Review findings\n\n${"A stale cache blocks release. ".repeat(18)}`,
        assistant,
        "report",
      ),
      work("todo", {
        runId,
        tone: "tool",
        itemType: "dynamic_tool",
        label: "Update tasks",
        projectedItem: v2Item("dynamic_tool", { toolName: "todo" }),
      }),
      work("cleanup", { runId, tone: "tool", itemType: "command_execution", label: "Cleanup" }),
      message(signoff, assistant, "done"),
    ];
    const props = baseProps();
    await using screen = await renderTimeline(entries, {
      ...props,
      isWorking: true,
      runningRunId: runId,
    });
    await expect.element(screen.getByText(progress)).toBeVisible();
    const expectReport = async () => {
      await expect.element(screen.getByRole("heading", { name: "Review findings" })).toBeVisible();
      await expect.element(screen.getByText(signoff)).toBeVisible();
      await expect.element(screen.getByText(progress)).not.toBeInTheDocument();
      expect(screen.container.querySelector('[data-timeline-row-kind="work-toggle"]')).toBeNull();
    };
    await screen.rerender(<MessagesTimeline {...props} timelineEntries={entries} />);
    await expectReport();
    const reopened = baseProps();
    await screen.rerender(
      <MessagesTimeline key={reopened.routeThreadKey} {...reopened} timelineEntries={entries} />,
    );
    await expectReport();
  });

  it("wraps long history errors inside the chat lane without horizontal timeline overflow", async () => {
    setup();
    const props = baseProps();
    const longCursor =
      "eyJ2IjoxLCJzZXEiOjEwMDAyMDEwLCJzdCI6IjAwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwMDAwMSIsInNpIjoidHVybi1pdGVtOnByb3ZpZGVyOmV4YW1wbGU6bmF0aXZlLWl0ZW06cHJvdmlkZXItaW5zdGFuY2UlM0FleGFtcGxlJTNBMTIzNDU2NzgtMTIzNC0xMjM0LTEyMzQtMTIzNDU2Nzg5MDEyJTNBdHVybiUzQTg0JTNBam9iJTNBMTcyIiwicCI6Mn0";
    const error = `Remote environment endpoint http://127.0.0.1:3783/api/orchestration/threads/00000000-0000-4000-8000-000000000001/history?cursor=${longCursor}&deferWork=1&compactIds=1 timed out after 6000ms.`;
    await using screen = await renderElement(
      <div
        data-chat-canvas
        style={{ display: "flex", flexDirection: "column", height: 420, width: 920 }}
        className="[--chat-lane-inset-end:240px]"
      >
        <MessagesTimeline
          {...props}
          timelineEntries={[message("Latest turn")]}
          historyControls={{
            hasMoreHistory: true,
            loading: false,
            error,
            onLoadEarlier: () => {},
          }}
        />
      </div>,
    );

    const status = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(
        '.chat-content-lane > p[role="status"]',
      );
      expect(node).not.toBeNull();
      return node!;
    });
    const lane = status.closest<HTMLElement>(".chat-content-lane")!;
    const viewport = props.listRef.current!.getScrollableNode()!;

    await vi.waitFor(() => {
      expect(getComputedStyle(viewport).overflowX).toBe("hidden");
      expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
      expect(status.scrollWidth).toBeLessThanOrEqual(lane.clientWidth);
    });
  });

  it("keeps minimap marks apart in a thread with many user messages", async () => {
    setup();
    const entries = Array.from({ length: 400 }, (_, index) =>
      message(`Question ${index}`, {}, `user-${index}`),
    );
    await using screen = await renderTimeline(entries);
    const tops = () =>
      [...screen.container.querySelectorAll<HTMLElement>("[data-minimap-strip]")]
        .map((strip) => strip.getBoundingClientRect().top)
        .sort((a, b) => a - b);
    await vi.waitFor(() => expect(tops().length).toBeGreaterThan(1));
    const markTops = tops();
    const gaps = markTops.slice(1).map((top, index) => top - markTops[index]!);
    // A mark is 2px tall; closer than 4px apart and neighbours read as one bar.
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4);
  });

  it("keeps the minimap off the copy button when the chat lane is shifted left", async () => {
    setup();
    const pageSize = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 800);
    await using _pageSize = {
      [Symbol.asyncDispose]: () => page.viewport(pageSize.width, pageSize.height),
    };
    const props = baseProps();
    const entries = Array.from({ length: 6 }, (_, index) => [
      message(`Question ${index}`, {}, `user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `assistant-${index}`),
    ]).flat();
    // ChatCanvas at 1024px with the details card open: a 48px left gutter, not a centered one.
    await using screen = await renderElement(
      <div
        data-chat-canvas
        style={{ display: "flex", flexDirection: "column", height: 800, width: 1024 }}
        className="[--chat-lane-inset-end:276px]"
      >
        <MessagesTimeline {...props} timelineEntries={entries} />
      </div>,
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    const lane = screen.container.querySelector<HTMLElement>("[data-timeline-root]")!;
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-minimap-strip]")).not.toBeNull();
      const laneRect = lane.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      expect(laneRect.left - viewportRect.left).toBeLessThan(viewportRect.right - laneRect.right);
    });

    const jump = screen.buttons(/^Jump to message/)[0]!;
    await vi.waitFor(() =>
      expect(jump.getBoundingClientRect().right).toBeLessThanOrEqual(
        lane.getBoundingClientRect().left,
      ),
    );
  });

  it("moves the minimap off the chat lane when the lane shifts left without resizing", async () => {
    setup();
    const pageSize = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1600, 800);
    await using _pageSize = {
      [Symbol.asyncDispose]: () => page.viewport(pageSize.width, pageSize.height),
    };
    const props = baseProps();
    const entries = Array.from({ length: 6 }, (_, index) => [
      message(`Question ${index}`, {}, `user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <div
        data-chat-canvas
        style={{ display: "flex", flexDirection: "column", height: 800, width: 1600 }}
      >
        <MessagesTimeline {...props} timelineEntries={entries} />
      </div>,
    );
    const canvas = screen.container.querySelector<HTMLElement>("[data-chat-canvas]")!;
    const lane = screen.container.querySelector<HTMLElement>("[data-timeline-root]")!;
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-minimap-strip]")).not.toBeNull(),
    );
    const laneWidth = lane.getBoundingClientRect().width;

    // Opening the details card on a wide canvas moves the lane left at full width.
    canvas.style.setProperty("--chat-lane-inset-end", "740px");
    const jump = screen.buttons(/^Jump to message/)[0]!;
    await vi.waitFor(() => {
      expect(lane.getBoundingClientRect().width).toBe(laneWidth);
      expect(jump.getBoundingClientRect().right).toBeLessThanOrEqual(
        lane.getBoundingClientRect().left,
      );
    });
  });

  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("keeps the first and last message headings reachable from either end", async () => {
    setup();
    const props = baseProps();
    // Folded messages at both ends: their headings must not live inside the fold.
    const entries = Array.from({ length: 120 }, (_, index) =>
      index === 0
        ? message("First turn", { scheduledTaskId: TASK_ID }, "turn-0")
        : index === 119
          ? message(
              "Last turn",
              { createdBy: "agent", senderThreadId: ThreadId.make("thread-sender") },
              "turn-119",
            )
          : message(
              `Turn ${index}:\n\n${"x ".repeat(200)}`,
              { role: index % 2 === 0 ? "user" : "assistant" },
              `turn-${index}`,
            ),
    );
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    const headings = () => [...screen.container.querySelectorAll("h3")];
    const headingFor = (text: string) =>
      headings().find((heading) => heading.parentElement?.textContent?.includes(text));
    const viewport = props.listRef.current!.getScrollableNode()!;
    // A screen reader scrolls the heading it moves to into view.
    const expectHeadingInView = async (text: string, neighbour: string) => {
      await act(() => headingFor(text)!.scrollIntoView({ block: "start" }));
      await vi.waitFor(() => expect(screen.text()).toContain(neighbour));
      const row = headingFor(text)!.parentElement!.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      expect(row.top).toBeLessThan(view.bottom);
      expect(row.bottom).toBeGreaterThan(view.top);
    };

    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    expect(screen.text()).not.toContain("Turn 60:");
    // Wrapping follows DOM order, so the ends must also sit first and last.
    await vi.waitFor(() => {
      expect(headings()[0]).toBe(headingFor("First turn"));
      expect(headings().at(-1)).toBe(headingFor("Last turn"));
    });

    await expectHeadingInView("First turn", "Turn 1:");
    expect(headingFor("Last turn")).toBeDefined();
    await expectHeadingInView("Last turn", "Turn 118:");
  });

  it("keeps the visible sentence in a long message when the chat width changes", async () => {
    setup();
    const size = { width: window.innerWidth, height: window.innerHeight };
    onTestFinished(() => page.viewport(size.width, size.height));
    await page.viewport(1200, 1400);
    const props = { ...baseProps(), liveFollowEnabled: false };
    const paragraphs = Array.from(
      { length: 30 },
      (_, index) =>
        `Paragraph ${index + 1}. ${"A side panel should not move the sentence being read out of view. ".repeat(5)}`,
    );
    await using screen = await renderTimeline(
      [message(paragraphs.join("\n\n"), { role: "assistant" })],
      props,
    );
    screen.container.style.width = "900px";
    const viewport = props.listRef.current!.getScrollableNode()!;
    const target = page.getByText(paragraphs[15]!.trim(), { exact: true }).element();
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(1000);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await props.listRef.current!.scrollToOffset({
      offset:
        viewport.scrollTop +
        target.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top -
        24,
      animated: false,
    });
    viewport.dispatchEvent(new Event("scroll"));
    const before = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    expect(Math.abs(before - 24)).toBeLessThan(2);
    for (const width of [500, 900]) {
      screen.container.style.width = `${width}px`;
      await vi.waitFor(() => {
        const after = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        expect(Math.abs(after - before)).toBeLessThan(30);
      });
    }
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("opens a working parent thread at its end without landing short", async () => {
    setup();
    const props = baseProps();
    const parent = Array.from({ length: 30 }, (_, index) =>
      message(
        `Parent turn ${index}:\n\n${"x ".repeat(200)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `parent-${index}`,
      ),
    );
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        parentThreadLink={{ title: "Parent thread", open: () => {} }}
        timelineEntries={[message("Short child reply.", { role: "assistant" }, "child-0")]}
      />,
    );
    expect(screen.text()).toContain("Subagent of");
    const viewport = props.listRef.current!.getScrollableNode()!;
    const end = () => viewport.scrollHeight - viewport.clientHeight;
    const shortfalls: number[] = [];
    let frame: number;
    const sampleVisiblePosition = () => {
      const last = viewport.querySelector('[data-timeline-row-id="entry-parent-29"]');
      if (last?.checkVisibility({ opacityProperty: true })) {
        shortfalls.push(Math.round(end() - viewport.scrollTop));
      }
      frame = requestAnimationFrame(sampleVisiblePosition);
    };
    frame = requestAnimationFrame(sampleVisiblePosition);
    using _sample = { [Symbol.dispose]: () => cancelAnimationFrame(frame) };

    // A working parent's footer (queued turns, its subagents) is taller than the child's.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-parent`}
        timelineEntries={parent}
        footer={<div style={{ height: 300 }}>Waiting on 4 subagents</div>}
        isWorking
      />,
    );
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Parent turn 29:");
      expect(end() - viewport.scrollTop).toBeLessThanOrEqual(1);
      expect(shortfalls.length).toBeGreaterThan(0);
    });

    expect(shortfalls).toEqual(shortfalls.map(() => 0));
  });

  it("puts rows back in item order soon after a continuous scroll stops", async () => {
    setup();
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={Array.from({ length: 120 }, (_, index) =>
          message(
            `Turn ${index}:\n\n${"x ".repeat(200)}`,
            { role: index % 2 === 0 ? "user" : "assistant" },
            `turn-${index}`,
          ),
        )}
      />,
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    using _timers = fakeTimers();
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/Turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const viewport = props.listRef.current!.getScrollableNode()!;

    const scroll = async (by: number) => {
      for (let step = 0; step < 40; step++) {
        await act(() => {
          viewport.scrollTop += by;
          viewport.dispatchEvent(new Event("scroll"));
          vi.advanceTimersByTime(16);
        });
      }
      // Wrapping right after a scroll must still reach the first and last message.
      expect(turnsInDomOrder()[0]).toBe(0);
      expect(turnsInDomOrder().at(-1)).toBe(119);
    };

    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(300);
    });
    await scroll(300);
    expect(turnsInDomOrder().filter((turn) => turn > 0 && turn < 100).length).toBeGreaterThan(0);
    await scroll(-300);

    await act(() => vi.advanceTimersByTime(300));
    const turns = turnsInDomOrder();
    expect(turns).toEqual(turns.toSorted((a, b) => a - b));
  });

  it("dismisses the minimap preview card on Escape while keeping focus on the jump button", async () => {
    await using screen = await renderTimeline(
      [0, 1, 2].flatMap((i) => [
        message(`Question ${i}`, {}, `user-${i}`),
        message(`Answer ${i}`, { role: "assistant" }, `assistant-${i}`),
      ]),
    );
    const minimap = screen.getByTestId("timeline-minimap");
    const jumpButton = minimap.getByRole("button", { name: /^Jump to message:/ });
    await expect.element(jumpButton).toBeVisible();

    const escapes: Array<{ target: "pane" | "window"; defaultPrevented: boolean }> = [];
    const listeners = new AbortController();
    using _cleanup = { [Symbol.dispose]: () => listeners.abort() };
    const onEscape = (target: "pane" | "window") => (e: KeyboardEvent) => {
      if (e.key === "Escape") escapes.push({ target, defaultPrevented: e.defaultPrevented });
    };
    const opts = { signal: listeners.signal };
    minimap.element().parentElement!.addEventListener("keydown", onEscape("pane"), opts);
    window.addEventListener("keydown", onEscape("window"), opts);

    await act(() => {
      (jumpButton.element() as HTMLElement).focus();
    });
    await expect.element(jumpButton).toHaveFocus();
    const previewCard = screen.getByTestId("timeline-minimap-preview");
    await expect.element(previewCard).toBeVisible();
    expect(previewCard.element().textContent).toContain("Question 0");

    await userEvent.keyboard("{Escape}");
    await expect.element(previewCard).not.toBeInTheDocument();
    await expect.element(jumpButton).toHaveFocus();
    await vi.waitFor(() => expect(escapes).toEqual([]));

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() =>
      expect(escapes).toEqual([
        { target: "pane", defaultPrevented: false },
        { target: "window", defaultPrevented: false },
      ]),
    );
  });

  it("preserves XML-like tags and comparisons in user messages as text", async () => {
    const source = [
      'Without reading a file, do you have <global-agent-instructions scope="workspace">',
      'Before <nested data-value="a&b">inside</nested> after',
      "</global-agent-instructions> in your context?",
      "Comparison: 2 < 3 and 5 > 4.",
    ];
    await using screen = await renderTimeline([message(source.join("\n"))]);
    for (const line of source) expect(screen.text()).toContain(line);
    expect(screen.container.querySelector("global-agent-instructions, nested")).toBeNull();
  });

  it("shows the empty-thread hint only when the composer hero does not replace it", async () => {
    {
      await using screen = await renderTimeline([]);
      expect(screen.text()).toContain("Send a message to start the conversation.");
    }
    await using hero = await renderTimeline([], { hideEmptyPlaceholder: true });
    expect(hero.text()).not.toContain("Send a message to start the conversation.");
  });

  it.each([
    { role: "assistant" as const, action: "Copy message" },
    { role: "user" as const, action: "Copy message" },
  ])("keeps $role message actions visible while the pointer is on their tooltip", async (row) => {
    setup();
    const at = DateTime.makeUnsafe(CREATED_AT);
    const timelineEntries =
      row.role === "user"
        ? [message("A finished message.")]
        : deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems: [
              v2Item("assistant_message", {
                id: "tooltip-copy",
                messageId: MessageId.make("tooltip-copy"),
                text: "A finished message.",
                streaming: false,
                startedAt: at,
                completedAt: at,
                updatedAt: at,
              }),
            ],
            optimisticMessages: [],
          });
    await using screen = await renderElement(
      <SharedTooltipProvider>
        <MessagesTimeline {...baseProps()} timelineEntries={timelineEntries} />
      </SharedTooltipProvider>,
    );
    await userEvent.hover(page.getByText("A finished message.", { exact: true }));
    const button = await vi.waitFor(() => screen.button(row.action));
    const actions = button.closest<HTMLElement>(".transition-opacity")!;
    await expect.element(actions).toHaveStyle({ opacity: "1" });

    await userEvent.hover(button);
    await expect.element(button).toHaveAttribute("aria-describedby");
    const popup = await vi.waitFor(() => {
      const element = document.getElementById(button.getAttribute("aria-describedby")!);
      expect(element).not.toBeNull();
      // Before its opening transition starts, the popup has no animations either. Hovering it while
      // it scales makes Playwright scroll the page, which moves the button away and closes it.
      expect(element!.hasAttribute("data-starting-style")).toBe(false);
      expect(element!.getAnimations({ subtree: true })).toHaveLength(0);
      return element!;
    });
    await userEvent.hover(popup);
    await vi.waitFor(() => {
      expect(popup.matches(":hover")).toBe(true);
      expect(actions.getAnimations()).toHaveLength(0);
    });
    expect(button.getAttribute("aria-describedby")).toBe(popup.id);
    expect(getComputedStyle(actions).opacity).toBe("1");
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  it("keeps single tildes in user paths literal without changing double tildes or assistant text", async () => {
    const source =
      "Install the skill as ~/folder-a/skills/x, then follow the guide (~/folder-a/guide.md).";
    await using screen = await renderTimeline([
      message(source),
      message("Drop ~~the old plan~~", {}, "message-2"),
      message(source, { role: "assistant" }, "assistant-1"),
    ]);
    const [user, doubleTilde, assistant] = screen.container.querySelectorAll<HTMLElement>(
      "[data-timeline-row-kind=message]",
    );
    expect(user?.textContent).toContain(source);
    expect(user?.querySelector("del")).toBeNull();
    expect(doubleTilde?.querySelector("del")?.textContent).toBe("the old plan");
    expect(assistant?.querySelector("del")?.textContent).toBe(
      "/folder-a/skills/x, then follow the guide (",
    );
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__t3Xss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__t3Xss = 2</script>",
          '<img src="x" onerror="globalThis.__t3Xss = 3">',
          '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  // regression: a message sent in a thread opened at its tail was pinned to the top over blank space
  it("keeps a sent message at the end while earlier history is not loaded", async () => {
    setup();
    const tail = Array.from({ length: 12 }, (_, index) =>
      message(
        `Finding ${index}\n\n${"detail line\n\n".repeat(4)}`,
        { role: "assistant" },
        `tail-${index}`,
      ),
    );
    const sent = message("Can you also check the mobile build?", {}, "sent");
    const props = {
      ...baseProps(),
      historyControls: {
        hasMoreHistory: true,
        loading: false,
        error: null,
        onLoadEarlier: () => {},
      },
    };
    const timeline = (sending: Partial<TimelineProps>, entries: Entry[]) => (
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline {...props} {...sending} timelineEntries={entries} />
      </div>
    );
    await using screen = await renderElement(timeline({}, tail));
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(200);
      expect(distanceFromEnd()).toBeLessThan(2);
    });
    await screen.rerender(
      timeline({ isWorking: true, anchorMessageId: MessageId.make("sent") }, [...tail, sent]),
    );
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-sent"]');
      expect(row).not.toBeNull();
      const spaceUnderSent =
        viewport.getBoundingClientRect().bottom - row!.getBoundingClientRect().bottom;
      expect(spaceUnderSent + distanceFromEnd()).toBeLessThan(viewport.clientHeight / 2);
      expect(distanceFromEnd()).toBeLessThan(2);
    });
  });
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make(
      compileResolvedKeybindingsConfig([{ key: "ctrl+q", command: "chat.citeSelection" }]),
    ),
  };
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("cites and asks about preview text using the thread and tool item, without a DOM anchor", async () => {
    const html = injectHtmlRenderBootstrap("<html><body><span>Revenue</span></body></html>");
    stubbedAsset.url = `data:text/html,${encodeURIComponent(html + HTML_RENDER_SELECTION_SCRIPT)}`;
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onCiteAssistantText = vi.fn(() => true);
    const onAskAssistantTextInSideChat = vi.fn(() => true);
    await using screen = await renderTimeline(
      [
        {
          id: "html-item",
          kind: "html-render",
          createdAt: CREATED_AT,
          runId: null,
          htmlRender: { title: "Chart", height: 200, attachmentId: "citation-preview" },
        },
      ],
      {
        routeThreadKey: "environment-local:thread-preview",
        onCiteAssistantText,
        onAskAssistantTextInSideChat,
      },
    );
    const citation = {
      version: 1,
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-preview",
      messageId: "html-item",
      text: "Revenue",
      start: 0,
      end: 7,
      prefix: "",
      suffix: "",
    };
    const revenue = page.frameLocator(screen.getByTitle("Chart")).getByText("Revenue");
    await revenue.dblClick();
    await screen.getByRole("button", { name: "Cite selection in composer" }).click();
    expect(onCiteAssistantText).toHaveBeenCalledExactlyOnceWith(citation);
    await revenue.click();
    await revenue.dblClick();
    await screen.getByRole("button", { name: "Ask in side chat" }).click();
    expect(onAskAssistantTextInSideChat).toHaveBeenCalledExactlyOnceWith(citation);
  });

  it.each(["toolbar", "composer"])("cites the selected answer with %s focus", async (focus) => {
    const onCiteAssistantText = vi.fn(() => true);
    await using screen = await renderTimeline(
      [message("the cited answer", { role: "assistant" }, "cited")],
      { onCiteAssistantText },
    );
    const editor = document.createElement("textarea");
    screen.container.appendChild(editor);
    editor.focus();
    const answer = await vi.waitFor(() => {
      const source = screen.container.querySelector('[data-assistant-citation-source="cited"] p');
      if (!source) throw new Error("Answer is not visible");
      return source;
    });
    window.getSelection()?.selectAllChildren(answer);
    const button = await vi.waitFor(() => {
      const cite = document.querySelector<HTMLButtonElement>(
        '[data-assistant-cite-action="enabled"]',
      );
      if (!cite) throw new Error("Selection toolbar is not visible");
      return cite;
    });
    if (focus === "toolbar") button.focus();
    expect(document.activeElement).toBe(focus === "toolbar" ? button : editor);
    await userEvent.keyboard("{Control>}q{/Control}");
    expect(onCiteAssistantText).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "the cited answer", messageId: "cited" }),
      expect.anything(),
    );
    expect(window.getSelection()?.toString()).toBe("");
  });

  it("lands a citation present at mount under StrictMode", async () => {
    await using _screen = await renderElement(
      <StrictMode>
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("A question", {}, "question"),
            message("the cited answer", { role: "assistant" }, "cited"),
          ]}
          citationRequest={CITATION_REQUEST}
          citationHistory={{ _tag: "found" }}
        />
      </StrictMode>,
      // The test router mounts route content without StrictMode's effect replay.
      { router: false },
    );
    // StrictMode replays effect cleanups on mount; the activation must survive them.
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("keeps the citation highlight through an IME Escape", async () => {
    await using _screen = await renderTimeline(
      [
        message("A question", {}, "question"),
        message("the cited answer", { role: "assistant" }, "cited"),
      ],
      { citationRequest: CITATION_REQUEST, citationHistory: { _tag: "found" } },
    );
    const highlighted = () => document.querySelector("[data-citation-highlighted]");
    await vi.waitFor(() => expect(highlighted()).not.toBeNull());
    const pressEscape = (init: KeyboardEventInit, prevented = false) =>
      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Escape",
          ...init,
          bubbles: true,
          cancelable: true,
        });
        // The composer's editor prevents every plain Escape before it reaches the document.
        if (prevented) event.preventDefault();
        document.body.dispatchEvent(event);
      });

    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      await pressEscape(init);
      expect(highlighted()).not.toBeNull();
    }
    await pressEscape({ keyCode: 27 }, true);
    expect(highlighted()).toBeNull();
  });

  it("keeps the citation highlight when Escape closes Find in Thread", async () => {
    const props = baseProps();
    const entries = [
      message("A question", {}, "question"),
      message("the cited answer", { role: "assistant" }, "cited"),
    ];
    const renderWithFind = (findOpen: boolean) => (
      <>
        <div data-side-chat-pane="side">
          <div data-thread-find-bar />
        </div>
        {findOpen ? (
          <div data-thread-find-bar>
            <input type="search" aria-label="Find in thread" />
          </div>
        ) : null}
        <MessagesTimeline
          {...props}
          timelineEntries={entries}
          citationRequest={CITATION_REQUEST}
          citationHistory={{ _tag: "found" }}
        />
      </>
    );
    await using screen = await renderElement(renderWithFind(true));
    const highlighted = () => document.querySelector("[data-citation-highlighted]");
    await vi.waitFor(() => expect(highlighted()).not.toBeNull());

    const findInput = screen
      .getByRole("searchbox", { name: "Find in thread" })
      .element() as HTMLInputElement;
    findInput.focus();
    await userEvent.keyboard("{Escape}");
    expect(highlighted()).not.toBeNull();

    await screen.rerender(renderWithFind(false));
    await userEvent.keyboard("{Escape}");
    expect(highlighted()).toBeNull();
  });

  it("opens the superseded attempt that folds the cited response", async () => {
    const runId = RunId.make("run-steered");
    const attempt = (id: string, ordinal: number, status: "superseded" | "running") => ({
      id: RunAttemptId.make(id),
      runId,
      attemptOrdinal: ordinal,
      rootNodeId: `node-${id}` as never,
      status,
      completedAt: null,
    });
    const superseded = attempt("attempt-1", 1, "superseded");
    const active = attempt("attempt-2", 2, "running");
    const inAttempt = (entry: Entry, entryAttempt: typeof superseded): Entry => ({
      ...entry,
      attempt: entryAttempt,
    });
    await using _screen = await renderTimeline(
      [
        inAttempt(message("Build it", { runId }, "question"), superseded),
        inAttempt(message("the cited answer", { role: "assistant", runId }, "cited"), superseded),
        inAttempt(message("Change direction", { runId }, "steer"), active),
        inAttempt(message("Current response", { role: "assistant", runId }, "current"), active),
      ],
      {
        latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        citationRequest: CITATION_REQUEST,
        citationHistory: { _tag: "found" },
      },
    );
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("waits for cited history to load before giving up on a response outside the window", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const props = baseProps();
    const citationRequest = CITATION_REQUEST;
    const recent = message("A recent question", {}, "recent");
    const timeline = (entries: Entry[], citationHistory: CitedHistory) => (
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        citationRequest={citationRequest}
        citationHistory={citationHistory}
      />
    );
    await using screen = await renderElement(timeline([recent], { _tag: "loading" }));
    await expect.element(screen.getByText("A recent question")).toBeVisible();

    await screen.rerender(
      timeline([message("the cited answer", { role: "assistant" }, "cited"), recent], {
        _tag: "found",
      }),
    );
    await expect.element(screen.getByText("the cited answer")).toBeVisible();
    expect(toast).not.toHaveBeenCalled();
  });

  function longCitationThreadEntries(): Entry[] {
    return Array.from({ length: 22 }, (_, index) => {
      const id =
        index === 1 ? "cited-early" : index === 21 ? "cited-late" : `turn-message-${index}`;
      const text =
        index === 1
          ? "the early cited answer near the top"
          : index === 21
            ? "the latest cited answer at the bottom"
            : `Message ${index} with enough text to push the timeline past the viewport height.`;
      return message(text, { role: index % 2 === 0 ? "user" : "assistant" }, id);
    });
  }

  function citationRequestFor(
    messageId: string,
    text: string,
    key: string,
  ): NonNullable<TimelineProps["citationRequest"]> {
    return {
      key,
      citation: {
        version: 1,
        environmentId: ENVIRONMENT_ID,
        threadId: ThreadId.make("thread-cited"),
        messageId: MessageId.make(messageId),
        text,
        start: 0,
        end: text.length,
        prefix: "",
        suffix: "",
      },
    };
  }

  function CitationFollowTimeline({
    entries,
    routeThreadKey,
    citationRequest,
  }: {
    entries: Entry[];
    routeThreadKey: string;
    citationRequest: NonNullable<TimelineProps["citationRequest"]> | null;
  }) {
    const [staticProps] = useState(baseProps);
    const listRef = useRef<LegendListRef | null>(null);
    const [, setTimelineAnchor] = useState<{
      readonly threadKey: string | null;
      readonly messageId: MessageId | null;
    }>({ threadKey: routeThreadKey, messageId: null });
    const follow = useTimelineFollow({
      legendListRef: listRef,
      composerTimelineInset: 0,
      routeThreadKey,
      activeThreadKey: routeThreadKey,
      isServerThread: false,
      serverProjection: null,
      threadStatus: "live",
      activeActivityRun: null,
      activeRunningTurnId: null,
      timelineEntries: entries,
      timelineAnchorMessageId: null,
      setTimelineAnchor,
    });
    return (
      <div className="relative flex h-80 w-[640px] flex-col">
        <MessagesTimeline
          {...staticProps}
          listRef={listRef}
          routeThreadKey={routeThreadKey}
          displayThreadKey={routeThreadKey}
          timelineEntries={entries}
          citationRequest={citationRequest}
          citationHistory={{ _tag: "found" }}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
        {follow.showScrollToBottom ? (
          <ScrollToEndButton
            summary={null}
            bottom={4}
            onScrollToEnd={() => follow.scrollToEnd(true)}
          />
        ) : null}
      </div>
    );
  }

  it("updates Scroll to end where a citation jump lands", async () => {
    const entries = longCitationThreadEntries();
    const routeThreadKey = `environment-local:thread-${Math.random().toString(36).slice(2)}`;
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await using screen = await renderElement(
        <CitationFollowTimeline
          entries={entries}
          routeThreadKey={routeThreadKey}
          citationRequest={null}
        />,
      );
      const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
      await vi.waitFor(() => {
        expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 3);
        expect(viewport.scrollTop).toBeGreaterThan(viewport.clientHeight);
      });
      await expect
        .element(screen.getByRole("button", { name: "Scroll to end" }))
        .not.toBeInTheDocument();

      await screen.rerender(
        <CitationFollowTimeline
          entries={entries}
          routeThreadKey={routeThreadKey}
          citationRequest={citationRequestFor(
            "cited-early",
            "the early cited answer near the top",
            "jump-early",
          )}
        />,
      );
      await vi.waitFor(() => {
        expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
          "the early cited answer near the top",
        );
        expect(viewport.scrollTop).toBeLessThan(viewport.clientHeight);
      });
      await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();

      await screen.rerender(
        <CitationFollowTimeline
          entries={entries}
          routeThreadKey={routeThreadKey}
          citationRequest={citationRequestFor(
            "cited-late",
            "the latest cited answer at the bottom",
            "jump-late",
          )}
        />,
      );
      await vi.waitFor(() =>
        expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
          "the latest cited answer at the bottom",
        ),
      );
      await expect
        .element(screen.getByRole("button", { name: "Scroll to end" }))
        .not.toBeInTheDocument();
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it("releases follow when a diagonal wheel over the minimap scrolls the timeline up", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-wheel-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
    const start = viewport.scrollTop;
    const reached: WheelEvent[] = [];
    const record = (event: WheelEvent) => reached.push(event);
    viewport.addEventListener("wheel", record);
    using _listener = { [Symbol.dispose]: () => viewport.removeEventListener("wheel", record) };

    await userEvent.wheel(screen.button(/^Jump to message/), { delta: { x: 180, y: -100 } });

    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(start));
    expect(
      reached.map((event) => [
        event.isTrusted,
        event.target instanceof Element &&
          event.target.closest('[data-testid="timeline-minimap"]') !== null,
        event.defaultPrevented,
      ]),
    ).toEqual([[true, true, false]]);
    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  });

  it("shows Scroll to end when opening a remembered scrolled-up thread", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-remount-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `remount-user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `remount-assistant-${index}`),
    ]).flat();
    rememberTimelinePosition(
      routeThreadKey,
      { rowId: "entry-remount-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-remount-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();

    viewport.scrollTop = viewport.scrollHeight;
    await expect
      .element(screen.getByRole("button", { name: "Scroll to end" }))
      .not.toBeInTheDocument();
  });

  it("shows Scroll to end after a text selection drag scrolls the timeline up", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-select-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `select-user-${index}`),
      message(`Answer ${index} `.repeat(40), { role: "assistant" }, `select-assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 3);
      expect(distanceFromEnd()).toBeLessThanOrEqual(2);
    });
    const lastAnswer = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="entry-select-assistant-15"]',
    )!;
    const answerBox = lastAnswer.getBoundingClientRect();
    const box = viewport.getBoundingClientRect();
    const x = Math.round(answerBox.left + 60);
    const startY = Math.round(Math.min(answerBox.bottom, box.bottom) - 30);
    const mouse = (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      y: number,
      buttons: number,
    ) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", startY, 1);
    await mouse("mouseMoved", startY - 20, 1);
    // Holding the drag above the viewport makes the browser scroll the selection into history.
    let step = 0;
    await vi.waitFor(
      async () => {
        step += 1;
        await mouse("mouseMoved", Math.max(1, Math.round(box.top) - 30 - (step % 2)), 1);
        expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight * 2);
      },
      { timeout: 5_000, interval: 50 },
    );
    await mouse("mouseReleased", Math.max(1, Math.round(box.top) - 30), 0);
    expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight);
    expect(String(getSelection()).length).toBeGreaterThan(0);

    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("folds an automation prompt into a bubble titled by its task", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    const row = screen.button(/^Automation/);
    expect(row.textContent).toContain("Nightly triage");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("close duplicates");

    await click(row);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open automation",
    );
    expect(link?.getAttribute("href")).toContain(`taskId=${TASK_ID}`);
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });

  it.each([
    { label: "automation prompt", options: { scheduledTaskId: TASK_ID }, toggle: /^Automation/ },
    {
      label: "agent message",
      options: { createdBy: "agent" as const, senderThreadId: SENDER_THREAD_ID },
      toggle: /^Agent/,
    },
  ])("clips the expanded $label scroller inside the bubble's rounded corner", async (input) => {
    setup();
    await using screen = await renderTimeline([message(AUTOMATION_PROMPT, input.options)]);
    await click(screen.button(input.toggle));
    const scroller = [...screen.container.querySelectorAll<HTMLElement>(".max-h-96")].find(
      (element) => !element.hidden,
    );
    const clip = scroller?.parentElement;
    expect(clip).toBeDefined();
    const style = getComputedStyle(clip!);
    expect(style.overflow).toBe("hidden");
    expect(Number.parseFloat(style.borderBottomRightRadius)).toBeGreaterThan(0);
  });

  it("falls back to the prompt's first line without a task title", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    expect(screen.button(/^Automation/).textContent).toContain("Triage the inbox");
  });

  it("leaves ordinary user messages as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([message(AUTOMATION_PROMPT)]);
    expect(screen.buttons(/^Automation/)).toHaveLength(0);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
  });

  it("reveals a find match beyond the folded automation prompt's initial viewport", async () => {
    setup();
    const prompt = `${"Inspect the next item.\n\n".repeat(16)}Close duplicates.`;
    await using screen = await renderTimeline([message(prompt, { scheduledTaskId: TASK_ID })], {
      findExpanded: true,
      findQuery: "duplicates",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    await vi.waitFor(() =>
      expect(screen.button(/^Automation/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "duplicates")[0]!;
    const details = screen.container.querySelector("[data-thread-find-text]")!;
    expect(range.getBoundingClientRect().top - details.getBoundingClientRect().top).toBeGreaterThan(
      384,
    );
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      details.getBoundingClientRect().bottom,
    );
  });

  it("shows edit-from-here once an automation prompt is expanded", async () => {
    setup();
    const runId = RunId.make("run-1");
    await using screen = await renderTimeline(
      [
        message(
          AUTOMATION_PROMPT,
          { scheduledTaskId: TASK_ID, runId, inputIntent: "turn_start" },
          "user-1",
        ),
        message("Done", { role: "assistant", runId }, "assistant-1"),
      ],
      {
        supportsConversationRollback: true,
        threadStartCheckpointReady: true,
        turnDiffSummaries: [
          {
            runId,
            checkpointTurnCount: 1,
            checkpointRef: "checkpoint-1" as never,
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("assistant-1"),
            completedAt: CREATED_AT,
          },
        ],
      },
    );
    expect(screen.buttons("Edit from here")).toHaveLength(0);
    await click(screen.button(/^Automation/));
    expect(screen.buttons("Edit from here")).toHaveLength(1);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  it("folds a message from another agent into a one-line preview", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      { onOpenThread },
    );
    const row = screen.button(/^Agent/);
    expect(row.textContent).toContain("Review finished");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("drops the index");
    await click(screen.button("Open thread for Agent"));
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(SENDER_THREAD_ID);
    expect(row.getAttribute("aria-expanded")).toBe("false");

    await click(row);
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    await click(screen.button("Open thread for Agent"));
    expect(onOpenThread).toHaveBeenCalledTimes(2);

    await click(screen.button(/^Agent/));
    expect(screen.text()).not.toContain("drops the index");
  });

  it("leaves messages sent by Cox as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", creationSource: "server" }),
    ]);
    expect(screen.buttons(/^Agent/)).toHaveLength(0);
    expect(screen.text()).toContain("drops the index");
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    await vi.waitFor(() =>
      expect(screen.button(/^Agent/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
    const body = screen.container.querySelector("[data-user-message-body]")!;
    expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
    // The find ::highlight rules match only under this marker.
    expect(
      range.startContainer.parentElement?.closest("[data-thread-find-highlights]"),
    ).not.toBeNull();
  });

  it("truncates a right-to-left folded preview from its end", async () => {
    setup();
    await using screen = await renderTimeline([
      message("הסקירה הסתיימה\n\nהמיגרציה מוחקת את האינדקס.", {
        createdBy: "agent",
        senderThreadId: SENDER_THREAD_ID,
      }),
    ]);
    const label = screen.button("Open thread for Agent");
    const summary = screen.button(/^Agent/).querySelector("span");
    expect(summary?.getAttribute("dir")).toBe("rtl");
    expect(label.getAttribute("dir")).toBe("ltr");
  });

  it("shows file names instead of raw file links in folded agent headers", async () => {
    setup();
    await using screen = await renderTimeline([
      message("[definition.ts](/abs/path/definition.ts) has the bug\n\nFull details below.", {
        createdBy: "agent",
        senderThreadId: SENDER_THREAD_ID,
      }),
    ]);
    const row = screen.button(/^Agent/);
    expect(row.textContent).toContain("definition.ts has the bug");
    expect(row.textContent).not.toContain("/abs/path/definition.ts");
  });
});

describe("MessagesTimeline response image export", () => {
  it("offers image export only for completed nonempty assistant responses", async () => {
    setup();
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          message("Private question", {}, "question"),
          message("Share this answer", { role: "assistant" }, "answer"),
        ]}
      />,
    );
    expect(screen.buttons("Export response as image")).toHaveLength(1);
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          message("Still writing", { role: "assistant", streaming: true }, "answer"),
        ]}
      />,
    );
    expect(screen.buttons("Export response as image")).toHaveLength(0);
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[message("  ", { role: "assistant" }, "answer")]}
      />,
    );
    expect(screen.buttons("Export response as image")).toHaveLength(0);
  });
});

describe("MessagesTimeline attachments", () => {
  const annotation = {
    version: 1 as const,
    kind: "preview-annotation" as const,
    contextId: ComposerContextId.make("preview-annotation_sidebar"),
    label: "Sidebar feedback",
    annotationId: "sidebar",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    comment: "Leave more space by the sidebar",
    targetSummary: "1 marked region",
    styleChanges: [],
    regionCount: 1,
  };
  it("shows an attached image whose file name starts with preview-annotation-", async () => {
    const name = "preview-annotation-1.png";
    const src =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    await using screen = await renderTimeline([
      message("", {
        attachments: [
          {
            type: "image",
            id: "shot",
            name,
            mimeType: "image/png",
            sizeBytes: 70,
            previewUrl: src,
          },
        ],
      }),
    ]);
    await expect.element(screen.getByRole("img", { name })).toBeVisible();
  });

  const legacyAnnotationText = [
    "Review this sidebar",
    "",
    "<preview_annotation>",
    "Preview annotation:",
    "Id: sidebar",
    "Page: Example",
    "Comment: Leave more space by the sidebar",
    "Targets: 1 marked region",
    "The attached screenshot is the annotated preview crop.",
    "</preview_annotation>",
  ].join("\n");
  it.each([
    {
      label: "shows the screenshot its record names inside the annotation",
      screenshotContextId: "image_shot",
      name: "shot.png",
      legacy: false,
      inAnnotation: true,
    },
    {
      label: "shows a legacy message's screenshot named after the annotation inside the annotation",
      screenshotContextId: undefined,
      name: "preview-annotation-sidebar.png",
      legacy: true,
      inAnnotation: true,
    },
    {
      label: "keeps a preview-annotation- upload beside a screenshotless annotation in the gallery",
      screenshotContextId: undefined,
      name: "preview-annotation-mockup.png",
      legacy: false,
      inAnnotation: false,
    },
    {
      label: "keeps an upload named after a screenshotless annotation in the gallery",
      screenshotContextId: undefined,
      name: "preview-annotation-sidebar.png",
      legacy: false,
      inAnnotation: false,
    },
  ])("$label", async ({ screenshotContextId, name, legacy, inAnnotation }) => {
    const image = {
      version: 1 as const,
      kind: "image" as const,
      contextId: ComposerContextId.make("image_shot"),
      label: name,
      attachmentId: "shot",
      name,
      mimeType: "image/png",
      sizeBytes: 70,
    };
    const record = screenshotContextId
      ? { ...annotation, screenshotContextId: ComposerContextId.make(screenshotContextId) }
      : annotation;
    await using screen = await renderTimeline([
      message(
        legacy
          ? legacyAnnotationText
          : `Review this sidebar\n\n${formatComposerContextReference(annotation)}`,
        {
          attachments: [
            {
              type: "image",
              id: "shot",
              name,
              mimeType: "image/png",
              sizeBytes: 70,
              previewUrl:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            },
          ],
          ...(legacy ? {} : { context: { version: 1, records: [record, image] } }),
        },
      ),
    ]);
    await click(screen.button(/^Preview annotation,/));
    if (inAnnotation) {
      await expect.element(page.getByRole("dialog").getByRole("img")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(0);
    } else {
      await expect.element(page.getByText("Screenshot unavailable")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(1);
    }
  });

  it.each(["", "See the attached file"])(
    "keeps a right-to-left file name's opening words (text: %j)",
    async (text) => {
      const name = "ملف التقرير النهائي.pdf";
      await using screen = await renderTimeline([
        message(text, {
          attachments: [
            {
              type: "file",
              id: "rtl-file",
              name,
              mimeType: "application/pdf",
              sizeBytes: 100,
              downloadable: false,
            },
          ],
        }),
      ]);
      await expect.element(screen.getByText(name, { exact: true })).toHaveAttribute("dir", "rtl");
    },
  );

  it("shows the native workflow a message was sent with", async () => {
    await using screen = await renderTimeline([
      message(
        "Plan the release",
        { context: { version: 1, nativeWorkflow: "omp-both", records: [] } },
        "both",
      ),
      message(
        "Review it",
        { context: { version: 1, nativeWorkflow: "omp-workflowz", records: [] } },
        "workflowz",
      ),
      message(
        "Implement the plan",
        { context: { version: 1, nativeWorkflow: "omo-ulw", records: [] } },
        "ulw",
      ),
      message("Plain message", {}, "plain"),
    ]);
    const markers = document.querySelectorAll("[data-user-message-workflow]");
    expect(Array.from(markers, (marker) => marker.textContent)).toEqual([
      "OrchestrateWorkflowz",
      "Workflowz",
      "Ultrawork",
    ]);
    await expect.element(screen.getByText("Plain message")).toBeVisible();
  });

  it("reads a right-to-left annotation page title and comment in order", async () => {
    const rtl = {
      ...annotation,
      pageTitle: "صفحة الإعدادات الرئيسية",
      comment: "اترك مساحة أكبر بجانب الشريط الجانبي",
    };
    await using screen = await renderTimeline([
      message(`Review this sidebar\n\n${formatComposerContextReference(rtl)}`, {
        context: { version: 1, records: [rtl] },
      }),
    ]);
    await click(screen.button(/^Preview annotation,/));
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText(rtl.pageTitle, { exact: true }))
      .toHaveAttribute("dir", "rtl");
    await expect
      .element(dialog.getByText(rtl.comment, { exact: true }))
      .toHaveAttribute("dir", "rtl");
  });

  it.each(["image", "file"] as const)(
    "copies only matching context records for a wordless %s attachment",
    async (kind) => {
      const attachment = {
        type: kind,
        id: "media",
        name: kind === "image" ? "photo.png" : "clip.mp4",
        mimeType: kind === "image" ? "image/png" : "video/mp4",
        sizeBytes: 100,
        downloadable: false,
      };
      const record = {
        version: 1 as const,
        ...(kind === "image" ? { kind: "image" as const } : { kind: "file" as const }),
        contextId: ComposerContextId.make("media-context"),
        label: attachment.name,
        attachmentId: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      await using screen = await renderTimeline([message("", { attachments: [attachment] })]);
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: { version: 1, records: [{ ...record, attachmentId: "other" }] },
            }),
          ]}
        />,
      );
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: {
                version: 1,
                records: [
                  record,
                  {
                    ...record,
                    contextId: ComposerContextId.make("other-context"),
                    attachmentId: "other",
                  },
                ],
              },
            }),
          ]}
        />,
      );
      using write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
      await click(screen.button("Copy message"));
      await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      const [item] = write.mock.calls[0]![0];
      const text = await (await item!.getType("text/plain")).text();
      const fragment = await (await item!.getType(COMPOSER_CONTEXT_CLIPBOARD_MIME)).text();
      expect(
        collectComposerContextReferences(text).map((reference) => reference.contextId),
      ).toEqual([record.contextId]);
      expect(decodeComposerContextFragment(fragment)?.records).toEqual([record]);
    },
  );

  it.each(["loadedmetadata", "loadeddata", "canplay"])(
    "plays audio with unknown duration after %s and updates the total later",
    async (readyEvent) => {
      const onOpen = vi.fn();
      const preview = (failed = false) => (
        <AudioPreview
          compact
          src="data:audio/webm;base64,"
          name="recording.webm"
          failed={failed}
          onOpen={onOpen}
        />
      );
      await using screen = await renderElement(preview());
      const audio = screen.container.querySelector("audio")!;
      const duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
      const play = vi.spyOn(audio, "play").mockResolvedValue();
      expect(screen.button("Loading recording.webm")).toHaveProperty("disabled", true);
      await act(() => audio.dispatchEvent(new Event(readyEvent)));
      expect(screen.button("Play recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:00");
      expect(screen.text()).not.toContain("/");
      await click(screen.button("Play recording.webm"));
      expect(play).toHaveBeenCalledOnce();
      await act(() => {
        vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
        audio.dispatchEvent(new Event("play"));
        audio.dispatchEvent(new Event("timeupdate"));
      });
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:03");
      const progress = screen.container.querySelector<HTMLElement>("span[aria-hidden]")!;
      expect(progress.style.width).toBe("0%");
      await act(() => {
        duration.mockReturnValue(10);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).toContain("0:03 / 0:10");
      expect(progress.style.width).toBe("30%");
      await act(() => {
        duration.mockReturnValue(NaN);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).not.toContain("/");
      expect(progress.style.width).toBe("0%");
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      await screen.rerender(preview(true));
      expect(screen.text()).toContain("Unavailable");
      await click(screen.button("Audio unavailable. Open recording.webm"));
      expect(onOpen).toHaveBeenCalledOnce();
    },
  );

  it.each(["pause", "error"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    audioAsset.url = src;
    onTestFinished(() => {
      audioAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          "Two recordings.",
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });

  it("opens a viewed image as a gallery of the images beside it", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
            onImageExpand,
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            images: ["/repo/first.png", "/repo/second.png", "/repo/third.png"].map((path) => ({
              path,
              pending: false,
            })),
          }}
        />
      </TimelineRowCtx>,
    );
    await screen.getByRole("button", { name: "Preview second.png" }).click();
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("keeps an unavailable viewed image inside the 10rem work-log strip", async () => {
    stubbedAsset.failed = true;
    onTestFinished(() => {
      stubbedAsset.failed = false;
    });
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            images: ["/repo/step-1.jpg", "/repo/step-3.jpg"].map((path) => ({
              path,
              pending: false,
            })),
          }}
        />
      </TimelineRowCtx>,
    );
    const frame = await vi.waitFor(() => {
      const element = screen.container.querySelector<HTMLElement>(
        '[data-image-gallery] [role="alert"]',
      );
      expect(element).toBeTruthy();
      return element!;
    });
    const size = await vi.waitFor(() => {
      const rect = frame.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      return rect;
    });
    expect(size.height).toBeLessThanOrEqual(161);
    expect(size.width).toBeLessThanOrEqual(285);
    expect(Math.abs(size.width / size.height - 16 / 9)).toBeLessThan(0.02);
  });

  it("holds a loading frame for an image a running Read is opening, then shows the image", async () => {
    // The file does not exist yet, so asking for it would fail.
    stubbedAsset.failed = true;
    onTestFinished(() => {
      stubbedAsset.failed = false;
      stubbedAsset.url = "";
    });
    const strip = (pending: boolean) => (
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            images: [{ path: "/repo/later.png", pending }],
          }}
        />
      </TimelineRowCtx>
    );
    await using screen = await renderElement(strip(true));
    const frame = await vi.waitFor(() => {
      const element = screen.container.querySelector<HTMLElement>(
        '[data-image-gallery] [role="status"]',
      );
      expect(element?.getAttribute("aria-label")).toBe("Loading image");
      return element!;
    });
    expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    expect(screen.text()).not.toContain("Image unavailable");
    const size = await vi.waitFor(() => {
      const rect = frame.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      return rect;
    });
    expect(size.height).toBeLessThanOrEqual(161);
    expect(Math.abs(size.width / size.height - 16 / 9)).toBeLessThan(0.02);

    stubbedAsset.failed = false;
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    await screen.rerender(strip(false));
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector<HTMLImageElement>(
          '[data-image-gallery] img[alt="later.png"]',
        )?.className,
      ).not.toContain("invisible"),
    );
  });

  it("shows a viewed image once when its Read output holds the same image", async () => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    environmentQuery.error = "";
    onTestFinished(() => {
      stubbedAsset.url = "";
      environmentQuery.data = null;
    });
    const fields = {
      id: "read-shot",
      runId: null,
      toolName: "Read",
      input: { file_path: "/repo/shot.png" },
      viewedImagePath: "/repo/shot.png",
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: {
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", sizeBytes: 68 } },
        ],
        structuredContent: {
          type: "image",
          file: { type: "image/png", originalSize: 68, sizeBytes: 68 },
        },
      },
    }) as { item: unknown };
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    await click(screen.button(/^Read/));
    await vi.waitFor(() => expect(screen.text()).toContain("/repo/shot.png"));
    expect(screen.container.querySelector('img[alt="Tool output image"]')).toBeNull();
    expect(screen.text()).not.toContain("originalSize");
    expect(screen.text()).not.toContain("No output.");
  });

  it("opens an image from an expanded tool row as a gallery of the turn's viewed images", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: "showAll" });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    const read = (name: string) =>
      work(`read-${name}`, {
        label: `Read ${name}`,
        toolTitle: "Read",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        viewedImagePath: `/repo/${name}`,
      });
    await using screen = await renderTimeline(
      [read("first.png"), read("second.png"), read("third.png")],
      { onImageExpand, workspaceRoot: "/repo" },
    );
    await click(screen.button(/^Read 3 files/));
    await vi.waitFor(() => expect(screen.buttons("Read")).toHaveLength(3));
    await click(screen.buttons("Read")[1]!);
    const inRow = await vi.waitFor(() => {
      const image = [...screen.container.querySelectorAll("img")].find(
        (img) => img.alt === "second.png" && !img.closest("[data-image-gallery]"),
      );
      expect(image).toBeTruthy();
      return image!;
    });
    await click(inRow.closest<HTMLElement>("button, [role=button]")!);
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("opens a file reference whose attachment also previews as an image", async () => {
    const file = {
      version: 1 as const,
      kind: "file" as const,
      contextId: ComposerContextId.make("file_photo"),
      label: "photo.jfif",
      attachmentId: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const attachment = {
      type: "file" as const,
      id: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const onFileOpen = vi.fn();
    await using screen = await renderTimeline(
      [
        message(`Look at ${formatComposerContextReference(file)} please`, {
          attachments: [attachment],
          context: { version: 1, records: [file] },
        }),
      ],
      { onFileOpen },
    );
    await click(screen.button(/^File attachment, photo\.jfif,/));
    expect(onFileOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "photo" }));
  });

  it("expands a photo sent as a generic file beside an image attachment", async () => {
    const previewUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderTimeline(
      [
        message("Compare Photo.jpg and Photo.jfif", {
          attachments: [
            {
              type: "image",
              id: "jpg",
              name: "Photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 70,
              previewUrl,
            },
            {
              type: "file",
              id: "jfif",
              name: "Photo.jfif",
              mimeType: "application/octet-stream",
              sizeBytes: 70,
              previewUrl,
            },
          ],
        }),
      ],
      { onImageExpand },
    );
    await click(screen.button("Preview Photo.jfif"));
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: [
          expect.objectContaining({ name: "Photo.jpg" }),
          expect.objectContaining({ name: "Photo.jfif", mimeType: "image/jpeg" }),
        ],
      }),
    );
  });

  it("shows the quoted lines of a file comment on a .diff file", async () => {
    const comment = {
      version: 1 as const,
      kind: "review-comment" as const,
      contextId: ComposerContextId.make("review-comment_patch"),
      label: "patches/fix.diff:L5 to L6",
      sectionId: "file:patches/fix.diff",
      sectionTitle: "File comment",
      filePath: "patches/fix.diff",
      startIndex: 4,
      endIndex: 5,
      rangeLabel: "L5 to L6",
      text: "Is this still needed?",
      diff: "-const retries = 1;\n+const retries = 3;",
      fenceLanguage: "diff",
    };
    await using screen = await renderTimeline([
      message(`Please check\n\n${formatComposerContextReference(comment)}`, {
        context: { version: 1, records: [comment] },
      }),
    ]);
    await click(screen.button(/^Review comment,/));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Is this still needed?")).toBeVisible();
    await vi.waitFor(() =>
      expect(dialog.element().textContent).toContain("-const retries = 1;\n+const retries = 3;"),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  // Opening find is navigation; on a list already showing the thread the open
  // action navigates, so the list itself releases follow only when it starts
  // showing a thread whose find is already open.
  function renderObserved() {
    const navigations: TimelineNavigation[] = [];
    const base = baseProps();
    const element = (next: Partial<TimelineProps>) => (
      <MessagesTimeline
        {...base}
        timelineEntries={[message("Where is the sidebar fix?")]}
        onViewportAttach={(viewport) =>
          viewport.subscribe((navigation) => navigations.push(navigation))
        }
        {...next}
      />
    );
    return { navigations, element };
  }
  const released = { source: "command", releasesFollow: true };

  it("shows every gap at its history boundary when message times go backwards", async () => {
    setup();
    const entries = [
      { id: "before-gap", ordinal: 1, date: "2026-09-27T12:00:00Z", text: "Earlier in history" },
      { id: "after-gap", ordinal: 9, date: "2026-09-27T11:00:00Z", text: "Later in history" },
    ].map(({ id, ordinal, date, text }) =>
      v2Item("user_message", {
        id,
        messageId: MessageId.make(id),
        ordinal,
        text,
        startedAt: DateTime.makeUnsafe(date),
        updatedAt: DateTime.makeUnsafe(date),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const onLoadGap = vi.fn(async () => {});
    await using screen = await renderElement(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: entries,
          optimisticMessages: [],
        })}
        historyControls={{
          hasMoreHistory: false,
          loading: false,
          error: null,
          onLoadEarlier: () => {},
          gaps: [
            { seamItemId: "hidden-row", ordinal: 8 },
            { seamItemId: "after-gap", ordinal: 9 },
          ],
          onLoadGap,
        }}
      />,
    );
    const buttons = await vi.waitFor(() => {
      const controls = screen.buttons("Load skipped turns");
      expect(controls).toHaveLength(2);
      return controls;
    });
    const before = screen.getByText("Earlier in history", { exact: true }).element();
    const after = screen.getByText("Later in history", { exact: true }).element();
    for (const button of buttons) {
      expect(
        before.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(button.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(button);
    }
    expect(onLoadGap.mock.calls).toEqual([["hidden-row"], ["after-gap"]]);
  });

  it("requests a later unloaded match after an earlier history request fails", async () => {
    setup();
    const base = baseProps();
    const first = message("Needle first", {}, "find-first");
    const second = message("Needle second", {}, "find-second");
    const third = message("Needle third", {}, "find-third");
    const latest = message("Latest loaded turn", {}, "find-latest");
    const requests: string[] = [];

    function Timeline() {
      const [selected, setSelected] = useState(0);
      const [error, setError] = useState<string | null>(null);
      const [loaded, setLoaded] = useState(false);
      const matches = [first, second, third];
      const active = matches[selected]!;
      return (
        <>
          <button type="button" onClick={() => setSelected((value) => Math.min(value + 1, 2))}>
            Next unloaded match
          </button>
          <MessagesTimeline
            {...base}
            timelineEntries={loaded ? [first, second, third, latest] : [first, latest]}
            liveFollowEnabled={false}
            findOpen
            findExpanded
            findQuery="Needle"
            findNavigationId={selected + 1}
            activeFindMatch={{ entryId: active.id, runId: null, occurrence: 0 }}
            historyControls={{
              hasMoreHistory: true,
              loading: false,
              error,
              onLoadEarlier: (target) => {
                if (target) requests.push(target);
                if (target === second.id) setError("History page failed");
                if (target === third.id) {
                  setLoaded(true);
                  setError(null);
                }
              },
            }}
          />
        </>
      );
    }

    await using screen = await renderElement(<Timeline />);
    await click(screen.button("Next unloaded match"));
    await vi.waitFor(() => expect(requests).toEqual([second.id]));
    await expect.element(screen.getByText("History page failed")).toBeVisible();
    await click(screen.button("Next unloaded match"));
    await vi.waitFor(() => expect(requests).toEqual([second.id, third.id]));
    await expect.element(screen.getByText("Needle third", { exact: true })).toBeVisible();
  });

  it("reveals the previous match in a table without scrolling a sibling table", async () => {
    setup();
    const columns = Array.from({ length: 12 }, (_, index) => `DiagnosticsColumn${index}`);
    const cells = ["needle", ...columns.slice(1, -1), "needle"];
    const table = [columns, columns.map(() => "---"), cells]
      .map((row) => `| ${row.join(" | ")} |`)
      .join("\n");
    const entry = message(`${table}\n\n${table}`);
    const props = {
      ...baseProps(),
      timelineEntries: [entry],
      liveFollowEnabled: false,
      findOpen: true,
      findExpanded: true,
      findQuery: "needle",
    };
    const element = (occurrence: number, navigationId: number) => (
      <MessagesTimeline
        {...props}
        activeFindMatch={{ entryId: entry.id, runId: null, occurrence }}
        findNavigationId={navigationId}
      />
    );
    await using screen = await renderElement(element(1, 1));
    const [viewport, sibling] = await vi.waitFor(() => {
      const tables = screen.container.querySelectorAll<HTMLElement>(
        '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
      );
      expect(tables).toHaveLength(2);
      return [tables[0]!, tables[1]!] as const;
    });
    viewport.scrollLeft = viewport.scrollWidth;
    sibling.scrollLeft = sibling.scrollWidth;
    const siblingOffset = sibling.scrollLeft;
    const clip = viewport.getBoundingClientRect();
    expect(viewport.querySelector("td")!.getBoundingClientRect().right).toBeLessThan(clip.left);
    expect(siblingOffset).toBeGreaterThan(0);

    await screen.rerender(element(0, 2));
    await vi.waitFor(() => {
      const [match] = CSS.highlights.get("t3-thread-find-active") ?? [];
      if (!(match instanceof Range)) throw new Error("Missing active match range");
      expect(match.startContainer.parentElement?.closest("td")).toBe(viewport.querySelector("td"));
      expect(match.getBoundingClientRect().left).toBeGreaterThanOrEqual(clip.left - 1);
    });
    expect(sibling.scrollLeft).toBe(siblingOffset);
  });

  it("reveals a match in a nested table clipped by the outer table", async () => {
    setup();
    const columns = Array.from({ length: 12 }, (_, index) => `<td>DiagnosticsColumn${index}</td>`);
    const entry = message(
      `<table><tbody><tr>${columns.join("")}<td><table><tbody><tr><td>needle</td></tr></tbody></table></td></tr></tbody></table>`,
      { role: "assistant" },
    );
    const props = {
      ...baseProps(),
      timelineEntries: [entry],
      liveFollowEnabled: false,
      findOpen: true,
      findExpanded: true,
      findQuery: "needle",
    };
    await using screen = await renderElement(<MessagesTimeline {...props} />);
    const outerViewport = await vi.waitFor(() => {
      const viewport = screen.container.querySelector(
        '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
      );
      const nestedCell = viewport?.querySelector("table table td");
      expect(nestedCell?.textContent).toBe("needle");
      expect(nestedCell!.getBoundingClientRect().left).toBeGreaterThan(
        viewport!.getBoundingClientRect().right,
      );
      return viewport!;
    });

    await screen.rerender(
      <MessagesTimeline
        {...props}
        activeFindMatch={{ entryId: entry.id, runId: null, occurrence: 0 }}
        findNavigationId={1}
      />,
    );
    await vi.waitFor(() => {
      const [match] = CSS.highlights.get("t3-thread-find-active") ?? [];
      if (!(match instanceof Range)) throw new Error("Missing active match range");
      const bounds = match.getBoundingClientRect();
      const clip = outerViewport.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(clip.left - 1);
      expect(bounds.right).toBeLessThanOrEqual(clip.right + 1);
    });
  });

  it("releases follow once when it starts showing a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({}));
    expect(navigations).toEqual([]);

    const other = "environment-local:thread-find-open";
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
    await screen.rerender(element({ routeThreadKey: other, findOpen: false }));
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("releases follow once when it mounts on a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({ findOpen: true }));
    await screen.rerender(element({ findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("still restores the position of a thread it switches to whose find is open", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-positioned";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(`Reply ${index}\n\n${"line\n\n".repeat(8)}`, { role: "assistant" }, `r-${index}`),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-20"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
    });
  });
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it("does not split a surrogate pair at the reasoning preview source limit", async () => {
    setup();
    const prefix = `[l](${"u".repeat(8_100)}) `;
    const filler = "c".repeat(THOUGHT_PREVIEW_SOURCE_MAX_LENGTH - 1 - prefix.length);
    await using screen = await renderTimeline(
      [
        work("thought-1", {
          label: "Thinking",
          tone: "thinking",
          itemType: "reasoning",
          toolLifecycleStatus: "inProgress",
          detail: `${prefix}${filler}😀 tail`,
        }),
      ],
      { isWorking: true },
    );
    await vi.waitFor(() => {
      expect(screen.text()).toContain(`l ${filler}`);
    });
    expect(screen.text()).not.toContain("\uFFFD");
  });
  it("keeps formulas while flattening compact reasoning previews", () => {
    const tree = wordsHast("## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]", {
      math: true,
      breaks: false,
      escapeHtml: false,
      insights: false,
      extensions: { preview: { fallback: "Reasoning", maxLength: THOUGHT_PREVIEW_MAX_LENGTH } },
    });
    expect(
      tree.children.map((node) =>
        node.type === "text"
          ? node.value
          : node.type === "element" && node.children[0]?.type === "element"
            ? String(node.children[0].properties.ariaLabel).trim()
            : null,
      ),
    ).toEqual(["Reasoning Use norm ", "|x|", " and ", "x^2"]);
  });
});

it("keeps a prompt before its reply when the confirmed row replaces it", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (prompt.item.type !== "user_message" || assistant.item.type !== "assistant_message") {
    throw new Error("Expected streaming fixture messages");
  }
  const promptText = "Prompt waiting for confirmation";
  const replyText = "Reply arrived first";
  const userRow = { ...prompt, item: { ...prompt.item, text: promptText } };
  const assistantRow = {
    ...assistant,
    item: { ...assistant.item, text: replyText, streaming: false, status: "completed" as const },
  };
  const props = baseProps();
  const ui = (confirmed: boolean) => (
    <MessagesTimeline
      {...props}
      timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: confirmed ? [userRow, assistantRow] : [assistantRow],
        optimisticMessages: [
          {
            id: userRow.item.messageId,
            role: "user",
            runId: fixture.runId,
            text: promptText,
            streaming: false,
            createdAt: fixture.time(9),
            updatedAt: fixture.time(9),
          },
        ],
      })}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(ui(false), { container });
  const assertOrder = async () => {
    const user = screen.getByText(promptText, { exact: true });
    const reply = screen.getByText(replyText, { exact: true });
    await expect.element(user).toBeVisible();
    await expect.element(reply).toBeVisible();
    expect(user.elements()).toHaveLength(1);
    expect(
      user.element().compareDocumentPosition(reply.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  };
  await assertOrder();
  await screen.rerender(ui(true));
  await assertOrder();
});

it("renders automatic compaction as one live divider that finishes with its reason and token delta", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (prompt.item.type !== "user_message" || assistant.item.type !== "assistant_message") {
    throw new Error("Expected streaming fixture messages");
  }
  const promptItem = prompt.item;
  const compaction = {
    ...assistant,
    item: {
      ...assistant.item,
      type: "compaction" as const,
      driver: null,
      beforeTokenCount: 899_000,
    },
  };
  const entries = (completed: boolean) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          ...prompt,
          item: { ...promptItem, text: "/compact", idleCompaction: "beforeCacheExpires" },
        },
        {
          ...compaction,
          item: {
            ...compaction.item,
            status: completed ? "completed" : "running",
            afterTokenCount: completed ? 19_000 : undefined,
          },
        },
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const ui = (completed: boolean) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries(completed)}
      isWorking={!completed}
      isCompacting={!completed}
      activeTurnStartedAt={fixture.time(5)}
      latestRun={{
        runId: fixture.runId,
        status: completed ? "completed" : "running",
        startedAt: fixture.time(5),
        completedAt: completed ? fixture.time(9) : null,
      }}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(ui(false), { container });
  await expect
    .element(screen.getByRole("separator", { name: "Compacting before the cache expires…" }))
    .toBeVisible();
  expect(container.textContent).not.toContain("/compact");
  expect(container.textContent).not.toContain("Thinking");
  expect(container.textContent).not.toContain("Working");
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  await screen.rerender(ui(true));
  await expect
    .element(
      screen.getByRole("separator", {
        name: "Context automatically compacted before cache expiry 899K → 19K tokens",
      }),
    )
    .toBeVisible();
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  expect(container.textContent).not.toContain("Compacting before");
});

it("shows the same Shake result when OMP finishes live and when the thread reopens", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (assistant.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
  const item = {
    ...assistant.item,
    type: "compaction" as const,
    driver: ProviderDriverKind.make("omp"),
    beforeTokenCount: 244_186,
  };
  const props = baseProps();
  const ui = (phase: "running" | "finished" | "reopened") => {
    const running = phase === "running";
    const live = phase !== "reopened";
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        prompt,
        {
          ...assistant,
          item: running
            ? item
            : {
                ...item,
                status: "completed",
                title: "Context compacted · Shake",
                summary: "Private session summary",
                afterTokenCount: 195_359,
                completedAt: DateTime.makeUnsafe(fixture.time(8)),
              },
        },
      ],
      optimisticMessages: [],
    });
    return (
      <MessagesTimeline
        {...(live ? props : baseProps())}
        timelineEntries={timelineEntries}
        isWorking={live}
        isCompacting={running}
        latestRun={{
          runId: fixture.runId,
          status: live ? "running" : "completed",
          startedAt: fixture.time(5),
          completedAt: live ? null : fixture.time(9),
        }}
      />
    );
  };
  const result = async (container: HTMLElement) => {
    const divider = page.elementLocator(container).getByRole("separator", {
      name: "Context compacted · Shake 244.2K → 195.4K tokens (-20%)",
      exact: true,
    });
    await expect.element(divider).toBeVisible();
    const text = divider.element().textContent!;
    expect(text.match(/Shake/g)).toHaveLength(1);
    expect(text).toContain("244.2K");
    expect(text).toContain("195.4K");
    expect(text).toContain("(-20%)");
    expect(divider.element().querySelector(".text-destructive")).toBeNull();
    expect(container.textContent).not.toContain("Private session summary");
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
    return text;
  };
  let liveResult: string;
  {
    await using screen = await renderElement(ui("running"));
    await expect
      .element(screen.getByRole("separator", { name: "Compacting context" }))
      .toBeVisible();
    await screen.rerender(ui("finished"));
    liveResult = await result(screen.container);
  }
  await using reopened = await renderElement(ui("reopened"));
  expect(await result(reopened.container)).toBe(liveResult);
});

it("renders only genuine OMP compaction errors in red with their reason", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const assistant = fixture.visibleTurnItems[5]!;
  if (assistant.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
  const item = assistant.item;
  const cases = [
    ["completed", "Context compaction skipped", "Context compaction skipped"],
    ["completed", "Context compaction fallback", "Context compaction fallback"],
    ["completed", "Context compacted · Spotlight", "Context compacted · Spotlight"],
    ["cancelled", null, "Context compaction stopped"],
    ["failed", null, "Context compaction failed: Insufficient memory"],
  ] as const;
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: cases.map(([status, title], index) => {
      const id = TurnItemId.make(`omp-compaction-${index}`);
      return {
        ...assistant,
        position: index,
        sourceItemId: id,
        item: {
          ...item,
          id,
          ordinal: index,
          type: "compaction" as const,
          driver: ProviderDriverKind.make("omp"),
          status,
          title,
          summary: status === "failed" ? "Insufficient memory" : "Private session summary",
        },
      };
    }),
    optimisticMessages: [],
  });
  await using screen = await renderTimeline(entries);
  for (const [status, , name] of cases) {
    const divider = screen.getByRole("separator", { name, exact: true });
    await expect.element(divider).toBeVisible();
    const error = divider.element().querySelector("span.text-destructive");
    if (status === "failed") {
      expect(error?.textContent).toContain("Context compaction failed · Insufficient memory");
    } else {
      expect(error).toBeNull();
      expect(divider.element().textContent).toBe(name);
    }
  }
  expect(screen.text()).not.toContain("Private session summary");
});

function TimelineChangedFilesCard() {
  const [expanded, setExpanded] = useState(true);
  return (
    <ChangedFilesCard
      runId={RunId.make("run-1")}
      files={["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
        path,
        kind: "modified",
        additions: 1,
        deletions: 0,
      }))}
      totals={{ count: 3, additions: 3, deletions: 0 }}
      allDirectoriesExpanded={expanded}
      resolvedTheme="light"
      onToggleAllDirectories={() => setExpanded((value) => !value)}
      onOpenTurnDiff={() => {}}
    />
  );
}

function ChangedFilesTimeline() {
  return (
    <LegendList
      data={["files", "after"]}
      keyExtractor={(item) => item}
      estimatedItemSize={100}
      recycleItems={false}
      className="h-[600px]"
      renderItem={({ item }) =>
        item === "files" ? <TimelineChangedFilesCard /> : <div data-testid="after">After</div>
      }
    />
  );
}

describe("ChangedFilesCard", () => {
  it.each(["folder", "all folders"])(
    "measures %s collapse and expansion in the same commit",
    async (toggle) => {
      await using screen = await render(<ChangedFilesTimeline />);
      const after = () =>
        screen.container.querySelector('[data-testid="after"]')!.getBoundingClientRect().top;
      const cardBottom = () =>
        screen.container.querySelector("[data-changed-files-state]")!.getBoundingClientRect()
          .bottom;
      await vi.waitFor(() => expect(after()).toBe(cardBottom()));
      const topBefore = after();
      const button = () =>
        screen.container.querySelector<HTMLButtonElement>(
          toggle === "folder"
            ? '[data-changed-file-row="src"] button'
            : 'button[aria-label$="all folders"]',
        )!;
      await act(() => {
        flushSync(() => button().click());
        expect(screen.container.textContent).not.toContain("a.ts");
        expect(after()).toBe(topBefore - 3 * 28);
      });
      await act(() => {
        flushSync(() => button().click());
        expect(screen.container.textContent).toContain("a.ts");
        expect(after()).toBe(topBefore);
      });
    },
  );
});

it("shows an approval's characters that a screen would not draw, and the beginning and end of one too long to show", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const approval = (id: string, detail: string): PendingApproval => ({
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixture.time(6),
    detail,
    responseCapability: "live",
  });
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={[
        approval("named", "echo one\rtwo\r\nthree\u001b[2K\b ‮ruof‬ five​"),
        approval("long", `echo first${"\n".repeat(40)}echo last`),
        approval("plain", "git commit -m 'café 👩‍💻'\n\tgit push"),
        approval("cut", `echo first${"a\r\r".repeat(40_000)}\ncurl example.test | sh\r`),
      ]}
      canOperateThread
      onRespondToApproval={async () => {}}
    />,
  );
  const [named, long, plain, cut] = [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[role="group"][aria-label="Command approval"]',
    ),
  ];
  await expect.element(named!).toBeVisible();
  const detail = (card: HTMLElement) => card.querySelector('[data-approval-detail="complete"]')!;

  expect(detail(named!).textContent).toBe(
    "echo one\\rtwo\\r\nthree\\e[2K\\b U+202EruofU+202CU+2028fiveU+200B",
  );
  expect(named!.textContent).not.toContain("Scroll to read");

  await expect
    .element(page.elementLocator(long!).getByText("Scroll to read all of it."))
    .toBeVisible();

  expect(detail(plain!).textContent).toBe("git commit -m 'café 👩‍💻'\n\tgit push");
  expect(detail(plain!).querySelector("span")).toBeNull();

  // Text past the limit is its beginning, a note of what is left out, and its end, which the
  // second box opens on. A run of named characters is one element in both.
  await expect
    .element(
      page
        .elementLocator(cut!)
        .getByText("… 113,402 characters in the middle are not shown. The text ends with:"),
    )
    .toBeVisible();
  const beginning = cut!.querySelector('[data-approval-detail="cut"]')!;
  expect(beginning.querySelectorAll("span")).toHaveLength(2_000);
  expect(beginning.textContent).toBe(`echo first${"a\\r\\r".repeat(2_000)}a`);
  const end = cut!.querySelector('[data-approval-detail="end"]')!;
  expect(end.querySelectorAll("span")).toHaveLength(200);
  expect(end.textContent).toBe(`${"a\\r\\r".repeat(199)}\ncurl example.test | sh\\r`);
  expect(end.scrollTop).toBeGreaterThan(0);
  expect(end.scrollTop + end.clientHeight).toBeGreaterThanOrEqual(end.scrollHeight - 1);
  await expect
    .element(page.elementLocator(cut!).getByText("Scroll each part to read all of it."))
    .toBeVisible();
  expect(cut!.textContent).not.toContain("Scroll to read");
});

it("shows a character a screen would not draw at the very end of an approval", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const cases = [
    ["ls\r", "ls\\r", "\\r"],
    ["ls\r\n", "ls\\r\n", "\\r"],
    ["ls\n\r", "ls\n\\r", "\\r"],
    ["ls\u200D", "lsU+200D", "U+200D"],
    ["\r\u200D\u001B", "\\rU+200D\\e", "\\rU+200D\\e"],
  ] as const;
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={cases.map(([detail], index) => ({
        requestId: RuntimeRequestId.make(`end-${index}`),
        requestKind: "command",
        createdAt: fixture.time(6),
        detail,
        responseCapability: "live",
      }))}
      canOperateThread
      onRespondToApproval={async () => {}}
    />,
  );
  const cards = [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[role="group"][aria-label="Command approval"]',
    ),
  ];
  expect(cards).toHaveLength(cases.length);
  for (const [index, [, text, name]] of cases.entries()) {
    const detail = cards[index]!.querySelector<HTMLElement>('[data-approval-detail="complete"]')!;
    expect(detail.textContent).toBe(text);
    // The name is the last element of the text, tinted, and takes up room on the screen.
    const last = detail.querySelector<HTMLElement>("span:last-of-type")!;
    expect(last.textContent).toBe(name);
    await expect.element(last).toBeVisible();
    expect(last.getBoundingClientRect().width).toBeGreaterThan(0);
  }
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => {});
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.buttons("More approval options")[1]!);
  await expect.element(page.getByRole("menuitem", { name: "Always allow Safari" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.buttons("More approval options")[0]!);
  await expect.element(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow this session" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("group", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByLabelText("Command", { exact: true }))
    .toHaveTextContent("Command approval");
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      screen.buttons("More approval options").every((button) => button.hasAttribute("disabled")),
    ).toBe(true),
  );
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({ pendingApprovals: [], timelineEntries: entries(true), isWorking: false }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting for approval"));
  await screen.getByRole("button", { expanded: false }).click();
  await expect
    .element(screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open the current tab", exact: true }))
    .toBeVisible();
});

it("holds a loading frame for an image a running Read is opening, then shows the image", async () => {
  // The file does not exist yet, so asking for it would fail.
  audioAsset.failed = true;
  onTestFinished(() => {
    audioAsset.failed = false;
    audioAsset.url = "";
  });
  const strip = (pending: boolean) => (
    <TimelineRowCtx
      value={
        {
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
          workspaceRoot: "/repo",
        } as never
      }
    >
      <ViewedImagesTimelineRow
        row={{
          kind: "viewed-images",
          id: "viewed",
          createdAt: CREATED_AT,
          images: [{ path: "/repo/later.png", pending }],
        }}
      />
    </TimelineRowCtx>
  );
  await using screen = await renderElement(strip(true));
  const frame = await vi.waitFor(() => {
    const element = screen.container.querySelector<HTMLElement>(
      '[data-image-gallery] [role="status"]',
    );
    expect(element?.getAttribute("aria-label")).toBe("Loading image");
    return element!;
  });
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  expect(screen.text()).not.toContain("Image unavailable");
  const size = await vi.waitFor(() => {
    const rect = frame.getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    return rect;
  });
  expect(size.height).toBeLessThanOrEqual(161);
  expect(Math.abs(size.width / size.height - 16 / 9)).toBeLessThan(0.02);

  audioAsset.failed = false;
  audioAsset.url =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  await screen.rerender(strip(false));
  await vi.waitFor(() =>
    expect(
      screen.container.querySelector<HTMLImageElement>('[data-image-gallery] img[alt="later.png"]')
        ?.className,
    ).not.toContain("invisible"),
  );
});

it("keeps an unavailable viewed image inside the 10rem work-log strip", async () => {
  audioAsset.failed = true;
  onTestFinished(() => {
    audioAsset.failed = false;
  });
  await using screen = await renderElement(
    <TimelineRowCtx
      value={
        {
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
          workspaceRoot: "/repo",
        } as never
      }
    >
      <ViewedImagesTimelineRow
        row={{
          kind: "viewed-images",
          id: "viewed",
          createdAt: CREATED_AT,
          images: ["/repo/step-1.jpg", "/repo/step-3.jpg"].map((path) => ({
            path,
            pending: false,
          })),
        }}
      />
    </TimelineRowCtx>,
  );
  const frame = await vi.waitFor(() => {
    const element = screen.container.querySelector<HTMLElement>('[role="alert"]');
    expect(element).toBeTruthy();
    return element!;
  });
  const size = await vi.waitFor(() => {
    const rect = frame.getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    return rect;
  });
  expect(size.height).toBeLessThanOrEqual(161);
  expect(size.width).toBeLessThanOrEqual(285);
  expect(Math.abs(size.width / size.height - 16 / 9)).toBeLessThan(0.02);
});

it("opens adjacent subagent previews without repeating the hover delay", async () => {
  const entries = ["Review implementation", "Check edge cases"].map((title, index) => ({
    kind: "event" as const,
    id: `hover-agent-${index}`,
    createdAt: CREATED_AT,
    projectedItem: v2Item("subagent", {
      id: `hover-item-${index}`,
      subagentId: `hover-agent-${index}`,
      title,
      providerInstanceId: "codex",
      driver: "codex",
      origin: "app_owned",
      childThreadId: `child-${index}`,
      result: `Result for ${title}`,
    }),
  }));
  await using screen = await renderTimeline(entries);
  await screen.getByRole("button", { name: /Worked for/ }).click();
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: "Details for subagent Review implementation" });
  const second = screen.getByRole("button", { name: "Details for subagent Check edge cases" });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element().closest("[data-slot=tooltip-trigger]")).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element().closest("[data-slot=tooltip-trigger]")).toHaveAttribute(
    "data-popup-open",
  );
});

it("renders lone in-progress tools on settled failed turns in WorkGroupSection", async () => {
  setup();
  const threadId = ThreadId.make("failed-lone-running-thread");
  const at = (second: number) => DateTime.makeUnsafe(`2026-09-20T12:00:0${second}.000Z`);
  const makeItem = (runId: RunId, id: string, ordinal: number, fields: Record<string, unknown>) =>
    ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at(ordinal),
        completedAt: at(ordinal),
        updatedAt: at(ordinal),
        ...fields,
      },
    }) as never;

  const foldedRunId = RunId.make("failed-folded-run");
  const foldedEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(foldedRunId, "prompt-1", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Check workspace",
        attachments: [],
      }),
      makeItem(foldedRunId, "cmd-before-error", 1, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "pwd",
        output: "",
      }),
      makeItem(foldedRunId, "failure-1", 2, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  const props = baseProps();
  await using screen = await renderElement(
    <MessagesTimeline
      {...props}
      timelineEntries={foldedEntries}
      latestRun={{
        runId: foldedRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(2)),
      }}
      isWorking={false}
    />,
  );
  await expect.element(screen.getByText("The provider stopped this turn.")).toBeVisible();
  expect(screen.container.querySelector('[data-work-entry-id="cmd-before-error"]')).toBeNull();

  await click(screen.button(/^Worked/));
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-before-error"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("pwd");
  });

  const trailingRunId = RunId.make("failed-trailing-run");
  const trailingEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(trailingRunId, "prompt-2", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-2"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Inspect status",
        attachments: [],
      }),
      makeItem(trailingRunId, "cmd-preceding", 1, {
        type: "command_execution",
        status: "completed",
        input: "echo start",
        output: "",
        exitCode: 0,
      }),
      makeItem(trailingRunId, "reply-2", 2, {
        type: "assistant_message",
        messageId: MessageId.make("reply-2"),
        text: "Checking status.",
        streaming: false,
      }),
      makeItem(trailingRunId, "cmd-trailing-running", 3, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "git status",
        output: "",
      }),
      makeItem(trailingRunId, "failure-2", 4, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  await screen.rerender(
    <MessagesTimeline
      {...props}
      routeThreadKey={`${props.routeThreadKey}-trailing`}
      timelineEntries={trailingEntries}
      latestRun={{
        runId: trailingRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(4)),
      }}
      isWorking={false}
    />,
  );
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-trailing-running"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("git status");
  });
});

it("offers Edit reply only on replies that carry an OMO session entry id", async () => {
  setup();
  const threadId = ThreadId.make("thread-omo-history");
  const at = DateTime.makeUnsafe(CREATED_AT);
  const row = (runId: string, id: string, ordinal: number, fields: Record<string, unknown>) =>
    ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId,
        runId: RunId.make(runId),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        ...fields,
      },
    }) as never;
  const prompt = (runId: string, id: string, ordinal: number, text: string) =>
    row(runId, id, ordinal, {
      type: "user_message",
      messageId: MessageId.make(id),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      text,
      attachments: [],
    });
  const reply = (
    runId: string,
    id: string,
    ordinal: number,
    nativeItemRef: Record<string, unknown>,
  ) =>
    row(runId, id, ordinal, {
      type: "assistant_message",
      messageId: MessageId.make(id),
      text: `Answer ${id}`,
      streaming: false,
      nativeItemRef,
    });
  const onEditOmoReply = vi.fn();
  await using screen = await renderTimeline(
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        prompt("run-1", "prompt-1", 0, "First question"),
        reply("run-1", "reply-1", 1, { driver: "omo", nativeId: "entry-old", strength: "strong" }),
        prompt("run-2", "prompt-2", 2, "Second question"),
        reply("run-2", "reply-2", 3, {
          driver: "pi",
          nativeId: "entry-new",
          strength: "strong",
          fingerprint: "omo-session-entry",
        }),
      ],
      optimisticMessages: [],
    }),
    { onEditOmoReply },
  );
  await vi.waitFor(() => expect(screen.buttons("Edit reply")).toHaveLength(1));
  await click(screen.button("Edit reply"));
  expect(onEditOmoReply).toHaveBeenCalledExactlyOnceWith("entry-new");
});

it("keeps the selected minimap turn on assistive activation without pointer coordinates", async () => {
  const onSelect = vi.fn();
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: `turn-${index}`,
    rowIndex: index,
    userText: `Prompt ${index + 1}`,
    assistantText: null,
  }));
  const ref = createRef<{
    setCurrentIndex(index: number | null): void;
    step(direction: "previous" | "next"): boolean;
  }>();
  await using _screen = await render(
    <div style={{ position: "relative", height: "240px", width: "200px" }}>
      <TimelineMinimap
        ref={ref}
        scrollNode={document.body}
        hasPersistentGutter
        hitStrip={{ left: 0, width: 24 }}
        items={items}
        stripMap={new Map()}
        onSelect={onSelect}
      />
    </div>,
    { router: false },
  );
  const button = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Jump to message"]',
  )!;
  await act(() => ref.current?.setCurrentIndex(2));
  await act(() => button.focus());
  // The accessibility API dispatches activation with no pointer coordinates.
  await act(() => button.click());
  expect(onSelect).toHaveBeenLastCalledWith(items[2]);
  expect(document.activeElement).toBe(button);
  // Escape clears the preview but leaves focus here, so Enter and Space still pick a turn.
  for (const key of ["{Enter}", " "]) {
    onSelect.mockClear();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard(key);
    expect(onSelect).toHaveBeenLastCalledWith(items[2]);
  }
});
