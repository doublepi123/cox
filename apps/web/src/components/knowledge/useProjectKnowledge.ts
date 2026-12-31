import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  createProjectKnowledgeAtoms,
  knowledgePins,
} from "@t3tools/client-runtime/state/project-knowledge";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type KnowledgeChange,
  type TaskExecution,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useCallback, useContext, useEffect, useMemo } from "react";
import type { KnowledgeExecution } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isGuestPage } from "~/guestPage";
import { translateCurrent, useTranslation } from "~/i18n";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  formatEnvironmentQueryError,
  useEnvironmentQuery,
  useEnvironmentQuerySelector,
} from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { toastManager } from "../ui/toast";
import { knowledgeExecutionChange } from "./knowledgeActions.logic";
import { invalidateReviews } from "./pendingReviews";

const knowledge = createProjectKnowledgeAtoms(connectionAtomRuntime);
export const maintenance = knowledge.maintenance;
export const projectKnowledgeQuery = knowledge.query;
export const projectTaskList = knowledge.taskList;
export const mutateProjectKnowledge = knowledge.mutate;
export const prepareTaskAttachments = knowledge.prepareAttachments;
export const agentDirectory = knowledge.agentDirectory;
export const editAgent = knowledge.editAgent;

export function useTaskWritePermission(environmentId: EnvironmentId) {
  const readable = useKnowledgeReadPermission(environmentId);
  const writable = useAtomValue(knowledge.writePermission(environmentId));
  return readable && writable;
}

let linking = Promise.resolve();

export const refreshTaskSnapshot = (environmentId: EnvironmentId, projectId: ProjectId) =>
  knowledge.refresh(appAtomRegistry, environmentId, projectId);

export async function linkTaskRun(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  id: string,
  runId: string,
  title: string,
) {
  const latest = await knowledge.refresh(appAtomRegistry, environmentId, projectId);
  if (latest.entries.find((entry) => entry.id === id)?.task?.runs?.some((r) => r.id === runId))
    return latest;
  return knowledge.mutate(
    appAtomRegistry,
    environmentId,
    projectId,
    { type: "task", action: "run", id, runId, title: title.slice(0, 512) },
    latest.revision,
  );
}

export function linkKnowledgeExecution(
  execution: KnowledgeExecution,
  messageId: string,
  request?: TaskExecution["request"],
) {
  linking = linking.then(() => recordExecution(execution, messageId, request));
  return linking;
}

async function recordExecution(
  execution: KnowledgeExecution,
  messageId: string,
  request?: TaskExecution["request"],
) {
  const { environmentId, projectId, threadId, entries } = execution;
  if (
    isGuestPage() ||
    !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
    !appAtomRegistry.get(knowledge.writePermission(environmentId))
  ) {
    return;
  }
  try {
    let snapshot = await knowledge.refresh(appAtomRegistry, environmentId, projectId);
    if (execution.taskId) {
      snapshot = await knowledge.mutate(
        appAtomRegistry,
        environmentId,
        projectId,
        {
          type: "task",
          id: execution.taskId,
          action: "assign",
          threadId,
          messageId,
          fromId: null,
          ...(request ? { request } : {}),
        },
        snapshot.revision,
      );
    }
    for (const original of entries) {
      if (original.kind === "todo" && original.threadId !== null) continue;
      const change = knowledgeExecutionChange(original, snapshot.entries, threadId);
      if (!change) continue;
      snapshot = await knowledge.mutate(
        appAtomRegistry,
        environmentId,
        projectId,
        change,
        snapshot.revision,
      );
    }
  } catch (error) {
    toastManager.add({
      type: "warning",
      title: translateCurrent("Could not link the execution thread."),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  }
}

export function useKnowledgeReadPermission(environmentId: EnvironmentId) {
  return useEnvironmentScope(isGuestPage() ? null : environmentId, AuthFilesystemReadScope);
}

export function useKnowledgePins(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId | null,
) {
  const canRead = useKnowledgeReadPermission(environmentId);
  const data = useEnvironmentQuerySelector(
    canRead && threadId ? knowledge.query(environmentId, projectId) : null,
    selectEnvironmentQueryData,
  );
  return useMemo(() => (data && threadId ? knowledgePins(data, threadId) : []), [data, threadId]);
}

export function useProjectKnowledge(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  live = false,
  enabled = true,
) {
  const { t } = useTranslation();
  const registry = useContext(RegistryContext);
  const canRead = useKnowledgeReadPermission(environmentId) && enabled;
  const canWrite = useAtomValue(knowledge.writePermission(environmentId));
  const query = knowledge.query(environmentId, projectId);
  const view = useEnvironmentQuery(canRead ? query : null);
  const mutation = knowledge.mutation(environmentId, projectId);
  const state = useAtomValue(mutation);
  const data = canRead ? (state.saved ?? view.data) : null;
  const refresh = useCallback(() => {
    if (!canRead) return;
    const current = registry.get(mutation);
    if (current.error) registry.set(mutation, { ...current, error: null });
    registry.refresh(query);
  }, [canRead, mutation, query, registry]);

  useEffect(() => {
    if (!live || !canRead) return;
    const poll = () => {
      if (document.hidden || registry.get(mutation).saving || registry.get(query).waiting) return;
      registry.refresh(query);
    };
    const timer = window.setInterval(poll, 5_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [canRead, live, mutation, query, registry]);

  const revision = data?.revision;
  const mutate = useCallback(
    async (change: KnowledgeChange, expected = revision) => {
      if (expected === undefined) throw new Error(t("Project knowledge is not loaded."));
      const snapshot = await knowledge.mutate(registry, environmentId, projectId, change, expected);
      if (change.type === "task" || change.type === "delete" || change.type === "settings") {
        invalidateReviews(environmentId);
      }
      return snapshot;
    },
    [environmentId, projectId, registry, revision, t],
  );

  return {
    data,
    error: !canRead
      ? t("You do not have permission to read project knowledge.")
      : state.error
        ? formatEnvironmentQueryError(state.error)
        : view.error,
    loading: canRead && !data && !view.error,
    saving: state.saving,
    canWrite: canRead && canWrite,
    refresh,
    mutate,
  };
}
