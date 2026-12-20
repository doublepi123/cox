import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ModelServiceConfig, ModelServiceId } from "@t3tools/contracts";
import { modelServiceQualifiedId } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";

import {
  makeUsageDayFormatter,
  preAggregateFileRecords,
  resolveModelAliases,
  UsageAggregator,
  usageTimestampFilter,
} from "./usageAggregation.ts";
import type { RateTable } from "./usagePricing.ts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";
import { createModelServiceUsagePricing } from "./modelServicePricing.ts";

const decodeService = Schema.decodeSync(ModelServiceConfig);

const rates: RateTable = new Map([
  [
    "claude-fable-5",
    {
      inputCostPerToken: 1e-5,
      outputCostPerToken: 5e-5,
      cacheReadCostPerToken: 1e-6,
      cacheCreationCostPerToken: 1.25e-5,
      fast: {
        inputCostPerToken: 2e-5,
        outputCostPerToken: 1e-4,
        cacheReadCostPerToken: 2e-6,
        cacheCreationCostPerToken: 2.5e-5,
      },
      ultrafast: null,
    },
  ],
]);

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: Date.parse("2026-08-07T04:05:13.944Z"),
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...overrides,
  };
}

function aggregate(
  records: readonly UsageRecord[],
  timeZone = "UTC",
  resolution: "day" | "hour" = "day",
) {
  const hourlyBounds =
    resolution === "hour"
      ? {
          sinceTimeMs: Date.parse("2026-08-06T04:37:00.000Z"),
          untilTimeMs: Date.parse("2026-08-07T04:37:00.000Z"),
        }
      : {};
  const aggregator = new UsageAggregator({
    timeZone,
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    resolution,
    ...hourlyBounds,
    rates,
  });
  for (const item of records) aggregator.add(item);
  return aggregator.finish();
}

