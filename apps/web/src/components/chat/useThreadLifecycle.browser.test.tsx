import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  switchRef: (async () => undefined) as (input: unknown) => Promise<unknown>,
  unsettle: async () => ({ _tag: "Success", value: undefined }),
  threadActions: {} as Record<string, unknown>,
  shell: null as EnvironmentThreadShell | null,
  markThreadVisited: (() => undefined) as (ref: unknown, visitedAt: string) => void,
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => (input: unknown) => state.switchRef(input)) as never,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => state.unsettle) as never,
}));

vi.mock(import("../../hooks/useThreadActions"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadActions: (() => state.threadActions) as never,
  useMarkThreadVisited: (() => (ref: unknown, visitedAt: string) =>
    state.markThreadVisited(ref, visitedAt)) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useChildThreadInputs: (() => []) as never,
  readThreadShell: (() => state.shell) as never,
}));

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useThreadLifecycle } from "./useThreadLifecycle";

const environmentId = EnvironmentId.make("environment:test");

function setup() {
  state.switchRef = async () => undefined;
  state.unsettle = async () => ({ _tag: "Success", value: undefined });
  state.threadActions = {};
  state.shell = null;
  state.markThreadVisited = () => undefined;
}

function threadInput(threadId: string, branch: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const thread = { id: ref.threadId, environmentId, branch, worktreePath: null };
  return {
    routeThreadKey: scopedThreadKey(ref),
    activeThread: thread as never,
    activeThreadId: ref.threadId,
    activeThreadRef: ref,
    threadDetailRef: ref,
    activeThreadKey: scopedThreadKey(ref),
    localCheckoutBranchMismatch: { threadBranch: branch, currentBranch: "main" },
  };
}

type ThreadInput = ReturnType<typeof threadInput>;
type Shortcuts = ReturnType<typeof useThreadLifecycle>["shortcuts"];

function RestoreBranchHarness(props: {
  readonly thread: ThreadInput;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly refreshGitStatus: () => void;
  readonly focusComposer: () => void;
  readonly shell?: EnvironmentThreadShell;
  readonly onShortcuts?: (shortcuts: Shortcuts) => void;
  readonly resetLocalDispatch?: () => void;
  readonly setThreadError?: (threadId: ThreadId | null, error: string | null) => void;
}) {
  const lifecycle = useThreadLifecycle({
    ...props.thread,
    environmentId,
    currentRouteThreadKeyRef: props.currentRouteThreadKeyRef,
    canOperateThread: true,
    clientSettingsHydrated: true,
    activeThreadShell: props.shell ?? null,
    threadDriver: null,
    limitRecoveryHoldsSnooze: false,
    activeLatestRun: null as never,
    activeProjectCwd: "/repo",
    serverConfig: props.shell ? ({} as never) : null,
    runtimeMode: "full-access" as never,
    isWorking: false,
    pendingBackgroundTasks: [],
    turnItems: [],
    activePendingApproval: null as never,
    activePendingUserInput: null as never,
    gitStatusQuery: { refresh: props.refreshGitStatus },
    nowMinute: "",
    composerRef: {
      current: {
        focusAtEnd: props.focusComposer,
        getSendContext: () => ({ providerAvailable: true, selectedModelSelection: null }),
      },
    } as never,
    composerDraftTarget: { kind: "thread", ref: props.thread.activeThreadRef } as never,
    sendInFlightRef: { current: false },
    setOptimisticUserMessages: () => undefined,
    setThreadError: props.setThreadError ?? (() => undefined),
    clearUsageLimitsFor: () => undefined,
    beginLocalDispatch: () => undefined,
    resetLocalDispatch: props.resetLocalDispatch ?? (() => undefined),
    scrollToEnd: () => undefined,
    persistThreadSettingsForNextTurn: async () => ({ _tag: "Success", value: undefined }) as never,
  });
  props.onShortcuts?.(lifecycle.shortcuts);
  return (
    <>
      {lifecycle.childInputNow?.description}
      {lifecycle.childInputNow?.actions}
      {lifecycle.workNow?.actions}
      <button
        type="button"
        disabled={lifecycle.isRestoringThreadBranch}
        onClick={lifecycle.handleSwitchCheckoutToThreadStable}
      >
        {lifecycle.isRestoringThreadBranch ? "Restoring..." : "Restore branch"}
      </button>
      <button
        type="button"
        onClick={() => void lifecycle.sendStandaloneCommand("/goal clear", "Failed")}
      >
        Clear goal
      </button>
    </>
  );
}

