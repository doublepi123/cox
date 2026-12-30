import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type KnowledgeEntry,
  type ProjectId,
  type ProjectTaskSummary,
} from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { useMemo } from "react";
import { useDestinationThreadShells } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { todoBoardThreadState, type TodoBoardThreadStatus } from "./todoBoard.logic";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { serverEnvironment } from "~/state/server";

export function useTaskActivity(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  todos: readonly (KnowledgeEntry | ProjectTaskSummary)[],
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const shells = useDestinationThreadShells(canRead && todos.length > 0);
  const watch =
    useWorkflowEnvironmentIds().includes(environmentId) &&
    canRead &&
    todos.some((t) => t.task?.runs?.length);
  const active = useMemo(
    () =>
      Atom.make((get) => {
        const related = new Set(
          todos.flatMap((todo) => todo.task?.executions?.map((turn) => turn.threadId) ?? []),
        );
        const map = new Map<string, TodoBoardThreadStatus>();
        if (watch) {
          const live = get(serverEnvironment.workflowsLive({ environmentId, input: {} }));
          const snapshot = AsyncResult.getOrElse(live, () => null);
          for (const run of snapshot?.runs ?? []) {
            if (run.endedAt) continue;
            map.set(JSON.stringify(["workflow", run.runId]), {
              hasPendingApprovals: false,
              hasPendingUserInput:
                (run.status === "paused" && !run.resumesAt) ||
                Boolean(snapshot?.questions.some((q) => q.runId === run.runId)),
              pendingSubagentRequest: null,
              pendingGuestMessageCount: 0,
              blockedOnThreadWait: false,
              connectionPhase: undefined,
              runtime: { status: "running", activeRunId: null, activityStartedAt: null },
            });
          }
        }
        for (const shell of shells) {
          if (
            shell.environmentId !== environmentId ||
            (projectId !== null && shell.projectId !== projectId) ||
            shell.deletedAt ||
            shell.archivedAt ||
            !related.has(shell.id) ||
            todoBoardThreadState(shell) === "idle"
          )
            continue;
          const projection = get(
            environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, shell.id)),
          )?.projection;
          const runId = shell.runtime?.activeRunId ?? shell.latestRun?.runId;
          const run = projection?.runs.find((item) => item.id === runId);
          if (run) map.set(JSON.stringify([shell.id, run.userMessageId]), shell);
        }
        return map;
      }),
    [shells, environmentId, projectId, todos, watch],
  );
  return useAtomValue(active);
}

export function executionKeys(todo: KnowledgeEntry | ProjectTaskSummary) {
  return [
    ...(todo.task?.executions?.map((turn) => JSON.stringify([turn.threadId, turn.messageId])) ??
      []),
    ...(todo.task?.runs?.map((run) => JSON.stringify(["workflow", run.id])) ?? []),
  ];
}
