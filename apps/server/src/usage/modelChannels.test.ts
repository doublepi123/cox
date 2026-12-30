import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { UsageDay, UsageModelChannel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { channelPeriod, readModelChannels } from "./modelChannels.ts";

const day = UsageDay.make("2026-12-27");
const window = { sinceDay: day, untilDay: day, timeZone: "Asia/Shanghai" };
const decodeChannel = Schema.decodeUnknownEffect(UsageModelChannel);

it("groups channel events by viewer date instead of log file date", () => {
  const period = channelPeriod(window);
  expect(period(1798300799999)).toBeNull();
  expect(period(1798300800000)).toBe("2026-12-27");
  expect(period(1798387200000)).toBeNull();
});

it("anchors hourly channel activity at the requested minute and excludes the end", () => {
  const period = channelPeriod({
    ...window,
    resolution: "hour",
    sinceTime: "2026-12-26T16:37:00.000Z",
    untilTime: "2026-12-26T18:37:00.000Z",
  });
  const start = 1798300800000 + 37 * 60_000;
  expect(period(start - 1)).toBeNull();
  expect(period(start + 3_599_999)).toBe("2026-12-26T16:37:00.000Z");
  expect(period(start + 3_600_000)).toBe("2026-12-26T17:37:00.000Z");
  expect(period(start + 7_200_000)).toBeNull();
});

it.effect("deduplicates mixed failure records and prices incomplete output", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const timestampMs = Date.parse("2026-12-27T02:00:00Z");
    const base = {
      attempt: 1,
      instanceId: "omp",
      driver: "omp",
      serviceId: "test",
      serviceName: "Test",
      model: "flash",
      manual: true,
      timestampMs,
      elapsedMs: 200,
      success: false,
      failover: false,
      totals: null,
    };
    const attempts = [
      { requestId: "legacy" },
      { requestId: "future", failure: "__proto__" },
      { requestId: "done", success: true },
      { requestId: "limit", failure: "outputLimit" },
      {
        requestId: "short",
        failure: "incomplete",
        totals: {
          uncachedInputTokens: 1,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 3,
          reasoningTokens: 0,
        },
        price: { inputCostPerMillionTokens: 1_000_000, outputCostPerMillionTokens: 2_000_000 },
      },
      { requestId: "short", failure: "upstreamError" },
      {
        requestId: "late",
        failure: "interruptedAfterCompletion",
        timestampMs: timestampMs + 3_600_000,
      },
    ];
    yield* fs.writeFileString(
      `${dir}/2026-12-27.jsonl`,
      attempts.map((attempt) => JSON.stringify({ ...base, ...attempt })).join("\n"),
    );
    const [row] = yield* readModelChannels(
      fs,
      dir,
      {
        ...window,
        resolution: "hour",
        sinceTime: "2026-12-27T02:00:00.000Z",
        untilTime: "2026-12-27T04:00:00.000Z",
      },
      { usagePriceOverrides: {}, usageHistoryRetentionDays: "unlimited" },
      new Map(),
    );
    const channel = yield* decodeChannel(row);
    expect(channel).toMatchObject({
      attempts: 6,
      successes: 1,
      totalTokens: 4,
      costUsd: 7,
      failures: {
        unknown: 2,
        incomplete: 1,
        outputLimit: 1,
        interruptedAfterCompletion: 1,
        upstreamError: 0,
      },
      timeline: [
        { attempts: 5, failures: { unknown: 2, incomplete: 1, interruptedAfterCompletion: 0 } },
        { attempts: 1, failures: { unknown: 0, incomplete: 0, interruptedAfterCompletion: 1 } },
      ],
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
