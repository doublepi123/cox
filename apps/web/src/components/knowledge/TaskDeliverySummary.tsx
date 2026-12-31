import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { TaskDelivery } from "./useTaskDelivery";

export function TaskDeliverySummary({
  delivery,
  owner,
  actor,
  cause,
  round,
  dependencies = [],
  action,
  actions,
}: {
  readonly delivery: TaskDelivery;
  readonly owner: string | undefined;
  readonly actor?: string | undefined;
  readonly cause?: string | null | undefined;
  readonly round?: number | undefined;
  readonly dependencies?: readonly string[] | undefined;
  readonly action?: { readonly label: string; readonly onClick: () => void } | undefined;
  readonly actions?: ReactNode;
}) {
  const { language } = useTranslation();
  const zh = language === "zh";
  const ownerLabel = actor ?? (owner ? `@${owner}` : zh ? "未指派负责人" : "No owner assigned");
  const noAction = ["accepted", "completed", "archived"].includes(delivery.phase);
  const userAction = [
    "saved",
    "returned",
    "unavailable",
    "review",
    "decision",
    "handoff",
    "blocked",
    "failed",
    "paused",
    "partial",
    "passed",
    "notPassed",
    "unverified",
    "success",
    "finished",
  ].includes(delivery.phase);
  const whoActs = noAction
    ? zh
      ? "无需继续处理"
      : "No action required"
    : userAction
      ? zh
        ? "由你处理"
        : "You"
      : ownerLabel;
  const issue =
    ["saved", "unavailable", "returned"].includes(delivery.phase) &&
    delivery.issue &&
    !delivery.next.includes(delivery.issue)
      ? delivery.issue
      : null;
  const waiting = delivery.phase === "dependency" ? dependencies : [];
  const firstCause = cause
    ?.split("\n", 1)[0]
    ?.replace(/COX_TEAM_RESULT:.*/u, "")
    .trim()
    .slice(0, 120);
  const causePrefix = firstCause ? `${firstCause} · ` : "";
  const showCause = Boolean(causePrefix && delivery.next.startsWith(causePrefix));
  const next = showCause ? delivery.next.slice(causePrefix.length) : delivery.next;
  return (
    <section
      aria-label={zh ? "交付结论" : "Delivery verdict"}
      data-delivery-state={delivery.phase}
      className={cn(
        "min-w-0 rounded-xl border bg-card p-4 shadow-xs",
        ["blocked", "decision", "failed", "paused", "notPassed"].includes(delivery.phase) &&
          "border-warning/32 bg-warning-surface",
        ["review", "handoff", "pending", "unknown"].includes(delivery.phase) &&
          "border-primary/24 bg-primary/5",
        ["accepted", "completed", "passed"].includes(delivery.phase) &&
          "border-success/24 bg-success/5",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="min-w-0 text-base font-semibold leading-snug wrap-anywhere">
          {delivery.label}
        </h3>
        {delivery.phase === "review" && round !== undefined && (
          <span className="text-xs text-muted-foreground">
            {zh ? `第 ${round} 轮` : `Round ${round}`}
          </span>
        )}
      </div>
      {showCause && (
        <p
          aria-label={zh ? "首个阻塞" : "First blocker"}
          className="mt-2 text-sm font-medium wrap-anywhere"
        >
          {firstCause}
        </p>
      )}
      {next && (
        <p className="mt-2 text-sm leading-relaxed wrap-anywhere text-muted-foreground">{next}</p>
      )}
      {issue && (
        <p className="mt-2 text-sm wrap-anywhere">
          <strong>{zh ? "启动阻塞" : "Start blocker"}: </strong>
          {issue}
        </p>
      )}
      {waiting.length > 0 && (
        <p className="mt-2 text-sm wrap-anywhere">
          <strong>{zh ? "等待前置" : "Prerequisites"}: </strong>
          {waiting.slice(0, 2).join(zh ? "、" : ", ")}
          {waiting.length > 2 && (zh ? ` 等 ${waiting.length} 项` : ` +${waiting.length - 2} more`)}
        </p>
      )}
      <dl className="mt-3 border-t pt-3 text-xs">
        <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
          <dt className="shrink-0 text-muted-foreground">{zh ? "现在轮到谁" : "Who acts"}</dt>
          <dd className="min-w-0 font-medium wrap-anywhere">{whoActs}</dd>
        </div>
      </dl>
      {(action || actions) && (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          {action && (
            <Button size="sm-touch" variant="outline" onClick={action.onClick}>
              {action.label}
            </Button>
          )}
          {actions}
        </div>
      )}
    </section>
  );
}
