import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { KnowledgeEntry } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  EllipsisIcon,
  FileTextIcon,
  GripVerticalIcon,
  KanbanIcon,
  ListIcon,
  LockKeyholeIcon,
  MessageSquareIcon,
  PlusIcon,
  SendIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { TodoBoardView, TodoBodyPreview } from "./TodoBoardView";
import { TodoTaskDetails } from "./TodoTaskDetails";
import { TaskDispatchDialog } from "./TaskDispatchDialog";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { executionKeys, type TaskActivityStatus, useTaskActivity } from "./useTaskActivity";
import { useTaskScroll } from "./taskViewState";
import { useTaskFiles } from "./useTaskFiles";
import { TaskMeta, taskOwner } from "./TaskMeta";
import { ArchiveCompleted } from "./ArchiveCompleted";
import { DeliveryRow } from "./DeliveryRow";
import { FirstTeam, QueueRecap, QueueTools, WorkQueue } from "./WorkQueue";
import { useTaskDelivery } from "./useTaskDelivery";
import { taskActionLabel } from "./todoBoard.logic";
import { type KnowledgeActions, useKnowledgeActions } from "./useKnowledgeActions";
import { copy } from "./TeamManagerData";
import {
  TaskAssignmentFilter,
  TaskStatusFilter,
  taskMatchesAssignment,
  taskMatchesStatus,
  taskMatchesTeam,
  taskStatus,
} from "./taskFilters";

const Draft = Schema.Struct({
  version: Schema.Number,
  title: Schema.String,
  body: Schema.String,
  priority: Schema.Literals(["normal", "high", "low"]),
  planId: Schema.NullOr(Schema.String),
  dependsOn: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});
const StoredDraft = Schema.NullOr(Draft);
const View = Schema.Literals(["list", "board"]);
const StoredView = Schema.NullOr(View);
type TodoDraft = Omit<typeof Draft.Type, "version">;
type RunAction = (action: () => Promise<unknown>) => Promise<boolean>;
type TodoFilter = TaskStatusFilter;

function Picker<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <Select<T>
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={label} fill>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className="truncate">{option.label}</span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function dependencyChoices(todos: readonly KnowledgeEntry[], planId: string | null, id?: string) {
  if (!planId) return [];
  const siblings = todos.filter((todo) => todo.planId === planId);
  if (!id) return siblings;
  const children = new Map<string, string[]>();
  for (const todo of siblings) {
    for (const parent of todo.dependsOn) {
      const list = children.get(parent);
      if (list) list.push(todo.id);
      else children.set(parent, [todo.id]);
    }
  }
  const excluded = new Set([id]);
  for (const parent of excluded) {
    for (const child of children.get(parent) ?? []) excluded.add(child);
  }
  return siblings.filter((todo) => !excluded.has(todo.id));
}

function reorderTodos(
  todos: readonly KnowledgeEntry[],
  visibleIds: string[],
  from: number,
  to: number,
) {
  const reordered = arrayMove(visibleIds, from, to);
  if (visibleIds.length === todos.length) return reordered;
  const ids: string[] = [];
  let index = 0;
  for (const { id } of todos) {
    if (id === visibleIds[index]) {
      ids.push(reordered[index]!);
      index++;
    } else {
      ids.push(id);
    }
  }
  return ids;
}

interface TodoContext {
  dispatch: (todo: KnowledgeEntry) => void;
  section: KnowledgeSectionProps;
  todos: readonly KnowledgeEntry[];
  plans: ReadonlyMap<string, KnowledgeEntry>;
  busy: boolean;
  run: RunAction;
}

