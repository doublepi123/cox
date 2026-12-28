import { describe, expect, it, vi } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelServiceBinding,
  type ServerSettings,
} from "@t3tools/contracts";
import { modelServiceQualifiedId, modelServiceTargets } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";

import {
  makeUsageDayFormatter,
  preAggregateFileRecords,
  resolveModelAliases,
  UsageAggregator,
  usageTimestampFilter,
} from "./usageAggregation.ts";
import { parseRateTable, type RateTable } from "./usagePricing.ts";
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
  it("uses the synced logical model price when reseller rates disagree", () => {
    const id = "deepseek-v4.1-flash";
    const serviceId = ModelServiceId.make("gateway");
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates: parseRateTable({
        [`a/${id}`]: { input_cost_per_token: 1, output_cost_per_token: 2 },
        [`b/${id}`]: { input_cost_per_token: 3, output_cost_per_token: 4 },
      }),
      modelServicePrice: createModelServiceUsagePricing(
        {
          modelServices: {
            [serviceId]: decodeService({
              name: "Gateway",
              baseUrl: "https://models.test",
              protocol: "openai-chat",
              models: [
                {
                  id,
                  modelsDevPrice: {
                    inputCostPerMillionTokens: 0.15,
                    outputCostPerMillionTokens: 0.6,
                    cacheReadCostPerMillionTokens: 0.003,
                  },
                },
              ],
            }),
          },
          providerInstances: {
            [ProviderInstanceId.make("omo")]: {
              driver: ProviderDriverKind.make("omo"),
              modelService: {
                routingMode: "model",
                modelIds: [],
                sources: [{ serviceId, modelIds: [] }],
              },
            },
          },
        },
        () => "omo",
      ),
    });
    aggregator.add(record({ provider: "omo", model: `cox/${id}` }), "/runtime/omo");
    expect(aggregator.finish().buckets[0]?.costUsd).toBeCloseTo(0.0000495, 10);
  });

  it("resolves logical prices per instance without guessing a failover channel", () => {
    const service = (name: string, input?: number) =>
      decodeService({
        name,
        baseUrl: "https://models.test",
        protocol: "openai-chat",
        models: [
          {
            id: "physical",
            ...(input === undefined
              ? {}
              : { price: { inputCostPerMillionTokens: input, outputCostPerMillionTokens: 4 } }),
          },
        ],
      });
    const source = (name: string) => ({
      serviceId: ModelServiceId.make(name),
      modelIds: [],
      modelAliases: { physical: "logical" },
    });
    const instance = (first: string, ...rest: string[]) => ({
      driver: ProviderDriverKind.make("omo"),
      modelService: {
        routingMode: "model" as const,
        modelIds: [],
        sources: [source(first), ...rest.map(source)] as const,
      },
    });
    const pricing = createModelServiceUsagePricing(
      {
        modelServices: {
          [ModelServiceId.make("first")]: service("First", 2),
          [ModelServiceId.make("second")]: service("Second", 2),
          [ModelServiceId.make("third")]: service("Third", 9),
          [ModelServiceId.make("unknown")]: service("Unknown"),
        },
        providerInstances: {
          [ProviderInstanceId.make("one")]: instance("first"),
          [ProviderInstanceId.make("equal")]: instance("first", "second"),
          [ProviderInstanceId.make("partial")]: instance("unknown", "first"),
          [ProviderInstanceId.make("conflict")]: instance("first", "third", "second"),
        },
      },
      (source) => source,
    );
    expect(pricing("cox/logical", "one")).toMatchObject({
      name: "physical · First",
      pricing: { manual: true, rate: { inputCostPerToken: 2e-6 } },
    });
    for (const source of ["equal", "partial"]) {
      expect(pricing("logical", source)).toMatchObject({
        name: "logical",
        pricing: { rate: { inputCostPerToken: 2e-6 } },
      });
    }
    expect(pricing("cox/logical", "conflict")).toBeUndefined();
    expect(pricing("logical")).toBeUndefined();
  });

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
  it("prices canonical readable ids, legacy hashes and legacy aliases alike", () => {
    const serviceId = ModelServiceId.make("priced-service");
    const modelId = "priced-model";
    const ref = { serviceId, modelId };
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId, modelIds: [modelId] }],
      legacyAliases: [{ id: "legacy-alias", model: ref }],
    };
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: {
        [serviceId]: decodeService({
          name: "Priced Service",
          baseUrl: "https://priced.example",
          protocol: "openai-chat",
          models: [
            {
              id: modelId,
              price: {
                inputCostPerMillionTokens: 2,
                outputCostPerMillionTokens: 4,
              },
            },
          ],
        }),
      },
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [ProviderInstanceId.make("pi")]: {
          driver: ProviderDriverKind.make("pi"),
          modelService: binding,
        },
      },
    };
    const oldHash = modelServiceTargets(settings.modelServices, binding)[0]!.legacyIds.find((id) =>
      id.startsWith("cox-ms-"),
    )!;
    const pricing = createModelServiceUsagePricing(settings, (sourcePath) =>
      sourcePath === "/runtime/pi/sessions" ? "pi" : undefined,
    );
    const expected = {
      name: "priced-model · Priced Service",
      rateModel: modelId,
      pricing: expect.objectContaining({ manual: true }),
    };
    expect(pricing(modelServiceQualifiedId(ref))).toMatchObject(expected);
    expect(pricing(oldHash)).toMatchObject(expected);
    expect(pricing("cox/legacy-alias", "/runtime/pi/sessions")).toMatchObject(expected);
    expect(pricing("legacy-alias", "/runtime/pi/sessions")).toMatchObject(expected);
  });

  it("keeps bare single-source aliases per instance and resolves pre-split hashes", () => {
    const modelId = "gpt-6.2-sol";
    const primary = ModelServiceId.make("alias-primary");
    const secondary = ModelServiceId.make("alias-secondary");
    const split = ModelServiceId.make("split-service");
    const preSplitHash = `cox-ms-${"0123456789abcdef".repeat(3)}`;
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: {
        [primary]: decodeService({
          name: "Primary Service",
          baseUrl: "https://primary.example",
          protocol: "openai-chat",
          models: [
            {
              id: modelId,
              name: "Primary Model",
              price: { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 4 },
            },
          ],
        }),
        [secondary]: decodeService({
          name: "Secondary Service",
          baseUrl: "https://secondary.example",
          protocol: "openai-chat",
          models: [
            {
              id: modelId,
              name: "Secondary Model",
              price: { inputCostPerMillionTokens: 10, outputCostPerMillionTokens: 20 },
            },
          ],
        }),
        [split]: decodeService({
          name: "Split Service",
          baseUrl: "https://split.example",
          protocol: "openai-chat",
          models: [
            {
              id: "split-model",
              name: "Split Model",
              price: { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 6 },
            },
          ],
        }),
      },
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [ProviderInstanceId.make("pi-primary")]: {
          driver: ProviderDriverKind.make("pi"),
          modelService: { serviceId: primary, modelIds: [modelId] },
        },
        [ProviderInstanceId.make("pi-secondary")]: {
          driver: ProviderDriverKind.make("pi"),
          modelService: { serviceId: secondary, modelIds: [modelId] },
        },
        [ProviderInstanceId.make("pi-split")]: {
          driver: ProviderDriverKind.make("pi"),
          modelService: {
            modelIds: [],
            sources: [{ serviceId: split, modelIds: ["split-model"] }],
            legacyAliases: [
              {
                id: preSplitHash,
                model: { serviceId: split, modelId: "split-model" },
              },
            ],
          },
        },
      },
    };
    const pricing = createModelServiceUsagePricing(settings, (sourcePath) => {
      const match = /^\/runtime\/(pi-[^/]+)\//.exec(sourcePath);
      return match?.[1];
    });
    expect(pricing("cox/gpt-6.2-sol", "/runtime/pi-primary/sessions/session.jsonl")).toMatchObject({
      name: "Primary Model · Primary Service",
      pricing: expect.objectContaining({ manual: true }),
    });
    expect(
      pricing("cox/gpt-6.2-sol", "/runtime/pi-secondary/sessions/session.jsonl"),
    ).toMatchObject({
      name: "Secondary Model · Secondary Service",
      pricing: expect.objectContaining({ manual: true }),
    });
    expect(pricing("gpt-6.2-sol", "/runtime/pi-primary/sessions/session.jsonl")).toMatchObject({
      name: "Primary Model · Primary Service",
    });
    expect(pricing("gpt-6.2-sol")).toBeUndefined();
    expect(pricing("gpt-6.2-sol", "/native/claude/project/session.jsonl")).toBeUndefined();
    expect(pricing(preSplitHash)).toMatchObject({
      name: "Split Model · Split Service",
      rateModel: "split-model",
    });
    expect(
      pricing(`cox/${preSplitHash}`, "/runtime/pi-split/sessions/session.jsonl"),
    ).toMatchObject({
      name: "Split Model · Split Service",
    });
  });

  it("uses instance provenance first and treats conflicting global ids as ambiguous", () => {
    const modelId = "gpt-6.2-sol";
    const primary = ModelServiceId.make("service-a");
    const secondary = ModelServiceId.make("service-b");
    const originalId = modelServiceQualifiedId({ serviceId: primary, modelId });
    const primaryService = decodeService({
      name: "Service A",
      baseUrl: "https://a.example",
      protocol: "openai-chat",
      models: [
        {
          id: modelId,
          name: "Model A",
          price: { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 4 },
        },
      ],
    });
    const secondaryService = decodeService({
      name: "Service B",
      baseUrl: "https://b.example",
      protocol: "openai-chat",
      models: [
        {
          id: modelId,
          name: "Model B",
          price: { inputCostPerMillionTokens: 5, outputCostPerMillionTokens: 10 },
        },
      ],
    });
    const primaryBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: primary, modelIds: [modelId] }],
    };
    const secondaryBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: secondary, modelIds: [modelId] }],
      legacyAliases: [{ id: originalId, model: { serviceId: secondary, modelId } }],
    };
    const primaryInstance = ProviderInstanceId.make("pi-a");
    const secondaryInstance = ProviderInstanceId.make("pi-b");
    const instanceForSource = (sourcePath: string) =>
      sourcePath.startsWith("/runtime/pi-a/")
        ? "pi-a"
        : sourcePath.startsWith("/runtime/pi-b/")
          ? "pi-b"
          : undefined;
    const instance = (binding: ModelServiceBinding) => ({
      driver: ProviderDriverKind.make("pi"),
      modelService: binding,
    });
    const makePricing = (
      services: ServerSettings["modelServices"],
      instances: ServerSettings["providerInstances"],
    ) =>
      createModelServiceUsagePricing(
        {
          ...DEFAULT_SERVER_SETTINGS,
          modelServices: services,
          providerInstances: { ...DEFAULT_SERVER_SETTINGS.providerInstances, ...instances },
        },
        instanceForSource,
      );

    const primaryOnly = makePricing(
      { [primary]: primaryService },
      { [primaryInstance]: instance(primaryBinding) },
    );
    expect(primaryOnly(originalId)).toMatchObject({ name: "Model A · Service A" });
    expect(primaryOnly.isAmbiguousIdentity(originalId)).toBe(false);

    const secondaryOnly = makePricing(
      { [secondary]: secondaryService },
      { [secondaryInstance]: instance(secondaryBinding) },
    );
    expect(secondaryOnly(originalId)).toMatchObject({ name: "Model B · Service B" });
    expect(secondaryOnly.isAmbiguousIdentity(originalId)).toBe(false);

    const both = makePricing(
      { [primary]: primaryService, [secondary]: secondaryService },
      {
        [primaryInstance]: instance(primaryBinding),
        [secondaryInstance]: instance(secondaryBinding),
      },
    );
    expect(both(originalId)).toBeUndefined();
    expect(both(`cox/${originalId}`)).toBeUndefined();
    expect(both.isAmbiguousIdentity(originalId)).toBe(true);
    expect(both(originalId, "/runtime/pi-a/sessions/session.jsonl")).toMatchObject({
      name: "Model A · Service A",
    });
    expect(both(originalId, "/runtime/pi-b/sessions/session.jsonl")).toMatchObject({
      name: "Model B · Service B",
    });
    expect(both(`cox/${originalId}`, "/runtime/pi-b/sessions/session.jsonl")).toMatchObject({
      name: "Model B · Service B",
    });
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

  it("keeps reported costs separate from cache savings coverage without a model rate", () => {
    const result = aggregate([record({ model: "kimi-k3" })]);

    expect(result.buckets[0]?.costUsd).toBe(0);
    expect(result.buckets[0]?.costSource).toBe("unpriced");
    expect(result.buckets[0]?.unpricedRecords).toBe(1);
    expect(result.buckets[0]?.totals.outputTokens).toBe(50);

    const reported = record({ model: "kimi-k3", reportedCostUsd: 2 });
    const rows = [reported, { ...reported, rateModel: "claude-fable-5" }];
    const options = { timeZone: "UTC", rates, sinceDay: "2026-08-01", untilDay: "2026-08-31" };
    const cached = new UsageAggregator(options);
    for (const entry of preAggregateFileRecords(rows, options).buckets) {
      cached.addPreAggregated(entry);
    }
    const direct = aggregate(rows).buckets;
    expect(cached.finish().buckets).toEqual(direct);
    expect(direct[0]).toMatchObject({
      costUsd: 4,
      unpricedRecords: 0,
      pricedCachedInputTokens: 1000,
      cacheSavingsUsd: expect.closeTo(0.009),
    });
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
  it("reuses Intl results across a non-UTC day", () => {
    const dayStart = Date.UTC(2026, 9, 14);
    const timestamps = Array.from({ length: 96 }, (_, i) => dayStart + i * 15 * 60 * 1000 + 1000);
    const toDay = makeUsageDayFormatter("America/New_York");
    using format = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const labels = timestamps.map(toDay);
    expect(new Set(labels)).toEqual(new Set(["2026-10-13", "2026-10-14"]));
    expect(format.mock.calls.length).toBeGreaterThan(0);
    expect(format.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it("keeps exact labels when a clock rollback crosses back over midnight", () => {
    const toDay = makeUsageDayFormatter("America/St_Johns");
    expect(toDay(Date.parse("2010-11-07T02:35:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:00:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:30:30Z"))).toBe("2010-11-07");
  });
});
