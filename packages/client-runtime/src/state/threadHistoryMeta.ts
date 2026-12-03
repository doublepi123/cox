import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

export type ThreadHistoryGapSeam = {
  readonly seamItemId: string;
  readonly ordinal: number;
};

/** The skipped rows strictly between `afterOrdinal` and the seam, loaded from the newest back. */
export type ThreadHistoryGap = ThreadHistoryGapSeam & {
  readonly afterOrdinal: number;
  readonly cursor: string;
};

export type ThreadHistoryMeta = {
  readonly historyCursor: string | null;
  readonly topSeam?: ThreadHistoryGapSeam;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly expanded: boolean;
  readonly latestLocalTurnOrdinal: number | null;
  /** In timeline order. Only a thread of its own rows has any: their ordinals place a page. */
  readonly gaps?: ReadonlyArray<ThreadHistoryGap>;
};

export function oldestHistorySeam(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ThreadHistoryGapSeam | undefined {
  const first = items.find((row) => row.item.type !== "run_interrupt_request");
  return first && { seamItemId: first.sourceItemId, ordinal: first.item.ordinal };
}

/** Whether `cursor` still loads rows the timeline lacks: its top, or one of its gaps. */
export function holdsHistoryCursor(history: ThreadHistoryMeta, cursor: string): boolean {
  return (
    history.historyCursor === cursor || (history.gaps ?? []).some((gap) => gap.cursor === cursor)
  );
}

/** The pre-gap check: true only for the timeline's top cursor, never for a gap's. */
export function isActiveHistoryRequestCursor(
  requestCursor: string,
  history: Pick<ThreadHistoryMeta, "historyCursor">,
): boolean {
  return history.historyCursor === requestCursor;
}

export const EMPTY_THREAD_HISTORY_META: ThreadHistoryMeta = {
  historyCursor: null,
  hasMoreHistory: false,
  loading: false,
  error: null,
  expanded: false,
  latestLocalTurnOrdinal: null,
};

export function clearActiveHistoryLoading(
  requestCursor: string,
  history: ThreadHistoryMeta,
): ThreadHistoryMeta {
  if (!holdsHistoryCursor(history, requestCursor) || !history.loading) {
    return history;
  }
  return { ...history, loading: false };
}

export function applyHistoryPageMeta(
  current: ThreadHistoryMeta,
  page: {
    readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    readonly nextCursor: string | null;
    readonly hasMoreHistory: boolean;
  },
): ThreadHistoryMeta {
  const topSeam =
    page.nextCursor === null ? undefined : (oldestHistorySeam(page.items) ?? current.topSeam);
  return {
    historyCursor: page.nextCursor,
    ...(topSeam === undefined ? {} : { topSeam }),
    hasMoreHistory: page.hasMoreHistory,
    loading: false,
    error: null,
    expanded: true,
    latestLocalTurnOrdinal: current.latestLocalTurnOrdinal,
    ...(current.gaps === undefined ? {} : { gaps: current.gaps }),
  };
}

/**
 * History meta after a page placed by ordinal; `visible` is the timeline before it. The
 * top of the history and each gap are unloaded stretches. One the page lands in keeps what
 * the page left of it: rows above behind the page's cursor, rows below behind its own.
 */
export function applyHistoryRangeMeta(
  current: ThreadHistoryMeta,
  visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  page: {
    readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    readonly nextCursor: string | null;
    readonly hasMoreHistory: boolean;
    readonly detached?: true | undefined;
  },
  requestCursor: string,
): ThreadHistoryMeta {
  // A page carries the stop requests its results need from outside its range. They are
  // rows to show, and say nothing of where the page starts.
  const range = page.items.filter((row) => row.item.type !== "run_interrupt_request");
  const reachesStart = !page.hasMoreHistory || page.nextCursor === null;
  let historyCursor = current.historyCursor;
  let topSeam = current.topSeam;
  let hasMoreHistory = current.hasMoreHistory;
  const gaps: ThreadHistoryGap[] = [];
  const first = topSeam ?? oldestHistorySeam(visible);
  const stretches = [
    ...(current.hasMoreHistory && current.historyCursor !== null && first !== undefined
      ? [
          {
            top: true,
            cursor: current.historyCursor,
            ...first,
            afterOrdinal: -1,
          },
        ]
      : []),
    ...(current.gaps ?? []).map((gap) => ({ ...gap, top: false })),
  ];
  for (const { top, cursor, seamItemId, ordinal, afterOrdinal } of stretches) {
    const inside = (row: OrchestrationV2ProjectedTurnItem) =>
      row.item.ordinal > afterOrdinal && row.item.ordinal < ordinal;
    const firstCovered = range.find(inside);
    const lastCovered = range.findLast(inside);
    const requested = cursor === requestCursor && page.detached !== true;
    const coversStart = reachesStart || range.some((row) => row.item.ordinal <= afterOrdinal);
    const coversEnd = requested || range.some((row) => row.item.ordinal >= ordinal);

    if (top) {
      if (reachesStart || requested || firstCovered !== undefined) {
        historyCursor = reachesStart ? null : page.nextCursor;
        hasMoreHistory = !reachesStart;
        if (reachesStart) topSeam = undefined;
        else if (firstCovered !== undefined) {
          topSeam = { seamItemId: firstCovered.sourceItemId, ordinal: firstCovered.item.ordinal };
        }
      }
    } else if (firstCovered !== undefined) {
      if (!coversStart && page.nextCursor !== null) {
        gaps.push({
          cursor: page.nextCursor,
          seamItemId: firstCovered.sourceItemId,
          ordinal: firstCovered.item.ordinal,
          afterOrdinal,
        });
      }
    } else if (!coversStart || !coversEnd) {
      // An older positional cursor can land above its seam after new activity.
      gaps.push({
        cursor: requested ? (page.nextCursor ?? cursor) : cursor,
        seamItemId,
        ordinal,
        afterOrdinal,
      });
    }
    if (!coversEnd && lastCovered !== undefined) {
      gaps.push({
        cursor,
        seamItemId,
        ordinal,
        afterOrdinal: lastCovered.item.ordinal,
      });
    }
  }
  return {
    historyCursor,
    ...(topSeam === undefined ? {} : { topSeam }),
    hasMoreHistory,
    loading: false,
    error: null,
    expanded: true,
    latestLocalTurnOrdinal: current.latestLocalTurnOrdinal,
    ...(gaps.length === 0 ? {} : { gaps }),
  };
}

/** A folded row can cover multiple seams. A seam past the last rendered item goes in the footer. */
export function historyGapSeamsByRow<Row extends { readonly id: string }>(
  seams: ReadonlyArray<ThreadHistoryGapSeam> | undefined,
  rows: ReadonlyArray<Row>,
  endOrdinal: (row: Row) => number | undefined,
): ReadonlyMap<string | null, ReadonlyArray<string>> {
  const byRow = new Map<string | null, string[]>();
  if (!seams?.length) return byRow;
  const ordinals = rows.map(endOrdinal);
  for (const seam of seams) {
    const index = ordinals.findIndex((ordinal) => ordinal !== undefined && ordinal >= seam.ordinal);
    const key = rows[index]?.id ?? null;
    const existing = byRow.get(key);
    if (existing) existing.push(seam.seamItemId);
    else byRow.set(key, [seam.seamItemId]);
  }
  return byRow;
}

export function shouldShowLoadEarlierControl(history: ThreadHistoryMeta): boolean {
  return history.hasMoreHistory || history.error !== null;
}
