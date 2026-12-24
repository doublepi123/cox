import {
  omoDagCounts,
  type OmoDagFilter,
  type OmoDagRun,
  type OmoDagRunStatus,
} from "@t3tools/client-runtime/state/omoDag";
import type { ServerProvider } from "@t3tools/contracts";
import { formatWorkflowDuration } from "@t3tools/shared/orchestrationTiming";
import {
  ArrowUpRightIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CornerDownRightIcon,
  CornerUpLeftIcon,
  LayersIcon,
  ListIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from "lucide-react";
import { useId, type ReactNode } from "react";

import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  defaultOmoDagRunExpanded,
  omoDagCompletedCount,
  omoDagRunTitle,
  resolveOmoDagRunDependencies,
  type OmoDagScope,
} from "./OmoDagPanel.overview.logic";

export type GraphPresentation = "graph" | "list";

const RUN_STATUS = {
  pending: "Pending",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} as const satisfies Record<OmoDagRunStatus, string>;

const RUN_STATUS_TONE = {
  pending: "bg-muted text-muted-foreground",
  running: "bg-info/10 text-info",
  paused: "bg-warning/10 text-warning",
  completed: "bg-success/10 text-success",
  failed: "bg-destructive/10 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
} as const satisfies Record<OmoDagRunStatus, string>;

const FILTER_LABEL = {
  all: "All",
  running: "Running",
  waiting: "Waiting",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
} as const satisfies Record<OmoDagFilter, string>;

const FILTERS = [
  "all",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "skipped",
] as const satisfies ReadonlyArray<OmoDagFilter>;

function runTimestamp(timestamp: number, locale: string | undefined): string | null {
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function RunStatusPill({ status }: { readonly status: OmoDagRunStatus }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-3xs font-medium whitespace-nowrap",
        RUN_STATUS_TONE[status],
      )}
    >
      {t(RUN_STATUS[status])}
    </span>
  );
}

export function CompletedCount({ run }: { readonly run: OmoDagRun }) {
  const { t } = useTranslation();
  const completed = run.nodes.filter((node) => node.state === "completed").length;
  return (
    <span
      className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground"
      aria-label={t("{completed} of {total} graph nodes completed", {
        completed,
        total: run.nodes.length,
      })}
    >
      {completed}/{run.nodes.length}
    </span>
  );
}

export function GraphPresentationToggle({
  view,
  onChange,
  className,
}: {
  readonly view: GraphPresentation;
  readonly onChange: (view: GraphPresentation) => void;
  readonly className?: string;
}) {
  const { t } = useTranslation();
  const buttonClass =
    "inline-flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded px-3 text-2xs whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring sm:size-7 sm:flex-none sm:gap-0 sm:px-0";
  return (
    <div
      className={cn("flex shrink-0 rounded-md bg-muted/65 p-0.5", className)}
      role="group"
      aria-label={t("Graph presentation")}
    >
      <button
        type="button"
        className={cn(
          buttonClass,
          view === "graph"
            ? "bg-card text-foreground shadow-xs"
            : "text-muted-foreground hover:text-foreground",
        )}
        aria-label={t("Graph view")}
        title={t("Graph view")}
        aria-pressed={view === "graph"}
        onClick={() => onChange("graph")}
      >
        <WorkflowIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="sm:sr-only">{t("Graph view")}</span>
      </button>
      <button
        type="button"
        className={cn(
          buttonClass,
          view === "list"
            ? "bg-card text-foreground shadow-xs"
            : "text-muted-foreground hover:text-foreground",
        )}
        aria-label={t("List view")}
        title={t("List view")}
        aria-pressed={view === "list"}
        onClick={() => onChange("list")}
      >
        <ListIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="sm:sr-only">{t("List view")}</span>
      </button>
    </div>
  );
}

