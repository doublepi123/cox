import type {
  OrchestrationV2ThreadProjection,
  TurnTokenUsage,
  WorkflowInspection,
  WorkflowRun,
  WorkflowStep,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveWorkflowActivity,
  deriveWorkflowThreadOperation,
  workflowRunElapsedMs,
} from "./workflowActivity.logic";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: null,
  ...overrides,
});

const step = (name: string, overrides: Partial<WorkflowStep> = {}): WorkflowStep => ({
  name,
  kind: "step",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: at(0),
  endedAt: at(1),
  ...overrides,
});

const inspection = (
  phases: ReadonlyArray<string>,
  stepPhases: Readonly<Record<string, string>>,
): WorkflowInspection => ({ origin: "workflow", phases, stepPhases, logs: [] });

const projection = (
  rows: ReadonlyArray<{
    readonly visibility?: "local" | "inherited" | "synthetic";
    readonly sourceThreadId?: string;
    readonly item: Record<string, unknown>;
  }>,
) =>
  ({
    thread: { id: "thread-1" },
    visibleTurnItems: rows.map((row, index) => ({
      position: index,
      visibility: row.visibility ?? "local",
      sourceThreadId: row.sourceThreadId ?? "thread-1",
      sourceItemId: `source-${index}`,
      item: { id: `item-${index}`, status: "running", ...row.item },
    })),
  }) as unknown as Pick<OrchestrationV2ThreadProjection, "thread" | "visibleTurnItems">;

