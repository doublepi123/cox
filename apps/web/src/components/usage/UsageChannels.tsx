import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import {
  channelColumns,
  channelKey,
  channelTotals,
  matchingChannels,
  groupedChannels,
  sortChannels,
  type ChannelGrouping,
  type ChannelRow,
  type ChannelSort,
  type ChannelColumn,
} from "./usageChannelMetrics";
import { UsageChannelRow } from "./UsageChannelRow";
import type { UsageSummaryInput } from "@t3tools/contracts";
import { ChannelOverview } from "./ChannelOverview";
import type { TrendMetric } from "./channelSeries";

const pageSize = 12;
const columns: readonly ChannelColumn[] = ["name", "tokens", "cost", "success", "latency"];

export function UsageChannels({
  rows,
  metric,
  trend,
  onTrendChange,
  multipleEnvironments,
  window,
  hour12 = false,
  pending = false,
  incomplete = false,
}: {
  readonly rows: readonly ChannelRow[];
  readonly metric: "tokens" | "cost";
  readonly trend?: TrendMetric;
  readonly onTrendChange?: (metric: TrendMetric) => void;
  readonly multipleEnvironments: boolean;
  readonly window?: UsageSummaryInput;
  readonly hour12?: boolean;
  readonly pending?: boolean;
  readonly incomplete?: boolean;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const top = useRef<HTMLDivElement>(null);
  const [by, setBy] = useState<ChannelGrouping>("channel");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [service, setService] = useState("");
  const [model, setModel] = useState("");
  const [issues, setIssues] = useState(false);
  const [page, setPage] = useState(0);
  const [manual, setManual] = useState<ChannelSort | null>(null);
  const [previousMetric, setPreviousMetric] = useState(metric);
  if (previousMetric !== metric) {
    setPreviousMetric(metric);
    setManual(null);
    setPage(0);
  }
  const sources = new Map(
    [...Map.groupBy(rows, ({ channel }) => channel.instanceId)].map(([id, group]) => {
      const names = new Set(group.map((row) => row.instanceName ?? id));
      return [id, { provider: group[0]?.channel.provider, label: [...names].join(" / ") }] as const;
    }),
  );
  const source = sources.has(selected) ? selected : "";
  const sort = manual ?? { column: metric, ascending: false };
  const services = new Map(rows.map(({ channel: c }) => [c.serviceId, c.serviceName]));
  const models = new Set(rows.map(({ channel: c }) => c.logicalModelId ?? c.model));
  const serviceId = services.has(service) ? service : "";
  const modelId = models.has(model) ? model : "";
  const matches = matchingChannels(rows, { source, query }).filter(
    ({ channel: c }) =>
      (!serviceId || serviceId === c.serviceId) &&
      (!modelId || modelId === (c.logicalModelId ?? c.model)) &&
      (!issues || (c.attempts > 0 && c.successes / c.attempts < 0.95)),
  );
  const view = sortChannels(groupedChannels(matches, by), sort);
  const total = channelTotals(matches);
  const pages = Math.max(1, Math.ceil(view.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = view.slice(current * pageSize, (current + 1) * pageSize);
  const tokens = total.reportedAttempts ? formatTokens(total.totalTokens, locale) : "—";
  const cost = total.pricedAttempts ? formatUsd(total.costUsd, locale) : "—";
  const changeSource = (value: string) => {
    setSelected(value);
    setPage(0);
  };
  const changeSort = (column: ChannelColumn) => {
    setManual({
      column,
      ascending:
        sort.column === column ? !sort.ascending : column === "name" || column === "success",
    });
    setPage(0);
  };
  const controls = pages > 1 && (
    <div className="flex items-center justify-end gap-2 text-xs tabular-nums">
      {[-1, 1].map((step) => {
        const Icon = step < 0 ? ChevronLeftIcon : ChevronRightIcon;
        return (
          <button
            key={step}
            type="button"
            aria-label={t(step < 0 ? "Previous page" : "Next page")}
            className="flex size-9 items-center justify-center rounded-md hover:bg-muted disabled:opacity-40"
            disabled={current + step < 0 || current + step >= pages}
            onClick={() => {
              setPage(current + step);
              top.current?.scrollIntoView({ block: "start" });
            }}
          >
            <Icon className="size-4" />
          </button>
        );
      })}
    </div>
  );
  if (!rows.length)
    return (
      <section aria-busy={pending} className="space-y-2">
        <h2 className="text-base font-semibold">{t("Model channels")}</h2>
        <p role="status" className="py-10 text-center text-sm text-muted-foreground">
          {pending
            ? t("Refreshing channel usage…")
            : incomplete
              ? t("Some environments could not report channel usage.")
              : t(
                  "No channel attempts in this selection. Try a longer period or another provider.",
                )}
        </p>
      </section>
    );
  return (
    <section aria-busy={pending} className="@container/channels min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold">{t("Model channels")}</h2>
          <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
            {t("{channels} channels · {models} models", {
              channels: formatCount(new Set(matches.map(channelKey)).size, locale),
              models: formatCount(
                new Set(matches.map(({ channel }) => channel.logicalModelId ?? channel.model)).size,
                locale,
              ),
            })}
          </span>
        </div>
        {sources.size > 1 &&
          (sources.size <= 3 && [...sources.values()].map((s) => s.label).join("").length <= 16 ? (
            <div className="max-w-full overflow-x-auto">
              <ToggleGroup
                aria-label={t("Channel source")}
                value={[`:${source}`]}
                onValueChange={(values) => {
                  if (values[0]) changeSource(values[0].slice(1));
                }}
              >
                <Toggle value=":">{t("All sources")}</Toggle>
                {[...sources].map(([id, { provider, label }]) => (
                  <Toggle key={id} value={`:${id}`}>
                    <span
                      aria-hidden
                      className="size-2 rounded-full"
                      style={{
                        backgroundColor: provider
                          ? PROVIDER_PRESENTATION[provider].color
                          : "currentColor",
                      }}
                    />
                    {label}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
          ) : (
            <select
              aria-label={t("Channel source")}
              className="h-9 max-w-full rounded-md border bg-background px-2 text-sm"
              value={source}
              onChange={(e) => changeSource(e.target.value)}
            >
              <option value="">{t("All sources")}</option>
              {[...sources.keys()].toSorted().map((id) => (
                <option key={id} value={id}>
                  {sources.get(id)?.label}
                </option>
              ))}
            </select>
          ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {services.size > 1 && (
          <select
            className="h-9 min-w-24 max-w-full flex-1 rounded-md border bg-background px-2 text-sm @xl/channels:max-w-48"
            value={serviceId}
            aria-label={t("Model service")}
            onChange={(e) => {
              setService(e.target.value);
              setPage(0);
            }}
          >
            <option value="">{t("All services")}</option>
            {[...services].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        {models.size > 1 && (
          <select
            className="h-9 min-w-24 max-w-full flex-1 rounded-md border bg-background px-2 text-sm @xl/channels:max-w-48"
            value={modelId}
            aria-label={t("Model")}
            onChange={(e) => {
              setModel(e.target.value);
              setPage(0);
            }}
          >
            <option value="">{t("All models")}</option>
            {[...models].toSorted().map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          aria-pressed={issues}
          onClick={() => {
            setIssues(!issues);
            setPage(0);
          }}
          className="h-9 rounded-md border px-2 text-xs hover:bg-muted aria-pressed:border-foreground/40 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
        >
          {t("Success below 95%")}
        </button>
        <input
          type="search"
          aria-label={t("Search channels or models")}
          placeholder={t("Search channels or models")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          className="h-9 min-w-0 flex-auto basis-44 rounded-md border bg-background px-3 text-sm @max-md/channels:basis-full"
        />
        {(query || source || issues || serviceId || modelId) && (
          <button
            type="button"
            className="text-xs underline"
            onClick={() => {
              setQuery("");
              setModel("");
              setService("");
              setIssues(false);
              changeSource("");
            }}
          >
            {t("Clear filters")}
          </button>
        )}
      </div>
      {pending && <p role="status">{t("Refreshing channel usage…")}</p>}
      {incomplete && <p role="status">{t("Some environments could not report channel usage.")}</p>}
      <p className="mb-3 flex items-start gap-1.5 text-xs text-muted-foreground">
        <InfoIcon aria-hidden className="size-4 shrink-0" />
        {t(
          "Success rate measures how often attempts finish normally, not service availability. Cancellations and interruptions lower it too.",
        )}
      </p>
      {window && view.length > 0 && (
        <ChannelOverview
          rows={matches}
          window={window}
          hour12={hour12}
          trend={trend}
          onTrendChange={onTrendChange}
        />
      )}
      <div ref={top} className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          aria-label={t("Group by")}
          value={[by]}
          onValueChange={([value]) => {
            if (value === "channel" || value === "model") {
              setBy(value);
              setPage(0);
            }
          }}
        >
          <Toggle value="channel">{t("By channel")}</Toggle>
          <Toggle value="model">{t("By model")}</Toggle>
        </ToggleGroup>
        {pages > 1 && (
          <div className="flex items-center gap-2 text-xs tabular-nums">
            {current + 1} / {pages}
            {controls}
          </div>
        )}
      </div>
      <label className="flex items-center justify-between gap-2 border-y py-1 text-xs text-muted-foreground @md/channels:hidden">
        {t("Sort channels")}
        <select
          className="h-9 min-w-0 bg-background text-foreground"
          value={`${sort.column}-${sort.ascending}`}
          onChange={(event) => {
            const value = event.target.value;
            const column = columns.find((key) => value.startsWith(`${key}-`));
            if (column) {
              setManual({ column, ascending: value.endsWith("-true") });
              setPage(0);
            }
          }}
        >
          {columns.flatMap((column) =>
            [false, true].map((ascending) => (
              <option key={`${column}-${ascending}`} value={`${column}-${ascending}`}>
                {t(column === "latency" ? "Mean latency" : channelColumns[column])}{" "}
                {ascending ? "↑" : "↓"}
              </option>
            )),
          )}
        </select>
      </label>
      <table className="w-full table-fixed text-right text-sm tabular-nums @max-3xl/channels:block">
        <thead className="border-y text-xs text-muted-foreground @max-3xl/channels:block @max-md/channels:sr-only @max-md/channels:invisible">
          <tr className="@max-3xl/channels:flex @max-3xl/channels:flex-wrap @max-3xl/channels:justify-between">
            {columns.map((column) => {
              const active = sort.column === column;
              return (
                <th
                  key={column}
                  aria-sort={active ? (sort.ascending ? "ascending" : "descending") : "none"}
                  className={cn(
                    "font-medium @3xl/channels:px-2",
                    column === "name" && "text-left @3xl/channels:w-[36%]",
                    column === "latency" && "@3xl/channels:w-[21%] @3xl/channels:pr-8",
                    active && "text-foreground",
                  )}
                >
                  <button
                    type="button"
                    className="inline-flex min-h-9 items-center gap-0.5 hover:text-foreground"
                    onClick={() => changeSort(column)}
                    title={column === "latency" ? t("Sort by mean latency") : undefined}
                  >
                    {t(channelColumns[column])}
                    <ChevronDownIcon
                      className={cn(
                        "size-3.5",
                        active ? sort.ascending && "rotate-180" : "opacity-50",
                      )}
                    />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        {visible.map((row) => {
          return (
            <UsageChannelRow
              key={`${by}:${row.key}`}
              row={row}
              multipleEnvironments={multipleEnvironments}
              totalTokens={total.totalTokens}
            />
          );
        })}
        {!view.length && (
          <tbody>
            <tr>
              <td colSpan={5} className="py-5 text-center text-muted-foreground">
                {t("No matching channels")}
              </td>
            </tr>
          </tbody>
        )}
        {view.length > 0 && (
          <tfoot className="border-b bg-muted/50 font-semibold @max-3xl/channels:block">
            <tr className="*:px-2 *:py-2 @max-3xl/channels:grid @max-3xl/channels:grid-cols-3 @max-3xl/channels:items-center @max-3xl/channels:text-center">
              <th className="text-left @max-3xl/channels:col-span-3">
                {t("View total ({count})", { count: view.length })}
              </th>
              <td>{tokens}</td>
              <td className="wrap-anywhere">{cost}</td>
              <td>
                {total.attempts ? formatPercent(total.successes / total.attempts, 1, locale) : "—"}
                <div className="text-xs font-normal text-muted-foreground">
                  {formatCount(total.successes, locale)} / {formatCount(total.attempts, locale)}
                </div>
              </td>
              <td className="pr-8! @max-3xl/channels:hidden">—</td>
            </tr>
          </tfoot>
        )}
      </table>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-xs tabular-nums">
          {current + 1} / {pages}
          {controls}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        {t(
          "Upstream attempts are shown separately, not added to transcript totals. Costs include only priced attempts with reported usage.",
        )}
      </p>
    </section>
  );
}
