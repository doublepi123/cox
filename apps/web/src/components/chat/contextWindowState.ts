import type { ProviderInstanceId, ProviderThreadId } from "@t3tools/contracts";

type TokenUsage = {
  readonly usedTokens: number;
  readonly maxTokens?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly autoCompactThreshold?: number | undefined;
  readonly promptCacheTtlMs?: number | undefined;
  readonly updatedAt: string;
  readonly cost?: { readonly amount: number; readonly currency: string } | undefined;
};

type ContextWindowSnapshot = TokenUsage & {
  readonly remainingTokens?: number | undefined;
  readonly usedPercentage: number | null;
  readonly totalProcessedTokens: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function usageFrom(value: unknown): TokenUsage | null {
  if (
    !isRecord(value) ||
    typeof value.usedTokens !== "number" ||
    !Number.isFinite(value.usedTokens)
  )
    return null;
  if (typeof value.updatedAt !== "string") return null;
  return {
    usedTokens: value.usedTokens,
    ...(typeof value.maxTokens === "number" ? { maxTokens: value.maxTokens } : {}),
    ...(typeof value.inputTokens === "number" ? { inputTokens: value.inputTokens } : {}),
    ...(typeof value.outputTokens === "number" ? { outputTokens: value.outputTokens } : {}),
    ...(typeof value.autoCompactThreshold === "number"
      ? { autoCompactThreshold: value.autoCompactThreshold }
      : {}),
    ...(typeof value.promptCacheTtlMs === "number"
      ? { promptCacheTtlMs: value.promptCacheTtlMs }
      : {}),
    updatedAt: value.updatedAt,
    ...(isRecord(value.cost) &&
    typeof value.cost.amount === "number" &&
    typeof value.cost.currency === "string"
      ? { cost: { amount: value.cost.amount, currency: value.cost.currency } }
      : {}),
  };
}

function providerThreadUsage(providerThread: unknown): TokenUsage | null {
  if (!isRecord(providerThread) || !isRecord(providerThread.contextUsage)) return null;
  const updatedAt =
    typeof providerThread.updatedAt === "string"
      ? providerThread.updatedAt
      : providerThread.updatedAt === undefined || providerThread.updatedAt === null
        ? null
        : String(providerThread.updatedAt);
  if (updatedAt === null) return null;
  return usageFrom({ ...providerThread.contextUsage, updatedAt });
}

export function latestProviderTurnTokenUsage(
  entries: ReadonlyArray<{
    readonly providerThreadId?: ProviderThreadId | undefined;
    readonly tokenUsage?: unknown;
  }>,
  projection?: unknown,
  providerThread?: unknown,
): TokenUsage | null {
  const activeThreadId =
    isRecord(projection) &&
    isRecord(projection.thread) &&
    typeof projection.thread.activeProviderThreadId === "string"
      ? projection.thread.activeProviderThreadId
      : null;
  if (providerThread !== undefined && providerThread !== null) {
    const current = providerThreadUsage(providerThread);
    if (current !== null) return current;
  }
  const reports = entries
    .filter(
      (entry) =>
        activeThreadId === null ||
        entry.providerThreadId === undefined ||
        entry.providerThreadId === activeThreadId,
    )
    .flatMap((entry) => {
      const usage = usageFrom(entry.tokenUsage);
      return usage === null ? [] : [usage];
    })
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  const ownUsage = reports[0];
  if (ownUsage !== undefined) return ownUsage;

  if (!isRecord(projection) || !isRecord(projection.thread)) return null;
  const thread = projection.thread;
  if (
    !isRecord(thread.forkedFrom) ||
    thread.modelSelection === null ||
    !isRecord(thread.modelSelection)
  )
    return null;
  if (!Array.isArray(projection.contextTransfers)) return null;
  const fork = thread.forkedFrom;
  const instanceId = thread.modelSelection.instanceId as ProviderInstanceId;
  for (const value of projection.contextTransfers) {
    if (!isRecord(value)) continue;
    const resolution = isRecord(value.resolution) ? value.resolution : null;
    const inherited =
      value.type === "fork" &&
      value.sourcePoint !== null &&
      isRecord(value.sourcePoint) &&
      value.sourcePoint.runId === fork.runId &&
      value.sourceProviderInstanceId === instanceId &&
      (value.status === "pending" ||
        (value.status === "consumed" && resolution?.strategy === "native_fork"));
    if (!inherited) continue;
    const usage = usageFrom(value.sourceTokenUsage);
    if (usage !== null) return usage;
  }
  return null;
}

export function deriveLatestContextWindowSnapshot(
  items: ReadonlyArray<{ readonly item: unknown }>,
  usage?: unknown | null,
  providerThread?: unknown,
): ContextWindowSnapshot | null {
  const latestUsage = providerThreadUsage(providerThread) ?? usageFrom(usage);
  if (latestUsage !== null) {
    const maxTokens = latestUsage.maxTokens;
    return {
      ...latestUsage,
      ...(maxTokens === undefined
        ? {}
        : { remainingTokens: Math.max(0, maxTokens - latestUsage.usedTokens) }),
      usedPercentage:
        maxTokens === undefined || maxTokens <= 0
          ? null
          : Math.round((latestUsage.usedTokens / maxTokens) * 100),
      totalProcessedTokens:
        (latestUsage.inputTokens ?? 0) + (latestUsage.outputTokens ?? 0) || latestUsage.usedTokens,
    };
  }
  const compaction = items.findLast((entry) => {
    if (!isRecord(entry.item)) return false;
    return entry.item.type === "compaction" && typeof entry.item.afterTokenCount === "number";
  });
  if (!compaction || !isRecord(compaction.item)) return null;
  const item = compaction.item;
  const updatedAt =
    typeof item.updatedAt === "string"
      ? item.updatedAt
      : item.updatedAt === undefined || item.updatedAt === null
        ? ""
        : String(item.updatedAt);
  return {
    usedTokens: item.afterTokenCount as number,
    updatedAt,
    usedPercentage: null,
    totalProcessedTokens:
      typeof item.beforeTokenCount === "number"
        ? item.beforeTokenCount
        : (item.afterTokenCount as number),
  };
}
