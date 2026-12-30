import {
  EMPTY_CHANNEL_FAILURES,
  type ServerSettings,
  type UsageChannelBucket,
  UsageChannelFailure,
  type UsageChannelFailures,
  type UsageModelChannel,
  UsageProviderKind,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { totalTokens } from "@t3tools/provider-core/server/usage";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { RouteUsageEntry } from "../modelServices/routeUsage.ts";
import { keepsUsageRecord, makeDayFormatter } from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  modelTokenRates,
  priceUsage,
  type RateTable,
} from "./usagePricing.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RouteUsageEntry));
const encodeKey = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isProvider = Schema.is(UsageProviderKind);
const isFailure = Schema.is(UsageChannelFailure);
const dayMs = 86_400_000;
const hourMs = 3_600_000;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type ChannelCounts<T> = Mutable<Omit<T, "failures">> & {
  failures?: Mutable<UsageChannelFailures>;
};

export function channelPeriod(input: UsageSummaryInput) {
  if (input.resolution === "hour" && input.sinceTime && input.untilTime) {
    const start = DateTime.toEpochMillis(DateTime.makeUnsafe(input.sinceTime));
    const end = DateTime.toEpochMillis(DateTime.makeUnsafe(input.untilTime));
    const labels = new Map<number, string>();
    return (time: number) => {
      if (time < start || time >= end) return null;
      const slot = Math.floor((time - start) / hourMs);
      const label =
        labels.get(slot) ?? DateTime.formatIso(DateTime.makeUnsafe(start + slot * hourMs));
      labels.set(slot, label);
      return label;
    };
  }
  const localDay = makeDayFormatter(input.timeZone);
  return (time: number) => {
    const day = localDay(time);
    return day !== null && day >= input.sinceDay && day <= input.untilDay ? day : null;
  };
}

