import type {
  ModelTokenPrice,
  OrchestrationV2Subagent,
  ServerSettings,
  TurnTokenUsage,
} from "@t3tools/contracts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import type { RuntimeSubagent, SubagentUsage } from "./subagentRuntime.ts";

export interface ThreadUsageAmount {
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly partial: boolean;
  readonly estimated: boolean;
}

export interface TurnUsageSummary extends ThreadUsageAmount {
  readonly uncachedInputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadPercent: number | null;
  readonly reportedCostUsd: number | null;
  readonly rate: ModelTokenPrice | null;
  readonly unpriced: boolean;
  readonly reportedPartial: boolean;
  readonly measuredInputTokens: number | null;
  readonly measuredCacheReadTokens: number | null;
  readonly reportedCostCount: number;
  readonly turnCount: number;
}

export type ThreadUsagePrices = Partial<
  Pick<ServerSettings, "usagePriceOverrides" | "modelServices">
>;
type Prices = ThreadUsagePrices;
interface UsageProjection {
  readonly providerTurns: ReadonlyArray<{
    readonly turnTokenUsage?: TurnTokenUsage | undefined;
    readonly promptDropped?: boolean | undefined;
    readonly model?: string | undefined;
    readonly runAttemptId: string | null;
  }>;
  readonly subagents: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "workflow" | "execution" | "model">
  >;
  readonly runs: ReadonlyArray<{
    readonly id: string;
    readonly ordinal: number;
    readonly modelSelection: { readonly model: string };
  }>;
  readonly attempts: ReadonlyArray<{ readonly id: string; readonly runId: string }>;
}
type Agent = Pick<RuntimeSubagent, "model" | "usage" | "cached">;
type Rate = { readonly price: ModelTokenPrice; readonly manual: boolean };
const servicePrices = new WeakMap<ServerSettings["modelServices"], Map<string, Rate | null>>();

function serviceRate(id: string, services: ServerSettings["modelServices"]) {
  let prices = servicePrices.get(services);
  if (!prices) {
    prices = new Map();
    for (const [serviceId, service] of Object.entries(services)) {
      for (const entry of service.models) {
        const price = entry.price ?? entry.modelsDevPrice;
        const rate = price ? { price, manual: entry.price !== undefined } : null;
        for (const key of [entry.id, modelServiceReadableId(serviceId, entry.id)]) {
          prices.set(key, prices.has(key) ? null : rate);
        }
      }
    }
    servicePrices.set(services, prices);
  }
  return prices.get(id);
}

function priceFor(model: string | null, settings?: Prices | null): Rate | null {
  if (!model || !settings) return null;
  const id = model.replace(/^cox\//u, "");
  const service = settings.modelServices && serviceRate(id, settings.modelServices);
  if (service?.manual) return service;
  const overrides = settings.usagePriceOverrides;
  if (overrides) {
    const key = Object.hasOwn(overrides, model) ? model : id;
    if (Object.hasOwn(overrides, key)) return { price: overrides[key]!, manual: true };
  }
  return service ?? null;
}

function estimateCost(
  price: ModelTokenPrice,
  uncachedInputTokens: number,
  cachedInputTokens: number,
  cacheWriteTokens: number,
  outputTokens: number,
): number | null {
  const input = price.inputCostPerMillionTokens;
  const costUsd =
    (uncachedInputTokens * input +
      outputTokens * price.outputCostPerMillionTokens +
      cachedInputTokens * (price.cacheReadCostPerMillionTokens ?? input) +
      cacheWriteTokens * (price.cacheWriteCostPerMillionTokens ?? input)) /
    1_000_000;
  return Number.isFinite(costUsd) ? costUsd : null;
}

function samePrice(left: ModelTokenPrice | null, right: ModelTokenPrice | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.inputCostPerMillionTokens === right.inputCostPerMillionTokens &&
      left.outputCostPerMillionTokens === right.outputCostPerMillionTokens &&
      left.cacheReadCostPerMillionTokens === right.cacheReadCostPerMillionTokens &&
      left.cacheWriteCostPerMillionTokens === right.cacheWriteCostPerMillionTokens)
  );
}

