import type { WorkflowStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countWorkflowExecution,
  workflowStepExecutionState,
  workflowWaitLabel,
} from "./workflowProgress.logic";

const step = (
  kind: WorkflowStep["kind"],
  status: WorkflowStep["status"] = "running",
): WorkflowStep => ({
  name: `${kind}-${status}`,
  kind,
  status,
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: status === "running" ? null : "2026-01-01T00:01:00.000Z",
});

describe("workflow execution progress", () => {
  it("partitions active steps into exclusive running, queued, waiting and approval counts", () => {
    const states = [
      workflowStepExecutionState(step("agent"), () => "approval"),
      workflowStepExecutionState(step("agent"), () => "queued"),
      workflowStepExecutionState(step("agent"), () => "waiting"),
      workflowStepExecutionState(step("agent"), () => "input"),
      workflowStepExecutionState(step("agent"), () => "starting"),
      workflowStepExecutionState(step("agent"), () => "working"),
      workflowStepExecutionState(step("agent"), () => "background"),
      workflowStepExecutionState(step("agent"), () => "failed"),
      workflowStepExecutionState(step("agent"), () => "idle"),
      workflowStepExecutionState(step("agent"), () => "unavailable"),
      workflowStepExecutionState(step("queue"), () => "working"),
      workflowStepExecutionState(step("wait"), () => "working"),
      workflowStepExecutionState(step("sleep"), () => "working"),
      workflowStepExecutionState(step("ask"), () => "working"),
      workflowStepExecutionState(step("step"), () => "working"),
    ];

    expect(states).toEqual([
      "approval",
      "queued",
      "waiting",
      "waiting",
      "waiting",
      "running",
      "running",
      "waiting",
      "waiting",
      "running",
      "queued",
      "waiting",
      "waiting",
      "waiting",
      "running",
    ]);
    expect(countWorkflowExecution(states)).toEqual({
      approvals: 1,
      queued: 2,
      waiting: 8,
      running: 4,
    });
    expect(workflowWaitLabel(countWorkflowExecution(states))).toBeNull();
    expect(workflowWaitLabel(countWorkflowExecution(["queued", "approval"]))).toBe(
      "Awaiting approval",
    );
  });

  it("ignores stale thread state for a finished step", () => {
    let reads = 0;
    const state = workflowStepExecutionState(step("agent", "completed"), () => {
      reads += 1;
      return "approval";
    });

    expect(state).toBeNull();
    expect(reads).toBe(0);
    expect(countWorkflowExecution([state])).toEqual({
      approvals: 0,
      queued: 0,
      waiting: 0,
      running: 0,
    });
  });
});
