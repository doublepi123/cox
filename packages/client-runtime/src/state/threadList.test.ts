import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { createMemoizedSectionThreadSorters, partitionThreadList } from "./threadList.ts";

function shell(id: string, snoozedUntil: string | null): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });
});

describe("createMemoizedSectionThreadSorters", () => {
  it("reuses the sorted arrays while the section holds the same threads", () => {
    const sorters = createMemoizedSectionThreadSorters<ReturnType<typeof shell>>();
    const threads = [shell("first", null), shell("second", null)];
    const firstPartition = partitionThreadList({
      threads,
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "pinned", thread }),
      sortSections: sorters,
    });
    const secondPartition = partitionThreadList({
      threads: [...threads],
      now: "2026-04-10T12:01:00.000Z",
      overrideThread: (thread) => ({ section: "pinned", thread }),
      sortSections: sorters,
    });
    expect(secondPartition.pinnedThreads).toBe(firstPartition.pinnedThreads);
  });
});
