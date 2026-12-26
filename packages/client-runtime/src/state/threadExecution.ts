import {
  latestRootProviderFailure,
  latestUnheldRun,
  threadErrorSummary,
  usageLimitNoticeResetAt,
  usageLimitRunPresentedAsLatest,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  OrchestrationV2DispatchCommandError,
  PROVIDER_DISPLAY_NAMES,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderGoal,
  type OrchestrationV2LimitRecovery,
  type RunId,
  type OrchestrationV2ProviderSession,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ThreadProjection,
  orchestrationV2RunWorkStartedAt,
  type ThreadId,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  DEFAULT_VARIANT_CHOICE_ID,
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentLabel,
  getProviderOptionStatedValue,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import { formatWorkflowDuration } from "@t3tools/shared/orchestrationTiming";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { mFallback, msg, type M } from "gt-i18n";

import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
  type ThreadRunSummary,
  type ThreadRuntimeSummary,
  type ThreadStructure,
  type ThreadStructureRuntime,
  type ThreadStructureTurnItem,
} from "./models.ts";
import { commandDisplayText } from "../work-log/commandLabel.ts";
import { formatSubagentDisplayTitle } from "./subagentDisplay.ts";

const ACTIVITY_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const INTERRUPTIBLE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);
// Preparing runs show their workspace setup instead.
const PROVIDER_STARTING_RUN_STATUSES = new Set(["starting", "running"]);
const LIVE_PROVIDER_SESSION_STATUSES = new Set(["ready", "running", "waiting"]);

/** The startup a send to this instance waits on, or null when its session is live and idle. */
export function pendingProviderStartup(
  projection: Pick<ThreadStructure, "thread" | "providerSessions"> | null,
  instanceId: ProviderInstanceId,
): { readonly phase: string | undefined } | null {
  const session = projection?.providerSessions.findLast(
    (candidate) => candidate.providerInstanceId === instanceId,
  );
  const phase = projection === null ? undefined : startupPhaseFor(projection, session);
  return phase !== undefined || sessionNeedsLaunch(session) ? { phase } : null;
}

function sessionNeedsLaunch(session: Pick<OrchestrationV2ProviderSession, "status"> | undefined) {
  return session === undefined || !LIVE_PROVIDER_SESSION_STATUSES.has(session.status);
}

function startupPhaseFor(
  projection: Pick<ThreadStructure, "thread">,
  session:
    | Pick<OrchestrationV2ProviderSession, "startupPhase" | "startupPhaseThreadId">
    | undefined,
): string | undefined {
  return session?.startupPhaseThreadId === undefined ||
    session.startupPhaseThreadId === projection.thread.id
    ? session?.startupPhase
    : undefined;
}

const EMPTY_EXTENSION_STATUSES: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]> =
  [];

export function deriveProviderExtensionStatuses(
  projection:
    | (Pick<ThreadStructure, "thread"> & {
        readonly providerThreads: ReadonlyArray<
          Pick<
            ThreadStructure["providerThreads"][number],
            "id" | "providerSessionId" | "providerInstanceId"
          >
        >;
        readonly providerSessions: ReadonlyArray<
          Pick<
            OrchestrationV2ProviderSession,
            "id" | "providerInstanceId" | "status" | "extensionStatuses"
          >
        >;
      })
    | null,
) {
  if (projection === null) return EMPTY_EXTENSION_STATUSES;
  const instanceId = projection.thread.modelSelection.instanceId;
  const activeThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  if (activeThread !== undefined && activeThread.providerInstanceId !== instanceId)
    return EMPTY_EXTENSION_STATUSES;
  const session = projection.providerSessions.findLast(
    (session) =>
      session.providerInstanceId === instanceId &&
      (activeThread === undefined || session.id === activeThread.providerSessionId),
  );
  return session === undefined || session.status === "stopped"
    ? EMPTY_EXTENSION_STATUSES
    : (session.extensionStatuses ?? EMPTY_EXTENSION_STATUSES);
}

