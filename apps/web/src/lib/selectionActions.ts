export const SELECTION_MULTI_CLICK_INTERVAL_MS = 500;
export const SELECTION_TOUCH_SETTLE_MS = 300;
const SELECTION_SCROLL_SETTLE_MS = 150;
const SELECTION_TOOLBAR_GAP = 6;
const SELECTION_TOUCH_TOOLBAR_GAP = 28;
const SELECTION_TOOLBAR_MARGIN = 8;
// Where the cursor lands inside the toolbar: on its first action, past the border and padding.
const RELEASE_INSET = { x: 16, y: 14 };

export type SelectionPoint = { x: number; y: number };

type SelectionToolbarSpace = {
  bounds: SelectionRect;
  viewport: { width: number; height: number };
};

/** The widest a selection toolbar can be inside the visible part of `bounds`. */
export function resolveSelectionToolbarMaxWidth({ bounds, viewport }: SelectionToolbarSpace) {
  const width = Math.min(bounds.right, viewport.width) - Math.max(bounds.left, 0);
  return Math.max(0, width - 2 * SELECTION_TOOLBAR_MARGIN);
}

/**
 * Places a selection toolbar with its first action under `release`, where a mouse drag let go.
 * Near the right edge it drops just below `release` instead, so a later action is never under the
 * cursor. Without `release` (keyboard, touch, multi-click, scroll restore) it sits above the
 * selection at `anchorLeft`, or below it; a touch selection keeps the space above for the
 * platform's own selection menu, so its toolbar goes below, clear of the selection handles.
 * It stays inside `bounds` and the window.
 */
export function resolveSelectionToolbarPosition(
  options: SelectionToolbarSpace & {
    selection: { top: number; bottom: number };
    anchorLeft: number;
    release?: SelectionPoint | null;
    size: { width: number; height: number };
    touch?: boolean;
  },
) {
  const { bounds, selection, anchorLeft, release, size, viewport, touch = false } = options;
  const minLeft = Math.max(bounds.left, 0) + SELECTION_TOOLBAR_MARGIN;
  const maxLeft = Math.min(bounds.right, viewport.width) - SELECTION_TOOLBAR_MARGIN - size.width;
  const minTop = Math.max(bounds.top, 0) + SELECTION_TOOLBAR_MARGIN;
  const maxTop = Math.min(bounds.bottom, viewport.height) - SELECTION_TOOLBAR_MARGIN - size.height;
  const x = Math.max(
    minLeft,
    Math.min(release ? release.x - RELEASE_INSET.x : anchorLeft, maxLeft),
  );
  if (release) {
    const onCursor = release.y - RELEASE_INSET.y;
    if (release.x - RELEASE_INSET.x <= maxLeft && onCursor >= minTop && onCursor <= maxTop) {
      return { x, y: onCursor };
    }
    const below = release.y + SELECTION_TOOLBAR_GAP;
    const above = release.y - SELECTION_TOOLBAR_GAP - size.height;
    return { x, y: Math.max(minTop, Math.min(below <= maxTop ? below : above, maxTop)) };
  }
  const gap = touch ? SELECTION_TOUCH_TOOLBAR_GAP : SELECTION_TOOLBAR_GAP;
  const above = Math.max(selection.top, bounds.top) - gap - size.height;
  const below = Math.min(selection.bottom, bounds.bottom) + gap;
  const [preferred, fallback] = touch
    ? [below <= maxTop ? below : null, above >= minTop ? above : null]
    : [above >= minTop ? above : null, below <= maxTop ? below : null];
  return {
    x,
    // A selection that fills the viewport leaves room on neither side, so the toolbar pins to its top.
    y: preferred ?? fallback ?? minTop,
  };
}

type SelectionRect = { left: number; top: number; right: number; bottom: number };