function addNumber(total: number | null, value: number | null): number | null {
  return value === null ? total : (total ?? 0) + value;
}

interface TurnUsageState {
  tokens: number | null;
  costUsd: number | null;
  uncachedInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  measuredInputTokens: number | null;
  measuredCacheReadTokens: number | null;
  reportedCostUsd: number | null;
  reportedCostCount: number;
  turnCount: number;
  partial: boolean;
  unpriced: boolean;
  rateKnown: boolean;
  rate: ModelTokenPrice | null;
}

function emptyTurnUsageState(): TurnUsageState {
  return {
    tokens: null,
    costUsd: null,
    uncachedInputTokens: null,
    cachedInputTokens: null,
    cacheWriteTokens: null,
    outputTokens: null,
    measuredInputTokens: null,
    measuredCacheReadTokens: null,
    reportedCostUsd: null,
    reportedCostCount: 0,
    turnCount: 0,
    partial: false,
    unpriced: false,
    rateKnown: false,
    rate: null,
  };
}

function addTokenUsage(
  state: TurnUsageState,
  tokens: number | null,
  uncachedInputTokens: number | null,
  cachedInputTokens: number | null,
  cacheWriteTokens: number | null,
  outputTokens: number | null,
  measuredInputTokens: number | null,
  measuredCacheReadTokens: number | null,
): void {
  state.tokens = addNumber(state.tokens, tokens);
  state.uncachedInputTokens = addNumber(state.uncachedInputTokens, uncachedInputTokens);
  state.cachedInputTokens = addNumber(state.cachedInputTokens, cachedInputTokens);
  state.cacheWriteTokens = addNumber(state.cacheWriteTokens, cacheWriteTokens);
  state.outputTokens = addNumber(state.outputTokens, outputTokens);
  state.measuredInputTokens = addNumber(state.measuredInputTokens, measuredInputTokens);
  state.measuredCacheReadTokens = addNumber(state.measuredCacheReadTokens, measuredCacheReadTokens);
}

function mergeRate(state: TurnUsageState, rate: ModelTokenPrice | null): void {
  if (!state.rateKnown) {
    state.rateKnown = true;
    state.rate = rate;
    return;
  }
  if (!samePrice(state.rate, rate)) state.rate = null;
}

function finishTurnUsage(state: TurnUsageState): TurnUsageSummary {
  const cacheReadPercent =
    state.measuredInputTokens !== null &&
    state.measuredInputTokens > 0 &&
    state.measuredCacheReadTokens !== null
      ? (state.measuredCacheReadTokens / state.measuredInputTokens) * 100
      : null;
  return {
    tokens: state.tokens,
    costUsd: state.costUsd,
    partial: state.partial || (state.unpriced && state.costUsd !== null),
    estimated: state.costUsd !== null,
    uncachedInputTokens: state.uncachedInputTokens,
    cachedInputTokens: state.cachedInputTokens,
    cacheWriteTokens: state.cacheWriteTokens,
    outputTokens: state.outputTokens,
    cacheReadPercent,
    reportedCostUsd: state.reportedCostUsd,
    rate: state.rate,
    unpriced: state.unpriced,
    reportedPartial: state.reportedCostCount > 0 && state.reportedCostCount < state.turnCount,
    measuredInputTokens: state.measuredInputTokens,
    measuredCacheReadTokens: state.measuredCacheReadTokens,
    reportedCostCount: state.reportedCostCount,
    turnCount: state.turnCount,
  };
}

