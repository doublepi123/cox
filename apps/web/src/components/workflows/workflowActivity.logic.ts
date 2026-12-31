import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import {
  combineThreadUsageAmounts,
  summarizeTurnUsage,
  type ThreadUsagePrices,
  type TurnUsageSummary,
} from "@t3tools/client-runtime/state/thread-usage";
import type {
  TurnTokenUsage,
  WorkflowInspection,
  WorkflowRun,
  WorkflowStep,
} from "@t3tools/contracts";

import {
  countWorkflowExecution,
  workflowStepExecutionState,
  type WorkflowStepExecutionState,
} from "./workflowProgress.logic";

export interface WorkflowActivityThread {
  readonly threadId: string;
  readonly environmentId: string | null;
}

export interface WorkflowActivityStep {
  readonly key: string;
  readonly index: number;
  readonly phase: string | null;
  readonly step: WorkflowStep;
  readonly active: boolean;
  readonly execution: WorkflowStepExecutionState;
  readonly failed: boolean;
  readonly queued: boolean;
  readonly queueAhead: number | null;
  readonly attempts: number;
  readonly elapsedMs: number | null;
  readonly thread: WorkflowActivityThread | null;
  readonly usage: WorkflowActivityUsage | null;
}

export interface WorkflowActivityUsage {
  readonly step: string;
  readonly model: string | null;
  readonly amount: TurnUsageSummary;
}

export interface WorkflowActivityUsageSummary extends TurnUsageSummary {
  readonly models: ReadonlyArray<{
    readonly model: string | null;
    readonly amount: TurnUsageSummary;
    readonly steps: ReadonlyArray<WorkflowActivityUsage>;
  }>;
  readonly reportedAgents: number;
  readonly totalAgents: number;
  readonly issues: ReadonlyArray<{
    readonly step: string;
    readonly reason: "missing" | "partial" | "cancelled" | "failed" | "running" | "unpriced";
  }>;
}

export interface WorkflowActivityPhase {
  readonly name: string;
  readonly steps: ReadonlyArray<WorkflowActivityStep>;
  readonly total: number;
  readonly completed: number;
  readonly failed: number;
  readonly running: number;
  readonly queued: number;
  readonly approvals: number;
  readonly waiting: number;
  readonly attempts: number;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly elapsedMs: number | null;
  readonly activeStep: WorkflowActivityStep | null;
}

export interface WorkflowActivitySummary {
  readonly total: number;
  readonly completed: number;
  readonly failed: number;
  readonly running: number;
  readonly queued: number;
  readonly approvals: number;
  readonly waiting: number;
  readonly attempts: number;
  readonly elapsedMs: number | null;
  readonly usage: WorkflowActivityUsageSummary;
}

export interface WorkflowActivityView {
  readonly steps: ReadonlyArray<WorkflowActivityStep>;
  readonly phases: ReadonlyArray<WorkflowActivityPhase>;
  readonly unphased: ReadonlyArray<WorkflowActivityStep>;
  readonly agents: ReadonlyArray<WorkflowActivityStep>;
  readonly runningAgents: ReadonlyArray<WorkflowActivityStep>;
  readonly summary: WorkflowActivitySummary;
}

export type WorkflowOperationAction =
  | "editing"
  | "creating"
  | "deleting"
  | "moving"
  | "reading"
  | "writing"
  | "running"
  | "searching"
  | "thinking"
  | "responding"
  | "using"
  | "working"
  | "asking"
  | "approving"
  | "waiting";

export interface WorkflowThreadOperation {
  readonly action: WorkflowOperationAction;
  readonly target: string | null;
  readonly files: ReadonlyArray<string>;
  readonly itemId: string | null;
  readonly running: boolean;
}

const parseTime = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const elapsedMs = (start: number | null, end: number | null): number | null => {
  if (start === null || end === null || end < start) return null;
  return end - start;
};

const trimmed = (value: string | null | undefined): string | null => {
  const result = value?.trim() ?? "";
  return result === "" ? null : result;
};

export function workflowRunElapsedMs(run: WorkflowRun, nowMs: number): number | null {
  const start = parseTime(run.startedAt);
  if (start === null) return null;
  if (run.endedAt !== null) return elapsedMs(start, parseTime(run.endedAt));
  if (run.status !== "running" && run.status !== "waiting" && run.status !== "paused") return null;
  return Number.isFinite(nowMs) ? elapsedMs(start, nowMs) : null;
}