function latestMatchingRun(
  projection: ThreadStructure,
  predicate: (run: OrchestrationV2ThreadProjection["runs"][number]) => boolean,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  return projection.runs.reduce<OrchestrationV2ThreadProjection["runs"][number] | null>(
    (latest, candidate) =>
      predicate(candidate) && (latest === null || candidate.ordinal > latest.ordinal)
        ? candidate
        : latest,
    null,
  );
}

export type ProviderDrivers = ReadonlyArray<
  Pick<ServerProvider, "instanceId" | "driver" | "displayName">
>;

export function presentProviderStarting(input: {
  readonly displayName?: string | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind | undefined;
  readonly phase?: string | undefined;
}): Pick<ThreadRunSummary, "providerStartingLabel" | "providerStarting"> {
  const provider =
    input.displayName?.trim() ||
    (input.driver === undefined ? undefined : PROVIDER_DISPLAY_NAMES[input.driver]);
  let providerStartingLabel = provider === undefined ? "Starting" : `Starting ${provider}`;
  if (provider !== undefined) {
    switch (input.phase) {
      case "plugins":
        providerStartingLabel = `Loading ${provider} plugins`;
        break;
      case "mcp":
        providerStartingLabel = `Starting ${provider} MCP servers`;
        break;
      case "hooks":
        providerStartingLabel = `Loading ${provider} hooks`;
        break;
      case "skills":
        providerStartingLabel = `Loading ${provider} rules and skills`;
        break;
      case "resume":
        providerStartingLabel = `Resuming ${provider} session`;
        break;
      case "connecting":
        providerStartingLabel = `Connecting to ${provider}`;
        break;
    }
  }
  return {
    providerStartingLabel,
    ...(input.driver === undefined
      ? {}
      : { providerStarting: { instanceId: input.instanceId, driver: input.driver } }),
  };
}

function providerStarting(
  run: OrchestrationV2ThreadProjection["runs"][number],
  session: OrchestrationV2ProviderSession | undefined,
  phase: string | undefined,
  providers: ProviderDrivers | undefined,
) {
  const provider = providers?.find((candidate) => candidate.instanceId === run.providerInstanceId);
  return presentProviderStarting({
    instanceId: run.providerInstanceId,
    driver: session?.driver ?? provider?.driver,
    displayName: provider?.displayName,
    phase,
  });
}

function runHasProviderOutput(projection: ThreadStructure, runId: RunId) {
  return projection.turnItems.some(
    (item) => item.runId === runId && item.providerTurnId !== null && item.type !== "user_message",
  );
}

function summarizeThreadRun(
  projection: ThreadStructure,
  run: OrchestrationV2ThreadProjection["runs"][number],
  providers?: ProviderDrivers,
): ThreadRunSummary {
  const turnStatus = ACTIVITY_RUN_STATUSES.has(run.status)
    ? latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status
    : undefined;
  const session = projection.providerSessions.findLast(
    (candidate) => candidate.providerInstanceId === run.providerInstanceId,
  );
  const phase = startupPhaseFor(projection, session);
  return {
    runId: run.id,
    status: run.status,
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
    assistantMessageId:
      projection.messages.findLast(
        (message) => message.runId === run.id && message.role === "assistant",
      )?.id ?? null,
    // A run counts as running before its provider opens, which can take minutes. A live
    // session reaches its turn at once unless it reports a slow step, and some providers
    // keep reporting that step after their turn opens, until the first output.
    ...(turnStatus === undefined
      ? PROVIDER_STARTING_RUN_STATUSES.has(run.status) &&
        (phase !== undefined || sessionNeedsLaunch(session))
        ? providerStarting(run, session, phase, providers)
        : {}
      : turnStatus === "pending" || turnStatus === "running"
        ? phase === undefined || runHasProviderOutput(projection, run.id)
          ? {}
          : providerStarting(run, session, phase, providers)
        : { turnEnded: true }),
    ...(run.sourcePlanRef === undefined ? {} : { sourcePlanRef: run.sourcePlanRef }),
  };
}

