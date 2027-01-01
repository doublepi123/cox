import {
  RunId,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { TodoBoardThreadStatus } from "./todoBoard.logic";
import { taskStatus } from "./taskFilters";
import {
  activeLinkedRunIds,
  latestStoppedRuns,
  taskDeliveryProgress,
  taskDeliveryReceipt,
  taskDeliveryStepName,
  taskQuestionText,
  workflowActivityStatus,
} from "./taskDelivery.logic";

const at = "2026-01-01T00:00:00.000Z";
const run: WorkflowRun = {
  runId: "run-1",
  workflow: "cox-task-team",
  version: 1,
  title: "Delivery",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at,
  updatedAt: at,
  endedAt: null,
};
const step = (changes: Partial<WorkflowStep>): WorkflowStep => ({
  name: "work-1",
  kind: "agent",
  status: "running",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: at,
  endedAt: null,
  ...changes,
});
const detail = (steps: readonly WorkflowStep[]): WorkflowRunDetail => ({
  run,
  steps,
  references: [],
});
const thread = (changes: Partial<TodoBoardThreadStatus>): TodoBoardThreadStatus => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  pendingGuestMessageCount: 0,
  blockedOnThreadWait: false,
  connectionPhase: undefined,
  runtime: { status: "running", activeRunId: RunId.make("run-1"), activityStartedAt: at },
  ...changes,
});

it("selects only live runs linked to visible tasks for detail loads", () => {
  const linked = new Set(["live", "ended"]);
  const selected = activeLinkedRunIds(
    [
      { runId: "live", endedAt: null },
      { runId: "ended", endedAt: at },
      { runId: "other", endedAt: null },
    ],
    linked,
  );
  expect([...selected]).toEqual(["live"]);
});

it("keeps a stopped handoff out of Ready until it is archived or superseded", () => {
  const stopped = { ...run, status: "stopped", endedAt: at } as const;
  const current = [{ id: run.runId }];
  expect([...latestStoppedRuns([stopped], [current])]).toEqual([run.runId]);
  expect(
    taskStatus({ done: false, task: {} }, [workflowActivityStatus(stopped, undefined, [], [])], []),
  ).toBe("actionRequired");
  expect(latestStoppedRuns([{ ...stopped, archived: true }], [current]).size).toBe(0);
  const retried = [...current, { id: "retry" }];
  expect(latestStoppedRuns([stopped, { ...run, runId: "retry" }], [retried]).size).toBe(0);
  expect(
    latestStoppedRuns(
      [stopped, { ...run, runId: "retry", status: "completed", endedAt: at }],
      [retried],
    ).size,
  ).toBe(0);
});

it("combines real step approvals and questions with workflow queue state", () => {
  const status = workflowActivityStatus(
    run,
    detail([
      step({ threadId: "reviewer" }),
      step({ name: "capacity", kind: "queue", threadId: null }),
    ]),
    [thread({ hasPendingApprovals: true }), thread({ hasPendingUserInput: true })],
    [],
  );
  expect(status).toMatchObject({
    queued: true,
    hasPendingApprovals: true,
    hasPendingUserInput: true,
  });
  expect(workflowActivityStatus(run, undefined, [], [{ runId: "run-1" }]).hasPendingUserInput).toBe(
    true,
  );
});

it("uses role names for generic steps and counts only delivery jobs", () => {
  const review = step({ threadId: "reviewer", status: "completed", endedAt: at });
  expect(taskDeliveryStepName(review, "Code reviewer · Fix mobile")).toBe("Code reviewer");
  expect(taskDeliveryStepName(review)).toBe("");
  expect(taskDeliveryStepName(step({ name: "plan" }))).toBe("plan");
  expect(taskDeliveryStepName(step({ name: "redo-work-1" }), "Code reviewer · Fix mobile")).toBe(
    "Code reviewer",
  );
  expect(
    taskDeliveryProgress(
      detail([review, step({ name: "work-2" }), step({ name: "capacity", kind: "queue" })]),
    ),
  ).toEqual({ done: 1, failed: 0, active: true, queued: true, total: 2 });
});

it("does not show stale work or questions after cancellation", () => {
  const ended = { ...run, status: "cancelled", endedAt: at } as const;
  const snapshot = {
    ...detail([step({ threadId: "owner" }), step({ name: "capacity", kind: "queue" })]),
    run: ended,
  };
  const activity = workflowActivityStatus(
    ended,
    snapshot,
    [thread({ hasPendingApprovals: true })],
    [{ runId: run.runId }],
  );
  expect(activity.hasPendingApprovals).toBe(false);
  expect(activity.hasPendingUserInput).toBe(false);
  expect(activity.queued).toBeFalsy();
  expect(taskDeliveryProgress(snapshot)).toMatchObject({ active: false, queued: false });
});

it("does not count a blocker, failed worker or rejection as delivered work", () => {
  const reports = [
    { status: "blocked" },
    { status: "failed" },
    { verdict: "changes" },
    { status: "completed" },
  ];
  expect(
    taskDeliveryProgress(detail(reports.map((result) => step({ result, status: "completed" })))),
  ).toEqual({
    done: 1,
    failed: 1,
    total: 4,
    active: false,
    queued: false,
  });
});

it("does not count an intermediate receipt, decision or remaining work as a delivery", () => {
  const steps = [
    { status: "progress", next: "second batch" },
    { status: "decision", remaining: ["test"] },
    { status: "completed", remaining: ["check"] },
    { status: "completed", remaining: [] },
  ].map((result) => step({ result, status: "completed", endedAt: at }));
  expect(taskDeliveryProgress(detail(steps)).done).toBe(1);
});

it("keeps team receipts concise and separate from review intent", () => {
  expect(taskDeliveryReceipt({ title: "Fix mobile" }, true)).toBe(
    "Read-only consultation requested: Fix mobile",
  );
  expect(taskDeliveryReceipt({ title: "Fix mobile" }, false)).toBe("Work assigned: Fix mobile");
});

it("surfaces a paused child workflow on the original team task", () => {
  const child = { ...run, runId: "child", parentRunId: run.runId, status: "paused" as const };
  const paused = workflowActivityStatus(run, { ...detail([]), children: [child] }, [], []);
  expect(taskStatus({ done: false, task: {} }, [paused], [])).toBe("actionRequired");
  const finished = workflowActivityStatus(
    run,
    { ...detail([]), children: [{ ...child, status: "completed", endedAt: at }] },
    [],
    [],
  );
  expect(taskStatus({ done: false, task: {} }, [finished], [])).toBe("running");
});

it("extracts concise workflow question copy", () => {
  expect(taskQuestionText({ title: "Approve the mobile layout?" })).toBe(
    "Approve the mobile layout?",
  );
  expect(taskQuestionText("Continue?")).toBe("Continue?");
});
