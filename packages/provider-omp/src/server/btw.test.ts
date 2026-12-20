import { describe, expect, it } from "vite-plus/test";

import { ompBtwEnrichedRecords, ompBtwRecordWithInject } from "./btw.ts";

const base = {
  id: "btw-1",
  leafId: "leaf-1",
  question: "Why?",
  answer: "Because",
  status: "complete",
  createdAt: 1,
  updatedAt: 2,
} as const;

describe("OMP BTW record mapping", () => {
  it("keeps a running follow-up and drops a stale inject from the original turn", () => {
    const record = {
      ...base,
      inject: "Old steering prompt",
      followUps: [
        {
          question: "And then?",
          answer: "",
          status: "running",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
    };

    const mapped = ompBtwRecordWithInject(record);
    expect(mapped).toMatchObject({
      followUps: [{ question: "And then?", answer: "", status: "running" }],
    });
    expect(mapped).not.toHaveProperty("inject");
  });

  it("derives inject from a completed follow-up while preserving follow-up status and answers", () => {
    const record = {
      ...base,
      inject: "Old steering prompt",
      followUps: [
        {
          question: "First follow-up",
          answer: "First answer",
          status: "complete",
          createdAt: 3,
          updatedAt: 4,
        },
        {
          question: "Second follow-up",
          answer: "Second answer <inject>Send the new one</inject>",
          status: "complete",
          createdAt: 5,
          updatedAt: 6,
        },
      ],
    };

    const [mapped] = ompBtwEnrichedRecords([record], true) as ReadonlyArray<
      Record<string, unknown>
    >;
    expect(mapped).toMatchObject({
      inject: "Send the new one",
      followUps: [
        { question: "First follow-up", answer: "First answer", status: "complete" },
        {
          question: "Second follow-up",
          answer: "Second answer <inject>Send the new one</inject>",
          status: "complete",
        },
      ],
    });
  });

  it("does not add inject for a cancelled or error latest follow-up", () => {
    for (const status of ["cancelled", "error"] as const) {
      const record = {
        ...base,
        inject: "Stale",
        followUps: [
          {
            question: "Follow-up",
            answer: "<inject>Should not send</inject>",
            status,
            createdAt: 3,
            updatedAt: 4,
          },
        ],
      };
      expect(ompBtwRecordWithInject(record)).not.toHaveProperty("inject");
      expect(ompBtwEnrichedRecords([record], false)).toEqual([record]);
    }
  });
});
