import { useNavigate, useSearch } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, TeamProfile } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { CheckIcon, ChevronDownIcon, Settings2Icon, UsersRoundIcon } from "lucide-react";
import { useEffect } from "react";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import type { useAgentDirectory } from "./useAgentDirectory";

type Directory = ReturnType<typeof useAgentDirectory>;
type Scope = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  readonly directory: Directory;
  readonly team: TeamProfile | undefined;
};

export function useRecentTeam({ environmentId, projectId, directory, team }: Scope) {
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/tasks" });
  useEffect(() => {
    if (
      !projectId ||
      directory.loading ||
      directory.error ||
      search.task ||
      search.plan ||
      search.compose
    )
      return;
    const key = `cox.tasks.recent.${JSON.stringify([environmentId, projectId])}`;
    if (search.tab === "tasks" || search.tab === "chat") {
      if (!search.space || team) writeLocalStorageValue(key, team?.id ?? "", "", Schema.String);
      return;
    }
    if (search.tab || search.space) return;
    const recent = readLocalStorageValue(key, null, Schema.NullOr(Schema.String));
    if (recent === "") return;
    const teams = [...directory.teams, ...directory.globalTeams];
    const preferred = recent
      ? teams.filter((item) => item.id === recent)
      : teams.filter((item) => item.isDefault);
    if (preferred.length !== 1 || !preferred[0]) return;
    void navigate({
      to: "/tasks",
      search: { env: environmentId, project: projectId, space: preferred[0].id, tab: "tasks" },
      replace: true,
    });
  }, [
    directory.loading,
    directory.error,
    directory.teams,
    directory.globalTeams,
    team,
    environmentId,
    projectId,
    navigate,
    search,
  ]);
}

export function TeamScope({
  environmentId,
  projectId,
  directory,
  team,
  projects,
  switchProject,
}: Scope & {
  readonly projects: readonly { readonly id: ProjectId; readonly title: string }[];
  readonly switchProject: (id: string) => void;
}) {
  const { language, t } = useTranslation();
  const zh = language === "zh";
  const navigate = useNavigate();
  const back = useNavigateToMainApp();
  const phone = useMediaQuery("max-sm");
  const selectedProject =
    projects.find((item) => item.id === projectId)?.title ?? t("All projects");
  const search = useSearch({ from: "/_chat/tasks" });
  const change = (tab: "tasks" | "teams" | "members" | "settings" | "chat", space?: string) =>
    void navigate({
      to: "/tasks",
      search: { env: environmentId, project: projectId, space, tab },
    });
  const all = zh ? "全部工作" : "All work";
  const managing = search.tab === "members" || search.tab === "teams" || search.tab === "settings";
  const manage = zh ? "管理团队" : "Manage teams";
  const chat = zh ? "对话" : "Chat";
  const members = zh ? "成员" : "Members";
  const choice =
    search.tab === "members" ? members : search.tab === "settings" ? t("Settings") : manage;
  return (
    <>
      <div className="min-w-0 sm:max-w-60 max-sm:me-auto">
        <Menu>
          <MenuTrigger
            render={<Button size="sm-touch" variant="ghost" shrink />}
            aria-label={zh ? "切换团队" : "Switch team"}
          >
            <span className="grid min-w-0 text-start">
              {phone && (
                <span className="truncate text-xs leading-4 text-muted-foreground">
                  {selectedProject}
                </span>
              )}
              <span className="truncate leading-5">{managing ? choice : (team?.name ?? all)}</span>
            </span>
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start" width="relationships">
            <MenuItem density="touch" onClick={() => change("tasks")}>
              {all}
              {!team && !managing && <CheckIcon className="ms-auto" />}
            </MenuItem>
            {[...directory.teams, ...directory.globalTeams].map((profile) => (
              <MenuItem
                key={profile.id}
                density="touch"
                onClick={() => change("tasks", profile.id)}
              >
                <span className="truncate">{profile.name}</span>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                  {directory.teams.includes(profile) ? t("Project") : t("Global")}
                </span>
                {profile.id === team?.id && <CheckIcon />}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem density="touch" onClick={() => change("members", team?.id)}>
              <UsersRoundIcon />
              {members}
            </MenuItem>
            {team && (
              <MenuItem density="touch" onClick={() => change("settings", team.id)}>
                <Settings2Icon />
                {t("Settings")}
              </MenuItem>
            )}
            <MenuItem density="touch" onClick={() => change("teams")}>
              {manage}
            </MenuItem>
            {phone && (
              <>
                <MenuSeparator />
                <MenuItem density="touch" onClick={() => switchProject("")}>
                  {t("All projects")}
                  {!projectId && <CheckIcon className="ms-auto" />}
                </MenuItem>
                {projects.map((item) => (
                  <MenuItem key={item.id} density="touch" onClick={() => switchProject(item.id)}>
                    <span className="min-w-0 truncate">{item.title}</span>
                    {projectId === item.id && <CheckIcon className="ms-auto" />}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem density="touch" onClick={() => void back()}>
                  {t("Back to chat")}
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
      </div>
      {managing || search.tab === "chat" ? (
        <Button variant="ghost" size="sm-touch" onClick={() => change("tasks", team?.id)}>
          {t("Tasks")}
        </Button>
      ) : team ? (
        <Button variant="ghost" size="sm-touch" onClick={() => change("chat", team.id)}>
          {chat}
        </Button>
      ) : (
        <Button variant="ghost" size="sm-touch" onClick={() => change("teams")}>
          {zh ? "我的团队" : "My teams"}
        </Button>
      )}
    </>
  );
}
