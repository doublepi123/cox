import { expect, it } from "vite-plus/test";
import type { TaskActivityStatus } from "./useTaskActivity";
import {
  taskMatchesAssignment,
  taskMatchesStatus,
  taskMatchesTeam,
  taskStatus,
  taskDeliveryView,
  teamStartIssue,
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

it("checks the exact team once and never treats an unchecked summary as runnable", () => {
  const base = {
    enabled: true,
    allowed: true,
    provider: true,
    project: true,
    t: (key: string) => key,
    zh: false,
    team: {
      id: "team",
      name: "Team",
      description: "",
      isDefault: true,
      leadId: "lead",
      strategy: "adaptive" as const,
      parallelism: 1,
      maxSteps: 5,
      nativeParallel: false,
      members: [{ roleId: "member", assignment: "", required: true }],
    },
    roles: ["lead", "member"].map((id) => ({
      id,
      name: id,
      instructions: "",
      model: null,
      skills: "all" as const,
      runtimeMode: "full-access" as const,
      worktree: false,
      concurrency: 1,
      budget: null,
      shortcuts: [],
    })),
    issueFor: () => null,
  };
  expect(teamStartIssue(base)).toBeNull();
  const task = { done: false, task: { ownerTeamId: "team" } };
  for (const [change, message] of [
    [{ enabled: false }, "Workflows are off"],
    [{ provider: false }, "No providers available"],
    [{ allowed: false }, "permission"],
    [{ project: false }, "Open the project"],
    [{ team: undefined }, "Reassign"],
    [
      { issueFor: ({ id }: { id: string }) => (id === "member" ? "No models available" : null) },
      "member · No models",
    ],
  ] as const) {
    const issue = teamStartIssue({ ...base, ...change });
    expect(issue).toContain(message);
    const view = taskDeliveryView(task, [], [], false, issue);
    expect(view.status).toBe("blocked");
    expect(view.next).toBe(issue);
    expect(taskMatchesStatus(task, "ready", [], [], view.status)).toBe(false);
    expect(taskDeliveryView(task, [], [], false, issue, "running").status).toBe("running");
  }
});

it("does not present a missing receipt as ready, done, or a failure", () => {
  const todo = { done: false, task: { runs: [{ id: "run" }] } };
  expect(taskDeliveryView(todo, [], [], false, null).phase).toBe("unknown");
  expect(taskDeliveryView(todo, [], [], false, null, "pending").phase).toBe("pending");
  expect(taskDeliveryView(todo, [], [], false, null, "handoff")).toMatchObject({
    label: "Awaiting review",
    status: "actionRequired",
  });
  expect(taskDeliveryView(todo, [], [], false, null, "passed").status).not.toBe("completed");
});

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
