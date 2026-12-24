import type {
  OrchestrationV2Subagent,
  OrchestrationV2WorkflowGraph,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  isSubagentAssignmentTemplate,
  isSubagentTemplateHeading,
  subagentTaskTitle,
} from "@t3tools/shared/subagentTask";

export type OmoDagGraph = OrchestrationV2WorkflowGraph;
export type OmoDagGraphNode = OmoDagGraph["nodes"][number] & {
  readonly subagentId?: OrchestrationV2Subagent["id"];
  readonly subagentStatus?: OrchestrationV2Subagent["status"];
};
export type OmoDagNodeState = OmoDagGraphNode["state"];
export type OmoDagRunStatus = OmoDagGraph["status"];

export type OmoDagProjectionSubagent = Pick<
  OrchestrationV2Subagent,
  | "id"
  | "threadId"
  | "origin"
  | "driver"
  | "providerInstanceId"
  | "providerThreadId"
  | "childThreadId"
  | "nativeTaskRef"
  | "model"
  | "progress"
  | "result"
  | "status"
  | "workflow"
> &
  Partial<Pick<OrchestrationV2Subagent, "runId" | "title" | "prompt" | "taskTarget" | "updatedAt">>;

export type OmoDagRun = Omit<OmoDagGraph, "nodes"> & {
  readonly id: string;
  readonly coordinatorId: OrchestrationV2Subagent["id"];
  readonly parentThreadId: ThreadId;
  readonly providerInstanceId: OrchestrationV2Subagent["providerInstanceId"];
  readonly driver: OrchestrationV2Subagent["driver"];
  readonly turnId?: string | null;
  readonly displayTitle?: string;
  readonly durationMs?: number;
  readonly nodes: ReadonlyArray<OmoDagGraphNode>;
};

export type OmoDagFilter =
  | "all"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export type OmoDagCounts = {
  readonly total: number;
  readonly running: number;
  readonly waiting: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly skipped: number;
};

type OmoDagDriver = "omo" | "omp";

function isDagDriver(driver: string): driver is OmoDagDriver {
  return driver === "omo" || driver === "omp";
}

function isTerminalSubagentStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function nativeTaskKey(
  subagent: Pick<
    OmoDagProjectionSubagent,
    "driver" | "providerInstanceId" | "providerThreadId" | "threadId"
  >,
  taskId: string,
): string {
  return `${subagent.driver}\0${subagent.providerInstanceId}\0${subagent.threadId}\0${subagent.providerThreadId ?? ""}\0${taskId}`;
}

function nativeGraphKey(
  subagent: Pick<OmoDagProjectionSubagent, "driver" | "providerInstanceId" | "threadId">,
  graph: OmoDagGraph,
  runId = graph.runId,
): string {
  return `${subagent.driver}\0${subagent.providerInstanceId}\0${subagent.threadId}\0${graph.parentSessionId}\0${runId}`;
}

function updatedAtMillis(subagent: Pick<OmoDagProjectionSubagent, "updatedAt">): number {
  return subagent.updatedAt === undefined ? 0 : DateTime.toEpochMillis(subagent.updatedAt);
}

function isGraphCoordinatorRecord(
  subagent: Pick<OmoDagProjectionSubagent, "workflow" | "nativeTaskRef">,
): boolean {
  const graph = subagent.workflow?.graph;
  return graph !== undefined && subagent.nativeTaskRef?.nativeId === graph.runId;
}

interface OmoDagSnapshot {
  readonly coordinator: OmoDagProjectionSubagent;
  readonly graph: OmoDagGraph;
}

function compareSnapshots(left: OmoDagSnapshot, right: OmoDagSnapshot): number {
  if (left.graph.generation !== right.graph.generation)
    return left.graph.generation - right.graph.generation;
  if (left.graph.lastSeq !== right.graph.lastSeq) return left.graph.lastSeq - right.graph.lastSeq;
  if (left.graph.updatedAt !== right.graph.updatedAt)
    return left.graph.updatedAt - right.graph.updatedAt;
  if (left.graph.createdAt !== right.graph.createdAt)
    return left.graph.createdAt - right.graph.createdAt;
  const updatedAt = updatedAtMillis(left.coordinator) - updatedAtMillis(right.coordinator);
  if (updatedAt !== 0) return updatedAt;
  return right.coordinator.id.localeCompare(left.coordinator.id);
}

