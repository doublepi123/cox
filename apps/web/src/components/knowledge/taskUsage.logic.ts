import {
  summarizeRunUsage,
  sumUsageAmounts,
  type ThreadUsageAmount,
  type ThreadUsagePrices,
} from "@t3tools/client-runtime/state/thread-usage";
import {
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type TaskExecution,
  type WorkflowStep,
} from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";

export type TaskUsageExecution = {
  readonly threadId: ThreadId;
  readonly messageId: string;
};

export function taskWorkflowTurns(
  steps: readonly Pick<WorkflowStep, "threadId" | "messageId" | "environmentId" | "startedAt">[],
  environmentId: string,
  available: ReadonlySet<string>,
  assigned: readonly TaskUsageExecution[],
): TaskExecution[] {
  const counted = new Set(assigned.map(taskUsageExecutionKey));
  const result: TaskExecution[] = [];
  for (const step of steps) {
    if (
      !step.threadId ||
      !step.messageId ||
      (step.environmentId && step.environmentId !== environmentId) ||
      !available.has(step.threadId)
    )
      continue;
    const turn = {
      threadId: ThreadId.make(step.threadId),
      messageId: step.messageId,
      at: step.startedAt,
    };
    const key = taskUsageExecutionKey(turn);
    if (counted.has(key)) continue;
    counted.add(key);
    result.push(turn);
  }
  return result;
}

export type TaskUsageRunStage = "initial" | "steering_restart" | "retry" | "provider_recovery";

export type TaskUsageLoadStatus = "idle" | "loaded" | "loading" | "unavailable" | "deleted";

export interface TaskUsageRunRow {
  readonly key: string;
  readonly execution: TaskUsageExecution;
  readonly runId: string;
  readonly ordinal: number;
  readonly model: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly retries: number;
  readonly attemptStages: readonly TaskUsageRunStage[];
  readonly total: ThreadUsageAmount;
  readonly main: ThreadUsageAmount;
  readonly subagents: ThreadUsageAmount;
  readonly partial: boolean;
  readonly reportedCostUsd: number | null;
  readonly unpriced: boolean;
  readonly models: readonly string[];
}

export interface TaskUsageModelRow {
  readonly model: string;
  readonly amount: ThreadUsageAmount;
  readonly partial: boolean;
}

export interface TaskUsageStageRow {
  readonly stage: TaskUsageRunStage;
  readonly amount: ThreadUsageAmount;
  readonly runs: number;
}

export interface TaskUsageThreadLoad {
  readonly projection: Pick<
    ThreadStructure,
    "thread" | "runs" | "attempts" | "providerTurns" | "subagents"
  >;
}

export interface TaskUsageBreakdown {
  readonly rows: readonly TaskUsageRunRow[];
  readonly total: ThreadUsageAmount;
  readonly reportedCostUsd: number | null;
  readonly estimatedCostUsd: number | null;
  readonly unpricedRuns: number;
  readonly partialRuns: number;
  readonly unavailableRows: readonly TaskUsageExecution[];
  readonly models: readonly TaskUsageModelRow[];
  readonly stages: readonly TaskUsageStageRow[];
  readonly separatelyCountedChildren: ReadonlySet<string>;
}

const EMPTY_AMOUNT: ThreadUsageAmount = {
  tokens: null,
  costUsd: null,
  estimated: false,
  partial: false,
};

const RETRY_STAGES: ReadonlySet<TaskUsageRunStage> = new Set(["retry", "provider_recovery"]);

export function taskUsageExecutionKey(execution: TaskUsageExecution): string {
  return `${execution.threadId}\u0000${execution.messageId}`;
}

export function dedupeTaskUsageExecutions(
  executions: readonly TaskUsageExecution[],
): readonly TaskUsageExecution[] {
  const seen = new Set<string>();
  const rows: TaskUsageExecution[] = [];
  for (const execution of executions) {
    const key = taskUsageExecutionKey(execution);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(execution);
  }
  return rows;
}

