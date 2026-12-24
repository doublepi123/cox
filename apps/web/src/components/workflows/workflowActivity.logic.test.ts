import type {
  OrchestrationV2ThreadProjection,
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
      running: 2,
      queued: 1,
      attempts: 6,
      elapsedMs: 180_000,
    });
    expect(ship.activeStep?.step.name).toBe("deploy");
    expect(ship.steps.map((item) => item.step.name)).toEqual(["build", "deploy", "verify"]);
    expect(ship.steps[0]?.thread).toEqual({ threadId: "thread-build", environmentId: "worker" });
    expect(ship.steps[1]).toMatchObject({ queued: true, queueAhead: 3, elapsedMs: 180_000 });
    expect(ship.steps[2]).toMatchObject({ failed: true, elapsedMs: 60_000, attempts: 3 });

    expect(view.phases[2]).toMatchObject({ total: 0, elapsedMs: null, activeStep: null });
    expect(view.phases[3]?.steps.map((item) => item.step.name)).toEqual(["cleanup"]);
    expect(view.unphased).toEqual([]);
    expect(view.agents.map((item) => item.step.name)).toEqual(["research", "build", "verify"]);
    expect(view.runningAgents.map((item) => item.step.name)).toEqual(["build"]);
    expect(view.summary).toEqual({
      total: 5,
      completed: 2,
      failed: 1,
      running: 2,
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
});

describe("workflow agent usage", () => {
  const usageInspection = (
    agentUsage: NonNullable<WorkflowInspection["agentUsage"]>,
  ): WorkflowInspection => ({
    origin: "workflow",
    logs: [],
    agentUsage,
  });

  it("attributes model, tokens and cost to each agent step and totals the run", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 1000,
              outputTokens: 200,
              costUsd: 0.0123,
              hasSubagents: false,
            },
          ],
        },
        {
          step: "build",
          model: "claude-sonnet-4-5",
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 2000,
              outputTokens: 500,
              costUsd: 0.0456,
              hasSubagents: false,
            },
          ],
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
      amount: { tokens: 1200, costUsd: 0.0123, partial: false, estimated: false },
    });
    expect(view.agents[1]?.usage).toMatchObject({
      step: "build",
      model: "claude-sonnet-4-5",
      amount: { tokens: 2500, costUsd: 0.0456, partial: false, estimated: false },
    });
    expect(view.summary.usage).toEqual({
      tokens: 3700,
      costUsd: 0.0123 + 0.0456,
      partial: false,
      estimated: false,
      models: ["gpt-5", "claude-sonnet-4-5"],
      reportedAgents: 2,
      totalAgents: 2,
    });
  });

  it("reports missing totals as unknown and marks partial runs", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 1000,
              outputTokens: 200,
              hasSubagents: false,
            },
          ],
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
      partial: false,
    });
    expect(view.agents[1]?.usage).toBeNull();
    expect(view.summary.usage).toMatchObject({
      tokens: 1200,
      costUsd: null,
      partial: true,
      reportedAgents: 1,
      totalAgents: 2,
    });

    const unavailable = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "unavailable",
              hasSubagents: false,
            },
          ],
        },
      ]),
      steps: [step("research", { kind: "agent" })],
    });
    expect(unavailable.agents[0]?.usage?.amount).toEqual({
      tokens: null,
      costUsd: null,
      partial: true,
      estimated: false,
    });
    expect(unavailable.summary.usage).toMatchObject({
      tokens: null,
      costUsd: null,
      partial: true,
      reportedAgents: 0,
      totalAgents: 1,
    });
  });

  it("prices turns with existing usage price overrides and marks them estimated", () => {
    const view = deriveWorkflowActivity({
      run: run(),
      nowMs: Date.parse(at(5)),
      settings: {
        usagePriceOverrides: {
          "gpt-5": {
            inputCostPerMillionTokens: 1,
            outputCostPerMillionTokens: 2,
          },
        },
      },
      inspection: usageInspection([
        {
          step: "research",
          model: "gpt-5",
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 1_000_000,
              outputTokens: 500_000,
              hasSubagents: false,
            },
          ],
        },
      ]),
      steps: [step("research", { kind: "agent" })],
    });

    expect(view.agents[0]?.usage?.amount).toEqual({
      tokens: 1_500_000,
      costUsd: 2,
      partial: false,
      estimated: true,
    });
    expect(view.summary.usage).toMatchObject({
      tokens: 1_500_000,
      costUsd: 2,
      estimated: true,
    });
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
