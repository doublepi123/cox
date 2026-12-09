import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import {
  archivedOmoBranchId,
  matchesOmoHistoryLeaf,
  projectOmoHistory,
  readOmoHistoryEntry,
} from "./omoHistory.ts";
import { readOmoHistoryAfterMutation } from "./omoHistoryReader.ts";

describe("OMO session history projection", () => {
  it("keeps exact leaves and projects only the active visible ancestry", () => {
    const message = (id: string, parentId: string | null, role: string, text: string) => ({
      id,
      parentId,
      type: "message",
      message: { role, content: [{ type: "text", text }] },
    });
    const entries = [
      message("prompt", null, "user", "Prompt"),
      message("old", "prompt", "assistant", "Old"),
      { id: "old-head", parentId: "old", type: "custom" },
      message("edit", "prompt", "assistant", "Edited"),
      {
        id: "continue",
        parentId: "edit",
        type: "custom_message",
        customType: "continue-from-leaf",
        content: "Hidden",
        display: false,
      },
      message("final", "continue", "assistant", "Final"),
    ].map((entry) => readOmoHistoryEntry(entry)!);
    expect(projectOmoHistory(entries, "edit")).toEqual({
      messages: [
        { id: "prompt", role: "user", text: "Prompt" },
        { id: "edit", role: "assistant", text: "Edited" },
      ],
      branches: [
        { entryId: "edit", label: "Edited" },
        { entryId: "old-head", label: "Old" },
        { entryId: "final", label: "Final" },
      ],
      canContinue: true,
    });
    expect(projectOmoHistory(entries, "final")?.messages.map((message) => message.id)).toEqual([
      "prompt",
      "edit",
      "final",
    ]);
    expect(projectOmoHistory(entries, "missing")).toBeNull();
  });

  it("reads a consistent tree snapshot when entry history has a missing leaf", async () => {
    const stale = readOmoHistoryEntry({
      id: "stale-entry",
      parentId: null,
      type: "message",
      message: { role: "user", content: "Stale" },
    });
    if (stale === null) throw new Error("Expected a valid stale entry");
    const result = await Effect.runPromise(
      readOmoHistoryAfterMutation(
        () => Effect.succeed({ entries: [stale], leafId: "not-written-yet" }),
        () =>
          Effect.succeed({
            leafId: "answer",
            tree: [
              {
                entry: {
                  id: "question",
                  parentId: null,
                  type: "message",
                  message: { role: "user", content: "Question" },
                },
                children: [
                  {
                    entry: {
                      id: "answer",
                      parentId: "question",
                      type: "message",
                      message: { role: "assistant", content: "Answer" },
                    },
                    children: [],
                  },
                ],
              },
            ],
          }),
      ),
    );
    expect(result).toMatchObject({
      leafId: "answer",
      projection: {
        messages: [
          { id: "question", role: "user", text: "Question" },
          { id: "answer", role: "assistant", text: "Answer" },
        ],
      },
    });
  });

  it("accepts a changed native leaf id only while its visible history stays the same", () => {
    const user = { id: "user", role: "user" as const, text: "Question" };
    const assistant = { id: "assistant", role: "assistant" as const, text: "Answer" };
    const previous = { leafId: "native-leaf-before", messages: [user, assistant] };
    const current = { leafId: "native-leaf-after", messages: [user, assistant] };

    expect(
      matchesOmoHistoryLeaf({
        expectedLeafId: previous.leafId,
        current,
        previous,
      }),
    ).toBe(true);
    expect(
      matchesOmoHistoryLeaf({
        expectedLeafId: "another-leaf",
        current,
        previous,
      }),
    ).toBe(false);
    expect(
      matchesOmoHistoryLeaf({
        expectedLeafId: previous.leafId,
        current: {
          ...current,
          messages: [user, { ...assistant, text: "Changed answer" }],
        },
        previous,
      }),
    ).toBe(false);
    expect(
      matchesOmoHistoryLeaf({
        expectedLeafId: null,
        current: { leafId: "new-leaf", messages: [] },
        previous: { leafId: null, messages: [] },
      }),
    ).toBe(false);
  });

  it("scopes archived branch identifiers to the thread and to the native file", async () => {
    const id = await archivedOmoBranchId("thread", "/internal/source.jsonl", "entry");
    expect(id).toMatch(/^archive-[0-9a-f]{64}$/);
    expect(await archivedOmoBranchId("thread", "/internal/source.jsonl", "entry")).toBe(id);
    expect(await archivedOmoBranchId("other", "/internal/source.jsonl", "entry")).not.toBe(id);
    expect(await archivedOmoBranchId("thread", "/internal/fork.jsonl", "entry")).not.toBe(id);
  });
});
