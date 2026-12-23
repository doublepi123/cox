import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import type * as React from "react";
import type {
  EnvironmentId,
  PullRequestCheck,
  PullRequestChecksState,
  PullRequestRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";

import { toastManager } from "../ui/toast";
import { groupPullRequestChecks } from "./pullRequestDetail.logic";
import {
  PullRequestCheckStatusIcon,
  pullRequestCheckStatusLabel,
  pullRequestChecksCountLabel,
  pullRequestChecksStatePresentation,
} from "./pullRequestPresentation";

function isWorkflowApprovalCheck(check: Pick<PullRequestCheck, "status" | "url">): boolean {
  return (
    check.status === "action-required" &&
    check.url !== null &&
    /\/actions\/runs\/\d+(?:\/|$)/u.test(check.url)
  );
}

function summarizeChecks(
  checks: ReadonlyArray<PullRequestCheck>,
  t: (key: string, values?: Readonly<Record<string, string | number>>) => string,
): string {
  if (checks.length === 0) return t("No checks reported");
  const actionRequired = checks.filter((check) => check.status === "action-required");
  const workflowApprovalRequired = actionRequired.filter(isWorkflowApprovalCheck).length;
  const otherActionRequired = actionRequired.length - workflowApprovalRequired;
  const failed = checks.filter(
    (check) => check.status === "failure" || check.status === "cancelled",
  ).length;
  const pending = checks.filter((check) => check.status === "pending").length;
  const passed = checks.filter((check) => check.status === "success").length;
  if (failed > 0) {
    return t("{failed} of {total} failing", { failed, total: checks.length });
  }
  if (workflowApprovalRequired > 0 && otherActionRequired > 0) {
    return t(
      workflowApprovalRequired === 1
        ? otherActionRequired === 1
          ? "{workflows} workflow and {checks} check awaiting action"
          : "{workflows} workflow and {checks} checks awaiting action"
        : otherActionRequired === 1
          ? "{workflows} workflows and {checks} check awaiting action"
          : "{workflows} workflows and {checks} checks awaiting action",
      { workflows: workflowApprovalRequired, checks: otherActionRequired },
    );
  }
  if (workflowApprovalRequired > 0) {
    return t(
      workflowApprovalRequired === 1
        ? "{count} workflow awaiting approval"
        : "{count} workflows awaiting approval",
      { count: workflowApprovalRequired },
    );
  }
  if (otherActionRequired > 0) {
    return t(
      otherActionRequired === 1
        ? "{count} check awaiting action"
        : "{count} checks awaiting action",
      { count: otherActionRequired },
    );
  }
  if (pending > 0) {
    return t("{pending} of {total} running", { pending, total: checks.length });
  }
  return passed === checks.length
    ? t("All checks passed")
    : t("{passed} of {total} passing", { passed, total: checks.length });
}

// Fetch only on open to avoid per-row requests.
function LazyChecksBody({
  environmentId,
  reference,
  threadRef,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  threadRef: ScopedThreadRef | null;
}) {
  const { t } = useTranslation();
  const detailQuery = useEnvironmentQuery(
    pullRequestEnvironment.detail({ environmentId, input: reference }),
  );
  if (detailQuery.error !== null) {
    return <p className="text-muted-foreground text-xs">{detailQuery.error}</p>;
  }
  if (detailQuery.data === null) {
    return (
      <p className="text-muted-foreground text-xs">
        {detailQuery.isPending ? t("Loading checks…") : t("No checks reported")}
      </p>
    );
  }
  return <ChecksBody checks={detailQuery.data.checks} threadRef={threadRef} />;
}

function ChecksBody({
  checks,
  threadRef,
}: {
  checks: ReadonlyArray<PullRequestCheck>;
  threadRef: ScopedThreadRef | null;
}) {
  const { t } = useTranslation();
  const openLink = useOpenLink(threadRef);
  const [showAll, setShowAll] = useState(false);
  const { attention, running, completed } = groupPullRequestChecks(checks);
  const canCollapse = attention.length + running.length > 0 && completed.length > 0;
  const visibleChecks = [...attention, ...running, ...(showAll || !canCollapse ? completed : [])];
  const hasDetails = visibleChecks.some((check) => check.url !== null);
  if (checks.length === 0) {
    return <p className="text-muted-foreground text-xs">{t("No checks reported")}</p>;
  }
  return (
    <>
      <ScrollArea preset="checks">
        <ul
          className={cn(
            "grid gap-x-2 gap-y-1 pe-3",
            hasDetails
              ? "grid-cols-[auto_minmax(0,1fr)_auto_auto]"
              : "grid-cols-[auto_minmax(0,1fr)_auto]",
          )}
        >
          {visibleChecks.map(
            (check, index) => (
              /* oxlint-disable react/no-array-index-key -- Check names can repeat; these status rows have no local state. */ <li
                key={`${index}:${check.name}`}
                className="col-span-full grid grid-cols-subgrid items-center text-xs"
              >
                <PullRequestCheckStatusIcon status={check.status} />
                <SharedTooltipTrigger
                  render={
                    <span dir="auto" className="min-w-0 truncate">
                      {check.name}
                    </span>
                  }
                  side="top"
                  label={check.description ?? check.name}
                />
                <span className="justify-self-end whitespace-nowrap text-muted-foreground">
                  {t(pullRequestCheckStatusLabel(check))}
                </span>
                {check.url === null ? null : (
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => {
                      if (!check.url) return;
                      void openLink(check.url).catch((error: unknown) => {
                        console.error(error);
                        toastManager.add({
                          type: "error",
                          title: translateCurrent("Unable to open check details"),
                        });
                      });
                    }}
                  >
                    {t("Details")}
                  </button>
                )}
              </li>
            ) /* oxlint-enable react/no-array-index-key */,
          )}
        </ul>
      </ScrollArea>
      {canCollapse ? (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? t("Show less") : t("Show all")}
        </Button>
      ) : null}
    </>
  );
}