function presentedUsageLimitRun(
  projection: ThreadStructure,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  return usageLimitRunPresentedAsLatest(
    projection.runs,
    projection.turnItems,
    providerSession?.lastError ?? null,
  );
}

function presentedLatestRun(
  projection: ThreadStructure,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  return presentedUsageLimitRun(projection) ?? latestUnheldRun(projection.runs);
}

export function deriveLatestThreadRun(projection: ThreadStructure): ThreadRunSummary | null {
  const run = presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run);
}

export function deriveThreadActivityRun(
  projection: ThreadStructure,
  providers?: ProviderDrivers,
): ThreadRunSummary | null {
  const run =
    latestMatchingRun(projection, (candidate) => ACTIVITY_RUN_STATUSES.has(candidate.status)) ??
    presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run, providers);
}

/**
 * Provider-native subagent threads never get app runs: their work is a runless
 * root turn whose status follows the subagent.
 */
export function deriveRunlessWorkStartedAt(projection: ThreadStructure): string | null {
  const status = deriveProviderSubagentStatus(projection);
  return status !== null && isOrchestrationV2WorkActive(status.status) ? status.startedAt : null;
}

export interface ProviderSubagentStatus {
  readonly status: OrchestrationV2ExecutionNode["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export function deriveProviderSubagentStatus(
  projection: ThreadStructure,
): ProviderSubagentStatus | null {
  if (!isProviderNativeSubagentThread(projection.thread)) return null;
  const node = projection.nodes.findLast(
    (candidate) => candidate.kind === "root_turn" && candidate.runId === null,
  );
  if (node === undefined) return null;
  return {
    status: node.status,
    startedAt: node.startedAt === null ? null : DateTime.formatIso(node.startedAt),
    completedAt: node.completedAt === null ? null : DateTime.formatIso(node.completedAt),
  };
}

export function deriveReportedModelSelection(
  projection: Pick<ThreadStructure, "thread" | "providerThreads">,
): ModelSelection | null {
  const providerThread = projection.providerThreads.find(
    (candidate) =>
      candidate.id === projection.thread.activeProviderThreadId &&
      candidate.providerInstanceId === projection.thread.modelSelection.instanceId,
  );
  return providerThread?.nativeMetadata?.modelSelection ?? null;
}

export const REASONING_EFFORT_OPTION_IDS: ReadonlyArray<string> = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
];

export function formatModelSelectionEffort(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel> = [],
  reportedSelection?: ModelSelection | null,
): string | null {
  const caps = models.find((model) => model.slug === selection.model)?.capabilities;
  if (!caps) return null;
  const selectDescriptors = (caps.optionDescriptors ?? []).filter(
    (candidate) => candidate.type === "select",
  );
  const reasoningDescriptors = [
    ...selectDescriptors.filter((candidate) => candidate.role === "reasoning"),
    ...REASONING_EFFORT_OPTION_IDS.flatMap((id) => {
      const descriptor = selectDescriptors.find(
        (candidate) => candidate.id === id && candidate.role !== "reasoning",
      );
      return descriptor ? [descriptor] : [];
    }),
  ];
  for (const descriptor of reasoningDescriptors) {
    const value = getProviderOptionStatedValue(descriptor.id, selection, reportedSelection);
    if (value === undefined && descriptor.id !== "variant") continue;
    if (typeof value === "boolean") continue;
    // Bypass picker normalization so an obsolete choice cannot become a catalog default.
    const label = getProviderOptionCurrentLabel(
      { ...descriptor, currentValue: value },
      selection,
      reportedSelection,
    );
    if (label) return label;
  }
  return null;
}

/** A reported model the picker catalog does not know, such as `claude-opus-5[1m]`, keeps its raw effort. */
export function formatSubagentEffort(input: {
  readonly modelSlug: string | null;
  readonly modelSelection: ModelSelection | undefined;
  readonly provider: Pick<ServerProvider, "driver" | "models"> | undefined;
}): string | null {
  const { modelSlug, modelSelection: selection, provider } = input;
  if (!provider || !selection || !modelSlug) return null;
  const selectionSlug =
    resolveSelectableModel(provider.driver, selection.model, provider.models) ??
    selection.model.trim();
  if (selectionSlug !== modelSlug) return null;
  if (provider.models.some((model) => model.slug === modelSlug)) {
    return formatModelSelectionEffort({ ...selection, model: modelSlug }, provider.models);
  }
  return formatSelectedEffort(selection);
}

