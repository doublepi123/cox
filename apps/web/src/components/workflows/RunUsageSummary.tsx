import { ChartNoAxesColumnIcon, ChevronRightIcon, CircleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { formatThreadUsageCost, formatThreadUsageTokens } from "../chat/ThreadUsageAmount";
import { Badge } from "../ui/badge";
import type { WorkflowActivityUsage, WorkflowActivityUsageSummary } from "./workflowActivity.logic";
import { workflowModelName } from "./workflowModelName";

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;
type UsageModel = WorkflowActivityUsageSummary["models"][number];
type UsageAmount = UsageModel["amount"];
type UsageIssue = WorkflowActivityUsageSummary["issues"][number];

interface ModelView {
  readonly key: string;
  readonly name: string;
  readonly color: string;
  readonly amount: UsageAmount;
  readonly steps: readonly WorkflowActivityUsage[];
  readonly panelId: string;
}

const UNKNOWN_MODEL_KEY = "\u0000unknown";

const MODEL_COLORS = [
  "light-dark(#2563df, #78abff)",
  "light-dark(#8950d3, #c196ff)",
  "light-dark(#a2580a, #f7bc65)",
  "light-dark(#078571, #4edbbd)",
  "light-dark(#c43b6b, #f78fb3)",
  "light-dark(#5b6b82, #9fb0c7)",
  "light-dark(#3a7d44, #7dd48a)",
  "light-dark(#b04a2a, #ff9a74)",
] as const;

const ISSUE_KEYS: Readonly<Record<UsageIssue["reason"], string>> = {
  missing: "{step}: usage unavailable.",
  partial: "{step}: incomplete usage.",
  cancelled: "{step}: cancelled with incomplete usage.",
  failed: "{step}: failed with incomplete usage.",
  running: "{step}: still running.",
  unpriced: "{step}: estimate unavailable.",
};

const ROW_GRID =
  "grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,0.9fr)_12px] items-center gap-x-2 @sm/activity:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1.05fr)_minmax(0,0.95fr)_12px] @sm/activity:gap-x-3";
const BAR_LABEL = "w-[72px] shrink-0 text-muted-foreground @sm/activity:w-[80px]";
const STAT_SUB =
  "block min-h-[1.1em] break-words text-[10.5px] leading-tight text-muted-foreground @sm/activity:text-2xs";
const ROW_SUB =
  "block break-words text-[10.5px] leading-tight text-muted-foreground @sm/activity:text-2xs";

type Formatters = Record<
  "exact" | "percent" | "rate" | "ratioSmall" | "ratioLarge",
  Intl.NumberFormat
>;

const formattersByLocale = new Map<string, Formatters>();

const formattersFor = (locale: string | undefined): Formatters => {
  const cacheKey = locale ?? "";
  const cached = formattersByLocale.get(cacheKey);
  if (cached !== undefined) return cached;
  const formatters: Formatters = {
    exact: new Intl.NumberFormat(locale),
    percent: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    rate: new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }),
    ratioSmall: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    ratioLarge: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
  };
  formattersByLocale.set(cacheKey, formatters);
  return formatters;
};

const modelKey = (model: string | null): string => model ?? UNKNOWN_MODEL_KEY;

const displayNamesOf = (models: readonly UsageModel[], unknown: string): readonly string[] => {
  const readable = models.map((entry) => workflowModelName(entry.model) ?? unknown);
  const counts = new Map<string, number>();
  for (const name of readable) counts.set(name, (counts.get(name) ?? 0) + 1);
  return readable.map((name, index) => {
    const raw = models[index]?.model ?? null;
    return (counts.get(name) ?? 0) > 1 && raw !== null ? `${name} (${raw})` : name;
  });
};

const selectedTokens = (amount: UsageAmount, includeCached: boolean): number | null => {
  if (amount.tokens === null) return null;
  return includeCached
    ? amount.tokens
    : Math.max(0, amount.tokens - (amount.cachedInputTokens ?? 0));
};

