import type { EnvironmentId, ProjectId, TaskRole, TeamProfile } from "@t3tools/contracts";
import {
  CopyIcon,
  FolderIcon,
  GlobeIcon,
  LayoutTemplateIcon,
  PencilIcon,
  PlusIcon,
  SendIcon,
  SettingsIcon,
  StarIcon,
  Trash2Icon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { requestConfirmDialog } from "~/confirmDialog";
import { useTranslation } from "~/i18n";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import { randomUUID } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useAgentOptions } from "./AgentDirectory";
import { AgentEditor, canAddAgent } from "./AgentEditor";
import { TeamEditor } from "./TeamEditor";
import {
  canAddTeam,
  canAddTemplate,
  copy,
  duplicateTeamName,
  strategyLabel,
  type TeamGroup,
  type TeamScope,
} from "./TeamManagerData";
import { TeamManagerMembers } from "./TeamManagerMembers";
import { TeamTemplateDialog } from "./TeamTemplate";
import { useAgentDirectory } from "./useAgentDirectory";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";

type Edit = {
  readonly initial: TeamProfile | null;
  readonly scope: TeamScope;
  readonly revision: string;
};

type MemberEdit = {
  readonly initial: TaskRole | null;
  readonly scope: TeamScope;
  readonly revision: string;
};