it.each(["a", "b", "navigation"] as const)(
  "isolates restore completion and queued focus for %s",
  async (scenario) => {
    const first = scenario === "b" ? "b" : "a";
    setup();
    const completions: Array<(result: unknown) => void> = [];
    const switchRef = vi.fn(() => new Promise<unknown>((resolve) => completions.push(resolve)));
    state.switchRef = switchRef;
    const threadA = threadInput("thread:a", "feature-a");
    const threadB = threadInput("thread:b", "feature-b");
    const currentRouteThreadKeyRef = { current: threadA.routeThreadKey };
    const refreshGitStatus = vi.fn();
    const focusComposer = vi.fn();
    const harness = (thread: ThreadInput) => (
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={currentRouteThreadKeyRef}
        refreshGitStatus={refreshGitStatus}
        focusComposer={focusComposer}
      />
    );
    await using screen = await render(harness(threadA));
    const focusFrames: FrameRequestCallback[] = [];
    using _frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      focusFrames.push(callback);
      return 0;
    });

    await page.getByRole("button", { name: "Restore branch" }).click();
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();

    // ChatView stays mounted across server threads, so the hook sees thread B in place.
    currentRouteThreadKeyRef.current = threadB.routeThreadKey;
    await screen.rerender(harness(threadB));
    await expect.element(page.getByRole("button", { name: "Restore branch" })).toBeEnabled();
    await page.getByRole("button", { name: "Restore branch" }).click();
    expect(switchRef).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: { cwd: "/repo", refName: "feature-b" } }),
    );

    // Back on thread A, its own restore is still pending, so it can't start a second one.
    currentRouteThreadKeyRef.current = threadA.routeThreadKey;
    await screen.rerender(harness(threadA));
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();
    currentRouteThreadKeyRef.current = threadB.routeThreadKey;
    await screen.rerender(harness(threadB));

    const completed = first === "a" ? threadA : threadB;
    const pending = first === "a" ? threadB : threadA;
    currentRouteThreadKeyRef.current = pending.routeThreadKey;
    await screen.rerender(harness(pending));
    completions[first === "a" ? 0 : 1]!({
      _tag: "Success",
      value: { refName: completed.localCheckoutBranchMismatch.threadBranch },
    });
    await vi.waitFor(() => expect(refreshGitStatus).toHaveBeenCalledOnce());
    expect(focusComposer).not.toHaveBeenCalled();
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();
    expect(switchRef).toHaveBeenCalledTimes(2);

    completions[first === "a" ? 1 : 0]!({
      _tag: "Success",
      value: { refName: pending.localCheckoutBranchMismatch.threadBranch },
    });
    await expect.element(page.getByRole("button", { name: "Restore branch" })).toBeEnabled();
    expect(refreshGitStatus).toHaveBeenCalledTimes(2);
    expect(focusComposer).not.toHaveBeenCalled();
    expect(focusFrames).toHaveLength(1);
    if (scenario === "navigation") {
      currentRouteThreadKeyRef.current = completed.routeThreadKey;
      await screen.rerender(harness(completed));
    }
    focusFrames[0]!(0);
    expect(focusComposer).toHaveBeenCalledTimes(scenario === "navigation" ? 0 : 1);
  },
);

