import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";

const navigateHistory = vi.hoisted(() => vi.fn());
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));

function swipe(target: Element, deltaX: number) {
  for (const delta of [deltaX, 0]) {
    target.dispatchEvent(new WheelEvent("wheel", { deltaX: delta, bubbles: true, composed: true }));
  }
}

describe("HistorySwipeNavigation", () => {
  it.each([
    ["scrolling left inside a shadow-root scroller keeps the thread", "shadow", 100, -130, false],
    ["scrolling right inside a shadow-root scroller keeps the thread", "shadow", 100, 130, false],
    [
      "scrolling after a shadow scroller remount keeps the thread",
      "shadow-remount",
      100,
      130,
      false,
    ],
    ["scrolling left inside a scroller keeps the thread", "light", 100, -130, false],
    ["scrolling at a shadow-root scroller's left edge keeps the thread", "shadow", 0, -130, false],
    [
      "scrolling at a shadow-root scroller's right edge keeps the thread",
      "shadow",
      800,
      130,
      false,
    ],
    ["scrolling at a scroller's left edge keeps the thread", "light", 0, -130, false],
    ["scrolling at a scroller's right edge keeps the thread", "light", 800, 130, false],
    ["scrolling over a preview panel keeps the thread", "preview-panel", 0, -130, false],
    ["swiping back over a panel without overflow navigates", "none", 0, -130, true],
    ["swiping back over an open alert dialog keeps the thread", "alertdialog", 0, -130, false],
    ["a swipe that started in a closed dialog keeps the thread", "closed-dialog", 0, -130, false],
  ] as const)("%s", async (_name, scroller, scrollLeft, deltaX, navigates) => {
    navigateHistory.mockReset();
    await using screen = await render(<HistorySwipeNavigation />);
    const panel = screen.container.appendChild(document.createElement("div"));
    const root = scroller.startsWith("shadow") ? panel.attachShadow({ mode: "open" }) : panel;
    const viewport = root.appendChild(document.createElement("div"));
    const noOverflow = !scroller.startsWith("shadow") && scroller !== "light";
    if (scroller === "preview-panel") panel.setAttribute("data-preview-panel-mode", "inline");
    viewport.style.cssText = `width: 200px; overflow-x: ${noOverflow ? "visible" : "auto"}`;
    const content = viewport.appendChild(document.createElement("div"));
    content.style.cssText = `height: 20px; width: ${noOverflow ? 100 : 1000}px`;
    viewport.scrollLeft = scrollLeft;

    if (scroller === "alertdialog") panel.setAttribute("role", "alertdialog");
    if (scroller === "closed-dialog") {
      panel.setAttribute("role", "dialog");
      content.dispatchEvent(new WheelEvent("wheel", { deltaX: -1, bubbles: true, composed: true }));
      panel.remove();
      screen.container.appendChild(viewport);
    }

    if (scroller === "shadow-remount") {
      content.dispatchEvent(new WheelEvent("wheel", { deltaX: 1, bubbles: true, composed: true }));
      const replacement = viewport.cloneNode(true) as HTMLDivElement;
      viewport.replaceWith(replacement);
      replacement.scrollLeft = scrollLeft;
      swipe(replacement, deltaX);
    } else {
      swipe(content, deltaX);
    }

    expect(navigateHistory).toHaveBeenCalledTimes(navigates ? 1 : 0);
  });
  it.each([
    [
      "a macOS trackpad swipe opening with one native pixel at 299% zoom navigates",
      1.2 ** 6,
      [[-1 / 1.2 ** 6, 1], ...Array.from({ length: 6 }, () => [-60 / 1.2 ** 6, 60] as const)],
      true,
    ],
    [
      "a macOS trackpad swipe opening on a wheel-notch multiple navigates",
      1,
      [
        [-40, 120],
        [-60, 180],
        [-60, 180],
      ],
      true,
    ],
    [
      "slow macOS mouse wheel notches keep the thread",
      1,
      [
        [-40, 120],
        [-40, 120],
        [-40, 120],
      ],
      false,
    ],
    [
      "two mouse wheel notches at 120% zoom keep the thread",
      1.2,
      [
        [-100, 99],
        [-100, 99],
      ],
      false,
    ],
  ] as const)("%s", async (_name, zoomFactor, events, navigates) => {
    navigateHistory.mockReset();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    document.documentElement.style.setProperty("--desktop-window-zoom", String(zoomFactor));
    using _zoom = {
      [Symbol.dispose]: () =>
        document.documentElement.style.removeProperty("--desktop-window-zoom"),
    };
    using _bridge = stubGlobal("desktopBridge", {
      onTrackpadScrollBegin: () => () => {},
      onTrackpadScrollEnd: () => () => {},
    });
    await using screen = await render(<HistorySwipeNavigation />);
    const target = screen.container.appendChild(document.createElement("div"));
    for (const [deltaX, wheelDeltaX] of [...events, [0, 0]]) {
      const init = { deltaX, wheelDeltaX, bubbles: true };
      target.dispatchEvent(new WheelEvent("wheel", init));
    }
    expect(navigateHistory).toHaveBeenCalledTimes(navigates ? 1 : 0);
  });

  it.each([
    ["Shift-scroll keeps the thread", [[-130, true]]],
    [
      "pressing Shift during a swipe cancels navigation",
      [
        [-130, false],
        [-1, true],
      ],
    ],
    [
      "releasing Shift during a scroll keeps the thread",
      [
        [-1, true],
        [-130, false],
      ],
    ],
  ] as const)("%s", async (_name, events) => {
    navigateHistory.mockReset();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await using screen = await render(<HistorySwipeNavigation />);
    for (const [deltaX, shiftKey] of [...events, [0, false] as const]) {
      screen.container.dispatchEvent(new WheelEvent("wheel", { deltaX, shiftKey, bubbles: true }));
    }
    expect(navigateHistory).not.toHaveBeenCalled();
  });
});
