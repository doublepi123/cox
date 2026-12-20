import { settleAndAdvance } from "../settleAndAdvance";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
  type ContextMenuSource,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { getLanguage, translateCurrent as t } from "../i18n";

import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentSupportsProjectMove,
  readProjects,
  readThreadShell,
  readThreadStructure,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readLocalApi } from "../localApi";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "./useThreadActions";
import { openThreadProjectMoveDialog } from "../components/ThreadProjectMoveDialog";
import { threadSupportsOmoHistory } from "../components/chat/omoHistory.logic";
import { openOmoHistoryDialog } from "../components/chat/omoHistoryDialogStore";
import { useOmoHistoryExport } from "../components/chat/useOmoHistoryExport";
import { threadSupportsNativeHandoff } from "../components/chat/nativeProviderFeatures.logic";

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: t(title),
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly projectCwd: string | null;
  readonly onStartRename?: (() => void) | undefined;
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
}) {
  const { threadRef, projectCwd, onStartRename, onFind } = input;
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const exportOmoHistory = useOmoHistoryExport();
  const runNativeHandoff = useOrchestrationCommand(threadEnvironment.nativeHandoff, {
    reportFailure: false,
    reportDefect: false,
  });
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onCopy: ({ path }) => {
      toastManager.add({ type: "success", title: t("Path copied"), description: path });
    },
    onError: (error) => failureToast("Failed to copy path", error),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: "branch name",
    onCopy: ({ branch }) => {
      toastManager.add({ type: "success", title: t("Branch copied"), description: branch });
    },
    onError: (error) => failureToast("Failed to copy branch", error),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onCopy: ({ threadId }) => {
      toastManager.add({ type: "success", title: t("Thread ID copied"), description: threadId });
    },
    onError: (error) => failureToast("Failed to copy thread ID", error),
  });

  const readMenu = () => {
    if (threadRef === null) return null;
    const thread = readThreadShell(threadRef);
    if (!thread) return null;
    const now = new Date();
    const configLoaded = readEnvironmentServerConfigLoaded(threadRef.environmentId);
    const supports = {
      settlement: configLoaded,
      autoSettleOptOut: readEnvironmentSupportsAutoSettleOptOut(threadRef.environmentId),
      snooze: configLoaded,
      pinning: configLoaded,
      titleRegeneration: configLoaded,
    };
    const isRegeneratingTitle = thread.titleRegeneration != null;
    const snoozePresets = resolveSnoozePresets(now, timestampFormat, threadRef.environmentId);
    const items = buildThreadActionMenuItems(
      {
        canOperate: readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
        canTriage: threadTriagePermitted(threadRef.environmentId),
        ...(input.shortcutLabel ? { shortcutLabel: input.shortcutLabel } : {}),
        canFind: onFind !== undefined,
        branch: thread.branch ?? null,
        projectFilter: null,
        isPinned: thread.pinnedAt != null,
        isSettled: supports.settlement && thread.settledOverride === "settled",
        autoSettleEnabled: thread.autoSettleDisabledAt == null,
        isSnoozed: supports.snooze && effectiveSnoozed(thread, { now: now.toISOString() }),
        canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
        isRegeneratingTitle,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
        supports,
        snoozePresets,
        canTurnIntoProject: canTurnThreadIntoProject(threadRef),
        canMoveToProject:
          thread.lineage?.sideChat !== true &&
          thread.lineage?.relationshipToParent !== "subagent" &&
          readEnvironmentSupportsProjectMove(threadRef.environmentId) &&
          readProjects().some(
            (project) =>
              project.environmentId === thread.environmentId &&
              project.id !== thread.projectId &&
              !project.isScratch,
          ),
        canUseOmoHistory: threadSupportsOmoHistory(readThreadStructure(threadRef)),
        canNativeHandoff: threadSupportsNativeHandoff(readThreadStructure(threadRef)),
      },
      getLanguage(),
    );
    const run = async (action: ThreadActionMenuId) => {
      const api = readLocalApi();
      if (!api) return;
      if (
        threadActionRequiresOperate(action) &&
        !(isThreadTriageAction(action)
          ? threadTriagePermitted(threadRef.environmentId)
          : readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      ) {
        failureToast(
          "Thread action unavailable",
          new Error("This connection cannot change threads."),
        );
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                action.slice("snooze:".length),
                timestampFormat,
                threadRef.environmentId,
              );
        if (!preset) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast("Failed to snooze thread", squashAtomCommandFailure(result));
        }
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result));
        }
      };
      switch (action) {
        case "find":
          onFind?.(threadRef);
          return;
        case "project-settings": {
          const projects = readProjects();
          const project = projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          );
          if (!project) return;
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "new-thread-on-branch": {
          const result = await settlePromise(() =>
            handleNewThread(scopeProjectRef(threadRef.environmentId, thread.projectId), {
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              envMode: thread.worktreePath ? "worktree" : "local",
              startFromOrigin: false,
            }),
          );
          if (result._tag === "Failure") {
            failureToast("Could not create thread", squashAtomCommandFailure(result));
          }
          return;
        }
        case "settle":
          if (settleAndAdvance(threadRef)) return;
          await reportFailure("Failed to settle thread", () => settleThread(threadRef));
          return;
        case "unsettle":
          await reportFailure("Failed to un-settle thread", () => unsettleThread(threadRef));
          return;
        case "unsnooze":
          await reportFailure("Failed to wake thread", () => unsnoozeThread(threadRef));
          return;
        case "pin":
          await reportFailure("Failed to pin thread", () => pinThread(threadRef));
          return;
        case "unpin": {
          await reportFailure("Failed to unpin thread", () => confirmAndUnpinThread(threadRef));
          return;
        }
        case "auto-settle:enabled":
        case "auto-settle:disabled":
          await reportFailure("Failed to update auto-settle", () =>
            setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
          );
          return;
        case "rename":
          onStartRename?.();
          return;
        case "move-to-project":
          openThreadProjectMoveDialog(threadRef);
          return;
        case "regenerate-title":
          if (isRegeneratingTitle) return;
          await reportFailure("Failed to regenerate thread title", () =>
            updateThreadMetadata({
              environmentId: threadRef.environmentId,
              input: { threadId: threadRef.threadId, regenerateTitle: true },
            }),
          );
          return;
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "omo-history":
          openOmoHistoryDialog(threadRef);
          return;
        case "omo-history-export":
          await exportOmoHistory(threadRef);
          return;
        case "native-handoff:local":
        case "native-handoff:model": {
          const local = action === "native-handoff:local";
          const result = await runNativeHandoff({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              ...(local ? { local: true } : {}),
            },
          });
          if (result._tag === "Success") {
            const savedPath = result.value.savedPath;
            toastManager.add({
              type: "success",
              title: t(local ? "Oh My Pi handoff brief saved" : "Oh My Pi handoff generated"),
              ...(savedPath === undefined ? {} : { description: savedPath }),
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast("Could not export Oh My Pi handoff", squashAtomCommandFailure(result));
          }
          return;
        }
        case "turn-into-project": {
          const result = await turnThreadIntoProject(threadRef);
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: t("Project created"),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast("Could not turn thread into a project", squashAtomCommandFailure(result));
          }
          return;
        }
        case "copy-path": {
          const workspacePath = thread.worktreePath ?? projectCwd;
          if (!workspacePath) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: t("Path unavailable"),
                description: t("This thread does not have a workspace path to copy."),
              }),
            );
            return;
          }
          copyPathToClipboard(workspacePath, { path: workspacePath });
          return;
        }
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread":
          void copyThreadReference(threadChipCopyTarget(threadRef, thread.title));
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(t('Archive thread "{title}"?', { title: thread.title })),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          let didArchive = false;
          const result = await archiveThread(threadRef, {
            onArchived: () => {
              didArchive = true;
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            failureToast(
              didArchive ? "Thread archived, but navigation failed" : "Failed to archive thread",
              squashAtomCommandFailure(result),
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  t('Delete thread "{title}"?', { title: thread.title }),
                  t("This permanently clears conversation history for this thread."),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
            readThreadShell(threadRef) !== null
          ) {
            failureToast("Failed to delete thread", squashAtomCommandFailure(deleted));
          }
          return;
        }
        default:
          return;
      }
    };
    return { items, run };
  };

  const openMenu = (position: { x: number; y: number }, source?: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api) return;
    const menu = readMenu();
    if (!menu) return;
    void (async () => {
      const clicked = await settlePromise(() => api.contextMenu.show(menu.items, position, source));
      if (clicked._tag === "Success" && clicked.value !== null) await menu.run(clicked.value);
    })();
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu, readMenu };
}
