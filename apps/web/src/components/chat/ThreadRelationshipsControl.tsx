import { reconcileProjectedSubagent } from "./threadSubagentsPanel.logic";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipTrigger, TooltipPopup, TooltipProvider } from "../ui/tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import { useAtomValue } from "@effect/atom-react";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveWorkflowGroups,
  isOmpWorkpoolCoordinator,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { deriveProviderSubagentStatus } from "@t3tools/client-runtime/state/thread-execution";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isParentThreadRelationship,
  threadRelationshipRowStatus,
  orderWebThreadLineageRows,
  resolveMergeBackTargetThreadId,
  selectLatestSubagentsByChildThread,
  type ThreadRelationshipEdge,
  type ThreadRelationshipWalkRow,
} from "@t3tools/client-runtime/state/thread-relationships";
import {
  canDetachThreadProviderSession,
  resolveLatestMergeBackRun,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  isProviderNativeSubagentThread,
  NodeId,
  type EnvironmentId,
  type OrchestrationV2DelegatedFrom,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { groupBy } from "effect/Array";
import * as DateTime from "effect/DateTime";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  BotIcon,
  ChevronDownIcon,
  CornerLeftUpIcon,
  GitForkIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PlusIcon,
  SquareIcon,
  UnplugIcon,
} from "lucide-react";
import { memo, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  useProjects,
  useQuietThreadShellSelector,
  useReopenedRemoteTasks,
  useThreadHasSubagents,
  useThreadProjection,
  useThreadRelationshipShells,
} from "../../state/entities";
import {
  useEnvironmentConnected,
  useEnvironmentLabel,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { threadEnvironment } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { threadFamilies } from "../../state/threads";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentElapsed } from "./AgentElapsed";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { ThreadLineageWorkflowRow } from "./ThreadLineageWorkflowRow";
