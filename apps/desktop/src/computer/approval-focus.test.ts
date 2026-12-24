import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  isTrustedApprovalWindow,
  waitForTrustedApprovalWindow,
  type ApprovalFocusHost,
} from "./approval-focus.ts";
import type { WindowAccess } from "../window-access.ts";

const origin = "http://127.0.0.1:3773";
const local: WindowAccess = { origin, kind: "local" };
const remote: WindowAccess = { origin: "https://remote.example.com", kind: "remote" };

type FakeWindow = {
  name: string;
  destroyed: boolean;
  url: string;
  access: WindowAccess | undefined;
  owner: FakeWindow | undefined;
  pageKind: "settings" | "usage" | undefined;
};

function createFixture() {
  const focusListeners = new Set<(target: FakeWindow) => void>();
  const closedListeners = new Map<FakeWindow, Set<() => void>>();
  const cleanup = { focusUnsubscribed: 0, closedUnsubscribed: 0 };
  let main: FakeWindow | undefined;
  let focused: FakeWindow | undefined;
  const window = (name: string, input: Partial<Omit<FakeWindow, "name">> = {}) => ({
    name,
    destroyed: false,
    url: origin + "/thread",
    access: local,
    owner: undefined,
    pageKind: undefined,
    ...input,
  });
  const host: ApprovalFocusHost<FakeWindow> = {
    currentMain: () => main,
    isDestroyed: (target) => target.destroyed,
    access: (target) => target.access,
    owner: (target) => target.owner,
    pageKind: (target) => target.pageKind,
    url: (target) => target.url,
    focusedWindow: () => focused,
    subscribeFocus: (listener) => {
      focusListeners.add(listener);
      return () => {
        if (focusListeners.delete(listener)) cleanup.focusUnsubscribed += 1;
      };
    },
    subscribeClosed: (target, listener) => {
      let listeners = closedListeners.get(target);
      if (!listeners) {
        listeners = new Set();
        closedListeners.set(target, listeners);
      }
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener)) cleanup.closedUnsubscribed += 1;
      };
    },
    timeoutMs: 25_000,
  };
  const setMain = (next: FakeWindow | undefined) => {
    main = next;
  };
  const emitFocus = (target: FakeWindow) => {
    focused = target;
    for (const listener of focusListeners) listener(target);
  };
  const close = (target: FakeWindow) => {
    target.destroyed = true;
    for (const listener of closedListeners.get(target) ?? []) listener();
  };
  return {
    host,
    window,
    setMain,
    emitFocus,
    close,
    state: {
      get main() {
        return main;
      },
      get focused() {
        return focused;
      },
      set focused(next: FakeWindow | undefined) {
        focused = next;
      },
      focusListeners,
      closedListeners,
      cleanup,
    },
  };
}

function setupOwned() {
  const fixture = createFixture();
  const main = fixture.window("main");
  fixture.setMain(main);
  const settings = fixture.window("settings", {
    pageKind: "settings",
    owner: main,
    url: origin + "/settings/tools#computer-control",
  });
  const usage = fixture.window("usage", {
    pageKind: "usage",
    owner: main,
    url: origin + "/usage",
  });
  return { ...fixture, main, settings, usage };
}

type ApprovalFixture = {
  main: FakeWindow;
  window: (name: string, input?: Partial<Omit<FakeWindow, "name">>) => FakeWindow;
  state: {
    cleanup: { focusUnsubscribed: number; closedUnsubscribed: number };
    focusListeners: Set<(target: FakeWindow) => void>;
    closedListeners: Map<FakeWindow, Set<() => void>>;
  };
};

function createCandidates({ main, window }: ApprovalFixture) {
  const otherMain = window("other-main");
  return {
    otherMain,
    "remote-main": window("remote-main", {
      access: remote,
      url: remote.origin + "/thread",
    }),
    "other-settings": window("other-settings", {
      pageKind: "settings",
      owner: otherMain,
      url: origin + "/settings",
    }),
    "other-usage": window("other-usage", {
      pageKind: "usage",
      owner: otherMain,
      url: origin + "/usage",
    }),
    "remote-settings": window("remote-settings", {
      pageKind: "settings",
      owner: main,
      access: remote,
      url: remote.origin + "/settings",
    }),
    manager: window("manager", {
      owner: main,
      url: origin + "/?manager",
    }),
    overlay: window("overlay", {
      owner: main,
      access: undefined,
    }),
    "navigated-settings": window("navigated-settings", {
      pageKind: "settings",
      owner: main,
      url: origin + "/thread",
    }),
    "navigated-usage": window("navigated-usage", {
      pageKind: "usage",
      owner: main,
      url: "data:text/html,usage",
    }),
    "closed-settings": window("closed-settings", {
      pageKind: "settings",
      owner: main,
      url: origin + "/settings",
      destroyed: true,
    }),
  };
}

async function waitForRejection<T>(promise: Promise<T>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the approval wait to reject");
}

function expectDisposed(fixture: ApprovalFixture) {
  expect(fixture.state.cleanup).toEqual({ focusUnsubscribed: 1, closedUnsubscribed: 1 });
  expect(fixture.state.focusListeners.size).toBe(0);
  expect(fixture.state.closedListeners.get(fixture.main)?.size ?? 0).toBe(0);
}

