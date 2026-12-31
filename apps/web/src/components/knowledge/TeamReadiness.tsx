import type { EnvironmentId, TaskRole, TeamProfile } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AlertCircleIcon, RefreshCwIcon, SettingsIcon, UserRoundCogIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import type { useAgentOptions } from "./AgentDirectory";
import { copy } from "./TeamManagerData";

type Roster = ReturnType<typeof useAgentOptions>;

function roleIds(team: TeamProfile) {
  return [...new Set([team.leadId, ...team.members.map((member) => member.roleId)])].filter(
    (id): id is string => id !== null,
  );
}

export function roleModelUnavailable(roster: Roster, role: TaskRole) {
  const model = role.model ?? roster.preferred;
  if (!model) return true;
  return (
    !roster.agents.some((agent) => agent.instanceId === model.instanceId) ||
    !roster.modelsFor(model.instanceId).some((choice) => choice.slug === model.model)
  );
}

export function teamCanRun({
  team,
  roles,
  roster,
  workflowsEnabled,
}: {
  readonly team: TeamProfile;
  readonly roles: readonly TaskRole[];
  readonly roster: Roster;
  readonly workflowsEnabled: boolean;
}) {
  return (
    workflowsEnabled &&
    roleIds(team).every((id) => {
      const role = roles.find((candidate) => candidate.id === id);
      return role !== undefined && roster.issueFor(role) === null;
    })
  );
}

export function TeamReadiness({
  environmentId,
  team,
  roles,
  roster,
  workflowsEnabled,
  canWrite,
  repairTeam,
  recheck,
  showSaveNote = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly team: TeamProfile;
  readonly roles: readonly TaskRole[];
  readonly roster: Roster;
  readonly workflowsEnabled: boolean;
  readonly canWrite: boolean;
  readonly repairTeam?: (() => void) | undefined;
  readonly recheck?: (() => void) | undefined;
  readonly showSaveNote?: boolean;
}) {
  const { language } = useTranslation();
  const say = (zh: string, en: string) => copy(language, zh, en);
  const missing = roleIds(team).filter((id) => !roles.some((role) => role.id === id));
  const issues = roleIds(team).flatMap((id) => {
    const role = roles.find((candidate) => candidate.id === id);
    if (!role) return [];
    const issue = roster.issueFor(role);
    return issue ? [{ role, issue, modelUnavailable: roleModelUnavailable(roster, role) }] : [];
  });
  const modelIssueGroups = [
    ...Map.groupBy(
      issues.filter((item) => item.modelUnavailable),
      (item) => item.issue,
    ),
  ];
  const otherIssues = issues.filter((item) => !item.modelUnavailable);
  const blocked = !canWrite || !workflowsEnabled || missing.length > 0 || issues.length > 0;
  if (!blocked && !showSaveNote) return null;
  return (
    <section
      className="grid min-w-0 gap-2 rounded-lg border border-warning/32 bg-warning-surface p-3"
      aria-label={say("执行前检查", "Run preflight")}
    >
      {blocked && (
        <div className="flex items-center gap-2 text-sm font-medium text-warning-foreground">
          <AlertCircleIcon className="size-4 shrink-0" />
          {say("修复后才可以执行", "Fix these items before running")}
        </div>
      )}
      {!canWrite && (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {say(
            "此范围只读。需要项目或全局设置的写权限才能修改。",
            "This scope is read-only. Someone with project or global settings write access must make changes.",
          )}
        </p>
      )}
      {!workflowsEnabled && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span>{say("工作流已关闭", "Workflows are off")}</span>
          <Link
            className="min-h-11 content-center font-medium underline underline-offset-2 sm:min-h-8"
            to="/settings/scheduled-tasks"
            hash="workflows-beta"
            search={{ environmentId }}
            target="_blank"
            rel="noopener"
          >
            {say("打开工作流设置", "Open workflow settings")}
          </Link>
        </div>
      )}
      {missing.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span>{say(`缺少 ${missing.length} 个岗位`, `${missing.length} unavailable roles`)}</span>
          {repairTeam && canWrite && (
            <Button size="sm-touch" variant="outline" onClick={repairTeam}>
              <UserRoundCogIcon />
              {say("调整团队分工", "Repair assignments")}
            </Button>
          )}
        </div>
      )}
      {modelIssueGroups.map(([issue, entries]) => (
        <div key={issue} className="grid min-w-0 gap-1 text-sm">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span>{issue}</span>
            <Link
              className="min-h-11 content-center font-medium underline underline-offset-2 sm:min-h-8"
              to="/settings/providers"
              search={{ environmentId }}
              target="_blank"
              rel="noopener"
            >
              <SettingsIcon className="me-1 inline size-3.5" />
              {say("连接模型", "Connect model")}
            </Link>
          </div>
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {entries.map(({ role }) => role.name).join(" · ")}
          </p>
        </div>
      ))}
      {otherIssues.map(({ role, issue }) => (
        <p key={role.id} className="text-sm wrap-anywhere">
          <span className="font-medium">{role.name}</span>
          <span className="text-muted-foreground"> · {issue}</span>
        </p>
      ))}
      {recheck && blocked && (
        <div>
          <Button size="sm-touch" variant="ghost-muted" onClick={recheck}>
            <RefreshCwIcon className="size-4" />
            {say("重新检查", "Recheck")}
          </Button>
        </div>
      )}
      {showSaveNote && (
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {blocked
            ? say(
                "仍可保存配置，但暂不能执行；保存不会启动任务。",
                "You can save this configuration, but it cannot run yet. Saving does not start work.",
              )
            : say(
                "仅保存配置，不会启动任务。",
                "Saving stores this configuration only. No work starts.",
              )}
        </p>
      )}
    </section>
  );
}
