import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  isProviderNativeSubagentThread,
  type KnowledgeEntry,
  type ThreadId,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { AsyncResult } from "effect/reactivity";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useWorktreeRepositoryChoices } from "~/hooks/useWorktreeRepositoryChoices";
import { useTranslation } from "~/i18n";
import { assistantCitationNavigation, sideChatParentId } from "~/lib/assistantCitationNavigation";
import { readThreadShell, useProject, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuerySelector } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { vcsEnvironment } from "~/state/vcs";
import { buildThreadRouteParams } from "~/threadRoutes";
import { toastManager } from "../ui/toast";
import {
  knowledgePrompt,
  knowledgeSourceCitation,
  knowledgeTodoBlocked,
  prepareKnowledgeDraft,
  type KnowledgeDestination,
  type KnowledgeMode,
} from "./knowledgeActions.logic";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { prepareTaskDraftFiles } from "./taskDraftFiles";

export interface KnowledgeActions {
  readonly launch: (
    entry: KnowledgeEntry,
    destination: KnowledgeDestination,
    mode?: KnowledgeMode,
  ) => Promise<void>;
  readonly openThread: (threadId: ThreadId, messageId?: string) => void;
  readonly canWorktree: boolean;
}

function hasWorktreeBase(status: AsyncResult.AsyncResult<VcsStatusResult, unknown>) {
  return status._tag === "Success" && status.value.isRepo && Boolean(status.value.headSha);
}

function warn(title: string, error?: unknown) {
  toastManager.add({
    type: "warning",
    title,
    ...(error instanceof Error ? { description: error.message } : {}),
  });
}

export function useKnowledgeActions(props: KnowledgeSectionProps): KnowledgeActions {
  const { environmentId, projectId, threadId, data, canWrite, onClose } = props;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const route = useThreadRouteTarget();
  const newThread = useNewThreadHandler();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const scratchRoot = useServerConfigs().get(environmentId)?.scratchWorkspaceRoot;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWriteGit = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const worktreeProject =
    canWrite && canOperate && canWriteGit && project && !isScratchProject(project, scratchRoot)
      ? project
      : null;
  const hasBase = useEnvironmentQuerySelector(
    worktreeProject
      ? vcsEnvironment.status({ environmentId, input: { cwd: worktreeProject.workspaceRoot } })
      : null,
    hasWorktreeBase,
  );
  const { choices } = useWorktreeRepositoryChoices(worktreeProject);
  const canWorktree = hasBase || (choices?.length ?? 0) > 0;

  function openThread(id: ThreadId, messageId?: string) {
    const ref = scopeThreadRef(environmentId, id);
    const shell = readThreadShell(ref);
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationReadScope) ||
      (shell && (shell.projectId !== projectId || shell.deletedAt !== null))
    ) {
      warn(t("This thread is unavailable."));
      return;
    }
    const source = messageId
      ? data.entries.find(
          (entry) => entry.source?.threadId === id && entry.source.messageId === messageId,
        )
      : null;
    const target =
      messageId && source
        ? assistantCitationNavigation(
            knowledgeSourceCitation(ref, messageId, source),
            sideChatParentId(shell),
          )
        : { to: "/$environmentId/$threadId" as const, params: buildThreadRouteParams(ref) };
    void navigate(target).then(onClose, (error: unknown) =>
      warn(t("Could not open the thread."), error),
    );
  }

  async function launch(
    entry: KnowledgeEntry,
    destination: KnowledgeDestination,
    mode: KnowledgeMode = "implement",
  ) {
    if (!canWrite || !canOperate || !project || project.archivedAt != null) {
      warn(t("You cannot start work in this project."));
      return;
    }
    if (destination === "worktree" && !canWorktree) {
      warn(t("A writable Git repository with a commit is required for a new worktree."));
      return;
    }
    if (entry.kind === "todo" && (entry.done || knowledgeTodoBlocked(entry, data.entries))) {
      warn(t("Only unfinished tasks with completed dependencies can be started."));
      return;
    }
    if (mode === "tidy" && (!data.memoryEnabled || !data.toolsEnabled)) {
      warn(t("Enable memory and project knowledge tools before tidying memories."));
      return;
    }
    const prompt = knowledgePrompt(entry, mode, environmentId, t);
    const store = useComposerDraftStore.getState();
    let files: Awaited<ReturnType<typeof prepareTaskDraftFiles>> | undefined;
    const prepare = (target: ComposerThreadTarget, id: ThreadId) => {
      const draft = prepareKnowledgeDraft(
        store.getComposerDraft(target),
        { ...projectRef, threadId: id },
        entry,
        mode,
        prompt.text,
      );
      const write = () => store.setPrompt(target, draft.prompt, draft.knowledgeExecution);
      if (files) files.attach(target, write);
      else write();
    };
    const prepareDraft = async () => {
      if (entry.task?.attachments?.length) files = await prepareTaskDraftFiles(projectRef, entry);
      if (destination === "current") {
        const ref = threadId ? scopeThreadRef(environmentId, threadId) : null;
        const shell = ref && readThreadShell(ref);
        const draftId = route?.kind === "draft" ? route.draftId : props.draftId;
        const draft = draftId ? store.getDraftSession(draftId) : null;
        if (
          draftId
            ? !draft ||
              draft.environmentId !== environmentId ||
              draft.projectId !== projectId ||
              draft.promotedTo ||
              (threadId !== null && draft.threadId !== threadId)
            : !shell ||
              shell.projectId !== projectId ||
              shell.deletedAt !== null ||
              shell.archivedAt !== null ||
              isProviderNativeSubagentThread(shell.source)
        ) {
          warn(t("The current thread cannot accept a draft."));
          return;
        }
        const target = draftId ?? ref;
        const id = draft?.threadId ?? threadId;
        if (!target || !id) return;
        const previous = store.getComposerDraft(target)?.prompt;
        if (previous?.trim()) {
          if (
            !(await requestConfirmDialog(t("Append to your existing draft? Nothing will be sent.")))
          )
            return;
          if (store.getComposerDraft(target)?.prompt !== previous) {
            warn(t("The draft changed. Review it before appending."));
            return;
          }
        }
        prepare(target, id);
      } else {
        const opened = await newThread(projectRef, {
          prompt: prompt.text,
          envMode: destination === "worktree" ? "worktree" : "local",
          branch: null,
          worktreePath: null,
        });
        if (!opened || store.getComposerDraft(opened.draftId)?.prompt !== prompt.text) {
          warn(t("Could not prepare the draft."));
          return;
        }
        prepare(opened.draftId, opened.threadId);
      }
      return true;
    };
    const prepared = await prepareDraft()
      .catch((error: unknown) => {
        warn(t("Could not prepare the draft."), error);
        return false;
      })
      .finally(() => files?.release());
    if (!prepared) return;
    onClose();
    toastManager.add({
      type: prompt.hiddenCharacters > 0 ? "warning" : "info",
      title:
        prompt.hiddenCharacters > 0
          ? t("Hidden characters were removed from the draft.")
          : t("Draft ready"),
      description: t("Review the draft and choose an agent and model before sending."),
    });
  }

  return { launch, openThread, canWorktree };
}
