import { UsageDay } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { channelPeriod } from "./modelChannels.ts";

const day = UsageDay.make("2026-12-27");
const window = { sinceDay: day, untilDay: day, timeZone: "Asia/Shanghai" };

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