describe("workflow activity phases", () => {
  it("groups steps by declared and mapped phases with counts, timers, queue and failures", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: inspection(["plan", "ship", "empty"], {
        research: "plan",
        build: "ship",
        deploy: "ship",
        verify: "ship",
        cleanup: "cleanup",
      }),
      steps: [
        step("research", {
          kind: "agent",
          startedAt: at(0),
          endedAt: at(2),
          threadId: "thread-research",
        }),
        step("build", {
          kind: "agent",
          status: "running",
          attempts: 2,
          endedAt: null,
          startedAt: at(2),
          threadId: "thread-build",
          environmentId: "worker",
        }),
        step("deploy", {
          kind: "queue",
          status: "running",
          ahead: 3,
          endedAt: null,
          startedAt: at(2),
        }),
        step("verify", {
          kind: "agent",
          status: "failed",
          attempts: 3,
          detail: "tests failed",
          startedAt: at(3),
          endedAt: at(4),
          threadId: "thread-verify",
        }),
        step("cleanup", { startedAt: at(1), endedAt: at(2) }),
      ],
    });

    expect(view.phases.map((phase) => phase.name)).toEqual(["plan", "ship", "empty", "cleanup"]);
    const plan = view.phases[0]!;
    expect(plan).toMatchObject({
      total: 1,
      completed: 1,
      failed: 0,
      running: 0,
      queued: 0,
      attempts: 1,
      elapsedMs: 120_000,
      activeStep: null,
    });
    expect(plan.steps.map((item) => item.step.name)).toEqual(["research"]);
    expect(plan.steps[0]?.thread).toEqual({ threadId: "thread-research", environmentId: null });

    const ship = view.phases[1]!;
    expect(ship).toMatchObject({
      total: 3,
      completed: 0,
      failed: 1,
      running: 1,
      queued: 1,
      attempts: 6,
      elapsedMs: 180_000,
    });
    expect(ship.activeStep?.step.name).toBe("build");
    expect(ship.steps.map((item) => item.step.name)).toEqual(["build", "deploy", "verify"]);
    expect(ship.steps[0]?.thread).toEqual({ threadId: "thread-build", environmentId: "worker" });
    expect(ship.steps[1]).toMatchObject({ queued: true, queueAhead: 3, elapsedMs: 180_000 });
    expect(ship.steps[2]).toMatchObject({ failed: true, elapsedMs: 60_000, attempts: 3 });

    expect(view.phases[2]).toMatchObject({ total: 0, elapsedMs: null, activeStep: null });
    expect(view.phases[3]?.steps.map((item) => item.step.name)).toEqual(["cleanup"]);
    expect(view.unphased).toEqual([]);
    expect(view.agents.map((item) => item.step.name)).toEqual(["research", "build", "verify"]);
    expect(view.runningAgents.map((item) => item.step.name)).toEqual(["build"]);
    expect(view.summary).toMatchObject({
      total: 5,
      completed: 2,
      failed: 1,
      running: 1,
      queued: 1,
      attempts: 8,
      elapsedMs: 300_000,
      usage: {
        tokens: null,
        costUsd: null,
        partial: false,
        estimated: false,
        models: [],
        reportedAgents: 0,
        totalAgents: 3,
        issues: [
          { step: "research", reason: "missing" },
          { step: "build", reason: "running" },
          { step: "verify", reason: "failed" },
        ],
      },
    });
  });

  it("keeps unphased steps visible and marks unavailable timings and metrics", () => {
    const view = deriveWorkflowActivity({
      run: run({ status: "completed", endedAt: null }),
      nowMs: Date.parse(at(5)),
      inspection: null,
      steps: [
        step("broken", {
          kind: "agent",
          attempts: Number.NaN,
          startedAt: "not-a-date",
          endedAt: null,
          threadId: " ",
        }),
        step("waiting", {
          kind: "queue",
          status: "running",
          startedAt: at(1),
          endedAt: null,
        }),
      ],
    });

    expect(view.phases).toEqual([]);
    expect(view.unphased.map((item) => item.step.name)).toEqual(["broken", "waiting"]);
    expect(view.unphased[0]).toMatchObject({
      phase: null,
      attempts: 0,
      elapsedMs: null,
      thread: null,
      active: false,
    });
    expect(view.unphased[1]).toMatchObject({
      queued: true,
      queueAhead: null,
      attempts: 1,
      elapsedMs: 240_000,
    });
    expect(view.summary.elapsedMs).toBeNull();
    expect(view.summary.failed).toBe(0);
    expect(view.summary.queued).toBe(1);
  });

  it("does not resurrect workers or queue entries from a cancelled run's last snapshot", () => {
    const view = deriveWorkflowActivity({
      run: run({ status: "cancelled", endedAt: at(5) }),
      nowMs: Date.parse(at(8)),
      steps: [
        step("waiting", { kind: "queue", status: "running", endedAt: null }),
        step("working", { kind: "agent", status: "running", threadId: "old", endedAt: null }),
      ],
      executionStates: ["queued", "approval"],
    });
    expect(view.runningAgents).toEqual([]);
    expect(view.summary).toMatchObject({ approvals: 0, queued: 0, running: 0, completed: 0 });
  });
});

