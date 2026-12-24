import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import {
  combineThreadUsageAmounts,
  summarizeTurnUsage,
  type ThreadUsageAmount,
  type ThreadUsagePrices,
} from "@t3tools/client-runtime/state/thread-usage";
import type { WorkflowInspection, WorkflowRun, WorkflowStep } from "@t3tools/contracts";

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
  readonly amount: ThreadUsageAmount;
}

export interface WorkflowActivityUsageSummary extends ThreadUsageAmount {
  readonly models: ReadonlyArray<string>;
  readonly reportedAgents: number;
  readonly totalAgents: number;
}

export interface WorkflowActivityPhase {
  readonly name: string;
  readonly steps: ReadonlyArray<WorkflowActivityStep>;
  readonly total: number;
  readonly completed: number;
  readonly failed: number;
  readonly running: number;
  readonly queued: number;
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
      running: members.filter((item) => item.active).length,
      queued: members.filter((item) => item.queued).length,
      attempts: members.reduce((total, item) => total + item.attempts, 0),
      startedAt: times.startedAt,
      endedAt: times.endedAt,
      elapsedMs: times.elapsedMs,
      activeStep: members.findLast((item) => item.active) ?? null,
    };
  });

const collectAgentUsage = (
  inspection: WorkflowInspection | null | undefined,
  settings: ThreadUsagePrices | null | undefined,
): ReadonlyMap<string, WorkflowActivityUsage> => {
  const byStep = new Map<string, WorkflowActivityUsage>();
  for (const entry of inspection?.agentUsage ?? []) {
    const name = trimmed(entry.step);
    if (name === null) continue;
    const model = trimmed(entry.model);
    const turns = Array.isArray(entry.turns) ? entry.turns : [];
    const amount = summarizeTurnUsage(turns, model, settings);
    const existing = byStep.get(name);
    if (existing === undefined) {
      byStep.set(name, { step: name, model, amount });
    } else {
      byStep.set(name, {
        step: name,
        model: existing.model !== null && existing.model === model ? existing.model : null,
        amount: combineThreadUsageAmounts([existing.amount, amount]),
      });
    }
  }
  return byStep;
};

const summarizeAgentUsage = (
  agents: ReadonlyArray<WorkflowActivityStep>,
): WorkflowActivityUsageSummary => {
  const models: string[] = [];
  const seenModels = new Set<string>();
  const rows: ThreadUsageAmount[] = [];
  let reportedAgents = 0;
  for (const agent of agents) {
    const usage = agent.usage;
    if (usage === null) continue;
    if (usage.model !== null && !seenModels.has(usage.model)) {
      seenModels.add(usage.model);
      models.push(usage.model);
    }
    rows.push(usage.amount);
    if (usage.amount.tokens === null && usage.amount.costUsd === null) continue;
    reportedAgents += 1;
  }
  const combined = combineThreadUsageAmounts(rows);
  return {
    ...combined,
    partial: combined.partial || (reportedAgents > 0 && reportedAgents < agents.length),
    models,
    reportedAgents,
    totalAgents: agents.length,
  };
};

export function deriveWorkflowActivity(input: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly inspection?: WorkflowInspection | null | undefined;
  readonly nowMs: number;
  readonly settings?: ThreadUsagePrices | null | undefined;
}): WorkflowActivityView {
  const { run, inspection, nowMs } = input;
  const agentUsage = collectAgentUsage(inspection, input.settings);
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
    if (phase !== null && !seenPhases.has(phase)) {
      seenPhases.add(phase);
      declaredPhases.push(phase);
    }
    return {
      key: `${index}:${step.name}`,
      index,
      phase,
      step,
      active: step.status === "running",
      failed: step.status === "failed",
      queued: step.kind === "queue" && step.status === "running",
      queueAhead: queueAheadOf(step),
      attempts: Number.isFinite(step.attempts) ? Math.max(0, Math.floor(step.attempts)) : 0,
      elapsedMs: stepElapsedMs(step, runEndMs, nowMs),
      thread: threadOf(step),
      usage: step.kind === "agent" ? (agentUsage.get(step.name) ?? null) : null,
    };
  });
  const phases = phaseSummaries(declaredPhases, steps, runEndMs, nowMs);
  const agents = steps.filter((item) => item.step.kind === "agent");
  const summary: WorkflowActivitySummary = {
    total: steps.length,
    completed: steps.filter((item) => item.step.status === "completed").length,
    failed: steps.filter((item) => item.failed).length,
    running: steps.filter((item) => item.active).length,
    queued: steps.filter((item) => item.queued).length,
    attempts: steps.reduce((total, item) => total + item.attempts, 0),
    elapsedMs: workflowRunElapsedMs(run, nowMs),
    usage: summarizeAgentUsage(agents),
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
