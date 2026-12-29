import type { KnowledgeEntry } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  boardReorderIds,
  todoBoardColumn,
  todoBoardColumns,
  todoBoardCounts,
  todoBoardMobileMatches,
  todoBoardThreadState,
  type TodoBoardThreadStatus,
} from "./todoBoard.logic";

const timestamp = "2026-01-01T00:00:00.000Z";

function todo(id: string, changes: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  return {
    id,
    kind: "todo",
    title: id,
    body: "",
    category: "",
    createdAt: timestamp,
    updatedAt: timestamp,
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
    ...changes,
  };
}

const idle: TodoBoardThreadStatus = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  pendingGuestMessageCount: 0,
  runtime: { status: "idle", activeRunId: null, activityStartedAt: null },
  blockedOnThreadWait: false,
  connectionPhase: undefined,
};

function shell(changes: Partial<TodoBoardThreadStatus> = {}): TodoBoardThreadStatus {
  return { ...idle, ...changes };
}

describe("todoBoardThreadState", () => {
  it("marks pending user decisions as needsYou", () => {
    expect(todoBoardThreadState(shell({ hasPendingUserInput: true }))).toBe("needsYou");
    expect(todoBoardThreadState(shell({ hasPendingApprovals: true }))).toBe("needsYou");
  });

  it("marks running and preparing threads as working", () => {
    expect(todoBoardThreadState(shell({ runtime: { status: "running", activeRunId: null } }))).toBe(
      "working",
    );
  });

  it("treats a missing or idle thread as idle, never running", () => {
    expect(todoBoardThreadState(null)).toBe("idle");
    expect(todoBoardThreadState(idle)).toBe("idle");
  });
});

describe("todoBoardColumn", () => {
  it("derives done only from the done flag", () => {
    expect(
      todoBoardColumn(todo("a", { done: true }), {
        blocked: [],
        thread: shell({ hasPendingApprovals: true }),
        hasExecutionThread: true,
      }),
    ).toBe("done");
  });

  it("keeps referenced-but-idle and unassigned todos in To do", () => {
    expect(
      todoBoardColumn(todo("a", { threadId: null }), {
        blocked: [],
        thread: null,
        hasExecutionThread: false,
      }),
    ).toBe("todo");
    expect(
      todoBoardColumn(todo("a"), {
        blocked: [],
        thread: idle,
        hasExecutionThread: true,
      }),
    ).toBe("todo");
  });

  it("never reports running while blocked or without an execution thread", () => {
    expect(
      todoBoardColumn(todo("a"), {
        blocked: ["design"],
        thread: shell({ runtime: { status: "running", activeRunId: null } }),
        hasExecutionThread: true,
      }),
    ).toBe("todo");
    expect(
      todoBoardColumn(todo("a"), {
        blocked: [],
        thread: shell({ runtime: { status: "running", activeRunId: null } }),
        hasExecutionThread: false,
      }),
    ).toBe("todo");
  });

  it("needs you outranks running", () => {
    expect(
      todoBoardColumn(todo("a"), {
        blocked: [],
        thread: shell({ hasPendingUserInput: true }),
        hasExecutionThread: true,
      }),
    ).toBe("needsYou");
  });
});

describe("todoBoardColumns", () => {
  it("groups todos by derived column in board order", () => {
    const entries = [
      todo("open"),
      todo("work"),
      todo("blocked", { dependsOn: ["open"] }),
      todo("wait"),
      todo("finished", { done: true }),
    ];
    const columns = todoBoardColumns(entries, {
      todos: entries,
      blockers: new Map([["blocked", ["open"]]]),
      threadStatus: (threadId) =>
        threadId === "t-wait"
          ? shell({
              hasPendingUserInput: true,
              runtime: { status: "running", activeRunId: null },
            })
          : threadId === "t-work"
            ? shell({ runtime: { status: "running", activeRunId: null } })
            : null,
      executionThreads: (item) =>
        item.id === "wait" ? ["t-wait"] : item.id === "work" ? ["t-work"] : [],
    });
    expect(Array.from(columns.keys())).toEqual(["todo", "running", "needsYou", "done"]);
    expect(columns.get("todo")!.map((item) => item.id)).toEqual(["open", "blocked"]);
    expect(columns.get("running")!.map((item) => item.id)).toEqual(["work"]);
    expect(columns.get("needsYou")!.map((item) => item.id)).toEqual(["wait"]);
    expect(columns.get("done")!.map((item) => item.id)).toEqual(["finished"]);
  });

  it("counts blocked todos separately from their To do column", () => {
    const entries = [
      todo("open"),
      todo("blocked", { dependsOn: ["open"] }),
      todo("done", { done: true }),
    ];
    const columns = todoBoardColumns(entries, {
      todos: entries,
      blockers: new Map([["blocked", ["open"]]]),
      threadStatus: () => null,
      executionThreads: () => [],
    });
    const counts = todoBoardCounts(columns, new Map([["blocked", ["open"]]]));
    expect(counts).toEqual({
      todo: 2,
      running: 0,
      needsYou: 0,
      done: 1,
      blocked: 1,
    });
  });
});

describe("todoBoardMobileMatches", () => {
  it("supports the compact list filters including blocked", () => {
    const item = todo("a");
    expect(todoBoardMobileMatches(item, "todo", ["x"], "all")).toBe(true);
    expect(todoBoardMobileMatches(item, "todo", ["x"], "blocked")).toBe(true);
    expect(todoBoardMobileMatches(item, "todo", [], "blocked")).toBe(false);
    expect(todoBoardMobileMatches(item, "todo", ["x"], "running")).toBe(false);
    expect(todoBoardMobileMatches(item, "running", [], "running")).toBe(true);
    expect(todoBoardMobileMatches(item, "done", ["x"], "blocked")).toBe(false);
  });
});

describe("boardReorderIds", () => {
  const entries = [todo("a"), todo("b"), todo("c"), todo("d")];

  it("reorders within one column without touching other todos", () => {
    expect(boardReorderIds(entries, ["a", "b"], ["a", "b"], "a", "b")).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);
  });

  it("reinserts a cross-column drop near the target and keeps the rest in place", () => {
    const merged = boardReorderIds(entries, ["a", "b"], ["c", "d"], "a", "c");
    expect(merged).toEqual(["b", "a", "c", "d"]);
    const afterFirst = [todo("b"), todo("a"), todo("c"), todo("d")];
    const mergedEnd = boardReorderIds(afterFirst, ["a"], ["c", "d"], "a", "d");
    expect(mergedEnd).toEqual(["b", "c", "a", "d"]);
  });

  it("returns the current order for invalid drops", () => {
    expect(boardReorderIds(entries, ["a", "b"], ["c"], "a", null)).toEqual(["a", "b", "c", "d"]);
    expect(boardReorderIds(entries, ["a", "b"], ["c"], "a", "a")).toEqual(["a", "b", "c", "d"]);
    expect(boardReorderIds(entries, ["a", "b"], ["c"], "zz", "c")).toEqual(["a", "b", "c", "d"]);
  });
});
