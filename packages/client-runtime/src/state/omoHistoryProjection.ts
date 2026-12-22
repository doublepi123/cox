import {
  MessageId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";

export function projectOmoHistory(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  let rows = projection.visibleTurnItems;
  for (const provider of projection.providerThreads) {
    const history = provider.nativeMetadata?.omoHistory;
    if (history === undefined || (provider.driver !== "omo" && provider.driver !== "omp")) continue;
    const coveredRunList = projection.runs.filter(
      (run) => run.providerThreadId === provider.id && run.ordinal <= history.throughRunOrdinal,
    );
    const coveredRuns = new Set(coveredRunList.map((run) => run.id));
    const lastCoveredRunId =
      coveredRunList.reduce<(typeof coveredRunList)[number] | undefined>(
        (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
        undefined,
      )?.id ?? null;
    const covered = (row: OrchestrationV2ProjectedTurnItem) =>
      row.sourceThreadId === projection.thread.id &&
      row.item.runId !== null &&
      coveredRuns.has(row.item.runId);
    const synthetic = history.messages.map((message, ordinal): OrchestrationV2ProjectedTurnItem => {
      const key = `omo-history:${provider.id}:${message.id}`;
      const id = TurnItemId.make(key);
      const base = {
        id,
        threadId: projection.thread.id,
        runId:
          ordinal === history.messages.length - 1 && message.role === "assistant"
            ? lastCoveredRunId
            : null,
        nodeId: null,
        providerThreadId: provider.id,
        providerTurnId: null,
        nativeItemRef: {
          driver: provider.driver,
          nativeId: message.id,
          fingerprint: "omo-session-entry",
          strength: "strong" as const,
        },
        parentItemId: null,
        ordinal,
        status: "completed" as const,
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: provider.createdAt,
        messageId: MessageId.make(key),
        text: message.text,
      };
      return {
        position: ordinal,
        visibility: "synthetic",
        sourceThreadId: projection.thread.id,
        sourceItemId: id,
        item:
          message.role === "assistant"
            ? { ...base, type: "assistant_message", streaming: false }
            : {
                ...base,
                type: "user_message",
                createdBy: "user",
                creationSource: "provider",
                inputIntent: "turn_start",
                attachments: [],
              },
      };
    });
    const first = rows.findIndex(covered);
    const before = first < 0 ? [] : rows.slice(0, first);
    const after = (first < 0 ? rows : rows.slice(first)).filter((row) => !covered(row));
    rows = [...before, ...synthetic, ...after].map((row, position) =>
      row.position === position ? row : { ...row, position },
    );
  }
  return rows === projection.visibleTurnItems
    ? projection
    : { ...projection, visibleTurnItems: rows };
}
