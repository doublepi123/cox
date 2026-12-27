import type { UsageChannelBucket, UsageSummaryInput } from "@t3tools/contracts";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { enumerateDays, enumerateHourStarts } from "@t3tools/shared/usageFormat";
import { firstOutput, type ChannelRow } from "./usageChannelMetrics";

export const metrics = [
  ["attempts", "Attempts"],
  ["tokens", "Tokens"],
  ["cost", "Cost"],
  ["success", "Success rate"],
  ["first", "Mean time to first output"],
] as const;
export type TrendMetric = (typeof metrics)[number][0];
export function trendValue(data: Omit<UsageChannelBucket, "period">, metric: TrendMetric) {
  switch (metric) {
    case "attempts":
      return data.attempts;
    case "tokens":
      return data.reportedAttempts ? data.totalTokens : null;
    case "cost":
      return data.pricedAttempts ? data.costUsd : null;
    case "success":
      return data.attempts ? data.successes / data.attempts : null;
    case "first":
      return firstOutput(data);
  }
}
export function trendLabel(value: number | null, metric: TrendMetric, locale?: string) {
  if (value === null) return "—";
  switch (metric) {
    case "attempts":
      return formatCount(value, locale);
    case "tokens":
      return formatTokens(value, locale);
    case "cost":
      return formatUsd(value, locale);
    case "success":
      return formatPercent(value, 1, locale);
    case "first":
      return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${formatCount(value, locale)} ms`;
  }
}

export function channelPeriods(window: UsageSummaryInput) {
  return window.resolution === "hour" && window.sinceTime && window.untilTime
    ? enumerateHourStarts(window.sinceTime, window.untilTime)
    : enumerateDays(window.sinceDay, window.untilDay);
}

export function channelSeries(
  rows: readonly ChannelRow[],
  periods: readonly string[],
  metric: TrendMetric,
) {
  const buckets = new Map<string, UsageChannelBucket>();
  for (const { channel } of rows) {
    for (const b of channel.timeline ?? []) {
      const a = buckets.get(b.period);
      buckets.set(
        b.period,
        !a
          ? b
          : {
              period: b.period,
              attempts: a.attempts + b.attempts,
              successes: a.successes + b.successes,
              firstOutputMs: a.firstOutputMs + b.firstOutputMs,
              outputs: a.outputs + b.outputs,
              totalTokens: a.totalTokens + b.totalTokens,
              costUsd: a.costUsd + b.costUsd,
              pricedAttempts: a.pricedAttempts + b.pricedAttempts,
              reportedAttempts: a.reportedAttempts + b.reportedAttempts,
            },
      );
    }
  }
  return periods.map((period) => {
    const data = buckets.get(period);
    return data ? trendValue(data, metric) : metric === "attempts" ? 0 : null;
  });
}
