import {
  closestCorners,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { KnowledgeEntry } from "@t3tools/contracts";
import { GripVerticalIcon, LockKeyholeIcon } from "lucide-react";
import { useMemo } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTaskScroll } from "./taskViewState";
import { TaskMeta, taskOwner } from "./TaskMeta";
import { ArchiveCompleted } from "./ArchiveCompleted";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import {
  boardReorderIds,
  taskActionLabel,
  todoBoardColumnOf,
  todoBoardColumns,
  todoBoardCounts,
  todoBoardMobileMatches,
  todoBoardMobileFilters,
  todoBoardOrder,
  type TodoBoardColumnId,
  type TodoBoardInput,
  type TodoBoardMobileFilter,
  type TodoBoardThreadStatus,
} from "./todoBoard.logic";
import type { KnowledgeActions } from "./useKnowledgeActions";
import type { TaskDelivery } from "./useTaskDelivery";
import { deliveryColumn } from "./WorkQueue";

export interface TodoBoardViewProps {
  readonly section: KnowledgeSectionProps;
  readonly actions: KnowledgeActions;
  readonly todos: readonly KnowledgeEntry[];
  readonly blockers: ReadonlyMap<string, string[]>;
  readonly executionThreads: (todo: KnowledgeEntry) => readonly string[];
  readonly threadStatus: (threadId: string) => TodoBoardThreadStatus | null;
  readonly busy: boolean;
  readonly run: (action: () => Promise<unknown>) => Promise<boolean>;
  readonly onOpenDetails: (todo: KnowledgeEntry) => void;
  readonly onDispatch: (todo: KnowledgeEntry) => void;
  readonly deliveries: ReadonlyMap<string, TaskDelivery>;
}

export function TodoBoardView(props: TodoBoardViewProps) {
  const mobile = useMediaQuery("max-md");
  if (mobile) return <TodoBoardList {...props} />;
  return <TodoBoardColumns {...props} />;
}

export function TodoBodyPreview({ todo }: { todo: KnowledgeEntry }) {
  const { title, body } = todo;
  if (!body || body === title) return null;
  const preview = body.startsWith(`${title}\n`) ? body.slice(title.length + 1).trimStart() : body;
  return <p className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">{preview}</p>;
}

function useBoardInput(props: TodoBoardViewProps): TodoBoardInput {
  const { todos, blockers, threadStatus, executionThreads, deliveries, section } = props;
  return useMemo(
    () => ({
      todos,
      blockers,
      threadStatus,
      executionThreads,
      deliveryColumn: (id: string) => {
        const delivery = section.taskTools && deliveries.get(id);
        return delivery ? deliveryColumn(delivery.status) : undefined;
      },
    }),
    [todos, blockers, threadStatus, executionThreads, section.taskTools, deliveries],
  );
}

