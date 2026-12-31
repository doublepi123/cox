import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { formatSelectedEffort } from "@t3tools/client-runtime/state/thread-execution";
import {
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type TaskRole,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "~/providerInstances";
import { useProject } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";

export type AgentGroup = {
  scope: "project" | "global";
  label: string;
  roles: readonly TaskRole[];
  canWrite: boolean;
};

export function useAgentOptions(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  roles: readonly TaskRole[],
) {
  const { t } = useTranslation();
  const project = useProject(projectId === null ? null : scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const agents = entries.filter(
    (entry) =>
      isProviderInstancePickerReady(entry) &&
      entry.installed &&
      entry.snapshot.auth.status !== "unauthenticated",
  );
  const preferred = scheduledTaskDefaultModel({ settings, providers }, project);
  const git = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const choices = getCustomModelOptionsByInstance(settings, providers);
  const modelsFor = (id: ModelSelection["instanceId"]) =>
    (choices.get(id) ?? []).filter((m) => !m.isUnavailable);
  const defaultFor = (id: ModelSelection["instanceId"]) => {
    const models = modelsFor(id).filter((m) => !m.isLegacy);
    if (preferred?.instanceId === id && models.some((m) => m.slug === preferred.model))
      return preferred;
    const model = models.find((m) => m.isDefault) ?? models[0];
    return model ? createModelSelection(id, model.slug) : null;
  };
  const newAgentModel = () => {
    const candidates = agents.flatMap(({ instanceId, driverKind }) => {
      const model = defaultFor(instanceId);
      return model ? [{ driverKind, model }] : [];
    });
    const codex = candidates.filter((choice) => choice.driverKind === "codex");
    const selected =
      codex.find(({ model }) => model.instanceId === preferred?.instanceId) ?? codex[0];
    if (selected) return selected.model;
    const inherits = candidates.some(
      ({ model }) => model.instanceId === preferred?.instanceId && model.model === preferred.model,
    );
    return inherits ? null : (candidates[0]?.model ?? null);
  };
  const skillsFor = (id: ModelSelection["instanceId"]) => {
    const source = agents.find((a) => a.instanceId === id)?.snapshot;
    return (
      source?.workspaceSnapshots?.find((s) => s.cwd === project?.workspaceRoot)?.skills ??
      source?.skills ??
      []
    ).filter((s) => s.enabled && s.userInvocable !== false && !s.userInvocationOnly);
  };
  const issueFor = (role: TaskRole) => {
    const model = role.model ?? preferred;
    if (!model) return agents.length ? t("No models available") : t("No providers available");
    const agent = agents.find((a) => a.instanceId === model.instanceId);
    if (!agent) return t("Provider unavailable");
    if (!modelsFor(model.instanceId).some((m) => m.slug === model.model))
      return t("Model unavailable");
    if (role.worktree && !git) return t("You don't have permission to create worktrees.");
    if (
      !resolveCompatibleRuntimeMode(
        role.runtimeMode,
        agent.snapshot.supportedRuntimeModes,
      ).modes.includes(role.runtimeMode)
    ) {
      return t("This provider does not support the selected permission mode.");
    }
    if (role.skills === "all" || !role.skills.length) return null;
    const skills = skillsFor(model.instanceId);
    const missing = role.skills.filter((name) => !skills.some((s) => s.name === name));
    return missing.length
      ? t("Unavailable skills: {skills}", { skills: missing.join(", ") })
      : null;
  };
  const resolve = (role: TaskRole) => (issueFor(role) ? null : (role.model ?? preferred));
  const resolveForDispatch = (role: TaskRole) => {
    const issue = issueFor(role);
    if (issue) throw new Error(`${role.name} · ${issue}`);
    return role.model ?? preferred;
  };
  const defaultLabel = projectId === null ? t("Default") : t("Project default");
  const providerLabel = (id: ModelSelection["instanceId"]) =>
    entries.find((entry) => entry.instanceId === id)?.displayName ??
    (Object.hasOwn(settings.providerInstances, id)
      ? settings.providerInstances[id]?.displayName?.trim() || id
      : id);
  const modelLabel = (role: TaskRole) => {
    const model = role.model ?? preferred;
    if (!model) return defaultLabel;
    const provider = entries.find((a) => a.instanceId === model.instanceId);
    const choice = choices.get(model.instanceId)?.find((m) => m.slug === model.model);
    const effort = formatSelectedEffort(
      model,
      provider?.models.find((m) => m.slug === model.model)?.capabilities?.optionDescriptors,
    );
    return [
      providerLabel(model.instanceId),
      choice?.name ?? model.model,
      ...(effort ? [effort] : []),
      ...(!role.model ? [defaultLabel] : []),
    ].join(" · ");
  };
  return {
    agents,
    preferred,
    project,
    roles,
    resolve,
    resolveForDispatch,
    skillsFor,
    modelsFor,
    defaultFor,
    newAgentModel,
    git,
    defaultLabel,
    providerLabel,
    modelLabel,
    issueFor,
  };
}
