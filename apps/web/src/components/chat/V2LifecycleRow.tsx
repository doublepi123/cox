import { useTranslation } from "../../i18n";
import { textDirection } from "~/textDirection";
import { RUN_STOPPED_BY_PROVIDER_REASON, RUN_STOPPED_BY_USER_REASON } from "@t3tools/contracts";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { AgentElapsed } from "./AgentElapsed";
import { projectSubagentAt } from "@t3tools/client-runtime/state/subagentRuntime";
import { use, useState, type KeyboardEvent, type ReactNode } from "react";
import { useThreadShell, useProject } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useNavigate } from "@tanstack/react-router";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { environmentThreadDetails } from "../../state/threads";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { MiddleTruncate } from "../ui/middle-truncate";
import ChatMarkdown from "../ChatMarkdown";
import { sliceThoughtPreviewSource } from "./TimelineWorkEntryRow.logic";
import * as DateTime from "effect/DateTime";
import { TimelineRowCtx } from "./timelineRowContext";
import { WorkLogButton, WorkLogRow } from "./WorkLog";
import {
  resolveHandoffEndpoints,
  type HandoffEndpoints,
  type HandoffTimelineRun,
  resolveModelSwitchLabel,
} from "@t3tools/client-runtime/handoff";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  ProviderDriverKind,
  type OrchestrationV2ModelSwitch,
  type OrchestrationV2Notification,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ThreadReference,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Subagent,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
  type EnvironmentId,
  type NodeId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  BotIcon,
  CheckIcon,
  XIcon,
  CircleStopIcon,
  ChevronRightIcon,
  ArrowRightLeftIcon,
  ArrowRightIcon,
  EraserIcon,
  GitForkIcon,
  MessageSquareIcon,
} from "lucide-react";

import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { formatShortTimestamp } from "../../timestampFormat";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { cn } from "~/lib/utils";
import { TimelineSystemDivider } from "./TimelineSystemDivider";
import { ThreadNameLink } from "./ThreadNameLink";
import { subagentResumedSince } from "./V2LifecycleRow.logic";
import { Button, InlineButton } from "../ui/button";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { T3Wordmark } from "../T3Wordmark";
import { SubagentTaskDetails } from "./SubagentTaskDetails";
import { presentSubagentActivity } from "./subagentActivity";

export type { HandoffTimelineRun } from "@t3tools/client-runtime/handoff";

// The server writes these when no one gave a reason; anything else is an agent's own words.
function runStopReasonDetail(reason: string, t: (message: string) => string): string {
  if (reason === RUN_STOPPED_BY_USER_REASON) return t("Stopped by user");
  if (reason === RUN_STOPPED_BY_PROVIDER_REASON) return t("Stopped by the provider");
  return reason;
}