const stepElapsedMs = (
  step: WorkflowStep,
  runEndMs: number | null,
  nowMs: number,
): number | null => {
  const start = parseTime(step.startedAt);
  if (start === null) return null;
  if (step.endedAt !== null) return elapsedMs(start, parseTime(step.endedAt));
  if (step.status !== "running") return null;
  const end = runEndMs ?? nowMs;
  return Number.isFinite(end) ? elapsedMs(start, end) : null;
};

const phaseTimes = (
  steps: ReadonlyArray<WorkflowActivityStep>,
  runEndMs: number | null,
  nowMs: number,
): {
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly elapsedMs: number | null;
} => {
  if (steps.length === 0) return { startedAt: null, endedAt: null, elapsedMs: null };
  let start: number | null = null;
  let end: number | null = null;
  let allEnded = true;
  let anyRunning = false;
  for (const item of steps) {
    const itemStart = parseTime(item.step.startedAt);
    if (itemStart !== null && (start === null || itemStart < start)) start = itemStart;
    const itemEnd = parseTime(item.step.endedAt);
    if (itemEnd !== null && (end === null || itemEnd > end)) end = itemEnd;
    if (item.step.endedAt === null) allEnded = false;
    if (item.step.status === "running") anyRunning = true;
  }
  const resolvedEnd = allEnded ? end : anyRunning ? (runEndMs ?? nowMs) : null;
  return {
    startedAt: start === null ? null : new Date(start).toISOString(),
    endedAt: resolvedEnd === null ? null : new Date(resolvedEnd).toISOString(),
    elapsedMs: elapsedMs(start, resolvedEnd),
  };
};

const threadOf = (step: WorkflowStep): WorkflowActivityThread | null => {
  const threadId = trimmed(step.threadId);
  if (threadId === null) return null;
  return { threadId, environmentId: trimmed(step.environmentId) };
};

const queueAheadOf = (step: WorkflowStep): number | null => {
  if (step.kind !== "queue" || step.ahead === undefined || !Number.isFinite(step.ahead)) {
    return null;
  }
  return Math.max(0, Math.floor(step.ahead));
};

const phaseSummaries = (
  phaseNames: ReadonlyArray<string>,
  steps: ReadonlyArray<WorkflowActivityStep>,
  runEndMs: number | null,
  nowMs: number,
): ReadonlyArray<WorkflowActivityPhase> =>
  phaseNames.map((name) => {
    const members = steps.filter((item) => item.phase === name);
    const times = phaseTimes(members, runEndMs, nowMs);
    return {
      name,
      steps: members,
      total: members.length,
      completed: members.filter((item) => item.step.status === "completed").length,
      failed: members.filter((item) => item.failed).length,
      ...countWorkflowExecution(members.map((item) => item.execution)),
      attempts: members.reduce((total, item) => total + item.attempts, 0),
      startedAt: times.startedAt,
      endedAt: times.endedAt,
      elapsedMs: times.elapsedMs,
      activeStep: members.findLast((item) => item.execution === "running") ?? null,
    };
  });

type UsageIssueReason = "missing" | "partial" | "cancelled" | "failed" | "running" | "unpriced";

interface AgentStepUsage {
  readonly name: string;
  readonly step: WorkflowStep;
}

interface InspectionUsage {
  readonly settings: ThreadUsagePrices | null | undefined;
  readonly byStep: ReadonlyMap<string, ReadonlyArray<WorkflowActivityUsage>>;
}

const emptyUsage: ReadonlyMap<string, ReadonlyArray<WorkflowActivityUsage>> = new Map();
const inspectionUsage = new WeakMap<
  NonNullable<WorkflowInspection["agentUsage"]>,
  InspectionUsage
>();

const turnUsageModel = (turn: TurnTokenUsage, fallback: string | null): string | null => {
  const models = turn.models;
  if (models !== undefined && models.length > 0) {
    return models.length === 1 ? (models[0] ?? null) : null;
  }
  return fallback;
};

