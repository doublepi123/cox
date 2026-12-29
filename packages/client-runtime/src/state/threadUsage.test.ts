import {
  ModelServiceConfig,
  ModelServiceId,
  NodeId,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  combineThreadUsageAmounts,
  subagentUsageAmount,
  summarizeRunUsage,
  summarizeThreadUsage,
  summarizeTurnUsage,
  type ThreadUsagePrices,
} from "./threadUsage.ts";

const prices = {
  inputCostPerMillionTokens: 2,
  cacheReadCostPerMillionTokens: 0.2,
  cacheWriteCostPerMillionTokens: 3,
  outputCostPerMillionTokens: 8,
};
const settings = { usagePriceOverrides: { alpha: prices } };
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "Test",
  baseUrl: "https://example.org",
  protocol: "openai-chat",
  models: [{ id: "alpha", modelsDevPrice: prices }],
});
const projection = {
  runs: [{ id: "run", ordinal: 1, modelSelection: { model: "alpha" } }],
  attempts: [{ id: "attempt", runId: "run" }],
  providerTurns: [],
  subagents: [],
};
const turn = (usage: TurnTokenUsage) => ({ runAttemptId: "attempt", turnTokenUsage: usage });
const usage = {
  usageScope: "main_agent",
  usageStatus: "complete",
  inputTokens: 1000,
  cachedInputTokens: 500,
  cacheCreationTokens: 100,
  outputTokens: 200,
  reasoningTokens: 80,
  hasSubagents: true,
} as const;
const agent = { id: NodeId.make("worker"), model: "alpha" };

