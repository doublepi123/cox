import { useSyncExternalStore } from "react";

import { useOwnerWindow } from "../lib/ownerWindow";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";

// Kept per window, so a thread pop-out follows its own size.
const sheetLayoutBeforeFullscreen = new WeakMap<Window, boolean>();

export function readRightPanelSheetLayout(view: Window) {
  if (view.document.fullscreenElement) return sheetLayoutBeforeFullscreen.get(view) ?? false;
  const sheetLayout = view.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches;
  sheetLayoutBeforeFullscreen.set(view, sheetLayout);
  return sheetLayout;
}

export function useRightPanelSheetLayout(): boolean {
  const view = useOwnerWindow();
  const subscribe = (callback: () => void) => {
    const mql = view.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
    mql.addEventListener("change", callback);
    view.document.addEventListener("fullscreenchange", callback);
    return () => {
      mql.removeEventListener("change", callback);
      view.document.removeEventListener("fullscreenchange", callback);
    };
  };
  return useSyncExternalStore(
    subscribe,
    () => readRightPanelSheetLayout(view),
    () => false,
  );
}