import { openRelatedSideThread } from "../../lib/sideChatPane";
import {
  sideThreadOpenIntentOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { isMacPlatform } from "../../lib/utils";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";

const THREAD_LINEAGE_INITIAL_COUNT = 6;
const THREAD_LINEAGE_PAGE_COUNT = 12;

function resolveThreadLineageWindow<Row>(
  rows: ReadonlyArray<Row>,
  visibleCount: number,
): { readonly visibleRows: ReadonlyArray<Row>; readonly hiddenCount: number } {
  const visibleRows = rows.slice(0, visibleCount);
  return { visibleRows, hiddenCount: rows.length - visibleRows.length };
}

function ThreadLineageRowList(props: {
  readonly hiddenCount: number;
  readonly onShowMore: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLUListElement>(null);
  const showMore = () => {
    const exhausting = props.hiddenCount <= THREAD_LINEAGE_PAGE_COUNT;
    props.onShowMore();
    // The button unmounts on the final page; focus the list so focus isn't dropped.
    if (exhausting) listRef.current?.focus({ preventScroll: true });
  };
  return (
    <>
      {/* ScrollArea's max-height viewport measures badly inside this scrolling panel. */}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label={t("Related threads")}
        className="m-0 max-h-[13.5rem] list-none overflow-y-auto overscroll-contain p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 has-data-workflow-expanded:max-h-[min(28rem,55dvh)]"
      >
        {props.children}
      </ul>
      {props.hiddenCount > 0 ? (
        <button
          type="button"
          onClick={showMore}
          className={`flex h-8 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground/70 hover:bg-black/[0.055] hover:text-foreground/80 dark:hover:bg-white/[0.075]`}
        >
          <PlusIcon aria-hidden className="size-4 shrink-0" />
          {t("Show {count} more", {
            count: Math.min(props.hiddenCount, THREAD_LINEAGE_PAGE_COUNT),
          })}
        </button>
      ) : null}
    </>
  );
}

type RemoteSubagent = OrchestrationV2Subagent & {
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
};

type LineageRow = ThreadRelationshipWalkRow | { readonly remote: RemoteSubagent };

const lineageRowStatus = (row: LineageRow) =>
  "remote" in row ? row.remote.status : row.edge.status;

const isFinishedAgentStatus = (status: string | null | undefined) =>
  ["completed", "failed", "error", "cancelled", "interrupted", "idle"].includes(status ?? "");

function ThreadLineageGroup<Row extends LineageRow>(props: {
  readonly label: string | null;
  readonly rows: ReadonlyArray<Row>;
  readonly expanded: boolean;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly children: (rows: ReadonlyArray<Row>) => ReactNode;
}) {
  const { t } = useTranslation();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(props.expanded);
  const expanded = props.onExpandedChange ? props.expanded : uncontrolledExpanded;
  const [visibleCount, setVisibleCount] = useState(THREAD_LINEAGE_INITIAL_COUNT);
  const { visibleRows, hiddenCount } = resolveThreadLineageWindow(props.rows, visibleCount);
  const failedCount = props.rows.filter((row) => {
    const status = lineageRowStatus(row);
    return status === "failed" || status === "error";
  }).length;
  if (props.rows.length === 0) return null;
  return (
    <div>
      {props.label ? (
        <ThreadDetailsControl
          aria-expanded={expanded}
          onClick={() => {
            const next = !expanded;
            if (props.onExpandedChange) props.onExpandedChange(next);
            else setUncontrolledExpanded(next);
          }}
        >
          <BotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {t(props.label)}
          </span>
          {failedCount > 0 ? (
            <SectionHeaderStatus>{t("{count} failed", { count: failedCount })}</SectionHeaderStatus>
          ) : null}
          {expanded ? null : (
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
              {props.rows.length}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              THREAD_DETAILS_PANEL_CHEVRON_CLASS,
              "transition-transform",
              !expanded && "-rotate-90",
            )}
          />
        </ThreadDetailsControl>
      ) : null}
      {expanded ? (
        <ThreadLineageRowList
          hiddenCount={hiddenCount}
          onShowMore={() => setVisibleCount((count) => count + THREAD_LINEAGE_PAGE_COUNT)}
        >
          {props.children(visibleRows)}
        </ThreadLineageRowList>
      ) : null}
    </div>
  );
}

const RELATIONSHIP_HINTS = {
  "Context transfer": "Open context transfer in this chat",
  Subagent: "Open subagent in this chat",
  "Parent agent": "Open parent agent in this chat",
  Fork: "Open fork in this chat",
  "Parent thread": "Open parent thread in this chat",
  "Side chat": "Open side chat in this chat",
} as const;

type RelationshipLabel = keyof typeof RELATIONSHIP_HINTS;

function relationshipLabel(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
): RelationshipLabel {
  if (edge.kind === "transfer") return "Context transfer";
  if (edge.kind === "subagent") {
    return edge.sourceThreadId === currentThreadId ? "Subagent" : "Parent agent";
  }
  return edge.sourceThreadId === currentThreadId ? "Fork" : "Parent thread";
}

function relationshipThreadTitle(input: {
  readonly title: string;
  readonly isSubagent: boolean;
}): string {
  if (!input.isSubagent) return input.title;
  return formatSubagentDisplayTitle(input.title);
}

/**
 * A task delegated to a linked environment. It has no thread here, so it opens
 * the thread there, when this client is connected to that environment.
 */
function LineageSubagentTooltip({
  childRef,
  ...props
}: Omit<ComponentProps<typeof SubagentTooltipContent>, "provider"> & {
  readonly childRef: ScopedThreadRef;
}) {
  // Idle children may be omitted from the shell. Read their family only while the card is open.
  const family = useEnvironmentQuery(
    props.origin === "app_owned" && props.childThread === undefined
      ? threadFamilies.familyAtom(childRef.environmentId, childRef.threadId)
      : null,
  );
  const child =
    props.childThread ?? family.data?.threads.find((thread) => thread.id === childRef.threadId);
  const selection = props.origin === "app_owned" ? child?.modelSelection : undefined;
  const providerInstanceId = selection?.instanceId ?? props.providerInstanceId;
  const provider = props.providers?.find((entry) => entry.instanceId === providerInstanceId);
  return (
    <SubagentTooltipContent
      {...props}
      model={selection?.model ?? props.model}
      providerInstanceId={providerInstanceId}
      modelSelection={selection ?? props.modelSelection}
      provider={provider}
      driver={provider?.driver ?? props.driver}
      childThread={child}
    />
  );
}

const selectShellTitle = (shell: { readonly title: string } | null) =>
  shell === null ? null : shell.title;

function RemoteSubagentRow(props: {
  readonly agent: RemoteSubagent;
  readonly provider: ServerProvider | undefined;
  readonly reopened: ReadonlySet<NodeId>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const connected = useEnvironmentConnected(props.agent.remoteChild.environmentId);
  const { remoteChild } = props.agent;
  const childRef = scopeThreadRef(remoteChild.environmentId, remoteChild.threadId);
  const childTitle = useQuietThreadShellSelector(childRef, selectShellTitle);
  const titles = useEnvironmentQuery(
    connected && childTitle === null
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: childRef.environmentId,
          input: { threadIds: [childRef.threadId] },
        })
      : null,
  );
  const status = props.reopened.has(props.agent.id) ? "running" : props.agent.status;
  const failed = status === "failed";
  const timing = {
    status,
    startedAt: props.reopened.has(props.agent.id)
      ? null
      : props.agent.startedAt
        ? DateTime.formatIso(props.agent.startedAt)
        : null,
    completedAt: props.reopened.has(props.agent.id)
      ? null
      : props.agent.completedAt
        ? DateTime.formatIso(props.agent.completedAt)
        : null,
  };
  const showElapsed = !failed && deriveSubagentElapsedMs(timing, 0) !== null;
  const title = relationshipThreadTitle({
    title: childTitle ?? titles.data?.[childRef.threadId]?.title ?? props.agent.title ?? "Subagent",
    isSubagent: true,
  });
  return (
    <li className="group relative flex h-8 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              disabled={!connected}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    scopeThreadRef(remoteChild.environmentId, remoteChild.threadId),
                  ),
                })
              }
            />
          }
        >
          <ThreadRelationshipIcon
            // The task's own driver here is only a "remote" label.
            driver={props.provider?.driver}
            provider={props.provider}
            fallbackIcon={BotIcon}
            status={status}
          />
          <span className="min-w-0 flex-1">
            <span
              className="block truncate text-left text-sm font-medium leading-4 text-foreground/85"
              dir={textDirection(title)}
            >
              {title}
            </span>
          </span>
          <span
            className={`shrink-0 text-2xs tabular-nums ${failed ? "text-destructive" : "text-muted-foreground"}`}
          >
            {t("on {environment}", { environment: remoteChild.label })} ·{" "}
            {showElapsed ? (
              <AgentElapsed agent={timing} compact />
            ) : (
              t(threadRelationshipStatusLabel(status))
            )}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          {!connected
            ? t("Runs on {environment}. Connect to it to open the thread there.", {
                environment: remoteChild.label,
              })
            : t("Open on {environment}", { environment: remoteChild.label })}
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/**
 * The thread on a linked environment whose agent delegated this one. It opens
 * there when this client is connected to that environment.
 */
