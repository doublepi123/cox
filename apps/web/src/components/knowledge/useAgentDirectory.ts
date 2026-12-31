import { RegistryContext } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type AgentDirectoryWrite,
  type EnvironmentId,
  type ProjectId,
  type TaskRole,
  type TeamProfile,
} from "@t3tools/contracts";
import { useContext, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import {
  agentDirectory,
  editAgent,
  projectKnowledgeQuery,
  useKnowledgeReadPermission,
  useTaskWritePermission,
} from "./useProjectKnowledge";

export function useAgentDirectory(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const registry = useContext(RegistryContext);
  const { t } = useTranslation();
  const readable = useKnowledgeReadPermission(environmentId);
  const canWrite = useTaskWritePermission(environmentId);
  const settings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const projects = useProjects();
  const target = projectId ? { projectId } : {};
  const query = agentDirectory({ environmentId, input: target });
  const view = useEnvironmentQuery(readable ? query : null);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const write = async (
    scope: AgentDirectoryWrite["scope"],
    revision: string,
    changes: readonly AgentDirectoryWrite["change"][],
  ) => {
    if (lock.current || !canWrite || (scope === "global" && !settings))
      throw new Error(t("Could not save agent."));
    lock.current = true;
    setSaving(true);
    const applyChanges = async () => {
      let current = revision;
      let saved = 0;
      for (const change of changes) {
        const result = await editAgent.run(registry, {
          environmentId,
          input: { ...target, scope, revision: current, change },
        });
        if (result._tag === "Failure") {
          const message = t(formatEnvironmentQueryError(result.cause));
          if (changes.length === 1) throw new Error(message);
          const progress = t("{count} agents saved. Refresh the team before trying again.", {
            count: saved,
          });
          throw new Error(`${message} ${progress}`);
        }
        current = result.value.revision;
        saved++;
      }
    };
    await applyChanges().finally(() => {
      lock.current = false;
      setSaving(false);
      registry.refresh(query);
      if (scope === "global" && projectId)
        registry.refresh(agentDirectory({ environmentId, input: {} }));
      for (const project of projects) {
        if (project.environmentId !== environmentId || project.archivedAt) continue;
        if (project.id !== projectId && scope !== "global") continue;
        registry.refresh(projectKnowledgeQuery(environmentId, project.id));
        if (project.id !== projectId)
          registry.refresh(agentDirectory({ environmentId, input: { projectId: project.id } }));
      }
    });
  };
  return {
    local: view.data?.local ?? [],
    globals: view.data?.globals ?? [],
    teams: view.data?.teams ?? [],
    globalTeams: view.data?.globalTeams ?? [],
    revision: view.data?.revision ?? "",
    loading: readable && !view.data && !view.error,
    error: readable ? view.error : t("You do not have permission to read project knowledge."),
    saving,
    canWrite,
    canWriteGlobal: canWrite && settings,
    refresh: view.refresh,
    save: (role: TaskRole, scope: AgentDirectoryWrite["scope"], revision: string) =>
      write(scope, revision, [{ type: "save", role }]),
    remove: (role: TaskRole, scope: AgentDirectoryWrite["scope"], revision: string) =>
      write(scope, revision, [{ type: "remove", roleId: role.id }]),
    saveTeam: (
      team: TeamProfile,
      scope: AgentDirectoryWrite["scope"],
      revision: string,
      roles?: readonly TaskRole[],
    ) =>
      write(scope, revision, [
        roles?.length ? { type: "saveTeam", team, roles } : { type: "saveTeam", team },
      ]),
    removeTeam: (teamId: string, scope: AgentDirectoryWrite["scope"], revision: string) =>
      write(scope, revision, [{ type: "removeTeam", teamId }]),
  };
}
