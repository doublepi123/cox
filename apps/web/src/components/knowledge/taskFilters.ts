import type { KnowledgeEntry, ProjectTaskSummary, TaskRole, TeamProfile } from "@t3tools/contracts";
import { taskDeliveryPhase, type WorkflowDeliveryPhase } from "@t3tools/client-runtime/workflows";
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

type Task = Pick<KnowledgeEntry | ProjectTaskSummary, "done" | "task">;
type Activities = readonly (TaskActivityStatus | null)[];

export function teamStartIssue(input: {
  enabled: boolean;
  allowed: boolean;
  provider: boolean;
  project: boolean;
  team: TeamProfile | undefined;
  roles: readonly TaskRole[];
  issueFor: (role: TaskRole) => string | null;
  zh: boolean;
  t: (key: string) => string;
}) {
  const { enabled, allowed, provider, project, team, roles, issueFor, zh, t } = input;
  if (!enabled) return t("Workflows are off");
  if (!allowed) return t("You do not have permission to run workflows on this server.");
  if (!provider) return t("No providers available");
  if (!project)
    return zh ? "进入项目核对岗位和模型" : "Open the project to check roles and models.";
  if (!team) return zh ? "团队不可用，请重新指派" : "Team unavailable. Reassign the task.";
  for (const id of [team.leadId, ...team.members.map((member) => member.roleId)]) {
    if (!id) continue;
    const role = roles.find((item) => item.id === id);
    if (!role) return zh ? "岗位不可用，请检查团队成员" : "Role unavailable. Check team members.";
    const issue = issueFor(role);
    if (issue) return `${role.name} · ${issue}`;
  }
  return null;
}

function activityPhase(statuses: Activities): WorkflowDeliveryPhase | undefined {
  const action = statuses.find((status) => todoBoardThreadState(status) === "needsYou");
  if (action) {
    if (
      action.hasPendingApprovals ||
      action.pendingSubagentRequest ||
      action.pendingGuestMessageCount
    )
      return "decision";
    if (
      action.deliveryState === "blocked" ||
      action.deliveryState === "paused" ||
      action.deliveryState === "handoff"
    )
      return action.deliveryState;
    return action.runtime?.status === "failed" ? "failed" : "decision";
  }
  if (statuses.some((status) => status?.queued || status?.runtime?.status === "queued"))
    return "queued";
  const active = statuses.find((status) => todoBoardThreadState(status) === "working");
  return active ? (active.deliveryState ?? "running") : undefined;
}

type Phase = ReturnType<typeof taskDeliveryPhase>;

function filterFor(phase: Phase, blocked: readonly string[]): TaskStatus {
  if (phase === "completed" || phase === "accepted" || phase === "archived") return "completed";
  if (phase === "review") return "review";
  if (
    ["handoff", "blocked", "paused", "failed", "decision", "partial", "notPassed"].includes(phase)
  )
    return "actionRequired";
  if (blocked.length > 0) return "blocked";
  if (phase === "queued") return "queued";
  if (["running", "waiting", "retry", "pending"].includes(phase)) return "running";
  return phase === "saved" || phase === "returned" ? "ready" : "blocked";
}

export function taskStatus(
  todo: Task,
  statuses: Activities,
  blocked: readonly string[],
  issue?: string | null,
): TaskStatus {
  const phase = taskDeliveryPhase(todo, {
    activity: activityPhase(statuses),
    blocked: blocked.length > 0,
    issue,
  });
  return filterFor(phase, blocked);
}

