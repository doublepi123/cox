import { expect, it, vi } from "vite-plus/test";

import { createThreadJumpHints, threadJumpHintLabels } from "./threadJumpHints.ts";

it("freezes the row order once the hints show and labels the first nine", () => {
  vi.useFakeTimers();
  try {
    const hints = createThreadJumpHints(200);
    expect(hints.order(["a", "b"])).toEqual(["a", "b"]);
    hints.setModifierHeld(true);
    vi.advanceTimersByTime(250);
    expect(hints.getSnapshot()).toBe(true);
    expect(hints.order(["a", "b"])).toEqual(["a", "b"]);
    expect(hints.order(["b", "a", "c"])).toEqual(["a", "b"]);
    expect([...threadJumpHintLabels(["k1", "k2"], "ios")]).toEqual([
      ["k1", "⌘1"],
      ["k2", "⌘2"],
    ]);
    expect([...threadJumpHintLabels(["k1"], "android")]).toEqual([["k1", "Ctrl+1"]]);
    hints.setModifierHeld(false);
    expect(hints.getSnapshot()).toBe(false);
    expect(hints.order(["b", "a"])).toEqual(["b", "a"]);
  } finally {
    vi.useRealTimers();
  }
});
