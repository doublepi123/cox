import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { isOrchestrationV2TurnItemVisible } from "@t3tools/shared/orchestrationV2Timeline";
import * as DateTime from "effect/DateTime";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

export type ThreadHistoryRow = OrchestrationV2ProjectedTurnItem & {
  /** The disclosure still owns its loaded rows after the last page clears the cursor. */
  readonly workAnchorId?: string;
};

// Kept under its original module for importers written before gaps split the history cursor.
export { isActiveHistoryRequestCursor } from "./threadHistoryMeta.ts";

type HistoryRowKey = (row: OrchestrationV2ProjectedTurnItem) => string;

const projectedItemKey: HistoryRowKey = (row) => `${row.sourceThreadId}:${row.sourceItemId}`;
const sourceItemKey: HistoryRowKey = (row) => row.sourceItemId;

function renumberVisible(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2ProjectedTurnItem[] {
  return rows.map((row, position) => (row.position === position ? row : { ...row, position }));
}

// A page that can land between rows the timeline holds goes where its ordinals say.
function placeByOrdinal(
  current: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  page: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  keyOf: HistoryRowKey,
  currentIndex: ReadonlyMap<string, number>,
): OrchestrationV2ProjectedTurnItem[] {
  const fresh = page.filter((row) => !currentIndex.has(keyOf(row)));
  const merged: OrchestrationV2ProjectedTurnItem[] = [];
  let next = 0;
  for (const row of current) {
    while (next < fresh.length && fresh[next]!.item.ordinal < row.item.ordinal)
      merged.push(fresh[next++]!);
    merged.push(row);
  }
  merged.push(...fresh.slice(next));
  return merged;
}

export function deferredWorkRequiresDeferredTurnPage(
  deferred: NonNullable<OrchestrationV2TurnItem["deferredWork"]>,
): boolean {
  if (deferred.deferredTurn === true) return true;
  // Checkpoint-only folds set `dt: true` on the cursor without setting `deferredTurn: true`.
  const decoded = Base64Url.decodeString(deferred.cursor);
  if (Result.isFailure(decoded)) return false;
  try {
    const parsed: unknown = JSON.parse(decoded.success);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "dt" in parsed &&
      (parsed as { readonly dt?: unknown }).dt === true
    );
  } catch {
    return false;
  }
}