describe("workflow agent usage", () => {
  const usageInspection = (
    agentUsage: NonNullable<WorkflowInspection["agentUsage"]>,
  ): WorkflowInspection => ({
    origin: "workflow",
    logs: [],
    agentUsage,
  });

  type CompleteTurnFields = Omit<
    Extract<TurnTokenUsage, { usageStatus: "complete" }>,
    "usageScope" | "usageStatus" | "hasSubagents"
  >;
  type IncompleteTurnFields = Omit<
    Extract<TurnTokenUsage, { usageStatus: "partial" | "unavailable" }>,
    "usageScope" | "hasSubagents"
  >;
  type TurnFields = CompleteTurnFields | IncompleteTurnFields;

  const turn = (fields: TurnFields): TurnTokenUsage =>
    "usageStatus" in fields
      ? { usageScope: "main_agent", hasSubagents: false, ...fields }
      : {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          ...fields,
        };

  const rates = (
    inputCostPerMillionTokens: number,
    outputCostPerMillionTokens: number,
    cacheReadCostPerMillionTokens?: number,
  ) => ({
    inputCostPerMillionTokens,
    outputCostPerMillionTokens,
    ...(cacheReadCostPerMillionTokens === undefined ? {} : { cacheReadCostPerMillionTokens }),
  });

  type AgentEntry = NonNullable<WorkflowInspection["agentUsage"]>[number];
  const usage = (stepName: string, model: string, ...turns: Array<TurnFields>): AgentEntry => ({
    step: stepName,
    model,
    turns: turns.map(turn),
  });
  const usageView = (
    entries: Array<AgentEntry>,
    options: {
      readonly settings?: Parameters<typeof deriveWorkflowActivity>[0]["settings"];
      readonly run?: WorkflowRun;
      readonly steps?: ReadonlyArray<WorkflowStep>;
    } = {},
  ) =>
    deriveWorkflowActivity({
      run: options.run ?? run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection(entries),
      settings: options.settings,
      steps: options.steps ?? entries.map((entry) => step(entry.step, { kind: "agent" })),
    });

  it("attributes model and tokens to each agent step and keeps reported costs separate", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [turn({ inputTokens: 1000, outputTokens: 200, costUsd: 0.0123 })],
        },
        {
          step: "build",
          model: "claude-sonnet-4-5",
          turns: [turn({ inputTokens: 2000, outputTokens: 500, costUsd: 0.0456 })],
        },
      ]),
      steps: [
        step("research", { kind: "agent", threadId: "shared-thread" }),
        step("build", { kind: "agent", threadId: "shared-thread" }),
      ],
    });

    expect(view.agents[0]?.usage).toMatchObject({
      step: "research",
      model: "gpt-5",
      amount: {
        tokens: 1200,
        costUsd: null,
        reportedCostUsd: 0.0123,
        partial: false,
        estimated: false,
        unpriced: true,
      },
    });
    expect(view.agents[1]?.usage).toMatchObject({
      step: "build",
      model: "claude-sonnet-4-5",
      amount: {
        tokens: 2500,
        costUsd: null,
        reportedCostUsd: 0.0456,
        partial: false,
        estimated: false,
        unpriced: true,
      },
    });
    expect(view.summary.usage).toMatchObject({
      tokens: 3700,
      costUsd: null,
      partial: false,
      estimated: false,
      reportedPartial: false,
      unpriced: true,
      reportedAgents: 2,
      totalAgents: 2,
      issues: [
        { step: "research", reason: "unpriced" },
        { step: "build", reason: "unpriced" },
      ],
    });
    expect(view.summary.usage.reportedCostUsd).toBeCloseTo(0.0579, 12);
    expect(view.summary.usage.models).toEqual([
      {
        model: "gpt-5",
        amount: expect.objectContaining({ tokens: 1200, costUsd: null }),
        steps: [
          expect.objectContaining({
            step: "research",
            model: "gpt-5",
            amount: expect.objectContaining({ tokens: 1200, reportedCostUsd: 0.0123 }),
          }),
        ],
      },
      {
        model: "claude-sonnet-4-5",
        amount: expect.objectContaining({ tokens: 2500, costUsd: null }),
        steps: [
          expect.objectContaining({
            step: "build",
            model: "claude-sonnet-4-5",
            amount: expect.objectContaining({ tokens: 2500, reportedCostUsd: 0.0456 }),
          }),
        ],
      },
    ]);
  });

  it("reports missing totals as unknown and marks partial runs", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [turn({ inputTokens: 1000, outputTokens: 200 })],
        },
      ]),
      steps: [
        step("research", { kind: "agent", threadId: "shared-thread" }),
        step("build", { kind: "agent", threadId: "shared-thread" }),
      ],
    });

    expect(view.agents[0]?.usage?.amount).toMatchObject({
      tokens: 1200,
      costUsd: null,
      reportedCostUsd: null,
      partial: false,
      unpriced: true,
    });
    expect(view.agents[1]?.usage).toBeNull();
    expect(view.summary.usage).toMatchObject({
      tokens: 1200,
      costUsd: null,
      reportedCostUsd: null,
      partial: true,
      estimated: false,
      reportedAgents: 1,
      totalAgents: 2,
      issues: [
        { step: "research", reason: "unpriced" },
        { step: "build", reason: "missing" },
      ],
    });

    const unavailable = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [turn({ usageStatus: "unavailable" })],
        },
      ]),
      steps: [step("research", { kind: "agent" })],
    });
    expect(unavailable.agents[0]?.usage?.amount).toMatchObject({
      tokens: null,
      costUsd: null,
      partial: true,
      estimated: false,
      unpriced: false,
    });
    expect(unavailable.summary.usage).toMatchObject({
      tokens: null,
      costUsd: null,
      partial: true,
      reportedAgents: 0,
      totalAgents: 1,
      issues: [{ step: "research", reason: "missing" }],
    });
    expect(unavailable.summary.usage.models.map((model) => model.model)).toEqual(["gpt-5"]);
  });

  it("prices turns with existing usage price overrides and marks them estimated", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      settings: {
        usagePriceOverrides: {
          "gpt-5": rates(1, 2),
        },
      },
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [turn({ inputTokens: 1_000_000, outputTokens: 500_000 })],
        },
      ]),
      steps: [step("research", { kind: "agent" })],
    });

    expect(view.agents[0]?.usage?.amount).toMatchObject({
      tokens: 1_500_000,
      costUsd: 2,
      reportedCostUsd: null,
      partial: false,
      estimated: true,
      unpriced: false,
    });
    expect(view.summary.usage).toMatchObject({
      tokens: 1_500_000,
      costUsd: 2,
      estimated: true,
      unpriced: false,
      partial: false,
      reportedAgents: 1,
      totalAgents: 1,
      issues: [],
    });
  });

  it("keeps reported and estimated costs separate, reprices overrides and flags mixed pricing", () => {
    const view = usageView(
      [
        usage("write", "gpt-5", { inputTokens: 1000, outputTokens: 200, costUsd: 0.0123 }),
        usage("review", "claude-sonnet-4-5", { inputTokens: 2000, outputTokens: 1000 }),
      ],
      { settings: { usagePriceOverrides: { "claude-sonnet-4-5": rates(1, 2) } } },
    );

    expect(view.agents.map((agent) => agent.usage)).toMatchObject([
      {
        step: "write",
        model: "gpt-5",
        amount: { tokens: 1200, costUsd: null, reportedCostUsd: 0.0123, unpriced: true },
      },
      {
        step: "review",
        model: "claude-sonnet-4-5",
        amount: { tokens: 3000, costUsd: 0.004, reportedCostUsd: null, estimated: true },
      },
    ]);
    expect(view.summary.usage).toMatchObject({
      tokens: 4200,
      costUsd: 0.004,
      reportedCostUsd: 0.0123,
      partial: true,
      estimated: true,
      unpriced: true,
      reportedPartial: true,
      reportedAgents: 2,
      totalAgents: 2,
      issues: [{ step: "write", reason: "unpriced" }],
    });
    expect(
      view.summary.usage.models.map((model) => [
        model.model,
        model.amount.tokens,
        model.amount.costUsd,
        model.amount.reportedCostUsd,
      ]),
    ).toEqual([
      ["gpt-5", 1200, null, 0.0123],
      ["claude-sonnet-4-5", 3000, 0.004, null],
    ]);

    const scopeUsage = usage("scope", "unpriced-model", {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      costUsd: 0.42,
    });
    const unpriced = usageView([scopeUsage]);
    expect(unpriced.summary.usage).toMatchObject({
      tokens: 1_500_000,
      costUsd: null,
      reportedCostUsd: 0.42,
      partial: false,
      estimated: false,
      unpriced: true,
      reportedAgents: 1,
      totalAgents: 1,
      issues: [{ step: "scope", reason: "unpriced" }],
    });
    const priced = usageView([scopeUsage], {
      settings: { usagePriceOverrides: { "unpriced-model": rates(1, 2) } },
    });
    expect(priced.summary.usage).toMatchObject({
      tokens: 1_500_000,
      costUsd: 2,
      reportedCostUsd: 0.42,
      partial: false,
      estimated: true,
      unpriced: false,
      reportedAgents: 1,
      totalAgents: 1,
      issues: [],
    });
  });

  it("splits a step by actual reported model, combines duplicates and ignores local or stale rows", () => {
    const view = usageView(
      [
        usage(
          "research",
          "configured-model",
          { models: ["actual-a"], inputTokens: 1000, outputTokens: 400, costUsd: 0.1 },
          { models: ["actual-b"], inputTokens: 200, outputTokens: 50 },
          { models: ["actual-a"], inputTokens: 9999, outputTokens: 9999, localCommand: true },
          { models: ["actual-a", "actual-c"], inputTokens: 300, outputTokens: 100 },
        ),
        usage("build", "gpt-5", {
          models: ["gpt-5"],
          inputTokens: 100,
          outputTokens: 20,
          costUsd: 0.02,
        }),
        usage("build", "gpt-5", { models: ["gpt-5"], inputTokens: 50, outputTokens: 10 }),
        usage("ghost", "actual-a", { inputTokens: 5000, outputTokens: 5000 }),
        usage("deploy", "actual-a", { inputTokens: 7000, outputTokens: 7000 }),
        usage(" ", "actual-a", { inputTokens: 8000, outputTokens: 8000 }),
      ],
      {
        settings: {
          usagePriceOverrides: {
            "actual-a": rates(1, 2),
            "actual-b": rates(10, 20),
            "configured-model": rates(100, 100),
            "gpt-5": rates(4, 8),
          },
        },
        steps: [
          step("research", { kind: "agent" }),
          step("build", { kind: "agent" }),
          step("build", { kind: "agent" }),
          step("verify", { kind: "agent", status: "running", endedAt: null }),
          step("deploy", { kind: "queue" }),
        ],
      },
    );

    const research = view.agents[0]?.usage;
    expect(research).toMatchObject({ step: "research", model: null });
    expect(research?.amount).toMatchObject({
      tokens: 2050,
      reportedCostUsd: 0.1,
      partial: true,
      estimated: true,
      unpriced: true,
    });
    expect(research?.amount.costUsd).toBeCloseTo(0.0048, 12);
    const build = view.agents[1]?.usage;
    expect(build).toMatchObject({ step: "build", model: "gpt-5" });
    expect(build?.amount).toMatchObject({
      tokens: 180,
      reportedCostUsd: 0.02,
      partial: false,
      estimated: true,
      unpriced: false,
    });
    expect(build?.amount.costUsd).toBeCloseTo(0.00084, 12);
    expect(view.steps[3]?.usage).toBeNull();
    expect(view.steps[4]?.usage).toBeNull();

    const summary = view.summary.usage;
    expect(summary).toMatchObject({
      tokens: 2230,
      partial: true,
      estimated: true,
      unpriced: true,
      reportedPartial: true,
      reportedAgents: 2,
      totalAgents: 3,
      issues: [
        { step: "research", reason: "unpriced" },
        { step: "verify", reason: "running" },
      ],
    });
    expect(summary.reportedCostUsd).toBeCloseTo(0.12, 12);
    expect(summary.costUsd).toBeCloseTo(0.00564, 12);
    expect(
      summary.models.map((model) => [
        model.model,
        model.amount.tokens,
        model.steps.map((row) => row.step),
      ]),
    ).toEqual([
      ["actual-a", 1400, ["research"]],
      ["actual-b", 250, ["research"]],
      [null, 400, ["research"]],
      ["gpt-5", 180, ["build"]],
    ]);
    const modelCosts = summary.models.map((model) => model.amount.costUsd);
    expect(modelCosts[0]).toBeCloseTo(0.0018, 12);
    expect(modelCosts[1]).toBeCloseTo(0.003, 12);
    expect(modelCosts[2]).toBeNull();
    expect(modelCosts[3]).toBeCloseTo(0.00084, 12);
  });

  it("names missing, partial, failed, running and unpriced issues once per agent step", () => {
    const view = usageView(
      [
        usage("zero", "zero-model", { inputTokens: 0, outputTokens: 0 }),
        usage("exact", "exact-model", { inputTokens: 1000, outputTokens: 200, costUsd: 0.0123 }),
        usage("partial", "partial-model", {
          usageStatus: "partial",
          inputTokens: 100,
          outputTokens: 20,
        }),
        usage("unpriced", "unpriced-model", {
          inputTokens: 1000,
          outputTokens: 200,
          costUsd: 0.03,
        }),
        usage("failed-complete", "failed-model", { inputTokens: 1000, outputTokens: 200 }),
        usage("running", "running-model", { inputTokens: 1000, outputTokens: 200 }),
      ],
      {
        settings: {
          usagePriceOverrides: {
            "zero-model": rates(1, 2),
            "exact-model": rates(1, 2),
            "partial-model": rates(1, 2),
            "failed-model": rates(1, 2),
            "running-model": rates(1, 2),
          },
        },
        steps: [
          step("zero", { kind: "agent" }),
          step("exact", { kind: "agent" }),
          step("partial", { kind: "agent" }),
          step("missing", { kind: "agent" }),
          step("unpriced", { kind: "agent" }),
          step("failed", { kind: "agent", status: "failed" }),
          step("failed-complete", { kind: "agent", status: "failed" }),
          step("running", { kind: "agent", status: "running", endedAt: null }),
          step("deploy", { kind: "queue" }),
        ],
      },
    );
    const byName = new Map(view.agents.map((agent) => [agent.step.name, agent.usage]));
    expect(byName.get("zero")?.amount).toMatchObject({
      tokens: 0,
      costUsd: 0,
      partial: false,
      estimated: true,
      unpriced: false,
    });
    expect(byName.get("missing")).toBeNull();
    expect(byName.get("failed")).toBeNull();
    expect(byName.get("failed-complete")?.amount).toMatchObject({ tokens: 1200, costUsd: 0.0014 });
    expect(byName.get("unpriced")?.amount).toMatchObject({
      tokens: 1200,
      costUsd: null,
      reportedCostUsd: 0.03,
      unpriced: true,
    });
    const summary = view.summary.usage;
    expect(summary).toMatchObject({
      tokens: 4920,
      partial: true,
      estimated: true,
      unpriced: true,
      reportedPartial: true,
      reportedAgents: 6,
      totalAgents: 8,
      issues: [
        { step: "partial", reason: "partial" },
        { step: "missing", reason: "missing" },
        { step: "unpriced", reason: "unpriced" },
        { step: "failed", reason: "failed" },
        { step: "running", reason: "running" },
      ],
    });
    expect(summary.reportedCostUsd).toBeCloseTo(0.0423, 12);
    expect(summary.costUsd).toBeCloseTo(0.00434, 12);
    expect(summary.models.map((model) => model.model)).toEqual([
      "zero-model",
      "exact-model",
      "partial-model",
      "unpriced-model",
      "failed-model",
      "running-model",
    ]);
  });

  it("marks only incomplete failed or running steps cancelled in a cancelled run", () => {
    const view = usageView(
      [
        usage("complete", "complete-model", { inputTokens: 1000, outputTokens: 200, costUsd: 0.1 }),
        usage("unpriced", "unpriced-model", { inputTokens: 1000, outputTokens: 200, costUsd: 0.2 }),
        usage("partial", "partial-model", {
          usageStatus: "partial",
          inputTokens: 100,
          outputTokens: 10,
        }),
        usage("failed-complete", "complete-model", {
          inputTokens: 1000,
          outputTokens: 200,
          costUsd: 0.05,
        }),
        usage("running-complete", "complete-model", {
          inputTokens: 1000,
          outputTokens: 200,
          costUsd: 0.01,
        }),
      ],
      {
        run: run({ status: "cancelled", endedAt: at(2) }),
        settings: {
          usagePriceOverrides: { "complete-model": rates(1, 2), "partial-model": rates(1, 2) },
        },
        steps: [
          step("complete", { kind: "agent" }),
          step("unpriced", { kind: "agent" }),
          step("partial", { kind: "agent" }),
          step("missing", { kind: "agent" }),
          step("failed", { kind: "agent", status: "failed" }),
          step("failed-complete", { kind: "agent", status: "failed" }),
          step("running", { kind: "agent", status: "running", endedAt: null }),
          step("running-complete", { kind: "agent", status: "running", endedAt: null }),
          step("deploy", { kind: "queue" }),
        ],
      },
    );

    expect(view.summary.usage).toMatchObject({
      tokens: 4910,
      partial: true,
      estimated: true,
      unpriced: true,
      reportedPartial: true,
      reportedAgents: 5,
      totalAgents: 8,
      issues: [
        { step: "unpriced", reason: "unpriced" },
        { step: "partial", reason: "partial" },
        { step: "missing", reason: "missing" },
        { step: "failed", reason: "cancelled" },
        { step: "running", reason: "cancelled" },
        { step: "running-complete", reason: "running" },
      ],
    });
    expect(view.summary.usage.reportedCostUsd).toBeCloseTo(0.36, 12);
    expect(view.summary.usage.costUsd).toBeCloseTo(0.00432, 12);
  });

  it("aggregates a real scaled sample with cache reads and exact per-model costs", () => {
    const view = usageView(
      [
        usage("check-references", "deepseek-v4-flash", {
          inputTokens: 9_269_664,
          cachedInputTokens: 8_968_448,
          outputTokens: 60_326,
          costUsd: 0.216566688,
        }),
        usage("prepare", "deepseek-v4-flash", {
          inputTokens: 190_725,
          cachedInputTokens: 177_984,
          outputTokens: 8_139,
          costUsd: 0.014657004,
        }),
        usage("scope", "gpt-6.3-astra", {
          inputTokens: 1_292_421,
          cachedInputTokens: 1_206_388,
          outputTokens: 5_481,
        }),
      ],
      {
        run: run({ status: "completed", endedAt: at(12) }),
        settings: {
          usagePriceOverrides: {
            "deepseek-v4-flash": rates(0.15, 0.6, 0.003),
            "gpt-6.3-astra": rates(8, 40, 0.4),
          },
        },
      },
    );

    expect(view.agents.map((agent) => agent.usage?.amount)).toMatchObject([
      {
        tokens: 9_329_990,
        reportedCostUsd: 0.216566688,
        partial: false,
        estimated: true,
        unpriced: false,
      },
      {
        tokens: 198_864,
        reportedCostUsd: 0.014657004,
        partial: false,
        estimated: true,
        unpriced: false,
      },
      {
        tokens: 1_297_902,
        reportedCostUsd: null,
        partial: false,
        estimated: true,
        unpriced: false,
      },
    ]);
    expect(view.agents[0]?.usage?.amount.costUsd).toBeCloseTo(0.108283344, 12);
    expect(view.agents[1]?.usage?.amount.costUsd).toBeCloseTo(0.007328502, 12);
    expect(view.agents[2]?.usage?.amount.costUsd).toBeCloseTo(1.3900592, 12);

    const summary = view.summary.usage;
    expect(summary).toMatchObject({
      tokens: 10_826_756,
      partial: false,
      estimated: true,
      unpriced: false,
      reportedPartial: true,
      reportedAgents: 3,
      totalAgents: 3,
      issues: [],
    });
    expect(summary.costUsd).toBeCloseTo(1.505671046, 10);
    expect(summary.reportedCostUsd).toBeCloseTo(0.231223692, 12);
    expect(summary.cacheReadPercent).toBeCloseTo(96.2801351460688, 8);
    expect(
      summary.models.map((model) => [
        model.model,
        model.amount.tokens,
        model.steps.map((row) => row.step),
      ]),
    ).toEqual([
      ["deepseek-v4-flash", 9_528_854, ["check-references", "prepare"]],
      ["gpt-6.3-astra", 1_297_902, ["scope"]],
    ]);
    expect(summary.models[0]?.amount.costUsd).toBeCloseTo(0.115611846, 10);
    expect(summary.models[0]?.amount.reportedCostUsd).toBeCloseTo(0.231223692, 12);
    expect(summary.models[1]?.amount.costUsd).toBeCloseTo(1.3900592, 10);
    expect(summary.models[1]?.amount.reportedCostUsd).toBeNull();
  });
});

