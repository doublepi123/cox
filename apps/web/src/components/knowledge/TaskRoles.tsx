import type { KnowledgeEntry, TaskRole } from "@t3tools/contracts";
import { UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { useAgentOptions } from "./AgentDirectory";
import { taskSelect } from "./AgentEditor";
import { AgentManager } from "./AgentManager";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

export { taskSelect, useAgentOptions };

export function useTaskRoster({ environmentId, projectId, data }: KnowledgeSectionProps) {
  const { t } = useTranslation();
  const roster = useAgentOptions(environmentId, projectId, [
    ...(data.taskRoles ?? []),
    ...(data.globalTaskRoles ?? []),
  ]);
  const scopeFor = (id: string) =>
    data.taskRoles?.some((role) => role.id === id) ? t("Project") : t("Global");
  return { ...roster, scopeFor };
}

export type TaskRoster = ReturnType<typeof useTaskRoster>;

export function TeamOptions({ data }: Pick<KnowledgeSectionProps, "data">) {
  const { t, language } = useTranslation();
  const teams = [...(data.teams ?? []), ...(data.globalTeams ?? [])];
  if (!teams.length) return null;
  return (
    <optgroup label={language === "zh" ? "团队" : "Teams"}>
      {teams.map((team) => (
        <option key={team.id} value={`team:${team.id}`}>
          {team.name} · {data.teams?.includes(team) ? t("Project") : t("Global")}
          {team.isDefault ? ` · ${t("Default")}` : ""}
        </option>
      ))}
    </optgroup>
  );
}

export function TaskRoles({
  section,
  todo,
  roster,
  request,
}: {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  roster: TaskRoster;
  request: (role: TaskRole, text?: string) => void;
}) {
  const { t } = useTranslation();
  const { roles, scopeFor } = roster;
  const { environmentId, projectId, data, canWrite, saving } = section;
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState("");
  useHistoryBackDismiss(managing, () => setManaging(false));
  const ownerId = todo.task?.ownerId;
  const teamId = todo.task?.ownerTeamId;
  const team = [...(data.teams ?? []), ...(data.globalTeams ?? [])].find(
    (item) => item.id === teamId,
  );
  const owner = roles.find((r) => r.id === ownerId);
  const issue = owner && roster.issueFor(owner);
  const shortcuts = roles.flatMap((role) => role.shortcuts.map((action) => ({ role, action })));
  const quickActions = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {shortcuts.map(({ role, action }) => (
        <Button
          key={JSON.stringify([role.id, action.id])}
          variant="outline"
          size="sm-touch"
          shrink
          disabled={saving}
          title={action.text}
          onClick={() => request(role, action.text)}
        >
          <span className="truncate">
            @{role.name} · {action.name}
            {roles.some((other) => other.id !== role.id && other.name === role.name) && (
              <> · {scopeFor(role.id)}</>
            )}
          </span>
        </Button>
      ))}
    </div>
  );
  const assign = async (id: string) => {
    setError("");
    try {
      await section.mutate(
        {
          type: "task",
          action: "owner",
          id: todo.id,
          ...(id.startsWith("team:")
            ? { roleId: null, teamId: id.slice(5) }
            : { roleId: id || null }),
        },
        data.revision,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not update task."));
    }
  };
  return (
    <>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
            <span className="shrink-0 text-sm">{t("Task owner")}</span>
            <select
              className={`${taskSelect} flex-1`}
              disabled={saving || !canWrite}
              value={teamId ? `team:${teamId}` : (ownerId ?? "")}
              onChange={(e) => void assign(e.target.value)}
            >
              <option value="">{t("Unassigned")}</option>
              {teamId && !team && (
                <option value={`team:${teamId}`} disabled>
                  {t("Unavailable")}
                </option>
              )}
              <TeamOptions data={data} />
              {ownerId && !owner && (
                <option value={ownerId} disabled>
                  {t("Unavailable")}
                </option>
              )}
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  @{r.name} · {scopeFor(r.id)}
                  {!roster.resolve(r) && <> · {t("Unavailable")}</>}
                </option>
              ))}
            </select>
          </label>
          {owner && canWrite && (
            <Button
              variant="outline"
              size="sm-touch"
              shrink
              disabled={saving}
              onClick={() => request(owner)}
            >
              <span className="truncate">@{owner.name}</span>
            </Button>
          )}
          <Button
            size="sm-touch"
            variant="outline"
            disabled={saving}
            onClick={() => setManaging(true)}
          >
            <UsersRoundIcon /> {t("Teams")}
          </Button>
        </div>
        {owner && (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {roster.modelLabel(owner)}
            {issue && <span className="text-warning-foreground"> · {issue}</span>}
          </p>
        )}
      </div>
      {canWrite &&
        shortcuts.length > 0 &&
        (shortcuts.length > 2 ? (
          <details className="min-w-0 border-y py-2">
            <summary className="min-h-11 cursor-pointer py-2 text-sm wrap-anywhere sm:min-h-7 sm:py-1">
              {t("Agent quick actions")} ({shortcuts.length})
            </summary>
            <div className="pt-2">{quickActions}</div>
          </details>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground max-sm:basis-full">
              {t("Agent quick actions")}
            </span>
            {quickActions}
          </div>
        ))}
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
      {managing && (
        <Dialog open onOpenChange={setManaging}>
          <DialogPopup width="3xl" clipped>
            <DialogHeader>
              <DialogTitle>{t("Teams")}</DialogTitle>
            </DialogHeader>
            <AgentManager
              key={JSON.stringify([environmentId, projectId])}
              environmentId={environmentId}
              projectId={projectId}
            />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
