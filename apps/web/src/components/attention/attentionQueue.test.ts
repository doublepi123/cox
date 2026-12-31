import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "~/test-fixtures";
import { attentionQueue, nextAttentionKey, threadAttentionLabel } from "./attentionQueue";

it("distinguishes a runtime failure or automatic limit from an outstanding request", () => {
  const thread = makeThreadFixture();
  const runtime = {
    status: "failed" as const,
    activeRunId: null,
    providerInstanceId: thread.providerInstanceId,
    providerName: "Codex",
    lastError: "Stopped",
    updatedAt: thread.updatedAt,
  };
  const failed = { ...thread, runtime };
  const limited = { ...thread, runtime: { ...runtime, lastErrorClass: "usage_limit" as const } };
  expect(threadAttentionLabel(failed)).toBeNull();
  expect(threadAttentionLabel(limited)).toBeNull();
  expect(threadAttentionLabel({ ...failed, hasPendingApprovals: true })).toBe("Awaiting approval");
  expect(threadAttentionLabel({ ...limited, hasPendingUserInput: true })).toBe("Question");
  expect(threadAttentionLabel({ ...thread, hasActionableProposedPlan: true })).toBe(
    "Review required",
  );
});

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

it("puts blocking questions and approvals before older reviews without losing separate decisions", () => {
  const review = { kind: "review", projectId: "one", at: "2026-12-01", key: "a" };
  const approval = { kind: "thread", projectId: "two", at: "2026-12-03", key: "b" };
  const question = { kind: "workflow", projectId: "one", at: "2026-12-02", key: "c" };
  const rows = [review, approval, question, approval];
  expect(attentionQueue(rows, "")).toEqual([question, approval, review]);
  expect(attentionQueue(rows, "one")).toEqual([question, review]);
});
