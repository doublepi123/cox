import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadUsagePrices } from "@t3tools/client-runtime/state/thread-usage";
import { Atom } from "effect/reactivity";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useMemo } from "react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { Button } from "../ui/button";
import {
  formatThreadUsageTokens,
  hasThreadUsageAmount,
  ThreadUsageAmountView,
} from "../chat/ThreadUsageAmount";
import {
  buildTaskUsageBreakdown,
  taskUsageBudgetState,
  taskUsageCoverage,
  type TaskUsageExecution,
  type TaskUsageRunRow,
  type TaskUsageThreadLoad,
} from "./taskUsage.logic";

export interface TaskUsageProps {
  readonly canCorrect?: (execution: TaskUsageExecution) => boolean;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly executions: readonly TaskUsageExecution[];
  readonly budget: number | null;
  readonly onCorrect?: ((threadId: ThreadId, messageId: string) => void) | undefined;
  readonly onOpen: (threadId: ThreadId, messageId: string) => void;
}

const STAGE_LABELS: Record<string, string> = {
  initial: "Initial attempt",
  steering_restart: "Steering restart",
  retry: "Retry",
  provider_recovery: "Provider recovery",
};

function RunRow({
  run,
  threadTitle,
  budget,
  onCorrect,
  onOpen,
}: {
  readonly run: TaskUsageRunRow;
  readonly threadTitle: string;
  readonly budget: number | null;
  readonly onCorrect?: ((threadId: ThreadId, messageId: string) => void) | undefined;
  readonly onOpen: (threadId: ThreadId, messageId: string) => void;
}) {
  const { t } = useTranslation();
  const { execution, total } = run;
  const budgetState = taskUsageBudgetState(budget, total.tokens);
  return (
    <tr className="border-b last:border-b-0">
      <td className="min-w-0 py-1.5 pe-2 align-top">
        <button
          type="button"
          className="max-w-full truncate text-start hover:underline"
          onClick={() => onOpen(execution.threadId, execution.messageId)}
        >
          {threadTitle}
        </button>
        <span className="ms-2 font-mono text-xs text-muted-foreground">
          #{run.ordinal} · {execution.messageId.slice(-10)}
        </span>
      </td>
      <td className="py-1.5 pe-2 align-top text-xs">{run.model || t("Unknown model")}</td>
      <td className="py-1.5 pe-2 align-top tabular-nums">
        <ThreadUsageAmountView amount={total} />
      </td>
      <td className="py-1.5 pe-2 align-top text-xs">
        {run.retries > 0 ? t("{count} retries", { count: run.retries }) : t("No retries")}
      </td>
      <td className="py-1.5 text-end align-top">
        <div className="inline-flex gap-1">
          {onCorrect ? (
            <Button
              size="compact"
              variant="outline"
              onClick={() => onCorrect(execution.threadId, execution.messageId)}
            >
              {t("Adjust")}
            </Button>
          ) : null}
        </div>
        {budgetState.level === "over" ? (
          <span className="ms-2 text-xs text-warning-foreground">{t("Over budget")}</span>
        ) : null}
      </td>
    </tr>
  );
}

export function useTaskBill({
  environmentId,
  projectId,
  executions,
}: Pick<TaskUsageProps, "environmentId" | "projectId" | "executions">) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const priceSettings: ThreadUsagePrices | null = settings ?? null;
  const threadIds = useMemo(
    () => [...new Set(executions.map((execution) => execution.threadId))],
    [executions],
  );
  const scopedRefs = useMemo(
    () => (canRead ? threadIds.map((threadId) => scopeThreadRef(environmentId, threadId)) : []),
    [canRead, environmentId, threadIds],
  );
  const threads = useThreadLoads(scopedRefs, projectId);
  const breakdown = useMemo(
    () => buildTaskUsageBreakdown(threads, executions, priceSettings),
    [threads, executions, priceSettings],
  );
  return { canRead, breakdown, threads };
}