describe("UsageAggregator", () => {
  it("keeps sessions when a file switches model and then returns", () => {
    const rows = [
      record(),
      record({ sessionId: "s2" }),
      record({ model: "other" }),
      record({ sessionId: "s3" }),
    ];
    const { buckets } = preAggregateFileRecords(rows, { rates, timeZone: "UTC" });
    expect(buckets.map((b) => [b.model, b.records, b.sessionIds])).toEqual([
      ["claude-fable-5", 3, ["session-a", "s2", "s3"]],
      ["other", 1, ["session-a"]],
    ]);
  });

  it("charges source-qualified models independently and preserves reported costs for catalog prices", () => {
    const primary = ModelServiceId.make("manual-provider");
    const secondary = ModelServiceId.make("catalog-provider");
    const modelId = "same";
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: {
        [primary]: decodeService({
          name: "Manual Provider",
          baseUrl: "https://manual.example",
          protocol: "openai-chat",
          models: [
            {
              id: modelId,
              price: {
                inputCostPerMillionTokens: 2,
                outputCostPerMillionTokens: 4,
                cacheReadCostPerMillionTokens: 0,
              },
            },
          ],
        }),
        [secondary]: decodeService({
          name: "Catalog Provider",
          baseUrl: "https://catalog.example",
          protocol: "openai-chat",
          models: [
            {
              id: modelId,
              modelsDevPrice: { inputCostPerMillionTokens: 5, outputCostPerMillionTokens: 9 },
            },
          ],
        }),
      },
    };
    const aggregator = new UsageAggregator({
      rates: new Map(),
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      timeZone: "UTC",
      modelServicePrice: createModelServiceUsagePricing(settings, () => undefined),
    });
    aggregator.add(
      record({
        model: `cox/${modelServiceQualifiedId({ serviceId: primary, modelId })}`,
        provider: "omo",
        reportedCostUsd: 2,
      }),
    );
    aggregator.add(
      record({
        model: modelServiceQualifiedId({ serviceId: secondary, modelId }),
      }),
    );
    aggregator.add(
      record({
        model: modelServiceQualifiedId({ serviceId: secondary, modelId }),
        reportedCostUsd: 3,
      }),
    );
    expect(aggregator.finish().buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "same · Manual Provider",
          costUsd: expect.closeTo(0.00042, 8),
          records: 1,
        }),
        expect.objectContaining({
          model: "same · Catalog Provider",
          costUsd: expect.closeTo(3.006, 8),
          records: 2,
        }),
      ]),
    );
  });
  it("splits a bucket's cost by category and speed", () => {
    const [bucket] = aggregate([record(), record({ speed: "fast" })]).buckets;

    expect(bucket).toMatchObject({
      costUsd: expect.closeTo(0.016875),
      categoryCostUsd: {
        input: expect.closeTo(0.003),
        cacheRead: expect.closeTo(0.003),
        cacheWrite: expect.closeTo(0.000375),
        output: expect.closeTo(0.0075),
      },
      fastCostUsd: expect.closeTo(0.01125),
      speedPremiumUsd: expect.closeTo(0.005625),
    });
    expect(bucket).not.toHaveProperty("ultrafastCostUsd");
  });

  it("keeps only the first record for a repeated dedupe key", () => {
    const result = aggregate([
      record({ dedupeKey: "msg_1:" }),
      record({ dedupeKey: "msg_1:" }),
      record({ dedupeKey: "msg_1:" }),
    ]);

    expect(result.duplicatesDropped).toBe(2);
    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.records).toBe(1);
    expect(result.buckets[0]?.totals.outputTokens).toBe(50);
  });

  it("buckets by the day in the requested time zone", () => {
    const utc = aggregate([record()], "UTC");
    const losAngeles = aggregate([record()], "America/Los_Angeles");

    expect(utc.buckets[0]?.day).toBe("2026-08-07");
    expect(losAngeles.buckets[0]?.day).toBe("2026-08-06");
  });

  it("finds the day at a quarter-hour zone's midnight across interleaved buckets", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-01T18:14:59.999Z") }),
        record({ timestampMs: Date.parse("2026-08-01T18:15:00.000Z") }),
        record({ timestampMs: Date.parse("2026-08-01T18:15:00.000Z"), model: "claude-opus-5" }),
        record({ timestampMs: Date.parse("2026-08-01T18:16:00.000Z") }),
      ],
      "Asia/Kathmandu",
    );

    expect(result.buckets.map((bucket) => [bucket.day, bucket.model, bucket.records])).toEqual([
      ["2026-08-01", "claude-fable-5", 1],
      ["2026-08-02", "claude-fable-5", 2],
      ["2026-08-02", "claude-opus-5", 1],
    ]);
  });

  it("finds the day at a fixed offset's midnight between quarter hours", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-01T23:58:59.999Z") }),
        record({ timestampMs: Date.parse("2026-08-01T23:59:00.000Z") }),
      ],
      "+00:01",
    );

    expect(result.buckets.map((bucket) => [bucket.day, bucket.records])).toEqual([
      ["2026-08-01", 1],
      ["2026-08-02", 1],
    ]);
  });

  it("splits an hourly request into fixed buckets anchored to its exact start", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-07T02:40:13.944Z") }),
        record({ timestampMs: Date.parse("2026-08-07T03:40:13.944Z") }),
      ],
      "America/Los_Angeles",
      "hour",
    );

    expect(result.buckets.map((bucket) => [bucket.day, bucket.hourStart])).toEqual([
      ["2026-08-06", "2026-08-07T02:37:00.000Z"],
      ["2026-08-06", "2026-08-07T03:37:00.000Z"],
    ]);
  });

  it("uses an inclusive start and exclusive end for rolling windows", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-06T04:36:59.999Z") }),
        record({ timestampMs: Date.parse("2026-08-06T04:37:00.000Z") }),
        record({ timestampMs: Date.parse("2026-08-07T04:36:59.999Z") }),
        record({ timestampMs: Date.parse("2026-08-07T04:37:00.000Z") }),
      ],
      "UTC",
      "hour",
    );

    expect(result.outOfWindow).toBe(2);
    expect(result.buckets.map((bucket) => bucket.hourStart)).toEqual([
      "2026-08-06T04:37:00.000Z",
      "2026-08-07T03:37:00.000Z",
    ]);
  });

  it("counts tokens but not cost for a model with no rate", () => {
    const result = aggregate([record({ model: "kimi-k3" })]);

    expect(result.buckets[0]?.costUsd).toBe(0);
    expect(result.buckets[0]?.costSource).toBe("unpriced");
    expect(result.buckets[0]?.unpricedRecords).toBe(1);
    expect(result.buckets[0]?.totals.outputTokens).toBe(50);
  });

  it("prefers a reported cost over the rate table", () => {
    const result = aggregate([record({ reportedCostUsd: 1.25 })]);

    expect(result.buckets[0]?.costUsd).toBe(1.25);
    expect(result.buckets[0]?.costSource).toBe("providerReported");
  });

  it("folds a mapped model into its target and prices it there", () => {
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases: resolveModelAliases({ "example-preview": "claude-fable-5" }),
    });
    aggregator.add(record());
    aggregator.add(record({ model: "example-preview", rateModel: "example-preview-high" }));
    const result = aggregator.finish();

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.model).toBe("claude-fable-5");
    expect(result.buckets[0]?.records).toBe(2);
    expect(result.buckets[0]?.costUsd).toBeCloseTo(0.00925, 9);
    expect(result.buckets[0]?.unpricedRecords).toBe(0);
  });

  it("preserves the bucket source when a model alias contains a NUL", () => {
    const model = "team\u0000variant";
    const sourcePath = "/fixtures/claude/projects";
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases: resolveModelAliases({ demo: model }),
    });
    aggregator.add(record({ model: "demo", dedupeKey: "req_1:msg_1" }), sourcePath);

    expect(aggregator.finish().buckets).toMatchObject([{ model, sourcePath }]);
  });

  it("skips records with out-of-range or non-finite timestamps instead of failing", () => {
    const valid = record({ dedupeKey: "grok:ok" });
    const result = aggregate([
      valid,
      record({ dedupeKey: "grok:above-max", timestampMs: 8_640_000_000_000_001 }),
      record({ dedupeKey: "grok:below-min", timestampMs: -8_640_000_000_000_001 }),
      record({ dedupeKey: "grok:nan", timestampMs: Number.NaN }),
      record({ dedupeKey: "grok:inf", timestampMs: Number.POSITIVE_INFINITY }),
      record({ dedupeKey: "grok:at-max", timestampMs: 8_640_000_000_000_000 }),
    ]);

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.records).toBe(1);
    expect(result.outOfWindow).toBe(5);

    const inWindow = usageTimestampFilter({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
    });
    expect(inWindow(valid.timestampMs)).toBe(true);
    expect(inWindow(8_640_000_000_000_001)).toBe(false);
    expect(inWindow(Number.NaN)).toBe(false);
    expect(inWindow(8_640_000_000_000_000)).toBe(false);
  });
});

