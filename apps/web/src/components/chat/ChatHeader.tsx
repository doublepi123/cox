import { useAtomValue } from "@effect/atom-react";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { shortcutLabelForCommand } from "~/keybindings";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopedProjectKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ChevronDownIcon, Globe2, MonitorIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";

import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjectIconFallbacks } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";

import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { useDesktopComputerUse } from "../../hooks/useDesktopComputerUse";
import {
  DESKTOP_COMPUTER_PERMISSIONS,
  desktopComputerAgentBlockReason,
  desktopComputerAgentSupport,
  desktopComputerChromeStateFromStatus,
  desktopComputerControlIndicatorState,
  desktopComputerDesktopBlockReason,
  desktopComputerPermissionLabel,
  missingDesktopComputerPermissions,
  type DesktopComputerAgentSupport,
  type DesktopComputerCapabilitySupport,
  type DesktopComputerChromeState,
  type DesktopComputerControlIndicatorState,
} from "../../lib/desktopComputerUse";
import { MobileBranchOverflowTrigger } from "../BranchToolbar";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useIsCompactPhoneViewport } from "~/mobile/mobileShellBridge";
import { KnowledgeLauncher } from "../knowledge/KnowledgeLauncher";
import { Button } from "../ui/button";
import { ComputerPanel } from "./ComputerPanel";
import { LinkedChromeButton } from "./LinkedChromeButton";
interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: {
    threadId: ThreadId;
    title: string;
    description?: string;
  } | null;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  onNewThreadInProject: () => void;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  computerControlAgentSupported?: boolean | DesktopComputerAgentSupport | undefined;
  computerControlMcpToolsSupported?: boolean | undefined;
  computerControlModelImageSupported?: boolean | undefined;
  browserAvailable?: boolean | undefined;
  canOperatePreview?: boolean | undefined;
  browserOpen?: boolean | undefined;
  browserOpening?: boolean | undefined;
  browserShortcutLabel?: string | null | undefined;
  onToggleBrowser?: (() => void) | undefined;
  embedded?: boolean | undefined;
}
function resolveRenameCommit(input: { readonly title: string; readonly originalTitle: string }):
  | {
      action: "commit";
      title: string;
    }
  | {
      action: "reject-empty";
    }
  | {
      action: "noop";
    } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}
const COMPUTER_CONTROL_INDICATOR_LABELS: Record<DesktopComputerControlIndicatorState, string> = {
  ready: "Computer control ready",
  waiting: "Computer control waiting for permission",
  "stop-shortcut": "Stop shortcut unavailable",
  "restart-required": "Computer control needs a restart",
  error: "Computer control engine error",
  unsupported: "Agent does not support computer control",
  unknown: "Computer control support unknown",
  stopped: "Computer control stopped",
};

const CAPABILITY_SUPPORT_LABELS: Record<DesktopComputerCapabilitySupport, string> = {
  supported: "Supported",
  unsupported: "Not supported",
  unknown: "Unknown",
};