export function TaskUsage({
  canCorrect,
  environmentId,
  projectId,
  executions,
  budget,
  onCorrect,
  onOpen,
}: TaskUsageProps) {
  const { t } = useTranslation();
  const { canRead, breakdown, threads } = useTaskBill({ environmentId, projectId, executions });
  const coverage = taskUsageCoverage(breakdown);
  const budgetState = taskUsageBudgetState(budget, breakdown.total.tokens);

  return (
    <section
      aria-label={t("Task usage")}
      className="grid min-w-0 gap-3"
      data-task-usage
      data-task-usage-rows={breakdown.rows.length}
    >
      <header className="grid gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-sm font-medium">{t("Task usage")}</h3>
          {coverage.total > 0 && (
            <span className="text-xs text-muted-foreground">
              {t("{reported} of {total} turns reported", {
                reported: coverage.reported,
                total: coverage.total,
              })}
            </span>
          )}
        </div>
        {hasThreadUsageAmount(breakdown.total) ? (
          <p className="text-xs text-muted-foreground">
            {breakdown.total.tokens === null
              ? "—"
              : formatThreadUsageTokens(breakdown.total.tokens)}
            {breakdown.total.tokens !== null ? ` ${t("Tokens")}` : ""}
            {breakdown.reportedCostUsd !== null
              ? ` · ${t("Reported")}: $${breakdown.reportedCostUsd.toFixed(4)}`
              : ""}
            {breakdown.estimatedCostUsd !== null
              ? ` · ${t("Estimated")}: ≈$${breakdown.estimatedCostUsd.toFixed(4)}`
              : ""}
          </p>
        ) : budget === null ? (
          <p className="text-xs text-muted-foreground">
            {executions.length ? t("No usage reported yet.") : t("No recorded turns")}
          </p>
        ) : null}
        {breakdown.partialRuns > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("{count} runs have incomplete usage.", { count: breakdown.partialRuns })}
          </p>
        ) : null}
        {breakdown.unpricedRuns > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("{count} runs lack pricing.", { count: breakdown.unpricedRuns })}
          </p>
        ) : null}
        {!canRead ? (
          <p className="text-xs text-muted-foreground">{t("Usage details unavailable.")}</p>
        ) : null}
      </header>
      {budget !== null ? (
        <p
          className={cn(
            "rounded-md border px-2 py-1 text-xs",
            budgetState.level === "over"
              ? "border-warning text-warning-foreground"
              : "text-muted-foreground",
          )}
          data-task-usage-budget={budgetState.level}
        >
          {budgetState.percent === null
            ? t("Budget: {budget} tokens. No usage recorded yet.", { budget })
            : t("Budget: {used} of {budget} tokens.", {
                used: formatThreadUsageTokens(breakdown.total.tokens ?? 0),
                budget,
              })}
          {budgetState.level === "over" ? ` ${t("Over soft budget.")}` : ""}
        </p>
      ) : null}
      {breakdown.rows.length ? (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-0 table-auto text-sm">
            <thead>
              <tr className="text-start text-xs text-muted-foreground">
                <th scope="col" className="py-1 text-start font-medium">
                  {t("Run")}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t("Model")}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t("Usage")}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t("Retries")}
                </th>
                <th scope="col" className="py-1 text-end font-medium">
                  {t("Actions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {breakdown.rows.map((row) => (
                <RunRow
                  key={row.key}
                  run={row}
                  threadTitle={
                    threads.get(row.execution.threadId)?.projection?.thread.title ??
                    row.execution.threadId.slice(-8)
                  }
                  budget={budget}
                  onCorrect={canCorrect && !canCorrect(row.execution) ? undefined : onCorrect}
                  onOpen={onOpen}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {breakdown.unavailableRows.length ? (
        <div className="grid gap-1">
          {breakdown.unavailableRows.map((row) => (
            <p
              key={`${row.threadId}\u0000${row.messageId}`}
              className="text-xs text-muted-foreground"
            >
              {t("Turn unavailable: {id}", { id: row.messageId.slice(-10) })}
              {onCorrect && (!canCorrect || canCorrect(row)) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onCorrect(row.threadId, row.messageId)}
                >
                  {t("Adjust")}
                </Button>
              )}
            </p>
          ))}
        </div>
      ) : null}
      {breakdown.models.length ? (
        <div className="grid gap-1 text-xs">
          <h4 className="font-medium">{t("By model")}</h4>
          {breakdown.models.map((row) => (
            <p key={row.model} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">{row.model || t("Unknown model")}</span>
              <span className="tabular-nums">
                {row.amount.tokens === null ? "—" : formatThreadUsageTokens(row.amount.tokens)}
              </span>
            </p>
          ))}
        </div>
      ) : null}
      {breakdown.stages.length ? (
        <div className="grid gap-1 text-xs">
          <h4 className="font-medium">{t("By stage")}</h4>
          {breakdown.stages.map((row) => (
            <p key={row.stage} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">{t(STAGE_LABELS[row.stage] ?? row.stage)}</span>
              <span className="tabular-nums">
                {row.amount.tokens === null ? "—" : formatThreadUsageTokens(row.amount.tokens)}
              </span>
            </p>
          ))}
        </div>
      ) : null}
      {breakdown.total.partial ? (
        <p className="text-xs text-muted-foreground">
          {t("Totals may be incomplete: some runs have not reported usage.")}
        </p>
      ) : null}
    </section>
  );
}

function useThreadLoads(
  refs: readonly ScopedThreadRef[],
  projectId: ProjectId,
): ReadonlyMap<string, TaskUsageThreadLoad> {
  const loads = useMemo(
    () =>
      Atom.make((get) => {
        const map = new Map<string, TaskUsageThreadLoad>();
        for (const ref of refs) {
          const shell = get(environmentThreadShells.threadShellAtom(ref));
          if (!shell || shell.deletedAt || shell.projectId !== projectId) continue;
          const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
          if (projection?.thread.projectId === projectId) map.set(ref.threadId, { projection });
        }
        return map;
      }),
    [refs, projectId],
  );
  return useAtomValue(loads);
}
