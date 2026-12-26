import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipPopup, Tooltip, TooltipTrigger } from "../ui/tooltip";
import { useTranslation } from "../../i18n";
import { resolvePullRequestDetailChecks } from "@t3tools/client-runtime/pull-request-checks";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";
import { PullRequestChangeBreakdownRows } from "../pullRequest/PullRequestChangeBreakdownStat";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { preloadPullRequestDetailPanel } from "./rightPanelSurfacePreload";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ProjectId,
  PullRequestCheck,
  PullRequestRef,
} from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  EyeIcon,
  EyeOffIcon,
  FileDiffIcon,
  GitBranchIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { useState, type MouseEvent as ReactMouseEvent } from "react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { usePullRequestChecksRefresh } from "~/hooks/usePullRequestChecksRefresh";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useUiStateStore } from "~/uiStateStore";
import {
  useEnvironmentQueryIsNewer,
  useEnvironmentQueryRefresh,
  useEnvironmentQuerySelector,
} from "~/state/query";

import {
  buildFixFindingsHandoff,
  buildResolveConflictsPrompt,
  classifyPullRequestChecks,
  isPullRequestConflicting,
  resolvePullRequestMergeMethod,
  resolveThreadPanelPullRequestAction,
} from "../pullRequest/pullRequestDetail.logic";
import { allowedPullRequestMergeMethods } from "@t3tools/client-runtime/pull-request-actions";
import { PullRequestChecksPopover } from "../pullRequest/PullRequestChecksPopover";
import {
  pullRequestChecksState,
  PullRequestCheckStatusIcon,
  PullRequestDiffStat,
  resolvePullRequestState,
} from "../pullRequest/pullRequestPresentation";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
  usePullRequestHandoffs,
  writeHandoffToComposer,
  type PullRequestThreadTask,
} from "../pullRequest/usePullRequestActions";
import { toastManager } from "../ui/toast";
import {
  ChangeRequestStatusIcon,
  type PrStatusIndicator,
  type ThreadPr,
} from "../ThreadStatusIndicators";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

import { textDirection } from "~/textDirection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";

// A null checks response is settled; polling cannot find checks.
const isSettledWithoutChecks = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  result._tag === "Success" && result.value === null;

function describeChecks(
  checks: ReadonlyArray<PullRequestCheck>,
  t: (key: string, values?: Readonly<Record<string, string | number>>) => string,
): string {
  if (checks.length === 0) return t("No checks reported");
  const failed = checks.filter(
    (check) => check.status === "failure" || check.status === "cancelled",
  ).length;
  const pending = checks.filter((check) => check.status === "pending").length;
  const actionRequired = checks.filter((check) => check.status === "action-required").length;
  const passed = checks.filter((check) => check.status === "success").length;
  const parts: string[] = [];
  if (pending > 0) {
    parts.push(t("{count} of {total} running", { count: pending, total: checks.length }));
  }
  if (actionRequired > 0) {
    parts.push(
      t("{count} of {total} awaiting action", {
        count: actionRequired,
        total: checks.length,
      }),
    );
  }
  if (failed > 0) {
    parts.push(
      parts.length > 0
        ? t("{count} failed", { count: failed })
        : t("{count} of {total} failing", { count: failed, total: checks.length }),
    );
  }
  if (parts.length === 0) {
    return passed === checks.length
      ? t("All checks passed")
      : t("{count} of {total} passing", { count: passed, total: checks.length });
  }
  return parts.join(" · ");
}

