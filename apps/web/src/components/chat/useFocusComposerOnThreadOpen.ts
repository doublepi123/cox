import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import { isTerminalFocused } from "../../lib/terminalFocus";

/** Restores thread focus, landing the caret a frame after composer entry. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    if (!threadRef || !enabled || !root) return;
    let frame: number | undefined;
    frame = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (
        isTerminalFocused() ||
        active?.matches("[data-sidebar-row] input, [data-draft-project-trigger]")
      )
        return;
      focusComposer();
    });
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