function TodoCard({
  todo,
  blocked,
  column,
  props,
}: {
  todo: KnowledgeEntry;
  blocked: string[];
  column: TodoBoardColumnId;
  props: TodoBoardViewProps;
}) {
  const { t } = useTranslation();
  const { section, busy, run } = props;
  const isMobile = useMediaQuery("max-md");
  const { canWrite, mutate, data } = section;
  const title = data.taskTitles?.[todo.id] ?? todo.title;
  const statuses = props.executionThreads(todo).map(props.threadStatus);
  const delivery = section.taskTools ? props.deliveries.get(todo.id) : undefined;
  const inFlight = statuses.some((thread) => thread && thread.runtime?.status !== "failed");
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
    transform,
    transition,
  } = useSortable({ id: todo.id, disabled: !canWrite || busy });
  return (
    <li
      ref={setNodeRef}
      className={cn(
        "rounded-md border border-border/60 bg-card/60 p-2 text-sm",
        isDragging && "z-10 shadow-md",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <div className="flex items-start gap-1.5">
        {canWrite && !isMobile && (
          <Button
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            variant="ghost-muted"
            size="icon-sm"
            aria-label={t("Reorder {title}", { title })}
            disabled={busy}
          >
            <GripVerticalIcon />
          </Button>
        )}
        <div className="mt-1.5 flex shrink-0 pointer-coarse:mt-3">
          <Checkbox
            aria-label={title}
            checked={todo.done}
            disabled={
              !canWrite || busy || blocked.length > 0 || inFlight || Boolean(todo.task?.acceptance)
            }
            onCheckedChange={(done) => {
              void run(() =>
                mutate(
                  {
                    type: "update",
                    id: todo.id,
                    fields: { kind: "todo", title: todo.title, done },
                  },
                  data.revision,
                ),
              );
            }}
          />
        </div>
        <div className="min-w-0 flex-1 px-1.5">
          <button
            type="button"
            className={cn(
              "min-h-7 w-full rounded-sm text-left text-sm wrap-anywhere enabled:cursor-pointer focus-visible:outline-ring max-md:min-h-11",
              todo.done && "text-muted-foreground line-through",
            )}
            onClick={() => props.onOpenDetails(todo)}
          >
            {title}
          </button>
          {title === todo.title && <TodoBodyPreview todo={todo} />}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs wrap-anywhere text-muted-foreground">
            <TaskMeta owner={taskOwner(data, todo)} count={todo.task?.attachments?.length} />
            {todo.priority === "high" && (
              <span className="font-medium text-warning-foreground">{t("High")}</span>
            )}
            {todo.priority === "low" && <span>{t("Low")}</span>}
            {blocked.length > 0 && (
              <span className="text-warning-foreground">
                <LockKeyholeIcon className="mr-1 inline size-3" />
                {t("Blocked by {todos}", { todos: blocked.join(", ") })}
              </span>
            )}
            {delivery && <span>{delivery.label}</span>}
            {!delivery && column === "running" && <span>{t("In progress")}</span>}
            {!delivery && column === "needsYou" && (
              <span>
                {todo.task?.submittedAt ? t("Awaiting acceptance") : t(taskActionLabel(statuses))}
              </span>
            )}
          </div>
          {delivery?.next && !blocked.length && (
            <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">{delivery.next}</p>
          )}
          {canWrite &&
            (!delivery || (delivery.status === "ready" && !delivery.issue)) &&
            !todo.done &&
            !blocked.length &&
            !inFlight &&
            !todo.task?.submittedAt && (
              <div className="mt-1">
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={busy}
                  onClick={() => props.onDispatch(todo)}
                >
                  {todo.threadId ? t("Continue task") : t("Start task")}
                </Button>
              </div>
            )}
        </div>
      </div>
    </li>
  );
}

export function boardLabels(
  t: ReturnType<typeof useTranslation>["t"],
): Record<TodoBoardColumnId, string> {
  return {
    todo: t("To do"),
    running: t("In progress"),
    needsYou: t("Waiting on me"),
    done: t("Completed"),
  };
}

function TodoBoardColumns(props: TodoBoardViewProps) {
  const { t } = useTranslation();
  const { todos, blockers, run, section } = props;
  const input = useBoardInput(props);
  const columns = useMemo(() => todoBoardColumns(todos, input), [todos, input]);
  const labels = boardLabels(t);
  const title = (id: string | number) =>
    section.data.taskTitles?.[String(id)] ??
    todos.find((todo) => todo.id === String(id))?.title ??
    "";
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("Picked up {title}", { title: title(active.id) }),
    onDragOver: ({ over }) => (over ? t("Over {title}", { title: title(over.id) }) : undefined),
    onDragEnd: ({ active }) => t("Dropped {title}", { title: title(active.id) }),
    onDragCancel: () => t("Reorder canceled"),
  };
  const columnOf = (id: string) => {
    const todo = todos.find((item) => item.id === id);
    return todo ? todoBoardColumnOf(todo, input) : null;
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
      accessibility={{
        screenReaderInstructions: {
          draggable: t(
            "Press Space to pick up a task, use the arrow keys to move it, then Space to drop or Escape to cancel.",
          ),
        },
        announcements,
      }}
      onDragEnd={({ active, over }) => {
        if (!over) return;
        const targetId = String(over.id);
        const activeId = String(active.id);
        if (targetId === activeId) return;
        const source = columnOf(activeId);
        const target = columnOf(targetId);
        if (!source || !target) return;
        const sourceIds = (columns.get(source) ?? []).map((todo) => todo.id);
        const targetIds = (columns.get(target) ?? []).map((todo) => todo.id);
        const ids = boardReorderIds(todos, sourceIds, targetIds, activeId, targetId);
        void run(() => mutateReorder(section, ids));
      }}
    >
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-2 gap-2 overflow-y-auto pb-2 lg:grid-cols-4">
        {todoBoardOrder.map((id) => (
          <BoardColumn
            key={id}
            id={id}
            label={labels[id]}
            items={columns.get(id) ?? []}
            blockers={blockers}
            props={props}
          />
        ))}
      </div>
    </DndContext>
  );
}

