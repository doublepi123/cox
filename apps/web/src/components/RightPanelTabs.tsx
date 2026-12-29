import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { contextMenuSourceOf } from "../contextMenuSource";
import { useTranslation } from "../i18n";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useProjects, useServerConfigs, useThreadShells } from "~/state/entities";
import { environmentThreadShells } from "~/state/threads";
import {
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import type {
  ContextMenuItem,
  EnvironmentId,
  PreviewSessionSnapshot,
  ProjectId,
  PullRequestState,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@t3tools/contracts";
import { getTerminalLabel } from "@t3tools/shared/terminalLabels";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  type SortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  BotIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  Files,
  Globe2,
  MessagesSquare,
  Plus,
  TerminalSquare,
  WorkflowIcon,
} from "lucide-react";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isPreviewFileSurface, type RightPanelSurface } from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  type ShortcutMatchContext,
} from "~/keybindings";
import { readLocalApi } from "~/localApi";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "~/components/ui/button";

import { Kbd } from "~/components/ui/kbd";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { ScrollArea } from "~/components/ui/scroll-area";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { useTheme } from "~/hooks/useTheme";
import type { PreviewPanelInlineSize } from "~/hooks/usePreviewPanelInlineSize";
import {
  newestPullRequestSummary,
  pullRequestEnvironment,
  threadPullRequestLinkToSummary,
  useSharedPullRequestSummary,
} from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { PreviewPanelShell, type PreviewPanelMode } from "./preview/PreviewPanelShell";
import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { resolvePullRequestState } from "./pullRequest/pullRequestPresentation";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { textDirection } from "~/textDirection";
import { preloadRightPanelSurface } from "./chat/rightPanelSurfacePreload";
export interface RightPanelTabsHandle {
  closeSelectedTabs: () => boolean;
}

export interface RightPanelTabsProps {
  ref?: Ref<RightPanelTabsHandle>;
  mode: PreviewPanelMode;
  maximized?: boolean;
  open?: boolean;
  restoreFocusOnUnmount?: (origin: HTMLElement | null) => HTMLElement | null;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: () => ShortcutMatchContext;
  widthStorageKey?: string;
  defaultWidth?: number;
  inlineSize?: PreviewPanelInlineSize;
  layoutControls?: ReactNode;
  selectionScope?: string | null;
  surfaces: readonly RightPanelSurface[];
  environmentId: EnvironmentId | null;
  activeSurfaceId: string | null;
  pendingSurfaceIds: ReadonlySet<string>;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  /** Maps server-local session ids to desktop runtime ids; session ids cannot address desktop operations. */
  previewRuntimeTabId?: ((tabId: string) => string) | undefined;
  terminalLabelsById: ReadonlyMap<string, string>;
  onActivate: (surface: RightPanelSurface) => void;
  onCloseSurface: (surface: RightPanelSurface) => void;
  onCloseSelectedSurfaces: (surfaces: readonly RightPanelSurface[]) => void;
  onCloseOtherSurfaces: (surface: RightPanelSurface) => void;
  onCloseSurfacesToRight: (surface: RightPanelSurface) => void;
  onCloseAllSurfaces: () => void;
  onMoveSurfaces?: (surfaceIds: readonly string[], targetId: string) => void;
  onCopyFilePath: (relativePath: string) => void;
  onKeepFile?: (relativePath: string) => void;
  onDuplicateBrowser?: (surface: RightPanelSurface) => void;
  onAddBrowser: () => void;
  /** Keep separate from the DOM click handler so a MouseEvent cannot become a profile id. */
  onAddBrowserInProfile: (profileId: string) => void;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;
  /** Absent where subagents are not offered (e.g. non-thread pages). */
  onAddSubagents?: (() => void) | undefined;
  /** Absent where side chats are not offered. */
  onAddSideChat?: (() => void) | undefined;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  subagentsAvailable?: boolean;
  subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
  sideChatAvailable?: boolean;
  /** Overrides the default reason while side chats are available but cannot start. */
  sideChatDisabledReason?: string | null;
  pullRequestStatusSeeds?: Readonly<Record<string, PullRequestTabStatusSeed>>;
  children: ReactNode;
}
export interface PullRequestTabStatus {
  projectId: string;
  repository: string;
  number: number;
  state: PullRequestState;
  isDraft: boolean;
}
export type PullRequestTabStatusSeed = Pick<PullRequestTabStatus, "state" | "isDraft">;
function shouldOpenDefaultBrowserProfileFromMenuClick(pointerType: string | undefined): boolean {
  return pointerType !== "touch";
}
const SURFACE_DISABLED_REASONS = {
  browser: "Enable the local browser to use previews.",
  terminal: "Terminal surfaces are only available from a project thread.",
  files: "Files are only available when a project is open.",
  diff: "Diff is only available for server threads in Git repositories.",
  pullRequest: "This thread's branch has no pull request yet.",
  pullRequests: "No linked pull requests are available.",
  subagents: "This thread has no subagents yet.",
  sideChat: "Side chats start after the first message.",
} as const;
// Closed keepMounted popups must stop blocking shortcuts once their exit transition ends.
const LAUNCHER_SHORTCUT_BLOCKING_LAYERS = [
  "dialog-popup",
  "media-dialog-popup",
  "alert-dialog-popup",
  "command-dialog-popup",
  "menu-popup",
  "select-popup",
  "popover-popup",
  "combobox-popup",
  "autocomplete-popup",
]
  .map((slot) => `[data-slot="${slot}"]:is([data-open],[data-ending-style])`)
  .concat('[data-context-menu="true"]')
  .join(",");
const SURFACE_UNAVAILABLE_HINTS = {
  browser: "Enable the local browser to use previews.",
  terminal: "Available when a project is open.",
  files: "Available when a project is open.",
  diff: "Available for Git repositories.",
  pullRequest: "No pull request on this branch yet.",
  pullRequests: "No linked pull requests available.",
  subagents: "No subagents in this thread yet.",
  sideChat: "Available after the first message.",
} as const;
type TabContextMenuAction =
  | "rename"
  | "copy-path"
  | "duplicate"
  | "close"
  | "close-selected"
  | "close-others"
  | "close-to-right"
  | "close-all";
