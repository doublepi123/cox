import { Link, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { subagentUsageAmount } from "@t3tools/client-runtime/state/thread-usage";
import { LegendList } from "@legendapp/list/react";
import {
  resolveSideThreadOpenTarget,
  sideThreadOpenIntentOf,
} from "@t3tools/client-runtime/side-thread";
import { getClientSettings } from "../../hooks/useSettings";
import { rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import { isMacPlatform } from "../../lib/utils";
import type { MouseEvent, ReactNode } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveVisibleSubagentInstances,
  isActiveSubagentStatus,
  isTerminalSubagentStatus,
  type VisibleSubagentInstance,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { settledGoneChildThreadIds } from "@t3tools/client-runtime/state/thread-subagents";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  NodeId,
  ThreadId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  CircleStopIcon,
  CircleXIcon,
  ClockIcon,
  LoaderCircleIcon,
  PauseIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  useDescendantSubagentShells,
  useQuietThreadProjection,
  useSubagentChildShellsComplete,
} from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import { formatContextWindowCost } from "./ContextWindowMeter.logic";
import { OmoSubagentConsole } from "./OmoSubagentConsole";
import { subagentInstanceSupportsNativeConsole } from "./nativeProviderFeatures.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { textDirection } from "~/textDirection";
import { formatSubagentActivityEntry, presentSubagentActivity } from "./subagentActivity";
import { hasThreadUsageAmount, ThreadUsageAmountView } from "./ThreadUsageAmount";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const VIRTUALIZED_AGENT_THRESHOLD = 24;

function SubagentDuration({
  startedAt,
  endedAtMs,
}: {
  readonly startedAt: string;
  readonly endedAtMs: number;
}) {
  const { t } = useTranslation();
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(endedAtMs)) return null;
  const seconds = Math.max(0, Math.floor((endedAtMs - startedMs) / 1000));
  const duration =
    seconds >= 3600
      ? t("{count}h", { count: Math.floor(seconds / 3600) })
      : seconds >= 60
        ? t("{count}m", { count: Math.floor(seconds / 60) })
        : t("{count}s", { count: seconds });
  return (
    <span className="shrink-0 tabular-nums" aria-label={t("Elapsed: {duration}", { duration })}>
      {duration}
    </span>
  );
}

function SubagentElapsed({ startedAt }: { readonly startedAt: string }) {
  const nowMs = useNowSecond();
  return <SubagentDuration startedAt={startedAt} endedAtMs={nowMs} />;
}

function SubagentDetail({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0">
      <dt className="font-medium text-foreground">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]">
        {children || t("Not reported")}
      </dd>
    </div>
  );
}

