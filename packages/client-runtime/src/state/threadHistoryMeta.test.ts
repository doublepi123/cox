import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  applyHistoryRangeMeta,
  EMPTY_THREAD_HISTORY_META,
  historyGapSeamsByRow,
} from "./threadHistoryMeta.ts";

const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

function row(index: number) {
  const id = `item-${index}` as never;
  return {
    position: index,
    visibility: "local",
    sourceThreadId: v2ThreadId,
    sourceItemId: id,
    item: {
      id,
      type: "command_execution",
      threadId: v2ThreadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed",
      title: `Command ${index}`,
      input: `cmd-${index}`,
      output: `out-${index}`,
      exitCode: 0,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  } satisfies OrchestrationV2ProjectedTurnItem;
}

describe("threadHistoryMeta", () => {
  it("keeps each seam at its canonical ordinal when rendered rows fold or disappear", () => {
    const visible = [row(10), row(20), row(30)];
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      gaps: visible.map(({ sourceItemId, item }) => ({
        seamItemId: sourceItemId,
        cursor: sourceItemId,
        ordinal: item.ordinal,
      })),
    };
    const rows = [
      { id: "earlier", endOrdinal: 5 },
      { id: "folded", endOrdinal: 25 },
    ];
    expect([...historyGapSeamsByRow(history.gaps, rows, (row) => row.endOrdinal)]).toEqual([
      ["folded", ["item-10", "item-20"]],
      [null, ["item-30"]],
    ]);
  });

  it("keeps a gap below a detached page when a stop request precedes the loaded ranges", () => {
    const dependency = row(1);
    const request: OrchestrationV2ProjectedTurnItem = {
      ...dependency,
      item: { ...dependency.item, type: "run_interrupt_request", message: "Stopping" },
    };
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      historyCursor: "before-4000",
      hasMoreHistory: true,
    };
    const page = {
      items: [row(1000), row(1499)],
      nextCursor: "before-1000",
      hasMoreHistory: true,
      detached: true as const,
    };
    expect(applyHistoryRangeMeta(history, [request, row(4000)], page, "before-4000")).toMatchObject(
      {
        historyCursor: "before-1000",
        gaps: [
          { seamItemId: "item-4000", cursor: "before-4000", ordinal: 4001, afterOrdinal: 1500 },
        ],
      },
    );
  });

  it("clears the top cursor when a lower gap has already reached the start", () => {
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      historyCursor: "before-10",
      hasMoreHistory: true,
      gaps: [{ cursor: "before-90", seamItemId: "item-90", ordinal: 91, afterOrdinal: 11 }],
    };
    const page = { items: [row(10)], nextCursor: null, hasMoreHistory: false };
    expect(applyHistoryRangeMeta(history, [row(10), row(90)], page, "before-90")).toMatchObject({
      historyCursor: null,
      hasMoreHistory: false,
    });
  });

  it("continues filling a gap after its seam row disappears", () => {
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      gaps: [{ cursor: "before-90", seamItemId: "item-90", ordinal: 91, afterOrdinal: 11 }],
    };
    const visible = [row(10), row(100)];
    const rows = visible.map((row) => ({ id: row.sourceItemId, ordinal: row.item.ordinal }));
    expect([...historyGapSeamsByRow(history.gaps, rows, (row) => row.ordinal)]).toEqual([
      ["item-100", ["item-90"]],
    ]);
    const page = { items: [row(70)], nextCursor: "before-70", hasMoreHistory: true };
    expect(applyHistoryRangeMeta(history, visible, page, "before-90").gaps).toEqual([
      { cursor: "before-70", seamItemId: "item-70", ordinal: 71, afterOrdinal: 11 },
    ]);
  });

  it("keeps a gap when its stale cursor returns only newer rows already loaded", () => {
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      historyCursor: "before-10",
      hasMoreHistory: true,
      gaps: [{ cursor: "before-900", seamItemId: "item-899", ordinal: 900, afterOrdinal: 20 }],
    };
    const visible = [row(9), row(19), row(1725), row(1799)];
    const overlap = { items: visible.slice(2), nextCursor: "before-1726", hasMoreHistory: true };
    const next = applyHistoryRangeMeta(history, visible, overlap, "before-900");
    expect(next.gaps).toEqual([
      { cursor: "before-1726", seamItemId: "item-899", ordinal: 900, afterOrdinal: 20 },
    ]);

    const fill = {
      items: [row(19), row(20), row(298)],
      nextCursor: "before-20",
      hasMoreHistory: true,
    };
    expect(applyHistoryRangeMeta(next, visible, fill, "before-1726")).toMatchObject({
      historyCursor: "before-10",
    });
    expect(applyHistoryRangeMeta(next, visible, fill, "before-1726").gaps).toBeUndefined();
  });

  it("advances only the part of a gap covered by a page, even when it overlaps live rows", () => {
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      gaps: [{ cursor: "before-900", seamItemId: "item-899", ordinal: 900, afterOrdinal: 20 }],
    };
    const visible = [row(19), row(824), row(849), row(899)];
    const fetched = {
      items: Array.from({ length: 75 }, (_, offset) => row(824 + offset)),
      nextCursor: "before-825",
      hasMoreHistory: true,
    };
    const partial = applyHistoryRangeMeta(history, visible, fetched, "before-900");
    expect(partial.gaps).toEqual([
      { cursor: "before-825", seamItemId: "item-824", ordinal: 825, afterOrdinal: 20 },
    ]);

    const fill = {
      items: Array.from({ length: 805 }, (_, offset) => row(19 + offset)),
      nextCursor: "before-20",
      hasMoreHistory: true,
    };
    expect(
      applyHistoryRangeMeta(partial, [row(19), ...fetched.items, row(899)], fill, "before-825")
        .gaps,
    ).toBeUndefined();
  });

  it("splits at the top cursor even when a live row appears before it", () => {
    const history = {
      ...EMPTY_THREAD_HISTORY_META,
      historyCursor: "before-900",
      hasMoreHistory: true,
      topSeam: { seamItemId: "item-899", ordinal: 900 },
    };
    const visible = [row(849), row(899)];
    const detached = {
      items: [row(579), row(849)],
      nextCursor: "before-580",
      hasMoreHistory: true,
      detached: true as const,
    };
    expect(applyHistoryRangeMeta(history, visible, detached, "before-900")).toMatchObject({
      historyCursor: "before-580",
      topSeam: { seamItemId: "item-579", ordinal: 580 },
      gaps: [{ cursor: "before-900", seamItemId: "item-899", ordinal: 900, afterOrdinal: 850 }],
    });
  });
});