const TAB_SCROLL_EDGE_TOLERANCE = 1;
const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];
function tabScrollViewport(root: HTMLDivElement | null): HTMLDivElement | null {
  return root?.querySelector<HTMLDivElement>('[data-slot="scroll-area-viewport"]') ?? null;
}
function previewTabIdOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): string | null {
  if (surface.kind !== "preview" || !surface.resourceId) return null;
  return sessions[surface.resourceId]?.tabId ?? null;
}
type SurfaceShortcutEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey"
> &
  Partial<Pick<KeyboardEvent, "code" | "getModifierState">>;
export function surfaceShortcutActionForKey<
  const Action extends {
    available: boolean;
    shortcut: string;
  },
>(actions: readonly Action[], event: SurfaceShortcutEvent): Action | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = surfaceShortcutKey(event);
  return (
    actions.find((action) => action.available && action.shortcut.toLowerCase() === key) ?? null
  );
}
/** Skip contenteditable=false islands to find their editable host, matching the composer typing guard. */
export function surfaceShortcutTargetsTypingContext(
  target: {
    closest(selectors: string): unknown;
  } | null,
): boolean {
  return (
    target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !=
    null
  );
}
function DisabledReasonTooltip(props: { reason: string; trigger: ReactElement }) {
  return <SharedTooltipTrigger render={props.trigger} label={props.reason} disabled={false} />;
}
function SurfaceMenuItem(props: {
  available: boolean;
  disabledReason?: string;
  shortcut: string;
  onPreload?: (() => void) | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  const item = (
    <MenuItem
      disabledHover={!props.available}
      className="max-sm:min-h-11"
      onClick={props.onClick}
      disabled={!props.available}
      aria-keyshortcuts={props.shortcut}
    >
      {props.children}
      <MenuShortcut className="max-sm:hidden">{props.shortcut}</MenuShortcut>
      {!props.available && props.disabledReason && (
        <span className="ms-auto max-w-3/5 text-wrap text-xs sm:hidden">
          {props.disabledReason}
        </span>
      )}
    </MenuItem>
  );
  if (props.available || !props.disabledReason) return item;
  return <DisabledReasonTooltip reason={props.disabledReason} trigger={item} />;
}
function RightPanelEmptyState(props: {
  open: boolean;
  onAddBrowser: () => void;
  onAddBrowserInProfile: (profileId: string) => void;
  browserProfiles: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }>;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;

  /** Absent where subagents are not offered. */
  onAddSubagents?: (() => void) | undefined;
  /** Absent where side chats are not offered. */
  onAddSideChat?: (() => void) | undefined;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;

  subagentsAvailable: boolean;
  sideChatAvailable: boolean;
  sideChatDisabledReason: string | null;
}) {
  const { t } = useTranslation();
  const [highlight, setHighlight] = useState(-1);
  const actions = [
    {
      kind: "browser",
      label: t("Browser"),
      icon: Globe2,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.browser),
      onClick: props.onAddBrowser,
    },
    {
      kind: "terminal",
      label: t("Terminal"),
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.terminal),
      onClick: props.onAddTerminal,
    },
    {
      kind: "files",
      label: t("Files"),
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.files),
      onClick: props.onAddFiles,
    },
    {
      kind: "diff",
      label: t("Diff"),
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.diff),
      onClick: props.onAddDiff,
    },
    {
      kind: "pullRequest",
      label: t("Pull request"),
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.pullRequest),
      onClick: props.onAddPullRequest,
    },
    {
      kind: "pullRequests",
      label: t("Linked pull requests"),
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: t(SURFACE_UNAVAILABLE_HINTS.pullRequests),
      onClick: props.onAddPullRequests,
    },
    ...(props.onAddSubagents
      ? [
          {
            kind: "subagents",
            label: t("Subagents"),
            description: t("Watch and open subagents running for this thread."),
            icon: BotIcon,
            shortcut: "A",
            available: props.subagentsAvailable,
            disabledReason: t(SURFACE_UNAVAILABLE_HINTS.subagents),
            onClick: props.onAddSubagents,
          },
        ]
      : []),
    ...(props.onAddSideChat
      ? [
          {
            kind: "sideChat",
            label: t("Side chat"),
            description: t("Ask a side question while this thread keeps working."),
            icon: MessagesSquare,
            shortcut: "S",
            available: props.sideChatAvailable && !props.sideChatDisabledReason,
            disabledReason: props.sideChatDisabledReason ?? t(SURFACE_UNAVAILABLE_HINTS.sideChat),
            onClick: props.onAddSideChat,
          },
        ]
      : []),
  ] as const;
  type SurfaceAction = (typeof actions)[number] & {
    readonly onPreload?: (() => void) | undefined;
  };
  const availableActions = actions.filter((action) => action.available);
  const highlightIndex =
    availableActions.length === 0 ? -1 : Math.min(highlight, availableActions.length - 1);
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!props.open) return;
    const action = surfaceShortcutActionForKey(availableActions, event);
    if (!action) return;
    if (document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
    const target = event.composedPath()[0] ?? event.target;
    if (target instanceof Element && surfaceShortcutTargetsTypingContext(target)) return;
    event.preventDefault();
    event.stopPropagation();
    action.onClick();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for surface shortcuts while the menu is mounted
  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!props.open || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey)
      return;
    if (availableActions.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setHighlight((highlightIndex + 1) % availableActions.length);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setHighlight(
        highlightIndex === -1
          ? availableActions.length - 1
          : (highlightIndex - 1 + availableActions.length) % availableActions.length,
      );
      return;
    }
    if (event.key === "Enter") {
      if (event.target !== event.currentTarget) return;
      const action = availableActions[highlightIndex];
      if (!action) return;
      event.preventDefault();
      action.onClick();
    }
  };
  const isHighlighted = (action: SurfaceAction) =>
    highlightIndex !== -1 && availableActions[highlightIndex] === action;
  const actionIcon = (action: SurfaceAction, iconClassName = "size-4") => {
    const Icon = action.icon;
    return (
      <span className="relative inline-flex shrink-0">
        <Icon className={iconClassName} />
      </span>
    );
  };
  return (
    <div
      data-workspace-focus-default
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="group"
      aria-label={t("Open a surface")}
      data-surface-launcher-keys={
        props.open ? availableActions.map((action) => action.shortcut).join("") : undefined
      }
      className={cn(
        "scrollbar-gutter-both flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto px-6 outline-none max-sm:px-2",
        "pb-(--workspace-topbar-height)",
      )}
    >
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center font-medium text-foreground text-sm">
          {t("Open a surface")}
        </h3>
        <div className="flex flex-col gap-0.5">
          {actions.map((action: SurfaceAction) =>
            action.available ? (
              <div
                key={action.label}
                className="group relative"
                onMouseEnter={() => setHighlight(availableActions.indexOf(action))}
                onMouseLeave={() =>
                  setHighlight((current) =>
                    current === availableActions.indexOf(action) ? -1 : current,
                  )
                }
              >
                <button
                  type="button"
                  onPointerEnter={"onPreload" in action ? action.onPreload : undefined}
                  onFocus={"onPreload" in action ? action.onPreload : undefined}
                  onClick={action.onClick}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60 max-sm:h-11",
                    action.kind === "browser" &&
                      props.browserProfiles.length > 1 &&
                      "max-sm:w-[calc(100%-2.75rem)]",
                    isHighlighted(action) && "bg-accent/60",
                  )}
                >
                  {actionIcon(action, "size-4")}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      action.kind === "browser" && props.browserProfiles.length > 1 && "pr-7",
                    )}
                  >
                    {action.label}
                  </span>
                  <Kbd className="max-sm:hidden">{action.shortcut}</Kbd>
                </button>
                {action.kind === "browser" && props.browserProfiles.length > 1 ? (
                  <Menu>
                    <span className="inline-flex min-w-0 absolute top-1/2 right-8 -translate-y-1/2 max-sm:right-0">
                      <MenuTrigger
                        render={
                          <Button
                            aria-label={t("Open browser in a profile")}
                            className="max-sm:size-11"
                            size="icon-xs"
                            variant="ghost-muted"
                          />
                        }
                      >
                        <ChevronDown className="size-3.5" />
                      </MenuTrigger>
                    </span>
                    <MenuPopup align="end" side="bottom" sideOffset={6} width="compact">
                      {props.browserProfiles.map((profile) => (
                        <MenuItem
                          key={profile.id}
                          onClick={() => props.onAddBrowserInProfile(profile.id)}
                        >
                          <span className="min-w-0 truncate" dir={textDirection(profile.name)}>
                            {profile.name}
                          </span>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            ) : (
              <DisabledReasonTooltip
                key={action.label}
                reason={action.disabledReason}
                trigger={
                  <div
                    role="button"
                    tabIndex={0}
                    aria-disabled="true"
                    className="flex min-h-8 w-full cursor-default items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm max-sm:min-h-11 max-sm:text-muted-foreground sm:opacity-50"
                  >
                    {actionIcon(action, "size-4")}
                    <span className="min-w-0 flex-1">
                      {action.label}
                      <span className="block text-xs sm:hidden">{action.disabledReason}</span>
                    </span>
                    <Kbd className="max-sm:hidden">{action.shortcut}</Kbd>
                  </div>
                }
              />
            ),
          )}
        </div>
      </div>
    </div>
  );
}
function surfaceTitle(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  terminalLabelsById: ReadonlyMap<string, string>,
  t: (key: string) => string,
): string {
  switch (surface.kind) {
    case "diff":
      return t("Diff");
    case "files":
      return t("Files");
    case "file":
      return surface.relativePath.slice(
        Math.max(surface.relativePath.lastIndexOf("/"), surface.relativePath.lastIndexOf("\\")) + 1,
      );
    case "terminal":
      return (
        terminalLabelsById.get(surface.activeTerminalId) ??
        getTerminalLabel(surface.activeTerminalId)
      );
    case "pull-request":
      return `#${surface.number}`;
    case "pull-requests":
      return t("Pull requests");
    case "subagents":
      return t("Subagents");
    case "side-chat":
      return t("Side chat");
    case "workflow-run":
      return surface.title;
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      if (!snapshot || snapshot.navStatus._tag === "Idle") return t("Browser");
      if (snapshot.navStatus.title.trim().length > 0) return snapshot.navStatus.title;
      try {
        return new URL(snapshot.navStatus.url).host || t("Browser");
      } catch {
        return t("Browser");
      }
    }
  }
}
function PreviewFavicon({ capturedUrl, url }: { capturedUrl: string | null; url: string | null }) {
  const publicProviderUrl = faviconUrlForOrigin(url, 32);
  return (
    <FaviconImage
      sources={[capturedUrl, publicProviderUrl]}
      fallback={<Globe2 className="size-3 shrink-0" />}
      className="size-3 shrink-0 rounded-sm object-contain"
    />
  );
}
function previewFaviconOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): {
  url: string | null;
  capturedUrl: string | null;
} {
  const snapshot =
    surface.kind === "preview" && surface.resourceId ? sessions[surface.resourceId] : null;
  const url = !snapshot || snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
  const capturedUrl = null;
  return { url, capturedUrl };
}
function SurfaceIcon({
  surface,
  previewUrl,
  previewCapturedUrl,
  theme,
  environmentId,
  pullRequestStatusSeed,
  subagentsStatus,
}: {
  surface: RightPanelSurface;
  previewUrl: string | null;
  previewCapturedUrl: string | null;
  theme: "light" | "dark";
  environmentId: EnvironmentId | null;
  pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;
  subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
}) {
  switch (surface.kind) {
    case "preview":
      return <PreviewFavicon capturedUrl={previewCapturedUrl} url={previewUrl} />;
    case "diff":
      return <FileDiff className="size-3 shrink-0" />;
    case "files":
      return <Files className="size-3 shrink-0" />;
    case "file":
      return (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={theme}
          className="size-3"
        />
      );
    case "terminal":
      return <TerminalSquare className="size-3 shrink-0" />;
    case "pull-request":
      return (
        <PullRequestSurfaceIcon
          surface={surface}
          environmentId={environmentId}
          seed={pullRequestStatusSeed}
        />
      );
    case "pull-requests":
      return <PullRequestGlyph.link className="size-3 shrink-0" />;
    case "subagents":
      return (
        <>
          <BotIcon className="size-3 shrink-0" />
          {subagentsStatus ? (
            <span
              className={cn(
                "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
                subagentsStatus === "running" ? "bg-muted-foreground" : "bg-info",
              )}
              aria-hidden
            />
          ) : null}
        </>
      );
    case "side-chat":
      return <SideChatTabIcon environmentId={environmentId} threadId={surface.threadId} />;
    case "workflow-run":
      return <WorkflowIcon className="size-3 shrink-0" />;
  }
}
/** What a side chat tab's dot shows and its title's accessible name says. */
function sideChatTabState(shell: EnvironmentThreadShell | null) {
  if (shell === null) return null;
  if (shell.hasPendingApprovals || shell.pendingSubagentRequest === "approval") {
    return "needs approval";
  }
  if (shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input") {
    return "needs input";
  }
  return threadRuntimeIsActive(shell.runtime) ? "running" : null;
}
const NO_THREAD_SHELL = Atom.make<EnvironmentThreadShell | null>(null);
const selectSideChatTabTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title;

