import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { KanbanIcon, ListIcon, PlusIcon } from "lucide-react";
import { useContext, useMemo } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { boardLabels } from "./TodoBoardView";
import { columnForTask, todoBoardOrder } from "./todoBoard.logic";
import {
  projectTaskList,
  useKnowledgeReadPermission,
  useTaskWritePermission,
} from "./useProjectKnowledge";
import { executionKeys, useTaskActivity } from "./useTaskActivity";
import { TaskSearchTools } from "./TaskSearchTools";
import { TaskMeta } from "./TaskMeta";
import { useTaskScroll, useTaskText } from "./taskViewState";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly { readonly id: ProjectId; readonly title: string }[];
  readonly open: (project: ProjectId, task: string) => void;
  readonly create: (project: ProjectId) => void;
}

const Layout = Schema.Literals(["list", "board"]);
const Status = Schema.Literals(["all", ...todoBoardOrder, "blocked", "archived"]);
const isStatus = Schema.is(Status);

export function AllProjectTasks({ environmentId, projects, open, create }: Props) {
  const { t } = useTranslation();
  const registry = useContext(RegistryContext);
  const readable = useKnowledgeReadPermission(environmentId);
  const writable = useTaskWritePermission(environmentId);
  const key = `cox.tasks.all.${environmentId}`;
  const [query, setQuery] = useTaskText(key);
  const [view, setView] = useLocalStorage(`${key}.layout`, "list", Layout);
  const [filter, setFilter] = useLocalStorage(`${key}.status`, "all", Status);
  const requests = useMemo(
    () =>
      readable
        ? projects.map((project) => ({
            project,
            query: projectTaskList({ environmentId, input: { projectId: project.id } }),
          }))
        : [],
    [environmentId, projects, readable],
  );
  const results = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) =>
          requests.map((request) => ({ project: request.project, result: get(request.query) })),
        ),
      [requests],
    ),
  );
  const loading = results.some(({ result }) => result._tag === "Initial");
  const scroll = useTaskScroll(`${key}.${view}.${filter}`, !loading);
  const failures = results.filter(({ result }) => result._tag === "Failure");
  const tasks = useMemo(
    () =>
      results.flatMap(({ project, result }) =>
        result._tag === "Success" ? result.value.map((item) => ({ ...item, project })) : [],
      ),
    [results],
  );
  const activity = useTaskActivity(environmentId, null, tasks);
  const labels = {
    all: t("All tasks"),
    ...boardLabels(t),
    blocked: t("Blocked"),
    archived: t("Archived"),
  };
  const term = query.trim().toLowerCase();
  const rows = tasks.flatMap((task) => {
    if (Boolean(task.task.archivedAt) !== (filter === "archived")) return [];
    if (
      term &&
      ![task.title, task.project.title, task.plan, task.owner].some((s) =>
        s?.toLowerCase().includes(term),
      )
    )
      return [];
    const column = columnForTask(
      task,
      executionKeys(task).map((k) => activity.get(k) ?? null),
      task.blocked ? [task.id] : [],
    );
    if (filter === "blocked" && !task.blocked) return [];
    if (filter !== "all" && filter !== "archived" && filter !== "blocked" && filter !== column)
      return [];
    if (task.task.archivedAt) return [{ task, column, status: labels.archived }];
    const status = task.blocked
      ? labels.blocked
      : task.task.submittedAt
        ? t("Awaiting acceptance")
        : labels[column];
    return [{ task, column, status }];
  });
  if (!readable)
    return (
      <p role="alert" className="m-auto text-sm">
        {t("You cannot view tasks in this project.")}
      </p>
    );
  const list = (items: typeof rows) => (
    <ul
      ref={view === "list" ? scroll : undefined}
      className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto overscroll-contain"
    >
      {items.map(({ task, status }) => (
        <li key={JSON.stringify([task.project.id, task.id])}>
          <button
            type="button"
            className="grid min-h-11 w-full cursor-pointer gap-1 rounded-md p-3 text-start text-sm hover:bg-accent focus-visible:outline-ring"
            onClick={() => open(task.project.id, task.id)}
          >
            <span
              className={cn(
                "font-medium wrap-anywhere",
                task.done && "text-muted-foreground line-through",
              )}
            >
              {task.title}
            </span>
            <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="max-w-full truncate">{task.project.title}</span>
              <span>{status}</span>
              <TaskMeta owner={task.owner} count={task.attachmentCount} />
              {task.priority !== "normal" && (
                <span>{task.priority === "high" ? t("High") : t("Low")}</span>
              )}
              {task.plan && <span className="max-w-full truncate">{task.plan}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-3 py-3 sm:px-5 sm:py-4">
      <div className="flex flex-wrap items-center gap-2">
        <TaskSearchTools
          query={query}
          setQuery={setQuery}
          loading={results.some(({ result }) => result.waiting)}
          refresh={() => {
            for (const request of requests) registry.refresh(request.query);
          }}
        />
        {writable && (
          <div className="ms-auto">
            <Menu>
              <MenuTrigger render={<Button size="sm-touch" />}>
                <PlusIcon />
                {t("New task")}
              </MenuTrigger>
              <MenuPopup align="end">
                {projects.map((project) => (
                  <MenuItem key={project.id} onClick={() => create(project.id)}>
                    {project.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <select
          className="min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
          aria-label={t("Filter tasks")}
          value={filter}
          onChange={(e) => {
            const v = e.target.value;
            if (isStatus(v)) setFilter(v);
          }}
        >
          {Object.entries(labels).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        <ToggleGroup
          size="touch"
          aria-label={t("Task view")}
          value={[view]}
          onValueChange={([next]) => {
            if (next === "board" || next === "list") setView(next);
          }}
        >
          <Toggle value="list">
            <ListIcon />
            <span className="sr-only">{t("List")}</span>
          </Toggle>
          <Toggle value="board">
            <KanbanIcon />
            <span className="sr-only">{t("Board")}</span>
          </Toggle>
        </ToggleGroup>
      </div>
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Loading…")}
        </p>
      )}
      {failures.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="wrap-anywhere">
            {t("Could not load tasks")}: {failures.map(({ project }) => project.title).join(", ")}
          </span>
          <Button
            variant="outline"
            size="sm-touch"
            onClick={() => {
              for (const { project } of failures)
                registry.refresh(
                  projectTaskList({ environmentId, input: { projectId: project.id } }),
                );
            }}
          >
            {t("Retry")}
          </Button>
        </div>
      )}
      {!rows.length ? (
        !loading &&
        !failures.length && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {term || filter !== "all" ? t("No matching tasks") : t("No tasks yet")}
          </p>
        )
      ) : view === "list" ? (
        list(rows)
      ) : (
        <div
          ref={scroll}
          className="grid min-h-0 flex-1 gap-3 overflow-y-auto md:grid-cols-2 xl:grid-cols-4"
        >
          {todoBoardOrder.map((column) => {
            const items = rows.filter((row) => row.column === column);
            return (
              <section
                key={column}
                className="flex min-h-0 min-w-0 flex-col rounded-md bg-muted/30 p-2 max-md:min-h-fit"
              >
                <h3 className="flex justify-between gap-2 px-2 py-1 text-sm font-medium">
                  {labels[column]}
                  <span className="tabular-nums">{items.length}</span>
                </h3>
                {list(items)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
