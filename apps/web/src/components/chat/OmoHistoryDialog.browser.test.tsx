import {
  EnvironmentId,
  OrchestrationV2OmoHistoryError,
  ThreadId,
  type OrchestrationV2OmoHistoryAction,
  type OrchestrationV2OmoHistoryResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  history: vi.fn(),
  toast: vi.fn(),
  runtime: null as { readonly status: string; readonly activeRunId: string | null } | null,
}));

vi.mock(import("../../state/threads"), () => ({
  threadEnvironment: { omoHistory: "omoHistory" } as never,
}));
vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => state.history) as never,
}));
vi.mock(import("../../state/entities"), () => ({
  useThreadShell: (() => ({ runtime: state.runtime })) as never,
}));
vi.mock(import("../ui/toast"), () => ({
  stackedThreadToast: ((toast: unknown) => toast) as never,
  toastManager: { add: state.toast } as never,
}));

import "~/index.css";

import { setLanguagePreference } from "../../i18n";
import { act, render } from "../../../test/render";
import { OmoHistoryDialogHost } from "../LazyRootDialogs";
import { openOmoHistoryDialog, useOmoHistoryDialogRequest } from "./omoHistoryDialogStore";

type HistorySnapshot = Extract<OrchestrationV2OmoHistoryResult, { type: "history" }>;

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const messages: HistorySnapshot["messages"] = [
  { id: "u1", role: "user", text: "Plan the migration" },
  { id: "a1", role: "assistant", text: "First draft of the plan" },
  { id: "u2", role: "user", text: "Tighten it" },
  { id: "a2", role: "assistant", text: "Tight plan\nwith a second line" },
];

function snapshot(overrides: Partial<HistorySnapshot> = {}): HistorySnapshot {
  return {
    type: "history",
    outcome: "inspected",
    leafId: "a2",
    messages,
    branches: [
      { entryId: "a2", label: "Tight plan with a second line" },
      { entryId: "b1", label: "Older plan" },
    ],
    canContinue: true,
    ...overrides,
  };
}

const success = (value: OrchestrationV2OmoHistoryResult) => AsyncResult.success(value);
const failure = (message: string) =>
  AsyncResult.failure(Cause.fail(new OrchestrationV2OmoHistoryError({ message })));
const sent = (action: OrchestrationV2OmoHistoryAction) => ({
  environmentId: threadRef.environmentId,
  input: { threadId: threadRef.threadId, action },
});

function historyScope() {
  useOmoHistoryDialogRequest.setState({ request: null });
  return {
    [Symbol.dispose]() {
      state.history.mockReset();
      state.toast.mockReset();
      state.runtime = null;
      useOmoHistoryDialogRequest.setState({ request: null });
    },
  };
}

async function openHistory(editEntryId?: string) {
  const screen = await render(<OmoHistoryDialogHost />);
  await act(() => openOmoHistoryDialog(threadRef, editEntryId));
  return screen;
}

const replyItem = (text: string) => page.getByRole("listitem").filter({ hasText: text });

it("edits a reply by its entry id with the full reply text and keeps branch positions", async () => {
  using _history = historyScope();
  state.history.mockResolvedValueOnce(success(snapshot())).mockResolvedValueOnce(
    success(
      snapshot({
        outcome: "edited",
        leafId: "a3",
        messages: [...messages.slice(0, 3), { id: "a3", role: "assistant", text: "Edited plan" }],
        branches: [
          { entryId: "a3", label: "Edited plan" },
          { entryId: "b1", label: "Older plan" },
          { entryId: "a2", label: "Tight plan with a second line" },
        ],
      }),
    ),
  );
  await using _screen = await openHistory();
  await expect.element(page.getByRole("heading", { name: "Session history" })).toBeVisible();
  await expect.element(page.getByText("Branch 1 of 2")).toBeVisible();
  await expect
    .element(page.getByText(/Switching branches changes only the conversation context/))
    .toBeVisible();
  await replyItem("Tight plan").getByRole("button", { name: "Edit reply" }).click();
  const editor = page.getByRole("textbox", { name: "Reply text" });
  await expect.element(editor).toHaveValue("Tight plan\nwith a second line");
  await editor.fill("Edited plan");
  await page.getByRole("button", { name: "Save reply" }).click();
  await expect
    .element(page.getByText("Reply edited. The original reply stays on its own branch."))
    .toBeVisible();
  expect(state.history).toHaveBeenNthCalledWith(1, sent({ type: "inspect" }));
  expect(state.history).toHaveBeenNthCalledWith(
    2,
    sent({ type: "edit", entryId: "a2", text: "Edited plan", expectedLeafId: "a2" }),
  );
  await expect.element(page.getByText("Branch 3 of 3")).toBeVisible();
  await expect.element(replyItem("Edited plan")).toBeVisible();
  expect(page.getByRole("textbox", { name: "Reply text" }).query()).toBeNull();
});

