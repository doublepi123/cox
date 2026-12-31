import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId, TeamProfile } from "@t3tools/contracts";
import { ArrowLeftIcon, UsersRoundIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useServerConfigs, useThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import { getMainThreadTarget, useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { openAttention } from "../attention/attentionEvents";
import { TaskSearchTools } from "./TaskSearchTools";
import { useTaskText } from "./taskViewState";
import { AllProjectTasks } from "./AllProjectTasks";
import { openKnowledge } from "./knowledgeEvents";
import { ProjectTaskView } from "./ProjectTaskView";
import { TeamConversation } from "./TeamConversation";
import { TeamManager } from "./TeamManager";
import { TeamScope, useRecentTeam } from "./TeamScope";
import { copy } from "./TeamManagerData";
import { useAgentDirectory } from "./useAgentDirectory";
import { useKnowledgeReadPermission, useProjectKnowledge } from "./useProjectKnowledge";

type WorkspaceTab = "tasks" | "chat" | "teams" | "members" | "settings";
type WorkspaceProject = { readonly id: ProjectId; readonly title: string };

export function TaskCenter() {
  const { t, language } = useTranslation();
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
  const project = search.project ? projects.find((item) => item.id === search.project) : undefined;
  const unavailable = Boolean(search.project && !project);
  const phone = useMediaQuery("max-sm");
  const switchProject = (id: string) => {
    if (!environmentId) return;
    const target = projects.find((item) => item.id === id);
    void navigate({
      to: "/tasks",
      search: {
        env: environmentId,
        project: target?.id,
        space: search.space,
        tab: search.tab === "tasks" && !search.space ? undefined : search.tab,
        all: target ? undefined : true,
      },
    });
  };
  const say = (zh: string, en: string) => copy(language, zh, en);
  const header = (scope?: ReactNode) => (
    <WorkspacePageHeader className="gap-1 border-b sm:gap-2">
      <h1 className="shrink-0 text-base font-semibold max-sm:sr-only">{say("团队", "Teams")}</h1>
      {environmentId && projects.length > 0 && (!phone || !scope) && (
        <select
          aria-label={t("Project")}
          className="min-h-9 min-w-16 max-w-52 flex-1 truncate rounded-md border bg-background px-1 text-sm max-sm:min-h-11"
          value={
            unavailable ? "unavailable" : search.all && !search.task ? "" : (project?.id ?? "")
          }
          onChange={(event) => switchProject(event.target.value)}
        >
          {unavailable && (
            <option value="unavailable" disabled>
              {t("Project unavailable")}
            </option>
          )}
          <option value="">{t("All projects")}</option>
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      )}
      {scope}
      <div className={scope ? "ms-auto max-sm:hidden" : "ms-auto"}>
        <Button variant="ghost-muted" size="icon-xl" onClick={() => void back()}>
          <ArrowLeftIcon />
          <span className="sr-only">{t("Back to chat")}</span>
        </Button>
      </div>
    </WorkspacePageHeader>
  );
  const problem =
    !environmentId || !online
      ? t("Offline")
      : unavailable
        ? t("Project unavailable")
        : search.task && !project
          ? t("Task unavailable")
          : null;
  return (
    <SidebarInset viewport="dynamic" {...workspaceAreaProps("tasks", 1)}>
      {!environmentId || problem ? (
        <>
          {header()}
          <p role="status" className="m-auto text-sm text-muted-foreground">
            {problem}
          </p>
        </>
      ) : (
        <TeamWorkspace
          key={JSON.stringify([environmentId, project?.id])}
          environmentId={environmentId}
          projects={projects}
          project={project}
          header={header}
          switchProject={switchProject}
        />
      )}
    </SidebarInset>
  );
}

function TeamWorkspace({
  environmentId,
  projects,
  project,
  header,
  switchProject,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly header: (scope: ReactNode) => ReactNode;
  readonly switchProject: (id: string) => void;
}) {
  const { t, language } = useTranslation();
  const search = useSearch({ from: "/_chat/tasks" });
  const navigate = useNavigate();
  const [dispatch, setDispatch] = useState<TeamProfile | null>(null);
  const say = (zh: string, en: string) => copy(language, zh, en);
  const all = !project || (search.all === true && !search.task);
  const activeProject = all ? undefined : project;
  const directory = useAgentDirectory(environmentId, activeProject?.id ?? null);
  const team = search.space
    ? [...directory.teams, ...directory.globalTeams].find((item) => item.id === search.space)
    : undefined;
  const requestedTab = search.tab ?? "tasks";
  const tab: WorkspaceTab = search.space
    ? requestedTab === "teams"
      ? "tasks"
      : requestedTab
    : requestedTab === "chat" || requestedTab === "settings"
      ? "tasks"
      : requestedTab;
  const scope = { environmentId, projectId: activeProject?.id, directory, team };
  useRecentTeam(scope);
  const compose = (projectId: ProjectId, profile: TeamProfile) => {
    setDispatch(null);
    void navigate({
      to: "/tasks",
      search: {
        env: environmentId,
        project: projectId,
        space: profile.id,
        tab: "tasks",
        compose: true,
        team: profile.id,
      },
    });
  };
  const dispatchTeam = (profile: TeamProfile) => {
    if (activeProject) compose(activeProject.id, profile);
    else setDispatch(profile);
  };
  const directoryUnavailable = Boolean(search.space && !team && !directory.loading);
  useEffect(() => {
    if (!directoryUnavailable || directory.error) return;
    void navigate({
      to: "/tasks",
      search: {
        ...search,
        env: environmentId,
        space: undefined,
        compose: undefined,
        team: undefined,
        tab: tab === "chat" || tab === "settings" ? "teams" : tab,
      },
      replace: true,
    });
  }, [directoryUnavailable, directory.error, environmentId, navigate, search, tab]);
  return (
    <>
      {header(
        <>
          <TeamScope {...scope} projects={projects} switchProject={switchProject} />
          {team && directory.canWrite && (tab === "tasks" || (tab === "chat" && activeProject)) && (
            <Button
              size="sm-touch"
              onClick={() =>
                tab === "chat"
                  ? window.dispatchEvent(new CustomEvent("cox:preview-team-draft"))
                  : dispatchTeam(team)
              }
              disabled={!projects.length}
            >
              {say("交办", "Dispatch")}
            </Button>
          )}
        </>,
      )}
      {search.space && directory.loading ? (
        <div className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="md" /> {t("Loading…")}
        </div>
      ) : directoryUnavailable ? (
        <div className="m-auto grid max-w-md justify-items-center gap-3 p-6 text-center">
          <p role={directory.error ? "alert" : "status"} className="text-sm wrap-anywhere">
            {directory.error || say("团队不可用", "Team unavailable")}
          </p>
          <Button
            variant="outline"
            onClick={() =>
              directory.error
                ? directory.refresh()
                : void navigate({
                    to: "/tasks",
                    search: { env: environmentId, project: search.project, tab: "teams" },
                  })
            }
          >
            {directory.error ? t("Retry") : say("我的团队", "My teams")}
          </Button>
        </div>
      ) : (
        <WorkspaceBody
          environmentId={environmentId}
          projects={projects}
          project={activeProject}
          all={all}
          team={team}
          suggestTemplate={
            !directory.error &&
            !directory.loading &&
            !directory.globalTeams.length &&
            directory.canWriteGlobal
          }
          tab={tab}
          openTeam={(profile) =>
            void navigate({
              to: "/tasks",
              search: {
                env: environmentId,
                project: activeProject?.id,
                space: profile.id,
                tab: "tasks",
                all: activeProject ? undefined : search.all,
              },
            })
          }
          openProject={(projectId) =>
            void navigate({
              to: "/tasks",
              search: {
                env: environmentId,
                project: projectId,
                space: search.space,
                tab: "chat",
              },
            })
          }
          dispatchTeam={dispatchTeam}
        />
      )}
      {dispatch && (
        <Dialog open onOpenChange={(open) => !open && setDispatch(null)}>
          <DialogPopup width="md" clipped>
            <DialogHeader>
              <DialogTitle>
                {say("选择任务项目", "Choose a project")} · {dispatch.name}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="grid min-w-0 gap-1">
                {projects.map((item) => (
                  <Button
                    key={item.id}
                    size="touch"
                    variant="ghost"
                    onClick={() => compose(item.id, dispatch)}
                  >
                    <span className="min-w-0 flex-1 truncate text-start">{item.title}</span>
                  </Button>
                ))}
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

function WorkspaceBody({
  environmentId,
  projects,
  project,
  all,
  team,
  suggestTemplate,
  tab,
  openTeam,
  openProject,
  dispatchTeam,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly all: boolean;
  readonly team: TeamProfile | undefined;
  readonly suggestTemplate: boolean;
  readonly tab: WorkspaceTab;
  readonly openTeam: (team: TeamProfile) => void;
  readonly openProject: (projectId: ProjectId) => void;
  readonly dispatchTeam: (team: TeamProfile) => void;
}) {
  const { language } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/tasks" });
  const say = (zh: string, en: string) => copy(language, zh, en);
  const openProviders = () =>
    void navigate({ to: "/settings/providers", search: { environmentId } });
  if (tab === "teams" || tab === "members" || tab === "settings")
    return (
      <TeamManager
        key={JSON.stringify([environmentId, project?.id, team?.id, tab])}
        environmentId={environmentId}
        projectId={project?.id ?? null}
        view={tab}
        startWithTemplate={search.template === true}
        selectedTeamId={team?.id}
        {...(team ? {} : { onOpenTeam: openTeam })}
        onDispatch={dispatchTeam}
        openProviders={openProviders}
      />
    );
  if (tab === "chat") {
    if (!team) return null;
    if (!project)
      return (
        <div className="m-auto grid w-full max-w-md gap-4 p-6 text-center">
          <div className="grid justify-items-center gap-2">
            <UsersRoundIcon className="size-6 text-muted-foreground" />
            <h2 className="text-base font-semibold">
              {say("选择项目以开始团队对话", "Choose a project for this team conversation")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {say(
                "全局团队可复用岗位，但对话和任务始终归属于一个明确项目。",
                "Global teams reuse roles, while conversations and tasks always belong to one explicit project.",
              )}
            </p>
          </div>
          <div className="grid gap-1">
            {projects.map((item) => (
              <Button key={item.id} variant="outline" onClick={() => openProject(item.id)}>
                {item.title}
              </Button>
            ))}
            {projects.length === 0 && (
              <Button onClick={() => openCommandPalette({ open: "add-project" })}>
                {say("添加项目", "Add project")}
              </Button>
            )}
          </div>
        </div>
      );
    return (
      <TeamConversation
        environmentId={environmentId}
        projectId={project.id}
        team={team}
        onTask={(task) =>
          void navigate({
            to: "/tasks",
            search: {
              env: environmentId,
              project: project.id,
              space: team.id,
              tab: "tasks",
              task,
            },
          })
        }
      />
    );
  }
  if ((all || !project) && projects.length === 0)
    return (
      <div className="m-auto grid justify-items-center gap-3 p-6 text-center text-sm">
        <p>{say("还没有项目", "No projects yet")}</p>
        <Button onClick={() => openCommandPalette({ open: "add-project" })}>
          {say("添加项目", "Add project")}
        </Button>
      </div>
    );
  if (all || !project)
    return (
      <AllProjectTasks
        key={JSON.stringify([environmentId, team?.id])}
        suggestTemplate={suggestTemplate}
        environmentId={environmentId}
        projects={projects}
        teamId={team?.id}
        open={(projectId, task) =>
          void navigate({
            to: "/tasks",
            search: {
              env: environmentId,
              project: projectId,
              space: team?.id,
              tab: "tasks",
              task,
              all: true,
            },
          })
        }
        create={(projectId) =>
          void navigate({
            to: "/tasks",
            search: {
              env: environmentId,
              project: projectId,
              space: team?.id,
              tab: "tasks",
              compose: true,
              team: team?.id,
            },
          })
        }
      />
    );
  return (
    <ProjectTasks
      key={JSON.stringify([environmentId, project.id, team?.id])}
      environmentId={environmentId}
      projectId={project.id}
      taskId={search.task}
      teamId={team?.id}
    />
  );
}

function ProjectTasks({
  environmentId,
  projectId,
  taskId,
  teamId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  taskId: string | undefined;
  teamId: string | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const back = useNavigateToMainApp();
  const allowed = useKnowledgeReadPermission(environmentId);
  const knowledge = useProjectKnowledge(environmentId, projectId, true);
  const search = useSearch({ from: "/_chat/tasks" });
  const [query, setQuery] = useTaskText(
    JSON.stringify([environmentId, projectId, search.plan, teamId]),
  );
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
      teamId={teamId}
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
          search: { env: environmentId, project: projectId, space: teamId, tab: "tasks" },
          replace: true,
        })
      }
      query={query.trim()}
      taskId={taskId}
      planId={search.plan}
      showPlan={(plan) =>
        void navigate({
          to: "/tasks",
          search: { env: environmentId, project: projectId, space: teamId, tab: "tasks", plan },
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
            search: { env: environmentId, project: projectId, space: teamId, tab: "tasks" },
            replace: true,
          }).then(() => openAttention(environmentId));
          return;
        }
        void navigate({
          to: "/tasks",
          search: {
            ...search,
            env: environmentId,
            project: projectId,
            space: teamId,
            tab: "tasks",
            task: id,
            compose: undefined,
            team: undefined,
          },
          replace: Boolean(taskId),
        });
      }}
      onClose={() => {
        if (router.state.location.pathname === "/tasks") void back();
      }}
    />
  );
}
