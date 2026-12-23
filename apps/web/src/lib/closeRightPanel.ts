import type { ScopedThreadRef } from "@t3tools/contracts";

import { floatPanelSurfaceOnClose } from "../components/preview/agentOpenedPreviews";
import { getClientSettings } from "../hooks/useSettings";
import { type RightPanelSurface, useRightPanelStore } from "../rightPanelStore";

/** Closes the thread's panel, floating the browser that `activeSurface` shows. */
export function closeRightPanel(
  threadRef: ScopedThreadRef,
  activeSurface: RightPanelSurface | null,
  floatPreview = true,
): void {
  if (floatPreview && activeSurface?.kind === "preview" && activeSurface.resourceId) {
    floatPanelSurfaceOnClose(
      threadRef,
      activeSurface.resourceId,
      getClientSettings().browserAutoShowFloatingPreview,
    );
  }
  const panels = useRightPanelStore.getState();
  panels.setMaximized(threadRef, false);
  panels.close(threadRef);
}
