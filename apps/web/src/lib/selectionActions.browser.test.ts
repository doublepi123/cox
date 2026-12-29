import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../test/render";
import {
  observeSelectionActions,
  resolveSelectionToolbarPosition,
  SELECTION_MULTI_CLICK_INTERVAL_MS,
  SELECTION_TOUCH_SETTLE_MS,
} from "./selectionActions";

describe("observeSelectionActions", () => {
  it.each([
    { immediateMultiClick: false, nextFrame: [], afterInterval: [[{ touch: false }]] },
    {
      immediateMultiClick: true,
      nextFrame: [[{ touch: false }]],
      afterInterval: [[{ touch: false }]],
    },
  ])(
    "double-click with immediateMultiClick=$immediateMultiClick",
    ({ immediateMultiClick, nextFrame, afterInterval }) => {
      using stack = new DisposableStack();
      const element = stack.adopt(document.body.appendChild(document.createElement("div")), (e) =>
        e.remove(),
      );
      stack.use(fakeTimers());
      const onSelection = vi.fn();
      const actions = observeSelectionActions({
        element,
        immediateMultiClick,
        onSelection,
        onDismiss: () => {},
      });
      stack.defer(() => actions.dispose());

      element.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0 }),
      );
      element.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 40,
          clientY: 12,
        }),
      );

      vi.advanceTimersByTime(20);
      expect(onSelection.mock.calls).toEqual(nextFrame);
      vi.advanceTimersByTime(SELECTION_MULTI_CLICK_INTERVAL_MS - 21);
      expect(onSelection.mock.calls).toEqual(nextFrame);
      vi.advanceTimersByTime(50);
      expect(onSelection.mock.calls).toEqual(afterInterval);
    },
  );

  it("consumes Escape only while an action element is shown", () => {
    using stack = new DisposableStack();
    // A side chat pane listens around the viewport; the main chat listens on the window.
    const pane = stack.adopt(document.body.appendChild(document.createElement("div")), (e) =>
      e.remove(),
    );
    const element = pane.appendChild(document.createElement("div"));
    let actionElement: HTMLElement | null = document.createElement("button");
    const onDismiss = vi.fn(() => {
      actionElement = null;
    });
    const actions = observeSelectionActions({
      element,
      getActionElement: () => actionElement,
      onSelection: () => {},
      onDismiss,
    });
    stack.defer(() => actions.dispose());
    const reached: string[] = [];
    const onPane = () => reached.push("pane");
    const onWindow = () => reached.push("window");
    pane.addEventListener("keydown", onPane);
    window.addEventListener("keydown", onWindow);
    stack.defer(() => {
      pane.removeEventListener("keydown", onPane);
      window.removeEventListener("keydown", onWindow);
    });
    const escape = (target: EventTarget) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(escape(element)).toBe(true);
    expect(reached).toEqual([]);
    expect(escape(element)).toBe(false);
    expect(reached).toEqual(["pane", "window"]);

    reached.length = 0;
    actionElement = document.createElement("button");
    expect(escape(document.body)).toBe(true);
    expect(reached).toEqual([]);
    expect(onDismiss).toHaveBeenCalledTimes(3);
  });

  it("reports where a single mouse drag released", () => {
    using stack = new DisposableStack();
    const element = stack.adopt(document.body.appendChild(document.createElement("div")), (e) =>
      e.remove(),
    );
    stack.use(fakeTimers());
    const onSelection = vi.fn();
    const actions = observeSelectionActions({
      element,
      onSelection,
      onDismiss: () => {},
    });
    stack.defer(() => actions.dispose());

    element.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0 }),
    );
    element.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        button: 0,
        detail: 1,
        clientX: 40,
        clientY: 12,
      }),
    );
    vi.advanceTimersByTime(20);
    expect(onSelection.mock.calls).toEqual([[{ touch: false, release: { x: 40, y: 12 } }]]);
  });

  it("shows a touch selection once its handles settle", () => {
    using stack = new DisposableStack();
    const element = stack.adopt(document.body.appendChild(document.createElement("div")), (e) =>
      e.remove(),
    );
    stack.use(fakeTimers());
    const onSelection = vi.fn();
    const actions = observeSelectionActions({
      element,
      restoreAfterScroll: true,
      onSelection,
      onDismiss: () => {},
    });
    stack.defer(() => actions.dispose());
    const touch = (type: string) =>
      element.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, pointerType: "touch" }),
      );

    touch("pointerdown");
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    touch("pointercancel");
    actions.selectionChanged();
    vi.advanceTimersByTime(SELECTION_TOUCH_SETTLE_MS - 50);
    actions.selectionChanged();
    vi.advanceTimersByTime(SELECTION_TOUCH_SETTLE_MS - 50);
    expect(onSelection.mock.calls).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(onSelection.mock.calls).toEqual([[{ touch: true }]]);

    touch("pointerdown");
    touch("pointercancel");
    element.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(SELECTION_TOUCH_SETTLE_MS);
    expect(onSelection.mock.calls).toEqual([[{ touch: true }], [{ touch: true }]]);
  });
  it("shows the actions again when the window regains focus with the same selection", async () => {
    using stack = new DisposableStack();
    const element = stack.adopt(document.body.appendChild(document.createElement("p")), (e) =>
      e.remove(),
    );
    element.textContent = "Selected reply text";
    let shown = false;
    const actions = observeSelectionActions({
      element,
      restoreAfterScroll: true,
      onSelection: () => {
        shown = window.getSelection()?.toString() === "Selected reply text";
      },
      onDismiss: () => {
        shown = false;
      },
    });
    stack.defer(() => actions.dispose());
    stack.defer(() => window.getSelection()?.removeAllRanges());
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true }));
    window.getSelection()?.selectAllChildren(element);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, isPrimary: true }));
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    await expect.poll(() => shown).toBe(true);

    window.dispatchEvent(new FocusEvent("blur"));
    window.dispatchEvent(new FocusEvent("focus"));

    expect(window.getSelection()?.toString()).toBe("Selected reply text");
    await expect.poll(() => shown).toBe(true);
  });

  it("keeps the actions while a scroller that does not hold the selection scrolls", async () => {
    using stack = new DisposableStack();
    const element = stack.adopt(document.body.appendChild(document.createElement("div")), (e) =>
      e.remove(),
    );
    const reply = element.appendChild(document.createElement("p"));
    reply.textContent = "Selected reply text";
    // A running command's output follows its own end beside the reply.
    const output = element.appendChild(document.createElement("div"));
    output.style.cssText = "height: 40px; overflow: auto";
    output.appendChild(document.createElement("div")).style.height = "400px";
    let shown = false;
    const actions = observeSelectionActions({
      element,
      restoreAfterScroll: true,
      onSelection: () => {
        shown = true;
      },
      onDismiss: () => {
        shown = false;
      },
    });
    stack.defer(() => actions.dispose());
    stack.defer(() => window.getSelection()?.removeAllRanges());
    reply.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true }));
    window.getSelection()?.selectAllChildren(reply);
    reply.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, isPrimary: true }));
    reply.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    await expect.poll(() => shown).toBe(true);

    const scrolled = new Promise((resolve) =>
      output.addEventListener("scroll", resolve, { once: true }),
    );
    output.scrollTop = output.scrollHeight;
    await scrolled;

    expect(shown).toBe(true);
  });
});