const formatExact = (value: number, locale: string | undefined): string =>
  formattersFor(locale).exact.format(value);

const formatPercent = (value: number, locale: string | undefined): string =>
  `${formattersFor(locale).percent.format(value)}%`;
const formatRate = (value: number, locale: string | undefined): string =>
  `$${formattersFor(locale).rate.format(value)}`;

const formatRatio = (value: number, locale: string | undefined): string => {
  const formatters = formattersFor(locale);
  return (value >= 10 ? formatters.ratioLarge : formatters.ratioSmall).format(value);
};

const rateText = (amount: UsageAmount, locale: string | undefined, gt: Translate): string => {
  const rate = amount.rate;
  if (rate === null) return gt("Unknown");
  const read = rate.cacheReadCostPerMillionTokens;
  const write = rate.cacheWriteCostPerMillionTokens;
  return [
    `${gt("Uncached input")} ${formatRate(rate.inputCostPerMillionTokens, locale)}`,
    `${gt("Cache reads")} ${read === undefined ? gt("Unknown") : formatRate(read, locale)}`,
    `${gt("Cache writes")} ${write === undefined ? gt("Unknown") : formatRate(write, locale)}`,
    `${gt("Output")} ${formatRate(rate.outputCostPerMillionTokens, locale)}`,
  ].join(" · ");
};

const shareOf = (value: number | null, total: number | null): number | null => {
  if (value === null || total === null) return null;
  if (total > 0) return value / total;
  return value <= 0 ? 0 : null;
};

const shareText = (share: number | null, locale: string | undefined): string =>
  share === null ? "—" : formatPercent(share * 100, locale);

const orderedSteps = (
  steps: readonly WorkflowActivityUsage[],
  includeCached: boolean,
): readonly WorkflowActivityUsage[] =>
  [...steps].sort((left, right) => {
    const leftTokens = selectedTokens(left.amount, includeCached) ?? -1;
    const rightTokens = selectedTokens(right.amount, includeCached) ?? -1;
    if (leftTokens !== rightTokens) return rightTokens - leftTokens;
    return left.step.localeCompare(right.step);
  });

function LegendItem({
  model,
  value,
}: {
  readonly model: ModelView;
  readonly value?: string | undefined;
}) {
  return (
    <li className="inline-flex min-w-0 max-w-full items-center gap-1">
      <i
        aria-hidden
        className="size-2 shrink-0 rounded-[2px]"
        style={{ backgroundColor: model.color }}
      />
      <span className="min-w-0 break-words">{model.name}</span>
      {value === undefined ? null : (
        <span className="shrink-0 font-medium tabular-nums text-foreground">{value}</span>
      )}
    </li>
  );
}