const DelegatedFromRow = memo(function DelegatedFromRow(props: {
  readonly delegatedFrom: OrchestrationV2DelegatedFrom;
  readonly fallbackLabel: string | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { delegatedFrom } = props;
  const environmentLabel = useEnvironmentLabel(delegatedFrom.environmentId);
  const parentRef = scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const parentTitle = useQuietThreadShellSelector(parentRef, selectShellTitle);
  const label = environmentLabel ?? props.fallbackLabel;
  const title = parentTitle ?? delegatedFrom.title;
  return (
    <li className="group relative flex h-8 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              disabled={environmentLabel === null}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(parentRef),
                })
              }
            />
          }
        >
          <ThreadRelationshipIcon fallbackIcon={CornerLeftUpIcon} status={null} />
          <span className="min-w-0 flex-1">
            <span
              className="block truncate text-left text-sm font-medium leading-4 text-foreground/85"
              dir={textDirection(title)}
            >
              {title}
            </span>
          </span>
          {label ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {t("on {environment}", { environment: label })}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="left">
          {environmentLabel === null
            ? t("Delegated from {environment}. Connect to it to open the parent thread.", {
                environment: label ?? t("a linked environment"),
              })
            : t("Open parent agent")}
        </TooltipPopup>
      </Tooltip>
    </li>
  );
});

