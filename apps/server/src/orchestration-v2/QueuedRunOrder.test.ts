import { describe, expect, it } from "vite-plus/test";

import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

describe("queued run delivery order", () => {
  it.each([
    { delegatedCompletion: { generation: 1, parentRunId: "run:parent", taskIds: ["task:child"] } },
    {
      notification: { source: { kind: "background_task" }, outcome: "updated", summary: "Updated" },
    },
  ])("keeps automatic delivery ahead of visible queued messages", (automatic) => {
    const projection = {
      messages: [
        { id: "message:visible-first" },
        {
          id: "message:automatic",
          ...automatic,
        },
        { id: "message:visible-second" },
      ],
      runs: [
        {
          id: "run:visible-first",
          ordinal: 2,
          queuePosition: 1,
          status: "queued",
          userMessageId: "message:visible-first",
        },
        {
          id: "run:automatic",
          ordinal: 4,
          queuePosition: 3,
          status: "queued",
          userMessageId: "message:automatic",
        },
        {
          id: "run:visible-second",
          ordinal: 3,
          queuePosition: 2,
          status: "queued",
          userMessageId: "message:visible-second",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:automatic",
      "run:visible-first",
      "run:visible-second",
    ]);
  });

  it("keeps manual queue order for queued messages when history holds automatic ones", () => {
    const projection = {
      messages: [
        {
          id: "message:delivered-wake",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
        },
        { id: "message:first" },
        { id: "message:moved" },
      ],
      runs: [
        {
          id: "run:delivered-wake",
          ordinal: 1,
          requestedAt: "2026-01-01T09:00:00Z",
          status: "completed",
          userMessageId: "message:delivered-wake",
        },
        {
          id: "run:first",
          ordinal: 2,
          queuePosition: 2,
          requestedAt: "2026-01-01T10:00:00Z",
          status: "queued",
          userMessageId: "message:first",
        },
        {
          id: "run:moved",
          ordinal: 3,
          queuePosition: 1,
          requestedAt: "2026-01-01T10:01:00Z",
          status: "queued",
          userMessageId: "message:moved",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:moved",
      "run:first",
    ]);
  });
});
