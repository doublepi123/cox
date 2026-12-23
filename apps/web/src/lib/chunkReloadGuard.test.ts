import { describe, expect, it, vi } from "vite-plus/test";

import {
  chunkLoadState,
  handleChunkLoadErrors,
  isChunkLoadError,
  preloadChunk,
  reloadOnceForChunkLoadError,
  trackRequiredChunkLoad,
} from "./chunkReloadGuard";

function createStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

describe("isChunkLoadError", () => {
  it.each([
    ["Failed to fetch dynamically imported module: t3code://app/assets/a.js", true],
    ["Unable to preload CSS for /assets/route.css", true],
    ["Cannot read properties of undefined", false],
  ])("%s", (message, expected) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(expected);
  });
});

describe("reloadOnceForChunkLoadError", () => {
  it("reloads on the first failure and lets the second one surface", () => {
    const storage = createStorageStub();
    const reload = vi.fn();

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads again once a deploy changed the build", () => {
    const storage = createStorageStub();
    const reload = vi.fn();

    reloadOnceForChunkLoadError(() => storage, reload, "1.0.0");

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.1")).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("never reloads when storage is blocked, so a persistent failure cannot loop", () => {
    const reload = vi.fn();
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };

    expect(reloadOnceForChunkLoadError(blocked, reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("preloadChunk and trackRequiredChunkLoad", () => {
  function stubWindowWithGuard() {
    const storage = createStorageStub();
    const reload = vi.fn();
    const page = Object.assign(new EventTarget(), {
      sessionStorage: storage,
      location: { reload },
    });
    vi.stubGlobal("window", page);
    chunkLoadState.reloadScheduled = false;
    handleChunkLoadErrors();
    return { page, reload };
  }

  function dispatchPreloadError(page: EventTarget, payload: Error) {
    const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload });
    page.dispatchEvent(event);
    return event;
  }

  it("suppresses vite:preloadError reload only for a failing speculative hover preload", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      let rejectDeferred!: (error: unknown) => void;
      const deferred = new Promise<void>((_resolve, reject) => {
        rejectDeferred = reject;
      });
      preloadChunk(() => deferred);

      const error = new TypeError("Failed to fetch dynamically imported module: hover.js");
      const preloadEvent = dispatchPreloadError(page, error);
      rejectDeferred(error);
      await vi.runAllTimersAsync();

      expect(reload).not.toHaveBeenCalled();
      expect(preloadEvent.defaultPrevented).toBe(false);

      // Once the speculative preload finishes, a real chunk failure still reloads once.
      const realEvent = dispatchPreloadError(
        page,
        new TypeError("Failed to fetch dynamically imported module: real.js"),
      );
      expect(reload).toHaveBeenCalledTimes(1);
      expect(realEvent.defaultPrevented).toBe(true);
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });

  it("still reloads for an unrelated untracked import failing while a speculative preload is pending", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      let resolveSpeculative!: () => void;
      const speculative = new Promise<void>((resolve) => {
        resolveSpeculative = resolve;
      });
      preloadChunk(() => speculative);

      const unrelatedError = new TypeError("Failed to fetch dynamically imported module: diff.js");
      dispatchPreloadError(page, unrelatedError);
      await vi.runAllTimersAsync();

      expect(reload).toHaveBeenCalledTimes(1);
      resolveSpeculative();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });

  it("still reloads when a required load rejects with the same error as a speculative preload", async () => {
    vi.useFakeTimers();
    const { page, reload } = stubWindowWithGuard();
    try {
      let rejectShared!: (error: unknown) => void;
      const shared = new Promise<void>((_resolve, reject) => {
        rejectShared = reject;
      });
      preloadChunk(() => shared);
      const requiredPromise = trackRequiredChunkLoad(() => shared).catch(() => {});

      const sharedError = new TypeError("Failed to fetch dynamically imported module: shared.js");
      dispatchPreloadError(page, sharedError);
      rejectShared(sharedError);
      await requiredPromise;
      await vi.runAllTimersAsync();

      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      chunkLoadState.reloadScheduled = false;
      vi.unstubAllGlobals();
    }
  });
});
