import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { ArchiveIcon, ArchiveRestoreIcon, KanbanIcon, ListIcon, PlusIcon } from "lucide-react";
import { useContext, useMemo, useRef, useState } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { boardLabels } from "./TodoBoardView";
import { columnForTask, todoBoardOrder } from "./todoBoard.logic";
import {
  mutateProjectKnowledge,
  projectTaskList,
  useKnowledgeReadPermission,
  useTaskWritePermission,
} from "./useProjectKnowledge";
import { executionKeys, useTaskActivity } from "./useTaskActivity";
import { TaskSearchTools } from "./TaskSearchTools";
import {
  TaskAssignmentFilter,
  TaskStatusFilter,
  taskMatchesAssignment,
  taskMatchesStatus,
  taskMatchesTeam,
  taskStatus,
} from "./taskFilters";
import { TaskMeta } from "./TaskMeta";
import { ArchiveCompleted } from "./ArchiveCompleted";
import { copy } from "./TeamManagerData";
import { useTaskScroll, useTaskText } from "./taskViewState";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly { readonly id: ProjectId; readonly title: string }[];
  readonly open: (project: ProjectId, task: string) => void;
  readonly create: (project: ProjectId) => void;
  readonly teamId?: string | undefined;
}

const Layout = Schema.Literals(["list", "board"]);
const isAssignment = Schema.is(TaskAssignmentFilter);
const isStatus = Schema.is(TaskStatusFilter);