function NativeSubagentDetails({
  agent,
  modelLabel,
}: {
  readonly agent: VisibleSubagentInstance;
  readonly modelLabel: string | null;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const omp = agent.driver === "omp";
  const terminal = isTerminalSubagentStatus(agent.status);
  const usage = omp ? agent.usage : null;
  const occurrences = new Map<string, number>();
  return (
    <dl className="space-y-2 px-2.5 pb-2 pl-9 text-2xs">
      <SubagentDetail label={agent.objective ? t("Objective") : t("Task")}>
        {agent.objective ?? agent.prompt}
      </SubagentDetail>
      {agent.objective && agent.prompt !== agent.objective ? (
        <SubagentDetail label={t("Full prompt")}>
          <details>
            <summary className="min-h-6 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t("Show full prompt")}
            </summary>
            <pre className="mt-1 min-w-0 max-w-full whitespace-pre-wrap break-words font-sans [overflow-wrap:anywhere]">
              {agent.prompt}
            </pre>
          </details>
        </SubagentDetail>
      ) : null}
      {agent.role ? <SubagentDetail label={t("Role")}>{agent.role}</SubagentDetail> : null}
      {omp && modelLabel ? (
        <SubagentDetail label={agent.isFallback ? t("Fallback model") : t("Model")}>
          {modelLabel}
        </SubagentDetail>
      ) : null}
      {omp && agent.effort ? (
        <SubagentDetail label={t("Thinking strength")}>{agent.effort}</SubagentDetail>
      ) : null}
      {usage ? (
        <SubagentDetail label={t("Usage")}>
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
            {(
              [
                [t("Total tokens"), usage.totalTokens],
                [t("Tokens excluding cache reads"), usage.workTokens],
                [t("Input tokens"), usage.inputTokens],
                [t("Output tokens"), usage.outputTokens],
                [t("Reasoning tokens"), usage.reasoningOutputTokens],
                [t("Cache read"), usage.cachedInputTokens],
                [t("Cache write"), usage.cacheWriteTokens],
                [t("Context tokens"), usage.contextTokens],
                [t("Context window"), usage.contextWindow],
                [t("Model requests"), usage.requests],
                [t("Tool calls"), usage.toolUses],
              ] as const
            ).map(([label, count]) =>
              count === undefined ? null : (
                <span key={label}>
                  {label}: {count.toLocaleString(locale)}
                </span>
              ),
            )}
            {usage.costUsd === undefined ? null : (
              <span>
                {t("Cost")}: {formatContextWindowCost({ amount: usage.costUsd, currency: "USD" })}
              </span>
            )}
            {usage.durationMs === undefined ? null : (
              <span>
                {t("Duration")}: {t("{count}s", { count: usage.durationMs / 1000 })}
              </span>
            )}
          </span>
        </SubagentDetail>
      ) : null}
      {!terminal ? <SubagentDetail label={t("Progress")}>{agent.progress}</SubagentDetail> : null}
      {!terminal && agent.lastToolName && agent.lastToolName !== agent.progress ? (
        <SubagentDetail label={t("Current tool")}>{agent.lastToolName}</SubagentDetail>
      ) : null}
      {agent.recentActivity.length ? (
        <SubagentDetail label={t("Recent tool calls")}>
          <ol className="space-y-0.5">
            {agent.recentActivity.map((entry) => {
              const key = `${entry.at ?? ""}:${entry.summary}`;
              const occurrence = occurrences.get(key) ?? 0;
              occurrences.set(key, occurrence + 1);
              return (
                <li
                  key={`${key}:${occurrence}`}
                  className={cn(entry.isError && "text-destructive")}
                >
                  {entry.at ? (
                    <time dateTime={entry.at}>
                      {new Date(entry.at).toLocaleTimeString(locale)} ·{" "}
                    </time>
                  ) : null}
                  {formatSubagentActivityEntry(entry, t)}
                  {entry.isError ? ` · ${t("Failed")}` : null}
                </li>
              );
            })}
          </ol>
        </SubagentDetail>
      ) : null}
      <SubagentDetail label={t("Result")}>
        {agent.error === null ? agent.result : null}
      </SubagentDetail>
      <SubagentDetail label={t("Error")}>{agent.error}</SubagentDetail>
    </dl>
  );
}

function SubagentInstanceRow({
  agent,
  environmentId,
  projection,
  providers,
  settings,
  threadId,
}: {
  readonly threadId: ThreadId;
  readonly agent: VisibleSubagentInstance;
  readonly environmentId: EnvironmentId;
  readonly projection: Parameters<typeof subagentInstanceSupportsNativeConsole>[0]["projection"];
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: Parameters<typeof subagentUsageAmount>[1];
}) {
  const navigate = useNavigate();
  const openChild = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!agent.childThreadId || (event.button !== 0 && event.button !== 1)) return;
    event.preventDefault();
    const ref = scopeThreadRef(environmentId, ThreadId.make(agent.childThreadId));
    const host = rightPanelHostRef(scopeThreadRef(environmentId, threadId));
    const target = resolveSideThreadOpenTarget({
      preference: getClientSettings().sideThreadOpenTarget,
      intent: sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
      panelAvailable: host.threadId !== ref.threadId,
    });
    if (target === "panel") useRightPanelStore.getState().openSideChat(host, ref.threadId);
    else void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const entry = deriveProviderInstanceEntries(providers).find(
    (candidate) => candidate.instanceId === agent.providerInstanceId,
  );
  const provider = providers.find((candidate) => candidate.instanceId === agent.providerInstanceId);
  const { modelLabel, modelSlug } = resolveSubagentMetadata({
    model: agent.model,
    modelSelection: agent.modelSelection,
    provider,
  });
  const displayedModel = modelSlug ? modelLabel : null;
  const title = formatSubagentDisplayTitle(agent.title) || t("Untitled subagent");
  const running = agent.status === "running";
  const waiting = agent.status === "waiting";
  const terminal = isTerminalSubagentStatus(agent.status);
  const expandable = agent.origin === "provider_native" && agent.childThreadId === null;
  const supportsConsole =
    agent.kind === "subagent" &&
    subagentInstanceSupportsNativeConsole({
      driver: agent.driver,
      providerInstanceId: agent.providerInstanceId,
      projection,
    });
  const StatusIcon = running
    ? LoaderCircleIcon
    : waiting
      ? PauseIcon
      : agent.status === "completed"
        ? CheckCircleIcon
        : agent.status === "failed"
          ? CircleXIcon
          : terminal
            ? CircleStopIcon
            : ClockIcon;
  const statusLabel = t(
    {
      pending: "Queued",
      running: "Running",
      waiting: "Waiting",
      idle: "Idle",
      completed: "Completed",
      failed: "Failed",
      cancelled: "Cancelled",
      interrupted: "Interrupted",
    }[agent.status],
  );
  const activity = presentSubagentActivity(agent, t);
  const activityText =
    agent.status === "completed" && !agent.result?.trim() ? null : activity?.text;
  const usageAmount = subagentUsageAmount(agent, settings);
  const activityProgress =
    !terminal &&
    (agent.streaming === "thinking" || agent.streaming === "text") &&
    agent.progress &&
    agent.progress !== activity?.text
      ? ` · ${agent.progress}`
      : "";
  const className = cn(
    "group flex min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-xs",
    (agent.childThreadId || expandable) &&
      "outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring",
  );
  const content = (
    <>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex size-3.5 shrink-0 items-center justify-center",
              running
                ? "text-info"
                : waiting
                  ? "text-warning"
                  : agent.status === "failed"
                    ? "text-destructive"
                    : agent.status === "completed"
                      ? "text-success"
                      : "text-muted-foreground",
            )}
          >
            <StatusIcon aria-hidden className={cn("size-3.5", running && "animate-spin")} />
          </span>
          <span
            className="min-w-0 flex-1 truncate font-medium text-foreground"
            title={title}
            dir={textDirection(title)}
          >
            {title}
          </span>
          {hasThreadUsageAmount(usageAmount) ? (
            <span
              className="shrink-0 text-2xs text-muted-foreground"
              data-subagent-usage={agent.id}
            >
              <ThreadUsageAmountView amount={usageAmount} />
            </span>
          ) : null}
          <span id={`${detailsId}-status`} className="sr-only">
            {statusLabel}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2 ps-5.5 text-2xs text-muted-foreground">
          <span
            id={`${detailsId}-model`}
            dir="auto"
            className="min-w-0 flex-1 truncate"
            title={entry?.displayName ?? agent.driver}
          >
            {agent.role && agent.role !== title ? `${agent.role} · ` : null}
            {entry?.displayName ?? agent.driver}
            {" · "}
            {agent.model ? modelLabel : t("Model not reported")}
            {agent.driver === "omp" && agent.effort ? ` · ${agent.effort}` : null}
          </span>
          {agent.startedAt ? (
            terminal ? (
              agent.completedAt ? (
                <SubagentDuration
                  startedAt={agent.startedAt}
                  endedAtMs={Date.parse(agent.completedAt)}
                />
              ) : null
            ) : (
              <SubagentElapsed startedAt={agent.startedAt} />
            )
          ) : null}
          {agent.childThreadId ? (
            <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
          ) : expandable ? (
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-180")}
            />
          ) : null}
        </div>
        {activityText || (!terminal && agent.completionPercent !== undefined) ? (
          <div className="flex min-w-0 items-baseline gap-2 ps-5.5 text-2xs text-muted-foreground">
            <span
              dir="auto"
              className={cn("min-w-0 flex-1 truncate", activity?.isError && "text-destructive")}
              title={activityText ?? undefined}
            >
              {!terminal && agent.completionPercent !== undefined
                ? `${agent.completionPercent}% `
                : null}
              {activityText}
              {activityProgress}
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
  return (
    <div role="listitem" data-subagent-id={agent.id}>
      {agent.childThreadId ? (
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(
            scopeThreadRef(environmentId, ThreadId.make(agent.childThreadId)),
          )}
          onClick={openChild}
          onAuxClick={openChild}
          aria-label={t("Open subagent {title}", { title })}
          className={className}
        >
          {content}
        </Link>
      ) : expandable ? (
        <>
          <button
            type="button"
            aria-label={t("Details for subagent {title}", { title })}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-describedby={`${detailsId}-status ${detailsId}-model`}
            onClick={() => setExpanded((value) => !value)}
            className={cn(className, "w-full cursor-pointer text-left")}
          >
            {content}
          </button>
          <div id={detailsId} hidden={!expanded}>
            {expanded ? <NativeSubagentDetails agent={agent} modelLabel={displayedModel} /> : null}
            {expanded && supportsConsole ? (
              <OmoSubagentConsole
                key={`${environmentId}:${threadId}:${agent.id}`}
                threadId={threadId}
                environmentId={environmentId}
                subagentId={NodeId.make(agent.id)}
                inactive={terminal}
                reportedUsage={agent.driver === "omp" ? agent.usage : undefined}
              />
            ) : null}
          </div>
        </>
      ) : (
        <div className={className}>{content}</div>
      )}
    </div>
  );
}