/** Show only an explicit effort. Keep its saved value when the catalog has no label for it. */
export function formatSelectedEffort(
  selection: ModelSelection | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> = [],
): string | null {
  const ids = [
    ...descriptors.flatMap((descriptor) =>
      descriptor.type === "select" && descriptor.role === "reasoning" ? [descriptor.id] : [],
    ),
    ...REASONING_EFFORT_OPTION_IDS,
  ];
  for (const id of ids) {
    const value = getModelSelectionStringOptionValue(selection, id);
    if (!value || value === DEFAULT_VARIANT_CHOICE_ID) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === id);
    return descriptor?.type === "select"
      ? (descriptor.options.find((option) => option.id === value)?.label ?? value)
      : value;
  }
  return null;
}

const SUBAGENT_STATUS_LABELS: Record<OrchestrationV2ExecutionNode["status"], string> = {
  idle: "Idle",
  pending: "Working",
  running: "Working",
  waiting: "Waiting",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Failed",
  cancelled: "Cancelled",
  rolled_back: "Cancelled",
};

export function formatProviderSubagentStatus(
  status: ProviderSubagentStatus | null,
  nowMs: number,
  translate: Parameters<typeof formatWorkflowDuration>[1],
): string {
  if (status === null) return "Starting";
  const label = SUBAGENT_STATUS_LABELS[status.status];
  const live = isOrchestrationV2WorkActive(status.status);
  if (!live && status.status !== "completed") return label;
  const start = status.startedAt === null ? Number.NaN : Date.parse(status.startedAt);
  const end = live
    ? nowMs
    : status.completedAt === null
      ? Number.NaN
      : Date.parse(status.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return label;
  const elapsed = formatWorkflowDuration(
    Math.max(1_000, Math.floor((end - start) / 1_000) * 1_000),
    translate,
  );
  return translate(live ? "{label} {elapsed}" : "{label} in {elapsed}", { label, elapsed });
}

export function deriveThreadRuntime(
  projection: ThreadStructure & Pick<OrchestrationV2ThreadProjection, "updatedAt">,
): ThreadRuntimeSummary | null {
  const runtime = deriveThreadStructureRuntime(projection);
  return runtime === null
    ? null
    : { ...runtime, updatedAt: DateTime.formatIso(projection.updatedAt) };
}

/** The runtime summary a thread's structure determines: all of it but `updatedAt`. */
export function deriveThreadStructureRuntime(
  projection: ThreadStructure,
): ThreadStructureRuntime | null {
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  const sessionError = providerSession?.lastError ?? null;
  const usageLimitedRun = usageLimitRunPresentedAsLatest(
    projection.runs,
    projection.turnItems,
    sessionError,
  );
  const latestRunProjection = usageLimitedRun ?? latestUnheldRun(projection.runs);
  const liveActivityRun = latestMatchingRun(projection, (run) =>
    ACTIVITY_RUN_STATUSES.has(run.status),
  );
  const backgroundWorkHoldsRun = backgroundWorkHoldsCompletion(
    derivePendingBackgroundWork({
      latestRun: latestRunProjection,
      providerThreads: projection.providerThreads,
      turnItems: projection.turnItems,
      activeProviderThreadId: projection.thread.activeProviderThreadId,
      runs: projection.runs,
      pullRequests: projection.thread.pullRequests,
    }),
  );
  // A pull request watch can hold a thread that never ran.
  if (
    latestRunProjection === null &&
    projection.thread.activeProviderThreadId === null &&
    !backgroundWorkHoldsRun
  ) {
    return null;
  }
  const activeRunId =
    latestMatchingRun(projection, (run) => INTERRUPTIBLE_RUN_STATUSES.has(run.status))?.id ?? null;
  const activityStatus = (liveActivityRun ?? latestRunProjection)?.status ?? "idle";
  return {
    status: usageLimitedRun
      ? "failed"
      : backgroundWorkHoldsRun && latestRunProjection?.status !== "failed"
        ? "idle"
        : activityStatus,
    activeRunId,
    activityStartedAt:
      liveActivityRun === null
        ? null
        : DateTime.formatIso(orchestrationV2RunWorkStartedAt(liveActivityRun)),
    providerInstanceId: projection.thread.providerInstanceId,
    providerName: providerSession?.driver ?? null,
    ...threadErrorSummary(
      latestRootProviderFailure(latestRunProjection, projection.turnItems),
      sessionError,
    ),
  };
}

export interface UsageLimitNoticeRows {
  readonly itemIds: ReadonlySet<ThreadStructureTurnItem["id"]>;

  readonly providerNoticeItemId: ThreadStructureTurnItem["id"] | null;
}

const PROVIDER_LIMIT_NOTICE =
  /^(?:You[’']ve hit your (?:(?:5-hour|session|weekly|usage) )?limit|You[’']re out of extra usage|Claude AI usage limit reached)(?: · resets (?:[1-9]|1[0-2])(?::[0-5]\d)?(?:am|pm)(?: \([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*\))?)?\.?$/i;

export function deriveUsageLimitNoticeRows(
  projection: ThreadStructure,
): UsageLimitNoticeRows | null {
  const runtime = deriveThreadStructureRuntime(projection);
  if (runtime?.status !== "failed" || runtime.lastErrorClass !== "usage_limit") {
    return null;
  }
  const run = presentedLatestRun(projection);
  if (run === null) return null;
  const failure = latestRootProviderFailure(run, projection.turnItems);
  const itemIds = new Set<ThreadStructureTurnItem["id"]>();
  let failedProviderTurnId: ThreadStructureTurnItem["providerTurnId"] = null;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (
      item.type === "error" &&
      item.status === "failed" &&
      item.nodeId === run.rootNodeId &&
      item.failure.class === "usage_limit"
    ) {
      itemIds.add(item.id);
      if (item.failure === failure) failedProviderTurnId = item.providerTurnId;
    }
  }
  let providerNotice: ThreadStructureTurnItem | null = null;
  if (failedProviderTurnId !== null) {
    for (const item of projection.turnItems) {
      if (item.runId !== run.id || item.providerTurnId !== failedProviderTurnId) continue;
      if (
        item.type === "system_notice" &&
        item.nodeId === run.rootNodeId &&
        item.parentItemId === null &&
        item.nativeItemRef?.driver === "claudeAgent" &&
        item.nativeItemRef.nativeId?.startsWith(`usage-limit:${failedProviderTurnId}:`) === true
      ) {
        itemIds.add(item.id);
      }
      if (
        item.type === "assistant_message" &&
        item.parentItemId === null &&
        (providerNotice === null || item.ordinal > providerNotice.ordinal)
      ) {
        providerNotice = item;
      }
    }
  }
  return { itemIds, providerNoticeItemId: providerNotice?.id ?? null };
}

export function withoutUsageLimitNoticeRows<
  Row extends OrchestrationV2ThreadProjection["visibleTurnItems"][number],
>(rows: ReadonlyArray<Row>, notice: UsageLimitNoticeRows | null): ReadonlyArray<Row> {
  if (notice === null) return rows;
  const hidden = ({ item }: Row) =>
    notice.itemIds.has(item.id) ||
    (item.id === notice.providerNoticeItemId &&
      item.type === "assistant_message" &&
      PROVIDER_LIMIT_NOTICE.test(item.text.trim()));
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows;
}

export function limitRecoveryOwnsSnooze(input: {
  readonly runId: RunId | null | undefined;
  readonly resetAt: string | null | undefined;
  readonly recovery: OrchestrationV2LimitRecovery | null | undefined;
  readonly snoozedUntil: string | null | undefined;
}): boolean {
  const { runId, resetAt, recovery, snoozedUntil } = input;
  return (
    recovery?.snooze === true &&
    runId != null &&
    recovery.runId === runId &&
    resetAt != null &&
    recovery.resetAt === resetAt &&
    snoozedUntil != null &&
    Date.parse(snoozedUntil) === Date.parse(resetAt)
  );
}

export function threadLimitNoticeResetAt(thread: EnvironmentThreadShell, nowMs: number) {
  return usageLimitNoticeResetAt({
    runId: thread.latestRun?.runId,
    resetAt: thread.runtime?.usageLimitResetAt,
    stoppedAtMs: Date.parse(
      thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt ?? thread.updatedAt,
    ),
    recovery: thread.limitRecovery,
    snoozedUntilMs: thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : null,
    nowMs,
  });
}

export function threadRuntimeHasInterruptibleRun(
  runtime: ThreadStructureRuntime | null | undefined,
): boolean {
  return (
    threadRuntimeIsActive(runtime) &&
    runtime?.activeRunId !== null &&
    runtime?.activeRunId !== undefined
  );
}

type BackgroundWorkKind = OrchestrationV2PendingBackgroundTask["kind"];

const BACKGROUND_WORK_KINDS: Record<
  BackgroundWorkKind,
  { readonly order: number; readonly singular: string; readonly plural: string }
> = {
  subagent: { order: 0, singular: "subagent", plural: "subagents" },
  command: { order: 1, singular: "command", plural: "commands" },
  monitor: { order: 2, singular: "monitor", plural: "monitors" },
  background_task: { order: 3, singular: "background task", plural: "background tasks" },
};

export interface RunStopPresentation {
  /** `unresponsive`: the provider did not confirm the stop in time, so Force stop is offered. */
  readonly state: "stopping" | "unresponsive";
  readonly runId: ThreadStructure["runs"][number]["id"];
  readonly requestedAt: string;
  /** The run already ended; the Stop targeted its background work. */
  readonly background: boolean;
}

/**
 * A Stop the provider has not finished yet. It stays `stopping` while the agent winds down,
 * since some providers confirm the request before the turn actually ends. On a run that
 * already ended, only an unanswered Stop of its background work counts.
 */
export function presentRunStop(
  projection: Pick<ThreadStructure, "runs" | "turnItems">,
): RunStopPresentation | null {
  let active: ThreadStructure["runs"][number] | null = null;
  let latest: ThreadStructure["runs"][number] | null = null;
  for (const candidate of projection.runs) {
    // Queued follow-ups never ran, so they hold no Stop of their own.
    if (candidate.status !== "queued" && candidate.ordinal > (latest?.ordinal ?? -1))
      latest = candidate;
    if (
      INTERRUPTIBLE_RUN_STATUSES.has(candidate.status) &&
      candidate.ordinal > (active?.ordinal ?? -1)
    )
      active = candidate;
  }
  const run = active ?? latest;
  if (run === null) return null;
  let request:
    | Extract<ThreadStructure["turnItems"][number], { type: "run_interrupt_request" }>
    | undefined;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id || item.status === "cancelled") continue;
    if (item.type === "run_interrupt_result") return null;
    if (item.type === "run_interrupt_request") request = item;
  }
  if (request === undefined || (active === null && request.unresponsiveAt === undefined))
    return null;
  return {
    state: request.unresponsiveAt === undefined ? "stopping" : "unresponsive",
    runId: run.id,
    requestedAt: DateTime.formatIso(request.startedAt ?? request.updatedAt),
    background: active === null,
  };
}