export function selectionClipRects(element: Element | null, until: Element | null = null) {
  const clips: SelectionRect[] = [];
  for (let current = element; current && current !== until; current = current.parentElement) {
    const style = getComputedStyle(current);
    const clipX = style.overflowX !== "visible";
    const clipY = style.overflowY !== "visible";
    if (!clipX && !clipY) continue;
    const bounds = current.getBoundingClientRect();
    const left = bounds.left + current.clientLeft;
    const top = bounds.top + current.clientTop;
    clips.push({
      left: clipX ? left : -Infinity,
      right: clipX ? left + current.clientWidth : Infinity,
      top: clipY ? top : -Infinity,
      bottom: clipY ? top + current.clientHeight : Infinity,
    });
  }
  return clips;
}

export function isSelectionRectVisible(rect: SelectionRect, clips: readonly SelectionRect[]) {
  const { left, top, right, bottom } = intersectSelectionRects(rect, clips);
  return right > left && bottom > top;
}

export function intersectSelectionRects(rect: SelectionRect, clips: readonly SelectionRect[]) {
  let { left, top, right, bottom } = rect;
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return { left, top, right, bottom };
}

/**
 * Interactive popovers pass getActionElement to keep editing their fields from replacing the
 * captured source selection.
 */
export function observeSelectionActions({
  element,
  getActionElement,
  restoreAfterScroll = false,
  immediateMultiClick = false,
  onSelection,
  onDismiss,
}: {
  element: HTMLElement;
  getActionElement?: () => HTMLElement | null;
  restoreAfterScroll?: boolean;
  /**
   * Show double- and triple-click selections at once instead of waiting out the multi-click
   * interval. The action must then sit clear of the spot where a following click lands.
   */
  immediateMultiClick?: boolean;
  onSelection: (selection: { touch: boolean; release?: SelectionPoint | null }) => void;
  onDismiss: (reason: "interaction" | "cancel") => void;
}) {
  const document = element.ownerDocument;
  const view = document.defaultView!;
  let pointerDown = false;
  let gestureActive = false;
  let dismissed = false;
  let restorable = false;
  let restoreOnFocus = false;
  let release: SelectionPoint | null = null;
  let touch = false;
  let timer: number | null = null;
  let frame: number | null = null;

  const isActionTarget = (target: EventTarget | null) =>
    target !== null && (getActionElement?.()?.contains(target as Node) ?? false);

  const cancelPending = () => {
    if (timer !== null) view.clearTimeout(timer);
    if (frame !== null) view.cancelAnimationFrame(frame);
    timer = frame = null;
  };
  const cancel = () => {
    cancelPending();
    pointerDown = gestureActive = false;
    dismissed = true;
    restorable = restoreOnFocus = false;
  };
  const dismiss = () => {
    cancel();
    onDismiss("cancel");
  };
  const onContextMenu = () => {
    if (touch) return;
    cancel();
    onDismiss("interaction");
  };
  const schedule = (delay: number, point: SelectionPoint | null = null) => {
    restorable = true;
    release = point;
    cancelPending();
    timer = view.setTimeout(() => {
      timer = null;
      frame = view.requestAnimationFrame(() => {
        frame = null;
        onSelection(point ? { touch, release: point } : { touch });
      });
    }, delay);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    if (isActionTarget(event.target)) {
      cancel();
      return;
    }
    cancelPending();
    touch = event.pointerType === "touch";
    pointerDown = event.button === 0;
    const inside = element.contains(event.target as Node);
    gestureActive = false;
    dismissed = true;
    restorable = restoreOnFocus = false;
    if (inside) onDismiss("interaction");
    else if (getActionElement?.()) onDismiss("cancel");
  };
  const onSelectionStart = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    const target = event.target as Element | null;
    if (target?.closest("button, [role=button]")) return;
    gestureActive = event.button === 0 && !event.defaultPrevented;
    dismissed = !gestureActive;
  };
  const onPointerUp = (event: PointerEvent) => {
    // Preventing pointerdown (for example on a toolbar) can suppress mouseup.
    if (event.isPrimary && event.button === 0) pointerDown = false;
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      pointerDown = gestureActive = false;
      return;
    }
    dismiss();
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 0) return;
    pointerDown = false;
    if (!gestureActive) return;
    gestureActive = false;
    if (event.detail >= 2) {
      schedule(immediateMultiClick ? 0 : SELECTION_MULTI_CLICK_INTERVAL_MS);
    } else {
      // Under a finger the actions would be hidden.
      schedule(0, touch ? null : { x: event.clientX, y: event.clientY });
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.currentTarget === document && event.composedPath().includes(element)) return;
    if (isActionTarget(event.target) && event.key !== "Escape") return;
    if (event.key === "Escape") {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (getActionElement?.()) {
        event.preventDefault();
        event.stopPropagation();
      }
      dismiss();
    } else if (!pointerDown) {
      cancelPending();
      gestureActive = false;
      dismissed = false;
      touch = false;
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    if (isActionTarget(event.target)) cancel();
    else if (!pointerDown && getActionElement?.()) dismiss();
  };
  const onBlur = () => {
    const restore = (!dismissed && restorable) || Boolean(getActionElement?.());
    dismiss();
    restoreOnFocus = restore;
  };
  const onFocus = () => {
    if (!restoreOnFocus) return;
    restoreOnFocus = dismissed = false;
    schedule(0, release);
  };
  const scrollMovesSelection = (scroller: Node) => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) return true;
    const range = selection.getRangeAt(0);
    const common = range.commonAncestorContainer;
    // A selection in a shadow tree is outside `element` here, so what moves it is unknown.
    if (!element.contains(common) || scroller.contains(common)) return true;
    if (!range.intersectsNode(scroller)) return false;
    // A triple-click range can end at offset 0 of the next block without selecting its text.
    const inside = range.cloneRange();
    if (!scroller.contains(range.startContainer)) inside.setStart(scroller, 0);
    if (!scroller.contains(range.endContainer)) inside.setEnd(scroller, scroller.childNodes.length);
    return inside.toString() !== "";
  };
  const onScroll = (event: Event) => {
    if (!scrollMovesSelection(event.target as Node)) return;
    cancelPending();
    release = null;
    // Autoscroll during a drag must not cancel that gesture's eventual release.
    if (!pointerDown) {
      if (restoreAfterScroll && (touch || (!dismissed && restorable))) {
        schedule(SELECTION_SCROLL_SETTLE_MS);
      } else {
        dismissed = true;
      }
    }
    onDismiss("cancel");
  };

  document.addEventListener("pointerdown", onPointerDown, true);
  element.addEventListener("pointerdown", onSelectionStart);
  view.addEventListener("pointerup", onPointerUp);
  view.addEventListener("mouseup", onMouseUp);
  view.addEventListener("pointercancel", onPointerCancel);
  element.addEventListener("keydown", onKeyDown);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  element.addEventListener("contextmenu", onContextMenu, true);
  element.addEventListener("scroll", onScroll, true);
  view.addEventListener("blur", onBlur);
  view.addEventListener("focus", onFocus);
  view.addEventListener("resize", dismiss);

  return {
    get pending() {
      return timer !== null || frame !== null;
    },
    cancel,
    selectionChanged() {
      if (isActionTarget(document.activeElement)) return;
      if (touch) {
        schedule(SELECTION_TOUCH_SETTLE_MS);
      } else if (pointerDown || gestureActive) {
        onDismiss("cancel");
      } else if (!dismissed && timer === null && frame === null) {
        schedule(0);
      }
    },
    dispose() {
      cancel();
      document.removeEventListener("pointerdown", onPointerDown, true);
      element.removeEventListener("pointerdown", onSelectionStart);
      view.removeEventListener("pointerup", onPointerUp);
      view.removeEventListener("mouseup", onMouseUp);
      view.removeEventListener("pointercancel", onPointerCancel);
      element.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("contextmenu", onContextMenu, true);
      element.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("blur", onBlur);
      view.removeEventListener("focus", onFocus);
      view.removeEventListener("resize", dismiss);
    },
  };
}