function preferNativeTask(
  candidate: OmoDagProjectionSubagent,
  previous: OmoDagProjectionSubagent,
): boolean {
  const candidateTerminal = isTerminalSubagentStatus(candidate.status);
  const previousTerminal = isTerminalSubagentStatus(previous.status);
  if (candidateTerminal !== previousTerminal) return !candidateTerminal;
  const candidateTime = updatedAtMillis(candidate);
  const previousTime = updatedAtMillis(previous);
  if (candidateTime !== previousTime) return candidateTime > previousTime;
  return true;
}

const MAX_DISPLAY_TITLE_CHARS = 120;
const MAX_PROMPT_DESCRIPTION_CHARS = 512;
const GENERIC_DISPLAY_TITLES = new Set([
  "agent",
  "assistant",
  "coordinator",
  "default",
  "graph",
  "internal",
  "run",
  "subagent",
  "task",
  "untitled",
  "worker",
  "workflow",
]);

function normalizedRawId(value: string): string {
  return value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^Subagent:\s*/i, "")
    .trim()
    .toLowerCase()
    .replace(/[:.!?\s]+$/u, "");
}

function meaningfulDisplayTitle(value: unknown, rawId: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^Subagent:\s*/i, "")
    .trim();
  if (normalized.length === 0) return undefined;
  if (isSubagentAssignmentTemplate(normalized) || isSubagentTemplateHeading(normalized))
    return undefined;
  const key = normalized.toLowerCase().replace(/[:.!?\s]+$/u, "");
  if (key.length === 0 || GENERIC_DISPLAY_TITLES.has(key)) return undefined;
  const normalizedId = normalizedRawId(rawId);
  if (normalizedId.length > 0 && key === normalizedId) return undefined;
  if (/^(?:you are|act as|internal)\b/i.test(key)) return undefined;
  return normalized.length <= MAX_DISPLAY_TITLE_CHARS
    ? normalized
    : `${normalized.slice(0, MAX_DISPLAY_TITLE_CHARS - 1).trimEnd()}…`;
}

function displayTitleFor(snapshot: OmoDagSnapshot): string | undefined {
  const { coordinator, graph } = snapshot;
  const rawId = graph.runId;
  const workflow = coordinator.workflow;
  const workflowTitle = meaningfulDisplayTitle(workflow?.name, rawId);
  if (workflowTitle !== undefined) return workflowTitle;
  const graphTitle = meaningfulDisplayTitle(graph.name, rawId);
  if (graphTitle !== undefined) return graphTitle;
  const phases = [...(workflow?.phases ?? [])].sort((left, right) => left.index - right.index);
  for (const phase of phases) {
    const phaseTitle = meaningfulDisplayTitle(phase.title, rawId);
    if (phaseTitle !== undefined) return phaseTitle;
  }
  const coordinatorTitle = meaningfulDisplayTitle(coordinator.title, rawId);
  if (coordinatorTitle !== undefined) return coordinatorTitle;
  const targetTitle = meaningfulDisplayTitle(coordinator.taskTarget, rawId);
  if (targetTitle !== undefined) return targetTitle;
  const prompt = coordinator.prompt;
  if (
    typeof prompt !== "string" ||
    prompt.length === 0 ||
    prompt.length > MAX_PROMPT_DESCRIPTION_CHARS ||
    isSubagentAssignmentTemplate(prompt)
  )
    return undefined;
  return meaningfulDisplayTitle(subagentTaskTitle(null, prompt), rawId);
}

function durationMsFor(snapshot: OmoDagSnapshot): number | undefined {
  const explicit = snapshot.coordinator.workflow?.durationMs;
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0)
    return Math.floor(explicit);
  if (
    snapshot.graph.status === "completed" ||
    snapshot.graph.status === "failed" ||
    snapshot.graph.status === "cancelled"
  )
    return Math.max(0, snapshot.graph.updatedAt - snapshot.graph.createdAt);
  return undefined;
}

const RETRY_TITLE_MARKER = /[（(]\s*(?:retry|重试)\s*[)）]/iu;

function normalizedTitleKey(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\s*:\s*/gu, ":")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

function retryTitleKey(label: string): string | undefined {
  const match = RETRY_TITLE_MARKER.exec(label);
  if (match === null) return undefined;
  const before = label.slice(0, match.index);
  const after = label.slice(match.index + match[0].length);
  if (RETRY_TITLE_MARKER.test(after)) return undefined;
  let cleanLabel: string;
  if (/^\s*$/u.test(after)) cleanLabel = before.trimEnd();
  else if (/^\s*[:：]/u.test(after)) cleanLabel = `${before.trimEnd()}${after.trimStart()}`;
  else return undefined;
  if (cleanLabel.trim().length === 0) return undefined;
  return normalizedTitleKey(cleanLabel);
}

