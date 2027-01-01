import { workflowDeliveryPhase } from "@t3tools/client-runtime/workflows";
import type {
  TaskTeamInput,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowStep,
} from "@t3tools/contracts";
import type { TodoBoardThreadStatus } from "./todoBoard.logic";

export type TaskActivityStatus = TodoBoardThreadStatus & { readonly queued?: boolean };

export function activeLinkedRunIds(
  runs: readonly Pick<WorkflowRun, "runId" | "endedAt">[],
  linked: ReadonlySet<string>,
) {
  return new Set(
    runs.filter((run) => !run.endedAt && linked.has(run.runId)).map((run) => run.runId),
  );
}

export function latestStoppedRuns(
  runs: readonly WorkflowRun[],
  histories: readonly (readonly { readonly id: string }[])[],
) {
  const byId = new Map(runs.map((run) => [run.runId, run]));
  const stopped = new Set<string>();
  for (const history of histories) {
    const last = history.at(-1);
    const run = last && byId.get(last.id);
    if (run?.status !== "stopped" || !run.endedAt || run.archived) continue;
    if (history.some(({ id }) => byId.get(id)?.endedAt === null)) continue;
    stopped.add(run.runId);
  }
  return stopped;
}

export function workflowActivityStatus(
  run: WorkflowRun,
  detail: WorkflowRunDetail | undefined,
  stepThreads: readonly (TodoBoardThreadStatus | null)[],
  questions: readonly { readonly runId: string }[],
): TaskActivityStatus {
  const live = !run.endedAt;
  const pending = live ? stepThreads.filter((thread) => thread !== null) : [];
  const queued =
    live && !!detail?.steps.some((step) => step.kind === "queue" && step.status === "running");
  const childNeedsInput = detail?.children?.some(
    (child) =>
      !child.endedAt &&
      ((child.status === "paused" && !child.resumesAt) ||
        questions.some((q) => q.runId === child.runId)),
  );
  const deliveryState = workflowDeliveryPhase(run, { queued, children: detail?.children ?? [] });
  return {
    deliveryState,
    hasPendingApprovals: pending.some((thread) => thread.hasPendingApprovals),
    hasPendingUserInput:
      live &&
      ((run.status === "paused" && !run.resumesAt) ||
        !!childNeedsInput ||
        questions.some((question) => question.runId === run.runId) ||
        (detail?.questions?.length ?? 0) > 0 ||
        pending.some((thread) => thread.hasPendingUserInput)),
    pendingSubagentRequest:
      pending.find((thread) => thread.pendingSubagentRequest)?.pendingSubagentRequest ?? null,
    pendingGuestMessageCount: pending.reduce(
      (count, thread) => count + (thread.pendingGuestMessageCount ?? 0),
      0,
    ),
    blockedOnThreadWait: pending.some((thread) => thread.blockedOnThreadWait),
    connectionPhase: pending.find((thread) => thread.connectionPhase)?.connectionPhase,
    runtime: {
      status: run.status === "stopped" ? "failed" : run.endedAt ? "idle" : "running",
      activeRunId: null,
      activityStartedAt: run.updatedAt,
    },
    ...(queued || deliveryState === "queued" ? { queued: true } : {}),
  };
}

export function deliveryStepStatus(step: WorkflowStep) {
  const result = step.result;
  if (
    step.status === "completed" &&
    result &&
    typeof result === "object" &&
    !Array.isArray(result)
  ) {
    const state = "status" in result ? result.status : "verdict" in result ? result.verdict : null;
    if (state === "decision") return "decision";
    if (
      state === "progress" ||
      (state === "completed" &&
        (("next" in result && result.next) ||
          ("remaining" in result && Array.isArray(result.remaining) && result.remaining.length)))
    )
      return "progress";
    if (state === "blocked" || state === "failed" || state === "changes" || state === "approval")
      return state;
  }
  return step.status;
}

export function currentCheckpoint(steps: readonly WorkflowStep[]) {
  const step = steps.findLast((item) => item.kind === "agent" && item.status === "completed");
  const result = step?.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const evidence =
    "evidence" in result && typeof result.evidence === "string" ? result.evidence : "";
  const remaining =
    "remaining" in result && Array.isArray(result.remaining)
      ? result.remaining.filter((item): item is string => typeof item === "string")
      : "next" in result && typeof result.next === "string"
        ? [result.next]
        : [];
  return { evidence, remaining };
}

export function taskDeliveryProgress(detail: WorkflowRunDetail | undefined) {
  const steps = detail?.steps.filter((step) => step.kind === "agent") ?? [];
  return {
    done: steps.filter((step) => deliveryStepStatus(step) === "completed").length,
    failed: steps.filter((step) => deliveryStepStatus(step) === "failed").length,
    active: !detail?.run.endedAt && steps.some((step) => step.status === "running"),
    queued:
      !detail?.run.endedAt &&
      !!detail?.steps.some((step) => step.kind === "queue" && step.status === "running"),
    total: steps.length,
  };
}

const genericStep = /^(?:redo-)?work-\d+(?:-alt-\d+)?$/u;

export function taskDeliveryStepName(step: WorkflowStep, threadTitle?: string) {
  const owner = threadTitle?.split(" · ")[0]?.trim();
  if (owner) return owner;
  if (genericStep.test(step.name)) return "";
  if (step.name.startsWith("redo-")) return "Rework";
  return step.name;
}

export function taskDeliveryReceipt(team: Pick<TaskTeamInput, "title">, review: boolean) {
  return `${review ? "Read-only consultation requested" : "Work assigned"}: ${team.title}`;
}

export function taskQuestionText(request: unknown) {
  if (typeof request === "string") return request;
  if (request && typeof request === "object") {
    for (const key of ["title", "question", "text", "label"]) {
      const value = (request as Record<string, unknown>)[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  }
  return JSON.stringify(request);
}