function amount(
  usage: SubagentUsage,
  model: string | null,
  settings: Prices | null | undefined,
  partial: boolean,
): ThreadUsageAmount {
  const { inputTokens, outputTokens, cachedInputTokens = 0, cacheWriteTokens = 0 } = usage;
  const breakdown = inputTokens !== undefined && outputTokens !== undefined;
  const counted = breakdown
    ? inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens
    : null;
  const known = usage.totalTokens ?? counted;
  const tokens =
    known ?? (usage.workTokens === undefined ? null : usage.workTokens + cachedInputTokens);
  const incomplete = partial || known === null || (breakdown && counted !== tokens);
  const rate = breakdown && counted === tokens ? priceFor(model, settings) : null;
  if (!rate?.manual && usage.costUsd !== undefined && (usage.costUsd > 0 || tokens === 0)) {
    return { tokens, costUsd: usage.costUsd, partial: incomplete, estimated: false };
  }
  const price = rate?.price;
  if (!price || !breakdown) return { tokens, costUsd: null, partial: incomplete, estimated: false };
  return {
    tokens,
    costUsd: estimateCost(price, inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens),
    partial: incomplete,
    estimated: true,
  };
}

const empty: ThreadUsageAmount = { tokens: null, costUsd: null, estimated: false, partial: false };

export function subagentUsageAmount(agent: Agent, settings?: Prices | null): ThreadUsageAmount {
  if (agent.cached) return empty;
  return amount(agent.usage ?? {}, agent.model, settings, false);
}

function turnAmount(usage: TurnTokenUsage, model: string | null, settings?: Prices | null) {
  const read = usage.cachedInputTokens ?? 0;
  const write = usage.cacheCreationTokens ?? 0;
  const input = usage.inputTokens;
  const output = usage.outputTokens;
  const missing = input === undefined || output === undefined;
  return amount(
    {
      totalTokens:
        input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0),
      inputTokens: input !== undefined && input >= read + write ? input - read - write : undefined,
      cachedInputTokens: read,
      cacheWriteTokens: write,
      outputTokens: output,
      costUsd: usage.costUsd,
    },
    model,
    settings,
    missing || usage.usageStatus !== "complete",
  );
}

export function combineThreadUsageAmounts(rows: readonly TurnUsageSummary[]): TurnUsageSummary {
  const state = emptyTurnUsageState();
  for (const row of rows) {
    addTokenUsage(
      state,
      row.tokens,
      row.uncachedInputTokens,
      row.cachedInputTokens,
      row.cacheWriteTokens,
      row.outputTokens,
      row.measuredInputTokens,
      row.measuredCacheReadTokens,
    );
    state.costUsd = addNumber(state.costUsd, row.costUsd);
    state.reportedCostUsd = addNumber(state.reportedCostUsd, row.reportedCostUsd);
    state.reportedCostCount += row.reportedCostCount;
    state.turnCount += row.turnCount;
    state.partial ||= row.partial;
    state.unpriced ||=
      row.unpriced || (row.tokens !== null && row.tokens > 0 && row.costUsd === null);
    mergeRate(state, row.rate);
  }
  return finishTurnUsage(state);
}