export function AllProjectTasks({ environmentId, projects, open, create, teamId }: Props) {
  const { t, language } = useTranslation();
  const say = (zh: string, en: string) => copy(language, zh, en);
  const registry = useContext(RegistryContext);
  const readable = useKnowledgeReadPermission(environmentId);
  const writable = useTaskWritePermission(environmentId);
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const key = `cox.tasks.all.${environmentId}.${teamId ?? "all"}`;
  const [query, setQuery] = useTaskText(key);
  const [view, setView] = useLocalStorage(`${key}.layout`, "list", Layout);
  const [filter, setFilter] = useLocalStorage(`${key}.status`, "all", TaskStatusFilter);
  const [assignment, setAssignment] = useLocalStorage(
    `${key}.assignment`,
    "all",
    TaskAssignmentFilter,
  );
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
        result._tag === "Success"
          ? result.value
              .filter((item) => taskMatchesTeam(item.task, teamId))
              .map((item) => ({ ...item, project }))
          : [],
      ),
    [results, teamId],
  );
  const activity = useTaskActivity(environmentId, null, tasks);
  const labels = {
    all: t("All tasks"),
    ...boardLabels(t),
    queued: t("Queued"),
    actionRequired: t("Needs you"),
    review: t("Awaiting acceptance"),
    ready: t("Ready"),
    blocked: t("Blocked"),
    completed: t("Completed"),
    archived: t("Archived"),
  };
  const owners = Array.from(
    new Set(tasks.map((task) => task.owner).filter((owner): owner is string => Boolean(owner))),
  ).sort((a, b) => a.localeCompare(b));
  const term = query.trim().toLowerCase();
  const rows = tasks.flatMap((task) => {
    if (
      term &&
      ![task.displayTitle, task.title, task.project.title, task.plan, task.owner].some((s) =>
        s?.toLowerCase().includes(term),
      )
    )
      return [];
    if (!taskMatchesAssignment(task.owner, assignment, task.task.ownerTeamId)) return [];
    const statuses = executionKeys(task).map((key) => activity.get(key) ?? null);
    const blockers = task.blocked ? [task.id] : [];
    if (!taskMatchesStatus(task, filter, statuses, blockers)) return [];
    const column = columnForTask(task, statuses, blockers);
    const current = taskStatus(task, statuses, blockers);
    const status = task.task.archivedAt
      ? labels.archived
      : current === "actionRequired" && statuses.some((s) => s?.runtime?.status === "failed")
        ? t("Failed")
        : labels[current];
    return [{ task, column, status }];
  });
  const completed = rows.filter(({ task }) => task.done && !task.task.archivedAt && task.revision);
  const changeArchive = async (items: typeof rows, restore = false) => {
    if (!writable || lock.current || !items.length) return;
    lock.current = true;
    setSaving(true);
    setFailed([]);
    const groups = new Map<ProjectId, typeof rows>();
    for (const item of items) {
      const group = groups.get(item.task.project.id);
      if (group) group.push(item);
      else groups.set(item.task.project.id, [item]);
    }
    const errors: string[] = [];
    for (const [projectId, group] of groups) {
      const { task } = group[0]!;
      if (!task.revision) continue;
      await mutateProjectKnowledge(
        registry,
        environmentId,
        projectId,
        restore
          ? { type: "task", action: "archive", id: task.id, archived: false }
          : { type: "archiveCompleted", ids: group.map(({ task }) => task.id) },
        task.revision,
      ).catch(() => {
        errors.push(task.project.title);
        registry.refresh(projectTaskList({ environmentId, input: { projectId } }));
      });
    }
    setFailed(errors);
    setSaving(false);
    lock.current = false;
  };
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
      {items.map((item) => {
        const { task, status } = item;
        const title = task.displayTitle ?? task.title;
        const archived = Boolean(task.task.archivedAt);
        return (
          <li
            key={JSON.stringify([task.project.id, task.id])}
            className="flex min-w-0 items-center gap-1"
          >
            <button
              type="button"
              className="grid min-h-11 min-w-0 flex-1 cursor-pointer gap-1 rounded-md p-3 text-start text-sm hover:bg-accent focus-visible:outline-ring"
              onClick={() => open(task.project.id, task.id)}
            >
              <span
                className={cn(
                  "font-medium wrap-anywhere",
                  task.done && "text-muted-foreground line-through",
                )}
              >
                {title}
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
            {writable && task.revision && (task.done || archived) && (
              <Button
                variant="ghost-muted"
                size="icon-xl"
                aria-label={
                  archived ? t("Unarchive {title}", { title }) : t("Archive {title}", { title })
                }
                title={archived ? t("Unarchive") : t("Archive")}
                disabled={saving}
                onClick={() => void changeArchive([item], archived)}
              >
                {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
              </Button>
            )}
          </li>
        );
      })}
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
          <div className="ms-auto flex flex-wrap items-center gap-1">
            <ArchiveCompleted
              count={completed.length}
              disabled={loading || saving}
              archive={() => changeArchive(completed)}
            />
            {projects.length === 1 ? (
              <Button size="sm-touch" onClick={() => create(projects[0]!.id)}>
                <PlusIcon />
                {t("New task")}
              </Button>
            ) : (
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
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap gap-2">
          <select
            className="min-h-9 min-w-0 max-w-48 rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
            aria-label={t("Task owner")}
            value={assignment}
            onChange={(event) => {
              const value = event.target.value;
              if (isAssignment(value)) setAssignment(value);
            }}
          >
            <option value="all">{say("全部负责人", "All owners")}</option>
            <option value="unassigned">{t("Unassigned")}</option>
            {owners.map((owner) => (
              <option key={owner} value={`role:${owner}`}>
                {owner}
              </option>
            ))}
          </select>
          <select
            className="min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
            aria-label={t("Filter tasks")}
            value={filter}
            onChange={(event) => {
              const value = event.target.value;
              if (isStatus(value)) setFilter(value);
            }}
          >
            {(
              [
                "all",
                "queued",
                "running",
                "actionRequired",
                "review",
                "ready",
                "blocked",
                "completed",
                "archived",
              ] as const
            ).map((id) => (
              <option key={id} value={id}>
                {labels[id]}
              </option>
            ))}
          </select>
        </div>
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
      {failed.length > 0 && (
        <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
          {t("Could not update task.")} {failed.join(", ")}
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
            {term || filter !== "all" || assignment !== "all"
              ? t("No matching tasks")
              : t("No tasks yet")}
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