export function V2LifecycleRow(props: {
  readonly item: OrchestrationV2TurnItem;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly environmentId: EnvironmentId;
  readonly compact?: boolean | undefined;
  readonly resourceSummary?: boolean | undefined;
  readonly stoppedBy?: OrchestrationV2ThreadReference | undefined;
  readonly runs: ReadonlyArray<HandoffTimelineRun>;
  readonly onRetryWorkspacePreparation?: (() => void) | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const { t } = useTranslation();
  const { item } = props;
  if (item.type === "run_interrupt_result") {
    return (
      <>
        <TimelineSystemDivider
          label={t("Run interrupted")}
          detail={
            props.stoppedBy ? (
              <span>
                {runStopReasonDetail(item.message, t)}{" "}
                <ThreadNameLink
                  environmentId={props.environmentId}
                  reference={props.stoppedBy}
                  onOpenThread={props.onOpenThread}
                />
              </span>
            ) : (
              runStopReasonDetail(item.message, t)
            )
          }
          wrapDetail
          icon={CircleStopIcon}
        />
        {props.onRetryWorkspacePreparation ? (
          <div className="flex justify-center pb-2">
            <Button size="xs" variant="outline" onClick={props.onRetryWorkspacePreparation}>
              {t("Retry")}
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  if (item.type === "handoff") {
    return (
      <EnvironmentHandoffRow
        environmentId={props.environmentId}
        endpoints={resolveHandoffEndpoints(item, props.runs)}
        failed={item.status === "failed"}
      />
    );
  }
  if (item.type === "fork") {
    const relatedThreadId = item.source.type === "run" ? item.source.threadId : item.targetThreadId;
    return (
      <TimelineSystemDivider
        label={item.source.type === "run" ? t("Forked from conversation") : t("Conversation fork")}
        icon={GitForkIcon}
        actionLabel={item.source.type === "run" ? t("Open source conversation") : t("Open fork")}
        onAction={() => props.onOpenThread(relatedThreadId)}
      />
    );
  }
  if (item.type === "thread_created") {
    if (props.resourceSummary) {
      return (
        <div
          data-v2-item-type={item.type}
          className="flex min-w-0 items-center gap-3 rounded-lg border border-border/60 p-3"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60">
            <MessageSquareIcon className="size-4 text-secondary-label" aria-hidden />
          </span>
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium"
            dir={item.title ? textDirection(item.title) : undefined}
          >
            {item.title ?? t("Created thread")}
          </span>
          <Button
            size="xs"
            variant="outline"
            aria-label={t("Open {title}", { title: item.title ?? t("created thread") })}
            onClick={() => props.onOpenThread(item.targetThreadId)}
          >
            {t("Open chat")}
          </Button>
        </div>
      );
    }
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<T3Wordmark className="size-4 text-icon-muted" aria-hidden />}
        label={
          <>
            {t("Created thread")}
            {item.title ? ` · ${item.title}` : ""}
          </>
        }
        trailing={
          <InlineButton
            aria-label={t("Open {title}", { title: item.title ?? t("created thread") })}
            onClick={() => props.onOpenThread(item.targetThreadId)}
          >
            {t("Open chat")}
          </InlineButton>
        }
      />
    );
  }
  if (item.type === "subagent") {
    return (
      <SubagentTimelineLink
        parentRef={scopeThreadRef(props.environmentId, item.threadId)}
        projectedItem={props.projectedItem}
        compact={props.compact}
        subagentId={item.subagentId}
        providerInstanceId={item.providerInstanceId}
        origin={item.origin}
        status={item.status}
        driver={item.driver}
        title={formatSubagentDisplayTitle(item.title ?? t("Subagent"), item.prompt)}
        result={item.result}
        progress={item.progress}
        startedAt={item.startedAt}
        completedAt={item.completedAt}
        threadId={item.childThreadId}
        remote={item.remoteChild}
        onOpenThread={props.onOpenThread}
      />
    );
  }
  return null;
}

const STATUS_VISUALS: Record<
  OrchestrationV2TurnItem["status"],
  { dotClass: string; label: string }
> = {
  pending: { dotClass: "bg-info", label: "Queued" },
  running: { dotClass: "bg-info", label: "Running" },
  waiting: { dotClass: "bg-info", label: "Waiting" },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle · resumable" },
  completed: { dotClass: "bg-success", label: "Completed" },
  failed: { dotClass: "bg-destructive", label: "Failed" },
  cancelled: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
  interrupted: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
};

function subagentStatusVisual(status: OrchestrationV2TurnItem["status"]) {
  return STATUS_VISUALS[status];
}

const SETTLED_SUBAGENT_STATUSES = new Set<OrchestrationV2TurnItem["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const GENERIC_CHILD_END = /^Child task ended with status\b/i;

function plainDetail(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/^[ \t]*[-*][ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isoOrNull(value: DateTime.Utc | null | undefined): string | null {
  return value ? DateTime.formatIso(value) : null;
}

function SubagentAvatar({
  driver,
  displayName,
  iconUrl,
  status,
  plain,
}: {
  driver?: ProviderDriverKind | undefined;
  displayName?: string | undefined;
  iconUrl?: string | undefined;
  status?: OrchestrationV2TurnItem["status"] | undefined;
  plain?: boolean | undefined;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center",
        !plain && "rounded-full border border-border/70 bg-muted ring-2 ring-background",
      )}
    >
      {driver ? (
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={displayName ?? driver}
          acpRegistryIconUrl={iconUrl}
          className="z-auto"
          iconClassName={plain ? "size-4" : "size-3.5"}
        />
      ) : (
        <BotIcon className={plain ? "size-4 text-icon-muted" : "size-3.5 text-muted-foreground"} />
      )}
      {status ? (
        <span
          className={cn(
            "absolute -right-px -bottom-px size-2 rounded-full ring-2 ring-background",
            subagentStatusVisual(status).dotClass,
          )}
        />
      ) : null}
    </span>
  );
}

// Select strings; status pushes replace providers even when avatar fields are unchanged.
export function EnvironmentSubagentAvatar({
  environmentId,
  providerInstanceId,
  driver,
  remote,
  ...props
}: {
  environmentId: EnvironmentId;
  providerInstanceId: ProviderInstanceId;
  driver?: ProviderDriverKind | undefined;
  /** A task in a linked environment runs a provider instance there; its driver here is only a label. */
  remote?: OrchestrationV2RemoteTaskChild | undefined;
  status?: OrchestrationV2TurnItem["status"] | undefined;
  plain?: boolean | undefined;
}) {
  const providersAtom = providersIgnoringCheckedAtAtom(remote?.environmentId ?? environmentId);
  const providerDriver = useAtomValue(
    providersAtom,
    (providers) => providers.find((provider) => provider.instanceId === providerInstanceId)?.driver,
  );
  const displayName = useAtomValue(
    providersAtom,
    (providers) =>
      providers.find((provider) => provider.instanceId === providerInstanceId)?.displayName,
  );
  const iconUrl = useAtomValue(
    providersAtom,
    (providers) =>
      providers.find((provider) => provider.instanceId === providerInstanceId)?.iconUrl,
  );
  return (
    <SubagentAvatar
      {...props}
      driver={providerDriver ?? (remote === undefined ? driver : undefined)}
      displayName={displayName}
      iconUrl={iconUrl}
    />
  );
}

const NOTIFICATION_OUTCOME_STATUS: Record<
  OrchestrationV2Notification["outcome"],
  OrchestrationV2TurnItem["status"] | null
> = {
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  updated: null,
  unknown: null,
};

const NOTIFICATION_OUTCOME_LABEL: Record<OrchestrationV2Notification["outcome"], string> = {
  completed: "Finished",
  failed: "Failed",
  cancelled: "Stopped",
  updated: "Updated",
  unknown: "Finished",
};

export function SubagentNotificationLink(props: {
  readonly parentRef: ScopedThreadRef;
  readonly childThreadId: ThreadId;
  readonly taskIds?: ReadonlyArray<NodeId> | undefined;
  readonly outcome: OrchestrationV2Notification["outcome"];
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly fallback: ReactNode;
}) {
  const { t } = useTranslation();
  // Follow-up tasks share a child conversation; this notice reports a particular task result.
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(props.parentRef),
    (thread) =>
      thread?.projection.subagents.find((agent) =>
        props.taskIds === undefined
          ? agent.childThreadId === props.childThreadId
          : props.taskIds.includes(agent.id),
      ) ?? null,
  );
  if (agent === null) return props.fallback;
  const resumed =
    NOTIFICATION_OUTCOME_STATUS[props.outcome] !== null &&
    subagentResumedSince(agent, props.createdAt);
  return (
    <SubagentTimelineLink
      parentRef={props.parentRef}
      subagentId={agent.id}
      providerInstanceId={agent.providerInstanceId}
      origin={agent.origin}
      status={agent.status}
      driver={agent.driver}
      title={formatSubagentDisplayTitle(agent.title ?? t("Subagent"), agent.prompt)}
      result={agent.result}
      progress={agent.progress}
      startedAt={agent.startedAt}
      completedAt={agent.completedAt}
      threadId={props.childThreadId}
      onOpenThread={props.onOpenThread}
      {...(resumed
        ? {}
        : {
            event: {
              status: NOTIFICATION_OUTCOME_STATUS[props.outcome],
              label: t(NOTIFICATION_OUTCOME_LABEL[props.outcome]),
              timestamp: formatShortTimestamp(props.createdAt, props.timestampFormat),
            },
          })}
    />
  );
}

const SUBAGENT_DETAIL_PREVIEW_MAX_LENGTH = 2_048;

function SubagentTimelineLink(props: {
  readonly parentRef: ScopedThreadRef;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly compact?: boolean | undefined;
  readonly subagentId: NodeId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly driver: ProviderDriverKind;
  readonly title: string;
  readonly result: string | null;
  readonly progress: string | undefined;
  readonly status: OrchestrationV2TurnItem["status"];
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
  readonly threadId: ThreadId | null;
  /** The thread in a linked environment that runs this task, when it runs there. */
  readonly remote?: OrchestrationV2RemoteTaskChild | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly event?: {
    readonly status: OrchestrationV2TurnItem["status"] | null;
    readonly label: string;
    readonly timestamp: string;
  };
}) {
  const { t } = useTranslation();
  const projected = useAtomValue(environmentThreadDetails.threadAtom(props.parentRef), (thread) => {
    const agents = thread?.projection.subagents ?? [];
    const index = agents.findIndex((candidate) => candidate.id === props.subagentId);
    if (index < 0) return null;
    const agent = agents[index]!;
    return {
      agent,
      runtime: projectSubagentAt(agents, index)[0] ?? null,
    };
  });
  const agent = projected?.agent ?? null;
  const runtimeAgent = projected?.runtime ?? null;
  const projectedPrompt =
    props.projectedItem?.item.type === "subagent" ? props.projectedItem.item.prompt : "";
  const title = runtimeAgent
    ? formatSubagentDisplayTitle(runtimeAgent.title)
    : formatSubagentDisplayTitle(props.title, projectedPrompt);
  const ctx = use(TimelineRowCtx);
  const expansionKey = props.projectedItem?.item.id ?? props.subagentId;
  const expandedEntries = ctx?.workGroupViewState.expandedEntries;
  const [expanded, setExpanded] = useState(() => expandedEntries?.has(expansionKey) ?? false);
  const canExpand = props.projectedItem?.item.type === "subagent";
  const toggleExpanded = () => {
    const next = !expanded;
    if (next) expandedEntries?.add(expansionKey);
    else expandedEntries?.delete(expansionKey);
    ctx?.onToggleWorkEntry(expansionKey, !next);
    setExpanded(next);
  };
  const remote = props.remote ?? agent?.remoteChild;
  const remoteEnvironment = useEnvironment(remote?.environmentId ?? null);
  const navigate = useNavigate();
  const threadId = props.threadId;
  // A task in a linked environment opens there, if this client is connected to it.
  const open =
    threadId !== null
      ? () => props.onOpenThread(threadId)
      : remote !== undefined && remoteEnvironment !== null
        ? () =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(remote.environmentId, remote.threadId)),
            })
        : null;
  const liveStatus = agent?.status ?? props.status;
  const status = props.event ? props.event.status : liveStatus;
  const request = !props.event && threadId ? ctx?.subagentRequests?.get(threadId) : undefined;
  const attention =
    request === "approval" ? t("Needs approval") : request ? t("Needs input") : null;
  const statusLabel = props.event?.label ?? attention ?? t(subagentStatusVisual(liveStatus).label);
  const result = (agent?.result ?? props.result)?.trim();
  const progress = (agent?.progress ?? props.progress)?.trim();
  const settled = SETTLED_SUBAGENT_STATUSES.has(status ?? liveStatus);
  const failed = (status ?? liveStatus) === "failed";
  const activity = presentSubagentActivity(
    {
      status: liveStatus,
      streaming: runtimeAgent?.streaming,
      lastToolName: runtimeAgent?.lastToolName ?? null,
      recentActivity: runtimeAgent?.recentActivity ?? [],
      progress: progress ?? null,
      result: result ?? null,
      error: failed ? result : null,
    },
    t,
  );
  const activityTime =
    !settled && activity?.at
      ? formatShortTimestamp(activity.at, ctx?.timestampFormat ?? "locale")
      : null;
  const rawDetail = activity?.text ?? null;
  const detail =
    rawDetail && !GENERIC_CHILD_END.test(rawDetail) ? plainDetail(rawDetail) || null : null;
  const timing = {
    status: liveStatus,
    startedAt: isoOrNull(agent?.startedAt ?? props.startedAt),
    completedAt: isoOrNull(agent?.completedAt ?? props.completedAt),
  };
  const detailLabel =
    !attention &&
    detail !== null &&
    detail !== title &&
    (detail !== statusLabel || (liveStatus === "completed" && !result)) ? (
      <span
        data-subagent-activity
        dir="auto"
        className={cn(
          "min-w-0 flex-1 truncate",
          (failed || (activity?.isError && !settled)) && "text-destructive-foreground",
        )}
      >
        {activityTime ? (
          <>
            <time
              dateTime={activity?.at ?? undefined}
              className="text-muted-foreground tabular-nums"
            >
              {activityTime}
            </time>
            <span aria-hidden> · </span>
          </>
        ) : null}
        {detail.includes("/") && !detail.includes(" ") ? (
          <span className="min-w-0 flex">
            <MiddleTruncate value={detail} showTitle={false} />
          </span>
        ) : (
          <ChatMarkdown
            inline
            text={sliceThoughtPreviewSource(rawDetail ?? detail)}
            cwd={undefined}
            parseRawHtml={false}
            extensions={{
              preview: {
                fallback: detail,
                maxLength: SUBAGENT_DETAIL_PREVIEW_MAX_LENGTH,
                html: "text",
              },
            }}
          />
        )}
      </span>
    ) : null;
  const row = {
    "data-v2-item-type": "subagent",
    wrapLabel: !props.compact,
    "aria-description": statusLabel,
    icon: (
      <EnvironmentSubagentAvatar
        environmentId={props.parentRef.environmentId}
        providerInstanceId={props.providerInstanceId}
        driver={props.driver}
        remote={remote}
        plain
      />
    ),
    label: (
      <span
        className={cn("flex min-w-0", props.compact ? "items-baseline gap-2" : "flex-col gap-0.5")}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium text-foreground" dir={textDirection(title)}>
            {title}
          </span>
          {runtimeAgent?.role && runtimeAgent.role !== title ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground">
              {runtimeAgent.role}
            </span>
          ) : null}
          {remote !== undefined ? (
            <span className="max-w-1/3 truncate text-muted-foreground">
              {t("on {environment}", { environment: remote.label })}
            </span>
          ) : null}
          {attention ? (
            <span className="shrink-0 text-xs text-warning-foreground">{attention}</span>
          ) : null}
          {props.compact ? detailLabel : null}
        </span>
        {props.compact ? null : detailLabel}
      </span>
    ),
    trailing: (
      <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
        {props.event ? (
          <>
            <span className={cn(failed && "text-destructive-foreground")}>{statusLabel}</span>
            {props.event.timestamp}
          </>
        ) : (
          <>
            <AgentElapsed agent={timing} />
            {failed ? (
              <XIcon aria-hidden className="size-3.5 text-destructive" />
            ) : liveStatus === "completed" ? (
              <CheckIcon aria-hidden className="size-3.5 text-success" />
            ) : settled || liveStatus === "idle" ? (
              <CircleStopIcon aria-hidden className="size-3.5" />
            ) : (
              <Spinner size="sm" tone="muted" aria-label={statusLabel} />
            )}
            {canExpand ? (
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "size-3.5 text-icon-muted transition-transform duration-200",
                  expanded && "rotate-90",
                )}
              />
            ) : null}
          </>
        )}
      </span>
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          canExpand ? (
            <WorkLogRow
              {...row}
              onClick={toggleExpanded}
              toggle={{
                role: "button",
                tabIndex: 0,
                "aria-label": t("Details for subagent {title}", { title }),
                "aria-expanded": expanded,
                onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
                  if (
                    event.target === event.currentTarget &&
                    (event.key === "Enter" || event.key === " ")
                  ) {
                    event.preventDefault();
                    toggleExpanded();
                  }
                },
              }}
            >
              {expanded && props.projectedItem ? (
                <SubagentTaskDetails
                  projectedItem={props.projectedItem}
                  environmentId={props.parentRef.environmentId}
                  agent={runtimeAgent}
                  title={title}
                  statusLabel={statusLabel}
                  onOpenFullRecord={open}
                />
              ) : null}
            </WorkLogRow>
          ) : open === null ? (
            <WorkLogRow {...row} tabIndex={0} />
          ) : (
            <WorkLogButton {...row} aria-label={t("Open {title}", { title })} onClick={open} />
          )
        }
      />
      <ThreadHoverCardPopup>
        <SubagentTimelineTooltip
          {...props}
          title={title}
          remote={remote}
          elapsed={runtimeAgent ? <AgentElapsed agent={runtimeAgent} /> : null}
          model={agent?.model ?? null}
          modelSelection={agent?.modelSelection}
          status={liveStatus}
          result={agent?.result ?? props.result}
          progress={rawDetail ?? agent?.progress ?? props.progress}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}

