import { describe, expect, it } from "vite-plus/test";
import { archivedOmoBranchId, projectOmoHistory, readOmoHistoryEntry } from "./omoHistory.ts";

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

  it("scopes archived branch identifiers to the thread and to the native file", async () => {
    const id = await archivedOmoBranchId("thread", "/internal/source.jsonl", "entry");
    expect(id).toMatch(/^archive-[0-9a-f]{64}$/);
    expect(await archivedOmoBranchId("thread", "/internal/source.jsonl", "entry")).toBe(id);
    expect(await archivedOmoBranchId("other", "/internal/source.jsonl", "entry")).not.toBe(id);
    expect(await archivedOmoBranchId("thread", "/internal/fork.jsonl", "entry")).not.toBe(id);
  });
});
