import { describe, expect, it } from "@effect/vitest";
import { type KnowledgeEntry, ThreadId } from "@t3tools/contracts";
import { knowledgePins } from "./projectKnowledge.ts";

const threadId = ThreadId.make("current");
const otherThreadId = ThreadId.make("other");
const note: KnowledgeEntry = {
  id: "c780dab2-5e40-4cc9-b442-60f324544e46",
  kind: "note",
  title: "Current context",
  body: "Private detail",
  category: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  author: "user",
  source: null,
  planId: null,
  dependsOn: [],
  priority: "normal",
  done: false,
  threadId: null,
  personal: false,
  shared: false,
  comments: [],
};

describe("knowledgePins", () => {
  it("only exposes titles pinned to this thread, not execution links or removed entries", () => {
    const linked = {
      ...note,
      id: "321db514-37d2-474f-a837-0994b99c3ab5",
      threadId,
      title: "Other context",
    };
    const pins = knowledgePins(
      {
        revision: "r1",
        memoryEnabled: false,
        repositoryEnabled: false,
        toolsEnabled: true,
        entries: [linked, note],
        pins: [
          { threadId: otherThreadId, entryId: linked.id },
          { threadId, entryId: note.id },
          { threadId, entryId: "d90ede3e-5375-4444-9be8-2eef6654be7b" },
        ],
      },
      threadId,
    );
    expect(pins).toEqual([{ id: note.id, title: note.title }]);
  });
});
