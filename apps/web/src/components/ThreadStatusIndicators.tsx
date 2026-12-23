import {
  preloadPullRequestDetailPanel,
  preloadThreadPullRequestsPanel,
} from "./chat/rightPanelSurfacePreload";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../i18n";
import { Button } from "./ui/button";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useSupportsMultiplePullRequests } from "~/hooks/useSupportsMultiplePullRequests";
import { useStableCallback } from "~/hooks/useStableCallback";

import { pullRequestDetailToVcsStatus } from "@t3tools/client-runtime/state/pull-requests";
import {
  findNamedThreadPullRequest,
  foldSearchQuery,
  referencesNameLink,
} from "@t3tools/shared/paletteSearch";
import {
  threadSearchPullRequests,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import {
  type EnvironmentId,
  type ProjectId,
  type PullRequestSummary,
  type ScopedThreadRef,
  type ThreadLinkedPullRequest,
  type ThreadPullRequestLink,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { TerminalIcon } from "lucide-react";
import {
  useEnvironmentLabel,
  useEnvironmentMachineKind,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { useProject } from "../state/entities";
import {
  isThreadPullRequestDismissed,
  openFirstPullRequestListLines,
  type PullRequestListLine,
  resolveThreadCurrentPullRequestLink,
  type ThreadPullRequestBadge,
} from "@t3tools/client-runtime/thread-pull-requests";
import { useRender } from "@base-ui/react/use-render";
import { type AnimationEvent, type MouseEvent, type ReactElement } from "react";
import { cn } from "../lib/utils";
import { textDirection } from "../textDirection";
import { useOwnerWindow } from "../lib/ownerWindow";
import { revealThreadTerminal } from "../lib/revealThreadTerminal";
import { readRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { preloadThreadTerminalDrawer } from "./PersistentThreadTerminals";

import { useEnvironmentQuery } from "../state/query";
import {
  linkedPullRequestDetailAtom,
  useLinkedThreadPullRequestSummary,
  useSharedPullRequestSummary,
  useSharedThreadPullRequestBadge,
} from "../state/pullRequests";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useBranchPullRequestLinkedElsewhere } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { useUiStateStore } from "../uiStateStore";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  pullRequestMatchesSearchQuery,
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  type ThreadStatusPill,
  useRetainedValue,
  useSidebarRowSubscriptionLease,
} from "./Sidebar.logic";

import type { SidebarThreadSummary } from "../types";

import {
  PULL_REQUEST_STATE_PRESENTATION,
  PullRequestGlyph,
  type PullRequestGlyphIcon,
} from "./pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "./pullRequest/pullRequestPresentation";

export interface PrStatusIndicator {
  label: string;
  colorClass: string;
  Icon: PullRequestGlyphIcon;
  tooltip: string;
  tooltipLead: string;
  tooltipTitle: string;
  url: string;
}

export interface TerminalStatusIndicator {
  label: "Terminal process running";
  colorClass: string;
  pulse: boolean;
}

export type ThreadPr = VcsStatusResult["pr"];

export interface LinkedThreadPullRequestStatus {
  readonly pr: NonNullable<ThreadPr>;
  readonly sourceControlProvider: NonNullable<VcsStatusResult["sourceControlProvider"]>;
}

export function useLinkedThreadPullRequestWithSupport(
  environmentId: EnvironmentId | null,
  linkedPullRequest: ThreadLinkedPullRequest | null | undefined,
  enabled: boolean,
  pullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined,
  branchPullRequest: ThreadLinkedPullRequest | null | undefined,
  projectId: ProjectId | undefined,
  supportsLinks: boolean,
): LinkedThreadPullRequestStatus | null {
  const current = supportsLinks ? resolveThreadCurrentPullRequestLink(pullRequests ?? []) : null;
  const currentStatus = useLinkedPullRequestStatus(environmentId, projectId ?? null, current);
  const fallback =
    current === null ? ((!supportsLinks ? linkedPullRequest : null) ?? branchPullRequest) : null;
  // Preserve reference identity so sidebar renders do not touch the summary cache.
  const reference =
    fallback == null || isThreadPullRequestDismissed(pullRequests ?? [], fallback.url)
      ? null
      : linkedPullRequestReference(fallback);
  // Mounted for its answers, which land in the shared summary read below.
  useEnvironmentQuery(
    !enabled || environmentId === null || reference === null
      ? null
      : linkedPullRequestDetailAtom({ environmentId, input: reference }),
  );
  const detail = useSharedPullRequestSummary(environmentId, reference);
  return currentStatus ?? (detail === null ? null : summaryStatus(detail));
}

export function useLinkedThreadPullRequest(
  environmentId: EnvironmentId | null,
  linkedPullRequest: ThreadLinkedPullRequest | null | undefined,
  enabled = true,
  pullRequests?: ReadonlyArray<ThreadPullRequestLink>,
  branchPullRequest?: ThreadLinkedPullRequest | null,
  projectId?: ProjectId,
): LinkedThreadPullRequestStatus | null {
  const supportsLinks = useSupportsMultiplePullRequests(environmentId);
  return useLinkedThreadPullRequestWithSupport(
    environmentId,
    linkedPullRequest,
    enabled,
    pullRequests,
    branchPullRequest,
    projectId,
    supportsLinks,
  );
}

function summaryStatus(detail: PullRequestSummary): LinkedThreadPullRequestStatus {
  return {
    pr: pullRequestDetailToVcsStatus(detail),
    sourceControlProvider: {
      kind: detail.provider,
      name: sourceControlClients.get(detail.provider).label,
      baseUrl: "",
    },
  };
}

export function useLinkedPullRequestStatus(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  link: ThreadPullRequestLink | null,
): LinkedThreadPullRequestStatus | null {
  const summary = useLinkedThreadPullRequestSummary(environmentId, projectId, link);
  return summary === null
    ? link === null
      ? null
      : linkedPullRequestSnapshotStatus(link)
    : summaryStatus(summary);
}

function linkedPullRequestReference(fallback: ThreadLinkedPullRequest) {
  const host = sourceControlClients.parseChangeRequestUrl(fallback.url)?.link.host;
  return { ...fallback, ...(host === undefined ? {} : { host }) };
}

function changeRequestTerminologyForUrl(url: string | undefined) {
  const host = url === undefined ? null : sourceControlClients.findByChangeRequestUrl(url);
  return (host ?? sourceControlClients.get(undefined)).changeRequest;
}

export function linkedPullRequestSnapshotStatus(
  link: ThreadPullRequestLink,
): LinkedThreadPullRequestStatus | null {
  const snapshot = link.snapshot;
  if (snapshot === null) return null;
  const kind = (
    sourceControlClients.findByChangeRequestUrl(link.url) ?? sourceControlClients.get(undefined)
  ).kind;
  return {
    pr: {
      number: link.number,
      url: link.url,
      title: snapshot.title,
      state: snapshot.state,
      isDraft: snapshot.isDraft,
      headRef: snapshot.headBranch,
      baseRef: snapshot.baseBranch,
      ...(snapshot.updatedAt === null ? {} : { updatedAt: snapshot.updatedAt }),
    },
    sourceControlProvider: { kind, name: kind, baseUrl: "" },
  };
}

export {
  resolveThreadPullRequestBadge,
  type ThreadPullRequestBadge,
} from "@t3tools/client-runtime/thread-pull-requests";

export interface ThreadPullRequestBadgePresentation {
  readonly Icon: PullRequestGlyphIcon;
  readonly toneClassName: string;
  readonly label: string;
  readonly text: string | number;
  readonly more: number;
}

function resolveThreadPullRequestBadgePresentation({
  badge,
  number,
  url,
  status,
  t,
}: {
  readonly badge: ThreadPullRequestBadge | null;
  readonly number?: number | undefined;
  readonly url?: string | undefined;
  readonly status: PrStatusIndicator | null;
  readonly t: (key: string, values?: Readonly<Record<string, string | number>>) => string;
}): ThreadPullRequestBadgePresentation | null {
  const terminology = changeRequestTerminologyForUrl(url);
  if (badge?.kind === "stack") {
    const aggregate = PULL_REQUEST_STATE_PRESENTATION[badge.state];
    return {
      Icon: PullRequestGlyph.stack,
      toneClassName: aggregate.toneClassName,
      label: t("Stack of {layers} {items}, {state}", {
        layers: badge.layers,
        items: terminology.plural,
        state: t(aggregate.label.toLowerCase()),
      }),
      text: badge.layers,
      more: badge.layers - 1,
    };
  }
  if (number === undefined || url === undefined) return null;

  const tooltip =
    status?.tooltip ??
    t("{label} #{number}, status pending", {
      label: terminology.shortLabel,
      number,
    });
  if (badge?.kind === "pull-request" && badge.others > 0) {
    const aggregate = PULL_REQUEST_STATE_PRESENTATION[badge.state];
    return {
      Icon: aggregate.Icon,
      toneClassName: aggregate.toneClassName,
      label: t("{tooltip}, and {count} more linked; overall {state}", {
        tooltip,
        count: badge.others,
        state: t(aggregate.label.toLowerCase()),
      }),
      text: `+${badge.others + 1}`,
      more: badge.others,
    };
  }
  return {
    Icon: status?.Icon ?? PullRequestGlyph.pullRequest,
    toneClassName: status?.colorClass ?? "text-muted-foreground",
    label: tooltip,
    text: number,
    more: 0,
  };
}

export function ThreadPullRequestBadgeControl({
  render,
  badge,
  environmentId,
  projectId,
  pullRequests,
  number,
  url,
  status,
  onOpenList,
  onOpenPullRequest,
  side = "top",
}: {
  render: ReactElement<{ render?: useRender.RenderProp }>;
  badge: ThreadPullRequestBadge | null;
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  number?: number | undefined;
  url?: string | undefined;
  status: PrStatusIndicator | null;
  onOpenList: () => void;
  onOpenPullRequest: (event: MouseEvent<HTMLElement>, url?: string) => void;
  side?: "top" | "right";
}) {
  const { t } = useTranslation();
  const presentation = resolveThreadPullRequestBadgePresentation({ badge, number, url, status, t });
  if (presentation === null) return null;
  return (
    <PullRequestBadge
      render={render}
      presentation={presentation}
      opensList={badge !== null && (badge.kind === "stack" || badge.others > 0)}
      url={url}
      number={number}
      status={status}
      environmentId={environmentId}
      projectId={projectId}
      pullRequests={pullRequests}
      onOpenList={onOpenList}
      side={side}
      onOpenPullRequest={onOpenPullRequest}
    />
  );
}

function PullRequestBadge({
  render,
  presentation,
  opensList,
  url,
  number,
  status,
  environmentId,
  projectId,
  pullRequests,
  onOpenList,
  onOpenPullRequest,
  side = "top",
}: {
  render: ReactElement<{ render?: useRender.RenderProp }>;
  presentation: NonNullable<ReturnType<typeof resolveThreadPullRequestBadgePresentation>>;
  opensList: boolean;
  url: string | undefined;
  number: number | undefined;
  status: PrStatusIndicator | null;
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  onOpenList: () => void;
  onOpenPullRequest: (event: MouseEvent<HTMLElement>, url?: string) => void;
  side?: "top" | "right";
}) {
  const onClick = opensList
    ? (event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenList();
      }
    : onOpenPullRequest;
  const element = opensList ? (
    <button type="button" />
  ) : (
    <a href={url} target="_blank" rel="noopener noreferrer" />
  );
  const preloadTarget = opensList ? preloadThreadPullRequestsPanel : preloadPullRequestDetailPanel;
  const control = useRender({
    render,
    props: {
      render: element,
      "aria-label": presentation.label,
      onPointerEnter: preloadTarget,
      onFocus: preloadTarget,
      onPointerDown: (event: MouseEvent<HTMLElement>) => event.stopPropagation(),
      onClick,
    },
  });
  return (
    <SharedTooltipTrigger
      key={opensList ? "list" : "link"}
      render={control}
      side={side}
      {...(side === "right" ? { align: "start" as const } : {})}
      sideOffset={0}
      holdPositionOnExit={side === "right"}
      variant="glass"
      width="card"
      textFormat="left"
      label={
        <>
          <div
            className="-mx-1 max-h-[calc(var(--available-height)-0.5rem-2px)] overflow-y-auto overscroll-contain"
            onContextMenu={(event) => event.stopPropagation()}
          >
            {pullRequests.some((link) => link.source !== "stack-dismissed") ? (
              <ThreadPullRequestsMiniList
                environmentId={environmentId}
                projectId={projectId}
                pullRequests={pullRequests}
                onShowAll={onOpenList}
                onOpenPullRequest={onOpenPullRequest}
              />
            ) : number !== undefined && url !== undefined ? (
              <ul className="flex flex-col gap-1">
                <ThreadPullRequestMiniListItem
                  number={number}
                  url={url}
                  title={status?.tooltipTitle ?? presentation.label}
                  presentation={presentation}
                  onOpenPullRequest={onOpenPullRequest}
                />
              </ul>
            ) : null}
          </div>
        </>
      }
    >
      <span className={cn("contents font-normal text-xs tabular-nums", presentation.toneClassName)}>
        <presentation.Icon aria-hidden className="size-3 shrink-0" />
        <span className="max-w-16 truncate">{presentation.text}</span>
      </span>
    </SharedTooltipTrigger>
  );
}

const LINKED_ITEMS_PREVIEW_LIMIT = 8;

export function ThreadPullRequestsMiniList({
  environmentId,
  projectId,
  pullRequests,
  onOpenPullRequest,
  onShowAll,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  onOpenPullRequest?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
  onShowAll?: () => void;
}) {
  const { t } = useTranslation();
  const { shown, hiddenCount } = previewChains(openFirstPullRequestListLines(pullRequests));
  if (shown.length === 0) return null;
  const inset = onOpenPullRequest ? "px-1" : undefined;
  const row = (line: PullRequestListLine) => (
    <LinkedPullRequestMiniListItem
      key={`${line.link.host}/${line.link.repository}#${line.link.number}`}
      environmentId={environmentId}
      projectId={projectId}
      line={line}
      onOpenPullRequest={onOpenPullRequest}
    />
  );
  return (
    <>
      <ul className={cn("flex flex-col", onOpenPullRequest ? "gap-1" : "gap-1.5")}>
        {shown.map((lines) =>
          lines.length < 2 ? (
            lines.map(row)
          ) : (
            <li
              key={lines[0]!.chainKey}
              className={cn(
                "rounded-md outline outline-border/60",
                onOpenPullRequest ? "py-0.5" : "-mx-1.5 px-1.5 py-1",
              )}
            >
              <div className={cn("flex min-w-0 items-center gap-2 text-muted-foreground", inset)}>
                <PullRequestGlyph.stack aria-hidden className="size-3 shrink-0" />
                <span className="shrink-0 text-foreground">{t("Stack")}</span>
                <span className="min-w-0 truncate">
                  {t("{count} {items}", {
                    count: lines.length,
                    items: changeRequestTerminologyForUrl(lines[0]!.link.url).plural,
                  })}
                </span>
              </div>
              <ul
                className={cn("flex flex-col", onOpenPullRequest ? "mt-1 gap-1" : "mt-1.5 gap-1.5")}
              >
                {lines.map(row)}
              </ul>
            </li>
          ),
        )}
      </ul>
      {hiddenCount > 0 &&
        (onShowAll ? (
          <div className="mt-1 flex">
            <Button
              variant="ghost-muted"
              size="xs"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onShowAll();
              }}
            >
              {t("+{count} more in Pull requests", {
                count: hiddenCount,
              })}
            </Button>
          </div>
        ) : (
          <div className="px-1 pt-1 text-muted-foreground">
            {t("+{count} more", { count: hiddenCount })}
          </div>
        ))}
    </>
  );
}

