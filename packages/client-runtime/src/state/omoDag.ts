import type {
  OrchestrationV2Subagent,
  OrchestrationV2WorkflowGraph,
  ThreadId,
} from "@t3tools/contracts";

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
>;

export type OmoDagRun = Omit<OmoDagGraph, "nodes"> & {
  readonly id: string;
  readonly coordinatorId: OrchestrationV2Subagent["id"];
  readonly parentThreadId: ThreadId;
  readonly providerInstanceId: OrchestrationV2Subagent["providerInstanceId"];
  readonly driver: OrchestrationV2Subagent["driver"];
  readonly nodes: ReadonlyArray<OmoDagGraphNode>;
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
      taskId === undefined
    ) {
      continue;
    }
    const key = nativeTaskKey(subagent, taskId);
    const previous = nativeTasks.get(key);
    if (
      previous === undefined ||
      !isTerminalSubagentStatus(subagent.status) ||
      isTerminalSubagentStatus(previous.status)
    ) {
      nativeTasks.set(key, subagent);
    }
  }

  return subagents
    .flatMap((subagent): Array<OmoDagRun> => {
      const graph = subagent.workflow?.graph;
      if (
        subagent.origin !== "provider_native" ||
        !isDagDriver(subagent.driver) ||
        graph === undefined ||
        graph.schemaVersion !== 1
      ) {
        return [];
      }
      const nodes = graph.nodes.map((node) => {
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
      return [
        {
          ...graph,
          id: `${subagent.id}:${graph.runId}`,
          coordinatorId: subagent.id,
          parentThreadId: subagent.threadId,
          providerInstanceId: subagent.providerInstanceId,
          driver: subagent.driver,
          nodes,
        },
      ];
    })
    .toSorted(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        right.createdAt - left.createdAt ||
        left.runId.localeCompare(right.runId) ||
        left.id.localeCompare(right.id),
    );
}