export function deliveryCopy(phase: Phase, zh: boolean) {
  const copy = (label: string, en: string, next = "", nextEn = "") => ({
    label: zh ? label : en,
    next: zh ? next : nextEn,
  });
  switch (phase) {
    case "saved":
      return copy("已记录", "Saved", "未启动，核对后交办", "Not started. Review before dispatch.");
    case "archived":
      return copy("已归档", "Archived");
    case "accepted":
      return copy("已验收", "Accepted");
    case "completed":
      return copy("已完成", "Completed");
    case "review":
      return copy(
        "待验收",
        "Awaiting acceptance",
        "查看本轮证据，验收或退回",
        "Review this submission and accept or return it.",
      );
    case "returned":
      return copy(
        "已退回",
        "Changes requested",
        "尚未返工，核对反馈再启动",
        "Review feedback before starting rework.",
      );
    case "dependency":
      return copy(
        "等待前置任务",
        "Blocked by dependencies",
        "先完成前置任务",
        "Finish the prerequisites first.",
      );
    case "unavailable":
      return copy("暂不能开始", "Cannot start");
    case "decision":
      return copy(
        "等你决定",
        "Needs you",
        "查看待答问题或审批",
        "Review the open question or approval.",
      );
    case "paused":
      return copy(
        "已暂停",
        "Paused",
        "核对暂停原因再决定是否继续",
        "Check the pause reason before resuming.",
      );
    case "retry":
      return copy(
        "正在恢复",
        "Retrying…",
        "系统将自动重试，无需操作",
        "Automatic retry scheduled. No action needed.",
      );
    case "queued":
      return copy(
        "排队中",
        "Queued",
        "资源可用后自动继续",
        "Continues when capacity is available.",
      );
    case "handoff":
      return copy(
        "等待审查",
        "Awaiting review",
        "流程未启动，请核对参数和授权",
        "Workflow not started. Review inputs and authorization.",
      );
    case "blocked":
      return copy(
        "受阻",
        "Blocked",
        "查看阻断原因，核对后再继续",
        "Check the blocker before continuing.",
      );
    case "failed":
      return copy(
        "已停止",
        "Failed",
        "先核对已执行的改动，再决定是否重试",
        "Check side effects before retrying.",
      );
    case "pending":
      return copy(
        "等待回执",
        "Awaiting receipt",
        "正在核对原请求，请勿重复启动",
        "Check the original request. Do not start again.",
      );
    case "unknown":
      return copy(
        "状态未知",
        "Unknown",
        "查看原运行记录，勿重复启动",
        "Check the original run before starting again.",
      );
    case "running":
      return copy("执行中", "Running", "查看分工或补充要求", "View progress or add instructions.");
    case "waiting":
      return copy(
        "等待中",
        "Waiting",
        "查看运行中的等待条件",
        "Check what the run is waiting for.",
      );
    case "partial":
      return copy("部分完成", "Partially completed", "核对未完成部分", "Review outstanding work.");
    case "skipped":
      return copy("已跳过", "Skipped");
    case "cancelled":
      return copy("已取消", "Cancelled");
    case "passed":
      return copy("独立验证通过", "Verification passed", "核对验证证据", "Review the evidence.");
    case "notPassed":
      return copy(
        "独立验证未通过",
        "Verification failed",
        "查看证据并安排修复",
        "Review evidence and plan changes.",
      );
    case "unverified":
      return copy(
        "执行结束",
        "Finished",
        "未独立验证，请核对结果",
        "Not independently verified. Check results.",
      );
    case "success":
    case "finished":
      return copy("执行结束", "Finished", "查看执行结果", "Review the result.");
  }
}

export function taskDeliveryView(
  todo: Task,
  statuses: Activities,
  blocked: readonly string[],
  zh: boolean,
  issue: string | null,
  receipt?: WorkflowDeliveryPhase,
) {
  const phase = taskDeliveryPhase(todo, {
    activity: activityPhase(statuses),
    blocked: blocked.length > 0,
    issue,
    receipt,
  });
  const copy = deliveryCopy(phase, zh);
  const status = filterFor(phase, blocked);
  const gated = !!issue && (phase === "unavailable" || phase === "returned");
  return {
    phase,
    label: copy.label,
    next: gated ? issue : copy.next,
    status: gated ? ("blocked" as const) : status,
    issue,
  };
}

export function taskMatchesStatus(
  todo: Pick<KnowledgeEntry | ProjectTaskSummary, "done" | "task">,
  filter: TaskStatusFilter,
  statuses: readonly (TaskActivityStatus | null)[],
  blocked: readonly string[],
  current?: TaskStatus,
): boolean {
  const archived = Boolean(todo.task?.archivedAt);
  if (filter === "archived") return archived;
  if (archived) return false;
  return filter === "all" || (current ?? taskStatus(todo, statuses, blocked)) === filter;
}