function previewChains(lines: ReadonlyArray<PullRequestListLine>) {
  const shown: Array<Array<PullRequestListLine>> = [];
  for (const line of lines.slice(0, LINKED_ITEMS_PREVIEW_LIMIT)) {
    const last = shown.at(-1);
    if (last !== undefined && last[0]!.chainKey === line.chainKey) last.push(line);
    else shown.push([line]);
  }
  return { shown, hiddenCount: lines.length - LINKED_ITEMS_PREVIEW_LIMIT };
}

function LinkedPullRequestMiniListItem({
  environmentId,
  projectId,
  line,
  onOpenPullRequest,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  line: PullRequestListLine;
  onOpenPullRequest: ((event: MouseEvent<HTMLAnchorElement>, url: string) => void) | undefined;
}) {
  const linked = useLinkedPullRequestStatus(environmentId, projectId, line.link);
  const pr = linked?.pr ?? null;
  return (
    <ThreadPullRequestMiniListItem
      number={line.link.number}
      url={line.link.url}
      title={pr?.title ?? line.link.repository}
      presentation={
        pr === null
          ? null
          : resolvePullRequestState({ state: pr.state, isDraft: pr.isDraft ?? false })
      }
      onOpenPullRequest={onOpenPullRequest}
    />
  );
}