function UsageIssues({
  issues,
  className,
}: {
  readonly issues: readonly UsageIssue[];
  readonly className?: string | undefined;
}) {
  const { t: gt } = useTranslation();
  if (issues.length === 0) return null;
  return (
    <div
      className={cn(
        "flex items-start gap-2 border-t border-warning/25 bg-warning/8 px-3.5 py-2.5 text-xs leading-relaxed text-warning-foreground @sm/activity:px-4",
        className,
      )}
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <ul className="min-w-0 space-y-0.5">
        {issues.map((issue) => (
          <li key={issue.step} className="break-words">
            {gt(ISSUE_KEYS[issue.reason], {
              step: issue.step.trim() === "" ? gt("Unknown") : issue.step,
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function BreakdownGrid({
  amount,
  className,
}: {
  readonly amount: UsageAmount;
  readonly className?: string | undefined;
}) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const items = [
    { label: gt("Uncached input"), value: amount.uncachedInputTokens },
    { label: gt("Cache reads"), value: amount.cachedInputTokens },
    { label: gt("Cache writes"), value: amount.cacheWriteTokens },
    { label: gt("Output"), value: amount.outputTokens },
  ];
  return (
    <div className={cn("grid grid-cols-2 gap-px bg-border/50 @sm/activity:grid-cols-4", className)}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-card px-3.5 py-2.5 @sm/activity:px-4">
          <div className="text-2xs text-muted-foreground">{item.label}</div>
          <div className="mt-0.5 break-words text-[13px] font-semibold tabular-nums @sm/activity:text-sm">
            {item.value === null ? gt("Unknown") : formatExact(item.value, locale)}
          </div>
        </div>
      ))}
    </div>
  );
}

function UsageHeader({
  partial,
  reportedAgentsText,
  mutedIcon = false,
}: {
  readonly partial: boolean;
  readonly reportedAgentsText: string | null;
  readonly mutedIcon?: boolean | undefined;
}) {
  const { t: gt } = useTranslation();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <ChartNoAxesColumnIcon
        aria-hidden
        className={cn("size-[17px] shrink-0", mutedIcon && "text-muted-foreground")}
      />
      <h2 className="text-base font-semibold leading-6 tracking-[0.2px]">{gt("Run usage")}</h2>
      {partial ? (
        <Badge size="sm" variant="warning">
          {gt("Partial")}
        </Badge>
      ) : null}
      {reportedAgentsText === null ? null : (
        <span className="text-2xs text-muted-foreground @sm/activity:text-xs">
          {reportedAgentsText}
        </span>
      )}
    </div>
  );
}

function TokenToggle({
  includeCached,
  onChange,
}: {
  readonly includeCached: boolean;
  readonly onChange: (includeCached: boolean) => void;
}) {
  const { t: gt } = useTranslation();
  const options = [
    { include: true, label: gt("All tokens") },
    { include: false, label: gt("Exclude cache reads") },
  ] as const;
  return (
    <div
      role="group"
      aria-label={gt("Usage tokens")}
      className="inline-flex shrink-0 items-center rounded-[10px] border border-border bg-muted/60 p-0.5"
    >
      {options.map((option) => {
        const active = includeCached === option.include;
        return (
          <button
            key={option.label}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.include)}
            className={cn(
              "h-7 rounded-md px-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring @sm/activity:px-2.5",
              active
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  muted = false,
  title,
}: {
  readonly label: string;
  readonly value: string;
  readonly sub: string | null;
  readonly muted?: boolean | undefined;
  readonly title?: string | undefined;
}) {
  return (
    <div className="min-w-0 border-l border-border px-2 first:border-l-0 first:pl-0 last:pr-0 @sm/activity:px-4">
      <dt className="text-2xs leading-tight text-muted-foreground @sm/activity:text-xs">{label}</dt>
      <dd className="m-0 min-w-0">
        <span
          className={cn(
            "block break-words text-xl font-semibold leading-[1.45] tracking-[-0.7px] @sm/activity:text-2xl",
            muted && "text-base leading-[2.15] text-muted-foreground @sm/activity:text-lg",
          )}
          title={title}
        >
          {value}
        </span>
        <span className={STAT_SUB}>{sub}</span>
      </dd>
    </div>
  );
}

function ShareRow({
  label,
  models,
  values,
  total,
}: {
  readonly label: string;
  readonly models: readonly ModelView[];
  readonly values: readonly (number | null)[];
  readonly total: number | null;
}) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  if (models.length === 0) return null;
  if (total === null) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-[11px] @sm/activity:text-xs">
        <span className={BAR_LABEL}>{label}</span>
        <span className="min-w-0 text-muted-foreground">{gt("Unknown")}</span>
      </div>
    );
  }
  const shares = models.map((model, index) => {
    const value = values[index] ?? null;
    return {
      model,
      share: shareOf(value, total),
      width: value === null || total <= 0 || value <= 0 ? 0 : (value / total) * 100,
    };
  });
  const track = (
    <div
      role="img"
      aria-label={`${label}: ${shares.map(({ model, share }) => `${model.name} ${shareText(share, locale)}`).join(", ")}`}
      className="flex h-[7px] min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
    >
      {shares.map(({ model, width }) =>
        width > 0 ? (
          <span
            key={model.key}
            className="h-full shrink-0"
            style={{ width: `${width}%`, backgroundColor: model.color }}
          />
        ) : null,
      )}
    </div>
  );
  if (models.length <= 2) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-[11px] @sm/activity:text-xs">
        <span className={BAR_LABEL}>{label}</span>
        <strong
          className="w-11 shrink-0 text-right font-semibold tabular-nums @sm/activity:w-14"
          style={{ color: models[0]?.color }}
        >
          {shareText(shares[0]?.share ?? null, locale)}
        </strong>
        {track}
        {models[1] === undefined ? null : (
          <strong
            className="w-11 shrink-0 font-semibold tabular-nums @sm/activity:w-14"
            style={{ color: models[1].color }}
          >
            {shareText(shares[1]?.share ?? null, locale)}
          </strong>
        )}
      </div>
    );
  }
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2 text-[11px] @sm/activity:text-xs">
        <span className={BAR_LABEL}>{label}</span>
        {track}
      </div>
      <ul className="mt-1 flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 pl-[80px] text-2xs text-muted-foreground @sm/activity:pl-[88px]">
        {shares.map(({ model, share }) => (
          <LegendItem key={model.key} model={model} value={shareText(share, locale)} />
        ))}
      </ul>
    </div>
  );
}

function StepTable({
  steps,
  includeCached,
}: {
  readonly steps: readonly WorkflowActivityUsage[];
  readonly includeCached: boolean;
}) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const ordered = orderedSteps(steps, includeCached);
  if (ordered.length === 0) return null;
  return (
    <div className="mt-3 min-w-0 overflow-x-auto">
      <table className="w-full border-collapse text-left text-2xs @sm/activity:text-xs">
        <thead>
          <tr className="border-b border-border/60 text-muted-foreground">
            <th scope="col" className="py-1.5 pr-2 font-medium">
              {gt("Step")}
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              {gt("Usage tokens")}
            </th>
            <th
              scope="col"
              className="hidden px-2 py-1.5 text-right font-medium @sm/activity:table-cell"
            >
              {gt("Cache reads")}
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              {gt("Agent reported")}
            </th>
            <th scope="col" className="py-1.5 pl-2 text-right font-medium">
              <span className="block">{gt("Cost")}</span>
              <span className="block text-3xs font-normal text-muted-foreground">
                {gt("Estimated")}
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((step) => {
            const amount = step.amount;
            const tokens = selectedTokens(amount, includeCached);
            const reported = amount.reportedCostUsd;
            const cacheReads =
              amount.cachedInputTokens === null
                ? gt("Unknown")
                : formatExact(amount.cachedInputTokens, locale);
            return (
              <tr key={step.step} className="border-b border-border/40 align-top last:border-b-0">
                <td className="py-1.5 pr-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                    <span className="min-w-0 break-words">{step.step}</span>
                    {amount.partial || amount.reportedPartial ? (
                      <span className="text-3xs text-warning-foreground">{gt("Partial")}</span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block text-3xs text-muted-foreground @sm/activity:hidden">
                    {gt("Cache reads")} {cacheReads}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">
                  {tokens === null ? gt("Unknown") : formatExact(tokens, locale)}
                </td>
                <td className="hidden whitespace-nowrap px-2 py-1.5 text-right tabular-nums @sm/activity:table-cell">
                  {cacheReads}
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">
                  {reported === null ? gt("Not reported") : formatThreadUsageCost(reported)}
                </td>
                <td className="py-1.5 pl-2 text-right tabular-nums">
                  {amount.costUsd !== null ? (
                    <span className="block whitespace-nowrap">
                      {formatThreadUsageCost(amount.costUsd)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{gt("Unknown")}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ModelRow({
  model,
  includeCached,
  costTotal,
  isOpen,
  onToggle,
}: {
  readonly model: ModelView;
  readonly includeCached: boolean;
  readonly costTotal: number | null;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const { name, color, amount, steps } = model;
  const stepCount = steps.length;
  const stepCountText =
    stepCount === 1
      ? gt("{count} step", { count: stepCount })
      : gt("{count} steps", { count: stepCount });
  const partial = amount.partial || amount.reportedPartial;
  const tokens = selectedTokens(amount, includeCached);
  const cost = amount.costUsd;
  const reported = amount.reportedCostUsd;
  const rawRatio =
    reported !== null &&
    cost !== null &&
    cost > 0 &&
    !amount.partial &&
    !amount.reportedPartial &&
    !amount.unpriced
      ? reported / cost
      : null;
  const comparison = [
    rawRatio === null ? null : gt("{ratio}× estimate", { ratio: formatRatio(rawRatio, locale) }),
    amount.reportedPartial ? gt("Partial") : null,
  ].filter((value): value is string => value !== null);
  const costShare =
    cost !== null && costTotal !== null && costTotal > 0 && !amount.unpriced
      ? shareOf(cost, costTotal)
      : null;
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? model.panelId : undefined}
        aria-label={gt("Show steps for {model}", { model: name })}
        onClick={onToggle}
        className={cn(
          ROW_GRID,
          "w-full px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @sm/activity:px-4",
          isOpen && "bg-muted/20",
        )}
      >
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <i
              aria-hidden
              className="size-2.5 shrink-0 rounded-[2px]"
              style={{ backgroundColor: color }}
            />
            <span className="min-w-0 break-words text-xs font-medium @sm/activity:text-[13px]">
              {name}
            </span>
          </span>
          <span className="mt-0.5 block pl-4 text-[10.5px] leading-tight text-muted-foreground @sm/activity:text-2xs">
            {stepCountText}
            {partial ? ` · ${gt("Partial")}` : null}
          </span>
        </span>
        <span className="min-w-0 text-right">
          <span
            className="block break-words text-[17px] font-semibold leading-tight tracking-[-0.2px] @sm/activity:text-lg"
            style={tokens === null ? undefined : { color }}
          >
            {tokens === null ? gt("Unknown") : formatThreadUsageTokens(tokens, locale, 2)}
          </span>
          <span className={ROW_SUB}>{tokens === null ? null : formatExact(tokens, locale)}</span>
        </span>
        <span className="hidden min-w-0 text-right @sm/activity:block">
          <span
            className={cn(
              "block break-words text-[13px] font-semibold leading-tight",
              reported === null &&
                "text-2xs font-normal text-muted-foreground @sm/activity:text-xs",
            )}
          >
            {reported === null ? gt("Not reported") : formatThreadUsageCost(reported)}
          </span>
          <span className={ROW_SUB}>{comparison.join(" · ")}</span>
        </span>
        <span className="min-w-0 text-right">
          <span
            className={cn(
              "block break-words text-[13px] font-semibold leading-tight",
              cost === null && "text-2xs font-normal text-muted-foreground @sm/activity:text-xs",
            )}
          >
            {cost === null ? gt("Unknown") : formatThreadUsageCost(cost)}
          </span>
          <span className={ROW_SUB}>
            {costShare === null
              ? cost === null
                ? null
                : gt("Estimated")
              : shareText(costShare, locale)}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            isOpen && "rotate-90",
          )}
        />
      </button>
      {isOpen ? (
        <div
          id={model.panelId}
          className="border-t border-border/50 bg-muted/20 px-3.5 pb-3.5 pt-3 @sm/activity:px-4"
        >
          <BreakdownGrid amount={amount} className="overflow-hidden" />
          <div className="mt-2.5 space-y-1 text-2xs leading-relaxed text-muted-foreground @sm/activity:text-xs">
            <p className="min-w-0 break-words">
              <span className="font-medium text-foreground/80">{gt("Rates per 1M tokens")}</span>
              {": "}
              {rateText(amount, locale, gt)}
            </p>
            <p className="min-w-0 break-words">
              <span className="font-medium text-foreground/80">{gt("Agent reported")}</span>
              {": "}
              {reported === null ? gt("Not reported") : formatThreadUsageCost(reported)}
              {comparison.length > 0 ? ` · ${comparison.join(" · ")}` : null}
            </p>
            {amount.unpriced ? (
              <p className="min-w-0 break-words">{gt("Only priced usage is included.")}</p>
            ) : null}
          </div>
          <StepTable steps={steps} includeCached={includeCached} />
        </div>
      ) : null}
    </div>
  );
}

export function RunUsageSummary({ usage }: { readonly usage: WorkflowActivityUsageSummary }) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const baseId = useId();
  const [includeCached, setIncludeCached] = useState(true);
  const [openModels, setOpenModels] = useState<ReadonlySet<string>>(() => new Set<string>());

  const unknown = gt("Model unknown");
  const names = displayNamesOf(usage.models, unknown);
  const modelViews: readonly ModelView[] = usage.models.map((entry, index) => ({
    key: modelKey(entry.model),
    name: names[index] ?? unknown,
    color: MODEL_COLORS[index % MODEL_COLORS.length] ?? MODEL_COLORS[0],
    amount: entry.amount,
    steps: entry.steps,
    panelId: `${baseId}-model-${index}`,
  }));
  const partial = usage.partial || usage.reportedPartial;
  const reportedAgentsText =
    usage.totalAgents > 0 && usage.reportedAgents < usage.totalAgents
      ? gt("{reported} of {total} agents reported", {
          reported: usage.reportedAgents,
          total: usage.totalAgents,
        })
      : null;
  const hasUsage =
    usage.tokens !== null ||
    usage.costUsd !== null ||
    usage.reportedCostUsd !== null ||
    modelViews.length > 0;
  const hasBreakdown =
    usage.uncachedInputTokens !== null ||
    usage.cachedInputTokens !== null ||
    usage.cacheWriteTokens !== null ||
    usage.outputTokens !== null;

  if (!hasUsage) {
    return (
      <section
        aria-label={gt("Run usage")}
        className="min-w-0 px-3.5 py-3 tabular-nums @sm/activity:px-4"
      >
        <UsageHeader partial={partial} reportedAgentsText={reportedAgentsText} mutedIcon />
        {usage.issues.length > 0 ? (
          <div className="mt-2 overflow-hidden rounded-lg border border-warning/25 bg-warning/8">
            <UsageIssues issues={usage.issues} className="border-t-0" />
          </div>
        ) : null}
      </section>
    );
  }

  const totalTokens = selectedTokens(usage, includeCached);
  const tokenValues = modelViews.map((model) => selectedTokens(model.amount, includeCached));
  const costValues = modelViews.map((model) => model.amount.costUsd);
  const costTotal = usage.unpriced ? null : usage.costUsd;
  const hitRateValue =
    usage.cacheReadPercent === null ? gt("Unknown") : formatPercent(usage.cacheReadPercent, locale);
  const cacheReadsValue =
    usage.cachedInputTokens === null
      ? gt("Unknown")
      : formatThreadUsageTokens(usage.cachedInputTokens, locale, 2);
  const costValue = usage.costUsd === null ? gt("Unknown") : formatThreadUsageCost(usage.costUsd);
  const exactTotal = totalTokens === null ? null : formatExact(totalTokens, locale);
  const compactTotal =
    totalTokens === null ? gt("Unknown") : formatThreadUsageTokens(totalTokens, locale, 2);
  const totalLabel = includeCached ? gt("Total tokens") : gt("Exclude cache reads");

  const toggleModel = (key: string) => {
    setOpenModels((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const cardContent = modelViews.length > 0 || hasBreakdown || usage.issues.length > 0;

  return (
    <section
      aria-label={gt("Run usage")}
      className="min-w-0 px-3.5 py-3 text-[13px] tabular-nums @sm/activity:px-4"
    >
      <header className="mb-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
        <UsageHeader partial={partial} reportedAgentsText={reportedAgentsText} />
        <TokenToggle includeCached={includeCached} onChange={setIncludeCached} />
      </header>

      <dl className="mb-4 grid grid-cols-[1.15fr_1fr_1fr]">
        <Stat
          label={totalLabel}
          value={compactTotal}
          sub={exactTotal}
          muted={totalTokens === null}
          title={exactTotal === null ? undefined : `${exactTotal} ${gt("Usage tokens")}`}
        />
        <Stat
          label={gt("Cache hit rate")}
          value={hitRateValue}
          sub={`${gt("Cache reads")} ${cacheReadsValue}`}
        />
        <Stat
          label={gt("Configured estimate")}
          value={costValue}
          sub={gt("Not a bill")}
          muted={usage.costUsd === null}
          title={usage.costUsd === null ? undefined : costValue}
        />
      </dl>

      {cardContent ? (
        <div className="overflow-hidden rounded-[10px] border border-border bg-card">
          {modelViews.length > 0 ? (
            <>
              <div className="px-3.5 pb-3.5 pt-3 @sm/activity:px-4">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <h3 className="text-[13px] font-medium">{gt("Model share")}</h3>
                  <ul className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
                    {modelViews.map((model) => (
                      <LegendItem key={model.key} model={model} />
                    ))}
                  </ul>
                </div>
                <div className="mt-2.5 space-y-2">
                  <ShareRow
                    label={gt("Usage tokens")}
                    models={modelViews}
                    values={tokenValues}
                    total={totalTokens}
                  />
                  <ShareRow
                    label={gt("Estimated cost")}
                    models={modelViews}
                    values={costValues}
                    total={costTotal}
                  />
                </div>
              </div>
              <div
                className={cn(
                  ROW_GRID,
                  "border-y border-border/60 bg-muted/30 px-3.5 py-1.5 text-2xs leading-tight text-muted-foreground @sm/activity:px-4",
                )}
              >
                <span className="min-w-0 break-words">{gt("Model / step")}</span>
                <span className="min-w-0 break-words text-right">{totalLabel}</span>
                <span className="hidden min-w-0 break-words text-right @sm/activity:block">
                  {gt("Agent reported")}
                </span>
                <span className="min-w-0 break-words text-right">{gt("Configured estimate")}</span>
                <span aria-hidden />
              </div>
              <div>
                {modelViews.map((model) => (
                  <ModelRow
                    key={model.key}
                    model={model}
                    includeCached={includeCached}
                    costTotal={costTotal}
                    isOpen={openModels.has(model.key)}
                    onToggle={() => toggleModel(model.key)}
                  />
                ))}
              </div>
            </>
          ) : null}
          {hasBreakdown ? (
            <BreakdownGrid
              amount={usage}
              className={modelViews.length > 0 ? "border-t border-border/60" : undefined}
            />
          ) : null}
          <UsageIssues
            issues={usage.issues}
            className={modelViews.length === 0 && !hasBreakdown ? "border-t-0" : undefined}
          />
        </div>
      ) : null}

      <footer className="mt-2.5 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 text-[10.5px] leading-relaxed text-muted-foreground @sm/activity:text-2xs">
        <p className="min-w-0 max-w-[65ch] break-words">
          {[
            gt("Estimates use configured rates. Agent reports are shown separately."),
            includeCached ? null : gt("Excluding cache reads does not change cost."),
            usage.unpriced ? gt("Only priced usage is included.") : null,
          ]
            .filter((value): value is string => value !== null)
            .join(" ")}
        </p>
        {modelViews.length > 0 ? (
          <p className="min-w-0 shrink-0 break-words">{gt("Expand a model to see steps.")}</p>
        ) : null}
      </footer>
    </section>
  );
}