function retryContradictsTimestamps(
  retry: Pick<OmoDagGraphNode, "startedAt" | "completedAt">,
  prior: Pick<OmoDagGraphNode, "startedAt" | "completedAt">,
): boolean {
  const firstRetry = Math.min(retry.startedAt ?? Infinity, retry.completedAt ?? Infinity);
  const lastPrior = Math.max(prior.startedAt ?? -Infinity, prior.completedAt ?? -Infinity);
  return firstRetry < lastPrior;
}

function projectOmpRetries(
  graph: OmoDagGraph,
  graphKey: string,
  upstreamReferences: ReadonlySet<string>,
): OmoDagGraph {
  const retries = new Map<
    string,
    Array<{ readonly index: number; readonly node: OmoDagGraphNode }>
  >();
  const originals = new Map<
    string,
    Array<{ readonly index: number; readonly node: OmoDagGraphNode }>
  >();
  for (const [index, node] of graph.nodes.entries()) {
    const retryKey = retryTitleKey(node.label);
    const key = retryKey ?? normalizedTitleKey(node.label);
    const target = retryKey === undefined ? originals : retries;
    const matches = target.get(key);
    if (matches === undefined) target.set(key, [{ index, node }]);
    else matches.push({ index, node });
  }
  if (retries.size === 0) return graph;
  const referencedIds = new Set<string>();
  for (const edge of graph.edges) {
    referencedIds.add(edge.from);
    referencedIds.add(edge.to);
  }
  for (const id of graph.criticalPath ?? []) referencedIds.add(id);
  const droppedIds = new Set<string>();
  const cleanLabels = new Map<string, string>();
  for (const [key, entries] of retries) {
    const completed = entries.filter((entry) => entry.node.state === "completed");
    if (completed.length !== 1) continue;
    const success = completed[0]!;
    const originalsForKey = originals.get(key) ?? [];
    if (originalsForKey.length !== 1) continue;
    const original = originalsForKey[0]!;
    if (original.index >= success.index || original.node.state !== "failed") continue;
    const priorRetries = entries.filter((entry) => entry.index < success.index);
    if (priorRetries.some((entry) => entry.node.state !== "failed" || entry.index < original.index))
      continue;
    const superseded = [original, ...priorRetries];
    if (
      superseded.some(
        (entry) =>
          entry.node.upstreamTask !== undefined ||
          referencedIds.has(entry.node.id) ||
          upstreamReferences.has(`${graphKey}\0${entry.node.id}`) ||
          retryContradictsTimestamps(success.node, entry.node),
      )
    )
      continue;
    for (const entry of superseded) droppedIds.add(entry.node.id);
    cleanLabels.set(success.node.id, original.node.label);
  }
  if (droppedIds.size === 0) return graph;
  const nodes = graph.nodes
    .filter((node) => !droppedIds.has(node.id))
    .map((node) => {
      const label = cleanLabels.get(node.id);
      return label === undefined ? node : { ...node, label };
    });
  const waves = graph.waves
    .map((wave) => {
      const nodeIds = wave.nodeIds.filter((id) => !droppedIds.has(id));
      return nodeIds.length === wave.nodeIds.length ? wave : { ...wave, nodeIds };
    })
    .filter((wave) => wave.nodeIds.length > 0);
  const status =
    graph.status === "failed" &&
    nodes.length > 0 &&
    nodes.every((node) => node.state === "completed")
      ? "completed"
      : graph.status;
  return { ...graph, status, nodes, waves };
}

export function omoDagNodeCategory(state: OmoDagNodeState): Exclude<OmoDagFilter, "all"> {
  switch (state) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "skipped":
      return "skipped";
    case "paused":
    case "blocked":
    case "pending":
    case "scheduled":
      return "waiting";
  }
}

export function omoDagCounts(runs: ReadonlyArray<OmoDagRun>): OmoDagCounts {
  const counts = {
    total: 0,
    running: 0,
    waiting: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    skipped: 0,
  };
  for (const run of runs) {
    for (const node of run.nodes) {
      counts.total += 1;
      counts[omoDagNodeCategory(node.state)] += 1;
    }
  }
  return counts;
}