export const readModelChannels = Effect.fn("UsageService.readModelChannels")(function* (
  fs: FileSystem.FileSystem,
  dir: string,
  input: UsageSummaryInput,
  settings: Pick<ServerSettings, "usagePriceOverrides" | "usageHistoryRetentionDays">,
  rates: RateTable,
) {
  const files = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  if (!files.length) return [];
  const since = input.resolution === "hour" ? DateTime.makeUnsafe(input.sinceTime!) : undefined;
  const until = input.resolution === "hour" ? DateTime.makeUnsafe(input.untilTime!) : undefined;
  const periodAt = channelPeriod(input);
  const cutoff =
    settings.usageHistoryRetentionDays === "unlimited"
      ? 0
      : (yield* Clock.currentTimeMillis) - settings.usageHistoryRetentionDays * dayMs;
  const overrides = createOverrideRateTable(settings.usagePriceOverrides);
  const channels = new Map<
    string,
    {
      channel: ChannelCounts<UsageModelChannel>;
      timeline: Map<string, ChannelCounts<UsageChannelBucket>>;
    }
  >();
  const seen = new Set<string>();
  const failovers = new Set<string>();
  const recovered = new Set<string>();
  for (const file of files.toSorted()) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue;
    const day = DateTime.make(file.slice(0, 10));
    if (Option.isNone(day)) continue;
    const start = DateTime.toEpochMillis(day.value);
    if (start + dayMs <= cutoff) continue;
    if (
      since && until
        ? start + dayMs <= DateTime.toEpochMillis(since) || start >= DateTime.toEpochMillis(until)
        : DateTime.formatIsoDateUtc(DateTime.makeUnsafe(start + dayMs)) < input.sinceDay ||
          DateTime.formatIsoDateUtc(DateTime.makeUnsafe(start - dayMs)) > input.untilDay
    )
      continue;
    const text = yield* fs.readFileString(`${dir}/${file}`).pipe(Effect.orElseSucceed(() => ""));
    for (const line of text.split("\n")) {
      if (!line) continue;
      const parsed = decode(line);
      if (Option.isNone(parsed)) continue;
      const entry = parsed.value;
      const { driver, instanceId, serviceId, serviceName, model, totals } = entry;
      const channelId = entry.channelId?.trim() || undefined;
      const channelName = entry.channelName?.trim() || undefined;
      const logicalModelId = entry.logicalModelId ?? model;
      const provider =
        driver === "claudeAgent" ? "claude" : driver === "cursorCli" ? "cursor" : driver;
      const period = periodAt(entry.timestampMs);
      if (
        entry.timestampMs < cutoff ||
        period === null ||
        !keepsUsageRecord(input.modelFilter, { provider, model: logicalModelId })
      )
        continue;
      const identity = encodeKey([entry.requestId, serviceId, entry.attempt]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const key = encodeKey([
        provider,
        instanceId,
        serviceId,
        logicalModelId,
        model,
        channelId ?? null,
      ]);
      const group = channels.get(key);
      const channel: ChannelCounts<UsageModelChannel> = group?.channel ?? {
        ...(isProvider(provider) ? { provider } : {}),
        instanceId,
        serviceId,
        serviceName,
        ...(channelId ? { channelId } : {}),
        ...(channelName ? { channelName } : {}),
        model,
        ...(logicalModelId === model ? {} : { logicalModelId }),
        attempts: 0,
        successes: 0,
        failovers: 0,
        successfulFailovers: 0,
        firstOutputMs: 0,
        outputs: 0,
        elapsedMs: 0,
        totalTokens: 0,
        reportedAttempts: 0,
        pricedAttempts: 0,
        costUsd: 0,
      };
      const timeline = group?.timeline ?? new Map<string, ChannelCounts<UsageChannelBucket>>();
      if (!group) channels.set(key, { channel, timeline });
      const bucket: ChannelCounts<UsageChannelBucket> = timeline.get(period) ?? {
        period,
        attempts: 0,
        successes: 0,
        firstOutputMs: 0,
        outputs: 0,
        totalTokens: 0,
        reportedAttempts: 0,
        pricedAttempts: 0,
        costUsd: 0,
      };
      timeline.set(period, bucket);
      channel.serviceName = serviceName;
      if (channelName) channel.channelName = channelName;
      channel.elapsedMs += entry.elapsedMs;
      for (const counts of [channel, bucket]) {
        counts.attempts++;
        if (entry.success) {
          counts.successes++;
        } else {
          counts.failures ??= { ...EMPTY_CHANNEL_FAILURES };
          counts.failures[isFailure(entry.failure) ? entry.failure : "unknown"]++;
        }
        if (entry.firstOutputMs !== undefined) {
          counts.firstOutputMs = (counts.firstOutputMs ?? 0) + entry.firstOutputMs;
          counts.outputs = (counts.outputs ?? 0) + 1;
        }
      }
      if (entry.failover) {
        const transition = encodeKey([entry.requestId, serviceId, channelId ?? null]);
        if (!failovers.has(transition)) channel.failovers++;
        failovers.add(transition);
        if (entry.success && !recovered.has(transition)) {
          recovered.add(transition);
          channel.successfulFailovers = (channel.successfulFailovers ?? 0) + 1;
        }
      }
      if (!totals) continue;
      const tokens = totalTokens(totals);
      const priced = priceUsage(
        rates,
        { model, totals, speed: "standard", reportedCostUsd: null },
        overrides,
        entry.price ? { manual: entry.manual, rate: modelTokenRates(entry.price) } : undefined,
      );
      for (const counts of [channel, bucket]) {
        counts.reportedAttempts++;
        counts.totalTokens += tokens;
        if (priced.costSource !== "unpriced") {
          counts.pricedAttempts++;
          counts.costUsd += priced.costUsd;
        }
      }
    }
  }
  return [...channels.values()].map(({ channel, timeline }) => ({
    ...channel,
    timeline: [...timeline.values()].toSorted((a, b) => a.period.localeCompare(b.period)),
  }));
});