// Static dots: a side chat tab can stay open for a whole run.
function SideChatTabIcon(props: { environmentId: EnvironmentId | null; threadId: ThreadId }) {
  const state = useAtomValue(
    props.environmentId === null
      ? NO_THREAD_SHELL
      : environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(props.environmentId, props.threadId),
        ),
    sideChatTabState,
  );
  return (
    <>
      <MessagesSquare className="size-3 shrink-0" />
      {state === null ? null : (
        <span
          className={cn(
            "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
            state === "running" ? "bg-muted-foreground" : "bg-info",
          )}
          aria-hidden
        />
      )}
    </>
  );
}
export function resolvePullRequestTabLink(
  threads: readonly Pick<EnvironmentThreadShell, "environmentId" | "pullRequests">[],
  environmentId: EnvironmentId | null,
  host: string | null,
  reference: {
    repository: string;
    number: number;
  },
) {
  if (environmentId === null || host === null) return undefined;
  // Keys are cached per object, so one target normalizes once instead of once per link.
  const target = { host, repository: reference.repository, number: reference.number };
  let newest: EnvironmentThreadShell["pullRequests"][number] | undefined;
  for (const thread of threads) {
    if (thread.environmentId !== environmentId) continue;
    for (const link of visibleThreadPullRequests(thread.pullRequests)) {
      if (!threadPullRequestKeysEqual(link, target)) continue;
      if (
        newest === undefined ||
        (link.snapshot?.syncedAt ?? "") > (newest.snapshot?.syncedAt ?? "")
      )
        newest = link;
    }
  }
  return newest;
}
function PullRequestSurfaceIcon({
  surface,
  environmentId,
  seed,
}: {
  surface: Extract<
    RightPanelSurface,
    {
      kind: "pull-request";
    }
  >;
  environmentId: EnvironmentId | null;
  seed: PullRequestTabStatusSeed | undefined;
}) {
  const resolvedEnvironmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? environmentId;
  const projects = useProjects();
  const threads = useThreadShells();
  const project = projects.find(
    (entry) => entry.environmentId === resolvedEnvironmentId && entry.id === surface.projectId,
  );
  const identity = project?.repositoryIdentity;
  const host =
    surface.host ??
    (identity?.provider
      ? sourceControlClients.changeRequestHost(identity, identity.provider)
      : null);
  const configs = useServerConfigs();
  const capabilities =
    resolvedEnvironmentId === null
      ? undefined
      : configs.get(resolvedEnvironmentId)?.environment.capabilities;
  const linkedPullRequest =
    capabilities !== undefined
      ? (resolvePullRequestTabLink(threads, resolvedEnvironmentId, host, surface) ?? null)
      : null;
  const linkedSnapshot = linkedPullRequest?.snapshot ?? null;
  const detail = useEnvironmentQuery(
    resolvedEnvironmentId === null || capabilities === undefined || linkedSnapshot !== null
      ? null
      : pullRequestEnvironment.detail({
          environmentId: resolvedEnvironmentId,
          input: {
            projectId: surface.projectId as ProjectId,
            ...(capabilities !== undefined && surface.host !== undefined
              ? { host: surface.host }
              : {}),
            repository: surface.repository,
            number: surface.number,
            allowStale: false,
          },
        }),
  ).data;
  const reference = {
    projectId: surface.projectId as ProjectId,
    repository: surface.repository,
    number: surface.number,
  };
  const sharedSummary = useSharedPullRequestSummary(resolvedEnvironmentId, reference);
  const linkedSummary =
    linkedPullRequest === null
      ? null
      : threadPullRequestLinkToSummary(linkedPullRequest, surface.projectId as ProjectId);
  const liveStatus = newestPullRequestSummary(detail, sharedSummary);
  const status =
    newestPullRequestSummary(linkedSummary, liveStatus) ?? linkedSnapshot ?? seed ?? null;
  if (status === null) {
    return <PullRequestGlyph.pullRequest className="size-3 shrink-0 text-muted-foreground" />;
  }
  const presentation = resolvePullRequestState({
    state: status.state,
    isDraft: status.isDraft ?? detail?.isDraft ?? seed?.isDraft ?? false,
  });
  return <presentation.Icon className={cn("size-3 shrink-0", presentation.toneClassName)} />;
}
function tabSortingStrategy(selectionStart: number, selectionLength: number): SortingStrategy {
  if (selectionLength < 2) return horizontalListSortingStrategy;
  const selectionEnd = selectionStart + selectionLength - 1;
  return (input) => {
    const { activeIndex, overIndex, index, rects } = input;
    if (activeIndex < selectionStart || activeIndex > selectionEnd) {
      return horizontalListSortingStrategy(input);
    }
    const first = rects[selectionStart];
    const last = rects[selectionEnd];
    const second = rects[selectionStart + 1];
    if (!first || !last || !second) return null;
    const stride = last.right - first.left + (second.left - first.right);
    if (index > selectionEnd && index <= overIndex) {
      return { x: -stride, y: 0, scaleX: 1, scaleY: 1 };
    }
    if (index < selectionStart && index >= overIndex) {
      return { x: stride, y: 0, scaleX: 1, scaleY: 1 };
    }
    return null;
  };
}