const aggregateInspectionUsage = (
  entries: WorkflowInspection["agentUsage"],
  settings: ThreadUsagePrices | null | undefined,
): ReadonlyMap<string, ReadonlyArray<WorkflowActivityUsage>> => {
  if (entries === undefined || entries.length === 0) return emptyUsage;
  const cached = inspectionUsage.get(entries);
  if (cached !== undefined && Object.is(cached.settings, settings)) return cached.byStep;
  const grouped = new Map<string, Map<string | null, TurnTokenUsage[]>>();
  for (const entry of entries) {
    const step = trimmed(entry.step);
    if (step === null) continue;
    const fallback = trimmed(entry.model);
    const turns = Array.isArray(entry.turns) ? entry.turns : [];
    for (const turn of turns) {
      if (turn.localCommand === true) continue;
      const model = turnUsageModel(turn, fallback);
      let groups = grouped.get(step);
      if (groups === undefined) {
        groups = new Map();
        grouped.set(step, groups);
      }
      const bucket = groups.get(model);
      if (bucket === undefined) groups.set(model, [turn]);
      else bucket.push(turn);
    }
  }
  const byStep = new Map<string, ReadonlyArray<WorkflowActivityUsage>>();
  for (const [step, groups] of grouped) {
    const rows: WorkflowActivityUsage[] = [];
    for (const [model, turns] of groups) {
      rows.push({ step, model, amount: summarizeTurnUsage(turns, model, settings) });
    }
    byStep.set(step, rows);
  }
  inspectionUsage.set(entries, { settings, byStep });
  return byStep;
};

const stepUsageIssue = (
  run: WorkflowRun,
  step: WorkflowStep,
  rows: ReadonlyArray<WorkflowActivityUsage>,
): UsageIssueReason | null => {
  const hasTokens = rows.some((row) => row.amount.tokens !== null);
  const tokenIncomplete =
    rows.length === 0 ||
    !hasTokens ||
    rows.some(
      (row) =>
        row.amount.tokens === null ||
        row.amount.uncachedInputTokens === null ||
        row.amount.outputTokens === null ||
        (row.amount.partial && !(row.amount.unpriced && row.amount.costUsd !== null)),
    );
  const running = step.status === "running";
  const failed = step.status === "failed";
  if (run.status === "cancelled" && tokenIncomplete && (failed || running)) return "cancelled";
  if (failed && tokenIncomplete) return "failed";
  if (running) return "running";
  if (!hasTokens) return "missing";
  if (tokenIncomplete) return "partial";
  if (rows.some((row) => row.amount.unpriced)) return "unpriced";
  return null;
};

const summarizeAgentUsage = (
  run: WorkflowRun,
  agents: ReadonlyArray<AgentStepUsage>,
  usageByStep: ReadonlyMap<string, ReadonlyArray<WorkflowActivityUsage>>,
): WorkflowActivityUsageSummary => {
  const grouped = new Map<string | null, WorkflowActivityUsage[]>();
  const issues: Array<{ readonly step: string; readonly reason: UsageIssueReason }> = [];
  let reportedAgents = 0;
  const seen = new Set<string>();
  for (const agent of agents) {
    if (seen.has(agent.name)) continue;
    seen.add(agent.name);
    const rows = usageByStep.get(agent.name) ?? [];
    for (const row of rows) {
      const steps = grouped.get(row.model);
      if (steps === undefined) grouped.set(row.model, [row]);
      else steps.push(row);
    }
    if (rows.some((row) => row.amount.tokens !== null || row.amount.reportedCostUsd !== null)) {
      reportedAgents += 1;
    }
    const reason = stepUsageIssue(run, agent.step, rows);
    if (reason !== null) issues.push({ step: agent.step.name, reason });
  }
  const models = Array.from(grouped, ([model, steps]) => ({
    model,
    amount: combineThreadUsageAmounts(steps.map((row) => row.amount)),
    steps,
  }));
  const combined = combineThreadUsageAmounts(models.map((model) => model.amount));
  const totalAgents = seen.size;
  const missingAgents = reportedAgents > 0 && reportedAgents < totalAgents;
  return {
    ...combined,
    partial: combined.partial || missingAgents,
    reportedPartial:
      combined.reportedPartial || (missingAgents && combined.reportedCostUsd !== null),
    models,
    reportedAgents,
    totalAgents,
    issues,
  };
};

const stepUsageOf = (
  step: WorkflowStep,
  usageByStep: ReadonlyMap<string, ReadonlyArray<WorkflowActivityUsage>>,
): WorkflowActivityUsage | null => {
  if (step.kind !== "agent") return null;
  const rows = usageByStep.get(trimmed(step.name) ?? step.name) ?? [];
  if (rows.length === 0) return null;
  if (rows.length === 1) return rows[0] ?? null;
  return {
    step: step.name,
    model: null,
    amount: combineThreadUsageAmounts(rows.map((row) => row.amount)),
  };
};