export function mergeOlderHistoryIntoProjection(
  projection: OrchestrationV2ThreadProjection,
  olderItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  work?: {
    readonly anchorId: string;
    readonly nextCursor: string | null;
    readonly deferredTurn?: boolean | undefined;
  },
  /** The page may sit between rows already held, as one beside a gap does. */
  detached = false,
): OrchestrationV2ThreadProjection {
  if (olderItems.length === 0 && work === undefined) {
    return projection;
  }

  const pageUserInputs = new Set(
    olderItems.flatMap(({ visibility, sourceThreadId, item }) =>
      visibility === "local" &&
      sourceThreadId === projection.thread.id &&
      item.type === "user_message" &&
      item.status !== "pending"
        ? [item.messageId]
        : [],
    ),
  );
  const isOwnRow = (row: OrchestrationV2ProjectedTurnItem) =>
    row.sourceThreadId === projection.thread.id;
  const keyOf =
    olderItems.every(isOwnRow) && projection.visibleTurnItems.every(isOwnRow)
      ? sourceItemKey
      : projectedItemKey;
  const requestedKeys = new Set(olderItems.map(keyOf));
  const requestedIds =
    keyOf === sourceItemKey ? requestedKeys : new Set(olderItems.map(sourceItemKey));
  const start =
    work === undefined
      ? -1
      : projection.visibleTurnItems.findIndex((row) => row.sourceItemId === work.anchorId);
  const anchor = projection.visibleTurnItems[start];
  const deferred = anchor?.item.deferredWork;
  if (work !== undefined && deferred === undefined) return projection;
  if (
    work !== undefined &&
    deferred !== undefined &&
    deferredWorkRequiresDeferredTurnPage(deferred) &&
    work.deferredTurn !== true
  ) {
    return projection;
  }
  const neededIds = new Set(requestedIds);
  if (anchor) neededIds.add(anchor.item.id);
  if (work === undefined && pageUserInputs.size > 0) {
    for (const row of projection.visibleTurnItems) {
      if (
        row.visibility === "local" &&
        row.sourceThreadId === projection.thread.id &&
        row.item.type === "user_message" &&
        pageUserInputs.has(row.item.messageId)
      )
        neededIds.add(row.sourceItemId);
    }
  }
  const turnItems = projection.turnItems.slice();
  const turnItemIndex = new Map<string, number>();
  for (let index = 0; index < turnItems.length; index++) {
    const id = turnItems[index]!.id;
    if (neededIds.has(id)) turnItemIndex.set(id, index);
  }
  const removedIndices = new Set<number>();
  const currentRows =
    work !== undefined || pageUserInputs.size === 0
      ? projection.visibleTurnItems
      : projection.visibleTurnItems.filter((row) => {
          if (
            row.visibility !== "local" ||
            row.sourceThreadId !== projection.thread.id ||
            row.item.type !== "user_message" ||
            !pageUserInputs.has(row.item.messageId)
          )
            return true;
          const index = turnItemIndex.get(row.sourceItemId);
          const retained = index === undefined ? undefined : turnItems[index];
          if (retained !== undefined && retained.status !== "pending") return true;
          if (index !== undefined) {
            removedIndices.add(index);
            turnItemIndex.delete(row.sourceItemId);
          }
          return false;
        });
  const currentIndex = new Map<string, number>();
  currentRows.forEach((row, index) => {
    const key = keyOf(row);
    if (!requestedKeys.has(key)) return;
    currentIndex.set(key, index);
  });
  const pageKeys = new Set<string>();
  const page: ThreadHistoryRow[] = [];
  let overlapsCurrent = false;
  const earlierWork =
    work &&
    !work.deferredTurn &&
    !projection.runs.find((run) => run.id === anchor?.item.runId)?.completedAt
      ? { workAnchorId: work.anchorId }
      : undefined;
  for (const pageRow of olderItems) {
    if (
      work &&
      anchor &&
      deferred &&
      (pageRow.sourceThreadId !== anchor.sourceThreadId ||
        pageRow.item.ordinal < anchor.item.ordinal ||
        pageRow.item.ordinal > deferred.lastOrdinal)
    )
      continue;
    const key = keyOf(pageRow);
    if (pageKeys.has(key)) continue;
    const currentAt = currentIndex.get(key);
    const held = currentAt !== undefined;
    let row = held ? currentRows[currentAt]! : pageRow;
    if (!held && (row.visibility === "local" || row.sourceThreadId === projection.thread.id)) {
      const index = turnItemIndex.get(row.sourceItemId);
      const currentItem = index === undefined ? undefined : turnItems[index];
      if (currentItem !== undefined) {
        if (
          (currentItem.type !== "run_interrupt_request" &&
            currentItem.type !== "approval_request" &&
            currentItem.type !== "user_input_request") ||
          !isOrchestrationV2TurnItemVisible({
            item: currentItem,
            runs: projection.runs,
            attempts: projection.attempts,
            items: projection.turnItems,
          })
        )
          continue;
        row = { ...row, item: currentItem };
      }
    }
    pageKeys.add(key);
    if (held) overlapsCurrent = true;
    page.push(earlierWork ? { ...row, ...earlierWork } : row);
    if (
      (row.visibility === "local" || row.sourceThreadId === projection.thread.id) &&
      !turnItemIndex.has(row.sourceItemId)
    ) {
      turnItemIndex.set(row.sourceItemId, turnItems.length);
      turnItems.push(row.item);
    }
  }
  if (page.length === 0 && work === undefined) return projection;
  let visible: OrchestrationV2ProjectedTurnItem[];
  if (work && anchor && deferred) {
    let end = start + 1;
    while (end < projection.visibleTurnItems.length) {
      const row = projection.visibleTurnItems[end]!;
      if (
        row.sourceThreadId !== anchor.sourceThreadId ||
        row.visibility === "synthetic" ||
        row.item.ordinal > deferred.lastOrdinal
      )
        break;
      end += 1;
    }
    const item = { ...anchor.item };
    if (work.nextCursor === null) delete item.deferredWork;
    else item.deferredWork = { ...deferred, cursor: work.nextCursor };
    const updated = { ...anchor, item, ...earlierWork };
    const section = [
      ...page,
      ...projection.visibleTurnItems.slice(start, end).filter((row) => !pageKeys.has(keyOf(row))),
    ];
    const ordered = section
      .map((row) => (row.sourceItemId === anchor.sourceItemId ? updated : row))
      .sort((left, right) => left.item.ordinal - right.item.ordinal);
    visible = [
      ...projection.visibleTurnItems.slice(0, start),
      ...ordered,
      ...projection.visibleTurnItems.slice(end),
    ];
    if (anchor.visibility === "local") {
      const index = turnItemIndex.get(updated.item.id);
      if (index === undefined) {
        turnItemIndex.set(updated.item.id, turnItems.length);
        turnItems.push(updated.item);
      } else turnItems[index] = updated.item;
    }
  } else {
    visible = detached
      ? placeByOrdinal(currentRows, page, keyOf, currentIndex)
      : overlapsCurrent
        ? [...page, ...currentRows.filter((row) => !pageKeys.has(keyOf(row)))]
        : [...page, ...currentRows];
  }
  if (
    visible.length === projection.visibleTurnItems.length &&
    visible.every((row, index) => row === projection.visibleTurnItems[index])
  )
    return projection;
  return {
    ...projection,
    turnItems: turnItems.filter((_, index) => !removedIndices.has(index)),
    visibleTurnItems: renumberVisible(visible),
  };
}

