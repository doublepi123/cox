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
import { FolderIcon, GlobeIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "~/providerInstances";
import { useProject } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { specialists } from "./AgentSpecialists";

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

export function AgentDirectory({
  group,
  roster,
  busy,
  edit,
  remove,
}: {
  group: AgentGroup;
  roster: ReturnType<typeof useAgentOptions>;
  busy: boolean;
  edit: (role: TaskRole) => void;
  remove: (role: TaskRole) => void;
}) {
  const { t } = useTranslation();
  const Icon = group.scope === "global" ? GlobeIcon : FolderIcon;
  return (
    <section className="grid min-w-0 gap-2" aria-label={group.label}>
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <Icon className="size-4 text-muted-foreground" />
        {group.label}
        <Badge variant="secondary">{group.roles.length}</Badge>
        {!group.canWrite && <Badge variant="outline">{t("Read-only")}</Badge>}
      </h2>
      <ul className="min-w-0 divide-y rounded-xl border bg-card">
        {group.roles.map((role) => {
          const issue = roster.issueFor(role);
          const specialty = role.specialty ? t(specialists[role.specialty].title) : null;
          return (
            <li key={role.id} className="flex min-w-0 items-start gap-2 p-3 sm:gap-3 sm:p-4">
              <span
                aria-hidden
                className="hidden size-9 shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-muted-foreground sm:flex"
              >
                {Array.from(role.name.trim())[0]?.toUpperCase()}
              </span>
              <div className="grid min-w-0 flex-1 gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{role.name}</h3>
                  <Badge variant={issue ? "warning" : "success"}>
                    {issue ? t("Unavailable") : t("Available")}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  {specialty && specialty !== role.name ? `${specialty} · ` : null}
                  {roster.modelLabel(role)}
                  {role.fallbacks?.length
                    ? ` · ${t("Fallback models: {count}", { count: role.fallbacks.length })}`
                    : null}
                  {role.skills === "all"
                    ? ` · ${t("All skills")}`
                    : role.skills.length
                      ? ` · ${t("{count} pinned skills", { count: role.skills.length })}`
                      : null}
                </p>
                {role.instructions.trim() && (
                  <p
                    className="line-clamp-3 text-sm whitespace-pre-line wrap-anywhere"
                    title={role.instructions}
                  >
                    {role.instructions}
                  </p>
                )}
                {issue && <p className="text-xs text-warning-foreground wrap-anywhere">{issue}</p>}
              </div>
              {group.canWrite && (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost-muted"
                    aria-label={t("Edit {name}", { name: role.name })}
                    title={t("Edit")}
                    disabled={busy}
                    onClick={() => edit(role)}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost-destructive"
                    aria-label={t("Delete {name}", { name: role.name })}
                    title={t("Delete")}
                    disabled={busy}
                    onClick={() => remove(role)}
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
  );
}
