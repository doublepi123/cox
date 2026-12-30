import {
  ProjectId,
  ProviderInstanceId,
  TASK_TEAM_WORKFLOW,
  type TaskParticipant,
  type WorkflowAgentUsage,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { inspectTeam, rankTeamModels, teamRoleStats } from "./TeamInsights.logic";

const startedAt = "2026-01-01T00:00:00Z";
const endedAt = "2026-01-01T00:00:02Z";
const primary = { instanceId: ProviderInstanceId.make("p"), model: "primary" };
const backup = {
  instanceId: ProviderInstanceId.make("b"),
  model: "backup",
  options: [{ id: "effort", value: "high" }],
};
const member: TaskParticipant = {
  id: "7ae88eca-fb84-438c-9f56-50739a06fea8",
  name: "Engineer",
  specialty: "engineer",
  role: "Fix layout",
  skills: [],
  assignment: "",
  model: primary,
  fallbacks: [backup],
  runtimeMode: "approval-required",
  concurrency: 1,
  worktree: false,
};
const identity = {
  projectId: ProjectId.make("demo"),
  taskId: "7ae88eca-fb84-438c-9f56-50739a06fea9",
  recipe: "standard",
};
const scope = {
  ...identity,
  prices: {
    usagePriceOverrides: {
      backup: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 },
    },
  },
};

const step = (name: string, status: WorkflowStep["status"] = "completed"): WorkflowStep => ({
  name,
  status,
  startedAt,
  endedAt,
  kind: "agent",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
});

const usage = (step: string, model: string, costUsd?: number): WorkflowAgentUsage => ({
  step,
  model,
  turns: [
    {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      costUsd,
    },
  ],
});

function historyEntry(
  runId: string,
  options: {
    readonly participant?: TaskParticipant;
    readonly steps?: readonly WorkflowStep[];
    readonly accepted?: boolean | null;
    readonly usage?: readonly WorkflowAgentUsage[];
    readonly taskId?: string;
    readonly projectId?: string;
  },
) {
  const result = {
    ...identity,
    accepted: options.accepted === undefined ? true : options.accepted,
    rework: 0,
    lesson: "",
    evidence: "Tests passed",
  };
  const detail: WorkflowRunDetail = {
    run: {
      runId,
      workflow: TASK_TEAM_WORKFLOW,
      version: 1,
      title: "Repair",
      status: "completed",
      detail: null,
      result: `Summary\nCOX_TEAM_RESULT:${JSON.stringify(result)}`,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt,
      updatedAt: endedAt,
      endedAt,
    },
    steps: options.steps ?? [step("work-1")],
    references: [],
  };
  const input = {
    ...identity,
    title: "Repair",
    brief: "Fix layout",
    mode: "sequence",
    participants: [options.participant ?? member],
    lead: null,
  };
  const observations = inspectTeam(
    detail,
    {
      input,
      origin: "manual",
      logs: [],
      agentUsage: options.usage ?? [],
    },
    {
      ...scope,
      taskId: options.taskId ?? scope.taskId,
      projectId: ProjectId.make(options.projectId ?? scope.projectId),
    },
  );
  return [runId, { ...detail, ...(observations ? { observations } : {}) }] as const;
}

it("charges split work to the executing role even after reordering, retries and eight items", () => {
  const [, detail] = historyEntry("dynamic", { steps: [step("work-2"), step("work-9-alt-1")] });
  const second = { ...member, id: "e956b6e6-33a2-476b-9956-5de8e4418d0a", name: "Research" };
  const lead = { ...member, id: "9956b6e6-33a2-476b-9956-5de8e4418d0a", name: "Lead" };
  const team = {
    id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
    name: "Test team",
    description: "",
    leadId: lead.id,
    strategy: "adaptive",
    parallelism: 3,
    maxSteps: 12,
    nativeParallel: false,
    isDefault: false,
    members: [member, second].map((r) => ({ roleId: r.id, required: false, assignment: "" })),
  };
  const input = {
    team,
    projectId: scope.projectId,
    taskId: scope.taskId,
    title: "Repair",
    brief: "Repair",
    lead,
    mode: "parallel",
    participants: [member, second],
  };
  const result = {
    ...identity,
    teamId: team.id,
    recipe: "team",
    accepted: true,
    rework: 0,
    evidence: "Checks",
    lesson: "Summary",
    sources: detail.steps.map((s) => ({ step: s.name, roleId: member.id })),
  };
  const records = inspectTeam(
    {
      ...detail,
      run: { ...detail.run, result: `Summary\nCOX_TEAM_RESULT:${JSON.stringify(result)}` },
    },
    {
      input,
      origin: "manual",
      logs: [],
      agentUsage: [usage("work-2", "primary", 1), usage("work-9-alt-1", "backup", 0.5)],
    },
    scope,
  );
  expect(records?.map((r) => [r.role, r.model?.model, r.acceptance])).toEqual([
    [member.id, "primary", true],
    [member.id, "backup", true],
  ]);
});

