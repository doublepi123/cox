import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";

import { useRightPanelStore } from "../../rightPanelStore";
import { dismissShownChatOverlays, shownChatThreadKey } from "./threadOverlayRetention";

/**
 * For an action that moves the cursor to the message box in `view`, behind any open overlay.
 * Apart from `threadOverlayRetention`, which many modules load and must not pull in the panel store.
 */
export function dismissChatOverlaysIn(view: Window) {
  // Every chat overlay is drawn in the main window; another window's composer must not close it.
  if (view !== window) return;
  const key = shownChatThreadKey();
  const threadRef = key === null ? null : parseScopedThreadKey(key);
  if (threadRef !== null) {
    // A link clicked in the overlay may still be looking up its file; it must not reopen this.
    useRightPanelStore.getState().markUserAction(threadRef);
  }
  dismissShownChatOverlays();
}