export function deriveOmoDagRuns(
  subagents: ReadonlyArray<OmoDagProjectionSubagent>,
): ReadonlyArray<OmoDagRun> {
  const nativeTasks = new Map<string, OmoDagProjectionSubagent>();
  for (const subagent of subagents) {
    const taskId = subagent.nativeTaskRef?.nativeId;
    if (
      subagent.origin !== "provider_native" ||
      !isDagDriver(subagent.driver) ||
      subagent.nativeTaskRef?.driver !== subagent.driver ||
      taskId === null ||
      taskId === undefined ||
      isGraphCoordinatorRecord(subagent)
    ) {
      continue;
    }
    const key = nativeTaskKey(subagent, taskId);
    const previous = nativeTasks.get(key);
    if (previous === undefined || preferNativeTask(subagent, previous)) {
      nativeTasks.set(key, subagent);
    }
  }
  const snapshots = new Map<string, OmoDagSnapshot>();
  for (const subagent of subagents) {
    const graph = subagent.workflow?.graph;
    if (
      subagent.origin !== "provider_native" ||
      !isDagDriver(subagent.driver) ||
      graph === undefined ||
      graph.schemaVersion !== 1
    ) {
      continue;
    }
    const key = nativeGraphKey(subagent, graph);
    const candidate = { coordinator: subagent, graph };
    const previous = snapshots.get(key);
    if (previous === undefined || compareSnapshots(candidate, previous) > 0) {
      snapshots.set(key, candidate);
    }
  }

  const selectedSnapshots = [...snapshots.values()];
  let upstreamReferences: Set<string> | undefined;
  return selectedSnapshots
    .map(({ coordinator: subagent, graph }): OmoDagRun => {
      let projectedGraph = graph;
      if (
        subagent.driver === "omp" &&
        graph.nodes.length > 1 &&
        graph.nodes.some((node) => node.state === "failed") &&
        graph.nodes.some((node) => RETRY_TITLE_MARKER.test(node.label))
      ) {
        if (upstreamReferences === undefined) {
          upstreamReferences = new Set<string>();
          for (const { coordinator: selectedSubagent, graph: selectedGraph } of selectedSnapshots) {
            for (const node of selectedGraph.nodes) {
              const upstream = node.upstreamTask;
              if (upstream !== undefined)
                upstreamReferences.add(
                  `${nativeGraphKey(selectedSubagent, selectedGraph, upstream.runId)}\0${upstream.nodeId}`,
                );
            }
          }
        }
        projectedGraph = projectOmpRetries(
          graph,
          nativeGraphKey(subagent, graph),
          upstreamReferences,
        );
      }
      const nodes = projectedGraph.nodes.map((node) => {
        const match =
          node.taskId === undefined
            ? undefined
            : nativeTasks.get(nativeTaskKey(subagent, node.taskId));
        const candidate = match?.id === subagent.id ? undefined : match;
        const nodeTerminal =
          node.state === "completed" ||
          node.state === "failed" ||
          node.state === "cancelled" ||
          node.state === "skipped";
        const resolved =
          candidate !== undefined && isTerminalSubagentStatus(candidate.status) && !nodeTerminal
            ? undefined
            : candidate;
        return {
          ...node,
          model: resolved?.model ?? node.model ?? undefined,
          childThreadId: resolved?.childThreadId ?? undefined,
          ...(resolved === undefined
            ? {}
            : { subagentId: resolved.id, subagentStatus: resolved.status }),
          progress: node.progress ?? resolved?.progress ?? undefined,
          ...(node.lastError === undefined &&
          node.state === "failed" &&
          resolved?.status === "failed" &&
          resolved.result
            ? {
                lastError: { code: "native_task_failed", message: resolved.result.slice(0, 4_096) },
              }
            : {}),
        };
      });
      const snapshot = { coordinator: subagent, graph: projectedGraph };
      const displayTitle = displayTitleFor(snapshot);
      const durationMs = durationMsFor(snapshot);
      return {
        ...projectedGraph,
        id: `${subagent.id}:${graph.runId}`,
        coordinatorId: subagent.id,
        parentThreadId: subagent.threadId,
        providerInstanceId: subagent.providerInstanceId,
        driver: subagent.driver,
        turnId: subagent.runId ?? null,
        ...(displayTitle === undefined ? {} : { displayTitle }),
        ...(durationMs === undefined ? {} : { durationMs }),
        nodes,
      };
    })
    .toSorted(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        right.createdAt - left.createdAt ||
        left.runId.localeCompare(right.runId) ||
        left.id.localeCompare(right.id),
    );
}
