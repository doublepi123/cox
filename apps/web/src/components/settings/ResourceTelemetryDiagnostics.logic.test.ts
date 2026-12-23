import { describe, expect, it } from "vite-plus/test";

import type { ResourceTelemetryProcess } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  formatCpuTime,
  formatCpuPercent,
  formatDurationMicros,
  formatDurationSeconds,
  formatHistoryWindowLabel,
  formatSamplingStatus,
  visibleResourceTelemetryProcesses,
} from "./ResourceTelemetryDiagnostics.logic";

const process = (pid: number, ppid: number, depth: number): ResourceTelemetryProcess => ({
  identity: { pid, startTimeMs: pid * 1_000 },
  ppid,
  childPids: [],
  depth,
  name: `process-${pid}`,
  command: `process-${pid}`,
  status: "Running",
  category: pid === 1 ? "server" : "server-child",
  cpuPercent: 0,
  cpuTimeMs: 0,
  residentBytes: 0,
  peakResidentBytes: 0,
  virtualBytes: 0,
  ioReadBytes: 0,
  ioWriteBytes: 0,
  ioReadBytesPerSecond: 0,
  ioWriteBytesPerSecond: 0,
  ioSemantics: "storage",
  runTimeMs: 0,
  firstSeenAt: DateTime.makeUnsafe(0),
  lastSeenAt: DateTime.makeUnsafe(0),
});

describe("visibleResourceTelemetryProcesses", () => {
  it("hides descendants by parentage even when rows are not depth-first", () => {
    const processes = [
      process(1, 0, 0),
      process(10, 0, 0),
      process(2, 1, 1),
      process(11, 10, 1),
      process(3, 2, 2),
    ];

    expect(visibleResourceTelemetryProcesses(processes, new Set(["1:1000"]))).toEqual([
      processes[0],
      processes[1],
      processes[3],
    ]);
  });

  it("keeps a root row visible when its launcher is collapsed", () => {
    const processes = [process(1, 10, 0), process(2, 1, 1), process(10, 0, 0), process(11, 10, 1)];

    expect(visibleResourceTelemetryProcesses(processes, new Set(["10:10000"]))).toEqual([
      processes[0],
      processes[1],
      processes[2],
    ]);
  });
});

describe("formatCpuTime", () => {
  it("uses the app language decimal separator", () => {
    expect(formatCpuTime(1.5, "de")).toBe("1,50s");
    expect(formatCpuTime(150, "de")).toBe("2,50m");
  });
  it("switches units when rounding reaches the next unit", () => {
    expect([59.94, 59.97, 3_599.7, 3_600].map((seconds) => formatCpuTime(seconds))).toEqual([
      "59.9s",
      "1m",
      "1h",
      "1h",
    ]);
  });
});

describe("formatSamplingStatus", () => {
  it("reads an idle interval as on demand rather than every 0 ms", () => {
    expect([0, 500, 2_000].map((intervalMs) => formatSamplingStatus(intervalMs))).toEqual([
      "Sampling on demand",
      "Sampling every 500 ms",
      "Sampling every 2 seconds",
    ]);
  });

  it("writes the interval in the app language", () => {
    expect(formatSamplingStatus(1_500, "de")).toBe("Sampling every 1,5 seconds");
  });
});

describe("formatCpuPercent", () => {
  it("formats CPU with the locale separator and fixed rounding", () => {
    expect(formatCpuPercent(12.34, "de")).toBe("12,3");
    expect(formatCpuPercent(0.15, "en")).toBe((0.15).toFixed(1));
    expect(formatCpuPercent(1234.56, "en")).toBe("1234.6");
  });
});

it("formats diagnostic durations using the selected locale", () => {
  expect(formatDurationMicros(1_500, "de")).toBe("1,50 ms");
  expect(formatDurationSeconds(2.25, "de")).toBe("2,25");
  expect(formatDurationMicros(1_999_999)).toBe("2 s");
});

it("writes whole microseconds in the locale's digits", () => {
  expect(formatDurationMicros(999.4, "ar-EG")).toBe("٩٩٩ µs");
});

it("picks the duration unit after rounding", () => {
  expect(formatDurationMicros(999.6)).toBe("1 ms");
  expect(formatDurationMicros(999_995)).toBe("1 s");
  expect(formatDurationMicros(999_994)).toBe("999.99 ms");
});

describe("formatHistoryWindowLabel", () => {
  it("writes window durations in the locale's digits", () => {
    expect(formatHistoryWindowLabel(15 * 60_000, "ar-EG")).toBe("١٥m");
    expect(formatHistoryWindowLabel(60 * 60_000, "ar-EG")).toBe("١h");
  });
});