export interface PendingBackgroundWorkItem {
  readonly taskId: string;
  readonly kind: BackgroundWorkKind;
  readonly label: string;
  readonly childThreadId: ThreadId | undefined;
  readonly needsUserAction: boolean;
}

export interface PendingBackgroundWorkPresentation {
  readonly title: string;
  readonly items: ReadonlyArray<PendingBackgroundWorkItem>;
  readonly waiting: boolean;
}

function joinWithAnd(parts: ReadonlyArray<string>, resolve: M = mFallback): string {
  if (parts.length <= 1) return parts.join("");
  const items = parts
    .slice(0, -1)
    .reduceRight((rest, first) =>
      resolve(
        msg({ context: "an item followed by the rest of a list" })`${{ first }}, ${{ rest }}`,
      ),
    );
  return resolve(msg`${{ items }} and ${{ last: parts.at(-1)! }}`);
}

export function compactBackgroundWorkLabels<Label>(
  items: ReadonlyArray<{
    readonly taskId: string;
    readonly kind: BackgroundWorkKind;
    readonly label: Label;
  }>,
  resolve: M = mFallback,
): ReadonlyArray<{ readonly taskId: string; readonly label: Label | string }> {
  if (items.length < 2) return items;

  const watches = new Map<string, string>();
  for (const item of items) {
    if (!isPullRequestWatchTask(item)) continue;
    const reference = /#\\d+$/u.exec(item.taskId)?.[0];
    if (reference !== undefined) watches.set(item.taskId, reference);
  }
  if (watches.size < 2) return items;

  const numbers = [...watches.values()];
  const references =
    new Set(numbers).size === numbers.length
      ? numbers
      : [...watches.keys()].map((taskId) => taskId.slice(taskId.indexOf(":") + 1));
  const label = `Watching pull requests ${joinWithAnd(references, resolve)}`;
  const first = watches.keys().next().value;
  return items.flatMap<{ readonly taskId: string; readonly label: Label | string }>((item) => {
    if (item.taskId === first) return [{ taskId: item.taskId, label }];
    return watches.has(item.taskId) ? [] : [item];
  });
}

