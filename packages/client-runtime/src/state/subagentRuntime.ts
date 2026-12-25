import type { NodeId, RunId, ThreadId } from "@t3tools/contracts";
import { groupBy } from "effect/Array";
import * as DateTime from "effect/DateTime";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Subagent,
  OrchestrationV2SubagentExecution,
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { isOrchestrationV2WorkActive, isProviderNativeSubagentThread } from "@t3tools/contracts";
import { graphemeCutIndex } from "@t3tools/shared/String";
import {
  isSubagentAssignmentTemplate,
  isSubagentTemplateHeading,
  subagentTaskObjective,
  subagentTaskTarget,
  subagentTaskTitle,
} from "@t3tools/shared/subagentTask";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type RuntimeSubagentStatus =
  | "pending"
  | "running"
  | "waiting"
  | "idle"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export type SubagentUsage = NonNullable<OrchestrationV2SubagentExecution["usage"]>;
export type SubagentActivityEntry = NonNullable<
  OrchestrationV2SubagentExecution["recentActivity"]
>[number];

export interface SubagentWorkflowPhase {
  readonly index: number;
  readonly title: string;
}

export interface SubagentRunHandles {
  readonly runId?: string | undefined;
  readonly scriptPath?: string | undefined;
  readonly transcriptDir?: string | undefined;
  readonly sessionUrl?: string | undefined;
}

export interface RuntimeSubagent extends Pick<
  OrchestrationV2SubagentExecution,
  "completionPercent" | "streaming" | "isFallback"
> {
  readonly id: string;
  readonly kind: "subagent" | "subagent_batch" | "workflow" | "workflow_agent";
  readonly title: string;
  readonly role: string | null;
  readonly objective?: string | null;
  readonly model: string | null;
  readonly modelSelection?: OrchestrationV2Subagent["modelSelection"];
  readonly effort: string | null;
  readonly speed?: string | undefined;
  readonly status: RuntimeSubagentStatus;
  readonly activationCount: number;
  readonly usage: SubagentUsage | null;
  readonly progress: string | null;
  readonly lastToolName: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly outputFile: string | null;
  readonly parentAgentId: string | null;
  readonly agentIndex: number | null;
  readonly phaseIndex: number | null;
  readonly phaseTitle: string | null;
  readonly attempt: number | null;
  /** A resumed workflow run reused this member's recorded answer; it did not run again. */
  readonly cached?: boolean | undefined;
  readonly workflowName: string | null;
  readonly phases: ReadonlyArray<SubagentWorkflowPhase>;
  readonly runHandles: SubagentRunHandles | null;
  readonly childThreadId: string | null;
  readonly recentActivity: ReadonlyArray<SubagentActivityEntry>;
  readonly firstSeenAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly durationMs?: number | undefined;
  readonly reusedAt?: string | undefined;
  readonly updatedAt: string;
}

