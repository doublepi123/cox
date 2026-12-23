import { formatFixed } from "../../lib/formatBytes";
import type { ResourceTelemetryProcess, ResourceTelemetrySourceStatus } from "@t3tools/contracts";
import { translateCurrent } from "../../i18n";
import { getFormattingLocale } from "../../i18n/runtime";

export function processIdentityKey(process: Pick<ResourceTelemetryProcess, "identity">): string {
  return `${process.identity.pid}:${process.identity.startTimeMs}`;
}

export function visibleResourceTelemetryProcesses(
  processes: ReadonlyArray<ResourceTelemetryProcess>,
  collapsed: ReadonlySet<string>,
): ReadonlyArray<ResourceTelemetryProcess> {
  const childrenByParent = new Map<number, ResourceTelemetryProcess[]>();
  for (const process of processes) {
    const children = childrenByParent.get(process.ppid) ?? [];
    children.push(process);
    childrenByParent.set(process.ppid, children);
  }

  const hidden = new Set<string>();
  const hideDescendants = (pid: number): void => {
    for (const child of childrenByParent.get(pid) ?? []) {
      if (child.depth === 0) continue;
      const key = processIdentityKey(child);
      if (hidden.has(key)) continue;
      hidden.add(key);
      hideDescendants(child.identity.pid);
    }
  };
  for (const process of processes) {
    if (collapsed.has(processIdentityKey(process))) {
      hideDescendants(process.identity.pid);
    }
  }
  return processes.filter((process) => !hidden.has(processIdentityKey(process)));
}

export function shouldShowResourceMonitorRetry(input: {
  readonly nativeStatus: ResourceTelemetrySourceStatus | null;
  readonly error: string | null;
}): boolean {
  return (
    (input.nativeStatus === null && input.error !== null) ||
    input.nativeStatus === "degraded" ||
    input.nativeStatus === "unavailable" ||
    input.nativeStatus === "stopped"
  );
}

export function resourceHistoryBarHeight(input: {
  readonly value: number;
  readonly max: number;
  readonly minimumVisiblePercent: number;
}): number {
  if (input.value <= 0) return 0;
  return Math.max(input.minimumVisiblePercent, (input.value / Math.max(1, input.max)) * 100);
}

export function resourceHistoryCpuScaleMax(
  buckets: ReadonlyArray<{ readonly avgCpuPercent: number }>,
): number {
  return Math.max(1, ...buckets.map((bucket) => bucket.avgCpuPercent));
}

export function formatCpuPercent(value: number, locale?: string): string {
  return formatFixed(Number(value.toFixed(1)), 1, locale);
}

export function formatDurationSeconds(value: number, locale?: string): string {
  const rounded = Number(value.toFixed(2));
  return formatFixed(rounded, Number.isInteger(rounded) ? 0 : 2, locale);
}

export function formatDurationMicros(value: number, locale?: string): string {
  if (Math.round(value) < 1_000) return `${formatFixed(Math.round(value), 0, locale)} µs`;
  const milliseconds = value / 1_000;
  if (Number(milliseconds.toFixed(2)) < 1_000) {
    return `${formatDurationSeconds(milliseconds, locale)} ms`;
  }
  return `${formatDurationSeconds(value / 1_000_000, locale)} s`;
}

export function formatCpuTime(seconds: number, locale?: string): string {
  const format = (value: number, digits: number) =>
    formatFixed(value, Number.isInteger(value) ? 0 : digits, locale);
  const secondDigits = seconds >= 10 ? 1 : 2;
  const shortSeconds = Number(seconds.toFixed(secondDigits));
  if (shortSeconds < 60)
    return translateCurrent("{value}s", { value: format(shortSeconds, secondDigits) });
  const minutes = seconds / 60;
  const minuteDigits = minutes >= 10 ? 1 : 2;
  const shortMinutes = Number(minutes.toFixed(minuteDigits));
  if (shortMinutes < 60)
    return translateCurrent("{value}m", { value: format(shortMinutes, minuteDigits) });
  return translateCurrent("{value}h", { value: format(Number((seconds / 3600).toFixed(2)), 2) });
}

export function formatHistoryWindowLabel(windowMs: number, locale?: string): string {
  const minutes = Math.round(windowMs / 60_000);
  const hours = Math.round(minutes / 60);
  return minutes < 60 ? `${formatFixed(minutes, 0, locale)}m` : `${formatFixed(hours, 0, locale)}h`;
}

export function formatSamplingStatus(intervalMs: number, locale?: string): string {
  // The server reports 0 while the native monitor is idle and samples only on request.
  if (intervalMs <= 0) return translateCurrent("Sampling on demand");
  if (intervalMs < 1_000) {
    return translateCurrent("Sampling every {ms} ms", {
      ms: formatFixed(Math.round(intervalMs), 0, locale),
    });
  }
  const seconds = intervalMs / 1_000;
  const duration = seconds.toLocaleString(locale ?? getFormattingLocale(), {
    maximumFractionDigits: 1,
  });
  return seconds === 1
    ? translateCurrent("Sampling every {seconds} second", { seconds: duration })
    : translateCurrent("Sampling every {seconds} seconds", { seconds: duration });
}