export function presentPendingBackgroundWork(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  resolve: M = mFallback,
): PendingBackgroundWorkPresentation | null {
  if (tasks.length === 0) return null;
  const waiting = backgroundWorkHoldsCompletion(tasks);
  const items = tasks
    .map((task): PendingBackgroundWorkItem => {
      const description = task.description?.trim();
      const label =
        description === undefined
          ? undefined
          : task.kind === "subagent"
            ? formatSubagentDisplayTitle(description).trim()
            : task.kind === "command" || task.kind === "monitor"
              ? commandDisplayText(description)
              : description;
      return {
        taskId: task.taskId,
        kind: task.kind,
        label:
          label === undefined || label.length === 0
            ? BACKGROUND_WORK_KINDS[task.kind].singular
            : label,
        childThreadId: task.kind === "subagent" ? task.childThreadId : undefined,
        needsUserAction: task.needsUserAction === true,
      };
    })
    .sort(
      (left, right) =>
        Number(right.needsUserAction) - Number(left.needsUserAction) ||
        BACKGROUND_WORK_KINDS[left.kind].order - BACKGROUND_WORK_KINDS[right.kind].order,
    );
  const [only] = items;
  if (items.length === 1 && only !== undefined) {
    const noun = BACKGROUND_WORK_KINDS[only.kind].singular;
    const named = only.label !== noun;
    const title = waiting
      ? named
        ? `${only.kind === "monitor" ? "" : `Waiting on ${noun} `}${only.label}`
        : `Waiting on a ${noun}`
      : named
        ? `Running: ${only.label}`
        : `Running a ${noun}`;
    return { title, items, waiting };
  }
  const counts = new Map<BackgroundWorkKind, number>();
  for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const groups = Array.from(counts, ([kind, count]) => {
    const { singular, plural } = BACKGROUND_WORK_KINDS[kind];
    return `${count} ${count === 1 ? singular : plural}`;
  });
  return {
    title: `${waiting ? "Waiting on" : "Running"} ${joinWithAnd(groups, resolve)}`,
    items,
    waiting,
  };
}