export function ThreadRelationshipsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly showLineage: boolean;
  readonly showSideChats: boolean;
}) {
  const { t: translateUi } = useTranslation();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const subagentsOpen = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, rightPanelHostRef(ref));
    return panel.isOpen && panel.activeSurfaceId === "subagents";
  });
  const panelLabel = subagentsOpen
    ? translateUi("Close right panel")
    : translateUi("Show subagents");
  const toggleSubagents = () => {
    const panels = useRightPanelStore.getState();
    if (subagentsOpen) {
      panels.setMaximized(rightPanelHostRef(ref), false);
      panels.close(ref);
    } else {
      panels.open(ref, "subagents");
    }
  };
  const projection = useThreadProjection(ref)?.projection ?? null;
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const relationshipShells = useThreadRelationshipShells(ref);
  const threadHasSubagents = useThreadHasSubagents(ref);
  const allProjects = useProjects();
  const archived = useArchivedThreadSnapshots([props.environmentId]);
  const archivedShells = archived.snapshots.find(
    (entry) => entry.environmentId === props.environmentId,
  )?.snapshot.threads;
  const currentThread =
    projection?.thread ??
    relationshipShells.find((thread) => thread.id === props.threadId) ??
    archivedShells?.find((thread) => thread.id === props.threadId);
  const parentThreadId =
    currentThread?.forkedFrom?.type === "run"
      ? currentThread.forkedFrom.threadId
      : currentThread?.lineage.parentThreadId;
  const parentShell = parentThreadId
    ? (relationshipShells.find((thread) => thread.id === parentThreadId) ??
      archivedShells?.find((thread) => thread.id === parentThreadId))
    : undefined;
  const parentRef =
    parentShell && isProviderNativeSubagentThread(parentShell)
      ? scopeThreadRef(props.environmentId, parentShell.id)
      : null;
  const parentProjection = useThreadProjection(parentRef)?.projection;
  const navigate = useNavigate();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack);
  const stopSession = useAtomCommand(threadEnvironment.stopSession);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );
  const [busyAction, setBusyAction] = useState<"merge" | "detach" | null>(null);
  const mergeErrorToastId = useRef<string | null>(null);
  const detachErrorToastId = useRef<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [expandedPreviousKey, setExpandedPreviousKey] = useState<string | null>(null);
  const threadScopeKey = scopedThreadKey(ref);
  const previousExpanded = expandedPreviousKey === threadScopeKey;
  const reopened = useReopenedRemoteTasks(ref);
  // Derive graphs after hooks to preserve their compiler cache.
  const providers = providersByEnvironment.get(props.environmentId);
  const derivedProviderEntries = deriveProviderInstanceEntries(providers ?? []);
  const providerEntries = settings
    ? applyProviderInstanceSettings(
        derivedProviderEntries,
        settings,
        currentThread?.projectId ?? null,
      )
    : derivedProviderEntries;
  const projects = allProjects.filter((project) => project.environmentId === props.environmentId);
  const parentNativeStatus = parentProjection
    ? deriveProviderSubagentStatus(parentProjection)?.status
    : undefined;
  const projected = projection?.subagents ?? [];
  const runtimeSubagents = projectedSubagentsToRuntime(projected);
  const byId = new Map(runtimeSubagents.map((agent) => [agent.id, agent]));
  const subagentsByThreadId = new Map(
    [...selectLatestSubagentsByChildThread(projected).entries()].map(
      ([childThreadId, subagent]) => [
        childThreadId,
        {
          ...byId.get(subagent.id)!,
          id: subagent.id,
          threadId: subagent.threadId,
          runId: subagent.runId,
          nativeTaskRef: subagent.nativeTaskRef,
          nativeStatus: subagent.status,
          parked: subagent.status === "idle" && subagent.parked === true,
          driver: subagent.driver,
          providerInstanceId: subagent.providerInstanceId,
          origin: subagent.origin,
          modelSelection: subagent.modelSelection,
        },
      ],
    ),
  );
  const workflowGroupsById = new Map(
    deriveWorkflowGroups(runtimeSubagents).map((group) => [group.workflow.id, group]),
  );
  const shells: ReadonlyArray<OrchestrationV2ThreadShell> = [
    ...relationshipShells,
    ...(archivedShells ?? []),
  ];
  const graph = deriveThreadRelationshipGraph({ threads: shells, projection });
  const currentProject = projects.find((project) => project.id === currentThread?.projectId);
  const latestMergeBackRun = projection === null ? null : resolveLatestMergeBackRun(projection);
  const mergeTargetThreadId = resolveMergeBackTargetThreadId(projection);
  const relationshipRows = orderWebThreadLineageRows({
    graph,
    rows: immediateThreadRelationships(graph, props.threadId),
    currentThreadId: props.threadId,
    mergeTargetThreadId,
  }).map((row) => {
    const agent =
      row.edge.kind === "subagent" && !isParentThreadRelationship(row.edge, props.threadId)
        ? subagentsByThreadId.get(row.threadId)
        : undefined;
    const workflowGroup = agent === undefined ? undefined : workflowGroupsById.get(agent.id);
    return workflowGroup === undefined
      ? row
      : { ...row, edge: { ...row.edge, status: workflowGroup.workflow.status } };
  });
  const canMerge = mergeTargetThreadId !== null && latestMergeBackRun !== null;
  const canDetach = projection ? canDetachThreadProviderSession(projection) : false;

  const {
    related = [],
    active = [],
    previous = [],
    sideChats = [],
  } = groupBy(relationshipRows, ({ threadId, edge }) => {
    const isParent = isParentThreadRelationship(edge, props.threadId);
    if (!isParent && graph.nodes.get(threadId)?.thread?.lineage.sideChat === true)
      return "sideChats";
    if (edge.kind !== "subagent" || isParent) return "related";
    return isFinishedAgentStatus(edge.status) ? "previous" : "active";
  });
  const { remoteActive = [], remotePrevious = [] } = groupBy(
    projected
      .filter((agent): agent is RemoteSubagent => agent.remoteChild !== undefined)
      .map((remote) => ({
        remote: reopened.has(remote.id)
          ? { ...remote, status: "running" as const, startedAt: null }
          : remote,
      })),
    ({ remote }) => (isFinishedAgentStatus(remote.status) ? "remotePrevious" : "remoteActive"),
  );
  const groups: ReadonlyArray<{
    readonly id: string;
    readonly label: string | null;
    readonly rows: ReadonlyArray<LineageRow>;
    readonly expanded: boolean;
  }> = [
    { id: "related", label: null, rows: related, expanded: true },
    { id: "active", label: null, rows: [...active, ...remoteActive], expanded: true },
    {
      id: "previous",
      label: "Previous agents",
      rows: [...previous, ...remotePrevious],
      expanded: previousExpanded,
    },
  ];
  const liveShellIds = new Set(relationshipShells.map((thread) => thread.id));
  const hasOmittedAppOwnedChild = (rows: ReadonlyArray<ThreadRelationshipWalkRow>) =>
    rows.some(({ threadId, edge }) => {
      if (edge.kind !== "subagent" || isParentThreadRelationship(edge, props.threadId)) {
        return false;
      }
      const agent = subagentsByThreadId.get(threadId);
      return agent?.origin === "app_owned" && !liveShellIds.has(threadId);
    });
  const family = useEnvironmentQuery(
    props.showLineage &&
      (hasOmittedAppOwnedChild(active) || (previousExpanded && hasOmittedAppOwnedChild(previous)))
      ? threadFamilies.familyAtom(props.environmentId, props.threadId)
      : null,
  );
  const familyShellById = new Map(
    (family.data?.threads ?? []).map((thread) => [thread.id, thread]),
  );
  const runningCount =
    projected.filter(
      (agent) =>
        agent.childThreadId === null &&
        agent.status === "running" &&
        !isOmpWorkpoolCoordinator(agent),
    ).length +
    active.filter(({ edge }) => edge.status === "running").length +
    reopened.size;

  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = currentThread?.delegatedFrom;

  const hasSubagents =
    subagentsOpen || active.length > 0 || remoteActive.length > 0 || threadHasSubagents;
  const lineageVisible =
    props.showLineage &&
    (hasSubagents ||
      related.length > 0 ||
      active.length > 0 ||
      previous.length > 0 ||
      runningCount > 0 ||
      remoteActive.length > 0 ||
      remotePrevious.length > 0 ||
      delegatedFrom !== undefined ||
      // Disconnect lives in this heading, so a thread with only side chats still shows it.
      (canDetach && sideChats.length > 0));
  const sideChatsVisible = props.showSideChats && sideChats.length > 0;
  const runningSideChats = sideChats.filter(({ edge }) => edge.status === "running").length;

  if (!lineageVisible && !sideChatsVisible) {
    return null;
  }

  // Idle children can be omitted from the shell; opening one loads its own detail.
  const openThread = (threadId: ThreadId, intent: SideThreadOpenIntent = "primary") => {
    openRelatedSideThread({
      thread: graph.nodes.get(threadId)?.thread ?? null,
      threadRef: scopeThreadRef(props.environmentId, threadId),
      current: currentThread?.lineage.parentThreadId === threadId ? null : ref,
      intent,
      navigate: (target) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        }),
    });
  };

  const merge = async () => {
    if (!latestMergeBackRun || mergeTargetThreadId === null || busyAction !== null) return;
    if (mergeErrorToastId.current !== null) {
      toastManager.close(mergeErrorToastId.current);
      mergeErrorToastId.current = null;
    }
    setBusyAction("merge");
    const result = await mergeBack({
      environmentId: props.environmentId,
      input: {
        sourceThreadId: props.threadId,
        targetThreadId: mergeTargetThreadId,
        runId: latestMergeBackRun.id,
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      mergeErrorToastId.current = toastManager.add({
        type: "error",
        title: translateCurrent("Could not merge back"),
      });
      return;
    }
    openThread(mergeTargetThreadId);
  };

  const detach = async () => {
    if (!canDetach || busyAction !== null) return;
    if (detachErrorToastId.current !== null) {
      toastManager.close(detachErrorToastId.current);
      detachErrorToastId.current = null;
    }
    setBusyAction("detach");
    const result = await stopSession({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      detachErrorToastId.current = toastManager.add({
        type: "error",
        title: translateCurrent("Could not disconnect agent session"),
      });
    }
  };

  const stopSubagent = async (
    childThreadId: ThreadId,
    agent: Pick<OrchestrationV2Subagent, "id" | "threadId">,
  ) => {
    if (stoppingId !== null) return;
    setStoppingId(childThreadId);
    const result = await interruptTurn({
      environmentId: props.environmentId,
      input: { threadId: agent.threadId, subagentId: agent.id },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: translateCurrent("Could not stop subagent") });
    }
  };

  const stopWorkflow = async (subagentId: string) => {
    if (stoppingId !== null) return;
    setStoppingId(subagentId);
    const result = await stopWorkflowCommand({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, subagentId: NodeId.make(subagentId) },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: translateCurrent("Could not stop workflow") });
    }
  };

  const parentTitle =
    mergeTargetThreadId === null
      ? null
      : (graph.nodes.get(mergeTargetThreadId)?.thread?.title ?? null);

  const renderRelationshipRow = ({ threadId, edge }: ThreadRelationshipWalkRow) => {
    const node = graph.nodes.get(threadId);
    const childThread =
      (liveShellIds.has(threadId) ? node?.thread : familyShellById.get(threadId)) ??
      node?.thread ??
      null;
    const isSubagent = edge.kind === "subagent";
    const isMergeTarget = threadId === mergeTargetThreadId;
    const isParent = isParentThreadRelationship(edge, props.threadId);
    const rowStatus =
      (isParent && threadId === parentRef?.threadId
        ? (node?.thread?.activityRunStatus ?? parentNativeStatus)
        : undefined) ?? threadRelationshipRowStatus(graph, { threadId, edge });
    const RelationshipIcon = isParent
      ? CornerLeftUpIcon
      : isSubagent
        ? BotIcon
        : node?.thread?.lineage.sideChat === true
          ? MessagesSquareIcon
          : GitForkIcon;
    const relationship: RelationshipLabel =
      node?.thread?.lineage.sideChat === true && !isParent
        ? "Side chat"
        : relationshipLabel(edge, props.threadId);
    const projectedAgent = isSubagent && !isParent ? subagentsByThreadId.get(threadId) : undefined;
    const workflowGroup =
      projectedAgent === undefined ? undefined : workflowGroupsById.get(projectedAgent.id);
    const agent = workflowGroup
      ? projectedAgent
      : (reconcileProjectedSubagent(projectedAgent, childThread) ?? undefined);
    const failed = rowStatus === "failed" || rowStatus === "error";
    const parked = projectedAgent?.parked === true;
    const canStop =
      agent &&
      (agent.origin === "app_owned" ||
        (agent.origin === "provider_native" &&
          agent.driver === "claudeAgent" &&
          agent.runId != null &&
          agent.nativeTaskRef?.strength === "strong" &&
          agent.nativeTaskRef.nativeId !== null &&
          ["pending", "running", "waiting"].includes(agent.nativeStatus))) &&
      agent.startedAt &&
      ["pending", "running", "waiting"].includes(agent.status);
    const threadTitle = relationshipThreadTitle({
      title: workflowGroup?.workflow.workflowName ?? childThread?.title ?? agent?.title ?? threadId,
      isSubagent,
    });
    const childSelection = agent?.origin === "app_owned" ? childThread?.modelSelection : undefined;
    const providerInstanceId =
      childSelection?.instanceId ?? agent?.providerInstanceId ?? childThread?.providerInstanceId;
    const provider = providers?.find((entry) => entry.instanceId === providerInstanceId);
    const providerDriver = provider?.driver ?? agent?.driver;
    const canStopWorkflow =
      canOperateWorkflow &&
      workflowGroup?.workflow.status === "running" &&
      agent?.origin === "provider_native" &&
      providerDriver === "claudeAgent";
    const trailingVisibilityClass = (workflowGroup ? canStopWorkflow : canStop)
      ? "group-hover:opacity-0 group-focus-within:opacity-0 pointer-coarse:opacity-0 [@media(hover:none)]:opacity-0"
      : "";
    const project = projects.find((project) => project.id === childThread?.projectId);
    const relationshipHint = translateUi(RELATIONSHIP_HINTS[relationship]);
    const RelationshipPopup = agent ? ThreadHoverCardPopup : TooltipPopup;
    const relationshipTooltip = agent ? (
      <LineageSubagentTooltip
        childRef={scopeThreadRef(props.environmentId, threadId)}
        title={threadTitle}
        model={agent.model}
        providerInstanceId={agent.providerInstanceId}
        origin={agent.origin}
        modelSelection={agent.modelSelection}
        providers={providers}
        driver={providerDriver}
        elapsed={<AgentElapsed agent={agent} />}
        status={parked ? "waiting" : agent.status}
        result={agent.result}
        progress={agent.progress}
        parentThread={currentThread ?? undefined}
        childThread={childThread ?? undefined}
        parentProject={currentProject}
        childProject={project}
      />
    ) : (
      relationshipHint
    );
    const relationshipContent = (
      <>
        <ThreadRelationshipIcon
          driver={isSubagent && !isParent ? providerDriver : undefined}
          provider={provider}
          providerEntries={providerEntries}
          fallbackIcon={RelationshipIcon}
          status={rowStatus}
        />
        <span className="min-w-0 flex-1">
          <span
            className="block truncate text-left text-sm font-medium leading-4 text-foreground/85"
            dir={textDirection(threadTitle)}
          >
            {threadTitle}
          </span>
        </span>
        {agent ? null : (
          <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
        )}
        {agent &&
        !failed &&
        !parked &&
        (deriveSubagentElapsedMs(agent, 0) !== null || canStopWorkflow) ? (
          <span
            className={`shrink-0 text-2xs font-normal tabular-nums text-muted-foreground ${canStopWorkflow ? "min-w-6 text-end" : ""} ${trailingVisibilityClass}`}
          >
            <AgentElapsed agent={agent} compact />
          </span>
        ) : !isMergeTarget ? (
          <span
            className={
              workflowGroup
                ? "sr-only"
                : `shrink-0 text-2xs ${failed ? "text-destructive" : "text-muted-foreground"} ${trailingVisibilityClass}`
            }
          >
            {translateUi(threadRelationshipStatusLabel(parked ? "waiting" : rowStatus))}
          </span>
        ) : null}
      </>
    );
    const relationshipLink = (
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part={workflowGroup ? "primary" : "row"}
              onClick={(event) =>
                openThread(
                  threadId,
                  sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
                )
              }
              onAuxClick={(event) => {
                if (event.button === 1) openThread(threadId, "alternate");
              }}
            />
          }
        >
          {relationshipContent}
        </TooltipTrigger>
        <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
      </Tooltip>
    );
    if (workflowGroup && agent) {
      return (
        <ThreadLineageWorkflowRow
          key={threadId}
          group={workflowGroup}
          providerInstanceId={agent.providerInstanceId}
          provider={provider}
          providers={providers}
          providerEntries={providerEntries}
          driver={providerDriver}
          onOpenThread={(memberThreadId) => openThread(memberThreadId as ThreadId)}
          onStop={canStopWorkflow ? () => void stopWorkflow(agent.id) : undefined}
          stopping={stoppingId === agent.id}
          stopDisabled={stoppingId !== null}
          header={relationshipLink}
        />
      );
    }
    return (
      <li key={threadId} className="group relative flex h-8 items-center rounded-lg">
        {isMergeTarget ? (
          <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
            <Tooltip>
              <TooltipTrigger
                delay={200}
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="primary"
                    aria-label={translateUi("{title} {status}", {
                      title: threadTitle,
                      status: translateUi(threadRelationshipStatusLabel(rowStatus)),
                    })}
                    onClick={() => openThread(threadId)}
                  />
                }
              >
                {relationshipContent}
              </TooltipTrigger>
              <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
            </Tooltip>
            <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="secondary"
                  aria-label={
                    parentTitle
                      ? translateUi("Merge back to {title}", { title: parentTitle })
                      : translateUi("Merge back to source conversation")
                  }
                  aria-disabled={!canMerge || busyAction !== null || undefined}
                  onClick={() => void merge()}
                >
                  {busyAction === "merge" ? (
                    <Spinner size="xs" />
                  ) : (
                    <PullRequestGlyph.merged className="size-3" />
                  )}
                </ThreadDetailsControl>
              }
              side="left"
              label={
                <>
                  {latestMergeBackRun === null
                    ? translateUi("Complete a run in this fork before merging it back")
                    : parentTitle
                      ? translateUi("Merge this conversation back into {title}", {
                          title: parentTitle,
                        })
                      : translateUi("Merge this conversation back into its source")}
                </>
              }
            />
            <span className="shrink-0 border border-transparent ps-1 pe-2.5 text-2xs font-medium text-muted-foreground">
              {translateUi(threadRelationshipStatusLabel(rowStatus))}
            </span>
          </div>
        ) : (
          relationshipLink
        )}
        {canStop && agent ? (
          <div className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="destructive"
                  aria-label={translateUi("Stop subagent {title}", { title: threadTitle })}
                  disabled={stoppingId !== null}
                  onClick={() => void stopSubagent(threadId, agent)}
                />
              }
              side="left"
              label={translateUi("Stop subagent")}
            >
              {stoppingId === threadId ? (
                <Spinner aria-hidden size="xs" />
              ) : (
                <SquareIcon aria-hidden className="size-3 fill-current" />
              )}
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <TooltipProvider>
      {lineageVisible ? (
        <ThreadDetailsSection
          headingId="thread-details-lineage-heading"
          title={
            runningCount > 0
              ? translateUi("Lineage · {count} running", { count: runningCount })
              : translateUi("Lineage")
          }
          // A lone "Previous agents" row names itself; the heading returns for status or actions.
          showHeading={
            hasSubagents ||
            runningCount > 0 ||
            canDetach ||
            related.length > 0 ||
            active.length > 0 ||
            delegatedFrom !== undefined
          }
          data-thread-relationships-panel
          actions={
            hasSubagents || canDetach ? (
              <div className="flex items-center gap-0.5">
                {hasSubagents ? (
                  <SharedTooltipTrigger
                    render={
                      <ThreadDetailsControl
                        size="icon-xs"
                        variant="ghost"
                        part="icon"
                        aria-label={panelLabel}
                        data-lineage-subagents
                        aria-expanded={subagentsOpen}
                        onClick={toggleSubagents}
                      />
                    }
                    label={panelLabel}
                    side="left"
                  >
                    <PanelRightIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                ) : null}
                {canDetach ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <ThreadDetailsControl
                          size="icon-xs"
                          variant="ghost"
                          part="icon"
                          aria-label={translateUi("More thread actions")}
                          disabled={busyAction !== null}
                        />
                      }
                    >
                      <MoreHorizontalIcon className="size-3.5" />
                    </MenuTrigger>
                    <MenuPopup align="end" width="relationships">
                      <MenuItem onClick={() => void detach()}>
                        <UnplugIcon className="size-3.5" />
                        {translateUi("Disconnect agent session")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            ) : null
          }
        >
          {delegatedFrom === undefined ? null : (
            <ThreadLineageRowList hiddenCount={0} onShowMore={() => {}}>
              <DelegatedFromRow
                delegatedFrom={delegatedFrom}
                fallbackLabel={currentThread?.linkOrigin?.label}
              />
            </ThreadLineageRowList>
          )}
          {groups.map((group) => (
            <ThreadLineageGroup
              key={`${threadScopeKey}:${group.id}`}
              {...group}
              onExpandedChange={
                group.id === "previous"
                  ? (expanded) => setExpandedPreviousKey(expanded ? threadScopeKey : null)
                  : undefined
              }
            >
              {(visibleRows) =>
                visibleRows.map((row) =>
                  "remote" in row ? (
                    <RemoteSubagentRow
                      key={row.remote.id}
                      agent={row.remote}
                      provider={providersByEnvironment
                        .get(row.remote.remoteChild.environmentId)
                        ?.find((entry) => entry.instanceId === row.remote.providerInstanceId)}
                      reopened={reopened}
                    />
                  ) : (
                    renderRelationshipRow(row)
                  ),
                )
              }
            </ThreadLineageGroup>
          ))}
        </ThreadDetailsSection>
      ) : null}
      {sideChatsVisible ? (
        <ThreadDetailsSection
          headingId="thread-details-side-chats-heading"
          title={
            runningSideChats > 0
              ? translateUi("Side chats · {count} running", { count: runningSideChats })
              : translateUi("Side chats")
          }
          data-thread-side-chats-panel
        >
          <ThreadLineageGroup
            key={`${scopedThreadKey(ref)}:side-chats`}
            label={null}
            rows={sideChats}
            expanded
          >
            {(visibleRows) => visibleRows.map(renderRelationshipRow)}
          </ThreadLineageGroup>
        </ThreadDetailsSection>
      ) : null}
    </TooltipProvider>
  );
}
