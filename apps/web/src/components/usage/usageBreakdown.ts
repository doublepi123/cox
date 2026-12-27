import type { UsageSummaryInput, UsageTokenTotals } from "@t3tools/contracts";
import {
  isModelCostUnknown,
  splitOutputTokens,
  type CategoryCost,
  type ModelTotals,
  type SpeedCost,
} from "@t3tools/shared/usageMerge";

import type { ShareSegment } from "./UsageShareBar";
import { formatDateTimeShort, formatHourShort } from "@t3tools/shared/usageFormat";

export function usageWindowEndpoints(window: UsageSummaryInput, locale: string, hour12: boolean) {
  const { sinceTime, untilTime, sinceDay, untilDay, timeZone } = window;
  const hourly = window.resolution === "hour" && sinceTime && untilTime;
  const formatter = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    ...(sinceDay.slice(0, 4) === untilDay.slice(0, 4) ? {} : { year: "numeric" }),
    ...(hourly
      ? { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: hour12 ? "h12" : "h23" }
      : { timeZone: "UTC" }),
  });
  return {
    start: formatter.format(new Date(hourly ? sinceTime : sinceDay)),
    end: formatter.format(new Date(hourly ? untilTime : untilDay)),
  };
}

export function breakdownHourLabel(
  hourStart: string,
  hours: readonly string[],
  timeZone: string,
  hour12: boolean,
  locale?: string,
) {
  const label = (hour: string) => formatHourShort(hour, timeZone, hour12, locale);
  const first = hours[0];
  const last = hours.at(-1);
  if (
    first &&
    last &&
    first !== last &&
    (hourStart === first || hourStart === last) &&
    label(first) === label(last)
  ) {
    return formatDateTimeShort(hourStart, timeZone, hour12, locale);
  }
  return label(hourStart);
}

export function sortModelsByTokens(models: readonly ModelTotals[]) {
  return models.toSorted(
    (left, right) => right.totalTokens - left.totalTokens || right.costUsd - left.costUsd,
  );
}

/** Unknown cost yields null cost share; unpriced models still have token shares. */
export function modelShare(model: ModelTotals, metric: "cost" | "tokens"): number | null {
  if (metric === "tokens") return model.tokenShare;
  return isModelCostUnknown(model) ? null : model.costShare;
}

/** Returns null without input; cache writes count as misses because input was fully processed. */
export function cacheHitRate({ tokens }: ModelTotals): number | null {
  const input = tokens.uncachedInputTokens + tokens.cachedInputTokens + tokens.cacheCreationTokens;
  return input === 0 ? null : tokens.cachedInputTokens / input;
}

/** Effective USD per million priced tokens, or `null` when none were priced. */
export function costPerMillionTokens(model: ModelTotals): number | null {
  const pricedTokens = model.totalTokens - model.unpricedTokens;
  return pricedTokens <= 0 || isModelCostUnknown(model)
    ? null
    : (model.costUsd / pricedTokens) * 1_000_000;
}

const ink = (percent: number) =>
  `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`;

const TYPE_COLORS = {
  input: ink(60),
  cacheRead: ink(30),
  cacheWrite: ink(72),
  output: ink(100),
  other: ink(44),
};

export function costTypeSegments(cost: CategoryCost): readonly ShareSegment[] {
  return [
    { label: "Token input", value: cost.input, color: TYPE_COLORS.input },
    { label: "Cache read", value: cost.cacheRead, color: TYPE_COLORS.cacheRead },
    { label: "Cache write", value: cost.cacheWrite, color: TYPE_COLORS.cacheWrite },
    { label: "Output", value: cost.output, color: TYPE_COLORS.output },
    { label: "Other", value: cost.unsplit >= 0.005 ? cost.unsplit : 0, color: TYPE_COLORS.other },
  ];
}

export function tokenTypeSegments(tokens: UsageTokenTotals): readonly ShareSegment[] {
  const { thinking, otherOutput } = splitOutputTokens(tokens);
  return [
    { label: "Token input", value: tokens.uncachedInputTokens, color: TYPE_COLORS.input },
    { label: "Cache read", value: tokens.cachedInputTokens, color: TYPE_COLORS.cacheRead },
    { label: "Cache write", value: tokens.cacheCreationTokens, color: TYPE_COLORS.cacheWrite },
    { label: "Thinking", value: thinking, color: TYPE_COLORS.other },
    {
      label: thinking > 0 ? "Other output" : "Output",
      value: otherOutput,
      color: TYPE_COLORS.output,
    },
  ];
}

export function speedCostSegments(cost: SpeedCost): readonly ShareSegment[] {
  return [
    { label: "Standard", value: cost.standard, color: ink(34) },
    { label: "Fast", value: cost.fast, color: ink(66) },
    { label: "Ultrafast", value: cost.ultrafast, color: ink(100) },
  ];
}