export function splitPendingBackgroundWork(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  resolve: M = mFallback,
) {
  const forUser = presentPendingBackgroundWork(
    tasks.filter((task) => task.needsUserAction === true),
    resolve,
  );
  return {
    userAction:
      forUser === null
        ? null
        : {
            ...forUser,
            title: `Waiting on you · ${joinWithAnd(
              forUser.items.map((item) => item.label),
              resolve,
            )}`,
          },
    background: presentPendingBackgroundWork(
      tasks.filter((task) => task.needsUserAction !== true),
      resolve,
    ),
  };
}

const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

export function isBackgroundWorkRefusal(error: unknown): boolean {
  return (
    isDispatchCommandError(error) && error.code === ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE
  );
}

export function backgroundWorkRefusedRunId(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> | null,
): RunId | null {
  return thread?.runtime?.status === "failed" &&
    thread.runtime.lastErrorCode === ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE
    ? (thread.latestRun?.runId ?? null)
    : null;
}

export interface ProviderGoalPresentation {
  readonly title: string;
  readonly objective: string;
  readonly usage: string | null;
}

/**
 * The goal controls to offer. The server rejects every Antigravity goal control and Claude
 * resume. Resume would stop unrelated work, so it waits for the thread to go idle.
 */
export function providerGoalControls(input: {
  readonly goal: OrchestrationV2ProviderGoal;
  /** The thread's provider driver; unset until its provider is known. */
  readonly driver: ProviderDriverKind | null | undefined;
  readonly busy: boolean;
}) {
  const { driver, goal } = input;
  const canClear = driver !== "antigravity";
  return {
    canClear,
    canResume:
      canClear &&
      driver !== "claudeAgent" &&
      !input.busy &&
      goal.status !== "active" &&
      goal.status !== "complete",
  };
}

