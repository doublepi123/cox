import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useFileMetadata } from "../../hooks/useFileMetadata";
import { translateCurrent, useTranslation } from "../../i18n";
import { openContextMenuFromKeyboard } from "../../contextMenuSource";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { memo, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { shouldOpenMarkdownFileLinkInEditor } from "../../markdown-links";
import type { markdownFileCopyPaths } from "../../markdownFileHostPath";
import { documentChipKindForFileName } from "../../pierre-icons";
import { ContextChip } from "../ContextChip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useSharedTooltip, withSharedTooltip } from "../ui/shared-tooltip";

import { MarkdownLinkContext } from "./ChatMarkdownMedia";
import { FileTagChipContent } from "./FileTagChip";
import {
  hasMarkdownFilePrimaryAction,
  markdownFileCopyMenuItems,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "./MarkdownFileLink.logic";
import { reportMarkdownActionFailure } from "./markdownActionFailure";
import { WorkspaceEntryTooltip } from "./WorkspaceEntryIcon";

interface MarkdownFileLinkProps {
  environmentId: EnvironmentId | null;
  href: string;
  targetPath: string;
  iconPath: string;
  workspaceRelativePath: string | null;
  panelPath: string | null;
  line?: number | undefined;
  label: string;
  copyMarkdown: string;
  theme: "light" | "dark";
  threadRef?: ScopedThreadRef | undefined;
  onOpen?: (() => Promise<AtomCommandResult<unknown, unknown>>) | undefined;
  onOpenInPanel: (panelPath: string, line: number | undefined, directory: boolean) => void;
  /** Opens the file in the thread's diff, or null when no turn changed it. */
  resolveOpenInDiff?: (() => (() => void) | null) | undefined;
  resolveCopyPaths: () => Promise<ReturnType<typeof markdownFileCopyPaths>>;
  openInEditorMenuLabel: string;
  onOpenInBrowser?: (() => Promise<AtomCommandResult<unknown, unknown>>) | undefined;
  onOpenMedia?: (() => void) | undefined;
  onReveal?: (() => Promise<AtomCommandResult<unknown, unknown>>) | undefined;
  revealLabel?: string | undefined;
  onDownload?: (() => void) | undefined;
  onCopyFile?: (() => void) | undefined;
  /** A link's own label. When set, it renders as an ordinary text link instead of a chip. */
  children?: ReactNode;
}

const MARKDOWN_FILE_LINK_CLASS_NAME = "chat-markdown-file-link";

export const MarkdownFileLink = memo(function MarkdownFileLink({
  environmentId,
  href,
  targetPath,
  iconPath,
  workspaceRelativePath,
  panelPath,
  line,
  label,
  copyMarkdown,
  theme,
  threadRef,
  onOpen,
  onOpenInPanel,
  resolveOpenInDiff,
  openInEditorMenuLabel,
  onOpenInBrowser,
  onOpenMedia,
  onReveal,
  revealLabel,
  onDownload,
  onCopyFile,
  resolveCopyPaths,
  children,
}: MarkdownFileLinkProps) {
  const { t } = useTranslation();
  const isDirectory =
    useFileMetadata(onDownload || onCopyFile ? environmentId : null, iconPath)?.kind ===
    "directory";
  const handleOpenInEditor = () => {
    if (!onOpen) {
      return;
    }
    void (async () => {
      try {
        const result = await onOpen();
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "open-file-in-editor", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to open file"),
            description:
              error instanceof Error ? error.message : translateCurrent("An error occurred."),
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "open-file-in-editor", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to open file"),
            description:
              cause instanceof Error ? cause.message : translateCurrent("An error occurred."),
          }),
        );
      }
    })();
  };

  const handleOpenInFilePreview = () => {
    if (threadRef && panelPath) {
      onOpenInPanel(panelPath, line, isDirectory);
      return;
    }
    if (onOpenMedia) {
      onOpenMedia();
      return;
    }
    handleOpenInEditor();
  };

  const handleOpenInBrowser = () => {
    if (!onOpenInBrowser) {
      return;
    }
    void (async () => {
      try {
        const result = await onOpenInBrowser();
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "open-file-in-browser", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to open file in browser"),
            description:
              error instanceof Error ? error.message : translateCurrent("An error occurred."),
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "open-file-in-browser", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to open file in browser"),
            description:
              cause instanceof Error ? cause.message : translateCurrent("An error occurred."),
          }),
        );
      }
    })();
  };

  const handleRevealInFileManager = () => {
    if (!onReveal) {
      return;
    }
    void (async () => {
      try {
        const result = await onReveal();
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "reveal-file-in-file-manager", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to reveal file"),
            description:
              error instanceof Error ? error.message : translateCurrent("An error occurred."),
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "reveal-file-in-file-manager", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Unable to reveal file"),
            description:
              cause instanceof Error ? cause.message : translateCurrent("An error occurred."),
          }),
        );
      }
    })();
  };

  const handleCopy = (resolveValue: () => Promise<string>, titleKey: string) => {
    const value = resolveValue().then((text) => formatFilePathForClipboard(text, targetPath));
    // Start the write before workspace lookup finishes so Safari retains the user gesture.
    const write = !navigator.clipboard?.writeText
      ? value.then((text) => writeTextToClipboard(text))
      : typeof navigator.clipboard.write === "function" && typeof ClipboardItem !== "undefined"
        ? navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": value.then((text) => new Blob([text], { type: "text/plain" })),
            }),
          ])
        : value.then((text) => navigator.clipboard.writeText(text));
    void Promise.all([write, value]).then(
      ([, text]) => {
        toastManager.add({
          type: "success",
          title: translateCurrent("{title} copied", {
            title: translateCurrent(titleKey),
          }),
          description: text,
        });
      },
      (error) => {
        const title = translateCurrent(titleKey).toLowerCase();
        reportMarkdownActionFailure(
          { operation: "copy-file-path", target: targetPath, copyTarget: titleKey },
          error,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: translateCurrent("Failed to copy {title}", { title }),
            description:
              error instanceof Error ? error.message : translateCurrent("An error occurred."),
          }),
        );
      },
    );
  };

  const showFileContextMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;

    try {
      const openInDiff = resolveOpenInDiff?.();
      const copyItems = markdownFileCopyMenuItems({ targetPath, workspaceRelativePath });
      const clicked = await api.contextMenu.show(
        [
          ...(openInDiff
            ? ([{ id: "open-in-diff", label: translateCurrent("Open diff") }] as const)
            : []),
          ...(onOpenMedia
            ? ([{ id: "preview-media", label: translateCurrent("Preview media") }] as const)
            : []),
          ...(onOpen ? ([{ id: "open", label: openInEditorMenuLabel }] as const) : []),
          ...(onOpenInBrowser
            ? ([
                {
                  id: "open-in-browser",
                  label: translateCurrent("Open in integrated browser"),
                },
              ] as const)
            : []),
          ...(onReveal && revealLabel ? ([{ id: "reveal", label: revealLabel }] as const) : []),
          ...(onDownload && !isDirectory
            ? ([{ id: "download", label: translateCurrent("Download") }] as const)
            : []),
          ...(onCopyFile && !isDirectory
            ? ([{ id: "copy-file", label: translateCurrent("Copy file") }] as const)
            : []),
          ...copyItems.map(({ id }) => ({
            id,
            label:
              id === "copy-relative"
                ? translateCurrent("Copy relative path")
                : translateCurrent("Copy full path"),
          })),
        ] as const,
        position,
      );

      if (clicked === "preview-media") {
        onOpenMedia?.();
        return;
      }
      if (clicked === "open-in-diff") {
        openInDiff?.();
        return;
      }
      if (clicked === "open") {
        handleOpenInEditor();
        return;
      }
      if (clicked === "open-in-browser") {
        handleOpenInBrowser();
        return;
      }
      if (clicked === "reveal") {
        handleRevealInFileManager();
        return;
      }
      if (clicked === "download") {
        onDownload?.();
        return;
      }
      if (clicked === "copy-file") {
        onCopyFile?.();
        return;
      }
      if (clicked === "copy-relative" || clicked === "copy-full") {
        handleCopy(
          () =>
            resolveCopyPaths().then((paths) =>
              clicked === "copy-relative" ? paths.relativePath : paths.fullPath,
            ),
          clicked === "copy-relative" ? "Relative path" : "Full path",
        );
      }
    } catch (cause) {
      reportMarkdownActionFailure(
        { operation: "show-file-context-menu", target: targetPath },
        cause,
      );
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const position =
      event.clientX === 0 && event.clientY === 0
        ? (() => {
            const bounds = event.currentTarget.getBoundingClientRect();
            return { x: bounds.left, y: bounds.bottom };
          })()
        : { x: event.clientX, y: event.clientY };
    void showFileContextMenu(position);
  };

  const canOpenInEditor = onOpen !== undefined;
  const canOpenInBrowser = onOpenInBrowser !== undefined;
  const canOpenInPanel = threadRef !== undefined && Boolean(panelPath);
  const hasPrimaryAction = hasMarkdownFilePrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel,
    canOpenMedia: onOpenMedia !== undefined,
  });
  const useBrowserPrimaryAction = shouldUseMarkdownFileBrowserPrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel,
  });
  const chipKind = documentChipKindForFileName(iconPath) ?? "mention";
  const handlePrimaryClick = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (onOpen && shouldOpenMarkdownFileLinkInEditor(event)) {
      handleOpenInEditor();
      return;
    }
    if (useBrowserPrimaryAction) {
      handleOpenInBrowser();
      return;
    }
    handleOpenInFilePreview();
  };
  const preventMiddleClick = (event: ReactMouseEvent<HTMLElement>) => {
    // Middle-clicking an <a> skips onClick and would open href as a broken app route.
    if (event.button === 1) event.preventDefault();
  };

  const tooltipContent = (
    <WorkspaceEntryTooltip path={iconPath} label={targetPath} environmentId={environmentId} />
  );
  const shared = useSharedTooltip({
    render: () => tooltipContent,
    contentKey: `${iconPath}\u0000${targetPath}`,
    variant: "path",
  });
  const chip = hasPrimaryAction ? (
    <ContextChip
      kind={chipKind}
      dir="ltr"
      render={<a href={href} />}
      className={MARKDOWN_FILE_LINK_CLASS_NAME}
      data-markdown-copy={copyMarkdown}
      onClick={handlePrimaryClick}
      onAuxClick={preventMiddleClick}
      onKeyDown={openContextMenuFromKeyboard}
      onContextMenu={handleContextMenu}
    >
      <FileTagChipContent
        path={iconPath}
        environmentId={environmentId}
        label={label}
        theme={theme}
      />
    </ContextChip>
  ) : (
    <ContextChip
      kind={chipKind}
      dir="ltr"
      render={<button type="button" />}
      aria-label={t("File options for {label}", { label })}
      aria-haspopup="menu"
      className={cn(MARKDOWN_FILE_LINK_CLASS_NAME, "select-text")}
      data-markdown-copy={copyMarkdown}
      onClick={handleContextMenu}
      onKeyDown={openContextMenuFromKeyboard}
      onContextMenu={handleContextMenu}
    >
      <FileTagChipContent
        path={iconPath}
        environmentId={environmentId}
        label={label}
        theme={theme}
      />
    </ContextChip>
  );
  const trigger =
    children === undefined ? (
      chip
    ) : (
      <a
        href={href}
        className={cn(MARKDOWN_FILE_LINK_CLASS_NAME, "select-text")}
        aria-haspopup={hasPrimaryAction ? undefined : "menu"}
        data-markdown-copy={copyMarkdown}
        onClick={hasPrimaryAction ? handlePrimaryClick : handleContextMenu}
        onAuxClick={preventMiddleClick}
        onKeyDown={openContextMenuFromKeyboard}
        onContextMenu={handleContextMenu}
      >
        <MarkdownLinkContext value>{children}</MarkdownLinkContext>
      </a>
    );
  if (shared) return withSharedTooltip(trigger, shared);
  return (
    <span className="pointer-events-auto inline-flex min-w-0">
      <SharedTooltipTrigger render={trigger} label={tooltipContent} variant="path" />
    </span>
  );
}, areMarkdownFileLinkPropsEqual);

