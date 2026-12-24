import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import type { ScopedThreadRef, ThreadPullRequestLink } from "@t3tools/contracts";
import type { ThreadReferenceCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  resolveThreadReferenceCopyTarget,
  threadChipCopyTarget,
} from "@t3tools/client-runtime/thread-reference";
import { useDiffPanelStore, selectThreadDiffPanelSelection } from "../diffPanelStore";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { useTranslation, translateCurrent } from "../i18n";
import { useOpenPanelPullRequestUrl } from "./useOpenPanelPullRequestUrl";
import { useQuietThreadShell } from "../state/entities";
import { useThreadPreviewState } from "../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { copyThreadReference } from "../lib/copyThreadReference";
import { writeTextToClipboard } from "./useCopyToClipboard";
import { stackedThreadToast, toastManager } from "../components/ui/toast";

export interface ActiveCopyReferenceTarget {
  readonly kind:
    | "pull-request"
    | "thread"
    | "browser-url"
    | "file-path"
    | "folder-path"
    | "commit-sha";
  readonly value: string;
  readonly description: string;
  readonly paletteTitle: string;
  readonly paletteSearchTerms: ReadonlyArray<string>;
  readonly clipboardTarget: string;
  readonly successTitle: string;
  readonly failureTitle: string;
  readonly threadReference?: ThreadReferenceCopyTarget;
}

export interface UseActiveCopyReferenceTargetInput {
  readonly panelRef: ScopedThreadRef | null;
  readonly workspaceRoot?: string | null | undefined;
  readonly thread: {
    readonly threadRef: ScopedThreadRef;
    readonly title: string;
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
    readonly linkedPullRequestUrl?: string | null | undefined;
  } | null;
}

function referenceTarget(
  reference: ThreadReferenceCopyTarget,
  copyLabel: string,
): ActiveCopyReferenceTarget {
  return {
    kind: reference.kind,
    value: reference.value,
    description: reference.description,
    paletteTitle: copyLabel,
    paletteSearchTerms:
      reference.kind === "pull-request"
        ? ["copy", "pull request", "pr", "merge request", "mr", "link", "reference"]
        : ["copy", "thread", "thread id", "link", "reference"],
    clipboardTarget: reference.clipboardTarget,
    successTitle: reference.successTitle,
    failureTitle: reference.failureTitle,
    threadReference: reference,
  };
}

function textTarget(
  kind: Extract<
    ActiveCopyReferenceTarget["kind"],
    "pull-request" | "browser-url" | "file-path" | "folder-path" | "commit-sha"
  >,
  value: string,
  clipboardTarget: string,
  copyLabel: string,
  copiedLabel: string,
): ActiveCopyReferenceTarget {
  return {
    kind,
    value,
    description: value,
    paletteTitle: copyLabel,
    paletteSearchTerms: ["copy", clipboardTarget, "link", "reference"],
    clipboardTarget,
    successTitle: copiedLabel,
    failureTitle: translateCurrent("An error occurred."),
  };
}

export function useActiveCopyReferenceTarget(
  input: UseActiveCopyReferenceTargetInput,
): ActiveCopyReferenceTarget | null {
  const { t } = useTranslation();
  const { panelRef, workspaceRoot, thread } = input;
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const previewState = useThreadPreviewState(activeSurface?.kind === "preview" ? panelRef : null);
  const pullRequestUrl = useOpenPanelPullRequestUrl(
    activeSurface?.kind === "pull-request" ? panelRef : null,
  );
  const diffSelection = useDiffPanelStore((state) =>
    activeSurface?.kind === "diff" && panelRef
      ? selectThreadDiffPanelSelection(state, panelRef)
      : null,
  );
  const sideThreadRef =
    activeSurface?.kind === "side-chat" && panelRef
      ? scopeThreadRef(panelRef.environmentId, activeSurface.threadId)
      : null;
  const sideThread = useQuietThreadShell(sideThreadRef);

  if (activeSurface?.kind === "pull-request") {
    const url = (pullRequestUrl ?? activeSurface.url)?.trim() ?? "";
    if (!url) return null;
    const reference = thread
      ? resolveThreadReferenceCopyTarget({
          threadRef: thread.threadRef,
          title: thread.title,
          openPanelPullRequestUrl: url,
          ...(thread.pullRequests === undefined ? {} : { pullRequests: thread.pullRequests }),
          ...(thread.linkedPullRequestUrl === undefined
            ? {}
            : { linkedPullRequestUrl: thread.linkedPullRequestUrl }),
        })
      : null;
    return reference
      ? referenceTarget(reference, t("Copy"))
      : textTarget("pull-request", url, "pull request link", t("Copy"), t("Copied"));
  }

  if (activeSurface?.kind === "preview" && activeSurface.resourceId !== null) {
    const status = previewState.sessions[activeSurface.resourceId]?.navStatus;
    const url = status && status._tag !== "Idle" ? status.url.trim() : "";
    if (url) return textTarget("browser-url", url, "browser URL", t("Copy"), t("Copied"));
  }

  if (activeSurface?.kind === "file" && activeSurface.attachment === undefined) {
    const path = activeSurface.relativePath.trim();
    if (path) {
      const value = formatFilePathForClipboard(
        path,
        resolvePathLinkTarget(path, workspaceRoot ?? ""),
      );
      return textTarget("file-path", value, "file path", t("Copy"), t("Path copied"));
    }
  }

  if (activeSurface?.kind === "files") {
    const root = workspaceRoot?.trim() ?? "";
    if (root) {
      return textTarget(
        "folder-path",
        formatFilePathForClipboard(root),
        "folder path",
        t("Copy"),
        t("Path copied"),
      );
    }
  }

  if (activeSurface?.kind === "diff") {
    if (diffSelection?.kind === "turn" && diffSelection.filePath?.trim()) {
      const value = formatFilePathForClipboard(
        diffSelection.filePath,
        resolvePathLinkTarget(diffSelection.filePath, workspaceRoot ?? ""),
      );
      return textTarget("file-path", value, "file path", t("Copy"), t("Path copied"));
    }
    if (diffSelection?.kind === "commit" && diffSelection.sha.trim()) {
      return textTarget("commit-sha", diffSelection.sha, "commit SHA", t("Copy"), t("Copied"));
    }
  }

  if (sideThreadRef) {
    return referenceTarget(threadChipCopyTarget(sideThreadRef, sideThread?.title ?? ""), t("Copy"));
  }

  if (thread) {
    const reference = resolveThreadReferenceCopyTarget({
      threadRef: thread.threadRef,
      title: thread.title,
      ...(thread.pullRequests === undefined ? {} : { pullRequests: thread.pullRequests }),
      ...(thread.linkedPullRequestUrl === undefined
        ? {}
        : { linkedPullRequestUrl: thread.linkedPullRequestUrl }),
    });
    return reference ? referenceTarget(reference, t("Copy")) : null;
  }
  return null;
}

export async function copyActiveReference(target: ActiveCopyReferenceTarget): Promise<void> {
  if (target.threadReference) {
    await copyThreadReference(target.threadReference);
    return;
  }
  try {
    const copied = await writeTextToClipboard(target.value, target.clipboardTarget);
    if (copied) {
      toastManager.add({
        type: "success",
        title: target.successTitle,
        description: target.description,
      });
    }
  } catch (error) {
    console.error(error);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: target.failureTitle,
        description:
          error instanceof Error ? error.message : translateCurrent("An error occurred."),
      }),
    );
  }
}