export function ThreadDetailsPrRow({
  environmentId,
  pr,
  number,
  reference: linkedReference,
  status,
  project,
  label,
  openAriaLabel,
  onOpen,
  onActed,
  onStopWatching,
  composerTarget,
}: {
  environmentId: EnvironmentId;
  pr: ThreadPr;
  number: number;
  reference?: Pick<PullRequestRef, "host" | "repository" | "number"> | null;
  status: PrStatusIndicator | null;
  project: EnvironmentProject | null;
  label: string;
  openAriaLabel: string;
  onOpen: (event: ReactMouseEvent<HTMLElement>) => void;
  onActed?: () => void;
  onStopWatching?: (() => void) | undefined;
  /** Fix and Resolve write here instead of checking the pull request out in a new thread. */
  composerTarget?: ComposerThreadTarget | undefined;
}) {
  const { t } = useTranslation();
  const serverConfigs = useServerConfigs();
  const supportsPullRequests = serverConfigs.get(environmentId) !== undefined;
  const repository = sourceControlClients.repositorySelector(project?.repositoryIdentity);
  const reference: PullRequestRef | null =
    supportsPullRequests && project !== null
      ? linkedReference
        ? { ...linkedReference, projectId: project.id as ProjectId }
        : repository !== null
          ? { projectId: project.id as ProjectId, repository, number }
          : null
      : null;
  const detailAtom =
    reference === null
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: { ...reference, allowStale: false },
        });
  // Select query parts because polling rebuilds unchanged results.
  const detailData = useEnvironmentQuerySelector(detailAtom, selectEnvironmentQueryData);
  const detailQuery = useEnvironmentQueryRefresh(detailAtom);
  const supportsChecks =
    serverConfigs.get(environmentId)?.environment.capabilities.pullRequestChecks === true;
  const checksAtom =
    supportsChecks && reference !== null && detailData !== null
      ? pullRequestEnvironment.checks({ environmentId, input: reference })
      : null;
  const checksData = useEnvironmentQuerySelector(checksAtom, selectEnvironmentQueryData);
  const checksSettledEmpty = useEnvironmentQuerySelector(checksAtom, isSettledWithoutChecks);
  const checksQuery = useEnvironmentQueryRefresh(checksAtom);
  const checksAreNewer = useEnvironmentQueryIsNewer(checksAtom, detailAtom);
  const detail = resolvePullRequestDetailChecks(detailData, checksData, checksAreNewer);
  const terminology = sourceControlClients.get(
    detail?.provider ?? project?.repositoryIdentity?.provider,
  ).changeRequest;
  const open = reference !== null && (detail?.state ?? pr?.state) === "open";
  const refreshKey = `${environmentId}:${project?.id}:${reference?.host}:${reference?.repository}:${number}`;
  useLiveRefresh(
    () => {
      if (!detailQuery.isPending()) detailQuery.refresh();
    },
    { enabled: open, key: `workspace-pr:${refreshKey}`, intervalMs: 10 * 60_000 },
  );
  usePullRequestChecksRefresh({
    refresh: () => {
      if (!checksQuery.isPending() && !detailQuery.isPending()) checksQuery.refresh();
    },
    enabled: open && supportsChecks && !checksSettledEmpty,
    key: `workspace-pr-checks:${refreshKey}`,
    checks: detail?.checks ?? [],
  });

  const [confirmingMerge, setConfirmingMerge] = useState(false);
  const [armedMergeHead, setArmedMergeHead] = useState<string>();

  const { actionPending, perform } = usePullRequestActionRunner({
    environmentId,
    reference,
    terminology,
    headSha: confirmingMerge ? armedMergeHead : detail?.headSha,
    onFailure: () => detailQuery.refresh(),
    onSuccess: () => {
      checksQuery.refresh();
      onActed?.();
    },
  });
  const { handoff, startHandoff } = usePullRequestHandoffs({ environmentId, detail });
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    (project?.id as ProjectId | undefined) ?? null,
  );

  const rowAction = resolveThreadPanelPullRequestAction(detail);
  const mergeBlockedReason =
    rowAction === "merge" && detail?.unresolvedThreadsBlockMerge
      ? t("Resolve all threads before merging")
      : null;
  if (confirmingMerge && (rowAction !== "merge" || mergeBlockedReason !== null)) {
    setConfirmingMerge(false);
  }
  const conflicting = isPullRequestConflicting(detail);
  const checksState = detail === null ? "none" : classifyPullRequestChecks(detail.checks);
  const checksRollup = detail === null ? null : pullRequestChecksState(detail.checks);
  const selectedMergeMethod = resolvePullRequestMergeMethod(
    detail ? allowedPullRequestMergeMethods(detail) : [],
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );

  const handOff = (kind: "conflicts" | "findings", task: PullRequestThreadTask) => {
    if (composerTarget === undefined) {
      void startHandoff(kind, task);
      return;
    }
    writeHandoffToComposer(composerTarget, task);
    toastManager.add({
      type: "success",
      title: t("Added to the composer"),
      description: t("The task is in the composer. Read it over, then send."),
    });
  };

  const startResolveConflicts = () => {
    if (detail === null) return;
    handOff("conflicts", {
      prompt: buildResolveConflictsPrompt({
        number: detail.number,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        inThisThread: composerTarget !== undefined,
      }),
    });
  };

  const startFixChecks = () => {
    if (detail === null) return;
    handOff(
      "findings",
      buildFixFindingsHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        reviewThreads: [],
        comments: [],
        checks: detail.checks,
        commentsTruncated: false,
        inThisThread: composerTarget !== undefined,
      }),
    );
  };

  const statePresentation =
    detail === null
      ? null
      : resolvePullRequestState({
          state: detail.state,
          isDraft: detail.isDraft,
        });
  const icon = statePresentation ? (
    <statePresentation.Icon
      aria-hidden
      className={cn("size-4 shrink-0", statePresentation.toneClassName)}
    />
  ) : pr && status ? (
    <ChangeRequestStatusIcon
      state={pr.state}
      className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, status.colorClass)}
    />
  ) : (
    <PullRequestGlyph.pullRequest className={THREAD_DETAILS_PANEL_ICON_CLASS} />
  );

  const rowTooltip =
    detail === null || statePresentation === null ? (
      <TooltipPopup side="top">
        {status?.tooltip ??
          t("{term} #{number}", { term: capitalizeTerm(terminology.singular), number })}
      </TooltipPopup>
    ) : (
      <TooltipPopup side="top" align="start" sideOffset={4} variant="glass" textFormat="left">
        <div className="flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2">
          <div className="flex min-w-0 items-baseline gap-1.5 text-xs leading-none">
            <span className="min-w-0 truncate font-medium text-foreground">{detail.title}</span>
            <span className="shrink-0 text-muted-foreground">#{detail.number}</span>
          </div>
          <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">
            <div className="flex min-w-0 items-center gap-2">
              <statePresentation.Icon
                aria-hidden
                className={cn("size-3 shrink-0", statePresentation.toneClassName)}
              />
              <div className="min-w-0 truncate text-foreground/75">
                {t(statePresentation.label)}
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <GitBranchIcon className="size-3 shrink-0 stroke-muted-foreground" />
              <div dir="ltr" className="min-w-0 truncate text-foreground/75">
                {detail.baseBranch} ← {detail.headBranch}
              </div>
            </div>
            {detail.state === "open" && checksState !== "none" ? (
              <div className="flex min-w-0 items-center gap-2">
                <PullRequestCheckStatusIcon
                  status={
                    checksState === "failing"
                      ? "failure"
                      : checksState === "pending"
                        ? "pending"
                        : "success"
                  }
                />
                <div className="min-w-0 truncate text-foreground/75">
                  {describeChecks(detail.checks, t)}
                </div>
              </div>
            ) : null}
            {detail.isDraft && conflicting ? (
              <div className="flex min-w-0 items-start gap-2 text-destructive">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
                <div className="min-w-0 flex-1 wrap-break-word">
                  {t("Merge conflicts with {branch}", { branch: detail.baseBranch })}
                </div>
              </div>
            ) : null}
            <div className="flex min-w-0 items-center gap-2">
              <FileDiffIcon className="size-3 shrink-0 stroke-muted-foreground" />
              <div className="min-w-0 flex items-baseline gap-1 truncate text-foreground/75">
                {t(detail.changedFiles === 1 ? "{count} file" : "{count} files", {
                  count: detail.changedFiles.toLocaleString(),
                })}
                <PullRequestDiffStat additions={detail.additions} deletions={detail.deletions} />
              </div>
            </div>
            {reference !== null && (detail.additions > 0 || detail.deletions > 0) ? (
              <PullRequestChangeBreakdownRows
                environmentId={environmentId}
                reference={reference}
                className="pl-5 text-foreground/75"
              />
            ) : null}
          </div>
        </div>
      </TooltipPopup>
    );

  const newThreadSuffix =
    composerTarget === undefined ? (
      <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
    ) : null;
  const trailingAction =
    rowAction === "resolve"
      ? {
          label: t("Resolve"),
          pendingLabel: t("Preparing..."),
          pending: handoff === "conflicts",
          destructive: true,
          suffix: newThreadSuffix,
          tooltip:
            composerTarget === undefined
              ? t("Check the branch out and resolve the conflicts in a new thread")
              : t("Resolve the conflicts in this thread"),
          onClick: startResolveConflicts,
        }
      : rowAction === "ready"
        ? {
            label: t("Ready"),
            pendingLabel: t("Marking..."),
            pending: actionPending,
            destructive: false,
            suffix: null,
            tooltip: t("Mark this {term} as ready for review", { term: terminology.singular }),
            onClick: () => void perform("ready"),
          }
        : rowAction === "fix"
          ? {
              label: t("Fix"),
              pendingLabel: t("Fix"),
              pending: handoff === "findings",
              destructive: true,
              suffix:
                handoff === "findings" ? (
                  <Spinner size="xs" aria-label={t("Preparing fix")} />
                ) : (
                  newThreadSuffix
                ),
              tooltip:
                composerTarget === undefined
                  ? t("Fix the failing checks in a new thread")
                  : t("Fix the failing checks in this thread"),
              onClick: startFixChecks,
            }
          : rowAction === "merge"
            ? {
                label: t("Merge"),
                pendingLabel: t("Merging..."),
                pending: actionPending,
                destructive: false,
                suffix: null,
                tooltip: t("Merge this {term} ({method})", {
                  term: terminology.singular,
                  method: selectedMergeMethod,
                }),
                onClick: () => {
                  setArmedMergeHead(detail?.headSha);
                  setConfirmingMerge(true);
                },
              }
            : null;

  const watching =
    onStopWatching !== undefined && (detail?.state ?? pr?.state ?? "open") === "open";
  const watchControl = (part: "secondary" | "icon") =>
    watching ? (
      <Tooltip>
        <span className="inline-flex min-w-0 group/watch">
          <TooltipTrigger
            render={
              <ThreadDetailsControl
                type="button"
                variant="ghost"
                size="sm"
                part={part}
                aria-label={t("Stop watching #{number}", { number })}
                onClick={onStopWatching}
              />
            }
          >
            <EyeIcon
              aria-hidden
              className={cn(part === "icon" ? "size-3.5" : "size-4", "group-hover/watch:hidden")}
            />
            <EyeOffIcon
              aria-hidden
              className={cn(
                part === "icon" ? "size-3.5" : "size-4",
                "hidden group-hover/watch:block",
              )}
            />
          </TooltipTrigger>
        </span>
        <TooltipPopup side="top">
          {t(
            "Watching: the agent wakes when checks finish, someone comments, or the branch conflicts. Click to stop.",
          )}
        </TooltipPopup>
      </Tooltip>
    ) : null;

  // The title row wraps to two lines; a conventional-commit prefix eats most of one line.
  const showChecks = detail !== null && checksRollup !== null && !conflicting && !detail.isDraft;
  const openRow = (text: string, part: "row" | "primary", wrap = false) => (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadDetailsControl
            type="button"
            variant="ghost"
            size="sm"
            part={wrap ? "title" : part}
            onPointerEnter={preloadPullRequestDetailPanel}
            aria-label={openAriaLabel}
            onClick={onOpen}
            onAuxClick={onOpen}
          />
        }
      >
        {icon}
        <span
          className={cn(
            "min-w-0 flex-1 text-left",
            wrap
              ? "line-clamp-2 wrap-anywhere whitespace-normal leading-4.5"
              : cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS),
          )}
          dir={wrap ? textDirection(text) : undefined}
        >
          {text}
        </span>
      </TooltipTrigger>
      {rowTooltip}
    </Tooltip>
  );

  return (
    <>
      {detail !== null && (showChecks || trailingAction !== null || watching) ? (
        <div className="pb-1.5">
          {openRow(detail.title, "row", true)}
          <div className="flex h-5 min-w-0 items-center gap-0.5 ps-9 pe-2.5 text-xs text-muted-foreground pointer-coarse:h-8">
            <span aria-hidden className="me-1 shrink-0 tabular-nums">
              #{number}
            </span>
            {showChecks && checksRollup !== null ? (
              <PullRequestChecksPopover
                checksState={checksRollup}
                checks={detail.checks}
                variant="count"
                render={
                  <ThreadDetailsControl
                    part="checks"
                    tone={checksRollup === "failing" ? "destructive" : "default"}
                  />
                }
              />
            ) : null}
            {watchControl("icon")}
            <span className="flex-1" />
            {trailingAction ? (
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    type="button"
                    variant="ghost"
                    size="sm"
                    part="meta"
                    tone={trailingAction.destructive ? "destructive" : "primary"}
                    disabled={actionPending || handoff !== null}
                    aria-disabled={mergeBlockedReason !== null || undefined}
                    aria-description={mergeBlockedReason ?? undefined}
                    onClick={mergeBlockedReason === null ? trailingAction.onClick : undefined}
                  />
                }
                label={mergeBlockedReason ?? trailingAction.tooltip}
              >
                {trailingAction.pending ? trailingAction.pendingLabel : trailingAction.label}
                {trailingAction.suffix}
              </SharedTooltipTrigger>
            ) : null}
          </div>
        </div>
      ) : watching ? (
        <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
          {openRow(label, "primary")}
          <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
          {watchControl("secondary")}
        </div>
      ) : (
        openRow(label, "row")
      )}
      {rowAction === "merge" ? (
        <AlertDialog open={confirmingMerge} onOpenChange={(open) => setConfirmingMerge(open)}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("Merge {term}?", { term: terminology.singular })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("This merges #{number} using {method}.", {
                  number,
                  method: selectedMergeMethod,
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                {t("Cancel")}
              </AlertDialogClose>
              <Button
                size="sm"
                disabled={actionPending}
                onClick={() => {
                  setConfirmingMerge(false);
                  void perform("merge", selectedMergeMethod);
                }}
              >
                {t("Merge")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}