function ThreadPullRequestMiniListItem({
  number,
  url,
  title,
  presentation,
  onOpenPullRequest,
}: {
  number: number;
  url: string;
  title: string;
  presentation: Pick<ThreadPullRequestBadgePresentation, "Icon" | "toneClassName"> | null;
  onOpenPullRequest?: ((event: MouseEvent<HTMLAnchorElement>, url: string) => void) | undefined;
}) {
  const Icon = presentation?.Icon ?? PullRequestGlyph.pullRequest;
  const content = (
    <>
      <Icon
        aria-hidden
        className={cn("size-3 shrink-0", presentation?.toneClassName ?? "stroke-muted-foreground")}
      />
      <span className="shrink-0 font-mono tabular-nums">#{number}</span>
      <span className="min-w-0 truncate text-foreground/75" dir={textDirection(title)}>
        {title}
      </span>
    </>
  );
  return (
    <li>
      {onOpenPullRequest ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-2 rounded-sm px-1 py-1 hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onPointerEnter={preloadPullRequestDetailPanel}
          onFocus={preloadPullRequestDetailPanel}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => onOpenPullRequest(event, url)}
        >
          {content}
        </a>
      ) : (
        <div className="flex min-w-0 items-center gap-2">{content}</div>
      )}
    </li>
  );
}

