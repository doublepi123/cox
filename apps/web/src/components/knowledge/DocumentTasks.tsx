import type { KnowledgeEntry } from "@t3tools/contracts";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { openTasks } from "./taskViewEvents";

export function DocumentTasks({
  section,
  document,
  disabled,
  run,
}: {
  section: KnowledgeSectionProps;
  document: KnowledgeEntry;
  disabled: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { environmentId, projectId, data, mutate, canWrite, openEntry, onClose } = section;
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [choice, setChoice] = useState("");
  const tasks = data.entries.filter((item) => item.kind === "todo");
  const plan = document.kind === "plan";
  const related = (item: KnowledgeEntry) =>
    plan ? item.planId === document.id : item.task?.documentIds?.includes(document.id);
  const linked = tasks.filter(related);
  const available = tasks.filter((item) => (plan ? !item.planId : !related(item)));
  const locked = new Set(tasks.flatMap((item) => item.dependsOn));
  const candidate = available.find((item) => item.id === choice);
  const link = (task: KnowledgeEntry, attach: boolean) =>
    run(async () => {
      await mutate(
        plan
          ? {
              type: "update",
              id: task.id,
              fields: { kind: "todo", title: task.title, planId: attach ? document.id : null },
            }
          : {
              type: "task",
              id: task.id,
              action: "document",
              documentId: document.id,
              linked: attach,
            },
        data.revision,
      );
      setChoice("");
    });
  const create = () =>
    run(async () => {
      await mutate(
        {
          type: "create",
          fields: { kind: "todo", title: title.trim(), planId: document.id },
        },
        data.revision,
      );
      setTitle("");
      setAdding(false);
    });
  if (!plan && !linked.length && (!canWrite || !available.length)) return null;
  return (
    <section className="grid gap-2 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">{t("Linked tasks")}</h4>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t("{done} of {total} completed", {
            done: linked.filter((task) => task.done).length,
            total: linked.length,
          })}
        </span>
        {plan && (
          <div className="ms-auto">
            <Button
              variant="link"
              size="sm-touch"
              onClick={() => {
                onClose();
                openTasks({ environmentId, projectId, planId: document.id });
              }}
            >
              {t("View plan tasks")}
            </Button>
          </div>
        )}
      </div>
      {linked.map((task) => (
        <div key={task.id} className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            className="min-h-9 min-w-0 flex-1 cursor-pointer text-start wrap-anywhere hover:underline max-sm:min-h-11"
            onClick={() => openEntry(task.id)}
          >
            {task.title}
          </button>
          <span className="text-xs text-muted-foreground">
            {task.done
              ? t("Completed")
              : task.task?.submittedAt
                ? t("Awaiting acceptance")
                : t("Unfinished")}
          </span>
          {canWrite && (
            <Button
              variant="ghost-muted"
              size="sm-touch"
              disabled={disabled || (plan && (locked.has(task.id) || task.dependsOn.length > 0))}
              aria-label={t("Unlink {title}", { title: task.title })}
              onClick={() => void link(task, false)}
            >
              {t("Unlink")}
            </Button>
          )}
        </div>
      ))}
      {canWrite && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {available.length > 0 && (
              <div className="flex min-w-0 flex-1 basis-52 items-center gap-1">
                <select
                  aria-label={t("Link existing task")}
                  value={candidate?.id ?? ""}
                  disabled={disabled}
                  className="min-h-9 min-w-0 flex-1 truncate rounded-md border bg-background px-2 max-sm:min-h-11"
                  onChange={(e) => setChoice(e.target.value)}
                >
                  <option value="">{t("Link existing task")}</option>
                  {available.map((task) => (
                    <option key={task.id} value={task.id}>
                      {task.title}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  size="sm-touch"
                  disabled={disabled || !candidate}
                  onClick={() => candidate && void link(candidate, true)}
                >
                  {t("Link selected")}
                </Button>
              </div>
            )}
            {plan && !adding && (
              <Button
                size="sm-touch"
                variant="outline"
                disabled={disabled}
                onClick={() => setAdding(true)}
              >
                {t("Create linked task")}
              </Button>
            )}
          </div>
          {plan && adding && (
            <form
              className="flex min-w-0 flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim() && !disabled) void create();
              }}
            >
              <div className="min-w-0 flex-1 basis-36">
                <Input
                  autoFocus
                  aria-label={t("Task title")}
                  placeholder={t("Task title")}
                  maxLength={240}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={disabled}
                />
              </div>
              <Button
                size="sm-touch"
                variant="ghost"
                type="button"
                onClick={() => setAdding(false)}
              >
                {t("Cancel")}
              </Button>
              <Button size="sm-touch" type="submit" disabled={!title.trim() || disabled}>
                {t("Save only")}
              </Button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