it.each(["thread.settle", "thread.pin"] as const)(
  "does not toggle back when the %s shortcut is held down",
  async (command) => {
    setup();
    const unsettle = vi.fn(async () => ({ _tag: "Success", value: undefined }));
    state.unsettle = unsettle;
    const settleThread = vi.fn(async () => ({ _tag: "Success", value: undefined }));
    const pinThread = vi.fn(async () => ({ _tag: "Success", value: undefined }));
    const confirmAndUnpinThread = vi.fn(async () => ({ _tag: "Success", value: undefined }));
    state.threadActions = { settleThread, pinThread, confirmAndUnpinThread };
    const thread = threadInput("thread:a", "main");
    let shortcuts: Shortcuts | undefined;
    const harness = (shell: Partial<EnvironmentThreadShell>) => (
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={{ current: thread.routeThreadKey }}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
        shell={makeThreadFixture({ id: thread.activeThreadId, environmentId, ...shell })}
        onShortcuts={(latest) => {
          shortcuts = latest;
        }}
      />
    );
    await using screen = await render(harness({}));
    const press = (repeat: boolean) =>
      shortcuts![command]({
        event: new KeyboardEvent("keydown", { key: "s", shiftKey: true, repeat }),
        terminalFocusOwner: null,
      });
    expect(press(false)).toBeUndefined();
    await screen.rerender(
      harness(
        command === "thread.settle"
          ? { settledOverride: "settled" }
          : { pinnedAt: "2026-01-01T00:00:00.000Z" },
      ),
    );
    // The key is still held, so the browser keeps sending repeats; they are consumed only.
    expect(press(true)).toBeUndefined();
    expect(command === "thread.settle" ? settleThread : pinThread).toHaveBeenCalledOnce();
    expect(unsettle).not.toHaveBeenCalled();
    expect(confirmAndUnpinThread).not.toHaveBeenCalled();
  },
);

it("leaves settle and pin shortcuts to the open menu", async () => {
  setup();
  const settleThread = vi.fn(async () => ({ _tag: "Success", value: undefined }));
  const pinThread = vi.fn(async () => ({ _tag: "Success", value: undefined }));
  state.threadActions = { settleThread, pinThread };
  const thread = threadInput("thread:a", "main");
  let shortcuts: Shortcuts | undefined;
  await using screen = await render(
    <>
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={{ current: thread.routeThreadKey }}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
        shell={makeThreadFixture({ id: thread.activeThreadId, environmentId })}
        onShortcuts={(latest) => (shortcuts = latest)}
      />
      <Menu>
        <MenuTrigger render={<button type="button" />}>Actions</MenuTrigger>
        <MenuPopup>
          <MenuItem>Item</MenuItem>
        </MenuPopup>
      </Menu>
    </>,
  );
  await screen.getByRole("button", { name: "Actions" }).click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  for (const command of ["thread.settle", "thread.pin"] as const) {
    const event = new KeyboardEvent("keydown");
    expect(shortcuts![command]({ event, terminalFocusOwner: null })).toBe(false);
  }
  expect(settleThread).not.toHaveBeenCalled();
  expect(pinThread).not.toHaveBeenCalled();
});

