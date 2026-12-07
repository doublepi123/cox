import {
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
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

const projection = (
  messages: ReadonlyArray<{ readonly id: string; readonly role: "user" | "assistant" }>,
): OrchestrationV2ThreadProjection => ({
  ...v2Projection,
  runs: [run(1), run(2), run(3)] as unknown as OrchestrationV2ThreadProjection["runs"],
  providerThreads: [
    {
      id: providerThreadId,
      driver: ProviderDriverKind.make("omo"),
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
  it("anchors the selected branch to the last covered run so later runs rewind to its checkpoint", () => {
    const rows = projectOmoHistory(
      projection([
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
      ]),
    ).visibleTurnItems;
    expect(rows.map((entry) => [entry.visibility, entry.item.runId])).toEqual([
      ["synthetic", null],
      ["synthetic", RunId.make("run-2")],
      ["local", RunId.make("run-3")],
    ]);
  });

  it("leaves a branch that ends on a user prompt unanchored", () => {
    const rows = projectOmoHistory(
      projection([
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
        { id: "u2", role: "user" },
      ]),
    ).visibleTurnItems;
    expect(rows.slice(0, 3).map((entry) => entry.item.runId)).toEqual([null, null, null]);
  });
});