function SubagentTimelineTooltip(
  props: Parameters<typeof SubagentTimelineLink>[0] & {
    model: string | null;
    modelSelection: OrchestrationV2Subagent["modelSelection"];
    elapsed: ReactNode;
  },
) {
  const environmentId = props.parentRef.environmentId;
  // Read providers only in the open popup to avoid per-row subscriptions.
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(props.remote?.environmentId ?? environmentId),
  );
  const parent = useThreadShell(props.parentRef)?.source;
  const childRef = props.threadId
    ? scopeThreadRef(environmentId, props.threadId)
    : props.remote
      ? scopeThreadRef(props.remote.environmentId, props.remote.threadId)
      : null;
  const child = useThreadShell(childRef)?.source;
  const parentProject = useProject(
    parent ? scopeProjectRef(environmentId, parent.projectId) : null,
  );
  const childProject = useProject(
    child && childRef ? scopeProjectRef(childRef.environmentId, child.projectId) : null,
  );
  return (
    <SubagentTooltipContent
      title={props.title}
      model={props.model}
      providerInstanceId={props.providerInstanceId}
      origin={props.origin}
      modelSelection={props.modelSelection}
      provider={providers.find((provider) => provider.instanceId === props.providerInstanceId)}
      providers={providers}
      driver={props.remote === undefined ? props.driver : undefined}
      elapsed={props.elapsed}
      status={props.status}
      result={props.result}
      progress={props.progress}
      parentThread={parent}
      childThread={child}
      parentProject={parentProject ?? undefined}
      childProject={childProject ?? undefined}
    />
  );
}