describe("workflow run timing", () => {
  it("measures a live run to now and leaves terminal runs without an end unknown", () => {
    const now = Date.parse(at(5));
    expect(workflowRunElapsedMs(run(), now)).toBe(300_000);
    expect(workflowRunElapsedMs(run({ status: "waiting" }), now)).toBe(300_000);
    expect(workflowRunElapsedMs(run({ status: "completed", endedAt: at(4) }), now)).toBe(240_000);
    expect(workflowRunElapsedMs(run({ status: "completed", endedAt: null }), now)).toBeNull();
    expect(workflowRunElapsedMs(run({ startedAt: "bad" }), now)).toBeNull();
  });
});

describe("workflow thread operation", () => {
  it("reports file changes with every changed path", () => {
    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            item: {
              type: "file_change",
              fileName: "src/app.ts",
              operation: "edit",
              changes: [
                { operation: "edit", path: "src/app.ts" },
                { operation: "create", path: "src/new.ts" },
              ],
            },
          },
        ]),
      ),
    ).toEqual({
      action: "editing",
      target: "src/app.ts",
      files: ["src/app.ts", "src/new.ts"],
      itemId: "item-0",
      running: true,
    });
  });

  it("reports tools, searches and commands from their own real fields", () => {
    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            item: {
              type: "dynamic_tool",
              toolName: "edit_file",
              input: {
                files: ["src/a.ts"],
                nested: { file_path: "src/b.ts" },
              },
            },
          },
        ]),
      ),
    ).toEqual({
      action: "editing",
      target: "src/a.ts",
      files: ["src/a.ts", "src/b.ts"],
      itemId: "item-0",
      running: true,
    });

    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            item: {
              type: "file_search",
              pattern: "TODO",
              results: [{ fileName: "src/a.ts" }, { fileName: "src/b.ts" }],
            },
          },
        ]),
      ),
    ).toMatchObject({
      action: "searching",
      target: "TODO",
      files: ["src/a.ts", "src/b.ts"],
    });

    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            item: {
              type: "command_execution",
              description: "run tests",
              input: "pnpm test",
            },
          },
        ]),
      ),
    ).toMatchObject({ action: "running", target: "run tests", files: [] });
  });

  it("uses the latest local active operation and ignores inherited or completed rows", () => {
    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            visibility: "inherited",
            sourceThreadId: "parent-thread",
            item: { type: "file_change", fileName: "parent.ts", status: "running" },
          },
          {
            item: { type: "file_change", fileName: "old.ts", status: "completed" },
          },
          {
            item: { id: "thinking", type: "reasoning", streaming: true, status: "completed" },
          },
        ]),
      ),
    ).toEqual({
      action: "thinking",
      target: null,
      files: [],
      itemId: "thinking",
      running: true,
    });

    expect(
      deriveWorkflowThreadOperation(
        projection([
          {
            item: { type: "file_change", fileName: "done.ts", status: "completed" },
          },
        ]),
      ),
    ).toBeNull();
    expect(deriveWorkflowThreadOperation(null)).toBeNull();
  });
});