function attemptStages(
  attempts: ReadonlyArray<OrchestrationV2ThreadProjection["attempts"][number]>,
  runId: string,
): readonly TaskUsageRunStage[] {
  return attempts
    .filter((attempt) => attempt.runId === runId)
    .sort((left, right) => left.attemptOrdinal - right.attemptOrdinal)
    .map((attempt) => attempt.reason);
}

function turnModel(
  turn: OrchestrationV2ThreadProjection["providerTurns"][number],
): readonly string[] {
  const usage = turn.turnTokenUsage;
  return usage?.models?.length ? usage.models : turn.model ? [turn.model] : [];
}

export function buildTaskUsageBreakdown(
  threads: ReadonlyMap<string, TaskUsageThreadLoad>,
  executions: readonly TaskUsageExecution[],
  settings: ThreadUsagePrices | null,
): TaskUsageBreakdown {
  const separatelyCountedChildren = new Set<string>(
    dedupeTaskUsageExecutions(executions).map((execution) => execution.threadId),
  );
  const rows: TaskUsageRunRow[] = [];
  const unavailableRows: TaskUsageExecution[] = [];
  const modelTotals = new Map<string, ThreadUsageAmount[]>();
  const stageTotals = new Map<TaskUsageRunStage, ThreadUsageAmount[]>();
  const stageRunCounts = new Map<TaskUsageRunStage, number>();
  let unpricedRuns = 0;
  let partialRuns = 0;
  let reportedCostUsd: number | null = null;
  let estimatedCostUsd: number | null = null;

  for (const execution of dedupeTaskUsageExecutions(executions)) {
    const load = threads.get(execution.threadId);
    const projection = load?.projection ?? null;
    const matchedRuns = (projection?.runs ?? []).filter(
      (run) => run.userMessageId === execution.messageId,
    );
    if (!matchedRuns.length) {
      unavailableRows.push(execution);
      continue;
    }
    if (!projection) continue;
    const runAttempts = projection.attempts ?? [];
    const runTurns = [
      ...new Map(projection.providerTurns.map((turn) => [turn.id, turn])).values(),
    ].filter((turn) => !turn.promptDropped && !turn.turnTokenUsage?.localCommand);
    const runSubagents = (projection.subagents ?? []).map((agent) => ({
      ...agent,
      runId: agent.runId ?? null,
    }));
    for (const run of matchedRuns) {
      const summary = summarizeRunUsage(
        {
          runs: projection.runs,
          attempts: runAttempts,
          providerTurns: runTurns,
          subagents: runSubagents,
        },
        run.id,
        settings,
        separatelyCountedChildren,
      );
      const stages = attemptStages(runAttempts, run.id);
      const retries = stages.filter((stage) => RETRY_STAGES.has(stage)).length;
      const attemptIds = new Set(
        runAttempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
      );
      const models = [
        ...new Set(
          runTurns
            .filter((turn) => turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId))
            .flatMap(turnModel),
        ),
      ].sort();
      const row: TaskUsageRunRow = {
        key: `${taskUsageExecutionKey(execution)}\u0000${run.id}`,
        execution,
        runId: run.id,
        ordinal: run.ordinal,
        model: models.length ? models.join(" / ") : run.modelSelection.model,
        status: run.status,
        attemptCount: stages.length,
        retries,
        attemptStages: stages,
        total: summary.total,
        main: summary.main,
        subagents: summary.subagents,
        partial: summary.total.partial,
        reportedCostUsd: sumUsageAmounts(
          summary.charges.filter((c) => !c.amount.estimated).map((c) => c.amount),
        ).costUsd,
        unpriced: summary.charges.some(
          ({ amount }) => amount.tokens !== null && amount.tokens > 0 && amount.costUsd === null,
        ),
        models,
      };
      rows.push(row);
      if (row.unpriced) unpricedRuns += 1;
      if (row.partial) partialRuns += 1;
      if (row.reportedCostUsd !== null) {
        reportedCostUsd = (reportedCostUsd ?? 0) + row.reportedCostUsd;
      }
      for (const { model, amount } of summary.charges) {
        if (amount.costUsd !== null && amount.estimated)
          estimatedCostUsd = (estimatedCostUsd ?? 0) + amount.costUsd;
        const current = modelTotals.get(model) ?? [];
        current.push(amount);
        modelTotals.set(model, current);
      }
      const stageRows = new Map<TaskUsageRunStage, ThreadUsageAmount[]>();
      for (const { attemptId, amount } of summary.charges) {
        if (attemptId === null) continue;
        const attempt = runAttempts.find((entry) => entry.id === attemptId);
        if (!attempt) continue;
        const list = stageRows.get(attempt.reason) ?? [];
        list.push(amount);
        stageRows.set(attempt.reason, list);
      }
      for (const [stage, amounts] of stageRows) {
        const combined = sumUsageAmounts(amounts);
        const totals = stageTotals.get(stage) ?? [];
        totals.push(combined);
        stageTotals.set(stage, totals);
        stageRunCounts.set(stage, (stageRunCounts.get(stage) ?? 0) + 1);
      }
    }
  }

  const rowsTotal = rows.length ? rows.map((row) => row.total) : [];
  const total = rowsTotal.length ? sumUsageAmounts(rowsTotal) : EMPTY_AMOUNT;
  const modelRows: TaskUsageModelRow[] = [...modelTotals.entries()]
    .map(([model, amounts]) => {
      const amount = sumUsageAmounts(amounts);
      return { model, amount, partial: amount.partial };
    })
    .sort((left, right) => (right.amount.tokens ?? 0) - (left.amount.tokens ?? 0));
  const stageRows: TaskUsageStageRow[] = [...stageTotals.entries()]
    .map(([stage, amounts]) => ({
      stage,
      amount: sumUsageAmounts(amounts),
      runs: stageRunCounts.get(stage) ?? 0,
    }))
    .sort((left, right) => stageOrder(left.stage) - stageOrder(right.stage));

  return {
    rows,
    total: unavailableRows.length ? { ...total, partial: true } : total,
    reportedCostUsd,
    estimatedCostUsd,
    unpricedRuns,
    partialRuns,
    unavailableRows,
    models: modelRows,
    stages: stageRows,
    separatelyCountedChildren,
  };
}