function mutateReorder(section: KnowledgeSectionProps, ids: string[]) {
  const selected = new Set(ids);
  let i = 0;
  const all = section.data.entries
    .filter((entry) => entry.kind === "todo")
    .map((entry) => (selected.has(entry.id) ? ids[i++]! : entry.id));
  return section.mutate({ type: "reorder", ids: all }, section.data.revision);
}

function BoardColumn({
  id,
  label,
  items,
  blockers,
  props,
}: {
  id: TodoBoardColumnId;
  label: string;
  items: readonly KnowledgeEntry[];
  blockers: ReadonlyMap<string, string[]>;
  props: TodoBoardViewProps;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column-${id}` });
  const scroll = useTaskScroll(
    JSON.stringify([
      "column",
      props.section.environmentId,
      props.section.projectId,
      props.section.planId,
      id,
    ]),
  );
  const input = useBoardInput(props);
  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-1 rounded-md bg-muted/30 p-1.5",
        isOver && "bg-muted/60",
      )}
    >
      <h3 className="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums" aria-label={`${label}: ${items.length}`}>
          {items.length}
        </span>
      </h3>
      <SortableContext items={items.map((todo) => todo.id)} strategy={verticalListSortingStrategy}>
        <ul
          ref={scroll}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain"
        >
          {items.map((todo) => (
            <TodoCard
              key={todo.id}
              todo={todo}
              blocked={blockers.get(todo.id) ?? []}
              column={todoBoardColumnOf(todo, input)}
              props={props}
            />
          ))}
        </ul>
      </SortableContext>
    </section>
  );
}

const MobileFilter = Schema.Literals(todoBoardMobileFilters);

function TodoBoardList(props: TodoBoardViewProps) {
  const { t } = useTranslation();
  const scope = JSON.stringify([
    props.section.environmentId,
    props.section.projectId,
    props.section.planId,
  ]);
  const [filter, setFilter] = useLocalStorage(
    `cox.tasks.mobileFilter.${scope}`,
    "all",
    MobileFilter,
  );
  const scroll = useTaskScroll(`mobile.${scope}.${filter}`);
  const { todos, blockers } = props;
  const input = useBoardInput(props);
  const columns = useMemo(() => todoBoardColumns(todos, input), [todos, input]);
  const counts = useMemo(() => todoBoardCounts(columns, blockers), [columns, blockers]);
  const labels: Record<TodoBoardMobileFilter, string> = {
    all: t("All tasks"),
    ...boardLabels(t),
    blocked: t("Blocked"),
  };
  const visible = todos.filter((todo) =>
    todoBoardMobileMatches(
      todo,
      todoBoardColumnOf(todo, input),
      blockers.get(todo.id) ?? [],
      filter,
    ),
  );
  const completed = visible.filter((todo) => todo.done && !todo.task?.archivedAt);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 px-3 pb-2">
      <div role="group" className="grid grid-cols-3 gap-1" aria-label={t("Filter tasks")}>
        {todoBoardMobileFilters.map((id) => (
          <button
            type="button"
            key={id}
            onClick={() => setFilter(id)}
            aria-pressed={filter === id}
            className="flex min-h-11 min-w-0 items-center justify-center rounded-md text-xs aria-pressed:bg-muted"
          >
            <span className="truncate">{labels[id]}</span>
            <span className="ms-1 rounded bg-muted/70 px-1 text-[11px] font-normal text-muted-foreground tabular-nums">
              {id === "all" ? todos.length : counts[id]}
            </span>
          </button>
        ))}
      </div>
      {props.section.canWrite && props.section.taskTools && completed.length > 0 && (
        <div className="flex justify-end">
          <ArchiveCompleted
            count={completed.length}
            disabled={props.busy}
            archive={() =>
              props.run(() =>
                props.section.mutate(
                  { type: "archiveCompleted", ids: completed.map((todo) => todo.id) },
                  props.section.data.revision,
                ),
              )
            }
          />
        </div>
      )}
      <ul
        ref={scroll}
        className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto overscroll-contain"
        aria-label={t("Tasks")}
      >
        {visible.length === 0 ? (
          <li className="py-8 text-center text-sm text-muted-foreground">
            {filter === "all" ? t("No tasks yet") : t("No matching tasks")}
          </li>
        ) : (
          visible.map((todo) => (
            <TodoCard
              key={todo.id}
              todo={todo}
              blocked={blockers.get(todo.id) ?? []}
              column={todoBoardColumnOf(todo, input)}
              props={props}
            />
          ))
        )}
      </ul>
    </div>
  );
}