const cancelled = {
  code: "cancelled",
  message: "The computer approval request was cancelled.",
};

const untrustedCandidates = [
  "other-settings",
  "other-usage",
  "remote-main",
  "remote-settings",
  "manager",
  "overlay",
  "navigated-settings",
  "navigated-usage",
  "closed-settings",
] as const;

afterEach(() => {
  vi.useRealTimers();
});

describe("computer approval focus", () => {
  it.each([
    ["Settings", "settings"],
    ["Usage", "usage"],
  ] as const)("uses an already focused local %s window without waiting", (_label, kind) => {
    const fixture = setupOwned();
    const target = fixture[kind];
    fixture.state.focused = target;
    const onWaiting = vi.fn();
    return expect(
      waitForTrustedApprovalWindow(
        fixture.host,
        fixture.main,
        new AbortController().signal,
        onWaiting,
      ),
    )
      .resolves.toBe(target)
      .then(() => {
        expect(onWaiting).not.toHaveBeenCalled();
        expect(fixture.state.focusListeners.size).toBe(0);
        expect(fixture.state.closedListeners.size).toBe(0);
      });
  });

  it("waits without stealing focus and resolves when the local main window is focused later", async () => {
    const fixture = setupOwned();
    const onWaiting = vi.fn();
    const waiting = waitForTrustedApprovalWindow(
      fixture.host,
      fixture.main,
      new AbortController().signal,
      onWaiting,
    );
    expect(onWaiting).toHaveBeenCalledTimes(1);
    expect(fixture.state.focusListeners.size).toBe(1);
    fixture.emitFocus(fixture.main);
    await expect(waiting).resolves.toBe(fixture.main);
    expectDisposed(fixture);
  });

  it("ignores foreign, ineligible, navigated-away and stale windows until an owned window gains focus", async () => {
    const fixture = setupOwned();
    const candidates = createCandidates(fixture);
    const foreign = [
      candidates.otherMain,
      candidates["remote-main"],
      candidates["other-settings"],
      candidates.manager,
      candidates.overlay,
      candidates["navigated-settings"],
      candidates["closed-settings"],
    ];
    let settled = false;
    const waiting = waitForTrustedApprovalWindow(
      fixture.host,
      fixture.main,
      new AbortController().signal,
    );
    void waiting.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (const target of foreign) {
      fixture.emitFocus(target);
      await Promise.resolve();
      expect(settled).toBe(false);
    }
    fixture.emitFocus(fixture.settings);
    await expect(waiting).resolves.toBe(fixture.settings);
  });

  it.each(["main", "settings", "usage"] as const)("trusts the current local %s window", (name) => {
    const fixture = setupOwned();
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, fixture[name])).toBe(true);
  });

  it.each(untrustedCandidates)("does not trust the %s window", (name) => {
    const fixture = setupOwned();
    const target = createCandidates(fixture)[name];
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, target)).toBe(false);
  });

  it("re-evaluates trust when the main window navigates or is replaced", () => {
    const fixture = setupOwned();
    fixture.main.url = "data:text/html,startup";
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, fixture.main)).toBe(false);
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, fixture.settings)).toBe(false);

    fixture.main.url = origin + "/thread";
    const replacement = fixture.window("replacement");
    fixture.setMain(replacement);
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, fixture.main)).toBe(false);
    expect(isTrustedApprovalWindow(fixture.host, fixture.main, fixture.settings)).toBe(false);
    expect(isTrustedApprovalWindow(fixture.host, replacement, replacement)).toBe(true);
  });

  it.each([
    ["the parent owner closes", "close"],
    ["the request aborts", "abort"],
  ] as const)("cancels and disposes focus listeners and timer when %s", async (_label, trigger) => {
    vi.useFakeTimers();
    const fixture = setupOwned();
    const controller = new AbortController();
    const outcome = waitForRejection(
      waitForTrustedApprovalWindow(fixture.host, fixture.main, controller.signal),
    );
    if (trigger === "close") fixture.close(fixture.main);
    else controller.abort();
    await expect(outcome).resolves.toEqual(cancelled);
    expectDisposed(fixture);
    expect(vi.getTimerCount()).toBe(0);
    if (trigger === "close") controller.abort();
    else fixture.emitFocus(fixture.settings);
  });

  it("expires and disposes focus listeners when no eligible window is focused", async () => {
    vi.useFakeTimers();
    const fixture = setupOwned();
    const controller = new AbortController();
    const outcome = waitForRejection(
      waitForTrustedApprovalWindow(fixture.host, fixture.main, controller.signal),
    );
    await vi.advanceTimersByTimeAsync(24_999);
    expect(fixture.state.focusListeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toEqual({
      code: "timeout",
      message: "The computer approval request expired.",
    });
    expectDisposed(fixture);
    expect(vi.getTimerCount()).toBe(0);
    controller.abort();
  });

  it("cancels instead of accepting focus from a replacement parent", async () => {
    const fixture = setupOwned();
    const outcome = waitForRejection(
      waitForTrustedApprovalWindow(fixture.host, fixture.main, new AbortController().signal),
    );
    const replacement = fixture.window("replacement");
    fixture.setMain(replacement);
    fixture.emitFocus(replacement);
    await expect(outcome).resolves.toEqual(cancelled);
  });
});
