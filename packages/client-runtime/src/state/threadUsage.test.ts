import {
  ModelServiceConfig,
  ModelServiceId,
  NodeId,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { subagentUsageAmount, summarizeThreadUsage } from "./threadUsage.ts";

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