export function deriveWorkflowActivity(input: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly executionStates?: ReadonlyArray<WorkflowStepExecutionState> | undefined;
  readonly inspection?: WorkflowInspection | null | undefined;
  readonly nowMs: number;
  readonly settings?: ThreadUsagePrices | null | undefined;
}): WorkflowActivityView {
  const { run, inspection, nowMs } = input;
  const agentUsage = aggregateInspectionUsage(inspection?.agentUsage, input.settings);
  const declaredPhases: string[] = [];
  const seenPhases = new Set<string>();
  for (const raw of inspection?.phases ?? []) {
    const name = trimmed(raw);
    if (name !== null && !seenPhases.has(name)) {
      seenPhases.add(name);
      declaredPhases.push(name);
    }
  }
  const mapping: Readonly<Record<string, string>> = inspection?.stepPhases ?? {};
  const runEndMs = parseTime(run.endedAt);
  const steps = input.steps.map((step, index): WorkflowActivityStep => {
    const mapped = mapping[step.name];
    const phase = trimmed(mapped);
    const execution =
      run.endedAt !== null
        ? null
        : (input.executionStates?.[index] ?? workflowStepExecutionState(step, () => "unavailable"));
    if (phase !== null && !seenPhases.has(phase)) {
      seenPhases.add(phase);
      declaredPhases.push(phase);
    }
    return {
      key: `${index}:${step.name}`,
      index,
      phase,
      step,
      active: execution !== null,
      execution,
      failed: step.status === "failed",
      queued: step.kind === "queue" && execution === "queued",
      queueAhead: queueAheadOf(step),
      attempts: Number.isFinite(step.attempts) ? Math.max(0, Math.floor(step.attempts)) : 0,
      elapsedMs: stepElapsedMs(step, runEndMs, nowMs),
      thread: threadOf(step),
      usage: stepUsageOf(step, agentUsage),
    };
  });
  const phases = phaseSummaries(declaredPhases, steps, runEndMs, nowMs);
  const agents = steps.filter((item) => item.step.kind === "agent");
  const agentSteps: AgentStepUsage[] = [];
  const seenAgentSteps = new Set<string>();
  for (const item of agents) {
    const name = trimmed(item.step.name) ?? item.step.name;
    if (seenAgentSteps.has(name)) continue;
    seenAgentSteps.add(name);
    agentSteps.push({ name, step: item.step });
  }
  const summary: WorkflowActivitySummary = {
    total: steps.length,
    completed: steps.filter((item) => item.step.status === "completed").length,
    failed: steps.filter((item) => item.failed).length,
    ...countWorkflowExecution(steps.map((item) => item.execution)),
    attempts: steps.reduce((total, item) => total + item.attempts, 0),
    elapsedMs: workflowRunElapsedMs(run, nowMs),
    usage: summarizeAgentUsage(run, agentSteps, agentUsage),
  };
  return {
    steps,
    phases,
    unphased: steps.filter((item) => item.phase === null),
    agents,
    runningAgents: agents.filter((item) => item.active),
    summary,
  };
}

const FILE_KEYS: Readonly<Record<string, true>> = {
  path: true,
  file: true,
  filepath: true,
  filename: true,
  files: true,
  paths: true,
  oldpath: true,
  newpath: true,
  sourcepath: true,
  targetpath: true,
};

const addPath = (paths: Set<string>, value: string): void => {
  const path = value.trim();
  if (path !== "") paths.add(path);
};