function ScopeToggle({
  scope,
  onChange,
}: {
  readonly scope: OmoDagScope;
  readonly onChange: (scope: OmoDagScope) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="grid grid-cols-2 rounded-lg bg-muted/60 p-0.5"
      role="group"
      aria-label={t("Task scope")}
    >
      {(["session", "turn"] as const).map((candidate) => (
        <button
          key={candidate}
          type="button"
          className={cn(
            "min-h-10 cursor-pointer rounded-md px-2 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 sm:text-2xs",
            scope === candidate
              ? "bg-card text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
          aria-pressed={scope === candidate}
          onClick={() => onChange(candidate)}
        >
          {t(candidate === "session" ? "Whole session" : "Current turn")}
        </button>
      ))}
    </div>
  );
}

function StatusFilters({
  counts,
  filter,
  onChange,
}: {
  readonly counts: ReturnType<typeof omoDagCounts>;
  readonly filter: OmoDagFilter;
  readonly onChange: (filter: OmoDagFilter) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1 py-0.5"
      role="group"
      aria-label={t("Filter tasks by status")}
    >
      {FILTERS.map((candidate) => {
        const count = candidate === "all" ? counts.total : counts[candidate];
        return (
          <button
            key={candidate}
            type="button"
            className={cn(
              "inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-2xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring sm:min-h-6 sm:px-2",
              filter === candidate
                ? "border-foreground/20 bg-foreground text-background shadow-xs"
                : "border-border/70 bg-card/60 text-muted-foreground hover:border-foreground/20 hover:text-foreground",
            )}
            aria-pressed={filter === candidate}
            onClick={() => onChange(candidate)}
          >
            {t(FILTER_LABEL[candidate])}
            <span
              className={cn("tabular-nums", filter === candidate ? "opacity-75" : "opacity-60")}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SessionProgress({
  runs,
  poolCount,
}: {
  readonly runs: ReadonlyArray<OmoDagRun>;
  readonly poolCount: number;
}) {
  const { t } = useTranslation();
  const counts = omoDagCounts(runs);
  const completed = omoDagCompletedCount(runs);
  const percentage = counts.total === 0 ? 0 : Math.round((completed / counts.total) * 100);
  return (
    <div className="relative overflow-hidden rounded-lg border border-border/65 bg-gradient-to-br from-primary/[0.055] via-card to-info/[0.035] px-2.5 py-2 shadow-xs">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p className="min-w-0 truncate text-2xs font-medium text-muted-foreground">
          {t("Session progress")}
        </p>
        <p className="shrink-0 text-3xs text-muted-foreground">
          {t("Task pools")}
          <span className="ml-1 tabular-nums text-foreground">{poolCount}</span>
        </p>
      </div>
      <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-2xs text-muted-foreground">
        <span className="shrink-0 text-lg font-semibold leading-none tracking-tight tabular-nums text-foreground">
          {completed}
        </span>
        <span className="shrink-0 tabular-nums">/ {counts.total}</span>
        <span className="min-w-0 truncate">{t("Completed")}</span>
        <span className="ml-auto shrink-0 tabular-nums text-3xs">{percentage}%</span>
      </p>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={t("Session progress")}
        aria-valuemin={0}
        aria-valuemax={counts.total}
        aria-valuenow={completed}
        data-omo-dag-session-progress
      >
        <div
          className="h-full rounded-full bg-gradient-to-r from-primary to-info transition-[width] duration-300"
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
}

function RunGroup({
  run,
  allRuns,
  providers,
  expanded,
  onToggle,
  onOpen,
  renderContent,
}: {
  readonly run: OmoDagRun;
  readonly allRuns: ReadonlyArray<OmoDagRun>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (runId: string, nodeId?: string) => void;
  readonly renderContent: () => ReactNode;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const contentId = useId();
  const title = omoDagRunTitle(run);
  const counts = omoDagCounts([run]);
  const completed = omoDagCompletedCount([run]);
  const percentage = counts.total === 0 ? 0 : Math.round((completed / counts.total) * 100);
  const timestamp = runTimestamp(run.updatedAt, locale);
  const durationMs = run.durationMs ?? run.updatedAt - run.createdAt;
  const provider = providers.find((candidate) => candidate.instanceId === run.providerInstanceId);
  const providerEntry = deriveProviderInstanceEntries(providers).find(
    (candidate) => candidate.instanceId === run.providerInstanceId,
  );
  const providerLabel =
    providerEntry?.displayName ?? (run.driver === "omp" ? t("Oh My Pi") : "OMO");
  const { upstreamLinks, downstreamLinks, dependentImpact } = resolveOmoDagRunDependencies(
    run,
    allRuns,
  );
  return (
    <article
      className="min-w-0 overflow-hidden rounded-xl border border-border/70 bg-card/70 shadow-xs transition-colors focus-within:border-foreground/25"
      data-omo-dag-run={run.id}
      data-state={run.status}
    >
      <div className="min-w-0 px-2.5 pt-2.5 pb-2">
        <div className="flex min-w-0 items-start gap-2">
          <ProviderInstanceIcon
            driverKind={provider?.driver ?? run.driver}
            displayName={providerLabel}
            accentColor={providerEntry?.accentColor}
            acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
            showBadge={providerEntry?.accentColor !== undefined}
            badgeContent="none"
            className="mt-0.5 size-6 shrink-0"
            iconClassName="size-5"
          />
          <div className="min-w-0 flex-1">
            <button
              type="button"
              className="group flex w-full min-w-0 cursor-pointer items-start gap-1 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t("Open task pool {title}", { title })}
              title={title}
              onClick={() => onOpen(run.id)}
            >
              <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-semibold break-words text-foreground [overflow-wrap:anywhere] group-hover:text-primary">
                {title}
              </span>
              <ArrowUpRightIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary"
              />
            </button>
            {title !== run.name ? (
              <span
                className="mt-0.5 block truncate text-2xs font-normal text-muted-foreground"
                title={run.name}
              >
                {run.name}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="-mr-1 inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:size-7"
            aria-label={t(expanded ? "Collapse task pool {title}" : "Expand task pool {title}", {
              title,
            })}
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={onToggle}
          >
            {expanded ? (
              <ChevronDownIcon aria-hidden className="size-4" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-4" />
            )}
          </button>
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-1 text-3xs text-muted-foreground">
          <RunStatusPill status={run.status} />
          <span className="ml-auto shrink-0 text-2xs font-medium tabular-nums text-foreground">
            {completed}/{counts.total}
          </span>
          <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="min-w-0 max-w-full truncate" title={providerLabel}>
              {providerLabel}
            </span>
            {timestamp === null ? null : (
              <time className="whitespace-nowrap" dateTime={new Date(run.updatedAt).toISOString()}>
                {t("Updated {time}", { time: timestamp })}
              </time>
            )}
            {Number.isFinite(durationMs) && durationMs >= 0 ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <ClockIcon aria-hidden className="size-3" />
                {formatWorkflowDuration(durationMs, t)}
              </span>
            ) : null}
          </span>
        </div>
        <div
          className="mt-1.5 ml-1 h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={t("Progress for {title}", { title })}
          aria-valuemin={0}
          aria-valuemax={counts.total}
          aria-valuenow={completed}
        >
          <div
            className="h-full rounded-full bg-success transition-[width] duration-300"
            style={{ width: `${percentage}%` }}
          />
        </div>
        {upstreamLinks.length > 0 ? (
          <ul
            className="mt-1.5 ml-1 space-y-1 border-l border-primary/25 pl-2"
            aria-label={t("Upstream tasks")}
          >
            {upstreamLinks.map(({ dependentNode, sourceRun, sourceNode }) => (
              <li key={dependentNode.id} className="min-w-0 text-2xs">
                <button
                  type="button"
                  className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-muted-foreground outline-none hover:bg-primary/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={t("Open upstream task {label}", { label: sourceNode.label })}
                  data-omo-dag-upstream={`${run.id}:${dependentNode.id}`}
                  onClick={() => onOpen(sourceRun.id, sourceNode.id)}
                >
                  <CornerUpLeftIcon aria-hidden className="size-3 shrink-0 text-primary" />
                  <span className="max-w-24 shrink-0 truncate" title={dependentNode.label}>
                    {dependentNode.label}
                  </span>
                  <span aria-hidden className="shrink-0 opacity-50">
                    ←
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {omoDagRunTitle(sourceRun)} · {sourceNode.label}
                  </span>
                  <RunStatusPill status={sourceRun.status} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {downstreamLinks.length > 0 ? (
          <div className="mt-1.5 ml-1 min-w-0">
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-3xs text-muted-foreground">
              <span className="shrink-0 font-medium text-foreground">{t("Downstream impact")}</span>
              <span className="min-w-0 break-words">
                {t("Total {total} dependent nodes across {runs} task pools ({direct} direct)", {
                  total: dependentImpact.dependentNodes,
                  runs: dependentImpact.dependentRuns,
                  direct: downstreamLinks.length,
                })}
              </span>
            </p>
            <ul
              className="mt-1 space-y-1 border-l border-info/30 pl-2"
              aria-label={t("Downstream tasks")}
            >
              {downstreamLinks.map(({ sourceNode, dependentRun, dependentNode }) => (
                <li key={`${dependentRun.id}:${dependentNode.id}`} className="min-w-0 text-2xs">
                  <button
                    type="button"
                    className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-muted-foreground outline-none hover:bg-info/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={t("Open downstream task {label}", { label: dependentNode.label })}
                    data-omo-dag-downstream={`${run.id}:${sourceNode.id}:${dependentRun.id}:${dependentNode.id}`}
                    onClick={() => onOpen(dependentRun.id, dependentNode.id)}
                  >
                    <CornerDownRightIcon aria-hidden className="size-3 shrink-0 text-info" />
                    <span className="max-w-24 shrink-0 truncate" title={sourceNode.label}>
                      {sourceNode.label}
                    </span>
                    <span aria-hidden className="shrink-0 opacity-50">
                      →
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {omoDagRunTitle(dependentRun)} · {dependentNode.label}
                    </span>
                    <RunStatusPill status={dependentRun.status} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {run.truncated ? (
          <p className="mt-2 flex w-full min-w-0 items-start gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-2xs leading-4 font-medium text-warning-foreground">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 break-words">
              {t("This graph is truncated. Some nodes may be omitted.")}
            </span>
          </p>
        ) : null}
      </div>
      {expanded ? (
        <div id={contentId} className="min-w-0 border-t border-border/60 bg-muted/10">
          {renderContent()}
        </div>
      ) : null}
    </article>
  );
}

export function OmoDagSessionOverview({
  allRuns,
  scopedRuns,
  visibleRuns,
  providers,
  scope,
  filter,
  view,
  expansion,
  onScopeChange,
  onFilterChange,
  onViewChange,
  onToggleRun,
  onOpenRun,
  renderRun,
}: {
  readonly allRuns: ReadonlyArray<OmoDagRun>;
  readonly scopedRuns: ReadonlyArray<OmoDagRun>;
  readonly visibleRuns: ReadonlyArray<OmoDagRun>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly scope: OmoDagScope;
  readonly filter: OmoDagFilter;
  readonly view: GraphPresentation;
  readonly expansion: Readonly<Record<string, boolean>>;
  readonly onScopeChange: (scope: OmoDagScope) => void;
  readonly onFilterChange: (filter: OmoDagFilter) => void;
  readonly onViewChange: (view: GraphPresentation) => void;
  readonly onToggleRun: (runId: string, expanded: boolean) => void;
  readonly onOpenRun: (runId: string, nodeId?: string) => void;
  readonly renderRun: (run: OmoDagRun, index: number) => ReactNode;
}) {
  const { t } = useTranslation();
  const counts = omoDagCounts(scopedRuns);
  const newestCompletedRunId =
    scopedRuns.length > 0 && scopedRuns.every((run) => run.status === "completed")
      ? scopedRuns[0]!.id
      : undefined;
  return (
    <div className="min-w-0 px-2.5 pb-2.5" data-omo-dag-overview>
      <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center">
        <select
          className="h-11 min-w-0 flex-1 cursor-pointer rounded-lg border border-border/70 bg-card px-2.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-7 sm:rounded-md sm:px-2"
          aria-label={t("Dependency run")}
          value="all"
          onChange={(event) => {
            if (event.target.value !== "all") onOpenRun(event.target.value);
          }}
        >
          <option value="all">{t("All tasks")}</option>
          {scopedRuns.map((run) => (
            <option key={run.id} value={run.id}>
              {omoDagRunTitle(run)}
            </option>
          ))}
        </select>
        <GraphPresentationToggle view={view} onChange={onViewChange} className="w-full sm:w-auto" />
      </div>
      <div className="mt-2">
        <SessionProgress runs={scopedRuns} poolCount={scopedRuns.length} />
      </div>
      <div className="mt-2">
        <ScopeToggle scope={scope} onChange={onScopeChange} />
      </div>
      <div className="mt-1">
        <StatusFilters counts={counts} filter={filter} onChange={onFilterChange} />
      </div>
      {scopedRuns.length === 0 ? (
        <div className="mt-2 rounded-xl border border-dashed border-border/80 px-4 py-8 text-center">
          <LayersIcon aria-hidden className="mx-auto size-5 text-muted-foreground" />
          <p className="mt-2 text-xs font-medium text-foreground">{t("No tasks in this turn")}</p>
          <p className="mt-1 text-2xs text-muted-foreground">
            {t("Task pools from earlier turns are still in the whole session.")}
          </p>
          <button
            type="button"
            className="mt-3 min-h-10 cursor-pointer rounded-md px-3 text-2xs font-medium text-primary outline-none hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onScopeChange("session")}
          >
            {t("Show whole session")}
          </button>
        </div>
      ) : visibleRuns.length === 0 ? (
        <div className="mt-2 rounded-xl border border-dashed border-border/80 px-4 py-8 text-center">
          <CheckCircleIcon aria-hidden className="mx-auto size-5 text-muted-foreground" />
          <p className="mt-2 text-xs font-medium text-foreground">{t("No matching task pools")}</p>
          <button
            type="button"
            className="mt-3 min-h-10 cursor-pointer rounded-md px-3 text-2xs font-medium text-primary outline-none hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onFilterChange("all")}
          >
            {t("Show all statuses")}
          </button>
        </div>
      ) : (
        <div className="mt-1.5 space-y-1.5" data-omo-dag-run-list>
          {visibleRuns.map((run, index) => {
            const expanded =
              expansion[run.id] ??
              (filter !== "all" ||
                defaultOmoDagRunExpanded(run) ||
                run.id === newestCompletedRunId);
            return (
              <RunGroup
                key={run.id}
                run={run}
                allRuns={allRuns}
                providers={providers}
                expanded={expanded}
                onToggle={() => onToggleRun(run.id, expanded)}
                onOpen={onOpenRun}
                renderContent={() => renderRun(run, index)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
