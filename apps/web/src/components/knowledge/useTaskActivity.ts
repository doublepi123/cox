import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type KnowledgeEntry,
  type ProjectId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";
import { useDestinationThreadShells } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { todoBoardThreadState } from "./todoBoard.logic";

export function useTaskActivity(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  todos: readonly KnowledgeEntry[],
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const shells = useDestinationThreadShells(canRead && todos.length > 0);
  const active = useMemo(
    () =>
      Atom.make((get) => {
        const related = new Set(
          todos.flatMap((todo) => todo.task?.executions?.map((turn) => turn.threadId) ?? []),
        );
        const map = new Map<string, (typeof shells)[number]>();
        for (const shell of shells) {
          if (
            shell.environmentId !== environmentId ||
            shell.projectId !== projectId ||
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
    [shells, environmentId, projectId, todos],
  );
  return useAtomValue(active);
}

export function executionKeys(todo: KnowledgeEntry) {
  return (
    todo.task?.executions?.map((turn) => JSON.stringify([turn.threadId, turn.messageId])) ?? []
  );
}
