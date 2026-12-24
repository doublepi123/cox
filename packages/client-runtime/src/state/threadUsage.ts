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
  const input = price.inputCostPerMillionTokens;
  const costUsd =
    (inputTokens * input +
      outputTokens * price.outputCostPerMillionTokens +
      cachedInputTokens * (price.cacheReadCostPerMillionTokens ?? input) +
      cacheWriteTokens * (price.cacheWriteCostPerMillionTokens ?? input)) /
    1_000_000;
  return {
    tokens,
    costUsd: Number.isFinite(costUsd) ? costUsd : null,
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

export function combineThreadUsageAmounts(rows: readonly ThreadUsageAmount[]): ThreadUsageAmount {
  return sum(rows);
}

export function summarizeTurnUsage(
  turns: readonly TurnTokenUsage[],
  model: string | null,
  settings?: Prices | null,
): ThreadUsageAmount {
  return sum(
    turns
      .filter((turn) => turn.localCommand !== true)
      .map((turn) => turnAmount(turn, model, settings)),
  );
}

function sum(rows: readonly ThreadUsageAmount[]): ThreadUsageAmount {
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
        ? sum(members)
        : amount(
            { ...usage, totalTokens: workflow?.totalTokens ?? usage?.totalTokens },
            agent.model,
            settings,
            false,
          );
    byAgent.set(agent.id, row);
    children.push(row);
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
      turns.push({ ...empty, partial: true });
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
    turns.push(turnAmount(usage, model, settings));
  }
  if (projection.runs?.length && !projection.runs.some((run) => run.ordinal === 1)) {
    turns.push({ ...empty, partial: true });
  }
  const main = sum(turns);
  const subagents = sum(children);
  const total = sum([...turns, ...children]);
  const cacheReadPercent = measuredInput > 0 ? (cacheReads / measuredInput) * 100 : null;
  return { total, main, subagents, byAgent, cacheReadPercent };
}
