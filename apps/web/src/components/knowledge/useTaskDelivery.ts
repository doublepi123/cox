import { useAtomValue } from "@effect/atom-react";
import {
  readWorkflowQuestion,
  workflowDeliveryPhase,
  workflowDisplayRun,
} from "@t3tools/client-runtime/workflows";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type ProjectId,
  type ProjectTaskSummary,
  TASK_TEAM_WORKFLOW,
  type WorkflowRun,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { useTranslation } from "~/i18n";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useAgentOptions } from "./AgentDirectory";
import { taskDeliveryView, teamStartIssue } from "./taskFilters";
import { useTaskWritePermission } from "./useProjectKnowledge";
import type { TaskActivityStatus } from "./useTaskActivity";

type Receipt = Pick<WorkflowRunDetail, "run" | "children" | "questions">;

export function useTaskDelivery(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  data?: KnowledgeSnapshot | null,
) {
  const { language, t } = useTranslation();
  const zh = language === "zh";
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const allowed = useAtomValue(serverEnvironment.workflowStudio.permissionAtom(environmentId));
  const writable = useTaskWritePermission(environmentId);
  const roles = [...(data?.taskRoles ?? []), ...(data?.globalTaskRoles ?? [])];
  const roster = useAgentOptions(environmentId, projectId, roles);
  const teams = [...(data?.teams ?? []), ...(data?.globalTeams ?? [])];
  const check = (team: (typeof teams)[number] | undefined) =>
    teamStartIssue({
      enabled,
      allowed: allowed && operate && writable,
      provider: roster.agents.length > 0,
      project: !!data && projectId !== null,
      team,
      roles,
      issueFor: roster.issueFor,
      zh,
      t,
    });
  const issues = new Map(teams.map((team) => [team.id, check(team)]));
  const unavailable = check(undefined);
  const live = useEnvironmentQuery(
    enabled && read && (!data || data.entries.some((item) => item.task?.runs?.length))
      ? serverEnvironment.workflowsLive({ environmentId, input: {} })
      : null,
  );
  const runs = new Map<string, WorkflowRun>();
  const children = new Map<string, WorkflowRun[]>();
  const questions = new Map(live.data?.questions.map((question) => [question.runId, question]));
  for (const run of live.data?.runs ?? []) {
    runs.set(run.runId, run);
    if (!run.parentRunId) continue;
    const siblings = children.get(run.parentRunId) ?? [];
    siblings.push(run);
    children.set(run.parentRunId, siblings);
  }
  return (
    todo: KnowledgeEntry | ProjectTaskSummary,
    statuses: readonly (TaskActivityStatus | null)[],
    blocked: readonly string[],
    detail?: Receipt,
  ) => {
    const owner = todo.task?.ownerTeamId;
    const issue = owner
      ? issues.get(owner) === undefined
        ? unavailable
        : (issues.get(owner) ?? null)
      : null;
    const id = todo.task?.runs?.at(-1)?.id;
    const listed = id && read ? runs.get(id) : undefined;
    const matching = read && detail?.run.runId === id ? detail : undefined;
    const run = listed ? workflowDisplayRun(listed, matching?.run) : matching?.run;
    const nested = (id && children.get(id)) || matching?.children || [];
    const receipt =
      !projectId && run?.workflow === TASK_TEAM_WORKFLOW && run.status === "completed"
        ? "unknown"
        : run && !run.archived
          ? workflowDeliveryPhase(run, {
              ...(projectId ? { target: { projectId, taskId: todo.id } } : {}),
              children: nested,
              needsInput:
                questions.has(run.runId) ||
                !!matching?.questions?.length ||
                nested.some(
                  (child) =>
                    !child.endedAt &&
                    (questions.has(child.runId) || (child.status === "paused" && !child.resumesAt)),
                ),
            })
          : id && !run && live.isPending
            ? "pending"
            : undefined;
    const view = {
      ...taskDeliveryView(todo, statuses, blocked, zh, issue, receipt),
      changedAt: projectId && run && !run.archived ? run.updatedAt : undefined,
    };
    if (!projectId || !run) return view;
    if (view.phase === "decision") {
      const question = questions.get(run.runId) ?? matching?.questions?.[0];
      if (question) return { ...view, next: readWorkflowQuestion(question).title };
    }
    if (["failed", "handoff", "blocked", "paused"].includes(view.phase)) {
      const reason = run.detail
        ?.split("\n", 1)[0]
        ?.replace(/COX_TEAM_RESULT:.*/u, "")
        .trim();
      if (reason) return { ...view, next: `${reason.slice(0, 120)} · ${view.next}` };
    }
    return view;
  };
}

export type TaskDelivery = ReturnType<ReturnType<typeof useTaskDelivery>>;
