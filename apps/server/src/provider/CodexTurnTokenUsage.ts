import type { OrchestrationV2SubagentExecution, TurnTokenUsage } from "@t3tools/contracts";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

type SubagentExecutionUsage = NonNullable<OrchestrationV2SubagentExecution["usage"]>;

export interface CodexSubagentTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number | undefined;
  outputTokens: number;
  reasoningTokens: number;
  observed: boolean;
}

type CodexCumulativeTokenUsage = {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
};

interface CodexTurnTokenUsageAccumulator {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number | undefined;
  outputTokens: number;
  reasoningTokens: number;
  observed: boolean;
  hasSubagents: boolean;
}

export interface CodexTurnTokenUsageState {
  baseline: CodexCumulativeTokenUsage | undefined;
  activeTurnId: string | undefined;
  readonly byTurnId: Map<string, CodexTurnTokenUsageAccumulator>;
}

function codexTokenUsageBreakdown(
  usage: EffectCodexSchema.V2ThreadTokenUsageUpdatedNotification__TokenUsageBreakdown,
): CodexCumulativeTokenUsage {
  return {
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    ...(usage.cacheWriteInputTokens !== undefined
      ? { cacheCreationTokens: usage.cacheWriteInputTokens }
      : {}),
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningOutputTokens,
  };
}

export function makeCodexTurnTokenUsageState(): CodexTurnTokenUsageState {
  return {
    baseline: undefined,
    activeTurnId: undefined,
    byTurnId: new Map(),
  };
}

export function getCodexTurnAccumulator(
  state: CodexTurnTokenUsageState,
  turnId: string,
): CodexTurnTokenUsageAccumulator {
  const existing = state.byTurnId.get(turnId);
  if (existing) return existing;
  const created: CodexTurnTokenUsageAccumulator = {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    observed: false,
    hasSubagents: false,
  };
  state.byTurnId.set(turnId, created);
  return created;
}

function codexCountersRegressed(
  previous: CodexCumulativeTokenUsage,
  current: CodexCumulativeTokenUsage,
): boolean {
  return (
    current.inputTokens < previous.inputTokens ||
    current.cachedInputTokens < previous.cachedInputTokens ||
    current.outputTokens < previous.outputTokens ||
    current.reasoningTokens < previous.reasoningTokens
  );
}

/** total is thread-wide; last covers the newest model response. */
function codexTurnTokenUsageDelta(
  previous: CodexCumulativeTokenUsage | undefined,
  current: CodexCumulativeTokenUsage,
  last: CodexCumulativeTokenUsage,
): CodexCumulativeTokenUsage {
  if (previous === undefined || codexCountersRegressed(previous, current)) {
    return last;
  }
  return {
    inputTokens: current.inputTokens - previous.inputTokens,
    cachedInputTokens: current.cachedInputTokens - previous.cachedInputTokens,
    ...(current.cacheCreationTokens !== undefined &&
    previous.cacheCreationTokens !== undefined &&
    current.cacheCreationTokens >= previous.cacheCreationTokens
      ? { cacheCreationTokens: current.cacheCreationTokens - previous.cacheCreationTokens }
      : {}),
    outputTokens: current.outputTokens - previous.outputTokens,
    reasoningTokens: current.reasoningTokens - previous.reasoningTokens,
  };
}

export function accumulateCodexTurnTokenUsage(
  state: CodexTurnTokenUsageState,
  turnId: string,
  usage: EffectCodexSchema.V2ThreadTokenUsageUpdatedNotification["tokenUsage"],
): void {
  const current = codexTokenUsageBreakdown(usage.total);
  if (state.activeTurnId !== turnId) {
    if (
      state.activeTurnId !== undefined &&
      state.byTurnId.get(state.activeTurnId)?.observed &&
      state.baseline !== undefined &&
      codexCountersRegressed(state.baseline, current)
    ) {
      return;
    }
    state.baseline = current;
    return;
  }

  const accumulator = getCodexTurnAccumulator(state, turnId);
  const delta = codexTurnTokenUsageDelta(
    state.baseline,
    current,
    codexTokenUsageBreakdown(usage.last),
  );
  state.baseline = current;

  if (
    delta.inputTokens > 0 ||
    delta.cachedInputTokens > 0 ||
    delta.outputTokens > 0 ||
    delta.reasoningTokens > 0
  ) {
    accumulator.observed = true;
  }
  accumulator.inputTokens += delta.inputTokens;
  accumulator.cachedInputTokens += delta.cachedInputTokens;
  accumulator.outputTokens += delta.outputTokens;
  accumulator.reasoningTokens += delta.reasoningTokens;
  if (delta.cacheCreationTokens === undefined) {
    accumulator.cacheCreationTokens = undefined;
  } else if (accumulator.cacheCreationTokens !== undefined) {
    accumulator.cacheCreationTokens += delta.cacheCreationTokens;
  }
}