const TERMINAL_STATUSES: ReadonlySet<RuntimeSubagentStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export function isTerminalSubagentStatus(status: RuntimeSubagentStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function isActiveSubagentStatus(status: RuntimeSubagentStatus): boolean {
  return isOrchestrationV2WorkActive(status);
}

export function isLiveSubagentTurnItem(item: OrchestrationV2TurnItem): boolean {
  return item.type === "subagent" && isOrchestrationV2WorkActive(item.status);
}

export function waitingOnSubagentsLabel(count: number): string {
  return count === 1 ? "Waiting on a subagent" : `Waiting on ${count} subagents`;
}

export interface SubagentWorkflowGroup {
  readonly workflow: RuntimeSubagent;
  readonly phases: ReadonlyArray<{
    readonly index: number;
    readonly title: string;
    readonly members: ReadonlyArray<RuntimeSubagent>;
    readonly state: "pending" | "running" | "done";
    readonly settledCount: number;
  }>;
  readonly unphasedMembers: ReadonlyArray<RuntimeSubagent>;
}

function workflowUsage(source: {
  readonly totalTokens?: number | undefined;
  readonly toolCalls?: number | undefined;
  readonly durationMs?: number | undefined;
}): SubagentUsage | null {
  if (source.totalTokens === undefined) return null;
  return {
    totalTokens: source.totalTokens,
    ...(source.toolCalls === undefined ? {} : { toolUses: source.toolCalls }),
    ...(source.durationMs === undefined ? {} : { durationMs: source.durationMs }),
  };
}

/** Shown in place of a duration: a member whose answer a resumed run reused never ran in it. */
export function workflowMemberCachedLabel(resolve: M = mFallback): string {
  return resolve(
    msg({ context: "workflow agent whose answer was reused from an earlier run" })`Cached`,
  );
}

function isoFromEpochMillis(value: number | undefined): string | null {
  return value === undefined ? null : DateTime.formatIso(DateTime.makeUnsafe(value));
}

function normalizeRole(role: string | null | undefined): string | null {
  const trimmed = role?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
}

function genericTitleRole(title: string | null | undefined, role?: string | null): string | null {
  const direct = normalizeRole(role);
  if (direct !== null && !isSubagentTemplateHeading(direct)) return direct;
  const trimmed = title?.trim() ?? "";
  if (
    trimmed.length === 0 ||
    isSubagentAssignmentTemplate(trimmed) ||
    isSubagentTemplateHeading(trimmed)
  )
    return null;
  if (subagentTaskTitle(trimmed, "") !== null) return null;
  return normalizeRole(trimmed.replace(/^Subagent:\s*/i, ""));
}

function resolvedTaskObjective(
  objective: string | null | undefined,
  prompt: string,
): string | null {
  const explicit = objective?.trim();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  return subagentTaskObjective(prompt);
}

function resolvedTaskTitle(input: {
  readonly title: string | null;
  readonly prompt: string;
  readonly role: string | null;
  readonly ordinal: number;
}): string {
  const title = input.title?.trim() ?? "";
  const parsed = subagentTaskTitle(input.title, input.prompt, input.role);
  if (parsed !== null) {
    return title.length > 0 && parsed === title ? parsed : promptTitle(parsed);
  }
  return input.role ? `${input.role} #${input.ordinal}` : `Subagent ${input.ordinal}`;
}

function distinguishTitles(
  titles: string[],
  batch: (index: number) => string,
  target: (index: number) => string | null,
): string[] {
  const groups = new Map<string, number[]>();
  for (const [index, title] of titles.entries()) {
    const key = `${batch(index)}\0${title}`;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  }
  for (const indices of groups.values()) {
    if (indices.length < 2) continue;
    const targets = indices.map(target);
    const unique = new Set(targets);
    for (const [position, index] of indices.entries()) {
      const file = targets[position];
      const suffix = file && file !== titles[index] ? ` · ${file}` : "";
      const ordinal = !suffix || unique.size !== targets.length ? ` #${position + 1}` : "";
      titles[index] += suffix + ordinal;
    }
  }
  return titles;
}

function workflowMembersToRuntime(
  coordinator: RuntimeSubagent,
  workflow: OrchestrationV2SubagentWorkflow,
): ReadonlyArray<RuntimeSubagent> {
  const members = workflow.agents.map((agent, position) => {
    const status =
      (agent.state === "queued" || agent.state === "running") &&
      isTerminalSubagentStatus(coordinator.status)
        ? coordinator.status
        : agent.state === "queued"
          ? "pending"
          : agent.stopped === true
            ? "cancelled"
            : agent.state;
    const failed = status === "failed";
    const startedAt = isoFromEpochMillis(agent.startedAt);
    const completedAt = isTerminalSubagentStatus(status)
      ? (isoFromEpochMillis(agent.completedAt) ??
        (agent.startedAt !== undefined && agent.durationMs !== undefined
          ? isoFromEpochMillis(agent.startedAt + agent.durationMs)
          : agent.cached
            ? null
            : coordinator.completedAt))
      : null;
    const role = genericTitleRole(agent.label, null) ?? coordinator.role;
    const ordinal = position + 1;
    return {
      ...coordinator,
      cached: agent.cached,
      durationMs: agent.durationMs,
      reusedAt:
        agent.reusedAt === undefined
          ? undefined
          : (isoFromEpochMillis(agent.reusedAt) ?? undefined),
      id: `${coordinator.id}:agent:${agent.index}`,
      kind: "workflow_agent" as const,
      title: resolvedTaskTitle({
        title: agent.label,
        prompt: agent.prompt ?? "",
        role,
        ordinal,
      }),
      role,
      objective: resolvedTaskObjective(undefined, agent.prompt ?? ""),
      model: agent.model ?? null,
      effort: agent.effort ?? null,
      ...(agent.speed === undefined ? {} : { speed: agent.speed }),
      status,
      activationCount: agent.attempt ?? 1,
      usage: workflowUsage(agent),
      progress: agent.prompt ?? null,
      result: failed ? null : (agent.result ?? null),
      error: failed ? (agent.result ?? null) : null,
      parentAgentId: coordinator.id,
      agentIndex: agent.index,
      phaseIndex: agent.phaseIndex ?? null,
      phaseTitle: agent.phaseTitle ?? null,
      attempt: agent.attempt ?? null,
      ...(agent.cached === true ? { cached: true } : {}),
      phases: [],
      childThreadId: agent.childThreadId ?? null,
      recentActivity: [],
      firstSeenAt: isoFromEpochMillis(agent.queuedAt) ?? startedAt ?? coordinator.firstSeenAt,
      startedAt,
      completedAt,
      updatedAt: completedAt ?? startedAt ?? coordinator.firstSeenAt,
    } satisfies RuntimeSubagent;
  });
  const titles = distinguishTitles(
    members.map((member) => member.title),
    (index) => String(members[index]!.phaseIndex),
    (index) => subagentTaskTarget(workflow.agents[index]!.prompt ?? ""),
  );
  return members.map((member, index) => ({ ...member, title: titles[index]! }));
}

export function promptTitle(prompt: string): string {
  if (prompt.length <= 80) return prompt;
  // The limit counts UTF-16 units, so find the last code point that fits.
  const characters = Array.from(prompt.slice(0, 79));
  let end = 0;
  for (let units = 0; units + characters[end]!.length <= 77; end++) {
    units += characters[end]!.length;
  }
  return `${characters.slice(0, graphemeCutIndex(characters, end)).join("")}...`;
}

type ProjectedSubagentInput = {
  readonly id: string;
  readonly driver?: OrchestrationV2Subagent["driver"];
  readonly parentNodeId?: string;
  readonly runId?: string | null;
  readonly origin?: OrchestrationV2Subagent["origin"];
  readonly taskTarget?: string | undefined;
  readonly title: string | null;
  readonly role?: string | null | undefined;
  readonly objective?: string | null | undefined;
  readonly prompt: string;
  readonly model: string | null;
  readonly modelSelection?: OrchestrationV2Subagent["modelSelection"];
  readonly status: OrchestrationV2Subagent["status"];
  readonly progress?: string | undefined;
  readonly execution?: OrchestrationV2SubagentExecution | undefined;
  readonly childThreadId?: string | null | undefined;
  readonly workflow?: OrchestrationV2SubagentWorkflow | undefined;
  readonly result: string | null;
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
};

const batchTitles = new WeakMap<ReadonlyArray<ProjectedSubagentInput>, readonly string[]>();

function titlesForBatch(sources: ReadonlyArray<ProjectedSubagentInput>): readonly string[] {
  const cached = batchTitles.get(sources);
  if (cached) return cached;
  const titles = distinguishTitles(
    sources.map((source, index) =>
      resolvedTaskTitle({
        title:
          source.driver === "omo" &&
          source.origin === "provider_native" &&
          (source.title === "unspecified-low" || source.title === "unspecified-high") &&
          source.prompt.trim() &&
          !/^st_[0-9a-f]{8}$/.test(source.prompt)
            ? null
            : source.title,
        prompt: source.prompt,
        role: genericTitleRole(source.title, source.role),
        ordinal: index + 1,
      }),
    ),
    (index) => {
      const source = sources[index]!;
      if (source.origin === "app_owned" && !source.runId) return `unbatched:${source.id}`;
      return `${source.runId ?? ""}\0${source.parentNodeId ?? ""}`;
    },
    (index) => sources[index]!.taskTarget ?? subagentTaskTarget(sources[index]!.prompt),
  );
  batchTitles.set(sources, titles);
  return titles;
}

export function projectSubagentAt(
  sources: ReadonlyArray<ProjectedSubagentInput>,
  index: number,
): ReadonlyArray<RuntimeSubagent> {
  const subagent = sources[index];
  if (!subagent) return [];
  const updatedAt = DateTime.formatIso(subagent.updatedAt);
  const startedAt = subagent.startedAt === null ? null : DateTime.formatIso(subagent.startedAt);
  const firstSeenAt = startedAt ?? updatedAt;
  const { workflow, execution } = subagent;
  const runHandles = workflow?.runHandles ?? null;
  const role = genericTitleRole(subagent.title, normalizeRole(subagent.role));
  const coordinator = {
    id: subagent.id,
    kind: workflow === undefined ? "subagent" : "workflow",
    title: titlesForBatch(sources)[index]!,
    role,
    objective: resolvedTaskObjective(subagent.objective, subagent.prompt),
    model: subagent.model,
    ...(subagent.modelSelection === undefined ? {} : { modelSelection: subagent.modelSelection }),
    effort: execution?.thinkingLevel ?? null,
    status: subagent.status,
    activationCount: 1,
    usage: workflow === undefined ? (execution?.usage ?? null) : workflowUsage(workflow),
    progress: subagent.progress ?? null,
    lastToolName: execution?.currentTool ?? null,
    ...(execution === undefined
      ? {}
      : {
          completionPercent: execution.completionPercent,
          streaming: execution.streaming,
          isFallback: execution.isFallback,
        }),
    result: subagent.result,
    error: subagent.status === "failed" ? (subagent.result ?? null) : null,
    outputFile: null,
    parentAgentId: null,
    agentIndex: null,
    phaseIndex: null,
    phaseTitle: null,
    attempt: null,
    workflowName: workflow?.name ?? null,
    phases: workflow?.phases ?? [],
    runHandles,
    childThreadId: subagent.childThreadId ?? null,
    recentActivity: execution?.recentActivity ?? [],
    firstSeenAt,
    startedAt,
    completedAt: subagent.completedAt === null ? null : DateTime.formatIso(subagent.completedAt),
    updatedAt,
  } satisfies RuntimeSubagent;
  return workflow === undefined
    ? [coordinator]
    : [coordinator, ...workflowMembersToRuntime(coordinator, workflow)];
}

export function projectedSubagentsToRuntime(
  subagents: ReadonlyArray<ProjectedSubagentInput>,
): ReadonlyArray<RuntimeSubagent> {
  return subagents.flatMap((_, index) => projectSubagentAt(subagents, index));
}

export interface ActiveSubagentInstance extends RuntimeSubagent {
  readonly driver: OrchestrationV2Subagent["driver"];
  readonly providerInstanceId: OrchestrationV2Subagent["providerInstanceId"];
  readonly origin: OrchestrationV2Subagent["origin"];
}

export interface VisibleSubagentInstance extends ActiveSubagentInstance {
  readonly prompt: string;
}

type ProjectedSubagentInstance = ProjectedSubagentInput &
  Pick<OrchestrationV2Subagent, "driver" | "providerInstanceId" | "origin">;

export function isOmpWorkpoolCoordinator(source: ProjectedSubagentInstance): boolean {
  return (
    source.driver === "omp" &&
    source.origin === "provider_native" &&
    source.workflow?.graph !== undefined
  );
}

function visibleInstanceFromRuntime(
  agent: RuntimeSubagent,
  source: ProjectedSubagentInstance,
): VisibleSubagentInstance {
  return {
    ...agent,
    model: agent.model ?? source.model,
    ...(agent.modelSelection === undefined && source.modelSelection !== undefined
      ? { modelSelection: source.modelSelection }
      : {}),
    driver: source.driver,
    providerInstanceId: source.providerInstanceId,
    origin: source.origin,
    prompt:
      source.workflow?.agents.find((member) => member.index === agent.agentIndex)?.prompt ??
      source.prompt,
  };
}

function visibleInstancesFromSource(
  sources: ReadonlyArray<ProjectedSubagentInstance>,
  index: number,
): ReadonlyArray<VisibleSubagentInstance> {
  const source = sources[index]!;
  const agents = projectSubagentAt(sources, index);
  const members = agents.filter((agent) => agent.kind === "workflow_agent");
  return (members.length > 0 ? members : agents).map((agent) =>
    visibleInstanceFromRuntime(agent, source),
  );
}

export function deriveActiveSubagentInstances(
  subagents: ReadonlyArray<ProjectedSubagentInstance>,
  goneChildren?: ReadonlySet<string>,
): ReadonlyArray<VisibleSubagentInstance> {
  return subagents.flatMap((source, index) => {
    if (source.childThreadId && goneChildren?.has(source.childThreadId)) return [];
    if (!isActiveSubagentStatus(source.status) || isOmpWorkpoolCoordinator(source)) return [];
    const active = projectSubagentAt(subagents, index).filter((agent) =>
      isActiveSubagentStatus(agent.status),
    );
    const members = active.filter((agent) => agent.kind === "workflow_agent");
    return (members.length > 0 ? members : active).map((agent) =>
      visibleInstanceFromRuntime(agent, source),
    );
  });
}

export function deriveVisibleSubagentInstances(
  subagents: ReadonlyArray<ProjectedSubagentInstance>,
  goneChildren?: ReadonlySet<string>,
): ReadonlyArray<VisibleSubagentInstance> {
  const recentNative = subagents
    .map((source, index) => ({ source, index }))
    .filter(
      ({ source }) =>
        !(source.childThreadId && goneChildren?.has(source.childThreadId)) &&
        (source.driver === "omo" || source.driver === "omp") &&
        source.origin === "provider_native" &&
        !isOmpWorkpoolCoordinator(source) &&
        isTerminalSubagentStatus(source.status),
    )
    .toSorted(
      (a, b) =>
        DateTime.toEpochMillis(b.source.completedAt ?? b.source.updatedAt) -
          DateTime.toEpochMillis(a.source.completedAt ?? a.source.updatedAt) ||
        a.source.id.localeCompare(b.source.id),
    )
    .slice(0, 20)
    .flatMap(({ index }) => visibleInstancesFromSource(subagents, index))
    .slice(0, 20);
  return [...deriveActiveSubagentInstances(subagents, goneChildren), ...recentNative];
}

export function deriveWorkflowGroups(
  agents: ReadonlyArray<RuntimeSubagent>,
): ReadonlyArray<SubagentWorkflowGroup> {
  const workflows = agents
    .filter((agent) => agent.kind === "workflow")
    .sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.id.localeCompare(b.id));
  const members = groupBy(
    agents.filter((agent) => agent.kind !== "workflow" && agent.parentAgentId !== null),
    (agent) => agent.parentAgentId!,
  );

  return workflows.map((workflow) => {
    const workflowMembers = Object.hasOwn(members, workflow.id) ? members[workflow.id]! : [];
    // Union, not either/or: the declared plan lags the members, because the
    // provider only admits a phase once something in it starts. Members seed
    // the map; the declared titles then overwrite whatever they guessed.
    const phaseTitles = new Map<number, string>();
    for (const member of workflowMembers) {
      if (member.phaseIndex === null) continue;
      phaseTitles.set(
        member.phaseIndex,
        member.phaseTitle ?? phaseTitles.get(member.phaseIndex) ?? `Phase ${member.phaseIndex + 1}`,
      );
    }
    for (const phase of workflow.phases) phaseTitles.set(phase.index, phase.title);
    const knownPhases = Array.from(phaseTitles.entries())
      .map(([index, title]) => ({ index, title }))
      .sort((a, b) => a.index - b.index);

    const phases = knownPhases.map((phase) => {
      const phaseMembers = workflowMembers
        .filter((member) => member.phaseIndex === phase.index)
        .sort((a, b) => (a.agentIndex ?? 0) - (b.agentIndex ?? 0));
      const hasActiveMember = phaseMembers.some(
        // Idle members count as active for phase-liveness: a resumable Codex
        // member has not finished the phase.
        (member) => isActiveSubagentStatus(member.status) || member.status === "idle",
      );
      const settledCount = phaseMembers.filter((member) =>
        isTerminalSubagentStatus(member.status),
      ).length;
      const state: "pending" | "running" | "done" =
        phaseMembers.length === 0 ? "pending" : hasActiveMember ? "running" : "done";
      return {
        index: phase.index,
        title: phase.title,
        members: phaseMembers,
        state,
        settledCount,
      };
    });

    const unphasedMembers = workflowMembers
      .filter((member) => member.phaseIndex === null)
      .sort((a, b) => (a.agentIndex ?? 0) - (b.agentIndex ?? 0));

    return { workflow, phases, unphasedMembers };
  });
}

