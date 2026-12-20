import type { OrchestrationV2NativeSideQuestionRecord } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isNativeSideQuestionTerminalPollError,
  nativeSideQuestionInject,
  nativeSideQuestionIsRunning,
  nativeSideQuestionLatestTurn,
  nativeSideQuestionPollDelay,
  nativeSideQuestionTurns,
} from "./nativeSideQuestions.logic";

function record(
  overrides: Partial<OrchestrationV2NativeSideQuestionRecord> = {},
): OrchestrationV2NativeSideQuestionRecord {
  return {
    id: "btw-1",
    leafId: "leaf-1",
    question: "Why?",
    answer: "Because",
    status: "complete",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe("native side question latest turn", () => {
  it("uses the last follow-up for status, answer, and the latest inject", () => {
    const withFollowUp = record({
      inject: "Latest steering prompt",
      followUps: [
        {
          question: "And then?",
          answer: "Then this",
          status: "complete",
          createdAt: 3,
          updatedAt: 4,
        },
      ],
    });

    expect(nativeSideQuestionLatestTurn(withFollowUp)).toMatchObject({
      question: "And then?",
      answer: "Then this",
      status: "complete",
    });
    expect(nativeSideQuestionIsRunning(withFollowUp)).toBe(false);
    expect(nativeSideQuestionInject(withFollowUp)).toBe("Latest steering prompt");
    expect(nativeSideQuestionTurns(withFollowUp)).toHaveLength(2);
  });

  it("treats a running follow-up as running even when the original record completed", () => {
    const runningFollowUp = record({
      followUps: [
        {
          question: "Still there?",
          answer: "",
          status: "running",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
    });

    expect(nativeSideQuestionIsRunning(runningFollowUp)).toBe(true);
    expect(nativeSideQuestionInject(runningFollowUp)).toBeUndefined();
  });

  it("exposes inject only for a completed latest turn", () => {
    expect(nativeSideQuestionInject(record({ inject: "Send this" }))).toBe("Send this");
    expect(
      nativeSideQuestionInject(record({ status: "cancelled", inject: "Stale" })),
    ).toBeUndefined();
  });
});

describe("native side question polling", () => {
  it("backs off from 500 ms to 5 s and stops after 5 consecutive failures", () => {
    expect([0, 1, 2, 3, 4, 5].map(nativeSideQuestionPollDelay)).toEqual([
      500,
      1_000,
      2_000,
      4_000,
      5_000,
      null,
    ]);
    expect(nativeSideQuestionPollDelay(9)).toBeNull();
  });

  it("treats a missing live session as terminal, not transient", () => {
    expect(
      isNativeSideQuestionTerminalPollError("This thread has no live session for a side question."),
    ).toBe(true);
    expect(isNativeSideQuestionTerminalPollError("The Oh My Pi session is not live.")).toBe(true);
    expect(isNativeSideQuestionTerminalPollError("Could not load side question history.")).toBe(
      false,
    );
  });
});