export function PullRequestChecksPopover({
  checksState,
  checks,
  stale = false,
  environmentId,
  reference,
  threadRef = null,
  variant = "icon",
  align = "start",
  label,
  className,
  render,
}: {
  checksState: PullRequestChecksState;
  checks?: ReadonlyArray<PullRequestCheck>;
  stale?: boolean;
  environmentId?: EnvironmentId;
  reference?: PullRequestRef;
  threadRef?: ScopedThreadRef | null;
  align?: "start" | "end";
  variant?: "icon" | "count";
  label?: React.ReactNode;
  className?: string;
  render?: React.ReactElement;
}) {
  const { t } = useTranslation();
  const presentation = pullRequestChecksStatePresentation(checksState);
  const presentationLabel = t(presentation.label);
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  const countLabel = checks === undefined ? null : pullRequestChecksCountLabel(checks, t);
  const summary = checks === undefined || stale ? null : summarizeChecks(checks, t);
  return (
    <Popover
      onOpenChange={(open, details) => {
        if (!open || !details.trigger) return;
        const view = details.trigger.ownerDocument.defaultView;
        if (!view) return;
        const bounds = details.trigger.getBoundingClientRect();
        setSide(bounds.top > view.innerHeight - bounds.bottom ? "top" : "bottom");
      }}
    >
      <PopoverTrigger
        nativeButton={variant === "count"}
        aria-label={
          variant !== "icon"
            ? t("Open checks: {summary}", { summary: summary ?? presentationLabel })
            : label === undefined
              ? t("Checks: {label}", { label: presentationLabel })
              : undefined
        }
        render={
          variant === "count" ? (
            (render ?? <Button variant="ghost" size="sm" className={className} />)
          ) : (
            <span
              role="button"
              tabIndex={0}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center",
                label !== undefined && "min-w-0 shrink gap-1",
                className,
              )}
            />
          )
        }
        onClick={(event) => event.stopPropagation()}
      >
        <presentation.Icon
          aria-hidden
          className={cn(
            label === undefined || variant !== "icon" ? "size-3.5" : "size-3 shrink-0",
            presentation.toneClassName,
          )}
        />
        {label !== undefined && variant === "icon" ? (
          <>
            {label}
            <span className="sr-only">{t("Checks: {label}", { label: presentationLabel })}</span>
          </>
        ) : null}
        {variant === "count" && countLabel !== null ? (
          <span className="min-w-0 truncate tabular-nums">{countLabel}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        align={align}
        width="md"
        side={side}
        collisionAvoidance={{ align: "shift", fallbackAxisSide: "none" }}
        onClick={(event) => event.stopPropagation()}
      >
        <p className="mb-2 font-medium text-sm">{presentationLabel}</p>
        {summary === null ? null : <p className="mb-2 text-muted-foreground text-xs">{summary}</p>}
        {stale ? (
          <p className="text-muted-foreground text-xs">
            {t("Check details are out of date. Refresh the pull request to update them.")}
          </p>
        ) : checks !== undefined ? (
          <ChecksBody checks={checks} threadRef={threadRef} />
        ) : environmentId !== undefined && reference !== undefined ? (
          <LazyChecksBody
            environmentId={environmentId}
            reference={reference}
            threadRef={threadRef}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
