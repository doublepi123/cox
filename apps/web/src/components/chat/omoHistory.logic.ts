import type {
  OrchestrationV2OmoHistoryResult,
  OrchestrationV2ProviderRef,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";

export type OmoHistorySnapshot = Extract<OrchestrationV2OmoHistoryResult, { type: "history" }>;

export function threadSupportsOmoHistory(
  projection: {
    readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
    readonly providerThreads: OrchestrationV2ThreadProjection["providerThreads"];
    readonly providerSessions: OrchestrationV2ThreadProjection["providerSessions"];
  } | null,
): boolean {
  if (projection === null) return false;
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (
    providerThread?.providerSessionId == null ||
    (providerThread.driver !== "omo" && providerThread.driver !== "omp")
  )
    return false;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  return session === undefined
    ? providerThread.nativeThreadRef?.nativeId != null
    : session.capabilities.threads.canUseOmoHistory === true;
}

export function omoHistoryAssistantEntryId(item: {
  readonly type: string;
  readonly nativeItemRef: OrchestrationV2ProviderRef | null;
}): string | null {
  return item.type === "assistant_message" &&
    item.nativeItemRef?.fingerprint === "omo-session-entry"
    ? item.nativeItemRef.nativeId
    : null;
}

export function orderOmoHistoryBranches(
  previous: ReadonlyArray<string>,
  branches: OmoHistorySnapshot["branches"],
): ReadonlyArray<string> {
  const offered = new Set(branches.map((branch) => branch.entryId));
  const kept = previous.filter((entryId) => offered.has(entryId));
  const known = new Set(kept);
  return [
    ...kept,
    ...branches.flatMap((branch) => (known.has(branch.entryId) ? [] : [branch.entryId])),
  ];
}

export function omoHistoryBranchNeighbor(
  order: ReadonlyArray<string>,
  leafId: string | null,
  step: 1 | -1,
): string | null {
  const index = leafId === null ? -1 : order.indexOf(leafId);
  if (index < 0) return order.at(step === 1 ? 0 : -1) ?? null;
  if (order.length < 2) return null;
  return order[(index + step + order.length) % order.length] ?? null;
}
