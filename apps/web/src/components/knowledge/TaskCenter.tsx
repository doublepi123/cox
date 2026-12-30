import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { ArrowLeftIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useTranslation } from "~/i18n";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useServerConfigs, useThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import { getMainThreadTarget, useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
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
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && !p.archivedAt && !isScratchProject(p, root),
  );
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
            value={project?.id ?? ""}
            onChange={(e) => {
              const next = projects.find((p) => p.id === e.target.value);
              if (next)
                void navigate({
                  to: "/tasks",
                  search: { env: environmentId, project: next.id, task: undefined },
                });
            }}
          >
            {!project && (
              <option value="" disabled>
                {t("Select project")}
              </option>
            )}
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
      ) : project ? (
        <ProjectTasks
          key={JSON.stringify([environmentId, project.id])}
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
  const [query, setQuery] = useState("");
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
  const tools = (
    <>
      <div className="min-w-0 flex-1 basis-40 sm:max-w-sm">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={t("Search tasks")}
            placeholder={t("Search tasks")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </InputGroup>
      </div>
      <Button
        size="icon-xl"
        variant="ghost-muted"
        aria-label={t("Refresh")}
        title={t("Refresh")}
        disabled={knowledge.loading || knowledge.saving}
        onClick={knowledge.refresh}
      >
        <RefreshIcon refreshing={knowledge.loading} />
      </Button>
    </>
  );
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
      tools={tools}
      query={query.trim()}
      taskId={taskId}
      showTask={(id) =>
        void navigate({
          to: "/tasks",
          search: { env: environmentId, project: projectId, task: id },
          replace: Boolean(taskId),
        })
      }
      onClose={() => {
        if (router.state.location.pathname === "/tasks") void back();
      }}
    />
  );
}
