import type { KnowledgeEntry } from "@t3tools/contracts";
import { EllipsisIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { taskOwner, TaskMeta } from "./TaskMeta";
import type { KnowledgeActions } from "./useKnowledgeActions";
import type { TaskDelivery } from "./useTaskDelivery";
import { QueueIcon } from "./WorkQueue";

export function DeliveryRow({
  todo,
  delivery,
  blockers,
  section,
  actions,
  busy,
  show,
  dispatch,
  run,
}: {
  readonly todo: KnowledgeEntry;
  readonly delivery: TaskDelivery;
  readonly blockers: readonly string[];
  readonly section: KnowledgeSectionProps;
  readonly actions: KnowledgeActions;
  readonly busy: boolean;
  readonly show: () => void;
  readonly dispatch: () => void;
  readonly run: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const { t, language } = useTranslation();
  const { data, canWrite, taskId, mutate } = section;
  const title = data.taskTitles?.[todo.id] ?? todo.title;
  const selected = taskId === todo.id;
  const archived = Boolean(todo.task?.archivedAt);
  const canDraft = !todo.done && !archived && !blockers.length;
  const manual = !todo.task?.acceptance && (delivery.phase === "saved" || todo.done);
  const next =
    delivery.phase === "dependency"
      ? t("Blocked by {todos}", { todos: blockers.join(", ") })
      : delivery.next;
  const draft = (where: "current" | "new" | "worktree") =>
    void run(() => actions.launch(todo, where));
  return (
    <li
      className={cn(
        "flex min-w-0 items-center rounded-lg hover:bg-accent/60",
        selected && "bg-accent",
      )}
    >
      <button
        type="button"
        aria-label={title}
        aria-current={selected ? "true" : undefined}
        onClick={show}
        className="flex min-w-0 flex-1 cursor-pointer gap-2.5 rounded-lg px-3 py-3 text-start focus-visible:outline-ring"
      >
        <QueueIcon status={delivery.status} />
        <span className="grid min-w-0 gap-1">
          <span className="line-clamp-2 text-base font-medium wrap-anywhere sm:text-sm">
            {title}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground sm:text-xs">
            <span
              className={cn(
                (delivery.status === "actionRequired" ||
                  delivery.status === "review" ||
                  delivery.phase === "unavailable") &&
                  "font-medium text-warning-foreground",
              )}
            >
              {delivery.label}
            </span>
            <TaskMeta owner={taskOwner(data, todo)} count={todo.task?.attachments?.length} />
            {todo.priority !== "normal" && (
              <span>{todo.priority === "high" ? t("High") : t("Low")}</span>
            )}
          </span>
          {next && (
            <span className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground sm:text-xs">
              {next}
            </span>
          )}
        </span>
      </button>
      {canWrite && (
        <>
          {!selected && delivery.status === "ready" && !delivery.issue && (
            <Button size="sm-touch" variant="outline" disabled={busy} onClick={dispatch}>
              {todo.threadId ? t("Continue task") : t("Start task")}
            </Button>
          )}
          <Menu>
            <MenuTrigger
              render={<Button size="icon-xl" variant="ghost-muted" />}
              aria-label={t("Task actions: {title}", { title })}
              disabled={busy}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" width="compact">
              <MenuItem density="touch" onClick={show}>
                {t("Task details")}
              </MenuItem>
              {!archived && manual && (
                <MenuItem
                  density="touch"
                  onClick={() =>
                    void run(() =>
                      mutate(
                        {
                          type: "update",
                          id: todo.id,
                          fields: { kind: "todo", title: todo.title, done: !todo.done },
                        },
                        data.revision,
                      ),
                    )
                  }
                >
                  {todo.done
                    ? language === "zh"
                      ? "重新打开"
                      : "Reopen"
                    : language === "zh"
                      ? "标记完成"
                      : "Mark complete"}
                </MenuItem>
              )}
              {canDraft && (
                <>
                  <MenuSeparator />
                  {(section.threadId || section.draftId) && (
                    <MenuItem density="touch" onClick={() => draft("current")}>
                      {t("Add to current draft")}
                    </MenuItem>
                  )}
                  <MenuItem density="touch" onClick={() => draft("new")}>
                    {t("Draft in a new thread")}
                  </MenuItem>
                  {actions.canWorktree && (
                    <MenuItem density="touch" onClick={() => draft("worktree")}>
                      {t("Draft in a new worktree")}
                    </MenuItem>
                  )}
                </>
              )}
              {todo.planId && (
                <MenuItem
                  density="touch"
                  onClick={() => todo.planId && section.openEntry(todo.planId)}
                >
                  {t("Plan")}
                </MenuItem>
              )}
              {todo.threadId && (
                <MenuItem
                  density="touch"
                  onClick={() => todo.threadId && actions.openThread(todo.threadId)}
                >
                  {t("Linked thread")}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem
                density="touch"
                onClick={() =>
                  void run(() =>
                    mutate(
                      {
                        type: "task",
                        id: todo.id,
                        action: "archive",
                        archived: !archived,
                      },
                      data.revision,
                    ),
                  )
                }
              >
                {archived ? t("Unarchive") : t("Archive")}
              </MenuItem>
              <MenuItem density="touch" variant="destructive" onClick={() => section.remove(todo)}>
                {t("Delete")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      )}
    </li>
  );
}