it("reports unchanged and cancelled edits without closing the editor", async () => {
  using _history = historyScope();
  state.history
    .mockResolvedValueOnce(success(snapshot()))
    .mockResolvedValueOnce(success(snapshot({ outcome: "unchanged" })))
    .mockResolvedValueOnce(success(snapshot({ outcome: "cancelled" })));
  await using _screen = await openHistory();
  await replyItem("First draft").getByRole("button", { name: "Edit reply" }).click();
  await page.getByRole("button", { name: "Save reply" }).click();
  await expect
    .element(page.getByText("Nothing changed: the reply already has this text."))
    .toBeVisible();
  await expect.element(page.getByRole("textbox", { name: "Reply text" })).toBeVisible();
  await page.getByRole("button", { name: "Save reply" }).click();
  await expect
    .element(page.getByText("An extension cancelled this change. Nothing was written."))
    .toBeVisible();
  expect(state.history).toHaveBeenLastCalledWith(
    sent({ type: "edit", entryId: "a1", text: "First draft of the plan", expectedLeafId: "a2" }),
  );
});

it("resyncs after a failed change and says when the conversation moved", async () => {
  using _history = historyScope();
  const moved = snapshot({
    leafId: "a4",
    messages: [
      ...messages,
      { id: "u3", role: "user", text: "Another turn" },
      { id: "a4", role: "assistant", text: "Newest reply" },
    ],
    branches: [
      { entryId: "a4", label: "Newest reply" },
      { entryId: "b1", label: "Older plan" },
    ],
  });
  state.history
    .mockResolvedValueOnce(success(snapshot()))
    .mockResolvedValueOnce(failure("[stale_leaf] The session leaf moved"))
    .mockResolvedValueOnce(success(moved))
    .mockResolvedValueOnce(failure("Wait for the checkpoint rollback to finish."))
    .mockResolvedValueOnce(success(moved));
  await using _screen = await openHistory();
  await replyItem("Tight plan").getByRole("button", { name: "Edit reply" }).click();
  await page.getByRole("textbox", { name: "Reply text" }).fill("Rewritten plan");
  await page.getByRole("button", { name: "Save reply" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "The conversation changed before this change was applied. History was refreshed; review it and try again.",
    );
  await expect.element(replyItem("Newest reply")).toBeVisible();
  expect(state.history).toHaveBeenNthCalledWith(3, sent({ type: "inspect" }));
  await page.getByRole("button", { name: "Save reply" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("History was not changed. Wait for the checkpoint rollback to finish.");
  expect(state.history).toHaveBeenNthCalledWith(
    4,
    sent({ type: "edit", entryId: "a2", text: "Rewritten plan", expectedLeafId: "a4" }),
  );
  expect(state.history).toHaveBeenCalledTimes(5);
});

it("keeps history read-only while the thread is busy", async () => {
  using _history = historyScope();
  state.runtime = { status: "running", activeRunId: "run-1" };
  state.history.mockResolvedValue(success(snapshot()));
  await using _screen = await openHistory();
  await expect
    .element(page.getByText("Wait for the current turn to finish before changing history."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Next branch" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Previous branch" })).toBeDisabled();
  await replyItem("Tight plan").getByRole("button", { name: "Edit reply" }).click();
  await expect.element(page.getByRole("button", { name: "Save reply" })).toBeDisabled();
  expect(
    state.history.mock.calls.every(([request]) => request.input.action.type === "inspect"),
  ).toBe(true);
});

it("cycles branch tips with position and count, starting from an empty branch", async () => {
  using _history = historyScope();
  const tips = [
    { entryId: "archive-1", label: "Archived plan" },
    { entryId: "b1", label: "Older plan" },
  ];
  state.history
    .mockResolvedValueOnce(
      success(snapshot({ leafId: null, messages: [], branches: tips, canContinue: false })),
    )
    .mockResolvedValueOnce(
      success(
        snapshot({
          outcome: "navigated",
          leafId: "archive-1",
          messages: [{ id: "archive-1", role: "assistant", text: "Archived plan" }],
          branches: tips,
        }),
      ),
    )
    .mockResolvedValueOnce(
      success(
        snapshot({
          outcome: "navigated",
          leafId: "b1",
          messages: [{ id: "b1", role: "assistant", text: "Older plan" }],
          branches: [tips[1]!, tips[0]!],
        }),
      ),
    );
  await using _screen = await openHistory();
  await expect.element(page.getByText("No branch selected")).toBeVisible();
  await expect.element(page.getByText("This branch has no messages yet.")).toBeVisible();
  expect(page.getByRole("button", { name: "Continue" }).query()).toBeNull();
  await page.getByRole("button", { name: "Next branch" }).click();
  await expect.element(page.getByText("Branch 1 of 2")).toBeVisible();
  await expect
    .element(page.getByText("Switched branch. Workspace files were not changed."))
    .toBeVisible();
  await page.getByRole("button", { name: "Next branch" }).click();
  await expect.element(page.getByText("Branch 2 of 2")).toBeVisible();
  expect(state.history.mock.calls.map(([request]) => request.input.action)).toEqual([
    { type: "inspect" },
    { type: "resume", entryId: "archive-1", expectedLeafId: null },
    { type: "resume", entryId: "b1", expectedLeafId: "archive-1" },
  ]);
});

it("continues from the last reply and hands the run to the thread", async () => {
  using _history = historyScope();
  state.history
    .mockResolvedValueOnce(success(snapshot()))
    .mockResolvedValueOnce(success(snapshot({ outcome: "continued" })));
  await using _screen = await openHistory();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(state.history).toHaveBeenLastCalledWith(sent({ type: "continue", expectedLeafId: "a2" }));
  expect(state.toast).toHaveBeenCalledWith({
    type: "success",
    title: "Continuing from the last reply.",
  });
});

it("edits a timeline reply only after history confirms its entry", async () => {
  using _history = historyScope();
  state.history.mockResolvedValue(success(snapshot()));
  {
    await using _screen = await openHistory("a1");
    await expect
      .element(page.getByRole("textbox", { name: "Reply text" }))
      .toHaveValue("First draft of the plan");
  }
  useOmoHistoryDialogRequest.setState({ request: null });
  await using _screen = await openHistory("missing-entry");
  await expect
    .element(page.getByText("That reply is no longer on the active branch."))
    .toBeVisible();
  expect(page.getByRole("textbox", { name: "Reply text" }).query()).toBeNull();
});

it("downloads the exported session as an HTML attachment", async () => {
  using _history = historyScope();
  using create = vi.spyOn(URL, "createObjectURL");
  let download: { readonly name: string; readonly url: string } | undefined;
  using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    download = { name: this.download, url: this.href };
  });
  const html = "<!doctype html><title>Session</title>";
  state.history
    .mockResolvedValueOnce(success(snapshot()))
    .mockResolvedValueOnce(success({ type: "export", html }));
  await using _screen = await openHistory();
  await page.getByRole("button", { name: "Export HTML" }).click();
  await expect.poll(() => download?.name).toBe("session-thread.html");
  const blob = create.mock.calls[0]![0] as Blob;
  expect(download?.url).toBe(create.mock.results[0]!.value);
  expect(blob.type).toBe("text/html;charset=utf-8");
  expect(await blob.text()).toBe(html);
  expect(state.history).toHaveBeenLastCalledWith(sent({ type: "export" }));
  expect(state.toast).toHaveBeenCalledWith({ type: "success", title: "HTML export downloaded" });
});

it("renders the history controls in Chinese", async () => {
  using _history = historyScope();
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  state.history.mockResolvedValue(success(snapshot()));
  await using _screen = await openHistory();
  await expect.element(page.getByRole("heading", { name: "会话历史" })).toBeVisible();
  await expect.element(page.getByText("分支 1/2")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "继续" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "导出 HTML" })).toBeVisible();
  await expect
    .element(replyItem("Tight plan").getByRole("button", { name: "编辑回复" }))
    .toBeVisible();
});