// Delay the input-swallowing native menu through the double-click rename interval.
export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
  computerControlAgentSupported,
  computerControlMcpToolsSupported,
  computerControlModelImageSupported,
  browserAvailable = false,
  canOperatePreview = false,
  browserOpen = false,
  browserOpening = false,
  browserShortcutLabel = null,
  onToggleBrowser,
  embedded = false,
}: ChatHeaderProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const computer = useDesktopComputerUse();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [computerControlChrome, setComputerControlChrome] =
    useState<DesktopComputerChromeState>("unknown");
  const [computerPanelState, setComputerPanelState] = useState<{
    readonly threadKey: string;
    readonly open: boolean;
  } | null>(null);
  const compact = useIsCompactPhoneViewport();
  useEffect(() => {
    const bridge = window.coxDesktop;
    if (!bridge?.browserLinkStatus) {
      setComputerControlChrome(bridge?.startBrowserLink ? "unknown" : "unavailable");
      return;
    }
    if (activeThreadEnvironmentId !== primaryEnvironmentId) {
      setComputerControlChrome("unavailable");
      return;
    }
    let disposed = false;
    const refresh = () => {
      void bridge.browserLinkStatus?.(activeThreadId).then(
        (status) => {
          if (!disposed) setComputerControlChrome(desktopComputerChromeStateFromStatus(status));
        },
        () => {
          if (!disposed) setComputerControlChrome("unknown");
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("focus", refresh);
    };
  }, [activeThreadEnvironmentId, activeThreadId, primaryEnvironmentId]);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(activeProject, projectGroupingSettings);
  const activeProjectName = activeProject
    ? (scratchProjectDefaultLabel(activeProject, t) ?? activeProject.title)
    : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    parentThreadLink,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: t("Thread title cannot be empty") });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: t("Failed to rename thread"),
          description: t(thrownErrorMessage(error, "An error occurred.")),
        });
      }
    });
  };
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { openMenu, closeMenu } = useThreadActionMenu({
    shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command),
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
  });
  const titleButtonRef = useRef<HTMLButtonElement | null>(null);
  const titleMenuTimerRef = useRef<number | null>(null);
  const cancelPendingTitleMenu = () => {
    if (titleMenuTimerRef.current === null) return;
    clearTimeout(titleMenuTimerRef.current);
    titleMenuTimerRef.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending title-menu timer when the thread switches or the header unmounts
  useEffect(
    () => () => {
      if (titleMenuTimerRef.current === null) return;
      clearTimeout(titleMenuTimerRef.current);
      titleMenuTimerRef.current = null;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A pending title menu belongs to the thread that was clicked, so switching threads drops it.
    [activeThreadEnvironmentId, activeThreadId],
  );
  const openTitleMenuNow = (event: ReactMouseEvent<HTMLButtonElement>) => {
    cancelPendingTitleMenu();
    const rect = titleButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    openTitleMenuNow(event);
  };
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    cancelPendingTitleMenu();
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null || !event.currentTarget.contains(event.target as Node)) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    cancelPendingTitleMenu();
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: t("Project settings"), icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  const computerControlSupport: DesktopComputerAgentSupport =
    typeof computerControlAgentSupported === "object"
      ? computerControlAgentSupported
      : computerControlAgentSupported === true
        ? desktopComputerAgentSupport({ mcpTools: true, imageInput: true })
        : computerControlAgentSupported === false
          ? desktopComputerAgentSupport({ mcpTools: false, imageInput: false })
          : desktopComputerAgentSupport({
              mcpTools: computerControlMcpToolsSupported,
              imageInput: computerControlModelImageSupported,
            });
  const computerControlPlatform = window.coxDesktop?.platform;
  const computerControlState = desktopComputerControlIndicatorState(
    computer.state,
    computerControlSupport,
  );
  const computerControlDesktopBlock = desktopComputerDesktopBlockReason(computer.state);
  const computerControlAgentBlock = desktopComputerAgentBlockReason(computerControlSupport);
  const computerControlMissing = computer.state
    ? missingDesktopComputerPermissions(computer.state)
    : [];
  const computerControlMissingNames = computerControlMissing
    .map((permission) => t(desktopComputerPermissionLabel(permission, computerControlPlatform)))
    .join(", ");
  const computerControlLabel = computerControlState
    ? computerControlState === "waiting"
      ? computerControlDesktopBlock === "permissions"
        ? computerControlPlatform === "win32"
          ? t("Computer control waiting for setup")
          : t("Computer control waiting for permission")
        : t("Computer control waiting for setup")
      : t(COMPUTER_CONTROL_INDICATOR_LABELS[computerControlState])
    : null;
  const computerControlLines: string[] = [];
  if (computerControlLabel !== null) computerControlLines.push(computerControlLabel);
  if (computerControlState === "waiting") {
    if (computerControlDesktopBlock === "engine-missing") {
      computerControlLines.push(t("Computer control engine is missing."));
    } else if (computerControlDesktopBlock === "engine-downloading") {
      computerControlLines.push(t("Downloading the computer control engine…"));
    } else if (computerControlMissing.length > 0) {
      computerControlLines.push(
        computerControlPlatform === "win32"
          ? t("Not ready: {items}", { items: computerControlMissingNames })
          : t("Missing permissions: {permissions}", {
              permissions: computerControlMissingNames,
            }),
      );
    } else {
      computerControlLines.push(t("Computer control is not ready yet."));
    }
  } else if (computerControlState === "stop-shortcut") {
    computerControlLines.push(t("Input is paused until the global stop shortcut works again."));
  } else if (computerControlState === "restart-required") {
    computerControlLines.push(
      computer.state?.engine === "error"
        ? t("Quit and reopen Cox to start the computer control engine.")
        : t("Restart Cox to finish setting up computer control."),
    );
  } else if (computerControlState === "error") {
    computerControlLines.push(computer.state?.engineMessage ?? t("Computer control engine error"));
  } else if (computerControlState === "ready") {
    computerControlLines.push(t("Computer control is ready for this agent."));
  } else if (computerControlState === "unsupported") {
    computerControlLines.push(
      computerControlAgentBlock === "image-unsupported"
        ? t("This model cannot read images. Choose a model with image input.")
        : t("This agent cannot use computer control. Choose an agent with MCP tool support."),
    );
  } else if (computerControlState === "unknown") {
    computerControlLines.push(
      computerControlAgentBlock === "image-unknown"
        ? t("Image input support for this model is unknown. Choose a model with image input.")
        : t("Computer control support for this agent is unknown. Wait for the session to connect."),
    );
  } else if (computerControlState === "stopped") {
    computerControlLines.push(t("Computer control was stopped. Resume it in Tools settings."));
  }
  if (computer.state) {
    const engineStatus =
      computer.state.engine === "ready"
        ? t("Ready")
        : computer.state.engine === "downloading"
          ? t("Downloading…")
          : computer.state.engine === "error"
            ? t("Error")
            : t("Missing");
    computerControlLines.push(`${t("Engine")}: ${engineStatus}`);
    if (computer.state.restartRequired) {
      computerControlLines.push(t("Restart Cox to finish setting up computer control."));
    }
    computerControlLines.push(
      `${t("System grants")}: ${DESKTOP_COMPUTER_PERMISSIONS.map((permission) => {
        const status = computer.state?.permissions[permission] ?? "unknown";
        return `${t(desktopComputerPermissionLabel(permission, computerControlPlatform))}: ${
          status === "granted" ? t("Granted") : status === "denied" ? t("Missing") : t("Unknown")
        }`;
      }).join(", ")}`,
    );
  } else {
    computerControlLines.push(`${t("Desktop connection")}: ${t("Not connected")}`);
  }
  computerControlLines.push(
    `${t("Agent MCP tools")}: ${t(CAPABILITY_SUPPORT_LABELS[computerControlSupport.mcpTools])}`,
    `${t("Model image input")}: ${t(CAPABILITY_SUPPORT_LABELS[computerControlSupport.imageInput])}`,
    `${t("Application path")}: ${computer.state?.appPath ?? t("Unknown")}`,
    `${t("Linked Chrome")}: ${
      computerControlChrome === "connected"
        ? t("Connected")
        : computerControlChrome === "disconnected"
          ? t("Not connected")
          : computerControlChrome === "unavailable"
            ? t("Unavailable")
            : t("Unknown")
    }`,
  );
  const computerControlTooltip = computerControlLines.join("\n");
  const activeThreadKey = `${activeThreadEnvironmentId}:${activeThreadId}`;
  const computerPanelOpen =
    computerPanelState?.threadKey === activeThreadKey && computerPanelState.open;
  const computerPanelAvailable =
    (primaryEnvironmentId === null || activeThreadEnvironmentId === primaryEnvironmentId) &&
    typeof window.coxDesktop?.getComputerPanel === "function" &&
    typeof window.coxDesktop?.controlComputerPanel === "function";
  const openComputerControlSettings = () => {
    if (window.coxDesktop?.openSettings) {
      void window.coxDesktop.openSettings("/settings/tools#computer-control");
    } else {
      void navigate({ to: "/settings/tools", hash: "computer-control" });
    }
  };
  const browserControlAvailable =
    !compact && !embedded && browserAvailable && canOperatePreview && onToggleBrowser !== undefined;
  const linkedChromeAvailable =
    activeThreadEnvironmentId === primaryEnvironmentId &&
    canOperateThread &&
    typeof window.coxDesktop?.startBrowserLink === "function";
  return (
    <>
      <div
        ref={breadcrumbContainerRef}
        data-chat-header-title=""
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 sm:gap-3 [-webkit-app-region:no-drag]",
          rightPanelOpen ? "pr-10" : "pr-28",
        )}
        onContextMenu={handleHeaderContextMenu}
      >
        <WorkspaceBreadcrumb
          ariaLabel={t("Thread breadcrumb")}
          className="flex-1 overflow-clip [overflow-clip-margin:2px]"
        >
          {activeProject ? (
            <>
              <WorkspaceBreadcrumbItem className="shrink">
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("New thread in {project}", {
                        project: activeProjectName ?? "",
                      })}
                      onClick={onNewThreadInProject}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-abandons-rename
                    />
                  }
                  side="top"
                  label={t("New thread in {project}", { project: activeProjectName ?? "" })}
                >
                  <ProjectFavicon
                    project={activeProject}
                    fallbackProjects={iconFallbacks}
                    className="size-3.5"
                  />
                  <WorkspaceBreadcrumbText className="max-w-40">
                    {activeProjectName}
                  </WorkspaceBreadcrumbText>
                </SharedTooltipTrigger>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          {parentThreadLink ? (
            <>
              <WorkspaceBreadcrumbItem>
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={
                        parentThreadLink.description ??
                        t("Open parent thread: {title}", { title: parentThreadLink.title })
                      }
                      onClick={() => onOpenThread(parentThreadLink.threadId)}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-abandons-rename
                    />
                  }
                  side="top"
                  label={parentThreadLink.description ?? parentThreadLink.title}
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {parentThreadLink.title}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}
                </SharedTooltipTrigger>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
            {renamingTitle !== null ? (
              <input
                autoFocus
                dir="auto"
                aria-label={t("Thread title")}
                className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
                defaultValue={renamingTitle}
                onBlur={(event) => {
                  if (renameCommittedRef.current) return;
                  // Leaving by a breadcrumb button abandons an unfinished title; every other blur saves it.
                  if (
                    event.relatedTarget instanceof HTMLElement &&
                    event.relatedTarget.closest("[data-abandons-rename]")
                  ) {
                    setRenaming(null);
                    return;
                  }
                  commitRename(event.currentTarget.value);
                }}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={handleRenameKeyDown}
              />
            ) : isServerThread ? (
              <SharedTooltipTrigger
                render={
                  <button
                    ref={titleButtonRef}
                    type="button"
                    aria-label={t("Thread actions for {title}", { title: activeThreadTitle })}
                    aria-haspopup="menu"
                    onClick={openMenuFromTitle}
                    onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                    onBlur={cancelPendingTitleMenu}
                    className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:min-h-11 max-sm:flex-1 max-sm:overflow-hidden max-sm:rounded-md"
                  />
                }
                side="top"
                label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
              >
                <h2
                  className="min-w-0 max-sm:flex-1 max-sm:overflow-hidden"
                  dir={textDirection(activeThreadTitle)}
                >
                  <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                </h2>
                <ChevronDownIcon
                  aria-hidden
                  data-thread-title-chevron
                  className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100"
                />
              </SharedTooltipTrigger>
            ) : (
              <SharedTooltipTrigger
                render={
                  <h2
                    aria-label={activeThreadTitle}
                    className="min-w-0 flex-1"
                    dir={textDirection(activeThreadTitle)}
                  />
                }
                side="top"
                label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
              >
                <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
              </SharedTooltipTrigger>
            )}
            {renamingTitle === null && activeThreadLinkOrigin ? (
              <SharedTooltipTrigger
                render={<Badge variant="info" size="sm" data-thread-origin="" />}
                side="top"
                label={t("Started by an agent on {environment} through a linked environment.", {
                  environment: activeThreadLinkOrigin,
                })}
              >
                <span className="in-data-compact-phone:truncate">
                  {t("From {environment}", { environment: activeThreadLinkOrigin })}
                </span>
              </SharedTooltipTrigger>
            ) : null}
            <MobileBranchOverflowTrigger />
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {browserControlAvailable && linkedChromeAvailable ? (
          <LinkedChromeButton
            key={activeThreadId}
            threadId={activeThreadId}
            browserToggle={{
              open: browserOpen,
              opening: browserOpening,
              shortcutLabel: browserShortcutLabel,
              onToggle: () => onToggleBrowser?.(),
            }}
          />
        ) : browserControlAvailable ? (
          <SharedTooltipTrigger
            side="bottom"
            label={
              browserShortcutLabel
                ? t("{label} ({shortcut})", {
                    label: t("Browser"),
                    shortcut: browserShortcutLabel,
                  })
                : t("Browser")
            }
            render={
              <Button
                variant={browserOpen ? "secondary" : "ghost-muted"}
                size="sidebar-trigger"
                aria-label={t("Browser")}
                aria-pressed={browserOpen}
                aria-busy={browserOpening || undefined}
                disabled={browserOpening}
                onClick={() => onToggleBrowser?.()}
                data-browser-toggle
              />
            }
          >
            <Globe2 aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
        {activeProject &&
        !activeProject.isScratch &&
        activeProject.environmentId === activeThreadEnvironmentId ? (
          <KnowledgeLauncher
            key={scopedProjectKey({
              environmentId: activeThreadEnvironmentId,
              projectId: activeProject.id,
            })}
            environmentId={activeThreadEnvironmentId}
            projectId={activeProject.id}
            threadId={isServerThread ? activeThreadId : null}
          />
        ) : null}
        {!browserControlAvailable && linkedChromeAvailable ? (
          <LinkedChromeButton key={activeThreadId} threadId={activeThreadId} />
        ) : null}
        {computerControlState &&
        computerControlLabel &&
        (computerControlPlatform === "darwin" || computerControlPlatform === "win32") ? (
          <SharedTooltipTrigger
            render={
              <Badge
                size="control"
                variant={
                  computerControlState === "ready"
                    ? "success"
                    : computerControlState === "waiting"
                      ? "warning"
                      : computerControlState === "stopped" ||
                          computerControlState === "stop-shortcut" ||
                          computerControlState === "restart-required" ||
                          computerControlState === "error"
                        ? "error"
                        : "secondary"
                }
                render={
                  <button
                    type="button"
                    aria-label={
                      computerPanelAvailable
                        ? t("Open computer control panel: {label}", {
                            label: computerControlLabel,
                          })
                        : t("Open computer control settings: {label}", {
                            label: computerControlLabel,
                          })
                    }
                    onClick={() => {
                      if (computerPanelAvailable) {
                        setComputerPanelState({ threadKey: activeThreadKey, open: true });
                      } else {
                        openComputerControlSettings();
                      }
                    }}
                  />
                }
              />
            }
            side="bottom"
            align="end"
            textFormat="pre"
            label={<>{computerControlTooltip}</>}
          >
            <MonitorIcon aria-hidden />
            <span className="max-sm:hidden">{t("Computer control")}</span>
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {computerPanelAvailable ? (
        <ComputerPanel
          open={computerPanelOpen}
          threadId={activeThreadId}
          threadRef={isServerThread ? activeThreadRef : null}
          onClose={() => setComputerPanelState(null)}
          onOpenSettings={() => {
            setComputerPanelState(null);
            openComputerControlSettings();
          }}
        />
      ) : null}
    </>
  );
});
