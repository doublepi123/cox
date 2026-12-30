import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { ArrowLeftIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useTranslation } from "~/i18n";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useServerConfigs, useThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import { getMainThreadTarget, useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { TaskSearchTools } from "./TaskSearchTools";
import { useTaskText } from "./taskViewState";
import { AllProjectTasks } from "./AllProjectTasks";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { openAttention } from "../attention/attentionEvents";
import { openKnowledge } from "./knowledgeEvents";
import { ProjectTaskView } from "./ProjectTaskView";
import { useKnowledgeReadPermission, useProjectKnowledge } from "./useProjectKnowledge";

export function TaskCenter() {
  const { t } = useTranslation();
  const search = useSearch({ from: "/_chat/tasks" });
  const navigate = useNavigate();
  const back = useNavigateToMainApp();
  const primary = usePrimaryEnvironmentId();
  const environmentId = search.env ?? primary;
  const connected = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const online = environmentId !== null && connected.includes(environmentId);
  const root = environmentId ? configs.get(environmentId)?.scratchWorkspaceRoot : undefined;
  const available = useProjects();
  const projects = useMemo(
    () =>
      available.filter(
        (p) => p.environmentId === environmentId && !p.archivedAt && !isScratchProject(p, root),
      ),
    [available, environmentId, root],
  );
  const all = search.all === true && !search.task;
  const project = search.project
    ? projects.find((p) => p.id === search.project)
    : search.task
      ? undefined
      : projects[0];
  return (
    <SidebarInset viewport="dynamic" {...workspaceAreaProps("tasks", 1)}>
      <WorkspacePageHeader className="gap-2 border-b">
        <h1 className="shrink-0 text-base font-semibold">{t("Tasks")}</h1>
        {environmentId && projects.length > 0 && (
          <select
            aria-label={t("Project")}
            className="min-h-9 min-w-0 max-w-72 flex-1 truncate rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
            value={all ? "" : (project?.id ?? "unavailable")}
            onChange={(e) => {
              if (!e.target.value) {
                void navigate({ to: "/tasks", search: { env: environmentId, all: true } });
                return;
              }
              const next = projects.find((p) => p.id === e.target.value);
              if (next)
                void navigate({
                  to: "/tasks",
                  search: { env: environmentId, project: next.id, task: undefined },
                });
            }}
          >
            {!project && !all && (
              <option disabled value="unavailable">
                {t("Task unavailable")}
              </option>
            )}
            <option value="">{t("All projects")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        )}
        <div className="ms-auto">
          <Button variant="ghost-muted" size="sm-touch" onClick={() => void back()}>
            <ArrowLeftIcon />
            {t("Back to chat")}
          </Button>
        </div>
      </WorkspacePageHeader>
      {!environmentId || !online ? (
        <p role="status" className="m-auto text-sm text-muted-foreground">
          {t("Offline")}
        </p>
      ) : all && projects.length ? (
        <AllProjectTasks
          key={environmentId}
          environmentId={environmentId}
          projects={projects}
          open={(id, task) =>
            void navigate({
              to: "/tasks",
              search: { env: environmentId, project: id, task, all: true },
            })
          }
          create={(id) =>
            void navigate({
              to: "/tasks",
              search: { env: environmentId, project: id, compose: true },
            })
          }
        />
      ) : project ? (
        <ProjectTasks
          key={JSON.stringify([environmentId, project.id, search.plan])}
          environmentId={environmentId}
          projectId={project.id}
          taskId={search.task}
        />
      ) : (
        <div className="m-auto grid gap-3 text-center text-sm">
          <p>{search.project || search.task ? t("Task unavailable") : t("No projects yet")}</p>
          {!projects.length && (
            <Button onClick={() => openCommandPalette({ open: "add-project" })}>
              {t("Add project")}
            </Button>
          )}
        </div>
      )}
    </SidebarInset>
  );
}

function ProjectTasks({
  environmentId,
  projectId,
  taskId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  taskId: string | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const back = useNavigateToMainApp();
  const allowed = useKnowledgeReadPermission(environmentId);
  const knowledge = useProjectKnowledge(environmentId, projectId, true);
  const search = useSearch({ from: "/_chat/tasks" });
  const [query, setQuery] = useTaskText(JSON.stringify([environmentId, projectId, search.plan]));
  const fromList = useRef<number | null>(null);
  const source = getMainThreadTarget();
  const thread = useThreadShell(source?.kind === "server" ? source.threadRef : null);
  const draft = useComposerDraftStore((store) =>
    source?.kind === "draft" ? store.getDraftSession(source.draftId) : null,
  );
  const current =
    thread?.environmentId === environmentId &&
    thread.projectId === projectId &&
    !thread.deletedAt &&
    !thread.archivedAt
      ? thread.id
      : null;
  const draftId =
    source?.kind === "draft" &&
    draft?.environmentId === environmentId &&
    draft.projectId === projectId &&
    !draft.promotedTo
      ? source.draftId
      : null;
  return !allowed ? (
    <p role="alert" className="m-auto text-sm">
      {t("You cannot view tasks in this project.")}
    </p>
  ) : (
    <ProjectTaskView
      {...knowledge}
      environmentId={environmentId}
      projectId={projectId}
      threadId={current}
      draftId={draftId}
      tools={
        <TaskSearchTools
          query={query}
          setQuery={setQuery}
          loading={knowledge.loading || knowledge.saving}
          refresh={knowledge.refresh}
        />
      }
      compose={search.compose}
      composeTeam={search.team}
      onComposed={() =>
        void navigate({
          to: "/tasks",
          search: { env: environmentId, project: projectId },
          replace: true,
        })
      }
      query={query.trim()}
      taskId={taskId}
      planId={search.plan}
      showPlan={(plan) =>
        void navigate({
          to: "/tasks",
          search: { env: environmentId, project: projectId, plan },
          replace: true,
        })
      }
      showTask={(id) => {
        if (!id && search.sourceDocument && source && (current || draftId)) {
          const entryId = search.sourceDocument;
          void back().then(() => openKnowledge({ environmentId, projectId, entryId }));
          return;
        }
        if (id) fromList.current = router.state.location.state.__TSR_index;
        else if (
          fromList.current !== null &&
          router.state.location.state.__TSR_index === fromList.current + 1
        ) {
          fromList.current = null;
          router.history.back();
          return;
        }
        if (!id && search.inbox) {
          void navigate({
            to: "/tasks",
            search: { env: environmentId, project: projectId },
            replace: true,
          }).then(() => openAttention(environmentId));
          return;
        }
        void navigate({
          to: "/tasks",
          search:
            !id && search.all
              ? { env: environmentId, all: true }
              : { ...search, env: environmentId, project: projectId, task: id },
          replace: Boolean(taskId),
        });
      }}
      onClose={() => {
        if (router.state.location.pathname === "/tasks") void back();
      }}
    />
  );
}