function TodoEditor({ context, entry }: { context: TodoContext; entry?: KnowledgeEntry }) {
  const { t } = useTranslation();
  const { section, todos, plans, busy, run } = context;
  const files = useTaskFiles(section, busy, entry);
  const key = `cox.knowledge.todo.${JSON.stringify([section.environmentId, section.projectId, entry?.id ?? null])}`;
  const [stored, setStored] = useLocalStorage(key, null, StoredDraft);
  const draft: TodoDraft = stored ??
    entry ?? {
      title: "",
      body: "",
      priority: "normal",
      planId: section.planId ?? null,
      dependsOn: [],
      updatedAt: "",
    };
  const [expanded, setExpanded] = useState(
    Boolean(entry || draft.body || draft.planId || draft.priority !== "normal"),
  );
  const titleRef = useRef<HTMLInputElement>(null);
  const currentThread = useQuietThreadShells().find(
    (thread) =>
      thread.environmentId === section.environmentId &&
      thread.projectId === section.projectId &&
      thread.id === section.threadId &&
      !thread.archivedAt &&
      !thread.deletedAt,
  );
  const entryId = entry?.id;
  useEffect(() => {
    if (entryId) titleRef.current?.focus();
  }, [entryId]);
  const update = (change: Partial<TodoDraft>) => {
    const next = { ...draft, ...change, version: (stored?.version ?? 0) + 1 };
    writeLocalStorageValue(key, next, null, StoredDraft, {
      keepRejected: true,
    });
  };
  const cancel = () => {
    files.clear();
    setStored((latest) => (latest?.version === stored?.version ? null : latest));
    if (entry) section.select(null);
    else setExpanded(false);
  };
  const choices = useMemo(
    () => dependencyChoices(todos, draft.planId, entry?.id),
    [todos, draft.planId, entry?.id],
  );
  const dependencies = draft.dependsOn.length ? new Set(draft.dependsOn) : null;
  const stale = entry && draft.updatedAt !== entry.updatedAt;
  const title = draft.title.trim();
  const submit = async () => {
    if (!title || busy) return;
    const planId = draft.planId && plans.has(draft.planId) ? draft.planId : null;
    const fields = {
      kind: "todo" as const,
      title,
      body: draft.body,
      priority: draft.priority,
      planId,
      dependsOn: dependencies
        ? choices.filter((todo) => dependencies.has(todo.id)).map((todo) => todo.id)
        : [],
    };
    const saved = await run(() =>
      files.withUploads((attachments) => {
        const patch = files.changed ? { attachments } : {};
        return section.mutate(
          entry
            ? { type: "update", id: entry.id, fields, ...patch }
            : {
                type: "create",
                fields,
                ...(fields.body.trim() ? { manualTitle: true } : {}),
                ...patch,
              },
          section.data.revision,
        );
      }),
    );
    if (saved) {
      cancel();
      if (!entry) titleRef.current?.focus();
    }
  };
  return (
    <div
      {...files.dropProps}
      className={cn("min-w-0 space-y-2", files.dragging && "rounded-md ring-2 ring-primary")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229)
          return;
        if (event.defaultPrevented || (!entry && !expanded)) return;
        event.stopPropagation();
        event.preventDefault();
        if (!busy) {
          if (entry) cancel();
          else setExpanded(false);
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <Input
            ref={titleRef}
            aria-label={entry ? t("Edit task") : t("Add task")}
            placeholder={t("Add task")}
            maxLength={240}
            value={draft.title}
            readOnly={busy}
            onChange={(event) => update({ title: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              event.preventDefault();
              if (!stale) void submit();
            }}
          />
        </div>
        {files.picker}
        {!entry && (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-label={t("Task options")}
            onClick={() => setExpanded(!expanded)}
          >
            <SlidersHorizontalIcon />
          </Button>
        )}
        <Button size="sm" disabled={busy || !title} onClick={() => void submit()}>
          {stale ? t("Overwrite") : entry ? t("Save") : t("Add")}
        </Button>
      </div>
      {files.list}
      {!entry &&
        currentThread &&
        !title &&
        !expanded &&
        !todos.some((todo) => todo.threadId === currentThread.id) && (
          <Button
            size="sm-touch"
            variant="ghost-muted"
            disabled={busy}
            onClick={() =>
              void run(() =>
                section.mutate(
                  {
                    type: "create",
                    fields: {
                      kind: "todo",
                      title: currentThread.title.trim().slice(0, 240) || t("Current thread"),
                      threadId: currentThread.id,
                      ...(section.planId ? { planId: section.planId } : {}),
                    },
                  },
                  section.data.revision,
                ),
              )
            }
          >
            {t("Save current thread as task")}
          </Button>
        )}
      {stale && (
        <p role="alert" className="text-xs text-warning-foreground">
          {t("This task changed while you were editing. Cancel to see the latest version.")}
        </p>
      )}
      {expanded && (
        <>
          <Textarea
            size="sm"
            aria-label={t("Description")}
            placeholder={t("Description")}
            maxLength={128000}
            value={draft.body}
            readOnly={busy}
            onChange={(event) => update({ body: event.target.value })}
          />
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 text-xs text-muted-foreground">
            <div className="space-y-1">
              <span>{t("Priority")}</span>
              <Picker<KnowledgeEntry["priority"]>
                label={t("Priority")}
                value={draft.priority}
                options={[
                  { value: "high", label: t("High") },
                  { value: "normal", label: t("Normal") },
                  { value: "low", label: t("Low") },
                ]}
                disabled={busy}
                onChange={(priority) => update({ priority })}
              />
            </div>
            <div className="space-y-1">
              <span>{t("Plan")}</span>
              <Picker
                label={t("Plan")}
                value={draft.planId && plans.has(draft.planId) ? draft.planId : ""}
                options={[
                  { value: "", label: t("No plan") },
                  ...Array.from(plans.values(), (plan) => ({
                    value: plan.id,
                    label: plan.title,
                  })),
                ]}
                disabled={busy}
                onChange={(planId) => {
                  if (planId !== draft.planId) update({ planId: planId || null, dependsOn: [] });
                }}
              />
            </div>
          </div>
          {choices.length > 0 && (
            <fieldset className="min-w-0 text-sm">
              <legend className="mb-1 text-xs text-muted-foreground">{t("Depends on")}</legend>
              <div className="max-h-36 overflow-y-auto">
                {choices.map((todo) => (
                  <label key={todo.id} className="flex items-center gap-2 py-1 wrap-anywhere">
                    <Checkbox
                      aria-label={todo.title}
                      disabled={busy}
                      checked={dependencies?.has(todo.id) ?? false}
                      onCheckedChange={(checked) =>
                        update({
                          dependsOn: checked
                            ? [...draft.dependsOn, todo.id]
                            : draft.dependsOn.filter((id) => id !== todo.id),
                        })
                      }
                    />
                    {todo.title}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
              {entry ? t("Cancel") : t("Discard draft")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function TodoRow({
  todo,
  statuses,
  blockers,
  context,
  actions,
  onDetails,
  activityStatus,
  delivery,
}: {
  todo: KnowledgeEntry;
  statuses: readonly (TaskActivityStatus | null)[];
  activityStatus: ReturnType<typeof taskStatus>;
  delivery?: ReturnType<ReturnType<typeof useTaskDelivery>> | undefined;
  blockers: string[];
  context: TodoContext;
  actions: KnowledgeActions;
  onDetails: () => void;
}) {
  const { t } = useTranslation();
  const { section, plans, busy, run, todos } = context;
  const { canWrite, select, remove, openEntry, mutate, data } = section;
  const title = data.taskTitles?.[todo.id] ?? todo.title;
  const inFlight = statuses.some((status) => status && status.runtime?.status !== "failed");
  const selected = section.selectedId === todo.id;
  const editing = selected && canWrite && !section.taskId;
  const archived = Boolean(todo.task?.archivedAt);
  const blocked = !todo.done && blockers.length > 0;
  const ready =
    !archived &&
    !todo.done &&
    !blocked &&
    !inFlight &&
    !todo.task?.submittedAt &&
    (!delivery || (delivery.status === "ready" && !delivery.issue));
  const plan = todo.planId ? plans.get(todo.planId) : null;
  const linked = todo.threadId ?? plan?.threadId;
  const source = todo.source;
  const [menuOpen, setMenuOpen] = useState(false);
  const {
    node,
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    isDragging,
    transform,
    transition,
  } = useSortable({ id: todo.id, disabled: !canWrite || editing || busy });
  const send = (destination: "current" | "new" | "worktree") => {
    void run(() => actions.launch(todo, destination));
  };
  useEffect(() => {
    if (selected) node.current?.scrollIntoView({ block: "nearest" });
  }, [selected, node]);
  return (
    <li
      ref={setNodeRef}
      className={cn(
        "relative min-w-0 py-2",
        selected && "rounded-md bg-muted/50 px-2",
        isDragging && "z-10 rounded-md bg-popover shadow-md",
      )}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      onContextMenu={(event) => {
        if (!canWrite || editing || busy) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      {editing ? (
        <TodoEditor context={context} entry={todo} />
      ) : (
        <div className="flex items-start gap-1 max-sm:flex-wrap">
          {canWrite && (
            <div className="grid shrink-0 touch-none place-items-center pointer-coarse:size-11">
              <Button
                ref={setActivatorNodeRef}
                {...attributes}
                {...listeners}
                variant="ghost-muted"
                size="icon-sm"
                aria-label={t("Reorder {title}", { title })}
              >
                <span className="grid size-full cursor-grab place-items-center active:cursor-grabbing">
                  <GripVerticalIcon />
                </span>
              </Button>
            </div>
          )}
          <div className="mt-1.5 flex shrink-0 pointer-coarse:mt-3">
            <Checkbox
              aria-label={title}
              checked={todo.done}
              disabled={!canWrite || busy || blocked || inFlight || Boolean(todo.task?.acceptance)}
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
          <div className="min-w-0 flex-1 px-1.5 max-sm:basis-[calc(100%-5rem)]">
            <button
              type="button"
              disabled={busy}
              onClick={onDetails}
              className={cn(
                "min-h-7 w-full rounded-sm text-left text-sm font-medium wrap-anywhere enabled:cursor-pointer enabled:hover:underline focus-visible:outline-ring max-md:min-h-11",
                todo.done && "text-muted-foreground line-through",
              )}
            >
              {title}
            </button>
            {title === todo.title && <TodoBodyPreview todo={todo} />}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs wrap-anywhere text-muted-foreground">
              <TaskMeta owner={taskOwner(data, todo)} count={todo.task?.attachments?.length} />
              {todo.priority !== "normal" && (
                <span
                  className={cn(todo.priority === "high" && "font-medium text-warning-foreground")}
                >
                  {todo.priority === "high" ? t("High") : t("Low")}
                </span>
              )}
              {todo.category && <span>{todo.category}</span>}
              {todo.author === "agent" && <span>{t("Agent")}</span>}
              {archived ? (
                <span>{t("Archived")}</span>
              ) : blocked ? (
                <span className="text-warning-foreground">
                  <LockKeyholeIcon className="mr-1 inline size-3" />
                  {t("Blocked by {todos}", { todos: blockers.join(", ") })}
                </span>
              ) : delivery ? (
                <span>{[delivery.label, delivery.next].filter(Boolean).join(" · ")}</span>
              ) : activityStatus === "review" ? (
                <span>{t("Awaiting acceptance")}</span>
              ) : activityStatus === "running" ? (
                <span>{t("In progress")}</span>
              ) : activityStatus === "queued" ? (
                <span>{t("Queued")}</span>
              ) : activityStatus === "actionRequired" ? (
                <span>{t(taskActionLabel(statuses))}</span>
              ) : activityStatus === "ready" ? (
                <span>{t("Ready")}</span>
              ) : null}
              {plan && (
                <button
                  type="button"
                  className="max-w-full cursor-pointer text-left text-foreground hover:underline"
                  onClick={() => openEntry(plan.id)}
                >
                  <FileTextIcon className="mr-1 inline size-3" />
                  {plan.title}
                </button>
              )}
              {linked && (
                <button
                  type="button"
                  className="cursor-pointer hover:underline"
                  onClick={() => actions.openThread(linked)}
                >
                  <MessageSquareIcon className="mr-1 inline size-3" />
                  {t("Linked thread")}
                </button>
              )}
              {source && (
                <button
                  type="button"
                  className="cursor-pointer hover:underline"
                  onClick={() => actions.openThread(source.threadId, source.messageId)}
                >
                  {t("From chat")}
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 max-sm:w-full max-sm:justify-end">
            {canWrite && ready && (
              <div className="max-sm:me-auto">
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={busy}
                  onClick={() => context.dispatch(todo)}
                >
                  {todo.threadId ? t("Continue task") : t("Start task")}
                </Button>
              </div>
            )}
            <Button size="sm-touch" variant="ghost" onClick={onDetails}>
              {todo.task?.submittedAt ? t("Awaiting acceptance") : t("Task details")}
            </Button>
            {canWrite && (
              <>
                <Menu>
                  <div className="grid shrink-0 place-items-center pointer-coarse:size-11">
                    <MenuTrigger
                      render={<Button size="icon-sm" variant="ghost-muted" />}
                      aria-label={t("Draft from task: {title}", { title })}
                      disabled={busy || archived || blocked || todo.done}
                    >
                      <SendIcon />
                    </MenuTrigger>
                  </div>
                  <MenuPopup align="end">
                    {(section.threadId || section.draftId) && (
                      <MenuItem onClick={() => send("current")}>
                        {t("Add to current draft")}
                      </MenuItem>
                    )}
                    <MenuItem onClick={() => send("new")}>{t("Draft in a new thread")}</MenuItem>
                    {actions.canWorktree && (
                      <MenuItem onClick={() => send("worktree")}>
                        {t("Draft in a new worktree")}
                      </MenuItem>
                    )}
                  </MenuPopup>
                </Menu>
                <Menu open={menuOpen} onOpenChange={setMenuOpen}>
                  <div className="grid shrink-0 place-items-center pointer-coarse:size-11">
                    <MenuTrigger
                      render={<Button size="icon-sm" variant="ghost-muted" />}
                      aria-label={t("Task actions: {title}", { title })}
                      disabled={busy}
                    >
                      <EllipsisIcon />
                    </MenuTrigger>
                  </div>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => select(todo.id)}>{t("Edit")}</MenuItem>
                    <MenuItem
                      density="touch"
                      onClick={() =>
                        void run(() =>
                          mutate(
                            { type: "task", id: todo.id, action: "archive", archived: !archived },
                            data.revision,
                          ),
                        )
                      }
                    >
                      {archived ? t("Unarchive") : t("Archive")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem density="touch" variant="destructive" onClick={() => remove(todo)}>
                      {t("Delete")}
                    </MenuItem>
                    {todo.done && !archived && !section.taskTools && (
                      <MenuItem
                        variant="destructive"
                        onClick={() => {
                          for (const item of todos)
                            if (item.done && !item.task && !item.threadId && !item.source)
                              remove(item);
                        }}
                      >
                        {t("Clear completed")}
                      </MenuItem>
                    )}
                  </MenuPopup>
                </Menu>
              </>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export function KnowledgeTodos(section: KnowledgeSectionProps) {
  const actions = useKnowledgeActions(section);
  return <KnowledgeTodosView section={section} actions={actions} />;
}

export function KnowledgeTodosView({
  section,
  actions,
}: {
  section: KnowledgeSectionProps;
  actions: KnowledgeActions;
}) {
  const { t, language } = useTranslation();
  const say = (zh: string, en: string) => copy(language, zh, en);
  const scope = JSON.stringify([
    section.environmentId,
    section.projectId,
    section.planId,
    section.teamId,
  ]);
  const [filter, setFilter] = useLocalStorage(`cox.tasks.filter.${scope}`, "all", TaskStatusFilter);
  const [assignment, setAssignment] = useLocalStorage(
    `cox.tasks.assignment.${scope}`,
    "all",
    TaskAssignmentFilter,
  );
  const scroll = useTaskScroll(`${scope}.${filter}.${assignment}`);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const { data, query, canWrite, saving, mutate } = section;
  const { todos, plans, byId, blockers } = useMemo(() => {
    const todos = data.entries.filter((item) => item.kind === "todo");
    const plans = new Map<string, KnowledgeEntry>();
    for (const entry of data.entries) if (entry.kind === "plan") plans.set(entry.id, entry);
    const byId = new Map(todos.map((item) => [item.id, item]));
    const blockers = new Map<string, string[]>();
    for (const todo of todos) {
      if (!todo.dependsOn.length) continue;
      const waiting = [];
      for (const id of todo.dependsOn) {
        const parent = byId.get(id);
        if (!parent?.done || parent.planId !== todo.planId) waiting.push(parent?.title ?? id);
      }
      if (waiting.length) blockers.set(todo.id, waiting);
    }
    return { todos, plans, byId, blockers };
  }, [data.entries]);
  const planId = section.planId;
  const [storedView, setView] = useLocalStorage(
    `cox.knowledge.todoView.${JSON.stringify([section.environmentId, section.projectId])}`,
    null,
    StoredView,
  );
  const view = storedView ?? "list";
  const mobile = useMediaQuery("max-md");
  const archived = filter === "archived" && view === "list";
  const scoped = useMemo(
    () =>
      todos.filter(
        (item) =>
          Boolean(item.task?.archivedAt) === archived &&
          (!planId || item.planId === planId) &&
          taskMatchesTeam(item.task, section.teamId),
      ),
    [todos, planId, archived, section.teamId],
  );
  const shells = useTaskActivity(section.environmentId, section.projectId, scoped);
  const deliveryFor = useTaskDelivery(section.environmentId, section.projectId, data);
  const rows = scoped.map((todo) => {
    const statuses = executionKeys(todo).map((key) => shells.get(key) ?? null);
    const waiting = blockers.get(todo.id) ?? [];
    return { todo, statuses, waiting, delivery: deliveryFor(todo, statuses, waiting) };
  });
  const owners = Array.from(
    new Set(
      scoped
        .map((todo) => taskOwner(data, todo))
        .filter((owner): owner is string => Boolean(owner)),
    ),
  ).sort((a, b) => a.localeCompare(b));
  const completed = scoped.filter((item) => item.done).length;
  const appliedFilter = view === "list" && filter !== "archived" ? filter : "all";
  const term = query.trim().toLowerCase();
  const results = rows.filter(({ todo, statuses, waiting, delivery }) => {
    return (
      taskMatchesStatus(
        todo,
        archived ? "archived" : appliedFilter,
        statuses,
        waiting,
        delivery.status,
      ) &&
      taskMatchesAssignment(taskOwner(data, todo), assignment, todo.task?.ownerTeamId) &&
      (!term ||
        data.taskTitles?.[todo.id]?.toLowerCase().includes(term) ||
        todo.title.toLowerCase().includes(term) ||
        taskOwner(data, todo)?.toLowerCase().includes(term) ||
        todo.task?.attachments?.some((file) => file.name.toLowerCase().includes(term)) ||
        todo.body.toLowerCase().includes(term) ||
        todo.category.toLowerCase().includes(term))
    );
  });
  const visible = results.map((row) => row.todo);
  const clearable = visible.filter((todo) => todo.done && !todo.task?.archivedAt);
  const busy = pending || saving;
  const run: RunAction = async (action) => {
    if (!canWrite || busy) return false;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setPending(false);
      setError(cause instanceof Error ? cause.message : t("Could not update task."));
      return false;
    }
    setPending(false);
    return true;
  };
  const [dispatch, setDispatch] = useState<KnowledgeEntry | null | undefined>(undefined);
  const context = { section, todos, plans, busy, run, dispatch: setDispatch };
  const visibleIds = visible.map((todo) => todo.id);
  const title = (id: string | number) =>
    data.taskTitles?.[String(id)] ?? byId.get(String(id))?.title ?? "";
  const [detailTarget, setDetailTarget] = useState<string | null>(null);
  const [tab, setTab] = useState<{ id: string; index: number } | null>(null);
  const [quick, setQuick] = useState(false);
  const [sorting, setSorting] = useState(false);
  const workspace = Boolean(section.taskTools);
  const split = workspace && view === "list" && !sorting;
  const filtered = Boolean(planId || assignment !== "all" || (view === "list" && filter !== "all"));
  const target = section.showTask ? section.taskId : detailTarget;
  const detail = target ? byId.get(target) : undefined;
  const show = (id: string | undefined) => {
    if (id !== target && section.selectedId) section.select(null);
    setTab(null);
    if (section.showTask) section.showTask(id);
    else setDetailTarget(id ?? null);
  };
  const close = () => {
    section.select(null);
    show(undefined);
  };
  const filters = (
    <>
      {workspace && canWrite && (
        <>
          {(view === "list" || !mobile) && (
            <ArchiveCompleted
              count={clearable.length}
              disabled={busy}
              archive={() =>
                run(() =>
                  mutate(
                    { type: "archiveCompleted", ids: clearable.map((todo) => todo.id) },
                    data.revision,
                  ),
                )
              }
            />
          )}
          {!section.teamId && (
            <Button
              size="sm-touch"
              variant="ghost"
              aria-expanded={quick}
              onClick={() => setQuick(!quick)}
            >
              {t("Quick add")}
            </Button>
          )}
          {view === "list" && (
            <Button
              size="sm-touch"
              variant="ghost"
              aria-pressed={sorting}
              onClick={() => setSorting(!sorting)}
            >
              {say("手动排序", "Manual order")}
            </Button>
          )}
        </>
      )}
      {canWrite && (!workspace || quick) && (
        <div className="w-full">
          <TodoEditor context={context} />
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {section.showPlan && (plans.size > 0 || planId) && (
          <select
            aria-label={t("Filter by plan")}
            value={planId ?? ""}
            className="min-h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:min-h-11 max-sm:w-full sm:max-w-60"
            onChange={(e) => section.showPlan?.(e.target.value || undefined)}
          >
            <option value="">{t("All plans")}</option>
            {planId && !plans.has(planId) && (
              <option value={planId} disabled>
                {t("Plan unavailable")}
              </option>
            )}
            {Array.from(plans.values(), (plan) => (
              <option value={plan.id} key={plan.id}>
                {plan.title}
              </option>
            ))}
          </select>
        )}
        <div className="w-36 max-w-full">
          <Picker<TaskAssignmentFilter>
            label={t("Task owner")}
            value={assignment}
            options={[
              { value: "all", label: say("全部负责人", "All owners") },
              { value: "unassigned", label: t("Unassigned") },
              ...owners.map((owner) => ({
                value: `role:${owner}` as const,
                label: owner,
              })),
            ]}
            onChange={setAssignment}
          />
        </div>
        <div className="w-36 max-w-full">
          {view === "list" ? (
            <Picker<TodoFilter>
              label={t("Filter tasks")}
              value={filter}
              options={[
                { value: "all", label: t("All tasks") },
                { value: "queued", label: t("Queued") },
                { value: "running", label: t("In progress") },
                { value: "actionRequired", label: t("Needs you") },
                { value: "review", label: t("Awaiting acceptance") },
                { value: "ready", label: t("Ready") },
                { value: "blocked", label: t("Blocked") },
                { value: "completed", label: t("Completed") },
                { value: "archived", label: t("Archived") },
              ]}
              onChange={setFilter}
            />
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">
              {t("{done} of {total} completed", {
                done: completed,
                total: scoped.length,
              })}
            </span>
          )}
        </div>
        <div className="ms-auto flex items-center gap-2">
          <ToggleGroup
            size="touch"
            aria-label={t("Task view")}
            value={[view]}
            onValueChange={([value]) => {
              if (value === "board" || value === "list") setView(value);
            }}
          >
            <Toggle value="list">
              <ListIcon aria-hidden className="size-3.5" />
              <span className="sr-only">{t("List")}</span>
            </Toggle>
            <Toggle value="board">
              <KanbanIcon aria-hidden className="size-3.5" />
              <span className="sr-only">{t("Board")}</span>
            </Toggle>
          </ToggleGroup>
          {view === "list" && (
            <span className="text-xs text-muted-foreground tabular-nums max-sm:hidden">
              {t("{done} of {total} completed", {
                done: completed,
                total: scoped.length,
              })}
            </span>
          )}
        </div>
      </div>
    </>
  );
  const detailPane = detail ? (
    <TodoTaskDetails
      key={detail.id}
      section={section}
      todo={detail}
      actions={actions}
      tab={tab?.id === detail.id ? tab.index : workspace && !detail.task?.submittedAt ? 3 : 0}
      setTab={(index) => setTab({ id: detail.id, index })}
      onBack={close}
      editorError={error}
      editor={
        canWrite && section.selectedId === detail.id ? (
          <TodoEditor context={context} entry={detail} />
        ) : null
      }
    />
  ) : (
    <div className="m-auto grid justify-items-center gap-3 text-sm">
      <p role="status">{t("Task unavailable")}</p>
      <Button variant="outline" onClick={close}>
        {t("Back")}
      </Button>
    </div>
  );
  const detailTitle = detail ? title(detail.id) : t("Task unavailable");
  return (
    <div className="@container/work flex min-h-0 min-w-0 flex-1">
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col px-2 sm:px-4",
          !workspace && "gap-3 py-3",
          target &&
            split &&
            "hidden @[800px]/work:flex @[800px]/work:max-w-80 @[800px]/work:border-e @[800px]/work:px-2",
        )}
      >
        {workspace ? (
          <QueueTools
            search={section.taskTools}
            primary={
              canWrite &&
              !section.teamId && (
                <Button size="sm-touch" disabled={busy} onClick={() => setDispatch(null)}>
                  <PlusIcon aria-hidden />
                  {t("New task")}
                </Button>
              )
            }
            filtered={filtered}
            filters={filters}
            onClear={() => {
              setFilter("all");
              setAssignment("all");
              if (planId) section.showPlan?.(undefined);
            }}
          />
        ) : (
          <div className="max-h-[60%] shrink-0 space-y-2 overflow-y-auto">{filters}</div>
        )}
        {error && (
          <p role="alert" className="text-xs wrap-anywhere text-destructive">
            {error}
          </p>
        )}
        {target && !split && (
          <Sheet
            open
            onOpenChange={(open) => {
              if (!open) close();
            }}
          >
            <SheetPopup side="right" variant="right-panel" width="wide" showCloseButton={false}>
              <SheetHeader visuallyHidden>
                <SheetTitle>{detailTitle}</SheetTitle>
              </SheetHeader>
              {detailPane}
            </SheetPopup>
          </Sheet>
        )}
        {(dispatch !== undefined || (section.compose && canWrite)) && (
          <TaskDispatchDialog
            entry={dispatch ?? null}
            section={section}
            canWorktree={actions.canWorktree}
            close={() => {
              setDispatch(undefined);
              if (section.compose) section.onComposed?.();
              if (!dispatch) setFilter("all");
            }}
          />
        )}
        {view === "board" ? (
          <TodoBoardView
            onDispatch={setDispatch}
            section={section}
            actions={actions}
            todos={term || assignment !== "all" ? visible : scoped}
            blockers={blockers}
            executionThreads={executionKeys}
            threadStatus={(id) => shells.get(id) ?? null}
            busy={busy}
            deliveries={new Map(rows.map(({ todo, delivery }) => [todo.id, delivery]))}
            run={run}
            onOpenDetails={(todo) => show(todo.id)}
          />
        ) : (
          <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {split &&
            canWrite &&
            !todos.length &&
            !section.teamId &&
            !data.teams?.length &&
            !data.globalTeams?.length &&
            !term &&
            !filtered ? (
              <FirstTeam environmentId={section.environmentId} projectId={section.projectId} />
            ) : visible.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {term || filter !== "all" || assignment !== "all"
                  ? t("No matching tasks")
                  : t("No tasks yet")}
              </p>
            ) : split ? (
              <WorkQueue
                rows={results}
                expanded={Boolean(term || filtered || detail?.done)}
                recap={
                  !archived &&
                  !filtered &&
                  !term &&
                  !target && <QueueRecap key={scope} rows={rows} scope={scope} />
                }
                render={({ todo, delivery, waiting }) => (
                  <DeliveryRow
                    key={todo.id}
                    todo={todo}
                    delivery={delivery}
                    blockers={waiting}
                    section={section}
                    actions={actions}
                    busy={busy}
                    show={() => show(todo.id)}
                    dispatch={() => setDispatch(todo)}
                    run={run}
                  />
                )}
              />
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
                accessibility={{
                  screenReaderInstructions: {
                    draggable: t(
                      "Press Space to pick up a task, use the arrow keys to move it, then Space to drop or Escape to cancel.",
                    ),
                  },
                  announcements: {
                    onDragStart: ({ active }) =>
                      t("Picked up {title}", { title: title(active.id) }),
                    onDragOver: ({ over }) =>
                      over ? t("Over {title}", { title: title(over.id) }) : undefined,
                    onDragEnd: ({ active }) => t("Dropped {title}", { title: title(active.id) }),
                    onDragCancel: () => t("Reorder canceled"),
                  },
                }}
                onDragEnd={({ active, over }) => {
                  if (!over || active.id === over.id) return;
                  const from = visibleIds.indexOf(String(active.id));
                  const to = visibleIds.indexOf(String(over.id));
                  if (from < 0 || to < 0) return;
                  const ids = reorderTodos(todos, visibleIds, from, to);
                  void run(() => mutate({ type: "reorder", ids }, data.revision));
                }}
              >
                <SortableContext items={visibleIds} strategy={verticalListSortingStrategy}>
                  <ul className="divide-y divide-border/60" aria-label={t("Tasks")}>
                    {results.map(({ todo, statuses, delivery, waiting }) => {
                      return (
                        <TodoRow
                          statuses={statuses}
                          activityStatus={taskStatus(todo, statuses, waiting)}
                          delivery={workspace ? delivery : undefined}
                          onDetails={() => show(todo.id)}
                          key={todo.id}
                          todo={todo}
                          context={context}
                          blockers={waiting}
                          actions={actions}
                        />
                      );
                    })}
                  </ul>
                </SortableContext>
              </DndContext>
            )}
          </div>
        )}
      </div>
      {target && split && (
        <div
          role="dialog"
          aria-label={detailTitle}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              event.currentTarget.contains(event.target as Node)
            )
              close();
          }}
        >
          {detailPane}
        </div>
      )}
    </div>
  );
}