/** Adds the records of older subagents; a record already held is newer and stays. */
export function mergeOlderSubagentsIntoProjection(
  projection: OrchestrationV2ThreadProjection,
  olderSubagents: ReadonlyArray<OrchestrationV2Subagent> | undefined,
): OrchestrationV2ThreadProjection {
  if (!olderSubagents?.length) return projection;
  const held = new Set(projection.subagents.map((agent) => agent.id));
  const added = olderSubagents.filter((agent) => !held.has(agent.id));
  if (added.length === 0) return projection;
  return { ...projection, subagents: [...added, ...projection.subagents] };
}

function messageFromHistoryTurnItem(
  item: OrchestrationV2TurnItem,
): OrchestrationV2ConversationMessage | null {
  if (item.type === "user_message") {
    if (item.textOmitted === true) return null;
    return {
      id: item.messageId,
      threadId: item.threadId,
      runId: item.runId,
      nodeId: item.nodeId,
      role: "user",
      text: item.text,
      attachments: item.attachments,
      streaming: false,
      createdBy: item.createdBy,
      creationSource: item.creationSource,
      createdAt: item.startedAt ?? item.updatedAt,
      updatedAt: item.updatedAt,
      ...(item.context === undefined ? {} : { context: item.context }),
      ...(item.scheduledTaskId === undefined ? {} : { scheduledTaskId: item.scheduledTaskId }),
      ...(item.senderThreadId === undefined ? {} : { senderThreadId: item.senderThreadId }),
      ...(item.idleCompaction === undefined ? {} : { idleCompaction: item.idleCompaction }),
      ...(item.workflowScript === undefined ? {} : { workflowScript: item.workflowScript }),
    };
  }
  if (item.type === "assistant_message") {
    if (item.textOmitted === true) return null;
    return {
      id: item.messageId,
      threadId: item.threadId,
      runId: item.runId,
      nodeId: item.nodeId,
      role: "assistant",
      text: item.text,
      attachments: item.attachments ?? [],
      ...(item.mediaSizes === undefined ? {} : { mediaSizes: item.mediaSizes }),
      streaming: item.streaming,
      createdBy: "agent",
      creationSource: "provider",
      createdAt: item.startedAt ?? item.updatedAt,
      updatedAt: item.updatedAt,
    };
  }
  return null;
}

