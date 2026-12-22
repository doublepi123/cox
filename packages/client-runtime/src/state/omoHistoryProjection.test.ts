import {
  MessageId,
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { projectOmoHistory } from "./omoHistoryProjection.ts";
import { v2MessageRow, v2Now, v2Projection } from "./orchestrationV2TestFixtures.ts";

const providerThreadId = ProviderThreadId.make("omo-provider-thread");
const run = (ordinal: number) => ({
  id: RunId.make(`run-${ordinal}`),
  providerThreadId,
  ordinal,
});
const row = (text: string, ordinal: number, runId: RunId) => {
  const base = v2MessageRow(text, ordinal);
  return { ...base, item: { ...base.item, runId } };
};

type Driver = "omo" | "omp";

const projection = (
  messages: ReadonlyArray<{ readonly id: string; readonly role: "user" | "assistant" }>,
  driver: Driver = "omo",
): OrchestrationV2ThreadProjection => ({
  ...v2Projection,
  runs: [run(1), run(2), run(3)] as unknown as OrchestrationV2ThreadProjection["runs"],
  providerThreads: [
    {
      id: providerThreadId,
      driver: ProviderDriverKind.make(driver),
      createdAt: v2Now,
      nativeMetadata: {
        omoHistory: {
          throughRunOrdinal: 2,
          leafId: messages.at(-1)?.id ?? null,
          messages: messages.map((message) => ({ ...message, text: message.id })),
        },
      },
    },
  ] as unknown as OrchestrationV2ThreadProjection["providerThreads"],
  visibleTurnItems: [
    row("first", 0, RunId.make("run-1")),
    row("second", 1, RunId.make("run-2")),
    row("third", 2, RunId.make("run-3")),
  ],
});

describe("projectOmoHistory", () => {
  it.each(["omo", "omp"] as const)(
    "replaces covered %s timeline rows with the branch and keeps following runs",
    (driver) => {
      const rows = projectOmoHistory(
        projection(
          [
            { id: "u1", role: "user" },
            { id: "a1", role: "assistant" },
          ],
          driver,
        ),
      ).visibleTurnItems;
      expect(rows.map((entry) => [entry.position, entry.visibility, entry.item.runId])).toEqual([
        [0, "synthetic", null],
        [1, "synthetic", RunId.make("run-2")],
        [2, "local", RunId.make("run-3")],
      ]);
      expect(rows.map((entry) => entry.item.id)).toEqual([
        TurnItemId.make(`omo-history:${providerThreadId}:u1`),
        TurnItemId.make(`omo-history:${providerThreadId}:a1`),
        TurnItemId.make("third"),
      ]);
      const last = rows.at(-1)?.item;
      expect(last?.type).toBe("user_message");
      if (last?.type !== "user_message") throw new Error("Expected preserved user message row");
      expect(last.text).toBe("third");
    },
  );

  it.each(["omo", "omp"] as const)(
    "preserves %s native branch identity on projected entries",
    (driver) => {
      const rows = projectOmoHistory(
        projection(
          [
            { id: "u1", role: "user" },
            { id: "a1", role: "assistant" },
          ],
          driver,
        ),
      ).visibleTurnItems;
      expect(rows[0]?.item).toMatchObject({
        id: TurnItemId.make(`omo-history:${providerThreadId}:u1`),
        threadId: v2Projection.thread.id,
        providerThreadId,
        nativeItemRef: {
          driver,
          nativeId: "u1",
          fingerprint: "omo-session-entry",
          strength: "strong",
        },
        messageId: MessageId.make(`omo-history:${providerThreadId}:u1`),
        text: "u1",
        type: "user_message",
      });
      expect(rows[1]?.item).toMatchObject({
        id: TurnItemId.make(`omo-history:${providerThreadId}:a1`),
        threadId: v2Projection.thread.id,
        providerThreadId,
        nativeItemRef: {
          driver,
          nativeId: "a1",
          fingerprint: "omo-session-entry",
          strength: "strong",
        },
        messageId: MessageId.make(`omo-history:${providerThreadId}:a1`),
        text: "a1",
        type: "assistant_message",
      });
    },
  );

  it("leaves a branch that ends on a user prompt unanchored", () => {
    const rows = projectOmoHistory(
      projection([
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
        { id: "u2", role: "user" },
      ]),
    ).visibleTurnItems;
    expect(rows.map((entry) => [entry.visibility, entry.item.runId])).toEqual([
      ["synthetic", null],
      ["synthetic", null],
      ["synthetic", null],
      ["local", RunId.make("run-3")],
    ]);
  });
});