it("counts a recovered role once and separates partial reported charges from unreported estimates", () => {
  const history = new Map([
    historyEntry("r1", {
      steps: [step("work-1", "failed"), step("work-1-alt-1"), step("redo-work-1")],
      usage: [usage("work-1-alt-1", "backup"), usage("redo-work-1", "primary", 0.5)],
    }),
    historyEntry("r2", { accepted: false, usage: [usage("work-1", "primary", 1)] }),
    historyEntry("r3", { accepted: null, usage: [usage("work-1", "primary", 0)] }),
  ]);
  expect(teamRoleStats(history)).toMatchObject([
    {
      tasks: 3,
      successes: 3,
      verified: 2,
      accepted: 1,
      reworked: 1,
      duration: 10000,
      reported: 1.5,
      estimated: 2,
      incomplete: true,
    },
  ]);
});

it("distinguishes an explicit zero from no report and rejects foreign projects and tasks", () => {
  const history = new Map([
    historyEntry("local", { usage: [usage("work-1", "primary", 0)] }),
    historyEntry("foreign", { projectId: "other" }),
    historyEntry("unrelated", { taskId: member.id }),
  ]);
  expect(teamRoleStats(history)).toMatchObject([{ tasks: 1, reported: 0, incomplete: false }]);
});

it("promotes a proven lower-cost selection with its options without changing the roster", () => {
  const alternate = { ...member, model: backup, fallbacks: [primary] };
  const history = new Map(
    [1, 2, 3].flatMap((id) => [
      historyEntry(`a${id}`, { usage: [usage("work-1", "primary", 3)] }),
      historyEntry(`b${id}`, { participant: alternate, usage: [usage("work-1", "backup", 1)] }),
    ]),
  );
  const ranked = rankTeamModels(member, history);
  expect(ranked).toEqual(alternate);
  expect(member).toMatchObject({ model: primary, fallbacks: [backup] });
});

it("promotes the actual fallback after three primary failures recovered by that model", () => {
  const history = new Map(
    [1, 2, 3].map((id) =>
      historyEntry(`r${id}`, {
        steps: [step("work-1", "failed"), step("work-1-alt-1")],
        usage: [usage("work-1-alt-1", "backup", 1)],
      }),
    ),
  );
  expect(rankTeamModels(member, history)).toMatchObject({ model: backup, fallbacks: [primary] });
});

it.each(["sparse", "estimated", "rejected", "other model", "unverified", "retried"])(
  "keeps the original selection when cheaper results are %s",
  (reason) => {
    const alternate = { ...member, model: backup, fallbacks: [primary] };
    const history = new Map(
      [1, 2, 3].flatMap((id) => [
        historyEntry(`a${id}`, { usage: [usage("work-1", "primary", 4)] }),
        historyEntry(`b${id}`, {
          participant: alternate,
          steps: [{ ...step("work-1"), attempts: reason === "retried" ? 2 : 1 }],
          accepted: reason === "unverified" ? null : reason !== "rejected",
          usage: [
            usage(
              "work-1",
              reason === "other model" ? "foreign" : "backup",
              reason === "estimated" ? undefined : 1,
            ),
          ],
        }),
      ]),
    );
    if (reason === "sparse") history.delete("b3");
    expect(rankTeamModels(member, history)).toBe(member);
  },
);
