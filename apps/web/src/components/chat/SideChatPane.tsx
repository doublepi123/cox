import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { resolveLatestMergeBackRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { Maximize2Icon, Trash2Icon, XIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useEffect, useState } from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { useTranslation } from "../../i18n";
import { useClientSettings } from "../../hooks/useSettings";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { readLocalApi } from "../../localApi";
import { useClosedViewStore } from "../../closedViewStore";
import { hostRightPanel, rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatView from "../ChatView";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

import { BackgroundThreadContext } from "./backgroundThread";
import { closeThreadFindIn } from "./threadFindStore";

function keepFocusInPane(chat: HTMLDivElement) {
  const pane = chat.closest<HTMLElement>("[data-side-chat-pane]");
  return () => {
    if (!chat.contains(chat.ownerDocument.activeElement)) return;
    queueMicrotask(() => pane?.focus({ preventScroll: true }));
  };
}

/** A side chat tab: its title, Bring back, Delete and Close, over the side chat's own chat. */
export default function SideChatPane(props: {
  readonly parentRef: ScopedThreadRef;
  readonly threadId: ThreadId;
  readonly parentPanel: SideChatParentPanel;
  readonly onClose: () => void;
}) {
  const { parentRef, threadId } = props;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const threadRef = scopeThreadRef(parentRef.environmentId, threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the parent panel as host in the panel store
  useEffect(() => {
    const ref = scopeThreadRef(parentRef.environmentId, threadId);
    const unhost = hostRightPanel(ref, parentRef);
    return () => {
      unhost();
      // Crossing the sheet breakpoint remounts the pane in the same commit, which re-hosts it.
      queueMicrotask(() => {
        if (rightPanelHostRef(ref) === ref) closeThreadFindIn(scopedThreadKey(ref));
      });
    };
  }, [parentRef, threadId]);
  const shell = useQuietThreadShell(threadRef);
  const parent = useQuietThreadShell(parentRef);
  const isOwnSideChat =
    shell?.lineage.sideChat === true && shell.lineage.parentThreadId === parentRef.threadId;
  const snapshotLoaded = useEnvironmentShellHasSnapshot(parentRef.environmentId);
  const projection = useQuietThreadProjection(shell === null ? null : threadRef)?.projection;
  const canOperate = useEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope);
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const [bringingBack, setBringingBack] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [paneFocused, setPaneFocused] = useState(false);
  const mergeRun = projection ? resolveLatestMergeBackRun(projection) : null;
  // A pending merge-back would fail the main thread's queued message, so the server refuses it.
  const bringBackBlockedReason = !canOperate
    ? t("This connection cannot change threads.")
    : threadRuntimeIsActive(parent?.runtime)
      ? t("Available when the main thread is idle.")
      : mergeRun === null
        ? t("Available after a finished reply.")
        : null;

  const bringBack = async () => {
    if (bringBackBlockedReason !== null || mergeRun === null || bringingBack) return;
    setBringingBack(true);
    const result = await mergeBack({
      environmentId: parentRef.environmentId,
      input: { sourceThreadId: threadId, targetThreadId: parentRef.threadId, runId: mergeRun.id },
    });
    setBringingBack(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: t("Brought back"),
        description: t("The main thread gets this side chat with your next message there."),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not bring back the side chat"),
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  const deleteSideChat = async () => {
    if (!canOperate || shell === null || deleting) return;
    if (confirmThreadDelete) {
      const api = readLocalApi();
      if (!api) return;
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            t('Delete side chat "{title}"?', { title: shell.title }),
            t("This permanently clears its conversation history."),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    setDeleting(true);
    const result = await deleteThread({
      environmentId: parentRef.environmentId,
      input: { threadId },
    });
    setDeleting(false);
    if (result._tag === "Success") {
      useRightPanelStore.getState().closeSurface(parentRef, `side-chat:${threadId}`);
      useClosedViewStore.getState().forget({
        kind: "panel-tab",
        threadRef: parentRef,
        surface: { id: `side-chat:${threadId}`, kind: "side-chat", threadId },
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not delete the side chat"),
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  return (
    <div
      data-side-chat-pane={threadId}
      tabIndex={paneFocused || shell === null ? -1 : undefined}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setPaneFocused(true);
      }}
      onBlur={(event) => {
        if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget)
          setPaneFocused(false);
      }}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {shell?.title ?? t("Thread")}
        </span>
        {isOwnSideChat ? (
          <>
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-disabled={bringBackBlockedReason !== null || bringingBack || undefined}
                  onClick={() => void bringBack()}
                >
                  {t("Bring back")}
                </Button>
              }
              side="bottom"
              label={
                <>
                  {bringBackBlockedReason ??
                    t("Adds this side chat to the main thread's next message.")}
                </>
              }
            />
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("Delete side chat")}
              disabled={!canOperate || shell === null || deleting}
              onClick={() => void deleteSideChat()}
            >
              <Trash2Icon />
            </Button>
          </>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("Open in main view")}
          onClick={() => {
            useRightPanelStore.getState().closeSurface(parentRef, `side-chat:${threadId}`);
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            });
          }}
        >
          <Maximize2Icon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("Close side thread")}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      {shell === null ? (
        snapshotLoaded ? (
          <p className="p-3 text-xs text-muted-foreground">{t("This thread was deleted.")}</p>
        ) : null
      ) : (
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <div ref={keepFocusInPane} className="contents">
              <ChatView
                environmentId={parentRef.environmentId}
                threadId={threadId}
                routeKind="server"
                embedded={props.parentPanel}
              />
            </div>
          </ComposerHandleContext>
        </BackgroundThreadContext>
      )}
    </div>
  );
}