describe("resolveSelectionToolbarPosition", () => {
  const space = {
    bounds: { left: 0, top: 0, right: 400, bottom: 600 },
    viewport: { width: 400, height: 600 },
    anchorLeft: 40,
    size: { width: 80, height: 30 },
  };

  it.each([
    { touch: false, selection: { top: 200, bottom: 260 }, y: 164 },
    { touch: true, selection: { top: 200, bottom: 260 }, y: 288 },
    { touch: false, selection: { top: 20, bottom: 80 }, y: 86 },
    { touch: true, selection: { top: 200, bottom: 550 }, y: 142 },
  ])("places touch=$touch at $y for $selection", ({ touch, selection, y }) => {
    expect(resolveSelectionToolbarPosition({ ...space, selection, touch })).toEqual({ x: 40, y });
  });

  it("puts the toolbar under the release point, or below it near the right edge", () => {
    const selection = { top: 200, bottom: 260 };
    expect(
      resolveSelectionToolbarPosition({ ...space, selection, release: { x: 200, y: 300 } }),
    ).toEqual({ x: 184, y: 286 });
    expect(
      resolveSelectionToolbarPosition({ ...space, selection, release: { x: 380, y: 300 } }),
    ).toEqual({ x: 312, y: 306 });
    expect(
      resolveSelectionToolbarPosition({ ...space, selection, release: { x: 380, y: 10 } }),
    ).toEqual({ x: 312, y: 16 });
  });
});
