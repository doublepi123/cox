import type { UsageSummaryInput } from "@t3tools/contracts";
import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { channelTotals, groupedChannels, type ChannelRow } from "./usageChannelMetrics";
import { metrics, trendLabel, trendValue, type TrendMetric } from "./channelSeries";
import { ChannelTrend } from "./ChannelTrend";

export function ChannelOverview({
  rows,
  window,
  hour12,
}: {
  readonly rows: readonly ChannelRow[];
  readonly window: UsageSummaryInput;
  readonly hour12: boolean;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const [metric, setMetric] = useState<TrendMetric>("attempts");
  const [expanded, setExpanded] = useState(true);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [query, setQuery] = useState("");
  const total = channelTotals(rows);
  const available = rows.every((row) => row.channel.timeline !== undefined);
  const environments = new Set(rows.map((row) => row.environment.environmentId));
  const ranked = groupedChannels(rows, "channel")
    .sort(
      (a, b) =>
        b.channel.totalTokens - a.channel.totalTokens ||
        b.channel.attempts - a.channel.attempts ||
        a.key.localeCompare(b.key),
    )
    .map(({ key, title, channel, environment, members }) => ({
      key,
      members,
      name: [
        title,
        channel.instanceId,
        channel.serviceName !== title ? channel.serviceName : null,
        environments.size > 1 ? environment.label : null,
      ]
        .filter(Boolean)
        .join(" · "),
    }));
  const selected = ranked.filter((group) => chosen.includes(group.key));
  const comparison = selected.length ? selected : ranked.slice(0, 5);
  if (!selected.length && ranked.length > 5)
    comparison.push({
      key: "other",
      name: t("Other"),
      members: ranked.slice(5).flatMap((group) => group.members),
    });
  const options = ranked.filter((item) =>
    item.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="mb-5 space-y-3">
      <div
        role="group"
        aria-label={t("Channel trends")}
        className="grid grid-cols-2 gap-1 border-y py-2 @2xl/channels:grid-cols-5"
      >
        {metrics.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={available && metric === key}
            disabled={!available}
            onClick={() => {
              setMetric(key);
              setExpanded(true);
            }}
            className={cn(
              "min-w-0 rounded-lg px-3 py-2 text-left enabled:hover:bg-muted/70 @max-2xl/channels:py-1.5 @max-2xl/channels:last:col-span-2 @max-2xl/channels:last:flex @max-2xl/channels:last:items-center @max-2xl/channels:last:justify-between",
              available && metric === key && "bg-muted",
            )}
          >
            <span className="block text-xs text-muted-foreground">{t(label)}</span>
            <span className="block text-xl font-semibold tabular-nums wrap-anywhere">
              {trendLabel(trendValue(total, key), key, locale)}
            </span>
            {key === "cost" && total.pricedAttempts < total.reportedAttempts && (
              <span className="text-xs text-orange-800 dark:text-orange-300">
                {t("{count} unpriced", { count: total.reportedAttempts - total.pricedAttempts })}
              </span>
            )}
          </button>
        ))}
      </div>
      {available ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium">
              <button
                className="inline-flex min-h-8 items-center gap-1"
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {t("Channel trends")}
                <ChevronDownIcon className={cn("size-4", !expanded && "-rotate-90")} />
              </button>
            </h3>
            {expanded && ranked.length > 1 && (
              <details className="max-w-full text-xs open:w-full">
                <summary className="cursor-pointer py-1 text-muted-foreground hover:text-foreground">
                  {selected.length
                    ? t("Comparing {count} channels", { count: selected.length })
                    : ranked.length > 5
                      ? t("Top 5 by tokens + other")
                      : t("Compare channels")}
                </summary>
                <div className="flex flex-wrap items-center gap-2 py-2">
                  <input
                    type="search"
                    aria-label={t("Find a channel")}
                    placeholder={t("Find a channel")}
                    className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  <button
                    type="button"
                    className="min-h-8 underline"
                    onClick={() => {
                      setChosen([]);
                      setQuery("");
                    }}
                  >
                    {t("Automatic selection")}
                  </button>
                </div>
                <p className="text-muted-foreground">
                  {t("Select up to five channels. Only the chart changes.")}
                </p>
                <div className="grid max-h-48 overflow-auto @xl/channels:grid-cols-2">
                  {options.length === 0 && <p className="py-2">{t("No matching channels")}</p>}
                  {options.map(({ name, key }) => {
                    const checked = chosen.includes(key);
                    return (
                      <label
                        key={key}
                        className="flex min-h-9 items-center gap-2 pr-2 wrap-anywhere"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && selected.length >= 5}
                          onChange={() =>
                            setChosen([
                              ...selected
                                .filter((item) => item.key !== key)
                                .map((item) => item.key),
                              ...(checked ? [] : [key]),
                            ])
                          }
                        />
                        {name}
                      </label>
                    );
                  })}
                </div>
              </details>
            )}
          </div>
          {expanded && (
            <ChannelTrend
              key={`${window.sinceTime ?? window.sinceDay}:${window.untilTime ?? window.untilDay}`}
              comparison={comparison}
              metric={metric}
              window={window}
              hour12={hour12}
            />
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("Channel history is unavailable for this selection.")}
        </p>
      )}
    </div>
  );
}