function codexTurnTokenUsageResult(
  usage: CodexTurnTokenUsageAccumulator | undefined,
  completed: boolean,
): TurnTokenUsage {
  if (!usage) {
    return {
      usageStatus: "unavailable",
      usageScope: "main_agent",
      hasSubagents: false,
    };
  }

  if (!usage.observed) {
    return {
      usageStatus: "unavailable",
      usageScope: "main_agent",
      hasSubagents: usage.hasSubagents,
    };
  }

  // Codex counts cache reads and writes inside inputTokens.
  return {
    usageStatus: completed ? "complete" : "partial",
    usageScope: "main_agent",
    inputTokens: usage.inputTokens,
    cachedInputTokens: Math.min(usage.inputTokens, usage.cachedInputTokens),
    ...(usage.cacheCreationTokens !== undefined
      ? { cacheCreationTokens: Math.min(usage.inputTokens, usage.cacheCreationTokens) }
      : {}),
    outputTokens: usage.outputTokens,
    reasoningTokens: Math.min(usage.outputTokens, usage.reasoningTokens),
    hasSubagents: usage.hasSubagents,
  };
}

export function completeCodexTurnTokenUsage(
  state: CodexTurnTokenUsageState,
  turnId: string,
  completed: boolean,
): TurnTokenUsage {
  const usage = state.byTurnId.get(turnId);
  state.byTurnId.delete(turnId);
  if (state.activeTurnId === turnId) state.activeTurnId = undefined;
  return codexTurnTokenUsageResult(usage, completed);
}

export function codexTurnTokenUsagePreview(
  state: CodexTurnTokenUsageState,
  turnId: string,
): TurnTokenUsage | undefined {
  const usage = state.byTurnId.get(turnId);
  if (!usage?.observed) return undefined;
  return codexTurnTokenUsageResult(usage, false);
}

export function makeCodexSubagentTokenUsage(): CodexSubagentTokenUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    observed: false,
  };
}

export function codexTurnAccumulatorTokenUsage(
  state: CodexTurnTokenUsageState,
  turnId: string,
): CodexSubagentTokenUsage | undefined {
  const usage = state.byTurnId.get(turnId);
  if (!usage?.observed) return undefined;
  return {
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    observed: true,
  };
}

export function accumulateCodexSubagentTokenUsage(
  target: CodexSubagentTokenUsage,
  turnUsage: TurnTokenUsage,
): boolean {
  if (turnUsage.usageStatus === "unavailable") return false;
  const inputTokens = turnUsage.inputTokens;
  const outputTokens = turnUsage.outputTokens;
  if (inputTokens === undefined || outputTokens === undefined) return false;
  const cachedInputTokens = Math.min(inputTokens, turnUsage.cachedInputTokens ?? 0);
  const cacheCreationTokens =
    turnUsage.cacheCreationTokens === undefined
      ? undefined
      : Math.min(inputTokens, turnUsage.cacheCreationTokens);
  const reasoningTokens = Math.min(outputTokens, turnUsage.reasoningTokens ?? 0);
  if (!target.observed) {
    target.inputTokens = inputTokens;
    target.cachedInputTokens = cachedInputTokens;
    target.cacheCreationTokens = cacheCreationTokens;
    target.outputTokens = outputTokens;
    target.reasoningTokens = reasoningTokens;
    target.observed = true;
    return true;
  }
  target.inputTokens += inputTokens;
  target.cachedInputTokens += cachedInputTokens;
  target.cacheCreationTokens =
    target.cacheCreationTokens === undefined || cacheCreationTokens === undefined
      ? undefined
      : target.cacheCreationTokens + cacheCreationTokens;
  target.outputTokens += outputTokens;
  target.reasoningTokens += reasoningTokens;
  return true;
}

export function codexSubagentExecutionUsage(
  ...sources: ReadonlyArray<CodexSubagentTokenUsage | undefined>
): SubagentExecutionUsage | undefined {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens: number | undefined = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let observed = false;
  for (const source of sources) {
    if (source?.observed !== true) continue;
    observed = true;
    inputTokens += source.inputTokens;
    cachedInputTokens += source.cachedInputTokens;
    cacheCreationTokens =
      cacheCreationTokens === undefined || source.cacheCreationTokens === undefined
        ? undefined
        : cacheCreationTokens + source.cacheCreationTokens;
    outputTokens += source.outputTokens;
    reasoningTokens += source.reasoningTokens;
  }
  if (!observed) return undefined;
  const cached = Math.min(inputTokens, cachedInputTokens);
  const cacheWrite =
    cacheCreationTokens === undefined
      ? undefined
      : Math.min(Math.max(0, inputTokens - cached), cacheCreationTokens);
  const input = Math.max(0, inputTokens - cached - (cacheWrite ?? 0));
  return {
    inputTokens: input,
    cachedInputTokens: cached,
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    outputTokens,
    reasoningOutputTokens: Math.min(outputTokens, reasoningTokens),
    totalTokens: inputTokens + outputTokens,
  };
}