function EnvironmentHandoffRow({
  environmentId,
  ...props
}: {
  readonly environmentId: EnvironmentId;
  readonly endpoints: HandoffEndpoints;
  readonly failed: boolean;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  return <HandoffRow {...props} environmentId={environmentId} providers={providers} />;
}

export function FreshSessionRow() {
  const { t } = useTranslation();
  return <TimelineSystemDivider label={t("New session")} icon={EraserIcon} />;
}

const noSwitchProviders = Atom.make(EMPTY_SERVER_PROVIDERS);

/** A same-harness model or effort change. Shows only what changed. */
export function useModelSwitchNote(
  environmentId: EnvironmentId,
  modelSwitch: OrchestrationV2ModelSwitch | undefined,
) {
  const providers = useAtomValue(
    modelSwitch ? providersIgnoringCheckedAtAtom(environmentId) : noSwitchProviders,
  );
  if (!modelSwitch) return null;
  const label = resolveModelSwitchLabel(modelSwitch, providers, (model, provider) =>
    getTriggerDisplayModelName(model, provider?.driver),
  );
  if (label === null) return null;
  return (
    <span className="min-w-0 text-end text-xs text-muted-foreground wrap-break-word">{label}</span>
  );
}

/** Ends a thread that a fork was merged into, until the next message takes the context along. */
export function PendingMergeBackRow() {
  const { t } = useTranslation();
  return (
    <TimelineSystemDivider
      label={t("Context merged back. Your next message will include it.")}
      icon={PullRequestGlyph.merged}
    />
  );
}

export function HandoffRow(props: {
  readonly environmentId: EnvironmentId;
  readonly endpoints: HandoffEndpoints;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly pending?: boolean;
  readonly failed?: boolean;
}) {
  const { t } = useTranslation();
  const { from: fromEndpoints, to } = props.endpoints;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const derived = deriveProviderInstanceEntries(props.providers);
  const entries = settings ? applyProviderInstanceSettings(derived, settings, null) : derived;
  return (
    <TimelineSystemDivider
      label={props.pending ? t("Context handoff pending") : t("Context handoff")}
      icon={ArrowRightLeftIcon}
      centerDetail
      tone={props.failed ? "danger" : "neutral"}
      detail={
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
          {fromEndpoints.map((endpoint, index) => (
            <span
              key={`${endpoint.instanceId}:${endpoint.model ?? ""}`}
              className="inline-flex min-w-0 items-center"
            >
              <HandoffEndpoint
                entries={entries}
                instanceId={endpoint.instanceId}
                model={endpoint.model}
              />
              {index < fromEndpoints.length - 1 ? (
                <span aria-hidden="true" className="ml-0.5">
                  ,
                </span>
              ) : null}
            </span>
          ))}
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {fromEndpoints.length > 0 ? (
              <ArrowRightIcon aria-hidden="true" className="size-3 shrink-0" />
            ) : null}
            <HandoffEndpoint entries={entries} instanceId={to.instanceId} model={to.model} />
          </span>
        </span>
      }
    />
  );
}

function HandoffEndpoint(props: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly instanceId: ProviderInstanceId;
  readonly model?: string | undefined;
}) {
  const entry = props.entries.find((candidate) => candidate.instanceId === props.instanceId);
  const showBadge = entry !== undefined && shouldShowInstanceBadge(entry, props.entries);
  const model = props.model?.trim();
  const providerModel =
    model === undefined || model.length === 0
      ? undefined
      : entry?.models.find((candidate) => candidate.slug === model);
  const label =
    providerModel !== undefined
      ? getTriggerDisplayModelName(providerModel, entry?.driverKind)
      : model !== undefined && model.length > 0
        ? model
        : (entry?.displayName ?? props.instanceId);
  return (
    <Tooltip>
      <span className="inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <TooltipTrigger
          render={
            <ProviderInstanceIcon
              driverKind={entry?.driverKind ?? ProviderDriverKind.make(props.instanceId)}
              displayName={entry?.displayName ?? props.instanceId}
              accentColor={entry?.accentColor}
              acpRegistryAgentId={entry?.acpRegistryAgentId}
              acpRegistryIconUrl={entry?.acpRegistryIconUrl}
              showBadge={showBadge}
              size="compact"
              indicatorBackground="var(--background)"
            />
          }
        />
      </span>
      <TooltipPopup>
        {entry?.displayName ?? props.instanceId} · {label}
      </TooltipPopup>
    </Tooltip>
  );
}