const PROVIDER_GOAL_TITLES: Record<OrchestrationV2ProviderGoal["status"], string> = {
  active: "Pursuing goal",
  paused: "Goal paused",
  blocked: "Goal blocked",
  usage_limited: "Goal hit a usage limit",
  budget_limited: "Goal reached its token budget",
  complete: "Goal complete",
};

const goalMillionFormats = new Map<string | undefined, Intl.NumberFormat>();

function formatGoalTokens(tokens: number, locale: string | undefined): string {
  if (tokens < 1_000) return `${tokens}`;
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  let format = goalMillionFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    goalMillionFormats.set(locale, format);
  }
  return `${format.format(tokens / 1_000_000)}m`;
}

/** `locale` is the app's formatting locale; `undefined` follows the host's, like `Intl`. */
export function presentProviderGoal(
  goal: OrchestrationV2ProviderGoal,
  working: boolean,
  translate: Parameters<typeof formatWorkflowDuration>[1],
  locale?: string | undefined,
): ProviderGoalPresentation {
  const usage: Array<string> = [];
  if (goal.tokensUsed !== undefined && goal.tokensUsed > 0) {
    usage.push(
      goal.tokenBudget == null
        ? `${formatGoalTokens(goal.tokensUsed, locale)} tokens`
        : `${formatGoalTokens(goal.tokensUsed, locale)} / ${formatGoalTokens(goal.tokenBudget, locale)} tokens`,
    );
  }
  if (goal.timeUsedSeconds !== undefined && goal.timeUsedSeconds >= 60) {
    usage.push(formatWorkflowDuration(goal.timeUsedSeconds * 1_000, translate));
  }
  if (goal.checks !== undefined && goal.checks > 0) {
    usage.push(`${goal.checks} ${goal.checks === 1 ? "check" : "checks"}`);
  }
  return {
    title: goal.status === "active" && !working ? "Goal set" : PROVIDER_GOAL_TITLES[goal.status],
    objective: goal.objective,
    usage: usage.length === 0 ? null : usage.join(" · "),
  };
}

export function notificationChildThreadId(
  source: OrchestrationV2NotificationSource,
): ThreadId | undefined {
  switch (source.kind) {
    case "subagent":
    case "delegated_task":
      return source.childThreadId;
    case "command":
    case "monitor":
    case "background_task":
    case "system":
      return undefined;
    default:
      source satisfies never;
      return undefined;
  }
}
