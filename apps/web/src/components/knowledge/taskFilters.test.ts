import { expect, it } from "vite-plus/test";
import type { TaskActivityStatus } from "./useTaskActivity";
import {
  taskMatchesAssignment,
  taskMatchesStatus,
  taskMatchesTeam,
  taskStatus,
} from "./taskFilters";

const idle: TaskActivityStatus = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  pendingGuestMessageCount: 0,
  runtime: { status: "idle", activeRunId: null, activityStartedAt: null },
  blockedOnThreadWait: false,
  connectionPhase: undefined,
};
const activity = (changes: Partial<TaskActivityStatus>): TaskActivityStatus => ({
  ...idle,
  ...changes,
});
const open = { done: false, task: {} };

it("distinguishes queued, running and action-required activity", () => {
  expect(taskStatus(open, [activity({ queued: true })], [])).toBe("queued");
  expect(
    taskStatus(
      open,
      [activity({ runtime: { status: "running", activeRunId: null, activityStartedAt: null } })],
      [],
    ),
  ).toBe("running");
  expect(taskStatus(open, [activity({ hasPendingApprovals: true })], [])).toBe("actionRequired");
  expect(taskStatus(open, [activity({ hasPendingUserInput: true })], [])).toBe("actionRequired");
});

it("keeps review, ready, blocked, completed and archived filters distinct", () => {
  expect(taskMatchesStatus(open, "ready", [], [])).toBe(true);
  expect(taskMatchesStatus(open, "blocked", [], ["dependency"])).toBe(true);
  expect(taskMatchesStatus(open, "ready", [], ["dependency"])).toBe(false);
  expect(
    taskMatchesStatus({ done: false, task: { submittedAt: "2026-01-01" } }, "review", [], []),
  ).toBe(true);
  expect(taskMatchesStatus({ done: true, task: {} }, "completed", [], [])).toBe(true);
  expect(
    taskMatchesStatus({ done: false, task: { archivedAt: "2026-01-01" } }, "archived", [], []),
  ).toBe(true);
  expect(
    taskMatchesStatus({ done: false, task: { archivedAt: "2026-01-01" } }, "all", [], []),
  ).toBe(false);
});

it("matches owners, unassigned work, owning teams and collaborators", () => {
  expect(taskMatchesAssignment("Reviewer", "role:Reviewer")).toBe(true);
  expect(taskMatchesAssignment(undefined, "unassigned")).toBe(true);
  expect(taskMatchesAssignment(undefined, "unassigned", "team-a")).toBe(false);
  expect(taskMatchesAssignment("Reviewer", "unassigned")).toBe(false);
  expect(taskMatchesTeam({ ownerTeamId: "team-a" }, "team-a")).toBe(true);
  expect(taskMatchesTeam({ collaboratorTeamIds: ["team-a"] }, "team-a")).toBe(true);
  expect(taskMatchesTeam({ ownerTeamId: "team-b" }, "team-a")).toBe(false);
});
