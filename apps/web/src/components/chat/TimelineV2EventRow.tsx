import { useTranslation } from "../../i18n";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { WorkLogBlock } from "./WorkLog";
import { use, useState } from "react";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const { t } = useTranslation();
  const { item, visibility } = row.projectedItem;
  const compactKey = `subagent-compact:${item.runId ?? "runless"}:${item.providerTurnId ?? item.id}`;
  const compactEntries = ctx.workGroupViewState.expandedEntries;
  const [subagentCompact, setSubagentCompact] = useState(() => compactEntries.has(compactKey));
  const toggleSubagentCompact = () => {
    const next = !subagentCompact;
    if (next) compactEntries.add(compactKey);
    else compactEntries.delete(compactKey);
    ctx.onToggleWorkEntry(compactKey, !next);
    setSubagentCompact(next);
  };
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    return (
      <WorkLogBlock continues={row.continuesWorkLog}>
        {row.agentBatch && row.agentBatch.total > 1 ? (
          <div
            data-subagent-batch-summary
            className="ms-7 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-1 pb-0.5 text-2xs text-muted-foreground"
          >
            <span className="font-medium text-secondary-label">{t("Subagents")}</span>
            <span className="tabular-nums">
              {t("{completed}/{total} completed", {
                completed: row.agentBatch.completed,
                total: row.agentBatch.total,
              })}
            </span>
            {row.agentBatch.remaining > 0 ? (
              <span className="text-info tabular-nums">
                {t("{count} remaining", { count: row.agentBatch.remaining })}
              </span>
            ) : null}
            <button
              type="button"
              aria-pressed={subagentCompact}
              onClick={toggleSubagentCompact}
              className="ms-auto min-h-6 rounded px-1.5 font-medium hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {subagentCompact ? t("Comfortable view") : t("Compact view")}
            </button>
          </div>
        ) : null}
        <div data-subagent-batch>
          {(row.subagents ?? [row.projectedItem]).map((projectedItem) => (
            <V2LifecycleRow
              key={projectedItem.item.id}
              environmentId={ctx.activeThreadEnvironmentId}
              item={projectedItem.item}
              projectedItem={projectedItem}
              compact={subagentCompact}
              runs={ctx.runs}
              onOpenThread={ctx.onOpenThread}
            />
          ))}
        </div>
        {disclosure ? (
          <button
            type="button"
            aria-expanded={disclosure.expanded}
            data-scroll-anchor-ignore
            onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
            className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            {disclosure.expanded
              ? t("Hide completed tasks")
              : t("Show {count} completed", { count: disclosure.count })}
            <Chevron aria-hidden className="size-3.5 shrink-0" />
          </button>
        ) : null}
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }

  return (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      stoppedBy={row.stoppedBy}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
}
