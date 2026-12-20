import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { shortcutModifierStore } from "./shortcutModifierState";

const emptyState = () => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });

function withModifierStore(run: () => void) {
  const unsubscribe = shortcutModifierStore.subscribe(() => {});
  try {
    run();
  } finally {
    unsubscribe();
  }
}

function dispatchModifierEvent(type: "keydown" | "keyup", init: KeyboardEventInit) {
  window.dispatchEvent(new KeyboardEvent(type, init));
  return shortcutModifierStore.getSnapshot();
}

describe("shortcutModifierState", () => {
  it("tracks bare modifier keydown and keyup events explicitly", () => {
    withModifierStore(() => {
      expect(dispatchModifierEvent("keydown", { key: "Meta", metaKey: false })).toMatchObject({
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      });
      expect(
        dispatchModifierEvent("keydown", { key: "Shift", metaKey: true, shiftKey: false }),
      ).toMatchObject({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: true });
      expect(
        dispatchModifierEvent("keyup", { key: "Meta", metaKey: true, shiftKey: true }),
      ).toMatchObject({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: true });
      expect(dispatchModifierEvent("keyup", { key: "Shift", shiftKey: true })).toMatchObject(
        emptyState(),
      );
    });
  });

  it("ignores poisoned modifier flags on non-modifier keys", () => {
    withModifierStore(() => {
      expect(dispatchModifierEvent("keydown", { key: "Enter", metaKey: true })).toMatchObject(
        emptyState(),
      );
    });
  });

  it("clears a held modifier when a non-modifier key reports it released", () => {
    withModifierStore(() => {
      dispatchModifierEvent("keydown", { key: "Meta" });
      expect(
        dispatchModifierEvent("keydown", { key: "a", code: "KeyA", metaKey: false }),
      ).toMatchObject(emptyState());
    });
  });

  it("tracks physical modifiers and clears a missed release on the next shortcut", () => {
    using _subscription = { [Symbol.dispose]: shortcutModifierStore.subscribe(() => {}) };
    const send = (type: "keydown" | "keyup", init: KeyboardEventInit) => {
      window.dispatchEvent(new KeyboardEvent(type, init));
      return shortcutModifierStore.getSnapshot();
    };
    const leftShift = { key: "Shift", code: "ShiftLeft" };
    const rightShift = { key: "Shift", code: "ShiftRight" };
    const meta = { key: "Meta", code: "MetaLeft" };

    send("keydown", leftShift);
    send("keydown", rightShift);
    expect(send("keyup", rightShift).shiftKey).toBe(true);

    expect(send("keydown", meta)).toMatchObject({ metaKey: true, shiftKey: false });
    expect(send("keydown", { ...rightShift, metaKey: true })).toMatchObject({
      metaKey: true,
      shiftKey: true,
    });
    expect(send("keyup", { ...meta, metaKey: true, shiftKey: true })).toMatchObject({
      metaKey: false,
      shiftKey: true,
    });
    expect(send("keyup", { ...rightShift, shiftKey: true }).shiftKey).toBe(false);
  });

  it("keeps Shift held until both physical Shift keys are released", async () => {
    const shiftKeyStates: boolean[] = [];
    const unsubscribe = shortcutModifierStore.subscribe(() => {});
    try {
      for (const step of ["{ShiftLeft>}", "{ShiftRight>}", "{/ShiftLeft}", "{/ShiftRight}"]) {
        await userEvent.keyboard(step);
        shiftKeyStates.push(shortcutModifierStore.getSnapshot().shiftKey);
      }
    } finally {
      unsubscribe();
    }
    expect(shiftKeyStates).toEqual([true, true, true, false]);
  });

  it("drops a Shift key whose keyup was lost once another key reports Shift released", async () => {
    const unsubscribe = shortcutModifierStore.subscribe(() => {});
    try {
      await userEvent.keyboard("{ShiftLeft>}{ShiftRight>}");
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Shift", code: "ShiftRight", shiftKey: false }),
      );
      expect(shortcutModifierStore.getSnapshot().shiftKey).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA" }));
      expect(shortcutModifierStore.getSnapshot().shiftKey).toBe(false);
      await userEvent.keyboard("{/ShiftLeft}{/ShiftRight}");
    } finally {
      unsubscribe();
    }
  });
});
