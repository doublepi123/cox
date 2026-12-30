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
  const owner = roles.find((r) => r.id === ownerId);
  const issue = owner && roster.issueFor(owner);
  const assign = async (id: string) => {
    setError("");
    try {
      await section.mutate(
        { type: "task", action: "owner", id: todo.id, roleId: id || null },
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
              value={ownerId ?? ""}
              onChange={(e) => void assign(e.target.value)}
            >
              <option value="">{t("Unassigned")}</option>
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
            <UsersRoundIcon /> {t("Manage agents")}
          </Button>
        </div>
        {owner && (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {roster.modelLabel(owner)}
            {issue && <span className="text-warning-foreground"> · {issue}</span>}
          </p>
        )}
      </div>
      {canWrite && roles.some((r) => r.shortcuts.length > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground max-sm:basis-full">
            {t("Agent quick actions")}
          </span>
          {roles.flatMap((r) =>
            r.shortcuts.map((action) => (
              <Button
                key={JSON.stringify([r.id, action.id])}
                variant="outline"
                size="sm-touch"
                shrink
                disabled={saving}
                title={action.text}
                onClick={() => request(r, action.text)}
              >
                <span className="truncate">
                  @{r.name} · {action.name}
                  {roles.some((other) => other.id !== r.id && other.name === r.name) && (
                    <> · {scopeFor(r.id)}</>
                  )}
                </span>
              </Button>
            )),
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
      {managing && (
        <Dialog open onOpenChange={setManaging}>
          <DialogPopup width="3xl" clipped>
            <DialogHeader>
              <DialogTitle>{t("Manage agents")}</DialogTitle>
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