function SortableTabList(props: {
  surfaces: readonly RightPanelSurface[];
  selectedIds: readonly string[];
  onClearSelection: () => void;
  onMove: RightPanelTabsProps["onMoveSurfaces"];
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the document-level pointer sensor can finish after this list unmounts
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const surfaceIds = props.surfaces.map((surface) => surface.id);
  const { onMove, selectedIds } = props;
  const strategy = tabSortingStrategy(
    surfaceIds.findIndex((id) => id === selectedIds[0]),
    selectedIds.length,
  );
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!mounted.current || !over) return;
    const activeId = String(active.id);
    const targetId = String(over.id);
    const movingIds = selectedIds.includes(activeId) ? selectedIds : [activeId];
    if (!movingIds.includes(targetId)) onMove?.(movingIds, targetId);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      onDragStart={({ active }) => {
        if (mounted.current && !selectedIds.includes(String(active.id))) props.onClearSelection();
      }}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={surfaceIds} strategy={strategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

interface RightPanelTabHandlers {
  onKeepFile?: (relativePath: string) => void;
  onActivate: (surface: RightPanelSurface, extendSelection: boolean) => void;
  onClose: (surface: RightPanelSurface) => void;
  onAuxClick: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onContextMenu: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onFinishRename: (surfaceId: string, title: string) => void;
}
// Chromium on Linux only suppresses primary-selection paste when mouseup is cancelled.
function preventTabMiddleButtonDefault(event: ReactMouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
}
// Stable handlers and per-tab values let the compiler reuse tabs across parent renders.
function RightPanelTab(
  props: RightPanelTabHandlers & {
    surface: RightPanelSurface;
    dragDisabled: boolean;
    active: boolean;
    selected: boolean;
    tabListRef: RefObject<HTMLDivElement | null>;
    pending: boolean;
    title: string;
    audioRuntimeTabId: string | null;
    previewUrl: string | null;
    previewCapturedUrl: string | null;
    theme: "light" | "dark";
    environmentId: EnvironmentId | null;
    pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;
    subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
    renaming: boolean;
    canRename: boolean;
  },
) {
  const { t } = useTranslation();
  const { surface, onActivate, onClose, onAuxClick, onContextMenu, onFinishRename } = props;
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: surface.id,
    disabled: props.dragDisabled,
  });
  const translation = CSS.Translate.toString(transform);
  const { tabListRef, selected } = props;
  const groupTranslation = selected && isDragging ? translation : undefined;
  useLayoutEffect(() => {
    const strip = tabListRef.current;
    if (!strip || groupTranslation === undefined) return;
    strip.setAttribute("data-dragging-selection", "");
    strip.style.setProperty("--selected-tab-drag-transform", groupTranslation);
    return () => {
      strip.removeAttribute("data-dragging-selection");
      strip.style.removeProperty("--selected-tab-drag-transform");
    };
  }, [groupTranslation, tabListRef]);
  const sideChatShellAtom =
    surface.kind === "side-chat" && props.environmentId !== null
      ? environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(props.environmentId, surface.threadId),
        )
      : NO_THREAD_SHELL;
  const sideChatTitle = useAtomValue(sideChatShellAtom, selectSideChatTabTitle);
  const title = sideChatTitle ?? props.title;
  const sideChatState = useAtomValue(sideChatShellAtom, sideChatTabState);
  const subagentsTabState =
    surface.kind !== "subagents" ||
    props.subagentsStatus === null ||
    props.subagentsStatus === undefined
      ? null
      : props.subagentsStatus === "approval"
        ? "needs approval"
        : props.subagentsStatus === "user_input"
          ? "needs input"
          : "running";
  const tabActivityState = sideChatState ?? subagentsTabState;
  const content = (
    <>
      <PanelTabCloseButton label={t("Close {title}", { title })} onClick={() => onClose(surface)}>
        <SurfaceIcon
          surface={surface}
          previewUrl={props.previewUrl}
          previewCapturedUrl={props.previewCapturedUrl}
          theme={props.theme}
          environmentId={props.environmentId}
          pullRequestStatusSeed={props.pullRequestStatusSeed}
          subagentsStatus={props.subagentsStatus}
        />
        {props.pending ? (
          <span
            className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
            aria-hidden
          />
        ) : null}
      </PanelTabCloseButton>
      {props.renaming ? (
        <input
          aria-label={t("Device tab name")}
          dir={textDirection(title) ?? "auto"}
          className="w-24 min-w-0 rounded-sm bg-background px-1 outline-none ring-1 ring-inset ring-ring"
          defaultValue={title}
          ref={(element) => {
            element?.focus();
            element?.select();
          }}
          onInput={(event) => {
            event.currentTarget.dir = textDirection(event.currentTarget.value) ?? "auto";
          }}
          onBlur={(event) => onFinishRename(surface.id, event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.currentTarget.value = title;
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-pressed={props.active || props.selected}
              className="cursor-pointer flex min-w-0 items-center pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:px-1"
              aria-label={
                tabActivityState === null
                  ? undefined
                  : t("{title}, {state}", { title, state: t(tabActivityState) })
              }
              onPointerEnter={
                props.active ? undefined : () => preloadRightPanelSurface(surface.kind)
              }
              onFocus={props.active ? undefined : () => preloadRightPanelSurface(surface.kind)}
              onClick={(event) => onActivate(surface, event.shiftKey)}
            >
              <span
                className={cn("truncate", isPreviewFileSurface(surface) && "italic")}
                dir={sideChatTitle === null ? "auto" : textDirection(title)}
              >
                {title}
              </span>
            </button>
          }
          label={sideChatTitle === null ? title : <div dir={textDirection(title)}>{title}</div>}
        />
      )}
    </>
  );
  return (
    <div
      data-active-tab={props.active}
      data-selected-tab={props.selected || undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onActivate(surface, event.shiftKey);
      }}
      onMouseDown={preventTabMiddleButtonDefault}
      onMouseUp={preventTabMiddleButtonDefault}
      onAuxClick={(event) => onAuxClick(event, surface)}
      onContextMenu={(event) => onContextMenu(event, surface)}
      {...listeners}
      ref={setNodeRef}
      style={{ transform: translation, transition }}
      className={cn(
        "cursor-pointer group/tab flex h-6 max-w-36 shrink-0 items-center gap-0.5 rounded-md pr-2 pl-1.5 text-xs pointer-coarse:h-11 pointer-coarse:pl-0.5",
        props.active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        props.selected &&
          "bg-primary/15 text-foreground ring-1 ring-inset ring-primary/50 hover:bg-primary/20",
        props.selected &&
          !isDragging &&
          "in-data-dragging-selection:relative in-data-dragging-selection:z-10 in-data-dragging-selection:transform-(--selected-tab-drag-transform)! in-data-dragging-selection:transition-none!",
        (props.active || props.selected) &&
          "forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
        isDragging && "relative z-10",
      )}
    >
      {content}
    </div>
  );
}
export function RightPanelTabs({ ref, ...props }: RightPanelTabsProps) {
  const { t } = useTranslation();
  const focusedSurface = props.surfaces.find((surface) => surface.id === props.activeSurfaceId);
  const browserProfiles = useBrowserDefaults().profiles;
  const { resolvedTheme } = useTheme();
  const tabListRef = useRef<HTMLDivElement>(null);
  const addSurfaceTriggerRef = useRef<HTMLButtonElement>(null);
  const [renamingDevice, setRenamingDevice] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    scope: RightPanelTabsProps["selectionScope"];
    anchorId: string;
    endId: string;
  } | null>(null);
  const [addSurfaceMenuOpen, setAddSurfaceMenuOpen] = useState(false);
  const [tabScrollState, setTabScrollState] = useState({
    hasOverflow: false,
    canScrollLeft: false,
    canScrollRight: false,
  });
  const anchorIndex = selection
    ? props.surfaces.findIndex((surface) => surface.id === selection.anchorId)
    : -1;
  const endIndex = selection
    ? props.surfaces.findIndex((surface) => surface.id === selection.endId)
    : -1;
  const hasSelection =
    selection !== null &&
    props.open !== false &&
    selection.scope === props.selectionScope &&
    selection.anchorId === props.activeSurfaceId &&
    anchorIndex >= 0 &&
    endIndex >= 0;
  if (selection !== null && !hasSelection) setSelection(null);
  const selectedSurfaces = hasSelection
    ? props.surfaces.slice(Math.min(anchorIndex, endIndex), Math.max(anchorIndex, endIndex) + 1)
    : [];
  const selectedIds = selectedSurfaces.map((surface) => surface.id);
  const clearSelection = useStableCallback(() => setSelection(null));
  useImperativeHandle(ref, () => ({
    closeSelectedTabs: () => {
      if (!hasSelection) return false;
      props.onCloseSelectedSurfaces(selectedSurfaces);
      return true;
    },
  }));

  const updateTabScrollState = (viewport: HTMLDivElement, availableWidth: number) => {
    const hasOverflow = viewport.scrollWidth - availableWidth > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollLeft = hasOverflow && viewport.scrollLeft > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollRight =
      hasOverflow &&
      viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - TAB_SCROLL_EDGE_TOLERANCE;
    setTabScrollState((current) => {
      if (
        current.hasOverflow === hasOverflow &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
      ) {
        return current;
      }
      return { hasOverflow, canScrollLeft, canScrollRight };
    });
  };
  const scrollTabs = (direction: -1 | 1) => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    viewport.scrollBy({
      left: direction * Math.max(120, viewport.clientWidth * 0.75),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  };
  const addSurfaceActions = [
    {
      kind: "browser",
      label: t("Browser"),
      icon: Globe2,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.browser),
      onClick: props.onAddBrowser,
    },
    {
      kind: "terminal",
      label: t("Terminal"),
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.terminal),
      onClick: props.onAddTerminal,
    },
    {
      kind: "files",
      label: t("Files"),
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.files),
      onClick: props.onAddFiles,
    },
    {
      kind: "diff",
      label: t("Diff"),
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.diff),
      onClick: props.onAddDiff,
    },
    {
      kind: "pullRequest",
      label: t("Pull request"),
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.pullRequest),
      onClick: props.onAddPullRequest,
    },
    {
      kind: "pullRequests",
      label: t("Linked pull requests"),
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: t(SURFACE_DISABLED_REASONS.pullRequests),
      onClick: props.onAddPullRequests,
    },
    ...(props.onAddSubagents
      ? [
          {
            kind: "subagents",
            label: t("Subagents"),
            icon: BotIcon,
            shortcut: "A",
            available: props.subagentsAvailable === true,
            disabledReason: t(SURFACE_DISABLED_REASONS.subagents),
            onClick: props.onAddSubagents,
          },
        ]
      : []),
    ...(props.onAddSideChat
      ? [
          {
            kind: "sideChat",
            label: t("Side chat"),
            icon: MessagesSquare,
            shortcut: "S",
            available: props.sideChatAvailable === true && !props.sideChatDisabledReason,
            disabledReason: props.sideChatDisabledReason ?? t(SURFACE_DISABLED_REASONS.sideChat),
            onClick: props.onAddSideChat,
          },
        ]
      : []),
  ] as const;
  const canAddSurface = addSurfaceActions.some((action) => action.available);
  if ((props.open === false || !canAddSurface) && addSurfaceMenuOpen) setAddSurfaceMenuOpen(false);
  const addSurfaceShortcutLabel = shortcutLabelForCommand(props.keybindings, "rightPanel.new", {
    context: { rightPanelOpen: true, terminalFocus: false },
  });
  const addSurfaceLabel = t("Add panel surface");
  const addSurfaceTooltip = addSurfaceShortcutLabel
    ? t("{label} ({shortcut})", { label: addSurfaceLabel, shortcut: addSurfaceShortcutLabel })
    : addSurfaceLabel;
  const onNewSurfaceKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      resolveShortcutCommand(event, props.keybindings, {
        matchCommand: (candidate) => candidate === "rightPanel.new",
        readContext: () => ({ ...props.getShortcutContext(), rightPanelOpen: true }),
      }) !== "rightPanel.new"
    )
      return;
    if (!addSurfaceMenuOpen && document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !addSurfaceMenuOpen) {
      addSurfaceTriggerRef.current?.focus();
      setAddSurfaceMenuOpen(true);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a document keydown listener for the new surface shortcut while the panel is open
  useEffect(() => {
    if (props.open === false || !canAddSurface) return;
    document.addEventListener("keydown", onNewSurfaceKeyDown, true);
    return () => document.removeEventListener("keydown", onNewSurfaceKeyDown, true);
  }, [props.open, canAddSurface]);

  const handleAddSurfaceMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = surfaceShortcutActionForKey(addSurfaceActions, event.nativeEvent);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    setAddSurfaceMenuOpen(false);
    action.onClick();
  };
  const handleTabContextMenu = async (event: ReactMouseEvent, surface: RightPanelSurface) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readLocalApi();
    if (!api) return;
    const surfaceIndex = props.surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;
    const items: ContextMenuItem<TabContextMenuAction>[] = [];
    if (surface.kind === "preview") {
      items.push({
        id: "duplicate",
        label: t("Duplicate"),
        disabled: !props.browserAvailable || !surface.resourceId || !props.onDuplicateBrowser,
      });
    }
    if (surface.kind === "file" && surface.attachment === undefined) {
      items.push({ id: "copy-path", label: t("Copy path") });
    }
    items.push(
      selectedIds.includes(surface.id)
        ? { id: "close-selected", label: t("Close selected tabs") }
        : { id: "close", label: t("Close") },
      {
        id: "close-others",
        label: t("Close others"),
        disabled: props.surfaces.length <= 1,
      },
      {
        id: "close-to-right",
        label: t("Close to the right"),
        disabled: surfaceIndex >= props.surfaces.length - 1,
      },
      {
        id: "close-all",
        label: t("Close all"),
        disabled: props.surfaces.length === 0,
      },
    );
    const action = await api.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    switch (action) {
      case "rename":
        setRenamingDevice(surface.id);
        break;
      case "copy-path":
        if (surface.kind === "file" && surface.attachment === undefined) {
          props.onCopyFilePath(surface.relativePath);
        }
        break;
      case "duplicate":
        props.onDuplicateBrowser?.(surface);
        break;
      case "close":
        props.onCloseSurface(surface);
        break;
      case "close-selected":
        props.onCloseSelectedSurfaces(selectedSurfaces);
        break;
      case "close-others":
        props.onCloseOtherSurfaces(surface);
        break;
      case "close-to-right":
        props.onCloseSurfacesToRight(surface);
        break;
      case "close-all":
        props.onCloseAllSurfaces();
        break;
      case null:
        break;
    }
  };
  const handleTabAuxClick = (event: ReactMouseEvent, surface: RightPanelSurface) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCloseSurface(surface);
  };
  const onActivateTab = useStableCallback(
    (surface: RightPanelSurface, extendSelection: boolean) => {
      if (extendSelection && focusedSurface) {
        setSelection(
          surface.id === focusedSurface.id
            ? null
            : { scope: props.selectionScope, anchorId: focusedSurface.id, endId: surface.id },
        );
        return;
      }
      setSelection(null);
      props.onActivate(surface);
    },
  );
  const onCloseTab = useStableCallback(props.onCloseSurface);
  const onKeepFileTab = useStableCallback((relativePath: string) => {
    props.onKeepFile?.(relativePath);
  });
  const onTabAuxClick = useStableCallback(handleTabAuxClick);
  const onTabContextMenu = useStableCallback(
    (event: ReactMouseEvent, surface: RightPanelSurface) => {
      void handleTabContextMenu(event, surface);
    },
  );
  const onFinishRenameTab = useStableCallback(() => {
    setRenamingDevice(null);
  });
  // A newly active tab, or tabs that start overflowing, can sit outside the scrolled strip.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active tab DOM node into view after it changes or the tab strip starts overflowing
  useEffect(() => {
    if (!props.activeSurfaceId || !tabScrollState.hasOverflow) return;
    const activeTab = tabListRef.current?.querySelector<HTMLElement>("[data-active-tab='true']");
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeSurfaceId, tabScrollState.hasOverflow]);
  const attachTabStrip = (strip: HTMLDivElement | null) => {
    const root = strip?.querySelector<HTMLDivElement>("[data-right-panel-tab-list]") ?? null;
    const viewport = tabScrollViewport(root);
    if (!strip || !root || !viewport) return;
    tabListRef.current = root;
    const update = () => updateTabScrollState(viewport, strip.clientWidth);
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      let delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= viewport.clientWidth;
      if (delta === 0) return;
      const previousScrollLeft = viewport.scrollLeft;
      viewport.scrollLeft += delta;
      if (viewport.scrollLeft === previousScrollLeft) return;
      event.preventDefault();
      update();
    };
    const content = viewport.firstElementChild;
    const stopObserving = observeResize(
      content ? [strip, viewport, content] : [strip, viewport],
      update,
    );
    viewport.addEventListener("scroll", update, { passive: true });
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    update();
    return () => {
      tabListRef.current = null;
      stopObserving();
      viewport.removeEventListener("scroll", update);
      viewport.removeEventListener("wheel", handleWheel);
    };
  };
  return (
    <PreviewPanelShell
      workspaceArea
      workspaceFocusKey={`panel:${props.environmentId}:${props.activeSurfaceId ?? "empty"}`}
      workspaceLabel={
        focusedSurface
          ? t("Workspace panel: {title}", {
              title: surfaceTitle(
                focusedSurface,
                props.previewSessions,
                props.terminalLabelsById,
                t,
              ),
            })
          : t("Workspace panel")
      }
      mode={props.mode}
      {...(props.maximized !== undefined ? { maximized: props.maximized } : {})}
      {...(props.open !== undefined ? { open: props.open } : {})}
      {...(props.restoreFocusOnUnmount
        ? { restoreFocusOnUnmount: props.restoreFocusOnUnmount }
        : {})}
      {...(props.widthStorageKey !== undefined ? { widthStorageKey: props.widthStorageKey } : {})}
      {...(props.defaultWidth !== undefined ? { defaultWidth: props.defaultWidth } : {})}
      {...(props.inlineSize ? { inlineSize: props.inlineSize } : {})}
    >
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pl-2 pointer-coarse:min-h-12 max-[768px]:pl-[calc(env(safe-area-inset-left)+3.75rem)]",
          props.mode === "inline" && !props.layoutControls ? "pr-28" : "pr-3",
          props.mode === "inline" && props.maximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
        data-right-panel-tabbar
      >
        <div ref={attachTabStrip} className="flex min-w-0 flex-1 items-center gap-1">
          <ScrollArea
            radius="none"
            hideScrollbars
            scrollFade
            sizing="flex"
            data-right-panel-tab-list
            data-drag-region-clipped-no-drag={tabScrollState.hasOverflow ? "" : undefined}
            onKeyDown={(event) => {
              if (!hasSelection || event.key !== "Escape" || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              clearSelection();
            }}
          >
            <div className="flex h-full w-max min-w-full items-center gap-1 in-data-dragging-selection:overflow-x-clip">
              <SortableTabList
                key={props.selectionScope}
                surfaces={props.surfaces}
                selectedIds={selectedIds}
                onClearSelection={clearSelection}
                onMove={props.onMoveSurfaces}
              >
                {props.surfaces.map((surface) => {
                  const previewTabId = previewTabIdOf(surface, props.previewSessions);
                  const favicon = previewFaviconOf(surface, props.previewSessions);
                  return (
                    <RightPanelTab
                      key={surface.id}
                      surface={surface}
                      dragDisabled={!props.onMoveSurfaces || renamingDevice === surface.id}
                      selected={selectedIds.includes(surface.id)}
                      tabListRef={tabListRef}
                      active={surface.id === props.activeSurfaceId}
                      pending={props.pendingSurfaceIds.has(surface.id)}
                      title={surfaceTitle(
                        surface,
                        props.previewSessions,
                        props.terminalLabelsById,
                        t,
                      )}
                      audioRuntimeTabId={
                        previewTabId ? (props.previewRuntimeTabId?.(previewTabId) ?? null) : null
                      }
                      previewUrl={favicon.url}
                      previewCapturedUrl={favicon.capturedUrl}
                      theme={resolvedTheme}
                      environmentId={props.environmentId}
                      pullRequestStatusSeed={props.pullRequestStatusSeeds?.[surface.id]}
                      subagentsStatus={props.subagentsStatus}
                      renaming={renamingDevice === surface.id}
                      canRename={false}
                      onActivate={onActivateTab}
                      onKeepFile={onKeepFileTab}
                      onClose={onCloseTab}
                      onAuxClick={onTabAuxClick}
                      onContextMenu={onTabContextMenu}
                      onFinishRename={onFinishRenameTab}
                    />
                  );
                })}
              </SortableTabList>
              {props.open !== false && canAddSurface ? (
                <Menu open={addSurfaceMenuOpen} onOpenChange={setAddSurfaceMenuOpen}>
                  <SharedTooltipTrigger
                    render={
                      <MenuTrigger
                        ref={addSurfaceTriggerRef}
                        render={
                          <Button
                            aria-label={addSurfaceLabel}
                            className="max-sm:size-11"
                            size="icon-xs"
                            variant="ghost-muted"
                          />
                        }
                      />
                    }
                    label={addSurfaceTooltip}
                    side="bottom"
                    disabled={addSurfaceMenuOpen}
                  >
                    <Plus className="size-3.5" />
                  </SharedTooltipTrigger>
                  <MenuPopup
                    align="start"
                    side="bottom"
                    sideOffset={6}
                    onKeyDownCapture={handleAddSurfaceMenuKeyDown}
                  >
                    {addSurfaceActions.map(
                      (
                        action: (typeof addSurfaceActions)[number] & {
                          readonly onPreload?: (() => void) | undefined;
                        },
                      ) => {
                        const Icon = action.icon;
                        if (action.kind === "browser" && action.available) {
                          return (
                            <MenuSub key={action.label}>
                              <MenuSubTrigger
                                compactArrow
                                className="max-sm:min-h-11"
                                aria-keyshortcuts={action.shortcut}
                                onClick={(event) => {
                                  const pointerType =
                                    "pointerType" in event.nativeEvent &&
                                    typeof event.nativeEvent.pointerType === "string"
                                      ? event.nativeEvent.pointerType
                                      : undefined;
                                  if (!shouldOpenDefaultBrowserProfileFromMenuClick(pointerType))
                                    return;
                                  setAddSurfaceMenuOpen(false);
                                  action.onClick();
                                }}
                              >
                                <Icon />
                                {action.label}
                                <MenuShortcut className="max-sm:hidden">
                                  {action.shortcut}
                                </MenuShortcut>
                              </MenuSubTrigger>
                              <MenuSubPopup width="compact">
                                {browserProfiles.map((profile) => (
                                  <MenuItem
                                    key={profile.id}
                                    onClick={() => props.onAddBrowserInProfile(profile.id)}
                                  >
                                    <span className="min-w-0 truncate">{profile.name}</span>
                                  </MenuItem>
                                ))}
                              </MenuSubPopup>
                            </MenuSub>
                          );
                        }
                        return (
                          <SurfaceMenuItem
                            key={action.label}
                            available={action.available}
                            disabledReason={action.disabledReason}
                            shortcut={action.shortcut}
                            {...("onPreload" in action ? { onPreload: action.onPreload } : {})}
                            onClick={action.onClick}
                          >
                            <Icon />
                            {action.label}
                          </SurfaceMenuItem>
                        );
                      },
                    )}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </ScrollArea>
          {tabScrollState.hasOverflow ? (
            <div
              className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
              role="group"
              aria-label={t("Scroll panel tabs")}
            >
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex">
                    <Button
                      aria-label={t("Scroll tabs left")}
                      disabled={!tabScrollState.canScrollLeft}
                      onClick={() => scrollTabs(-1)}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <ChevronLeft />
                    </Button>
                  </span>
                }
                label={t("Scroll tabs left")}
              />
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex">
                    <Button
                      aria-label={t("Scroll tabs right")}
                      disabled={!tabScrollState.canScrollRight}
                      onClick={() => scrollTabs(1)}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <ChevronRight />
                    </Button>
                  </span>
                }
                label={t("Scroll tabs right")}
              />
            </div>
          ) : null}
        </div>
        {props.layoutControls}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>
        {props.activeSurfaceId === null ? (
          <RightPanelEmptyState
            open={props.open ?? true}
            onAddBrowser={props.onAddBrowser}
            onAddBrowserInProfile={props.onAddBrowserInProfile}
            browserProfiles={browserProfiles}
            onAddTerminal={props.onAddTerminal}
            onAddDiff={props.onAddDiff}
            onAddFiles={props.onAddFiles}
            onAddPullRequest={props.onAddPullRequest}
            onAddPullRequests={props.onAddPullRequests}
            onAddSubagents={props.onAddSubagents}
            onAddSideChat={props.onAddSideChat}
            browserAvailable={props.browserAvailable}
            terminalAvailable={props.terminalAvailable}
            diffAvailable={props.diffAvailable}
            filesAvailable={props.filesAvailable}
            pullRequestAvailable={props.pullRequestAvailable}
            pullRequestsAvailable={props.pullRequestsAvailable}
            subagentsAvailable={props.subagentsAvailable === true}
            sideChatAvailable={props.sideChatAvailable === true}
            sideChatDisabledReason={props.sideChatDisabledReason ?? null}
          />
        ) : (
          props.children
        )}
      </div>
    </PreviewPanelShell>
  );
}