describe("resolveModelAliases", () => {
  it("follows chains to the final model and drops chains that enter a loop", () => {
    expect(
      resolveModelAliases({
        "preview[1m]": "preview",
        preview: "example-model",
        loop: "back",
        back: "loop",
        intoLoop: "loop",
        self: "self",
      }),
    ).toEqual(
      new Map([
        ["preview[1m]", "example-model"],
        ["preview", "example-model"],
      ]),
    );
  });
});

describe("makeUsageDayFormatter", () => {
  it("labels a whole non-UTC day with as few Intl calls as a UTC day", () => {
    const dayStart = Date.UTC(2026, 9, 14);
    const timestamps = Array.from({ length: 96 }, (_, i) => dayStart + i * 15 * 60 * 1000 + 1000);
    const toDay = makeUsageDayFormatter("America/New_York");
    const proto = Intl.DateTimeFormat.prototype;
    const format = Object.getOwnPropertyDescriptor(proto, "format");
    let calls = 0;
    Object.defineProperty(proto, "format", {
      configurable: true,
      get(this: Intl.DateTimeFormat) {
        calls++;
        return format?.get?.call(this);
      },
    });
    try {
      const labels = timestamps.map(toDay);
      expect(new Set(labels)).toEqual(new Set(["2026-10-13", "2026-10-14"]));
      expect(calls).toBeLessThanOrEqual(8);
    } finally {
      if (format) Object.defineProperty(proto, "format", format);
    }
  });

  it("keeps exact labels when a clock rollback crosses back over midnight", () => {
    const toDay = makeUsageDayFormatter("America/St_Johns");
    expect(toDay(Date.parse("2010-11-07T02:35:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:00:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:30:30Z"))).toBe("2010-11-07");
  });
});