describe("thread usage", () => {
  it("keeps reported and estimated charges on their actual models within one run", () => {
    const { charges, total } = summarizeRunUsage(
      {
        ...projection,
        providerTurns: [
          { id: "one", ...turn({ ...usage, costUsd: 0.5 }), model: "remote" },
          { id: "two", ...turn(usage), model: "alpha" },
        ],
        subagents: [
          {
            ...agent,
            runId: "run",
            model: "worker",
            workflow: { totalTokens: 90, phases: [], agents: [] },
          },
        ],
      },
      "run",
      settings,
    );
    expect(charges.map(({ model, amount }) => [model, amount.tokens, amount.estimated])).toEqual([
      ["worker", 90, false],
      ["remote", 1200, false],
      ["alpha", 1200, true],
    ]);
    expect(total.tokens).toBe(2490);
    expect(charges.map((charge) => charge.attemptId)).toEqual([null, "attempt", "attempt"]);
    expect(total.costUsd).toBeCloseTo(0.5028, 8);
  });
  it("attributes retries once by attempt and ignores other tasks and replayed snapshots", () => {
    const bill = summarizeRunUsage(
      {
        runs: [{ id: "new", ordinal: 7, modelSelection: { model: "alpha" } }],
        attempts: [
          { id: "old", runId: "previous" },
          { id: "failed", runId: "new" },
          { id: "retry", runId: "new" },
        ],
        providerTurns: [
          { id: "other", runAttemptId: "old", turnTokenUsage: usage },
          { id: "a", runAttemptId: "failed", turnTokenUsage: { ...usage, inputTokens: 800 } },
          { id: "a", runAttemptId: "failed", turnTokenUsage: usage },
          { id: "b", runAttemptId: "retry", turnTokenUsage: usage },
        ],
        subagents: [
          { ...agent, runId: "previous", workflow: { totalTokens: 999, phases: [], agents: [] } },
          { ...agent, runId: "new", workflow: { totalTokens: 500, phases: [], agents: [] } },
        ],
      },
      "new",
    );
    expect(bill.main.tokens).toBe(2400);
    expect(bill.subagents.tokens).toBe(500);
    expect(bill.total).toMatchObject({ tokens: 2900, partial: false });
  });

  it("does not invent totals for missing runs or add a child already billed separately", () => {
    expect(summarizeRunUsage(projection, "missing").total).toMatchObject({
      tokens: null,
      partial: true,
    });
    const bill = summarizeRunUsage(
      {
        ...projection,
        providerTurns: [{ id: "t", ...turn(usage) }],
        subagents: [
          {
            ...agent,
            runId: "run",
            childThreadId: "child",
            workflow: { totalTokens: 600, phases: [], agents: [] },
          },
        ],
      },
      "run",
      settings,
      new Set(["child"]),
    );
    expect(bill.total.tokens).toBe(1200);
    expect(bill.total.costUsd).toBeCloseTo(0.0028, 8);
  });

  it("weights prompt cache reads by measured main-session input, excluding writes and child work", () => {
    const summary = summarizeThreadUsage({
      ...projection,
      providerTurns: [
        turn(usage),
        turn({ ...usage, inputTokens: 3000, cachedInputTokens: 2700 }),
        turn({ ...usage, cachedInputTokens: undefined }),
        turn({ ...usage, localCommand: true }),
        { ...turn(usage), promptDropped: true },
      ],
      subagents: [
        { ...agent, execution: { usage: { inputTokens: 200, cachedInputTokens: 8000 } } },
      ],
    });
    expect(summary.cacheReadPercent).toBe(80);
  });

  it("distinguishes zero cache hits from absent or inconsistent measurements", () => {
    const percent = (inputTokens: number, cachedInputTokens?: number) =>
      summarizeThreadUsage({
        ...projection,
        providerTurns: [turn({ ...usage, inputTokens, cachedInputTokens, cacheCreationTokens: 0 })],
      }).cacheReadPercent;
    expect(percent(1000, 0)).toBe(0);
    expect(percent(1000, 998)).toBeCloseTo(99.8);
    expect(percent(0, 0)).toBeNull();
    expect(percent(1000)).toBeNull();
    expect(percent(1000, 1001)).toBeNull();
  });

  it("adds main turns and native agent usage without counting reasoning, cache or ledger extras twice", () => {
    const summary = summarizeThreadUsage(
      {
        ...projection,
        providerTurns: [
          turn({
            ...usage,
            models: ["beta"],
            costUsd: 0.12,
            otherUsage: { inputTokens: 300, outputTokens: 100 },
          }),
          turn(usage),
        ],
        subagents: [
          {
            ...agent,
            execution: {
              usage: { totalTokens: 400, workTokens: 300, cachedInputTokens: 100, costUsd: 0.04 },
            },
          },
        ],
      },
      settings,
    );
    expect(summary.main.tokens).toBe(2400);
    expect(summary.main.costUsd).toBeCloseTo(0.1228, 8);
    expect(summary.byAgent.get(agent.id)).toEqual(summary.subagents);
    expect(summary.total).toMatchObject({ tokens: 2800, estimated: true, partial: false });
    expect(summary.total.costUsd).toBeCloseTo(0.1628, 8);
  });

  it("prices disjoint OMP counters with cached reads and writes, not the context window", () => {
    const row = subagentUsageAmount(
      {
        model: "cox/alpha",
        usage: {
          inputTokens: 400,
          cachedInputTokens: 500,
          cacheWriteTokens: 100,
          outputTokens: 200,
          reasoningOutputTokens: 80,
          contextTokens: 95000,
          costUsd: 0,
        },
      },
      settings,
    );
    expect(row).toEqual({ tokens: 1200, costUsd: 0.0028, estimated: true, partial: false });
  });

  it("uses manual rates over reported prices, but prefers reported prices over discovered rates", () => {
    const row = { model: "alpha", usage: { inputTokens: 1_000_000, outputTokens: 0, costUsd: 5 } };
    expect(subagentUsageAmount(row, settings)).toMatchObject({ costUsd: 2, estimated: true });
    expect(
      subagentUsageAmount(row, { modelServices: { [ModelServiceId.make("one")]: service } }),
    ).toMatchObject({
      costUsd: 5,
      estimated: false,
    });
  });

  it("uses each turn's reported model, not the last model, and avoids guessing a mixed price", () => {
    const { main } = summarizeThreadUsage(
      {
        ...projection,
        providerTurns: [
          turn({ ...usage, models: ["alpha"] }),
          turn({ ...usage, models: ["alpha", "beta"] }),
          turn({ ...usage, models: ["unpriced"] }),
        ],
      },
      settings,
    );
    expect(main).toEqual({ tokens: 3600, costUsd: 0.0028, estimated: true, partial: true });
  });

  it("resolves qualified model-service prices without picking an ambiguous bare model", () => {
    const serviceSettings = { modelServices: { one: service, two: service } };
    const model = `cox/${modelServiceReadableId("one", "alpha")}`;
    const input = { usage: { inputTokens: 1_000_000, outputTokens: 0 } };
    expect(subagentUsageAmount({ ...input, model }, serviceSettings).costUsd).toBe(2);
    expect(subagentUsageAmount({ ...input, model: "alpha" }, serviceSettings).costUsd).toBeNull();
  });

  it("does not add cached workflow members or sum the coordinator and its workers", () => {
    const workflow = {
      phases: [],
      agents: [
        { index: 0, label: "one", state: "completed" as const, totalTokens: 123 },
        { index: 1, label: "two", state: "completed" as const, totalTokens: 450, cached: true },
      ],
    };
    const summary = summarizeThreadUsage({ ...projection, subagents: [{ ...agent, workflow }] });
    expect(summary.byAgent.get("worker:agent:0")?.tokens).toBe(123);
    expect(summary.byAgent.has("worker:agent:1")).toBe(false);
    expect(summary.total.tokens).toBe(123);
    expect(
      summarizeThreadUsage({
        ...projection,
        subagents: [{ ...agent, workflow: { ...workflow, totalTokens: 140 } }],
      }).total.tokens,
    ).toBe(140);
  });

  it("distinguishes unreported, partial and zero counters and ignores local commands", () => {
    const unknown = summarizeThreadUsage({
      ...projection,
      providerTurns: [turn({ ...usage, localCommand: true }), { runAttemptId: null }],
      subagents: [agent],
    });
    expect(unknown.total).toMatchObject({ tokens: null, costUsd: null });
    expect(subagentUsageAmount({ model: null, usage: { workTokens: 102 } })).toMatchObject({
      tokens: 102,
      costUsd: null,
      partial: true,
    });
    expect(
      subagentUsageAmount({ model: null, usage: { totalTokens: 0, costUsd: 0 } }),
    ).toMatchObject({ tokens: 0, costUsd: 0 });
    const partial = summarizeThreadUsage({
      ...projection,
      providerTurns: [turn({ ...usage, usageStatus: "partial", costUsd: 0.001 })],
    });
    expect(partial.total).toEqual({
      tokens: 1200,
      costUsd: 0.001,
      estimated: false,
      partial: true,
    });
  });

  it("keeps provider totals authoritative when progress and detailed counters arrive out of step", () => {
    const row = subagentUsageAmount({
      model: "alpha",
      usage: { totalTokens: 150, workTokens: 135, cachedInputTokens: 25 },
    });
    expect(row.tokens).toBe(150);
    const bounded = summarizeThreadUsage(
      {
        ...projection,
        runs: [{ ...projection.runs[0]!, ordinal: 14 }],
        providerTurns: [turn(usage)],
      },
      settings,
    );
    expect(bounded.total).toMatchObject({ tokens: 1200, partial: true });
  });
});