export function summarizeTurnUsage(
  turns: readonly TurnTokenUsage[],
  model: string | null,
  settings?: Prices | null,
): TurnUsageSummary {
  const state = emptyTurnUsageState();
  for (const usage of turns) {
    if (usage.localCommand === true) continue;
    state.turnCount += 1;
    const models = usage.models;
    const resolvedModel =
      models && models.length > 0 ? (models.length === 1 ? (models[0] ?? null) : undefined) : model;
    let price: ModelTokenPrice | null = null;
    if (resolvedModel === undefined) {
      mergeRate(state, null);
    } else {
      price = priceFor(resolvedModel, settings)?.price ?? null;
      mergeRate(state, price);
    }
    const input = usage.inputTokens;
    const output = usage.outputTokens;
    let cachedRead: number | null = null;
    let cachedWrite: number | null = null;
    let uncached: number | null = null;
    let measuredInput: number | null = null;
    let measuredCacheRead: number | null = null;
    let turnCost: number | null = null;
    if (input !== undefined) {
      const read = usage.cachedInputTokens ?? 0;
      const write = usage.cacheCreationTokens ?? 0;
      if (read + write <= input) {
        const uncachedInput = input - read - write;
        cachedRead = read;
        cachedWrite = write;
        uncached = uncachedInput;
        if (usage.cachedInputTokens !== undefined) {
          measuredInput = input;
          measuredCacheRead = usage.cachedInputTokens;
        }
        if (output !== undefined && price !== null) {
          turnCost = estimateCost(price, uncachedInput, read, write, output);
        }
      }
    }
    const tokens =
      input === undefined && output === undefined ? null : (input ?? 0) + (output ?? 0);
    addTokenUsage(
      state,
      tokens,
      uncached,
      cachedRead,
      cachedWrite,
      output ?? null,
      measuredInput,
      measuredCacheRead,
    );
    if (usage.usageStatus !== "complete" || output === undefined || uncached === null) {
      state.partial = true;
    }
    const reported = usage.costUsd;
    if (reported !== undefined && Number.isFinite(reported) && reported >= 0) {
      state.reportedCostUsd = addNumber(state.reportedCostUsd, reported);
      state.reportedCostCount += 1;
    }
    state.costUsd = addNumber(state.costUsd, turnCost);
    if (turnCost === null && tokens !== null && tokens > 0) {
      state.unpriced = true;
    }
  }
  if (state.turnCount === 0) {
    mergeRate(state, priceFor(model, settings)?.price ?? null);
  }
  return finishTurnUsage(state);
}

export function sumUsageAmounts(rows: readonly ThreadUsageAmount[]): ThreadUsageAmount {
  let tokens: number | null = null;
  let costUsd: number | null = null;
  let partial = false;
  let estimated = false;
  let unpriced = false;
  for (const row of rows) {
    if (row.tokens !== null) tokens = (tokens ?? 0) + row.tokens;
    if (row.costUsd !== null) costUsd = (costUsd ?? 0) + row.costUsd;
    else if (row.tokens !== 0) unpriced = true;
    partial ||= row.partial;
    estimated ||= row.estimated;
  }
  return { tokens, costUsd, partial: partial || (unpriced && costUsd !== null), estimated };
}

export function summarizeThreadUsage(projection: UsageProjection, settings?: Prices | null) {
  return summarizeProjection(projection, settings, "thread");
}

