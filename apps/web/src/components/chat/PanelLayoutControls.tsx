import { preloadThreadTerminalDrawer } from "../PersistentThreadTerminals";
import { useTranslation } from "../../i18n";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Globe2, PanelBottomIcon, PanelRightIcon, SquareMenuIcon, WrenchIcon } from "lucide-react";
import { Maximize2, Minimize2 } from "lucide";
import { MorphIcon } from "~/components/MorphIcon";
import { memo, useRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { requestWorkspaceContentFocus } from "~/lib/workspaceFocus";

import { useIsCompactPhoneViewport } from "../../mobile/mobileShellBridge";
import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { PopoverCreateHandle, PopoverTrigger } from "../ui/popover";
import { Toggle } from "../ui/toggle";

export interface PanelLayoutControlsProps {
  compactMenuItems?: ReactNode;
  showThreadPanelControl?: boolean;
  showTerminalControl?: boolean;
  showRightPanelControl?: boolean;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  terminalShortcutLabel: string | null;
  threadPanelOpen: boolean;
  threadPanelPresentation: ThreadPanelPresentation;
  threadPanelPopoverHandle?: ReturnType<typeof PopoverCreateHandle>;
  threadPanelShortcutLabel: string | null;
  rightPanelAvailable: boolean;
  rightPanelOpen: boolean;
  rightPanelShortcutLabel: string | null;
  rightPanelUnavailableLabel?: string;
  browserAvailable?: boolean;
  browserOpen?: boolean;
  browserOpening?: boolean;
  onToggleBrowser?: (() => void) | undefined;
  onToggleTerminal: () => void;
  onToggleThreadPanel: () => void;
  onToggleRightPanel: () => void;
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  compactMenuItems,
  showThreadPanelControl = true,
  showTerminalControl = true,
  showRightPanelControl = true,
  terminalAvailable,
  terminalOpen,
  terminalShortcutLabel,
  threadPanelOpen,
  threadPanelPresentation,
  threadPanelPopoverHandle,
  threadPanelShortcutLabel,
  rightPanelAvailable,
  rightPanelOpen,
  rightPanelShortcutLabel,
  rightPanelUnavailableLabel,
  browserAvailable = false,
  browserOpen = false,
  browserOpening = false,
  onToggleBrowser,
  onToggleTerminal,
  onToggleThreadPanel,
  onToggleRightPanel,
}: PanelLayoutControlsProps) {
  const closeFromPanelByPointer = useRef(false);
  const compact = useIsCompactPhoneViewport();
  const { t } = useTranslation();
  if (compact && showThreadPanelControl && showTerminalControl && showRightPanelControl) {
    return (
      <Menu>
        <MenuTrigger
          aria-label={t("Tools")}
          data-right-panel-toggle
          render={<Button variant="ghost-muted" size="icon-xl" />}
        >
          <WrenchIcon aria-hidden className="size-4.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuCheckboxItem
            indicatorPlacement="end"
            checked={threadPanelOpen}
            onCheckedChange={onToggleThreadPanel}
            closeOnClick
          >
            <span className="flex min-h-9 items-center gap-2">
              <SquareMenuIcon aria-hidden />
              {t("Thread details")}
            </span>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            indicatorPlacement="end"
            checked={terminalOpen}
            disabled={!terminalAvailable}
            onPointerEnter={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onFocus={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onCheckedChange={onToggleTerminal}
            closeOnClick
          >
            <span className="flex min-h-9 items-center gap-2">
              <PanelBottomIcon aria-hidden />
              {t("Terminal")}
            </span>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            indicatorPlacement="end"
            checked={rightPanelOpen}
            disabled={!rightPanelAvailable}
            onCheckedChange={onToggleRightPanel}
            closeOnClick
          >
            <span className="flex min-h-9 items-center gap-2">
              <PanelRightIcon aria-hidden />
              {t("Right panel")}
            </span>
          </MenuCheckboxItem>
          {browserAvailable && onToggleBrowser ? (
            <MenuCheckboxItem
              indicatorPlacement="end"
              checked={browserOpen}
              disabled={browserOpening}
              aria-busy={browserOpening || undefined}
              onCheckedChange={() => onToggleBrowser()}
              closeOnClick
              data-browser-toggle
            >
              <span className="flex min-h-9 items-center gap-2">
                <Globe2 aria-hidden />
                {t("Browser")}
              </span>
            </MenuCheckboxItem>
          ) : null}
          {compactMenuItems}
        </MenuPopup>
      </Menu>
    );
  }
  const threadPanelToggle = (
    <Toggle
      pressed={threadPanelOpen}
      onPressedChange={threadPanelPresentation === "popover" ? undefined : onToggleThreadPanel}
      aria-label={t("Toggle thread details panel")}
      variant="ghost"
      size="sm"
    >
      <SquareMenuIcon className="size-4" />
    </Toggle>
  );
  const threadPanelControl = (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      side="bottom"
      label={
        threadPanelShortcutLabel
          ? t("Toggle thread details ({shortcut})", { shortcut: threadPanelShortcutLabel })
          : t("Toggle thread details")
      }
    >
      {threadPanelPresentation === "popover" ? (
        <PopoverTrigger handle={threadPanelPopoverHandle} render={threadPanelToggle} />
      ) : (
        threadPanelToggle
      )}
    </SharedTooltipTrigger>
  );

  return (
    <div
      className="flex h-full shrink-0 items-center gap-0.5 max-sm:[&_button]:h-11 max-sm:[&_button]:min-w-11 sm:gap-1 [-webkit-app-region:no-drag]"
      data-panel-layout-controls
    >
      {showThreadPanelControl ? threadPanelControl : null}
      {showTerminalControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          side="bottom"
          label={
            terminalAvailable
              ? terminalShortcutLabel
                ? t("Toggle terminal drawer ({shortcut})", { shortcut: terminalShortcutLabel })
                : t("Toggle terminal drawer")
              : t("Terminal drawer is unavailable")
          }
        >
          <Toggle
            pressed={terminalOpen}
            onPointerEnter={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onFocus={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onPressedChange={onToggleTerminal}
            aria-label={t("Toggle terminal drawer")}
            variant="ghost"
            size="sm"
            disabled={!terminalAvailable}
          >
            <PanelBottomIcon className="size-4" />
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
      {showRightPanelControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          side="bottom"
          label={
            rightPanelAvailable
              ? rightPanelShortcutLabel
                ? t("Toggle right panel ({shortcut})", { shortcut: rightPanelShortcutLabel })
                : t("Toggle right panel")
              : (rightPanelUnavailableLabel ?? t("Right panel is unavailable"))
          }
        >
          <Toggle
            pressed={rightPanelOpen}
            onPointerDown={() => {
              closeFromPanelByPointer.current =
                rightPanelOpen &&
                document.activeElement?.closest('[data-workspace-area="panel"]') != null;
            }}
            onPressedChange={(_pressed, { event }) => {
              const focusContent =
                event instanceof MouseEvent && event.detail > 0 && closeFromPanelByPointer.current;
              closeFromPanelByPointer.current = false;
              onToggleRightPanel();
              if (focusContent) requestWorkspaceContentFocus();
            }}
            aria-label={t("Toggle right panel")}
            data-right-panel-toggle
            variant="ghost"
            size="sm"
            disabled={!rightPanelAvailable}
          >
            <PanelRightIcon className="size-4" />
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
});

export const RightPanelMaximizeControl = memo(function RightPanelMaximizeControl({
  maximized,
  onToggle,
  shortcutLabel,
}: {
  maximized: boolean;
  onToggle: () => void;
  shortcutLabel: string | null;
}) {
  const { t } = useTranslation();
  const label = t(maximized ? "Restore panel size" : "Maximize panel");
  const tooltipLabel = shortcutLabel
    ? t(maximized ? "Restore panel size ({shortcut})" : "Maximize panel ({shortcut})", {
        shortcut: shortcutLabel,
      })
    : label;
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0 [-webkit-app-region:no-drag]" />}
      side="bottom"
      label={tooltipLabel}
    >
      {
        <Toggle
          pressed={maximized}
          onPressedChange={onToggle}
          aria-label={label}
          variant="ghost"
          size="sm"
        >
          <MorphIcon className="size-4" icon={maximized ? Minimize2 : Maximize2} />
        </Toggle>
      }
    </SharedTooltipTrigger>
  );
});

/** The thread panel toggle on a header whose right side the inline right panel covers. */
export function ThreadPanelHeaderControl(props: PanelLayoutControlsProps) {
  return (
    <div
      className="absolute top-[var(--workspace-controls-top)] right-[calc(env(safe-area-inset-right)+0.75rem)] z-50 flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]"
      data-workspace-titlebar-controls
    >
      <PanelLayoutControls {...props} showTerminalControl={false} showRightPanelControl={false} />
    </div>
  );
}

/** The window's top-right panel controls, with the maximize toggle while the panel is open. */
export function WorkspaceTitlebarControls(props: {
  readonly showMaximizeControl: boolean;
  readonly rightPanelOpen: boolean;
  readonly animationsActive: boolean;
  readonly maximized: boolean;
  readonly onToggleMaximized: () => void;
  readonly maximizeShortcutLabel?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="pointer-events-none fixed top-[var(--workspace-fixed-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-1 [-webkit-app-region:no-drag]"
      data-workspace-titlebar-controls
    >
      {props.showMaximizeControl ? (
        <span
          aria-hidden={!props.rightPanelOpen}
          // Fading out on close would show it beside the thread details toggle that replaces it.
          className={cn(
            "flex shrink-0",
            props.rightPanelOpen &&
              props.animationsActive &&
              "motion-safe:transition-opacity motion-safe:duration-(--panel-animation-duration) motion-safe:ease-out",
            props.rightPanelOpen
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none absolute right-full mr-1 opacity-0",
          )}
          inert={!props.rightPanelOpen}
        >
          <RightPanelMaximizeControl
            maximized={props.maximized}
            onToggle={props.onToggleMaximized}
            shortcutLabel={props.maximizeShortcutLabel ?? null}
          />
        </span>
      ) : null}
      <div className="pointer-events-auto flex h-full items-center">{props.children}</div>
    </div>
  );
}