describe("turn usage summary", () => {
  const overridePrices = { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 };
  const betaPrices = {
    inputCostPerMillionTokens: 1,
    outputCostPerMillionTokens: 4,
    cacheReadCostPerMillionTokens: 0.1,
    cacheWriteCostPerMillionTokens: 2,
  };
  const autoSettings: ThreadUsagePrices = {
    modelServices: { [ModelServiceId.make("one")]: service },
  };
  const multiSettings: ThreadUsagePrices = {
    usagePriceOverrides: { alpha: prices, beta: betaPrices },
  };
  const summarize = (
    turns: readonly TurnTokenUsage[],
    model: string | null = "alpha",
    config: ThreadUsagePrices | null = settings,
  ) => summarizeTurnUsage(turns, model, config);

  it("estimates with discovered and override rates while keeping reported costs separate", () => {
    const priced = {
      ...usage,
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 1_000_000,
      costUsd: 5,
    };
    expect(summarize([priced], "alpha", autoSettings)).toMatchObject({
      tokens: 2_000_000,
      costUsd: 10,
      estimated: true,
      reportedCostUsd: 5,
      reportedPartial: false,
      unpriced: false,
      partial: false,
      rate: prices,
      cacheReadPercent: 0,
    });
    expect(
      summarize([priced], "alpha", {
        ...autoSettings,
        usagePriceOverrides: { alpha: overridePrices },
      }),
    ).toMatchObject({
      tokens: 2_000_000,
      costUsd: 3,
      estimated: true,
      reportedCostUsd: 5,
      rate: overridePrices,
    });
    expect(summarize([priced], "unpriced", null)).toMatchObject({
      tokens: 2_000_000,
      costUsd: null,
      estimated: false,
      reportedCostUsd: 5,
      reportedPartial: false,
      unpriced: true,
      partial: false,
      rate: null,
    });
  });

  it("keeps reported costs out of estimates and marks partial price coverage", () => {
    const reported = summarize([{ ...usage, costUsd: 0.12 }, usage]);
    expect(reported.costUsd).toBeCloseTo(0.0056, 8);
    expect(reported).toMatchObject({
      tokens: 2400,
      estimated: true,
      reportedCostUsd: 0.12,
      reportedPartial: true,
      unpriced: false,
      partial: false,
      rate: prices,
    });
    const zero = summarize([{ ...usage, costUsd: 0 }]);
    expect(zero.costUsd).toBeCloseTo(0.0028, 8);
    expect(zero).toMatchObject({ reportedCostUsd: 0, reportedPartial: false });
    expect(summarize([usage], "gamma")).toMatchObject({
      tokens: 1200,
      costUsd: null,
      estimated: false,
      unpriced: true,
      partial: false,
      rate: null,
      reportedCostUsd: null,
    });
    const mixed = summarize([
      { ...usage, costUsd: 0.12 },
      { ...usage, models: ["gamma"] },
    ]);
    expect(mixed.costUsd).toBeCloseTo(0.0028, 8);
    expect(mixed).toMatchObject({
      tokens: 2400,
      estimated: true,
      reportedCostUsd: 0.12,
      reportedPartial: true,
      unpriced: true,
      partial: true,
      rate: null,
    });
  });

  it("sums cache writes and reads and weights cache hits by measured input", () => {
    const full = summarize([usage]);
    expect(full.costUsd).toBeCloseTo(0.0028, 8);
    expect(full).toMatchObject({
      tokens: 1200,
      uncachedInputTokens: 400,
      cachedInputTokens: 500,
      cacheWriteTokens: 100,
      outputTokens: 200,
      cacheReadPercent: 50,
      unpriced: false,
      partial: false,
    });
    const weighted = summarize([
      usage,
      { ...usage, inputTokens: 3000, cachedInputTokens: 2700, cacheCreationTokens: 0 },
      {
        ...usage,
        inputTokens: 1000,
        cachedInputTokens: undefined,
        cacheCreationTokens: undefined,
        outputTokens: 50,
      },
      { ...usage, localCommand: true },
    ]);
    expect(weighted).toMatchObject({
      tokens: 5450,
      uncachedInputTokens: 1700,
      cachedInputTokens: 3200,
      cacheWriteTokens: 100,
      outputTokens: 450,
      cacheReadPercent: 80,
    });
    const omitted = summarize([
      { ...usage, cachedInputTokens: undefined, cacheCreationTokens: undefined },
    ]);
    expect(omitted.costUsd).toBeCloseTo(0.0036, 8);
    expect(omitted).toMatchObject({
      tokens: 1200,
      uncachedInputTokens: 1000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 200,
      cacheReadPercent: null,
      unpriced: false,
      partial: false,
    });
    const zeroHit = summarize([{ ...usage, cachedInputTokens: 0, cacheCreationTokens: 0 }]);
    expect(zeroHit.cacheReadPercent).toBe(0);
    const fallback = summarize([usage], "alpha", {
      usagePriceOverrides: {
        alpha: { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
      },
    });
    expect(fallback.costUsd).toBeCloseTo(0.0036, 8);
    const invalid = summarize([
      { ...usage, inputTokens: 1000, cachedInputTokens: 1001, cacheCreationTokens: 0 },
    ]);
    expect(invalid).toMatchObject({
      tokens: 1200,
      uncachedInputTokens: null,
      cachedInputTokens: null,
      cacheWriteTokens: null,
      outputTokens: 200,
      cacheReadPercent: null,
      costUsd: null,
      estimated: false,
      unpriced: true,
      partial: true,
      rate: prices,
    });
    const combined = combineThreadUsageAmounts([invalid, full]);
    expect(combined.costUsd).toBeCloseTo(0.0028, 8);
    expect(combined).toMatchObject({
      tokens: 2400,
      uncachedInputTokens: 400,
      cachedInputTokens: 500,
      cacheWriteTokens: 100,
      outputTokens: 400,
      cacheReadPercent: 50,
      measuredInputTokens: 1000,
      measuredCacheReadTokens: 500,
      estimated: true,
      unpriced: true,
      partial: true,
      rate: prices,
    });
  });

  it("preserves zero counters separately from missing data and partial reports", () => {
    const zeroUsage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
    };
    const zero = summarize([{ ...usage, ...zeroUsage, costUsd: 0 }]);
    expect(zero).toMatchObject({
      tokens: 0,
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      cacheReadPercent: null,
      costUsd: 0,
      estimated: true,
      unpriced: false,
      partial: false,
      reportedCostUsd: 0,
      reportedPartial: false,
      rate: prices,
    });
    expect(summarize([{ ...usage, ...zeroUsage }], "gamma")).toMatchObject({
      tokens: 0,
      costUsd: null,
      estimated: false,
      unpriced: false,
      partial: false,
      rate: null,
    });
    expect(
      summarize(
        [{ usageScope: "main_agent", usageStatus: "unavailable", hasSubagents: false }],
        null,
      ),
    ).toMatchObject({
      tokens: null,
      uncachedInputTokens: null,
      cachedInputTokens: null,
      cacheWriteTokens: null,
      outputTokens: null,
      cacheReadPercent: null,
      costUsd: null,
      estimated: false,
      unpriced: false,
      partial: true,
      reportedCostUsd: null,
      reportedPartial: false,
      rate: null,
    });
    const partial = summarize([{ ...usage, usageStatus: "partial", costUsd: 0.5 }]);
    expect(partial).toMatchObject({
      tokens: 1200,
      costUsd: 0.0028,
      estimated: true,
      unpriced: false,
      partial: true,
      reportedCostUsd: 0.5,
      reportedPartial: false,
    });
    const missingOutput = summarize([
      {
        usageScope: "main_agent",
        usageStatus: "partial",
        hasSubagents: false,
        inputTokens: 1000,
        cachedInputTokens: 500,
        cacheCreationTokens: 100,
      },
    ]);
    expect(missingOutput).toMatchObject({
      tokens: 1000,
      uncachedInputTokens: 400,
      cachedInputTokens: 500,
      cacheWriteTokens: 100,
      outputTokens: null,
      cacheReadPercent: 50,
      costUsd: null,
      estimated: false,
      unpriced: true,
      partial: true,
      rate: prices,
    });
  });

  it("does not price inseparable model mixes and prices separable turns individually", () => {
    expect(
      summarize([{ ...usage, models: ["alpha", "beta"], costUsd: 0.5 }], "alpha", multiSettings),
    ).toMatchObject({
      tokens: 1200,
      uncachedInputTokens: 400,
      cachedInputTokens: 500,
      cacheWriteTokens: 100,
      outputTokens: 200,
      cacheReadPercent: 50,
      costUsd: null,
      estimated: false,
      unpriced: true,
      partial: false,
      rate: null,
      reportedCostUsd: 0.5,
      reportedPartial: false,
    });
    const separate = summarize(
      [
        { ...usage, models: ["alpha"] },
        { ...usage, models: ["beta"] },
      ],
      "alpha",
      multiSettings,
    );
    expect(separate.costUsd).toBeCloseTo(0.00425, 8);
    expect(separate).toMatchObject({
      tokens: 2400,
      estimated: true,
      unpriced: false,
      partial: false,
      rate: null,
    });
    const beta = summarize([{ ...usage, models: ["beta"] }], "alpha", multiSettings);
    expect(beta.costUsd).toBeCloseTo(0.00145, 8);
    expect(beta.rate).toEqual(betaPrices);
  });

  it("combines grouped summaries with weighted cache reads and reported counts", () => {
    const alphaRow = summarize([{ ...usage, costUsd: 0.12 }]);
    const secondAlphaRow = summarize([
      {
        ...usage,
        inputTokens: 1500,
        cachedInputTokens: 1350,
        cacheCreationTokens: 0,
        outputTokens: 0,
      },
      {
        ...usage,
        inputTokens: 1500,
        cachedInputTokens: 1350,
        cacheCreationTokens: 0,
        outputTokens: 0,
      },
    ]);
    expect(secondAlphaRow.reportedPartial).toBe(false);
    const combined = combineThreadUsageAmounts([alphaRow, secondAlphaRow]);
    expect(combined.costUsd).toBeCloseTo(0.00394, 8);
    expect(combined).toMatchObject({
      tokens: 4200,
      uncachedInputTokens: 700,
      cachedInputTokens: 3200,
      cacheWriteTokens: 100,
      outputTokens: 200,
      cacheReadPercent: 80,
      estimated: true,
      unpriced: false,
      partial: false,
      rate: prices,
      reportedCostUsd: 0.12,
      reportedPartial: true,
    });
    const unpricedRow = summarize([{ ...usage, models: ["gamma"] }]);
    const mixed = combineThreadUsageAmounts([alphaRow, unpricedRow]);
    expect(mixed.costUsd).toBeCloseTo(0.0028, 8);
    expect(mixed).toMatchObject({
      tokens: 2400,
      estimated: true,
      unpriced: true,
      partial: true,
      rate: null,
      reportedCostUsd: 0.12,
      reportedPartial: true,
    });
    expect(combineThreadUsageAmounts([unpricedRow, unpricedRow])).toMatchObject({
      tokens: 2400,
      costUsd: null,
      estimated: false,
      unpriced: true,
      partial: false,
      rate: null,
      reportedCostUsd: null,
      reportedPartial: false,
    });
    const mixedRates = combineThreadUsageAmounts([
      alphaRow,
      summarize([{ ...usage, models: ["beta"] }], "alpha", multiSettings),
    ]);
    expect(mixedRates.costUsd).toBeCloseTo(0.00425, 8);
    expect(mixedRates).toMatchObject({
      tokens: 2400,
      estimated: true,
      unpriced: false,
      partial: false,
      rate: null,
      reportedCostUsd: 0.12,
      reportedPartial: true,
    });
    expect(combineThreadUsageAmounts([])).toMatchObject({
      tokens: null,
      uncachedInputTokens: null,
      cachedInputTokens: null,
      cacheWriteTokens: null,
      outputTokens: null,
      cacheReadPercent: null,
      costUsd: null,
      estimated: false,
      unpriced: false,
      partial: false,
      reportedCostUsd: null,
      reportedPartial: false,
      rate: null,
    });
  });
});