const STAGE_ORDER: readonly TaskUsageRunStage[] = [
  "initial",
  "steering_restart",
  "retry",
  "provider_recovery",
];

function stageOrder(stage: TaskUsageRunStage): number {
  const index = STAGE_ORDER.indexOf(stage);
  return index === -1 ? STAGE_ORDER.length : index;
}

export function taskUsageCoverage(breakdown: TaskUsageBreakdown): {
  readonly total: number;
  readonly reported: number;
  readonly unavailable: number;
  readonly percent: number | null;
} {
  const total = breakdown.rows.length + breakdown.unavailableRows.length;
  const reported = breakdown.rows.filter((row) => row.total.tokens !== null).length;
  const unavailable = breakdown.unavailableRows.length;
  const percent = total === 0 ? null : Math.round((reported / total) * 100);
  return { total, reported, unavailable, percent };
}

export function taskUsageBudgetState(
  budget: number | null,
  tokens: number | null,
): { readonly level: "none" | "ok" | "near" | "over"; readonly percent: number | null } {
  if (budget === null || budget <= 0) return { level: "none", percent: null };
  if (tokens === null) return { level: "ok", percent: null };
  const percent = (tokens / budget) * 100;
  return {
    level: percent >= 100 ? "over" : percent >= 80 ? "near" : "ok",
    percent,
  };
}

export function taskUsageStageRetryCount(stages: readonly TaskUsageRunStage[]): number {
  return stages.filter((stage) => RETRY_STAGES.has(stage)).length;
}
