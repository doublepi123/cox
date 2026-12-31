import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { WorkflowStep } from "@t3tools/contracts";

export type WorkflowAgentLiveState =
  | "input"
  | "approval"
  | "starting"
  | "queued"
  | "waiting"
  | "working"
  | "failed"
  | "background"
  | "idle"
  | "unavailable";

export type WorkflowStepExecutionState = "approval" | "queued" | "waiting" | "running" | null;

export interface WorkflowExecutionCounts {
  readonly approvals: number;
  readonly queued: number;
  readonly waiting: number;
  readonly running: number;
}

export function workflowWaitLabel(counts: WorkflowExecutionCounts) {
  if (counts.running) return null;
  if (counts.approvals) return "Awaiting approval";
  if (counts.waiting) return "Waiting";
  if (counts.queued) return "Queued";
  return null;
}

export const selectWorkflowAgentLiveState = (
  shell: EnvironmentThreadShell | null,
): WorkflowAgentLiveState => {
  if (shell === null) return "unavailable";
  if (shell.hasPendingUserInput) return "input";
  if (shell.hasPendingApprovals) return "approval";
  const status = shell.runtime?.status;
  if (status === "preparing" || status === "starting") return "starting";
  if (status === "queued") return "queued";
  if (status === "waiting" || shell.blockedOnThreadWait) return "waiting";
  if (status === "running") return "working";
  if (status === "failed") return "failed";
  if ((shell.pendingBackgroundTasks?.length ?? 0) > 0) return "background";
  return "idle";
};

export function workflowStepExecutionState(
  step: Pick<WorkflowStep, "kind" | "status">,
  liveState: () => WorkflowAgentLiveState,
): WorkflowStepExecutionState {
  if (step.status !== "running") return null;
  switch (step.kind) {
    case "queue":
      return "queued";
    case "ask":
    case "sleep":
    case "wait":
      return "waiting";
    case "step":
      return "running";
    case "agent":
      switch (liveState()) {
        case "approval":
          return "approval";
        case "queued":
          return "queued";
        case "input":
        case "starting":
        case "waiting":
        case "idle":
        case "failed":
          return "waiting";
        case "working":
        case "background":
        case "unavailable":
          return "running";
      }
  }
}

export function countWorkflowExecution(
  states: ReadonlyArray<WorkflowStepExecutionState>,
): WorkflowExecutionCounts {
  const counts = { approvals: 0, queued: 0, waiting: 0, running: 0 };
  for (const state of states) {
    switch (state) {
      case "approval":
        counts.approvals += 1;
        break;
      case "queued":
        counts.queued += 1;
        break;
      case "waiting":
        counts.waiting += 1;
        break;
      case "running":
        counts.running += 1;
        break;
      case null:
        break;
    }
  }
  return counts;
}