function summarizeProjection(
  projection: UsageProjection,
  settings: Prices | null | undefined,
  scope: "thread" | "run",
  record?: (model: string, amount: ThreadUsageAmount, attemptId?: string | null) => void,
) {
  const byAgent = new Map<string, ThreadUsageAmount>();
  const children: ThreadUsageAmount[] = [];
  for (const agent of projection.subagents ?? []) {
    const workflow = agent.workflow;
    const members: ThreadUsageAmount[] = [];
    for (const member of workflow?.agents ?? []) {
      if (member.cached) continue;
      const row = amount(
        { totalTokens: member.totalTokens },
        member.model ?? null,
        settings,
        false,
      );
      byAgent.set(`${agent.id}:agent:${member.index}`, row);
      members.push(row);
    }
    const usage = agent.execution?.usage;
    const row =
      workflow && workflow.totalTokens === undefined && usage === undefined
        ? sumUsageAmounts(members)
        : amount(
            { ...usage, totalTokens: workflow?.totalTokens ?? usage?.totalTokens },
            agent.model,
            settings,
            false,
          );
    byAgent.set(agent.id, row);
    children.push(row);
    if (record && workflow && workflow.totalTokens === undefined && usage === undefined) {
      for (const member of workflow.agents) {
        const memberUsage = byAgent.get(`${agent.id}:agent:${member.index}`);
        if (!member.cached && memberUsage) record(member.model ?? "", memberUsage);
      }
    } else record?.(agent.model ?? "", row);
  }
  const models = new Map((projection.runs ?? []).map((run) => [run.id, run.modelSelection?.model]));
  const attempts = new Map(
    (projection.attempts ?? []).map((attempt) => [attempt.id, models.get(attempt.runId)]),
  );
  const turns: ThreadUsageAmount[] = [];
  let measuredInput = 0;
  let cacheReads = 0;
  for (const turn of projection.providerTurns ?? []) {
    const usage = turn.turnTokenUsage;
    if (usage?.localCommand || turn.promptDropped) continue;
    if (!usage || usage.usageStatus === "unavailable") {
      const unavailable = { ...empty, partial: true };
      turns.push(unavailable);
      record?.(turn.model ?? "", unavailable, turn.runAttemptId);
      continue;
    }
    const { inputTokens, cachedInputTokens, cacheCreationTokens = 0 } = usage;
    if (
      inputTokens !== undefined &&
      cachedInputTokens !== undefined &&
      cachedInputTokens + cacheCreationTokens <= inputTokens
    ) {
      measuredInput += inputTokens;
      cacheReads += cachedInputTokens;
    }
    const model = usage.models?.length
      ? usage.models.length === 1
        ? usage.models[0]!
        : null
      : (turn.model ?? (turn.runAttemptId ? attempts.get(turn.runAttemptId) : null) ?? null);
    const row = turnAmount(usage, model, settings);
    turns.push(row);
    record?.(model ?? usage.models?.join(" / ") ?? "", row, turn.runAttemptId);
  }
  if (
    scope === "thread" &&
    projection.runs?.length &&
    !projection.runs.some((run) => run.ordinal === 1)
  ) {
    turns.push({ ...empty, partial: true });
  }
  const main = sumUsageAmounts(turns);
  const subagents = sumUsageAmounts(children);
  const total = sumUsageAmounts([...turns, ...children]);
  const cacheReadPercent = measuredInput > 0 ? (cacheReads / measuredInput) * 100 : null;
  return { total, main, subagents, byAgent, cacheReadPercent };
}

interface RunUsageProjection extends UsageProjection {
  readonly providerTurns: ReadonlyArray<
    UsageProjection["providerTurns"][number] & { readonly id: string }
  >;
  readonly subagents: ReadonlyArray<
    UsageProjection["subagents"][number] & {
      readonly runId: string | null;
      readonly childThreadId?: string | null;
    }
  >;
}

export function summarizeRunUsage(
  projection: RunUsageProjection,
  runId: string,
  settings?: ThreadUsagePrices | null,
  separatelyCountedChildren: ReadonlySet<string> = new Set(),
) {
  const runs = projection.runs.filter((run) => run.id === runId);
  const attempts = projection.attempts.filter((attempt) => attempt.runId === runId);
  const attemptIds = new Set(attempts.map((attempt) => attempt.id));
  const turns = new Map<string, RunUsageProjection["providerTurns"][number]>();
  for (const turn of projection.providerTurns) {
    if (turn.runAttemptId && attemptIds.has(turn.runAttemptId)) turns.set(turn.id, turn);
  }
  const children = new Map<string, RunUsageProjection["subagents"][number]>();
  for (const agent of projection.subagents) {
    if (agent.runId !== runId) continue;
    if (agent.childThreadId && separatelyCountedChildren.has(agent.childThreadId)) continue;
    children.set(agent.id, agent);
  }
  const providerTurns = [...turns.values()];
  const charges: { model: string; amount: ThreadUsageAmount; attemptId: string | null }[] = [];
  const summary = summarizeProjection(
    {
      runs,
      attempts,
      providerTurns,
      subagents: [...children.values()],
    },
    settings,
    "run",
    (model, amount, attemptId) => charges.push({ model, amount, attemptId: attemptId ?? null }),
  );
  const incomplete =
    !runs.length ||
    !providerTurns.length ||
    (children.size === 0 &&
      providerTurns.some((turn) => turn.turnTokenUsage?.hasSubagents && !turn.promptDropped));
  return {
    ...summary,
    charges,
    total: incomplete ? { ...summary.total, partial: true } : summary.total,
  };
}
