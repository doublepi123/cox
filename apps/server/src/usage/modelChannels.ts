import {
  type ServerSettings,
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
import { keepsUsageRecord, usageTimestampFilter } from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  modelTokenRates,
  priceUsage,
  type RateTable,
} from "./usagePricing.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RouteUsageEntry));
const encodeKey = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isProvider = Schema.is(UsageProviderKind);
const dayMs = 86_400_000;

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
  const inWindow = usageTimestampFilter({
    ...input,
    ...(since && until
      ? { sinceTimeMs: DateTime.toEpochMillis(since), untilTimeMs: DateTime.toEpochMillis(until) }
      : {}),
  });
  const cutoff =
    settings.usageHistoryRetentionDays === "unlimited"
      ? 0
      : (yield* Clock.currentTimeMillis) - settings.usageHistoryRetentionDays * dayMs;
  const overrides = createOverrideRateTable(settings.usagePriceOverrides);
  const channels = new Map<
    string,
    { -readonly [K in keyof UsageModelChannel]: UsageModelChannel[K] }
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
      if (
        entry.timestampMs < cutoff ||
        !inWindow(entry.timestampMs) ||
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
      const channel = channels.get(key) ?? {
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
      channels.set(key, channel);
      channel.serviceName = serviceName;
      if (channelName) channel.channelName = channelName;
      channel.attempts++;
      channel.elapsedMs += entry.elapsedMs;
      if (entry.firstOutputMs !== undefined) {
        channel.firstOutputMs = (channel.firstOutputMs ?? 0) + entry.firstOutputMs;
        channel.outputs = (channel.outputs ?? 0) + 1;
      }
      if (entry.success) channel.successes++;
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
      channel.reportedAttempts++;
      channel.totalTokens += totalTokens(totals);
      const priced = priceUsage(
        rates,
        { model, totals, speed: "standard", reportedCostUsd: null },
        overrides,
        entry.price ? { manual: entry.manual, rate: modelTokenRates(entry.price) } : undefined,
      );
      if (priced.costSource === "unpriced") continue;
      channel.pricedAttempts++;
      channel.costUsd += priced.costUsd;
    }
  }
  return [...channels.values()];
});
