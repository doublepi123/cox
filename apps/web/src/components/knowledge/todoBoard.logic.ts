import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { WorkflowDeliveryPhase } from "@t3tools/client-runtime/workflows";
import type { KnowledgeEntry, ProjectTaskSummary } from "@t3tools/contracts";

export const todoBoardOrder = ["todo", "running", "needsYou", "done"] as const;
export type TodoBoardColumnId = (typeof todoBoardOrder)[number];

export type TodoBoardThreadStatus = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "blockedOnThreadWait"
  | "connectionPhase"
> & {
  readonly deliveryState?: WorkflowDeliveryPhase;
  runtime: Pick<
    NonNullable<EnvironmentThreadShell["runtime"]>,
    "status" | "activeRunId" | "activityStartedAt"
  > | null;
};

export type TodoBoardStatus = TodoBoardColumnId | "blocked";

export function taskActionLabel(statuses: readonly (TodoBoardThreadStatus | null)[]) {
  if (statuses.some((s) => s?.deliveryState === "handoff")) return "Awaiting review";
  if (statuses.some((s) => s?.deliveryState === "blocked")) return "Blocked";
  if (statuses.some((s) => s?.deliveryState === "paused")) return "Paused";
  return statuses.some((s) => s?.runtime?.status === "failed") ? "Failed" : "Needs you";
}

export function todoBoardThreadState(
  shell: TodoBoardThreadStatus | null,
): "needsYou" | "working" | "idle" {
  if (!shell) return "idle";
  if (
    shell.deliveryState === "handoff" ||
    shell.deliveryState === "blocked" ||
    shell.deliveryState === "paused" ||
    shell.deliveryState === "decision" ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest ||
    (shell.pendingGuestMessageCount ?? 0) > 0 ||
    shell.runtime?.status === "failed"
  )
    return "needsYou";
  if (
    (!shell.blockedOnThreadWait || shell.deliveryState) &&
    shell.runtime &&
    ["preparing", "queued", "starting", "running", "waiting"].includes(shell.runtime.status)
  )
    return "working";
  return "idle";
}

export function todoBoardColumn(
  todo: Pick<KnowledgeEntry | ProjectTaskSummary, "done" | "task">,
  input: {
    readonly blocked: string[];
    readonly thread: TodoBoardThreadStatus | null;
    readonly hasExecutionThread: boolean;
  },
): TodoBoardColumnId {
  if (todo.done) return "done";
  if (todo.task?.submittedAt) return "needsYou";
  const state = todoBoardThreadState(input.thread);
  if (state === "needsYou") return "needsYou";
  if (input.blocked.length > 0 || !input.hasExecutionThread || state === "idle") return "todo";
  return "running";
}

export interface TodoBoardInput {
  readonly deliveryColumn?: (id: string) => TodoBoardColumnId | undefined;
  readonly todos: readonly KnowledgeEntry[];
  readonly blockers: ReadonlyMap<string, string[]>;
  readonly threadStatus: (threadId: string) => TodoBoardThreadStatus | null;
  readonly executionThreads: (todo: KnowledgeEntry) => readonly string[];
}

export function todoBoardColumnOf(todo: KnowledgeEntry, input: TodoBoardInput): TodoBoardColumnId {
  const column = input.deliveryColumn?.(todo.id);
  if (column) return column;
  const threads = input.executionThreads(todo);
  return columnForTask(todo, threads.map(input.threadStatus), input.blockers.get(todo.id) ?? []);
}

export function columnForTask(
  todo: KnowledgeEntry | ProjectTaskSummary,
  statuses: readonly (TodoBoardThreadStatus | null)[],
  blocked: string[],
) {
  const thread =
    statuses.find((item) => todoBoardThreadState(item) === "needsYou") ??
    statuses.find((item) => todoBoardThreadState(item) === "working") ??
    null;
  return todoBoardColumn(todo, {
    blocked,
    thread,
    hasExecutionThread: statuses.length > 0,
  });
}

export function todoBoardColumns(
  todos: readonly KnowledgeEntry[],
  input: TodoBoardInput,
): ReadonlyMap<TodoBoardColumnId, KnowledgeEntry[]> {
  const columns = new Map<TodoBoardColumnId, KnowledgeEntry[]>([
    ["todo", []],
    ["running", []],
    ["needsYou", []],
    ["done", []],
  ]);
  for (const todo of todos) columns.get(todoBoardColumnOf(todo, input))!.push(todo);
  return columns;
}

function moveWithin(order: readonly string[], activeId: string, targetId: string): string[] {
  const from = order.indexOf(activeId);
  const to = order.indexOf(targetId);
  if (from < 0 || to < 0) return [...order];
  const ids = [...order];
  ids.splice(to, 0, ids.splice(from, 1)[0]!);
  return ids;
}

export function boardReorderIds(
  todos: readonly KnowledgeEntry[],
  sourceIds: readonly string[],
  targetIds: readonly string[],
  activeId: string,
  targetId: string | null,
): string[] {
  const fallback = todos.map((todo) => todo.id);
  if (!targetId || targetId === activeId) return fallback;
  if (!fallback.includes(activeId) || !fallback.includes(targetId)) return fallback;
  if (sourceIds.includes(targetId)) {
    const sourceSet = new Set(sourceIds);
    const merged = moveWithin(sourceIds, activeId, targetId);
    const queue = [...merged];
    return fallback.map((id) => (sourceSet.has(id) ? queue.shift()! : id));
  }
  if (!targetIds.includes(targetId)) return fallback;
  const order = [...fallback];
  order.splice(order.indexOf(activeId), 1);
  order.splice(order.indexOf(targetId), 0, activeId);
  return order;
}

export type TodoBoardMobileFilter = "all" | "todo" | "running" | "needsYou" | "done" | "blocked";

export const todoBoardMobileFilters: readonly TodoBoardMobileFilter[] = [
  "all",
  "todo",
  "running",
  "needsYou",
  "blocked",
  "done",
];

export function todoBoardMobileMatches(
  _todo: KnowledgeEntry,
  column: TodoBoardColumnId,
  blockers: readonly string[],
  filter: TodoBoardMobileFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "blocked") return column !== "done" && blockers.length > 0;
  return column === filter;
}

export function todoBoardCounts(
  columns: ReadonlyMap<TodoBoardColumnId, readonly KnowledgeEntry[]>,
  blocked: ReadonlyMap<string, string[]>,
): Record<TodoBoardColumnId | "blocked", number> {
  const counts = {
    todo: 0,
    running: 0,
    needsYou: 0,
    done: 0,
    blocked: 0,
  } as Record<TodoBoardColumnId | "blocked", number>;
  for (const [id, items] of columns) counts[id] = items.length;
  for (const todo of columns.get("todo") ?? []) {
    if ((blocked.get(todo.id) ?? []).length > 0) counts.blocked++;
  }
  return counts;
}
