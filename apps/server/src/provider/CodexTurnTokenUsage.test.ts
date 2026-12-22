import type { TurnTokenUsage } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  accumulateCodexSubagentTokenUsage,
  accumulateCodexTurnTokenUsage,
  codexSubagentExecutionUsage,
  codexTurnAccumulatorTokenUsage,
  codexTurnTokenUsagePreview,
  completeCodexTurnTokenUsage,
  makeCodexSubagentTokenUsage,
  makeCodexTurnTokenUsageState,
} from "./CodexTurnTokenUsage.ts";

const usageBreakdown = (input: {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteInputTokens?: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
}) => ({
  totalTokens: input.inputTokens + input.outputTokens,
  inputTokens: input.inputTokens,
  cachedInputTokens: input.cachedInputTokens,
  ...(input.cacheWriteInputTokens === undefined
    ? {}
    : { cacheWriteInputTokens: input.cacheWriteInputTokens }),
  outputTokens: input.outputTokens,
  reasoningOutputTokens: input.reasoningOutputTokens,
});

const startTurn = (state: ReturnType<typeof makeCodexTurnTokenUsageState>, turnId: string) => {
  state.activeTurnId = turnId;
  state.byTurnId.clear();
};

describe("CodexTurnTokenUsage subagent usage", () => {
  it("accumulates child turns with uncached input and independent cache counts", () => {
    const state = makeCodexTurnTokenUsageState();
    startTurn(state, "child-turn-1");
    const turnOneLast = usageBreakdown({
      inputTokens: 80,
      cachedInputTokens: 20,
      cacheWriteInputTokens: 10,
      outputTokens: 20,
      reasoningOutputTokens: 5,
    });
    accumulateCodexTurnTokenUsage(state, "child-turn-1", {
      total: turnOneLast,
      last: turnOneLast,
      modelContextWindow: 200_000,
    });
    const turnOne = completeCodexTurnTokenUsage(state, "child-turn-1", true);

    startTurn(state, "child-turn-2");
    accumulateCodexTurnTokenUsage(state, "child-turn-2", {
      total: usageBreakdown({
        inputTokens: 120,
        cachedInputTokens: 30,
        cacheWriteInputTokens: 15,
        outputTokens: 30,
        reasoningOutputTokens: 8,
      }),
      last: usageBreakdown({
        inputTokens: 40,
        cachedInputTokens: 10,
        cacheWriteInputTokens: 5,
        outputTokens: 10,
        reasoningOutputTokens: 3,
      }),
      modelContextWindow: 200_000,
    });
    const turnTwo = completeCodexTurnTokenUsage(state, "child-turn-2", true);

    const totals = makeCodexSubagentTokenUsage();
    assert.isTrue(accumulateCodexSubagentTokenUsage(totals, turnOne));
    assert.isTrue(accumulateCodexSubagentTokenUsage(totals, turnTwo));
    assert.deepEqual(codexSubagentExecutionUsage(totals), {
      inputTokens: 75,
      cachedInputTokens: 30,
      cacheWriteTokens: 15,
      outputTokens: 30,
      reasoningOutputTokens: 8,
      totalTokens: 150,
    });
  });

  it("does not double count cumulative snapshots or merge unavailable usage", () => {
    const state = makeCodexTurnTokenUsageState();
    startTurn(state, "child-turn");
    accumulateCodexTurnTokenUsage(state, "child-turn", {
      total: usageBreakdown({
        inputTokens: 50,
        cachedInputTokens: 10,
        cacheWriteInputTokens: 5,
        outputTokens: 10,
        reasoningOutputTokens: 2,
      }),
      last: usageBreakdown({
        inputTokens: 50,
        cachedInputTokens: 10,
        cacheWriteInputTokens: 5,
        outputTokens: 10,
        reasoningOutputTokens: 2,
      }),
      modelContextWindow: 200_000,
    });
    accumulateCodexTurnTokenUsage(state, "child-turn", {
      total: usageBreakdown({
        inputTokens: 80,
        cachedInputTokens: 20,
        cacheWriteInputTokens: 10,
        outputTokens: 20,
        reasoningOutputTokens: 5,
      }),
      last: usageBreakdown({
        inputTokens: 30,
        cachedInputTokens: 10,
        cacheWriteInputTokens: 5,
        outputTokens: 10,
        reasoningOutputTokens: 3,
      }),
      modelContextWindow: 200_000,
    });
    const turnUsage = completeCodexTurnTokenUsage(state, "child-turn", true);
    const totals = makeCodexSubagentTokenUsage();
    assert.isTrue(accumulateCodexSubagentTokenUsage(totals, turnUsage));
    assert.isFalse(
      accumulateCodexSubagentTokenUsage(totals, {
        usageStatus: "unavailable",
        usageScope: "main_agent",
        hasSubagents: false,
      }),
    );
    assert.deepEqual(codexSubagentExecutionUsage(totals), {
      inputTokens: 50,
      cachedInputTokens: 20,
      cacheWriteTokens: 10,
      outputTokens: 20,
      reasoningOutputTokens: 5,
      totalTokens: 100,
    });
  });

  it("omits unknown cache writes and ignores partial usage without counts", () => {
    const totals = makeCodexSubagentTokenUsage();
    const complete: TurnTokenUsage = {
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 80,
      cachedInputTokens: 20,
      outputTokens: 20,
      reasoningTokens: 5,
    };
    assert.isTrue(accumulateCodexSubagentTokenUsage(totals, complete));
    const missing: TurnTokenUsage = {
      usageStatus: "partial",
      usageScope: "main_agent",
      hasSubagents: false,
    };
    assert.isFalse(accumulateCodexSubagentTokenUsage(totals, missing));
    const usage = codexSubagentExecutionUsage(totals);
    assert.deepEqual(usage, {
      inputTokens: 60,
      cachedInputTokens: 20,
      outputTokens: 20,
      reasoningOutputTokens: 5,
      totalTokens: 100,
    });
    assert.isFalse(Object.hasOwn(usage!, "cacheWriteTokens"));
    assert.isUndefined(codexSubagentExecutionUsage(makeCodexSubagentTokenUsage()));
  });

  it("previews an active turn without consuming its accumulator", () => {
    const state = makeCodexTurnTokenUsageState();
    startTurn(state, "child-turn");
    const last = usageBreakdown({
      inputTokens: 40,
      cachedInputTokens: 10,
      cacheWriteInputTokens: 5,
      outputTokens: 10,
      reasoningOutputTokens: 3,
    });
    accumulateCodexTurnTokenUsage(state, "child-turn", {
      total: last,
      last,
      modelContextWindow: 200_000,
    });
    assert.deepEqual(codexTurnTokenUsagePreview(state, "child-turn"), {
      usageStatus: "partial",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 40,
      cachedInputTokens: 10,
      cacheCreationTokens: 5,
      outputTokens: 10,
      reasoningTokens: 3,
    });
    assert.deepEqual(codexTurnAccumulatorTokenUsage(state, "child-turn"), {
      inputTokens: 40,
      cachedInputTokens: 10,
      cacheCreationTokens: 5,
      outputTokens: 10,
      reasoningTokens: 3,
      observed: true,
    });
    assert.deepEqual(completeCodexTurnTokenUsage(state, "child-turn", true), {
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 40,
      cachedInputTokens: 10,
      cacheCreationTokens: 5,
      outputTokens: 10,
      reasoningTokens: 3,
    });
    assert.isUndefined(codexTurnTokenUsagePreview(state, "child-turn"));
    assert.isUndefined(codexTurnAccumulatorTokenUsage(state, "child-turn"));
  });
});