const collectFilePaths = (
  value: unknown,
  paths: Set<string>,
  depth: number,
  valueIsFile: boolean,
): void => {
  if (value === null || value === undefined || depth > 4) return;
  if (typeof value === "string") {
    if (valueIsFile) addPath(paths, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectFilePaths(entry, paths, depth + 1, valueIsFile);
    return;
  }
  if (typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    collectFilePaths(
      entry,
      paths,
      depth + 1,
      Object.hasOwn(FILE_KEYS, key.replaceAll(/[^a-z0-9]/giu, "").toLowerCase()),
    );
  }
};

const fileChangeAction = (operation: string | null | undefined): WorkflowOperationAction => {
  switch ((operation ?? "").trim().toLowerCase()) {
    case "create":
      return "creating";
    case "delete":
      return "deleting";
    case "move":
      return "moving";
    case "edit":
    default:
      return "editing";
  }
};

const toolAction = (toolName: string | null): WorkflowOperationAction => {
  const name = (toolName ?? "").toLowerCase();
  if (/read|view|cat|open/u.test(name)) return "reading";
  if (/edit|patch|replace|modify|apply|update/u.test(name)) return "editing";
  if (/write|create|save/u.test(name)) return "writing";
  if (/delete|remove/u.test(name)) return "deleting";
  if (/move|rename/u.test(name)) return "moving";
  if (/bash|shell|exec|command|run|terminal/u.test(name)) return "running";
  if (/grep|search|find|glob|list/u.test(name)) return "searching";
  return "using";
};

const operationForItem = (item: ThreadStructureTurnItem): WorkflowThreadOperation | null => {
  switch (item.type) {
    case "file_change": {
      const paths = new Set<string>();
      for (const change of item.changes ?? []) {
        addPath(paths, change.path);
        if (change.oldPath !== undefined) addPath(paths, change.oldPath);
      }
      addPath(paths, item.fileName);
      const files = [...paths];
      return {
        action: fileChangeAction(item.operation ?? item.changes?.[0]?.operation),
        target: files[0] ?? null,
        files,
        itemId: item.id,
        running: false,
      };
    }
    case "command_execution": {
      const target = trimmed(item.description) ?? trimmed(item.input);
      return {
        action: "running",
        target,
        files: [],
        itemId: item.id,
        running: false,
      };
    }
    case "file_search": {
      const paths = new Set<string>();
      for (const result of item.results ?? []) addPath(paths, result.fileName);
      const target = trimmed(item.pattern);
      return {
        action: "searching",
        target,
        files: [...paths],
        itemId: item.id,
        running: false,
      };
    }
    case "web_search": {
      const target = (item.patterns ?? [])
        .map((pattern) => pattern.trim())
        .filter((pattern) => pattern !== "")
        .join(", ");
      return {
        action: "searching",
        target: target === "" ? null : target,
        files: [],
        itemId: item.id,
        running: false,
      };
    }
    case "dynamic_tool": {
      const paths = new Set<string>();
      collectFilePaths(item.input, paths, 0, false);
      if (item.viewedImagePath !== undefined) addPath(paths, item.viewedImagePath);
      const tool = trimmed(item.toolName);
      const action = tool === null ? "working" : toolAction(tool);
      if (
        typeof item.input === "string" &&
        (action === "reading" ||
          action === "editing" ||
          action === "writing" ||
          action === "deleting" ||
          action === "moving")
      ) {
        addPath(paths, item.input);
      }
      const files = [...paths];
      if (tool === null && files.length === 0) return null;
      const inputText = typeof item.input === "string" ? trimmed(item.input) : null;
      return {
        action,
        target: action === "using" ? tool : (files[0] ?? inputText),
        files,
        itemId: item.id,
        running: false,
      };
    }
    case "subagent":
      return {
        action: "working",
        target: trimmed(item.progress) ?? trimmed(item.title) ?? trimmed(item.prompt),
        files: [],
        itemId: item.id,
        running: false,
      };
    case "assistant_message":
      return {
        action: "responding",
        target: null,
        files: [],
        itemId: item.id,
        running: false,
      };
    case "reasoning":
      return {
        action: "thinking",
        target: null,
        files: [],
        itemId: item.id,
        running: false,
      };
    case "approval_request":
      return {
        action: "approving",
        target: trimmed(item.prompt) ?? trimmed(item.reason) ?? trimmed(item.title),
        files: [],
        itemId: item.id,
        running: false,
      };
    case "user_input_request": {
      const first = item.questions[0];
      return {
        action: "asking",
        target: trimmed(first?.question) ?? trimmed(first?.header),
        files: [],
        itemId: item.id,
        running: false,
      };
    }
    default:
      return null;
  }
};

const itemIsActive = (item: ThreadStructureTurnItem): boolean =>
  item.status === "running" ||
  item.status === "pending" ||
  item.status === "waiting" ||
  ((item.type === "assistant_message" || item.type === "reasoning") && item.streaming);

export function deriveWorkflowThreadOperation(
  projection: Pick<ThreadStructure, "thread" | "visibleTurnItems"> | null | undefined,
): WorkflowThreadOperation | null {
  if (projection === null || projection === undefined) return null;
  const threadId = projection.thread?.id;
  for (let index = projection.visibleTurnItems.length - 1; index >= 0; index -= 1) {
    const row = projection.visibleTurnItems[index];
    if (row === undefined) continue;
    if (row.visibility === "inherited" && row.sourceThreadId !== threadId) continue;
    if (!itemIsActive(row.item)) continue;
    const operation = operationForItem(row.item);
    if (operation !== null) return { ...operation, running: true };
  }
  return null;
}
