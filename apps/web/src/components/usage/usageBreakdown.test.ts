import type { ModelTotals } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import { makeWindow } from "@t3tools/shared/usageFormat";
import {
  breakdownHourLabel,
  cacheHitRate,
  costPerMillionTokens,
  usageWindowEndpoints,
} from "./usageBreakdown";

it("keeps rolling minutes in the viewer's zone instead of rounding to chart buckets", () => {
  const window = makeWindow(1, new Date("2026-12-27T14:37:00Z"), "hour");
  expect(usageWindowEndpoints({ ...window, timeZone: "Asia/Shanghai" }, "zh-CN", false)).toEqual({
    start: "12月26日 22:37",
    end: "12月27日 22:37",
  });
});

it("distinguishes matching endpoint hours over spring forward", () => {
  const first = "2026-03-08T06:00:00.000Z";
  const last = "2026-03-09T05:00:00.000Z";
  const hours = [first, last];
  const label = (hour: string) =>
    breakdownHourLabel(hour, hours, "America/New_York", true, "en-US");
  expect(label(first)).not.toBe(label(last));
});

const model = (
  name: string,
  totalTokens: number,
  costUsd: number,
  overrides: Partial<ModelTotals> = {},
): ModelTotals => ({
  model: name,
  provider: "codex",
  costUsd,
  totalTokens,
  tokens: {
    uncachedInputTokens: totalTokens,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  },
  records: 1,
  unpricedRecords: 0,
  unpricedTokens: 0,
  costShare: 0,
  tokenShare: 0,
  ...overrides,
});

describe("model rates", () => {
  it("counts cache writes as misses and leaves unpriced tokens out of $/1M", () => {
    const mixed = model("mixed", 4_000_000, 6, {
      tokens: {
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        cacheCreationTokens: 2_000_000,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      records: 4,
      unpricedRecords: 1,
      unpricedTokens: 1_000_000,
    });

    expect(cacheHitRate(mixed)).toBe(0.25);
    expect(costPerMillionTokens(mixed)).toBe(2);
    expect(costPerMillionTokens({ ...mixed, unpricedRecords: 4 })).toBeNull();
  });
});
