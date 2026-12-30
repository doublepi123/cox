import { RegistryContext } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type AgentDirectoryWrite,
  type EnvironmentId,
  type ProjectId,
  type TaskRole,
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
    change: AgentDirectoryWrite["change"],
  ) => {
    if (lock.current || !canWrite || (scope === "global" && !settings))
      throw new Error(t("Could not save agent."));
    lock.current = true;
    setSaving(true);
    try {
      const result = await editAgent.run(registry, {
        environmentId,
        input: { ...target, scope, revision, change },
      });
      if (result._tag === "Failure") {
        const message = formatEnvironmentQueryError(result.cause);
        throw new Error(t(message));
      }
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
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return {
    local: view.data?.local ?? [],
    globals: view.data?.globals ?? [],
    revision: view.data?.revision ?? "",
    loading: readable && !view.data && !view.error,
    error: readable ? view.error : t("You do not have permission to read project knowledge."),
    saving,
    canWrite,
    canWriteGlobal: canWrite && settings,
    refresh: view.refresh,
    save: (role: TaskRole, scope: AgentDirectoryWrite["scope"], revision: string) =>
      write(scope, revision, { type: "save", role }),
    remove: (role: TaskRole, scope: AgentDirectoryWrite["scope"], revision: string) =>
      write(scope, revision, { type: "remove", roleId: role.id }),
  };
}
