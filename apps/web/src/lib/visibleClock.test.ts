import type { ClockStore } from "@t3tools/client-runtime/clock";
import { describe, expect, it, vi } from "vite-plus/test";

import { visibleClock } from "./visibleClock";

function fakeWindow(visibilityState: DocumentVisibilityState) {
  const document = Object.assign(new EventTarget(), { visibilityState });
  const setVisibility = (next: DocumentVisibilityState) => {
    document.visibilityState = next;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  return { view: { document } as unknown as Window, setVisibility };
}

function fakeClock() {
  const listeners = new Set<() => void>();
  const clock: ClockStore<number> = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => 0,
  };
  return { clock, listeners };
}

describe("visibleClock", () => {
  it("drops the clock while the window is hidden and notifies on return", () => {
    const { view, setVisibility } = fakeWindow("visible");
    const { clock, listeners } = fakeClock();
    const listener = vi.fn();

    const unsubscribe = visibleClock(clock, view).subscribe(listener);
    expect(listeners.size).toBe(1);

    setVisibility("hidden");
    expect(listeners.size).toBe(0);

    setVisibility("visible");
    expect(listeners.size).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(listeners.size).toBe(0);
  });

  it("does not start the clock in a hidden window", () => {
    const { view } = fakeWindow("hidden");
    const { clock, listeners } = fakeClock();

    visibleClock(clock, view).subscribe(() => {});
    expect(listeners.size).toBe(0);
  });

  it("drops the main window's clock when desktop reports it hidden", async () => {
    const { view } = fakeWindow("visible");
    let setState: (state: {
      fullscreen: boolean;
      zoomFactor: number;
      hidden?: boolean;
    }) => void = () => {};
    Object.assign(view, {
      coxDesktop: {
        platform: "darwin",
        onWindowState: (listener: (state: Record<string, unknown>) => void) => {
          setState = listener as typeof setState;
          return () => {};
        },
      },
    });
    vi.stubGlobal("window", view);
    vi.resetModules();
    try {
      const { visibleClock: freshVisibleClock } = await import("./visibleClock");
      const { clock, listeners } = fakeClock();
      freshVisibleClock(clock, view).subscribe(() => {});
      expect(listeners.size).toBe(1);

      setState({ fullscreen: false, zoomFactor: 1, hidden: true });
      expect(listeners.size).toBe(0);

      setState({ fullscreen: false, zoomFactor: 1, hidden: false });
      expect(listeners.size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
