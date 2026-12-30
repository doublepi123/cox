import type { EnvironmentId, ProjectId, TaskRole } from "@t3tools/contracts";
import { PlusIcon, SettingsIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useTranslation } from "~/i18n";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { AgentDirectory, type AgentGroup, useAgentOptions } from "./AgentDirectory";
import { AgentEditor, canAddAgent } from "./AgentEditor";
import { AgentTeamPreview } from "./AgentTeamPreview";
import { useAgentDirectory } from "./useAgentDirectory";

type Edit = {
  initial: TaskRole | null;
  scope: AgentGroup["scope"];
  revision: string;
};

export function AgentManager({
  environmentId,
  projectId,
  openProviders,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  openProviders?: () => void;
}) {
  const { t } = useTranslation();
  const directory = useAgentDirectory(environmentId, projectId);
  const { local, globals, revision, loading, error, saving, canWrite, canWriteGlobal } = directory;
  const [edit, setEdit] = useState<Edit | null>(null);
  const [preview, setPreview] = useState(false);
  const [removeError, setRemoveError] = useState("");
  useHistoryBackDismiss(edit !== null, () => setEdit(null));
  const groups: AgentGroup[] = [];
  if (projectId !== null)
    groups.push({ scope: "project", label: t("Project"), roles: local, canWrite });
  groups.push({ scope: "global", label: t("Global"), roles: globals, canWrite: canWriteGlobal });
  const roster = useAgentOptions(
    environmentId,
    projectId,
    groups.flatMap((g) => g.roles),
  );
  const first = groups.find(canAddAgent);
  const writable = groups.some((g) => g.canWrite);
  const refresh = () => {
    setRemoveError("");
    directory.refresh();
  };
  const startEdit = (group: AgentGroup, initial: TaskRole | null) => {
    setRemoveError("");
    setEdit({ initial, scope: group.scope, revision });
  };
  const remove = async (group: AgentGroup, role: TaskRole) => {
    const message =
      group.scope === "global"
        ? t("Delete {name} from all projects?", { name: role.name })
        : t("Delete {name} from this project?", { name: role.name });
    if (!(await requestConfirmDialog(message, { variant: "destructive" }))) return;
    setRemoveError("");
    try {
      await directory.remove(role, group.scope, revision);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : t("Could not delete agent."));
    }
  };
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-5 p-4 sm:p-6">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner size="md" /> {t("Loading…")}
          </div>
        ) : error ? (
          <div className="grid justify-items-center gap-3 py-8 text-sm">
            <p role="alert" className="text-destructive-foreground wrap-anywhere">
              {error}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t("Retry")}
            </Button>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <UsersRoundIcon className="size-4 text-muted-foreground" />
                {t("Team")} <Badge variant="secondary">{roster.roles.length}</Badge>
                {!writable && <Badge variant="outline">{t("Read-only")}</Badge>}
              </div>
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
                  onClick={refresh}
                >
                  <RefreshIcon />
                </Button>
                {canWriteGlobal && (
                  <Button
                    size="touch"
                    variant="outline"
                    aria-label={t("Preview default team")}
                    disabled={saving}
                    onClick={() => {
                      setRemoveError("");
                      setPreview(true);
                    }}
                  >
                    {t("Default team")}
                  </Button>
                )}
                {writable && (
                  <Button
                    size="touch"
                    disabled={!first || saving}
                    onClick={() => first && startEdit(first, null)}
                  >
                    <PlusIcon /> {t("Add agent")}
                  </Button>
                )}
              </div>
            </div>
            {removeError && (
              <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
                {removeError}
              </p>
            )}
            {writable && !first && (
              <p className="text-sm text-muted-foreground">{t("Agent limit reached.")}</p>
            )}
            {!roster.roles.length && (
              <Empty size="compact">
                <EmptyMedia variant="icon">
                  <UsersRoundIcon />
                </EmptyMedia>
                <EmptyHeader>
                  <EmptyTitle>{t("No agents yet")}</EmptyTitle>
                  <EmptyDescription>
                    {t("Give an agent a name, a model and instructions, then assign it to tasks.")}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            {groups.map(
              (group) =>
                group.roles.length > 0 && (
                  <AgentDirectory
                    key={group.scope}
                    group={group}
                    roster={roster}
                    busy={saving}
                    edit={(role) => startEdit(group, role)}
                    remove={(role) => void remove(group, role)}
                  />
                ),
            )}
          </>
        )}
      </div>
      {preview && (
        <AgentTeamPreview
          environmentId={environmentId}
          directory={directory}
          close={() => setPreview(false)}
        />
      )}
      {edit && (
        <AgentEditor
          initial={edit.initial}
          initialScope={edit.scope}
          groups={groups}
          roster={roster}
          saving={saving}
          close={() => setEdit(null)}
          save={(role, scope) => directory.save(role, scope, edit.revision)}
        />
      )}
    </div>
  );
}