// Workflow scripts open with their `meta` export, after any leading comments.
// Each comment has one way to match, so a prompt of `////` divider lines cannot backtrack.
const WORKFLOW_SCRIPT_START =
  /^\s*(?:(?:\/\/[^\r\n\u2028\u2029]*(?:[\r\n\u2028\u2029]|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)\s*)*export\s+const\s+meta\b/;

/**
 * Whether a user message is the script a provider-native workflow runs. Servers mark every
 * subagent prompt either way; only threads recorded before the mark fall back to the text.
 */
export function isWorkflowScriptMessage(message: {
  readonly role: string;
  readonly text: string;
  readonly workflowScript?: boolean | undefined;
}): boolean {
  return (
    message.role === "user" && (message.workflowScript ?? WORKFLOW_SCRIPT_START.test(message.text))
  );
}

type ProjectedSubagent = Parameters<typeof projectedSubagentsToRuntime>[0][number] &
  Pick<OrchestrationV2Subagent, "driver" | "providerInstanceId">;

export interface WorkflowOpening {
  readonly messageId: string;
  readonly script: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly driver: OrchestrationV2Subagent["driver"] | null;
  readonly providerInstanceId: OrchestrationV2Subagent["providerInstanceId"] | null;
  /** Null until the parent thread's coordinator row is loaded. */
  readonly group: SubagentWorkflowGroup | null;
}

/**
 * The opening of a workflow coordinator's thread: its first user message is the workflow script,
 * shown as the workflow's plan. The coordinator row lives on the parent thread, so
 * `parentSubagents` is the parent projection's subagents, or null when it is not loaded.
 */
export function resolveWorkflowOpening(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "id" | "lineage" | "creationSource">;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly text: string;
    readonly workflowScript?: boolean | undefined;
  }>;
  readonly parentSubagents: ReadonlyArray<ProjectedSubagent> | null;
}): WorkflowOpening | null {
  if (!isProviderNativeSubagentThread(input.thread)) return null;
  const first = input.messages.find((message) => message.role === "user");
  if (first === undefined) return null;
  const coordinator = input.parentSubagents?.find(
    (subagent) => subagent.childThreadId === input.thread.id,
  );
  if (first.workflowScript === false) return null;
  if (coordinator?.workflow === undefined && !isWorkflowScriptMessage(first)) return null;
  return {
    messageId: first.id,
    script: first.text,
    name: coordinator?.workflow?.name ?? null,
    description: coordinator?.title ?? null,
    driver: coordinator?.driver ?? null,
    providerInstanceId: coordinator?.providerInstanceId ?? null,
    group:
      coordinator?.workflow === undefined
        ? null
        : (deriveWorkflowGroups(projectedSubagentsToRuntime([coordinator]))[0] ?? null),
  };
}