type ThreadSubagentsPanelProps =
  | { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly threadRef: ScopedThreadRef };

function ThreadSubagentsPanelContent(props: ThreadSubagentsPanelProps) {
  const environmentId = "threadRef" in props ? props.threadRef.environmentId : props.environmentId;
  const threadId = "threadRef" in props ? props.threadRef.threadId : props.threadId;
  const isRightPanel = "threadRef" in props;
  const { t } = useTranslation();
  const ref = scopeThreadRef(environmentId, threadId);
  const thread = useQuietThreadProjection(ref);
  const childShells = useDescendantSubagentShells(ref);
  const childShellsComplete = useSubagentChildShellsComplete(ref);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_PROVIDERS;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const goneChildren = settledGoneChildThreadIds({
    projection: thread?.projection ?? null,
    shells: childShells,
    childShellsComplete,
  });
  const agents = deriveVisibleSubagentInstances(thread?.projection.subagents ?? [], goneChildren);
  const [groupExpanded, setGroupExpanded] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  if (agents.length === 0) {
    return isRightPanel ? (
      <div
        className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground"
        data-thread-subagents-panel
      >
        {t("No subagents for this thread yet.")}
      </div>
    ) : null;
  }
  const activeCount = agents.filter((agent) => isActiveSubagentStatus(agent.status)).length;
  const recentCount = agents.length - activeCount;
  const title = t(recentCount > 0 ? "Subagents" : "Active subagents");
  const completed = agents.filter((agent) => agent.status === "completed");
  const completedSlots = Math.max(0, 5 - (agents.length - completed.length));
  const canCollapseCompleted = completed.length > completedSlots;
  const hiddenCompleted =
    canCollapseCompleted && !showCompleted
      ? new Set(completed.slice(completedSlots).map((agent) => agent.id))
      : new Set<string>();
  const visibleAgents = groupExpanded
    ? agents.filter((agent) => !hiddenCompleted.has(agent.id))
    : [];
  const section = (
    <ThreadDetailsSection
      headingId={`thread-details-subagents-${threadId}`}
      title={title}
      showHeading={false}
      separated={false}
      data-thread-subagents-panel
    >
      <CollapsibleSectionHeader
        variant="panel"
        expanded={groupExpanded}
        onClick={() => setGroupExpanded((value) => !value)}
        accessory={
          <span
            className="shrink-0 text-2xs tabular-nums text-muted-foreground"
            aria-label={
              recentCount > 0
                ? t("{active} active subagents, {recent} recent subagents", {
                    active: activeCount,
                    recent: recentCount,
                  })
                : t("{count} active subagents", { count: activeCount })
            }
          >
            {agents.length}
          </span>
        }
      >
        <span className="font-semibold text-foreground">{title}</span>
      </CollapsibleSectionHeader>
      {groupExpanded ? (
        visibleAgents.length > VIRTUALIZED_AGENT_THRESHOLD ? (
          <LegendList<VisibleSubagentInstance>
            role="list"
            aria-label={t("Subagents")}
            data={visibleAgents}
            keyExtractor={(agent) => agent.id}
            renderItem={({ item: agent }) => (
              <SubagentInstanceRow
                agent={agent}
                environmentId={environmentId}
                projection={thread?.projection ?? null}
                providers={providers}
                settings={settings}
                threadId={threadId}
              />
            )}
            estimatedItemSize={56}
            estimatedListSize={{ height: 256, width: 400 }}
            drawDistance={400}
            style={{ height: 256 }}
            className="min-w-0 overflow-y-auto overscroll-contain"
          />
        ) : (
          <div
            role="list"
            aria-label={t("Subagents")}
            className="max-h-64 min-w-0 overflow-y-auto overscroll-contain"
          >
            {visibleAgents.map((agent) => (
              <SubagentInstanceRow
                key={agent.id}
                agent={agent}
                environmentId={environmentId}
                projection={thread?.projection ?? null}
                providers={providers}
                settings={settings}
                threadId={threadId}
              />
            ))}
          </div>
        )
      ) : null}
      {groupExpanded && canCollapseCompleted ? (
        <button
          type="button"
          aria-expanded={showCompleted}
          onClick={() => setShowCompleted((value) => !value)}
          className="ms-2.5 flex min-h-6 items-center gap-1 rounded px-1 text-2xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {showCompleted
            ? t("Hide completed tasks")
            : t("Show {count} completed", { count: completed.length - completedSlots })}
          <ChevronDownIcon aria-hidden className={cn("size-3", showCompleted && "rotate-180")} />
        </button>
      ) : null}
    </ThreadDetailsSection>
  );
  return isRightPanel ? (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3">{section}</div>
  ) : (
    section
  );
}

export function ThreadSubagentsPanel(props: ThreadSubagentsPanelProps) {
  const key =
    "threadRef" in props
      ? `${props.threadRef.environmentId}:${props.threadRef.threadId}`
      : `${props.environmentId}:${props.threadId}`;
  return <ThreadSubagentsPanelContent key={key} {...props} />;
}
