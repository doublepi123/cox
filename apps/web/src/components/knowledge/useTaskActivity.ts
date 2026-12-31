import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type KnowledgeEntry,
  type ProjectId,
  type ProjectTaskSummary,
  type WorkflowRun,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { useMemo } from "react";
import { useDestinationThreadShells } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { todoBoardThreadState, type TodoBoardThreadStatus } from "./todoBoard.logic";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { serverEnvironment } from "~/state/server";
import {
  activeLinkedRunIds,
  latestStoppedRuns,
  workflowActivityStatus,
  type TaskActivityStatus,
} from "./taskDelivery.logic";

export type { TaskActivityStatus } from "./taskDelivery.logic";

export function useTaskActivity(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  todos: readonly (KnowledgeEntry | ProjectTaskSummary)[],
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const shells = useDestinationThreadShells(projectId !== null && canRead && todos.length > 0);
  const watch =
    useWorkflowEnvironmentIds().includes(environmentId) &&
    canRead &&
    todos.some((t) => t.task?.runs?.length);
  const active = useMemo(
    () =>
      Atom.make((get) => {
        const related = new Set<string>(
          todos.flatMap((todo) => todo.task?.executions?.map((turn) => turn.threadId) ?? []),
        );
        const map = new Map<string, TaskActivityStatus>();
        const available = new Map<string, (typeof shells)[number]>(
          shells
            .filter(
              (shell) =>
                shell.environmentId === environmentId &&
                (projectId === null || shell.projectId === projectId) &&
                !shell.deletedAt &&
                !shell.archivedAt,
            )
            .map((shell) => [shell.id, shell]),
        );
        const details = new Map<string, WorkflowRunDetail>();
        const stepThreads = new Map<string, (TodoBoardThreadStatus | null)[]>();
        const linkedRuns = new Set(
          todos.flatMap((todo) => todo.task?.runs?.map((run) => run.id) ?? []),
        );
        if (watch) {
          const live = get(serverEnvironment.workflowsLive({ environmentId, input: {} }));
          const snapshot = AsyncResult.getOrElse(live, () => null);
          const activeRuns = activeLinkedRunIds(snapshot?.runs ?? [], linkedRuns);
          const stopped = latestStoppedRuns(
            snapshot?.runs ?? [],
            todos.map((todo) => todo.task?.runs ?? []),
          );
          for (const todo of projectId === null ? [] : todos) {
            for (const record of todo.task?.runs ?? []) {
              if (details.has(record.id) || !activeRuns.has(record.id)) continue;
              const result = get(
                serverEnvironment.workflowRun({ environmentId, input: { runId: record.id } }),
              );
              const detail =
                result._tag === "Success" && result.value.run.runId === record.id
                  ? result.value
                  : undefined;
              if (!detail) continue;
              details.set(record.id, detail);
              const threads = detail.steps.map((step) => {
                if (!step.threadId || (step.environmentId && step.environmentId !== environmentId))
                  return null;
                related.add(step.threadId);
                return available.get(step.threadId) ?? null;
              });
              stepThreads.set(record.id, threads);
            }
          }
          const children = new Map<string, WorkflowRun[]>();
          for (const run of snapshot?.runs ?? []) {
            if (!run.parentRunId || !activeRuns.has(run.parentRunId)) continue;
            const siblings = children.get(run.parentRunId) ?? [];
            siblings.push(run);
            children.set(run.parentRunId, siblings);
          }
          for (const run of snapshot?.runs ?? []) {
            if (!activeRuns.has(run.runId) && !stopped.has(run.runId)) continue;
            const detail = details.get(run.runId);
            const listed = children.get(run.runId);
            map.set(
              JSON.stringify(["workflow", run.runId]),
              workflowActivityStatus(
                run,
                listed ? { run, steps: [], references: [], ...detail, children: listed } : detail,
                stepThreads.get(run.runId) ?? [],
                snapshot?.questions ?? [],
              ),
            );
          }
        }
        for (const shell of available.values()) {
          if (!related.has(shell.id) || todoBoardThreadState(shell) === "idle") continue;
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
