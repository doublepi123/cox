import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";

import type { OpenPreviewMutation } from "../../browser/openFileInPreview";
import { translateCurrent } from "../../i18n";
import { readThreadPreviewState } from "../../previewStateStore";
import { selectSelectedRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { dockFloatingPreviewInPanel, panelBrowserTabId } from "../preview/agentOpenedPreviews";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { stackedThreadToast, toastManager } from "../ui/toast";

function showBrowserOpenFailure(error: unknown): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: translateCurrent("Unable to open browser"),
      description: thrownErrorMessage(error, translateCurrent("An error occurred.")),
    }),
  );
}

export async function openBrowserSurface<E>(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly canOperatePreview: boolean;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly profileId?: string | undefined;
  readonly duplicateFrom?: PreviewSessionSnapshot | undefined;
}): Promise<void> {
  if (!input.threadRef || !input.canOperatePreview) return;
  const threadRef = input.threadRef;
  await addBrowserSurface({
    threadRef,
    openPreview: input.openPreview,
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(input.duplicateFrom === undefined ? {} : { duplicateFrom: input.duplicateFrom }),
  }).then(
    (result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      showBrowserOpenFailure(squashAtomCommandFailure(result));
    },
    (error: unknown) => {
      showBrowserOpenFailure(error);
    },
  );
}

export function toggleBrowserPanel<E>(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly browserAvailable: boolean;
  readonly canOperatePreview: boolean;
  readonly previewPanelOpen: boolean;
  readonly close: () => void;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly pendingThreadKeys: Set<string>;
  readonly onOpeningChange: (threadKey: string, opening: boolean) => void;
}): void {
  if (!input.threadRef || !input.browserAvailable) return;
  if (input.previewPanelOpen) {
    input.close();
    return;
  }
  if (!input.canOperatePreview) return;
  const threadRef = input.threadRef;
  const panelSurface = selectSelectedRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const tabId = panelBrowserTabId(
    readThreadPreviewState(threadRef),
    panelSurface?.kind === "preview" ? panelSurface.resourceId : null,
  );
  if (tabId) {
    useRightPanelStore.getState().openBrowser(threadRef, tabId);
    dockFloatingPreviewInPanel(threadRef);
    return;
  }
  const threadKey = scopedThreadKey(threadRef);
  if (input.pendingThreadKeys.has(threadKey)) return;
  input.pendingThreadKeys.add(threadKey);
  input.onOpeningChange(threadKey, true);
  void openBrowserSurface({
    threadRef,
    canOperatePreview: input.canOperatePreview,
    openPreview: input.openPreview,
  }).finally(() => {
    input.pendingThreadKeys.delete(threadKey);
    input.onOpeningChange(threadKey, false);
  });
}