/** Restores pruned local messages from paged turn items; held records stay. */
export function mergeRestoredHistoryMessagesIntoProjection(
  projection: OrchestrationV2ThreadProjection,
  olderItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2ThreadProjection {
  if (olderItems.length === 0) return projection;
  const rolledBackRuns = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const existingIds = new Set<string>(projection.messages.map((message) => message.id));
  const restored: Array<{
    readonly message: OrchestrationV2ConversationMessage;
    readonly ordinal: number;
  }> = [];
  for (const row of olderItems) {
    if (row.visibility !== "local" && row.sourceThreadId !== projection.thread.id) continue;
    if (row.item.runId !== null && rolledBackRuns.has(row.item.runId)) continue;
    const message = messageFromHistoryTurnItem(row.item);
    if (message === null || existingIds.has(message.id)) continue;
    existingIds.add(message.id);
    restored.push({ message, ordinal: row.item.ordinal });
  }
  if (restored.length === 0) return projection;

  restored.sort((left, right) => {
    if (left.ordinal !== right.ordinal) return left.ordinal - right.ordinal;
    const createdDelta =
      DateTime.toEpochMillis(left.message.createdAt) -
      DateTime.toEpochMillis(right.message.createdAt);
    if (createdDelta !== 0) return createdDelta;
    return left.message.id < right.message.id ? -1 : left.message.id > right.message.id ? 1 : 0;
  });

  const ordinalByMessageId = new Map<string, number>();
  const recordOrdinal = (item: OrchestrationV2TurnItem) => {
    if (item.type !== "user_message" && item.type !== "assistant_message") return;
    if (item.runId !== null && rolledBackRuns.has(item.runId)) return;
    const previous = ordinalByMessageId.get(item.messageId);
    if (previous === undefined || item.ordinal < previous) {
      ordinalByMessageId.set(item.messageId, item.ordinal);
    }
  };
  for (const row of projection.visibleTurnItems) {
    if (row.visibility !== "local" && row.sourceThreadId !== projection.thread.id) continue;
    recordOrdinal(row.item);
  }
  for (const item of projection.turnItems) {
    recordOrdinal(item);
  }
  for (const row of olderItems) {
    if (row.visibility !== "local" && row.sourceThreadId !== projection.thread.id) continue;
    recordOrdinal(row.item);
  }

  const runOrdinalById = new Map<string, number>();
  const unstartedRunIds = new Set<string>();
  const unstartedUserMessageIds = new Set<string>();
  for (const run of projection.runs) {
    runOrdinalById.set(run.id, run.ordinal);
    if (run.status === "queued" || (run.startedAt === null && run.status !== "rolled_back")) {
      unstartedRunIds.add(run.id);
      unstartedUserMessageIds.add(run.userMessageId);
    }
  }
  const isUnstartedMessage = (message: OrchestrationV2ConversationMessage): boolean =>
    unstartedUserMessageIds.has(message.id) ||
    (message.runId !== null && unstartedRunIds.has(message.runId));

  const shouldFlushBefore = (
    candidate: { readonly message: OrchestrationV2ConversationMessage; readonly ordinal: number },
    existing: OrchestrationV2ConversationMessage,
    existingOrdinal: number | undefined,
  ): boolean => {
    if (existingOrdinal !== undefined) {
      if (candidate.ordinal !== existingOrdinal) return candidate.ordinal < existingOrdinal;
      const createdDelta =
        DateTime.toEpochMillis(candidate.message.createdAt) -
        DateTime.toEpochMillis(existing.createdAt);
      if (createdDelta !== 0) return createdDelta < 0;
      return candidate.message.id < existing.id;
    }
    if (isUnstartedMessage(existing) && !isUnstartedMessage(candidate.message)) return true;
    const existingRunOrdinal =
      existing.runId === null ? undefined : runOrdinalById.get(existing.runId);
    const candidateRunOrdinal =
      candidate.message.runId === null ? undefined : runOrdinalById.get(candidate.message.runId);
    if (
      existingRunOrdinal !== undefined &&
      candidateRunOrdinal !== undefined &&
      candidateRunOrdinal !== existingRunOrdinal
    ) {
      return candidateRunOrdinal < existingRunOrdinal;
    }
    const createdDelta =
      DateTime.toEpochMillis(candidate.message.createdAt) -
      DateTime.toEpochMillis(existing.createdAt);
    if (createdDelta !== 0) return createdDelta < 0;
    if (existing.workflowScript === true) return false;
    if (existing.runId !== null && existing.runId === candidate.message.runId) {
      if (existing.role === "user" && candidate.message.role === "assistant") return false;
      if (existing.role === "assistant" && candidate.message.role === "user") return true;
    }
    return true;
  };

  const merged: OrchestrationV2ConversationMessage[] = [];
  let next = 0;
  for (const existing of projection.messages) {
    const existingOrdinal = ordinalByMessageId.get(existing.id);
    while (
      next < restored.length &&
      shouldFlushBefore(restored[next]!, existing, existingOrdinal)
    ) {
      merged.push(restored[next++]!.message);
    }
    merged.push(existing);
  }
  while (next < restored.length) {
    merged.push(restored[next++]!.message);
  }
  return { ...projection, messages: merged };
}

/** Adds deferred/older messages in turn-item ordinal order; a record already held stays. */
export function mergeOlderMessagesIntoProjection(
  projection: OrchestrationV2ThreadProjection,
  olderMessages: ReadonlyArray<OrchestrationV2ConversationMessage> | undefined,
): OrchestrationV2ThreadProjection {
  if (olderMessages === undefined || olderMessages.length === 0) return projection;
  const rolledBackRuns = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const held = new Set(projection.messages.map((message) => message.id));
  const added: OrchestrationV2ConversationMessage[] = [];
  for (const message of olderMessages) {
    if (held.has(message.id)) continue;
    if (message.runId !== null && rolledBackRuns.has(message.runId)) continue;
    held.add(message.id);
    added.push(message);
  }
  if (added.length === 0) return projection;
  const ordinalByMessageId = new Map<string, number>();
  for (const row of projection.visibleTurnItems) {
    if (row.item.type === "user_message" || row.item.type === "assistant_message") {
      const existing = ordinalByMessageId.get(row.item.messageId);
      if (existing === undefined || row.item.ordinal < existing) {
        ordinalByMessageId.set(row.item.messageId, row.item.ordinal);
      }
    }
  }
  for (const item of projection.turnItems) {
    if (
      (item.type === "user_message" || item.type === "assistant_message") &&
      (item.runId === null || !rolledBackRuns.has(item.runId))
    ) {
      const existing = ordinalByMessageId.get(item.messageId);
      if (existing === undefined || item.ordinal < existing) {
        ordinalByMessageId.set(item.messageId, item.ordinal);
      }
    }
  }
  const runOrdinalById = new Map<string, number>();
  const unstartedRunIds = new Set<string>();
  const unstartedUserMessageIds = new Set<string>();
  for (const run of projection.runs) {
    runOrdinalById.set(run.id, run.ordinal);
    if (run.status === "queued" || (run.startedAt === null && run.status !== "rolled_back")) {
      unstartedRunIds.add(run.id);
      unstartedUserMessageIds.add(run.userMessageId);
    }
  }
  const isUnstartedMessage = (message: OrchestrationV2ConversationMessage): boolean =>
    unstartedUserMessageIds.has(message.id) ||
    (message.runId !== null && unstartedRunIds.has(message.runId));
  const withoutOrdinal: OrchestrationV2ConversationMessage[] = [];
  const withOrdinal: Array<{
    readonly message: OrchestrationV2ConversationMessage;
    readonly ordinal: number;
  }> = [];
  for (const message of added) {
    const ordinal = ordinalByMessageId.get(message.id);
    if (ordinal === undefined) withoutOrdinal.push(message);
    else withOrdinal.push({ message, ordinal });
  }
  withOrdinal.sort((left, right) => {
    if (left.ordinal !== right.ordinal) return left.ordinal - right.ordinal;
    const createdDelta =
      DateTime.toEpochMillis(left.message.createdAt) -
      DateTime.toEpochMillis(right.message.createdAt);
    if (createdDelta !== 0) return createdDelta;
    return left.message.id < right.message.id ? -1 : left.message.id > right.message.id ? 1 : 0;
  });
  const shouldFlushBefore = (
    candidate: { readonly message: OrchestrationV2ConversationMessage; readonly ordinal: number },
    existing: OrchestrationV2ConversationMessage,
    existingOrdinal: number | undefined,
  ): boolean => {
    if (existingOrdinal !== undefined) {
      if (candidate.ordinal !== existingOrdinal) return candidate.ordinal < existingOrdinal;
      const createdDelta =
        DateTime.toEpochMillis(candidate.message.createdAt) -
        DateTime.toEpochMillis(existing.createdAt);
      if (createdDelta !== 0) return createdDelta < 0;
      return candidate.message.id < existing.id;
    }
    if (existing.workflowScript === true && candidate.message.workflowScript !== true) {
      return false;
    }
    if (candidate.message.workflowScript === true && existing.workflowScript !== true) {
      return true;
    }
    if (isUnstartedMessage(existing)) return true;
    const existingRunOrdinal =
      existing.runId === null ? undefined : runOrdinalById.get(existing.runId);
    const candidateRunOrdinal =
      candidate.message.runId === null ? undefined : runOrdinalById.get(candidate.message.runId);
    if (
      existingRunOrdinal !== undefined &&
      candidateRunOrdinal !== undefined &&
      candidateRunOrdinal !== existingRunOrdinal
    ) {
      return candidateRunOrdinal < existingRunOrdinal;
    }
    return (
      DateTime.toEpochMillis(candidate.message.createdAt) <=
      DateTime.toEpochMillis(existing.createdAt)
    );
  };
  const merged: OrchestrationV2ConversationMessage[] = [...withoutOrdinal];
  let next = 0;
  for (const existing of projection.messages) {
    const existingOrdinal = ordinalByMessageId.get(existing.id);
    while (
      next < withOrdinal.length &&
      shouldFlushBefore(withOrdinal[next]!, existing, existingOrdinal)
    ) {
      merged.push(withOrdinal[next++]!.message);
    }
    merged.push(existing);
  }
  while (next < withOrdinal.length) {
    merged.push(withOrdinal[next++]!.message);
  }
  return { ...projection, messages: merged };
}