/**
 * The parent thread whose subagent rows describe this thread's workflow, or null when the thread
 * does not open with a workflow script. Gates loading the parent so ordinary subagent threads
 * never subscribe to their parent's detail.
 */
export function workflowOpeningParentThreadId(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "lineage" | "creationSource">;
  readonly messages: ReadonlyArray<Parameters<typeof isWorkflowScriptMessage>[0]>;
}): OrchestrationV2AppThread["id"] | null {
  if (!isProviderNativeSubagentThread(input.thread)) return null;
  const first = input.messages.find((message) => message.role === "user");
  return first !== undefined && isWorkflowScriptMessage(first)
    ? input.thread.lineage.parentThreadId
    : null;
}

/** The opening block's heading: the workflow, what it does, and how its agents stand. */
export function workflowOpeningHeadline(opening: WorkflowOpening): {
  readonly title: string;
  readonly description: string | null;
  readonly agents: string | null;
} {
  const title = opening.name ?? opening.description ?? "Workflow";
  const members =
    opening.group === null
      ? []
      : [
          ...opening.group.phases.flatMap((phase) => phase.members),
          ...opening.group.unphasedMembers,
        ];
  const counts = new Map<string, number>();
  for (const member of members) {
    const key = isTerminalSubagentStatus(member.status)
      ? member.status === "completed"
        ? "done"
        : member.status === "failed"
          ? "failed"
          : "stopped"
      : "working";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const agents =
    members.length === 0
      ? null
      : `${members.length} ${members.length === 1 ? "agent" : "agents"} · ${[
          "working",
          "done",
          "failed",
          "stopped",
        ]
          .filter((key) => counts.has(key))
          .map((key) => `${counts.get(key)} ${key}`)
          .join(" · ")}`;
  return {
    title,
    description:
      opening.description !== null && opening.description !== title ? opening.description : null,
    agents,
  };
}

export function createSubagentWakeMatcher() {
  const tasks = new Map<NodeId, RunId>();
  const threads = new Map<ThreadId, RunId>();
  return {
    record(item: OrchestrationV2TurnItem, runId: RunId) {
      if (item.type !== "subagent") return;
      tasks.set(item.subagentId, runId);
      if (item.childThreadId != null) threads.set(item.childThreadId, runId);
    },
    matches(item: OrchestrationV2TurnItem | undefined, runId: RunId) {
      if (
        item?.type !== "notification" ||
        item.outcome === "updated" ||
        item.outcome === "unknown"
      ) {
        return false;
      }
      const { source } = item;
      if (source.kind === "delegated_task") {
        return source.taskIds.length > 0 && source.taskIds.every((id) => tasks.get(id) === runId);
      }
      return (
        source.kind === "subagent" &&
        source.childThreadId != null &&
        threads.get(source.childThreadId) === runId
      );
    },
  };
}
