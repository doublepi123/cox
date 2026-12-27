import type { UsageSummaryInput } from "@t3tools/contracts";
import { useState } from "react";
import { useFormattingLocale, useTranslation } from "../../i18n";
import {
  channelPeriods,
  channelSeries,
  metrics,
  trendLabel,
  type TrendMetric,
} from "./channelSeries";
import type { ChannelRow } from "./usageChannelMetrics";

export interface Comparison {
  readonly key: string;
  readonly name: string;
  readonly members: readonly ChannelRow[];
}

const colors = ["#3975e9", "#0d9488", "#d97706", "#9964d6", "#d44577", "#8391a5"];

export function ChannelTrend({
  comparison,
  metric,
  window,
  hour12,
}: {
  readonly comparison: readonly Comparison[];
  readonly metric: TrendMetric;
  readonly window: UsageSummaryInput;
  readonly hour12: boolean;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const [cursor, setCursor] = useState<number | null>(null);
  const periods = channelPeriods(window);
  const series = comparison.map((item, i) => ({
    ...item,
    color: colors[i],
    values: channelSeries(item.members, periods, metric),
  }));
  const values = series.flatMap((line) => line.values.filter((v) => v !== null));
  if (!periods.length || !values.length)
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t("No measurements for this metric.")}
      </p>
    );
  const max = metric === "success" ? 1 : Math.max(...values) || 1;
  const last = periods.length - 1;
  const latest = periods.findLastIndex((_, i) =>
    series.some(
      (line) => line.values[i] != null && (metric !== "attempts" || line.values[i] !== 0),
    ),
  );
  const index = Math.min(last, cursor ?? (latest < 0 ? last : latest));
  const hourly = window.resolution === "hour";
  const formatter = new Intl.DateTimeFormat(
    locale,
    hourly
      ? { timeZone: window.timeZone, hour: "numeric", minute: "2-digit", hour12 }
      : { timeZone: "UTC", month: "short", day: "numeric" },
  );
  const label = (i: number) => formatter.format(new Date(periods[i]!));
  const current = hourly
    ? new Intl.DateTimeFormat(locale, {
        timeZone: window.timeZone,
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12,
        timeZoneName: "shortOffset",
      }).format(new Date(periods[index]!))
    : label(index);
  const x = (i: number) => (last ? (i * 900) / last : 450);
  const y = (v: number) => 146 - (v * 138) / max;
  const title = t(metrics.find(([key]) => key === metric)![1]);
  return (
    <figure aria-label={title} className="space-y-2 text-xs tabular-nums">
      <div className="flex gap-3 pe-1.5">
        <div className="flex h-40 flex-col justify-between py-0.5 text-right text-muted-foreground">
          {[max, max / 2, 0].map((v) => (
            <span key={v}>
              {metric === "attempts" && !Number.isInteger(v) ? "" : trendLabel(v, metric, locale)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-40 focus-within:ring-2 focus-within:ring-ring">
            <svg
              className="h-full w-full overflow-visible"
              viewBox="0 0 900 156"
              preserveAspectRatio="none"
              aria-hidden
            >
              {[0, max / 2, max].map((v) => (
                <line
                  key={v}
                  x1={0}
                  x2={900}
                  y1={y(v)}
                  y2={y(v)}
                  stroke="currentColor"
                  opacity=".12"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {series.map((line) => (
                <path
                  key={line.key}
                  d={line.values
                    .map((v, i) =>
                      v === null
                        ? ""
                        : `${line.values[i - 1] == null ? "M" : "L"}${x(i)} ${y(v)} l0.01 0`,
                    )
                    .join(" ")}
                  fill="none"
                  stroke={line.color}
                  strokeWidth="2.25"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <line
                x1={x(index)}
                x2={x(index)}
                y1={4}
                y2={150}
                stroke="currentColor"
                strokeDasharray="3 3"
                opacity=".4"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {series.map(({ key, color, values: points }) => {
              const v = points[index];
              return v == null ? null : (
                <span
                  key={key}
                  aria-hidden
                  className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-background"
                  style={{
                    backgroundColor: color,
                    left: `${x(index) / 9}%`,
                    top: `${(y(v) / 156) * 100}%`,
                  }}
                />
              );
            })}
            <input
              type="range"
              min={0}
              max={last}
              value={index}
              aria-label={t("Inspect time period")}
              aria-valuetext={current}
              className="absolute inset-0 h-full w-full cursor-crosshair opacity-0"
              onPointerMove={(event) => {
                if (event.pointerType !== "mouse") return;
                const box = event.currentTarget.getBoundingClientRect();
                setCursor(
                  Math.max(
                    0,
                    Math.min(last, Math.round(((event.clientX - box.left) / box.width) * last)),
                  ),
                );
              }}
              onChange={(event) => setCursor(event.currentTarget.valueAsNumber)}
            />
          </div>
          <div className="flex justify-between text-muted-foreground">
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <span
                key={f}
                className={f === 0.25 || f === 0.75 ? "@max-md/channels:hidden" : undefined}
              >
                {label(Math.round(last * f))}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="space-y-1.5">
        <div className="font-medium">
          {title} · {current}
        </div>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-1 @md/channels:grid-cols-2 @3xl/channels:grid-cols-3">
          {series.map(({ key, name, color, values: points }) => (
            <li key={key} className="flex min-w-0 items-center gap-1.5">
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
              <span title={name} className="truncate text-muted-foreground">
                {name}
              </span>
              <span className="ms-auto font-medium">
                {trendLabel(points[index] ?? null, metric, locale)}
              </span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}