it.each([
  { switchThread: false, resets: 1 },
  { switchThread: true, resets: 0 },
])(
  "a failed goal command resets the local send only on its own thread (switch: $switchThread)",
  async ({ switchThread, resets }) => {
    setup();
    const completions: Array<(result: unknown) => void> = [];
    state.unsettle = vi.fn(() => new Promise((resolve) => completions.push(resolve))) as never;
    const resetLocalDispatch = vi.fn();
    const setThreadError = vi.fn();
    const threadA = threadInput("thread:a", "main");
    const threadB = threadInput("thread:b", "main");
    const currentRouteThreadKeyRef = { current: threadA.routeThreadKey };
    const harness = (thread: ThreadInput) => (
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={currentRouteThreadKeyRef}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
        resetLocalDispatch={resetLocalDispatch}
        setThreadError={setThreadError}
      />
    );
    await using screen = await render(harness(threadA));
    await page.getByRole("button", { name: "Clear goal" }).click();
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    if (switchThread) {
      // ChatView stays mounted, so thread B's own send shares this local dispatch state.
      currentRouteThreadKeyRef.current = threadB.routeThreadKey;
      await screen.rerender(harness(threadB));
    }
    completions[0]!({ _tag: "Failure", cause: Cause.fail(new Error("clear failed")) });
    await vi.waitFor(() =>
      expect(setThreadError).toHaveBeenLastCalledWith(threadA.activeThreadId, "clear failed"),
    );
    expect(resetLocalDispatch).toHaveBeenCalledTimes(resets);
  },
);

it.each([
  { lastVisitedAt: "2026-01-01T12:00:00.000Z", marks: "unread" },
  { lastVisitedAt: "2026-01-01T09:00:00.000Z", marks: "read" },
] as const)("toggles the thread's read status from the shortcut ($marks)", async (input) => {
  setup();
  const markThreadUnread = vi.fn();
  const markThreadVisited = vi.fn();
  state.threadActions = { markThreadUnread };
  state.markThreadVisited = markThreadVisited;
  const thread = threadInput("thread:a", "main");
  const shell = {
    ...makeThreadFixture({ id: thread.activeThreadId, environmentId }),
    updatedAt: "2026-01-01T10:00:00.000Z",
    lastVisitedAt: input.lastVisitedAt,
    latestRun: {
      runId: "run:a",
      status: "completed",
      completedAt: "2026-01-01T10:00:00.000Z",
    },
  } as never as EnvironmentThreadShell;
  state.shell = shell;
  let shortcuts: Shortcuts | undefined;
  await using _screen = await render(
    <RestoreBranchHarness
      thread={thread}
      currentRouteThreadKeyRef={{ current: thread.routeThreadKey }}
      refreshGitStatus={() => undefined}
      focusComposer={() => undefined}
      shell={shell}
      onShortcuts={(latest) => (shortcuts = latest)}
    />,
  );
  const press = (repeat: boolean) =>
    shortcuts!["thread.toggleRead"]({
      event: new KeyboardEvent("keydown", { key: "u", repeat }),
      terminalFocusOwner: null,
    });
  expect(press(false)).toBeUndefined();
  expect(press(true)).toBeUndefined();
  if (input.marks === "unread") {
    expect(markThreadUnread).toHaveBeenCalledExactlyOnceWith(thread.activeThreadRef);
    expect(markThreadVisited).not.toHaveBeenCalled();
  } else {
    expect(markThreadVisited).toHaveBeenCalledExactlyOnceWith(
      thread.activeThreadRef,
      "2026-01-01T10:00:00.000Z",
    );
    expect(markThreadUnread).not.toHaveBeenCalled();
  }
});

it("leaves the read toggle to a thread whose latest run cannot be marked unread", async () => {
  setup();
  const markThreadUnread = vi.fn();
  state.threadActions = { markThreadUnread };
  const thread = threadInput("thread:a", "main");
  state.shell = makeThreadFixture({ id: thread.activeThreadId, environmentId });
  let shortcuts: Shortcuts | undefined;
  await using _screen = await render(
    <RestoreBranchHarness
      thread={thread}
      currentRouteThreadKeyRef={{ current: thread.routeThreadKey }}
      refreshGitStatus={() => undefined}
      focusComposer={() => undefined}
      shell={state.shell}
      onShortcuts={(latest) => (shortcuts = latest)}
    />,
  );
  expect(
    shortcuts!["thread.toggleRead"]({
      event: new KeyboardEvent("keydown", { key: "u" }),
      terminalFocusOwner: null,
    }),
  ).toBe(false);
  expect(markThreadUnread).not.toHaveBeenCalled();
});
