import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadsThatWentIdle } from "./idleThreadPages.ts";

const now = "2026-06-01T01:00:00.000Z";
const environmentId = EnvironmentId.make("environment-1");

function thread(id: string, working: boolean, run = "run-1") {
  const runId = RunId.make(run);
  return {
    id: ThreadId.make(id),
    environmentId,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    settledOverride: null,
    snoozedUntil: null,
    latestRun: {
      runId,
      status: working ? ("running" as const) : ("completed" as const),
      requestedAt: null,
      startedAt: null,
      completedAt: working ? null : now,
      assistantMessageId: null,
    },
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: runId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: now,
        }
      : null,
  };
}

describe("threadsThatWentIdle", () => {
  it("saves only observed completions, including runs missed during reconnect", () => {
    const first = threadsThatWentIdle(new Map(), [thread("a", true), thread("b", false)], now);
    expect(first.idle).toEqual([]);
    const rows = [thread("a", false), thread("b", false, "run-2"), thread("new", false)];
    const next = threadsThatWentIdle(first.seen, rows, now);
    expect(next.idle.map((ref) => ref.threadId)).toEqual(["a", "b"]);
    expect(threadsThatWentIdle(next.seen, rows, now).idle).toEqual([]);
  });

  it("excludes snoozed and settled rows and caps reconnect bursts at eight newest", () => {
    const rows = Array.from({ length: 12 }, (_, index) => thread(String(index), true));
    const first = threadsThatWentIdle(new Map(), rows, now);
    const finished = rows.map(({ id }, index) => {
      const row = thread(id, false);
      return {
        ...row,
        latestRun: { ...row.latestRun, completedAt: `2026-06-01T00:00:${10 + index}.000Z` },
        settledOverride: index === 11 ? ("settled" as const) : null,
        snoozedUntil: index === 10 ? "2026-06-02T00:00:00.000Z" : null,
      };
    });
    expect(threadsThatWentIdle(first.seen, finished, now).idle.map((ref) => ref.threadId)).toEqual([
      "9",
      "8",
      "7",
      "6",
      "5",
      "4",
      "3",
      "2",
    ]);
  });
});
