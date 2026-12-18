import type { ScopedThreadRef } from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTranslation } from "../../i18n";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  RIGHT_PANEL_SHEET_CONTAINER_MAX_WIDTH,
  RIGHT_PANEL_SHEET_MEDIA_QUERY,
} from "../../rightPanelLayout";
import { Button } from "../ui/button";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "previewRuntimeTabId"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const { t } = useTranslation();
  const {
    threadRef,
    sheet: requestedSheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const viewportSheet = useMediaQuery(RIGHT_PANEL_SHEET_MEDIA_QUERY);
  const containerSheet = useSyncExternalStore(
    (onChange) => {
      if (!workspaceLayoutElement) return () => {};
      const observer = new ResizeObserver(onChange);
      observer.observe(workspaceLayoutElement);
      return () => observer.disconnect();
    },
    () =>
      workspaceLayoutElement !== null &&
      workspaceLayoutElement.clientWidth <= RIGHT_PANEL_SHEET_CONTAINER_MAX_WIDTH,
    () => false,
  );
  const sheet = requestedSheet || viewportSheet || containerSheet;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    widthStorageKey,
  });
  const previewState = useThreadPreviewState(threadRef);
  const resolvePreviewRuntimeTabId = (tabId: string) =>
    previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId);
  const sheetControls = (
    <Button variant="ghost" size="icon-xl" aria-label={t("Close panel")} onClick={onCloseSheet}>
      <XIcon />
    </Button>
  );
  if (!sheet) {
    return (
      <RightPanelTabs
        {...tabs}
        mode="inline"
        maximized={maximized}
        inlineSize={inlineSize}
        layoutControls={layoutControls}
        previewSessions={previewState.sessions}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={sheetControls}
        previewSessions={previewState.sessions}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    </RightPanelSheet>
  );
}