function areMarkdownFileLinkPropsEqual(
  previous: Readonly<MarkdownFileLinkProps>,
  next: Readonly<MarkdownFileLinkProps>,
): boolean {
  return (
    previous.href === next.href &&
    previous.targetPath === next.targetPath &&
    previous.iconPath === next.iconPath &&
    previous.environmentId === next.environmentId &&
    previous.workspaceRelativePath === next.workspaceRelativePath &&
    previous.panelPath === next.panelPath &&
    previous.line === next.line &&
    previous.label === next.label &&
    previous.copyMarkdown === next.copyMarkdown &&
    previous.theme === next.theme &&
    previous.threadRef === next.threadRef &&
    previous.onOpen === next.onOpen &&
    previous.onOpenInPanel === next.onOpenInPanel &&
    previous.resolveOpenInDiff === next.resolveOpenInDiff &&
    previous.openInEditorMenuLabel === next.openInEditorMenuLabel &&
    previous.onOpenInBrowser === next.onOpenInBrowser &&
    previous.onOpenMedia === next.onOpenMedia &&
    previous.onReveal === next.onReveal &&
    previous.resolveCopyPaths === next.resolveCopyPaths &&
    previous.revealLabel === next.revealLabel &&
    previous.onDownload === next.onDownload &&
    previous.onCopyFile === next.onCopyFile &&
    previous.children === next.children
  );
}
