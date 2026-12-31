import type { EnvironmentId, TaskRole } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { PencilIcon, Trash2Icon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useTranslation } from "~/i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { copy, type TeamGroup, type TeamScope } from "./TeamManagerData";
import type { useAgentOptions } from "./AgentDirectory";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { roleModelUnavailable } from "./TeamReadiness";

export function TeamManagerMembers({
  environmentId,
  groups,
  roster,
  saving,
  revision,
  edit,
  remove,
}: {
  readonly environmentId: EnvironmentId;
  readonly groups: readonly TeamGroup[];
  readonly roster: ReturnType<typeof useAgentOptions>;
  readonly saving: boolean;
  readonly revision: string;
  readonly edit: (role: TaskRole, group: TeamGroup) => void;
  readonly remove: (role: TaskRole, scope: TeamScope, revision: string) => Promise<void>;
}) {
  const { t, language } = useTranslation();
  const [error, setError] = useState("");
  const say = (zh: string, en: string) => copy(language, zh, en);
  const deleteRole = async (group: TeamGroup, role: TaskRole) => {
    const message =
      group.scope === "global"
        ? say(`从所有项目删除成员“${role.name}”？`, `Delete “${role.name}” from all projects?`)
        : say(`从此项目删除成员“${role.name}”？`, `Delete “${role.name}” from this project?`);
    if (!(await requestConfirmDialog(message, { variant: "destructive" }))) return;
    setError("");
    try {
      await remove(role, group.scope, revision);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : say("无法删除成员。", "Could not delete the member."),
      );
    }
  };
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
      {!groups.some((group) => group.roles.length) && (
        <Empty size="compact">
          <EmptyMedia variant="icon">
            <UsersRoundIcon />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{say("还没有成员", "No members yet")}</EmptyTitle>
            <EmptyDescription>
              {say(
                "添加一个岗位名称和职责，即可用于多个团队。",
                "Add a job name and its responsibilities to reuse it across teams.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {groups.map(
        (group) =>
          group.roles.length > 0 && (
            <section key={group.scope} className="grid min-w-0 gap-2" aria-label={group.label}>
              <h2 className="flex items-center gap-2 text-sm font-medium">
                {group.label}
                <Badge variant="secondary">{group.roles.length}</Badge>
                {!group.canWrite && <Badge variant="outline">{t("Read-only")}</Badge>}
              </h2>
              <ul className="min-w-0 divide-y rounded-xl border bg-card">
                {group.roles.map((role) => {
                  const issue = roster.issueFor(role);
                  const used = groups.reduce(
                    (count, item) =>
                      count +
                      item.teams.filter(
                        (team) =>
                          team.leadId === role.id ||
                          team.members.some((member) => member.roleId === role.id),
                      ).length,
                    0,
                  );
                  return (
                    <li key={role.id} className="flex min-w-0 items-start gap-3 p-3 sm:p-4">
                      <div className="grid min-w-0 flex-1 gap-1.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">
                            {role.name}
                          </h3>
                          {used > 0 && (
                            <Badge variant="secondary">
                              {say(`${used} 个团队使用`, `Used by ${used} teams`)}
                            </Badge>
                          )}
                        </div>
                        {role.instructions.trim() && (
                          <p className="line-clamp-2 text-sm wrap-anywhere">
                            {role.instructions.trim().split(/[\n。]/u, 1)[0]}
                          </p>
                        )}
                        <p className="text-xs text-muted-foreground wrap-anywhere">
                          {roster.modelLabel(role)} · {t(runtimeModeConfig[role.runtimeMode].label)}
                        </p>
                        {issue && (
                          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                            <p className="text-xs text-warning-foreground wrap-anywhere">{issue}</p>
                            {roleModelUnavailable(roster, role) && (
                              <Link
                                className="min-h-11 content-center text-xs font-medium underline underline-offset-2 sm:min-h-8"
                                to="/settings/providers"
                                search={{ environmentId }}
                                target="_blank"
                                rel="noopener"
                              >
                                {say("连接模型", "Connect model")}
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                      {group.canWrite && (
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="icon"
                            variant="ghost-muted"
                            aria-label={say(`编辑 ${role.name}`, `Edit ${role.name}`)}
                            disabled={saving}
                            onClick={() => edit(role, group)}
                          >
                            <PencilIcon />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost-destructive"
                            aria-label={say(`删除 ${role.name}`, `Delete ${role.name}`)}
                            title={
                              used
                                ? say(
                                    "请先从团队中移除此成员",
                                    "Remove this member from teams first",
                                  )
                                : t("Delete")
                            }
                            disabled={saving || used > 0}
                            onClick={() => void deleteRole(group, role)}
                          >
                            <Trash2Icon />
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ),
      )}
    </>
  );
}
