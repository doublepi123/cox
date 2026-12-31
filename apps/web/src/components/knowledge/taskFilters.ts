import type { KnowledgeEntry, ProjectTaskSummary } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { todoBoardThreadState } from "./todoBoard.logic";
import type { TaskActivityStatus } from "./useTaskActivity";

export const TaskStatusFilter = Schema.Literals([
  "all",
  "queued",
  "running",
  "actionRequired",
  "review",
  "ready",
  "blocked",
  "completed",
  "archived",
]);
export type TaskStatusFilter = typeof TaskStatusFilter.Type;
export type TaskStatus = Exclude<TaskStatusFilter, "all" | "archived">;

export type TaskAssignmentFilter = "all" | "unassigned" | `role:${string}`;
export const TaskAssignmentFilter = Schema.declare(
  (value: unknown): value is TaskAssignmentFilter =>
    value === "all" ||
    value === "unassigned" ||
    (typeof value === "string" && value.startsWith("role:") && value.length > 5),
);

export function taskAssignment(owner: string | undefined): TaskAssignmentFilter {
  return owner ? `role:${owner}` : "unassigned";
}

export function taskMatchesAssignment(
  owner: string | undefined,
  filter: TaskAssignmentFilter,
  ownerTeamId?: string | undefined,
): boolean {
  if (filter === "all") return true;
  if (filter === "unassigned") return !owner && !ownerTeamId;
  return taskAssignment(owner) === filter;
}

export function taskMatchesTeam(
  task:
    | Pick<NonNullable<KnowledgeEntry["task"]>, "ownerTeamId" | "collaboratorTeamIds">
    | ProjectTaskSummary["task"]
    | undefined,
  teamId: string | undefined,
): boolean {
  return (
    !teamId || task?.ownerTeamId === teamId || Boolean(task?.collaboratorTeamIds?.includes(teamId))
  );
}

export function taskStatus(
  todo: Pick<KnowledgeEntry | ProjectTaskSummary, "done" | "task">,
  statuses: readonly (TaskActivityStatus | null)[],
  blocked: readonly string[],
): TaskStatus {
  if (todo.done) return "completed";
  if (todo.task?.submittedAt) return "review";
  if (
    statuses.some(
      (status) =>
        status &&
        (status.hasPendingApprovals ||
          status.hasPendingUserInput ||
          status.pendingSubagentRequest ||
          (status.pendingGuestMessageCount ?? 0) > 0 ||
          status.runtime?.status === "failed"),
    )
  )
    return "actionRequired";
  if (blocked.length > 0) return "blocked";
  if (statuses.some((status) => status?.queued || status?.runtime?.status === "queued"))
    return "queued";
  if (statuses.some((status) => todoBoardThreadState(status) === "working")) return "running";
  return "ready";
}

export function taskMatchesStatus(
  todo: Pick<KnowledgeEntry | ProjectTaskSummary, "done" | "task">,
  filter: TaskStatusFilter,
  statuses: readonly (TaskActivityStatus | null)[],
  blocked: readonly string[],
): boolean {
  const archived = Boolean(todo.task?.archivedAt);
  if (filter === "archived") return archived;
  if (archived) return false;
  return filter === "all" || taskStatus(todo, statuses, blocked) === filter;
}
