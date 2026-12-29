import { expect, it } from "vite-plus/test";
import { attentionQueue, nextAttentionKey } from "./attentionQueue";

it("deduplicates a source but never merges independent approvals with the same title", () => {
  const a = { key: "a", at: "2026-01-01", projectId: "1", title: "Build" };
  const b = { ...a, key: "b", projectId: "2" };
  const c = { ...a, key: "c", at: "2026-01-02" };
  expect(attentionQueue([c, b, a, a], "")).toEqual([a, b, c]);
  expect(attentionQueue([c, b, a, a], "1")).toEqual([a, c]);
});

it("continues past resolved requests even when the active row left the live snapshot", () => {
  expect(nextAttentionKey(["a", "b", "c", "d"], "b", new Set(["a", "d"]))).toBe("d");
  expect(nextAttentionKey(["a", "b"], "b", new Set(["a"]))).toBe("a");
  expect(nextAttentionKey(["a"], "a", new Set())).toBeNull();
});