export function prStatusIndicator(
  pr: ThreadPr,
  provider: VcsStatusResult["sourceControlProvider"] | null | undefined,
): PrStatusIndicator | null {
  if (!pr) return null;
  const { shortLabel } = sourceControlClients.get(provider?.kind).changeRequest;
  const state = resolvePullRequestState({ state: pr.state, isDraft: pr.isDraft === true });

  const tooltipLead = translateCurrent("{label} #{number} - {state}", {
    label: shortLabel,
    number: pr.number,
    state: translateCurrent(state.label),
  });
  return {
    label: translateCurrent("{label} {state}", {
      label: shortLabel,
      state: translateCurrent(state.label.toLowerCase()),
    }),
    colorClass: state.toneClassName,
    Icon: state.Icon,
    tooltip: translateCurrent("{label} #{number} - {state}: {title}", {
      label: shortLabel,
      number: pr.number,
      state: translateCurrent(state.label),
      title: pr.title,
    }),
    tooltipLead,
    tooltipTitle: pr.title,
    url: pr.url,
  };
}

export function ChangeRequestStatusIcon({
  state,
  isDraft = false,
  className,
}: Pick<NonNullable<ThreadPr>, "state"> & {
  readonly isDraft?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const presentation = resolvePullRequestState({ state, isDraft });
  return <presentation.Icon className={className} />;
}

function PrStatusTooltipContent({ status }: { status: PrStatusIndicator }) {
  return (
    <span className="flex max-w-[min(34rem,calc(100vw-2rem))] items-stretch overflow-hidden whitespace-nowrap">
      <span className="shrink-0 pr-2 font-medium">{status.tooltipLead}</span>
      <span className="min-h-4 shrink-0 border-border/70 border-l" aria-hidden="true" />
      <span className="min-w-0 truncate pl-2" dir={textDirection(status.tooltipTitle)}>
        {status.tooltipTitle}
      </span>
    </span>
  );
}

export function resolveDisplayedThreadPr(input: {
  pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  threadBranch: string | null;
  gitStatus: VcsStatusResult | null;
  linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  linkedPullRequestStatus?: LinkedThreadPullRequestStatus | null | undefined;
}): ThreadPr | null {
  const { threadBranch, gitStatus, linkedPullRequest, linkedPullRequestStatus } = input;
  if (linkedPullRequest != null) {
    return linkedPullRequestStatus?.pr ?? null;
  }
  if (
    threadBranch !== null &&
    gitStatus !== null &&
    gitStatus.refName === threadBranch &&
    gitStatus.pr != null &&
    !isThreadPullRequestDismissed(input.pullRequests ?? [], gitStatus.pr.url)
  ) {
    return gitStatus.pr;
  }

  return null;
}

export function resolveDisplayedThreadPrProvider(input: {
  threadBranch: string | null;
  gitStatus: VcsStatusResult | null;
  linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  linkedPullRequestStatus?: LinkedThreadPullRequestStatus | null | undefined;
}): VcsStatusResult["sourceControlProvider"] | undefined {
  const { threadBranch, gitStatus, linkedPullRequest, linkedPullRequestStatus } = input;
  if (linkedPullRequest != null) {
    return linkedPullRequestStatus?.sourceControlProvider;
  }
  if (
    threadBranch !== null &&
    gitStatus !== null &&
    gitStatus.refName === threadBranch &&
    gitStatus.pr != null
  ) {
    return gitStatus.sourceControlProvider;
  }

  return undefined;
}

export function terminalStatusFromRunningIds(
  runningTerminalIds: ReadonlyArray<string>,
): TerminalStatusIndicator | null {
  if (runningTerminalIds.length === 0) {
    return null;
  }
  return {
    label: "Terminal process running",
    colorClass: "text-teal-600 dark:text-teal-300/90",
    pulse: true,
  };
}

function synchronizeTerminalPulse(event: AnimationEvent<SVGSVGElement>) {
  if (event.animationName !== "status-pulse") return;

  for (const animation of event.currentTarget.getAnimations()) {
    if ("animationName" in animation && animation.animationName === "status-pulse") {
      animation.startTime = 0;
    }
  }
}

export function ThreadTerminalStatusButton({
  threadRef,
  terminalIds,
  onThreadActivate,
}: {
  threadRef: ScopedThreadRef;
  terminalIds: readonly string[];
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const { t } = useTranslation();
  const view = useOwnerWindow();
  const terminalId = terminalIds[0];
  if (terminalId === undefined) return null;
  const status = terminalStatusFromRunningIds(terminalIds);
  const label =
    terminalIds.length === 1
      ? t("1 terminal process running. Open terminal")
      : t("{count} terminal processes running. Open terminal", {
          count: terminalIds.length,
        });
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          data-testid={`sidebar-terminal-status-${threadRef.threadId}`}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            status?.colorClass,
          )}
          onPointerEnter={preloadThreadTerminalDrawer}
          onFocus={preloadThreadTerminalDrawer}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            revealThreadTerminal(threadRef, terminalId, {
              sheetLayout: readRightPanelSheetLayout(view),
            });
            onThreadActivate(threadRef);
          }}
        />
      }
      side="top"
      label={label}
    >
      <TerminalIcon
        className="size-3.5 motion-safe:animate-status-pulse"
        onAnimationStart={synchronizeTerminalPulse}
      />
    </SharedTooltipTrigger>
  );
}

