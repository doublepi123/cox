import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { useTranslation } from "../../i18n";
import { useState } from "react";

import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { type TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: "Not started",
  running: "Running",
  completed: "Completed",
} satisfies Record<OrchestrationV2PlanStep["status"], string>;

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums light:font-semibold",
        done === plan.steps.length
          ? "text-success-foreground"
          : "text-muted-foreground light:text-foreground/75",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    const label = current?.text ?? t("All done");
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title={t("Execution steps")}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div
          className={cn(
            "flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs",
            current?.status === "running" && "light:rounded-md light:bg-primary/[0.08]",
          )}
        >
          <span className="shrink-0 text-muted-foreground light:font-semibold light:text-foreground/75">
            {t("Execution steps")}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-left text-foreground/80",
              current?.status === "running" && "light:font-medium light:text-foreground",
            )}
            dir={textDirection(label)}
          >
            {label}
          </span>
          {count}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title={t("Execution steps")}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? t("Collapse steps, {done} of {total} completed", {
                  done,
                  total: plan.steps.length,
                })
              : t("Expand steps, {done} of {total} completed", {
                  done,
                  total: plan.steps.length,
                })
          }
          onClick={() => setExpanded((value) => !value)}
        >
          {count}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <ul
        data-thread-details-task-list
        className="relative flex max-h-48 flex-col overflow-y-auto text-xs"
      >
        {!expanded && !current ? (
          <li className="px-2.5 py-1 text-muted-foreground/60 light:text-muted-foreground">
            {t("All done")}
          </li>
        ) : null}
        {(expanded ? plan.steps : current ? [current] : []).map((step) => (
          <li
            key={step.id}
            className={cn(
              "flex min-w-0 items-start gap-2 px-2.5 py-1",
              step.status === "running" && "light:rounded-md light:bg-primary/[0.08]",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
                step.status === "completed"
                  ? "text-success light:text-success-foreground"
                  : step.status === "running"
                    ? "text-primary"
                    : "text-muted-foreground/40 light:text-muted-foreground/80",
              )}
            >
              {step.status === "completed" ? (
                <CheckIcon />
              ) : step.status === "running" ? (
                <CircleDotIcon />
              ) : (
                <CircleIcon />
              )}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 wrap-anywhere",
                step.status === "completed"
                  ? "text-muted-foreground/60 light:text-muted-foreground"
                  : step.status === "running"
                    ? "text-foreground/90 light:font-medium light:text-foreground"
                    : "text-muted-foreground light:text-foreground/75",
              )}
            >
              <span className="sr-only">{t(STATUS_LABEL[step.status])}: </span>
              {step.text}
            </span>
            {step.durationMs !== undefined ? (
              <span className="shrink-0 text-3xs/4 text-muted-foreground/50 tabular-nums light:text-muted-foreground/80">
                {formatDuration(step.durationMs)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </ThreadDetailsSection>
  );
}
