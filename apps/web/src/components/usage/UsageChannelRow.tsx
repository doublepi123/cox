import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { channelName, firstOutput, meanLatency, type ChannelGroup } from "./usageChannelMetrics";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import { ChannelDetails, ChannelFailureBreakdown } from "./ChannelDetails";

function duration(value: number | null) {
  if (value === null) return "—";
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)} ms`;
}

export function UsageChannelRow({
  row,
  totalTokens,
  multipleEnvironments,
}: {
  readonly row: ChannelGroup;
  readonly totalTokens: number;
  readonly multipleEnvironments: boolean;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState(false);
  const { channel: c, environment } = row;
  const name = row.instanceName ?? c.instanceId;
  const share = totalTokens && c.reportedAttempts ? c.totalTokens / totalTokens : null;
  const unpriced = c.reportedAttempts - c.pricedAttempts;
  const rate = c.attempts ? c.successes / c.attempts : null;
  const upstream =
    c.failures && c.attempts > c.successes && (c.failures.upstreamError || !c.failures.unknown)
      ? t("Upstream errors: {count}", { count: formatCount(c.failures.upstreamError, locale) })
      : null;
  const model = c.logicalModelId ? `${c.logicalModelId} → ${c.model}` : c.model;
  const grouped = row.members.length > 1;
  const groupedModel = row.by === "model" && grouped;
  const secondary = groupedModel
    ? t("{count} routes", { count: row.members.length })
    : row.by === "model"
      ? channelName(c)
      : [
          grouped ? t("{count} models", { count: row.members.length }) : model,
          c.channelName || c.channelId ? c.serviceName : null,
          multipleEnvironments ? environment.label : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <tbody className="border-b border-border/60 @max-3xl/channels:block">
      <tr className="relative cursor-pointer hover:bg-muted/40 focus-within:bg-muted/40 *:px-2 *:py-3 @max-3xl/channels:grid @max-3xl/channels:grid-cols-3 @max-3xl/channels:items-center @max-3xl/channels:gap-y-1 @max-3xl/channels:py-2 @max-3xl/channels:text-center @max-3xl/channels:*:py-0">
        <th scope="row" className="min-w-0 text-left font-normal @max-3xl/channels:col-span-3">
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={[row.title, groupedModel ? null : name, secondary, upstream]
              .filter(Boolean)
              .join(" · ")}
            onClick={() => setExpanded(!expanded)}
            className="block w-full min-w-0 text-left after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring @max-3xl/channels:pr-6"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate font-semibold" title={row.title}>
                {row.title}
              </span>
              {!groupedModel && (
                <span className="inline-flex max-w-[45%] shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: c.provider
                        ? PROVIDER_PRESENTATION[c.provider].color
                        : "currentColor",
                    }}
                  />
                  <span className="truncate">{name}</span>
                </span>
              )}
            </span>
            <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
              <span className="truncate" title={secondary}>
                {secondary}
              </span>
              {upstream && (
                <span
                  className={c.failures?.upstreamError ? "text-destructive-foreground" : undefined}
                >
                  {upstream}
                </span>
              )}
            </span>
            <ChevronDownIcon
              className={cn(
                "absolute right-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground @max-3xl/channels:top-5",
                expanded && "rotate-180",
              )}
            />
          </button>
        </th>
        <td className="font-semibold">
          {c.reportedAttempts ? formatTokens(c.totalTokens, locale) : "—"}
          {share !== null && (
            <div className="mt-0.5 flex items-center justify-end gap-1.5 text-xs font-normal text-muted-foreground @max-3xl/channels:justify-center">
              <div
                aria-hidden
                className="h-1 w-12 min-w-0 overflow-hidden rounded-full bg-border @max-3xl/channels:w-6"
              >
                <div
                  className="h-full rounded-full bg-blue-700 dark:bg-blue-400"
                  style={{ width: `${share * 100}%`, minWidth: share > 0 ? 1 : 0 }}
                />
              </div>
              {share > 0 && share < 0.01 ? "<1%" : formatPercent(share, 1, locale)}
            </div>
          )}
        </td>
        <td className="font-semibold wrap-anywhere">
          {c.pricedAttempts ? formatUsd(c.costUsd, locale) : "—"}
          {unpriced > 0 && (
            <div className="mt-0.5 text-xs font-normal text-orange-800 dark:text-orange-300">
              {t("{count} unpriced", { count: formatCount(unpriced, locale) })}
            </div>
          )}
        </td>
        <td>
          {rate === null ? (
            "—"
          ) : (
            <Badge variant={rate === 1 ? "success" : "secondary"}>
              {formatPercent(rate, 1, locale)}
            </Badge>
          )}
          <div className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">
            {formatCount(c.successes, locale)} / {formatCount(c.attempts, locale)}
          </div>
        </td>
        <td className="font-semibold @max-3xl/channels:col-span-3 @max-3xl/channels:text-xs @3xl/channels:pr-9!">
          <span className="font-normal text-muted-foreground @3xl/channels:hidden">
            {t("First output / mean")}{" "}
          </span>
          {duration(firstOutput(c))} / {duration(meanLatency(c))}
        </td>
      </tr>
      {expanded && (
        <tr className="@max-3xl/channels:block">
          <td colSpan={5} className="space-y-2 bg-muted/40 p-3 text-left @max-3xl/channels:block">
            {grouped && <ChannelFailureBreakdown channel={c} />}
            {!grouped ? (
              <ChannelDetails channel={c} instanceName={name} />
            ) : (
              <div className="max-h-80 divide-y overflow-auto">
                {row.members.map(({ channel: item, environment: env, instanceName }) => (
                  <details
                    className="py-2"
                    key={JSON.stringify([
                      env.environmentId,
                      item.provider,
                      item.instanceId,
                      item.serviceId,
                      item.channelId,
                      item.logicalModelId,
                      item.model,
                    ])}
                  >
                    <summary className="cursor-pointer text-xs leading-6 wrap-anywhere">
                      <span className="font-medium">
                        {row.by === "model"
                          ? `${channelName(item)} · ${instanceName ?? item.instanceId}`
                          : item.logicalModelId
                            ? `${item.logicalModelId} → ${item.model}`
                            : item.model}
                      </span>
                      {multipleEnvironments ? ` · ${env.label}` : ""} ·{" "}
                      {formatCount(item.successes, locale)} / {formatCount(item.attempts, locale)} ·{" "}
                      {item.reportedAttempts ? formatTokens(item.totalTokens, locale) : "—"}{" "}
                      {t("Tokens")} · {item.pricedAttempts ? formatUsd(item.costUsd, locale) : "—"}{" "}
                      · {duration(firstOutput(item))} / {duration(meanLatency(item))}
                    </summary>
                    <ChannelDetails channel={item} instanceName={instanceName ?? item.instanceId} />
                  </details>
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </tbody>
  );
}