function ThreadStatusLabel({
  status,
  compact = false,
}: {
  status: ThreadStatusPill;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const label = t(status.label);
  if (compact) {
    return (
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={`inline-flex size-3.5 shrink-0 items-center justify-center ${status.colorClass}`}
          />
        }
        side="top"
        label={label}
      >
        <span
          className={`size-[9px] rounded-full ${status.dotClass} ${
            status.pulse ? "motion-safe:animate-status-pulse" : ""
          }`}
        />
      </SharedTooltipTrigger>
    );
  }

  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className={`inline-flex items-center gap-1 text-3xs ${status.colorClass}`}
        />
      }
      side="top"
      label={label}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${status.dotClass} ${
          status.pulse ? "motion-safe:animate-status-pulse" : ""
        }`}
      />
      <span className="hidden md:inline">{label}</span>
    </SharedTooltipTrigger>
  );
}

export function ThreadRowLeadingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const { t } = useTranslation();
  const { leaseLiveStatus, rowRef } = useSidebarRowSubscriptionLease(false);
  // A new ref callback would detach and reattach the row, and each reattach sets lease state.
  const statusRef = useStableCallback((node: HTMLSpanElement | null) =>
    rowRef(node?.parentElement ?? null),
  );
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const threadProject = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const threadProjectCwd = threadProject?.workspaceRoot ?? null;
  const gitCwd = thread.worktreePath ?? threadProjectCwd;
  const linkedPullRequest = useLinkedThreadPullRequest(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,
    thread.pullRequests,
    thread.branchPullRequest,
    thread.projectId,
  );
  const gitStatus = useEnvironmentQuery(
    leaseLiveStatus &&
      thread.linkedPullRequest == null &&
      (thread.branch != null || thread.worktreePath !== null) &&
      gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: gitCwd, includeRemote: false },
        })
      : null,
  );
  const visibleGitStatus = useRetainedValue(
    JSON.stringify([thread.environmentId, gitCwd]),
    gitStatus.data,
  );
  const displayedPrInput = {
    threadBranch: thread.branch,
    gitStatus: visibleGitStatus,
    linkedPullRequest: thread.linkedPullRequest,
    linkedPullRequestStatus: linkedPullRequest,
    pullRequests: thread.pullRequests,
  };
  const detectedPr = resolveDisplayedThreadPr(displayedPrInput);
  const branchPrLinkedElsewhere = useBranchPullRequestLinkedElsewhere(
    thread.environmentId,
    thread,
    thread.linkedPullRequest == null ? detectedPr : null,
  );
  const pr = branchPrLinkedElsewhere ? null : detectedPr;
  const prStatus = prStatusIndicator(pr, resolveDisplayedThreadPrProvider(displayedPrInput));
  const threadStatus = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt,
    },
  });

  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  const pendingLink =
    pr === null && supportsMultiplePullRequests
      ? resolveThreadCurrentPullRequestLink(thread.pullRequests)
      : null;

  return (
    <span
      ref={statusRef}
      className={
        prStatus || threadStatus ? "inline-flex shrink-0 items-center gap-1.5" : "contents"
      }
    >
      {prStatus && pr ? (
        <SharedTooltipTrigger
          render={
            <span
              aria-label={prStatus.tooltip}
              className={`inline-flex items-center justify-center ${prStatus.colorClass}`}
            />
          }
          side="top"
          label={
            <>
              <PrStatusTooltipContent status={prStatus} />
            </>
          }
        >
          <ChangeRequestStatusIcon state={pr.state} isDraft={pr.isDraft} className="size-3" />
        </SharedTooltipTrigger>
      ) : null}
      {pendingLink ? (
        <PullRequestGlyph.pullRequest
          className="size-3 text-muted-foreground"
          aria-label={t("{label} #{number}, status pending", {
            label: changeRequestTerminologyForUrl(pendingLink.url).shortLabel,
            number: pendingLink.number,
          })}
        />
      ) : null}
      {threadStatus ? <ThreadStatusLabel status={threadStatus} /> : null}
    </span>
  );
}

export function ThreadRowTrailingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const { t } = useTranslation();
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isRemoteThread = thread.environmentId !== primaryEnvironmentId;
  const remoteEnvLabel = useEnvironmentLabel(isRemoteThread ? thread.environmentId : null);
  const threadEnvironmentLabel = isRemoteThread ? (remoteEnvLabel ?? t("Remote")) : null;
  const remoteMachine = useEnvironmentMachineKind(isRemoteThread ? thread.environmentId : null);
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const terminalStatusLabel = terminalStatus === null ? null : t(terminalStatus.label);

  if (!terminalStatus && !isRemoteThread) {
    return null;
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {terminalStatus ? (
        <SharedTooltipTrigger
          render={
            <span
              role="img"
              aria-label={terminalStatusLabel ?? undefined}
              className={`inline-flex items-center justify-center ${terminalStatus.colorClass}`}
            />
          }
          side="top"
          label={terminalStatusLabel ?? undefined}
        >
          <TerminalIcon
            className={`size-3 ${terminalStatus.pulse ? "motion-safe:animate-status-pulse" : ""}`}
            onAnimationStart={synchronizeTerminalPulse}
          />
        </SharedTooltipTrigger>
      ) : null}
      {isRemoteThread ? (
        <SharedTooltipTrigger
          render={
            <span
              aria-label={threadEnvironmentLabel ?? t("Remote")}
              className="inline-flex items-center justify-center"
            />
          }
          side="top"
          label={threadEnvironmentLabel}
        >
          <EnvironmentMachineIcon
            kind={remoteMachine}
            className="size-3 text-muted-foreground/60"
          />
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}

function settledPrHoverColorClass(state: ThreadPullRequestBadge["state"]): string {
  switch (state) {
    case "draft":
      return "group-hover/sidebar-row:text-zinc-500 dark:group-hover/sidebar-row:text-zinc-400/80";
    case "open":
      return "group-hover/sidebar-row:text-emerald-600 dark:group-hover/sidebar-row:text-emerald-300/90";
    case "merged":
      return "group-hover/sidebar-row:text-violet-600 dark:group-hover/sidebar-row:text-violet-300/90";
    case "closed":
      return "group-hover/sidebar-row:text-red-600 dark:group-hover/sidebar-row:text-red-300/90";
  }
}

// Search rows are already buttons, so this renders the sidebar badge's look without its controls.
export function ThreadSearchPullRequestNumber({
  thread,
  query,
  enabled = true,
  settled = false,
}: {
  thread: SidebarThreadSummary;
  query: string;
  enabled?: boolean;
  settled?: boolean;
}) {
  const match = findNamedThreadPullRequest(
    foldSearchQuery(query),
    threadSearchPullRequests(thread),
  );
  const matched = match !== undefined || pullRequestMatchesSearchQuery(thread, query);
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  const linked = useLinkedThreadPullRequest(
    thread.environmentId,
    thread.linkedPullRequest,
    enabled && matched,
    thread.pullRequests,
    thread.branchPullRequest,
    thread.projectId,
  );
  const { t } = useTranslation();
  const badge = useSharedThreadPullRequestBadge(
    thread.environmentId,
    thread.projectId,
    supportsMultiplePullRequests ? thread.pullRequests : undefined,
  );
  if (!matched) return null;
  const current = supportsMultiplePullRequests
    ? resolveThreadCurrentPullRequestLink(thread.pullRequests)
    : null;
  const pr = linked?.pr ?? null;
  // Stored references already carry a number, so the badge shows before PR details load.
  const stored =
    current ??
    [thread.linkedPullRequest, thread.branchPullRequest].find(
      (reference) =>
        reference != null &&
        (match
          ? referencesNameLink(match.references, reference.url)
          : pullRequestMatchesSearchQuery({ linkedPullRequest: reference }, query)),
    );
  const currentNumber = pr?.number ?? stored?.number;
  const number = match?.number ?? currentNumber;
  const url = pr?.url ?? stored?.url;
  const matchesCurrent =
    match === undefined || (url !== undefined && referencesNameLink(match.references, url));
  const inGroup =
    matchesCurrent ||
    visibleThreadPullRequests(thread.pullRequests ?? []).some(
      (link) => match !== undefined && referencesNameLink(match.references, link.url),
    );
  const presentation = resolveThreadPullRequestBadgePresentation({
    badge: inGroup ? badge : null,
    number,
    url: matchesCurrent
      ? url
      : match?.references.find((reference) => /^https?:\/\//.test(reference)),
    status: matchesCurrent ? prStatusIndicator(pr, linked?.sourceControlProvider) : null,
    t,
  });
  if (presentation === null) return null;
  const label =
    number !== undefined && inGroup && badge?.kind === "stack"
      ? t("#{number}, {state}", { number, state: presentation.label })
      : presentation.label;
  const state =
    badge && presentation.more > 0
      ? badge.state
      : pr === null || !matchesCurrent
        ? null
        : pr.state === "open" && pr.isDraft
          ? "draft"
          : pr.state;
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums",
        settled
          ? cn("text-secondary-label transition-colors", state && settledPrHoverColorClass(state))
          : state === null
            ? "text-muted-foreground"
            : presentation.toneClassName,
      )}
    >
      {number !== undefined ? (
        <>
          <span className="font-mono">#{number}</span>
          {presentation.more > 0 ? <span className="opacity-60">+{presentation.more}</span> : null}
        </>
      ) : (
        <>
          {/* text-current opts out of the command palette's muted icon color. */}
          <presentation.Icon aria-hidden className="size-3 shrink-0 text-current" />
          <span>{presentation.text}</span>
        </>
      )}
    </span>
  );
}
