import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import {
  BrowserSettingsReadError,
  type OpenPreviewMutation,
} from "../../browser/openFileInPreview";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { resetPreviewStateForTests } from "../../previewStateStore";
import {
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { toastManager } from "../ui/toast";
import { openBrowserSurface, toggleBrowserPanel } from "./browserOpening";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("browser-opening"));
const otherThread = scopeThreadRef(
  EnvironmentId.make("local"),
  ThreadId.make("other-browser-opening"),
);

type OpenResult = AtomCommandResult<PreviewSessionSnapshot, unknown>;
type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function previewSnapshot(ref: ScopedThreadRef, tabId: string): PreviewSessionSnapshot {
  return {
    threadId: ref.threadId,
    tabId,
    navStatus: { _tag: "Idle" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-06-11T23:00:00.000Z",
  };
}

const success = (snapshot: PreviewSessionSnapshot): OpenResult =>
  AsyncResult.success<PreviewSessionSnapshot, unknown>(snapshot);
const failure = (error: unknown): OpenResult =>
  AsyncResult.failure<PreviewSessionSnapshot, unknown>(Cause.fail(error));
const interrupted = (): OpenResult =>
  AsyncResult.failure<PreviewSessionSnapshot, unknown>(Cause.interrupt());

function resetUi() {
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
}

function uiState() {
  resetUi();
  return { [Symbol.dispose]: resetUi };
}

function trackingOpenings() {
  const pending = new Set<string>();
  const opening = new Set<string>();
  const toggle = (threadRef: ScopedThreadRef, openPreview: OpenPreviewMutation<unknown>) => {
    toggleBrowserPanel({
      threadRef,
      browserAvailable: true,
      canOperatePreview: true,
      previewPanelOpen: false,
      close: () => {},
      openPreview,
      pendingThreadKeys: pending,
      onOpeningChange: (threadKey, open) => {
        if (open) opening.add(threadKey);
        else opening.delete(threadKey);
      },
    });
  };
  return { pending, opening, toggle };
}

it("guards repeated activation while a browser opens and opens on completion", async () => {
  using _state = uiState();
  const pending = deferred<OpenResult>();
  let calls = 0;
  const openPreview: OpenPreviewMutation<unknown> = () => {
    calls += 1;
    return pending.promise;
  };
  const tracker = trackingOpenings();

  tracker.toggle(thread, openPreview);
  await vi.waitFor(() => expect(calls).toBe(1));
  tracker.toggle(thread, openPreview);
  expect(calls).toBe(1);
  expect(tracker.opening.has(scopedThreadKey(thread))).toBe(true);
  expect(tracker.pending.has(scopedThreadKey(thread))).toBe(true);

  pending.resolve(success(previewSnapshot(thread, "opened-tab")));
  await pending.promise;
  await vi.waitFor(() => {
    expect(tracker.opening.has(scopedThreadKey(thread))).toBe(false);
    expect(tracker.pending.has(scopedThreadKey(thread))).toBe(false);
  });
  expect(
    selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread),
  ).toMatchObject({ kind: "preview", resourceId: "opened-tab" });
});

it("keeps pending openings thread-scoped without blocking other tabs", async () => {
  using _state = uiState();
  const calls: Array<{ readonly threadId: ThreadId; readonly result: Deferred<OpenResult> }> = [];
  const openPreview: OpenPreviewMutation<unknown> = (request) => {
    const result = deferred<OpenResult>();
    calls.push({ threadId: request.input.threadId, result });
    return result.promise;
  };
  const tracker = trackingOpenings();

  tracker.toggle(thread, openPreview);
  const directOpen = openBrowserSurface({
    threadRef: thread,
    canOperatePreview: true,
    openPreview,
  });
  tracker.toggle(otherThread, openPreview);
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls.map((call) => call.threadId)).toEqual([
    thread.threadId,
    thread.threadId,
    otherThread.threadId,
  ]);
  expect(tracker.opening.has(scopedThreadKey(thread))).toBe(true);
  expect(tracker.opening.has(scopedThreadKey(otherThread))).toBe(true);

  calls.forEach((call, index) => {
    const ref = call.threadId === thread.threadId ? thread : otherThread;
    call.result.resolve(success(previewSnapshot(ref, `tab-${index}`)));
  });
  await Promise.all(calls.map((call) => call.result.promise));
  await directOpen;
  await vi.waitFor(() => expect(tracker.opening.size).toBe(0));
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, otherThread).isOpen,
  ).toBe(true);
});

it.each([
  {
    name: "a command failure",
    result: () => failure(new Error("Browser backend offline")),
    description: "Browser backend offline",
  },
  {
    name: "an unread settings failure",
    result: () => failure(new BrowserSettingsReadError({ cause: new Error("disk") })),
    description: "Saved browser settings could not be loaded.",
  },
  {
    name: "a non-Error failure",
    result: () => failure({ code: 7 }),
    description: "An error occurred.",
  },
])("shows one safe toast for $name and opens on retry", async ({ result, description }) => {
  using _state = uiState();
  using toast = vi.spyOn(toastManager, "add");
  let attempt = 0;
  const openPreview: OpenPreviewMutation<unknown> = async () =>
    attempt++ === 0 ? result() : success(previewSnapshot(thread, "retry-tab"));
  const tracker = trackingOpenings();

  tracker.toggle(thread, openPreview);
  await vi.waitFor(() => {
    expect(toast).toHaveBeenCalledOnce();
    expect(tracker.opening.has(scopedThreadKey(thread))).toBe(false);
  });
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Unable to open browser",
      description,
    }),
  );
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
  ).toBe(false);

  tracker.toggle(thread, openPreview);
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
    ).toBe(true),
  );
  expect(toast).toHaveBeenCalledOnce();
});

it("leaves interrupted browser openings silent and releases the toggle", async () => {
  using _state = uiState();
  using toast = vi.spyOn(toastManager, "add");
  const pending = deferred<OpenResult>();
  let calls = 0;
  const openPreview: OpenPreviewMutation<unknown> = () => {
    calls += 1;
    return calls === 1
      ? pending.promise
      : Promise.resolve(success(previewSnapshot(thread, "after-interrupt")));
  };
  const tracker = trackingOpenings();

  tracker.toggle(thread, openPreview);
  await vi.waitFor(() => expect(calls).toBe(1));
  expect(tracker.opening.has(scopedThreadKey(thread))).toBe(true);
  pending.resolve(interrupted());
  await pending.promise;
  await vi.waitFor(() => expect(tracker.opening.has(scopedThreadKey(thread))).toBe(false));
  expect(toast).not.toHaveBeenCalled();
  expect(calls).toBe(1);

  tracker.toggle(thread, openPreview);
  await vi.waitFor(() =>
    expect(
      selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread),
    ).toMatchObject({ kind: "preview", resourceId: "after-interrupt" }),
  );
  expect(calls).toBe(2);
});