export function TeamManager({
  environmentId,
  projectId,
  openProviders,
  onDispatch,
  onOpenTeam,
  view,
  selectedTeamId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly openProviders?: () => void;
  readonly onDispatch?: (team: TeamProfile) => void;
  readonly onOpenTeam?: (team: TeamProfile) => void;
  readonly view?: "teams" | "members" | "settings" | undefined;
  readonly selectedTeamId?: string | undefined;
}) {
  const { t, language } = useTranslation();
  const directory = useAgentDirectory(environmentId, projectId);
  const workflowsEnabled = useWorkflowEnvironmentIds().includes(environmentId);
  const { local, globals, revision, loading, error, saving, canWrite, canWriteGlobal } = directory;
  const [internalTab, setInternalTab] = useState<"teams" | "members">("teams");
  const tab = view ?? internalTab;
  const [edit, setEdit] = useState<Edit | null>(null);
  const [memberEdit, setMemberEdit] = useState<MemberEdit | null>(null);
  const [templates, setTemplates] = useState(false);
  const [actionError, setActionError] = useState("");
  const say = (zh: string, en: string) => copy(language, zh, en);
  useHistoryBackDismiss(edit !== null, () => setEdit(null));
  useHistoryBackDismiss(memberEdit !== null, () => setMemberEdit(null));
  useHistoryBackDismiss(templates, () => setTemplates(false));
  const groups: TeamGroup[] = [];
  if (projectId !== null) {
    groups.push({
      scope: "project",
      label: t("Project"),
      roles: local,
      availableRoles: [...local, ...globals],
      teams: directory.teams,
      canWrite,
    });
  }
  groups.push({
    scope: "global",
    label: t("Global"),
    roles: globals,
    availableRoles: globals,
    teams: directory.globalTeams,
    canWrite: canWriteGlobal,
  });
  const selectedTeam = selectedTeamId
    ? groups.flatMap((group) => group.teams).find((team) => team.id === selectedTeamId)
    : undefined;
  const visibleGroups = selectedTeam
    ? groups.map((group) => ({
        ...group,
        teams: group.teams.filter((team) => team.id === selectedTeam.id),
        roles: group.roles.filter(
          (role) =>
            selectedTeam.leadId === role.id ||
            selectedTeam.members.some((member) => member.roleId === role.id),
        ),
      }))
    : groups;
  const roster = useAgentOptions(environmentId, projectId, [...local, ...globals]);
  const firstTeamGroup = groups.find(canAddTeam);
  const firstMemberGroup = groups.find(canAddAgent);
  const templateGroup = groups.find(canAddTemplate);
  const roleName = (id: string) =>
    [...local, ...globals].find((role) => role.id === id)?.name ??
    say("不可用成员", "Unavailable member");
  const perform = async (action: () => Promise<void>) => {
    setActionError("");
    try {
      await action();
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : say("操作失败，请重试。", "The action failed. Try again."),
      );
    }
  };
  const startEdit = (group: TeamGroup, initial: TeamProfile | null) => {
    setActionError("");
    setEdit({ initial, scope: group.scope, revision });
  };
  const startMemberEdit = (group: TeamGroup, initial: TaskRole | null) => {
    setActionError("");
    setMemberEdit({ initial, scope: group.scope, revision });
  };
  const remove = async (group: TeamGroup, team: TeamProfile) => {
    const message =
      group.scope === "global"
        ? say(`从所有项目删除团队“${team.name}”？`, `Delete “${team.name}” from all projects?`)
        : say(`从此项目删除团队“${team.name}”？`, `Delete “${team.name}” from this project?`);
    if (!(await requestConfirmDialog(message, { variant: "destructive" }))) return;
    await perform(() => directory.removeTeam(team.id, group.scope, revision));
  };
  const teamSection = (group: TeamGroup) => (
    <section key={group.scope} className="grid min-w-0 gap-2" aria-label={group.label}>
      <h2 className="flex items-center gap-2 text-sm font-medium">
        {group.scope === "project" ? (
          <FolderIcon className="size-4 text-muted-foreground" />
        ) : (
          <GlobeIcon className="size-4 text-muted-foreground" />
        )}
        {group.label}
        <Badge variant="secondary">{group.teams.length}</Badge>
        {!group.canWrite && <Badge variant="outline">{t("Read-only")}</Badge>}
      </h2>
      {group.teams.length > 0 && (
        <ul className="min-w-0 divide-y rounded-xl border bg-card">
          {group.teams.map((team) => (
            <li key={team.id} className="grid min-w-0 gap-3 p-3 sm:p-4">
              <div className="grid min-w-0 gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{team.name}</h3>
                  {team.isDefault && <Badge variant="secondary">{t("Default")}</Badge>}
                  <Badge variant="outline">{strategyLabel(team.strategy, language)}</Badge>
                  {team.nativeParallel && (
                    <Badge variant="outline">{say("原生并行", "Native parallel")}</Badge>
                  )}
                </div>
                {team.description.trim() && (
                  <p className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
                    {team.description}
                  </p>
                )}
                <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {team.leadId && (
                    <span>
                      {say("负责人", "Lead")}: {roleName(team.leadId)}
                    </span>
                  )}
                  <span>
                    {say("成员", "Members")}:{" "}
                    {team.members
                      .map((member) => roleName(member.roleId))
                      .join(team.strategy === "sequence" ? " → " : " · ")}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {say("最大步数", "Max steps")}: {team.maxSteps}
                  </span>
                  {team.strategy !== "sequence" && (
                    <span>
                      {say("并行数", "Parallelism")}: {team.parallelism}
                    </span>
                  )}
                  {team.maxCostUsd !== undefined && (
                    <span>
                      {say("费用上限", "Cost cap")}: ${team.maxCostUsd}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {onOpenTeam && (
                  <Button
                    size="sm-touch"
                    variant="outline"
                    aria-label={say(`打开 ${team.name}`, `Open ${team.name}`)}
                    onClick={() => onOpenTeam(team)}
                  >
                    <UsersRoundIcon /> {say("打开", "Open")}
                  </Button>
                )}
                {onDispatch && (
                  <Button size="sm-touch" onClick={() => onDispatch(team)}>
                    <SendIcon /> {say("派发任务", "Dispatch")}
                  </Button>
                )}
                {group.canWrite && !team.isDefault && (
                  <Button
                    size="sm-touch"
                    variant="outline"
                    disabled={saving}
                    onClick={() =>
                      void perform(() =>
                        directory.saveTeam({ ...team, isDefault: true }, group.scope, revision),
                      )
                    }
                  >
                    <StarIcon /> {say("设为默认", "Set default")}
                  </Button>
                )}
                {group.canWrite && (
                  <>
                    <Button
                      size="sm-touch"
                      variant="ghost-muted"
                      aria-label={say(`编辑 ${team.name}`, `Edit ${team.name}`)}
                      disabled={saving}
                      onClick={() => startEdit(group, team)}
                    >
                      <PencilIcon /> <span className="max-sm:sr-only">{t("Edit")}</span>
                    </Button>
                    <Button
                      size="sm-touch"
                      variant="ghost-muted"
                      aria-label={say(`复制 ${team.name}`, `Duplicate ${team.name}`)}
                      title={say("复制团队", "Duplicate team")}
                      disabled={saving || group.teams.length >= 32}
                      onClick={() =>
                        void perform(() =>
                          directory.saveTeam(
                            {
                              ...team,
                              id: randomUUID(),
                              name: duplicateTeamName(team, group, language),
                              isDefault: false,
                            },
                            group.scope,
                            revision,
                          ),
                        )
                      }
                    >
                      <CopyIcon />
                    </Button>
                    <Button
                      size="sm-touch"
                      variant="ghost-destructive"
                      aria-label={say(`删除 ${team.name}`, `Delete ${team.name}`)}
                      title={t("Delete")}
                      disabled={saving}
                      onClick={() => void remove(group, team)}
                    >
                      <Trash2Icon />
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto grid w-full max-w-4xl min-w-0 gap-5 p-4 sm:p-6">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner size="md" /> {t("Loading…")}
          </div>
        ) : error ? (
          <div className="grid justify-items-center gap-3 py-8 text-sm">
            <p role="alert" className="text-destructive-foreground wrap-anywhere">
              {error}
            </p>
            <Button variant="outline" onClick={directory.refresh}>
              {t("Retry")}
            </Button>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              {view === undefined && (
                <ToggleGroup
                  aria-label={say("团队管理视图", "Team management view")}
                  value={[internalTab]}
                  onValueChange={([value]) => value && setInternalTab(value as "teams" | "members")}
                >
                  <Toggle value="teams">
                    <UsersRoundIcon />
                    {say("我的团队", "My teams")}
                  </Toggle>
                  <Toggle value="members">{say("成员", "Members")}</Toggle>
                </ToggleGroup>
              )}
              <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:ms-auto">
                {openProviders && (
                  <Button
                    aria-label={t("Open provider settings")}
                    title={t("Open provider settings")}
                    size="sm-touch"
                    variant="outline"
                    onClick={openProviders}
                  >
                    <SettingsIcon />
                    <span className="max-sm:sr-only">{t("Providers")}</span>
                  </Button>
                )}
                <Button
                  aria-label={t("Refresh")}
                  title={t("Refresh")}
                  size="icon"
                  variant="ghost-muted"
                  disabled={saving}
                  onClick={() => {
                    setActionError("");
                    directory.refresh();
                  }}
                >
                  <RefreshIcon />
                </Button>
                {!selectedTeamId &&
                  tab !== "settings" &&
                  (tab === "teams" ? (
                    <>
                      <Button
                        size="touch"
                        variant="outline"
                        disabled={!templateGroup || saving}
                        onClick={() => setTemplates(true)}
                      >
                        <LayoutTemplateIcon /> {say("模板", "Templates")}
                      </Button>
                      <Button
                        size="touch"
                        disabled={!firstTeamGroup || saving}
                        onClick={() => firstTeamGroup && startEdit(firstTeamGroup, null)}
                      >
                        <PlusIcon /> {say("新建团队", "New team")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="touch"
                      disabled={!firstMemberGroup || saving}
                      onClick={() => firstMemberGroup && startMemberEdit(firstMemberGroup, null)}
                    >
                      <PlusIcon /> {say("添加成员", "Add member")}
                    </Button>
                  ))}
              </div>
            </div>
            {actionError && (
              <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
                {actionError}
              </p>
            )}
            {tab === "settings" ? (
              selectedTeam ? (
                visibleGroups.map((group) => group.teams.length > 0 && teamSection(group))
              ) : (
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyTitle>{say("团队不可用", "Team unavailable")}</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )
            ) : tab === "teams" ? (
              <>
                {onDispatch && !workflowsEnabled && (
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {say(
                      "团队可以先配置，派发前需开启工作流。",
                      "Set up teams now. Turn on workflows before dispatching.",
                    )}
                    <Link
                      className="ms-2 underline underline-offset-2"
                      to="/settings/scheduled-tasks"
                      hash="workflows-beta"
                      search={{ environmentId }}
                    >
                      {say("工作流设置", "Workflow settings")}
                    </Link>
                  </p>
                )}
                {!groups.some((group) => group.teams.length) && (
                  <Empty size="compact">
                    <EmptyMedia variant="icon">
                      <UsersRoundIcon />
                    </EmptyMedia>
                    <EmptyHeader>
                      <EmptyTitle>{say("还没有团队", "No teams yet")}</EmptyTitle>
                      <EmptyDescription>
                        {say(
                          "从模板快速组建团队，或先添加成员再手动配置。",
                          "Start with a template, or add a member and configure a team yourself.",
                        )}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
                {groups.map((group) => group.teams.length > 0 && teamSection(group))}
              </>
            ) : (
              <TeamManagerMembers
                groups={visibleGroups}
                roster={roster}
                saving={saving}
                revision={revision}
                edit={(role, group) => startMemberEdit(group, role)}
                remove={directory.remove}
              />
            )}
          </>
        )}
      </div>
      {templates && (
        <TeamTemplateDialog
          groups={groups}
          roster={roster}
          saving={saving}
          revision={revision}
          close={() => setTemplates(false)}
          save={directory.saveTeam}
        />
      )}
      {edit && (
        <TeamEditor
          initial={edit.initial}
          initialScope={edit.scope}
          groups={groups}
          saving={saving}
          close={() => setEdit(null)}
          save={(team, scope) => directory.saveTeam(team, scope, edit.revision)}
        />
      )}
      {memberEdit && (
        <AgentEditor
          initial={memberEdit.initial}
          initialScope={memberEdit.scope}
          groups={groups}
          roster={roster}
          saving={saving}
          close={() => setMemberEdit(null)}
          save={(role, scope) => directory.save(role, scope, memberEdit.revision)}
        />
      )}
    </div>
  );
}
