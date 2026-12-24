import {
  type ProviderInstanceConfig,
  type ServerProviderModel,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  modelServiceDefaultRuntimeId,
  modelServiceReasoningDescriptor,
  modelServiceSourceLabels,
  modelServiceTargetName,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";
import { ChevronDownIcon, WandSparklesIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import {
  OmpGroup,
  OmpOptionalNumber,
  OmpSubheading,
  OmpTriStateSelect,
  OmpVersionGateNote,
} from "./OmpSettingControls";
import { OmpPresetEditor } from "./OmpPresetEditor";
import { OmpRecommendationDialog } from "./OmpRecommendationDialog";
import {
  OmpFallbackEditor,
  OmpRoleRow,
  OMP_SELECT_CLASS_NAME,
  type OmpRoleModel,
} from "./OmpRoleRow";
import {
  applyOmpRoleRecommendations,
  applyOmpSettings,
  changedOmpSettingsCount,
  emptyOmpSettings,
  inheritedOmpRecursionDepth,
  OMP_BUNDLED_AGENTS,
  OMP_EDIT_MODES,
  OMP_MEMORY_BACKENDS,
  OMP_MODEL_ROLES,
  OMP_VERSION_GATED_SETTINGS,
  ompAutomaticRoleRecommendations,
  ompConfigurationKey,
  ompRecommendationCatalog,
  ompRoleInheritancePath,
  ompRoleReferenceCycles,
  ompRoleRecommendations,
  ompSelectorModel,
  ompVersionGate,
  parseOmpSelector,
  readOmpSettings,
  resolveOmpInheritedRoleModel,
  withoutOmpKey,
  type OmpSettingsDraft,
} from "./ompSettings.logic";

const COMMON_ROLES = ["default", "smol", "slow", "plan", "task", "vision", "advisor"] as const;
const SECONDARY_ROLES = ["commit", "tiny", "memory", "widget", "judge"] as const;
const SPECIALISED_ROLES = ["image", "web"] as const;
const BUNDLED_AGENT_ROLES = new Map([
  ["task", "task"],
  ["sonic", "smol"],
  ["scout", "smol"],
  ["reviewer", "slow"],
]);
const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

const ROLE_INFO: Record<string, { readonly title: string; readonly description: string }> = {
  default: {
    title: "Main responses",
    description: "Coordinates the work and writes most replies.",
  },
  smol: { title: "Fast model", description: "Small jobs that benefit from a fast model." },
  slow: { title: "Deep reasoning", description: "Difficult work that can take longer." },
  plan: { title: "Planning", description: "Breaks down work before implementation." },
  task: { title: "Delegated tasks", description: "Handles coding work passed to subagents." },
  vision: { title: "Visual understanding", description: "Reads screenshots and other images." },
  advisor: { title: "Advisor", description: "Provides second-opinion guidance." },
  commit: { title: "Commit messages", description: "Summarizes changes for version control." },
  tiny: { title: "Tiny tasks", description: "Very small edits and formatting jobs." },
  memory: {
    title: "Memory maintenance",
    description: "Organizes information kept between sessions.",
  },
  widget: { title: "Widgets", description: "Supports small interface elements." },
  judge: { title: "Judge", description: "Compares and evaluates candidate results." },
  image: { title: "Image generation", description: "Creates or edits images." },
  web: { title: "Web research", description: "Finds and reads information online." },
};

function configuredCount(
  draft: OmpSettingsDraft,
  keys: readonly (keyof OmpSettingsDraft)[],
): number {
  return keys.filter((key) => draft[key] !== undefined).length;
}

function readDefaultModel(instance: ProviderInstanceConfig): string | undefined {
  if (!instance.config || typeof instance.config !== "object") return undefined;
  const value: unknown = Reflect.get(instance.config, "model");
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function validFallbacks(draft: OmpSettingsDraft, modelSlugs: readonly string[]): boolean {
  return Object.entries(draft.roleFallbacks).every(([role, entries]) => {
    if (entries.length > 8) return false;
    const targets = entries.map((entry) => parseOmpSelector(entry, modelSlugs)?.target ?? entry);
    return (
      targets.every(Boolean) &&
      new Set(targets).size === targets.length &&
      !targets.includes(ompSelectorModel(draft.roleModels[role] ?? "", modelSlugs) ?? "")
    );
  });
}

function validNumbers(draft: OmpSettingsDraft): boolean {
  return (
    (draft.taskMaxConcurrency === undefined ||
      (Number.isInteger(draft.taskMaxConcurrency) && draft.taskMaxConcurrency >= 0)) &&
    (draft.taskMaxRecursionDepth === undefined ||
      (Number.isInteger(draft.taskMaxRecursionDepth) &&
        draft.taskMaxRecursionDepth >= -1 &&
        draft.taskMaxRecursionDepth <= 4)) &&
    (draft.compactionThresholdPercent === undefined ||
      (draft.compactionThresholdPercent >= 0 && draft.compactionThresholdPercent <= 100)) &&
    (draft.compactionKeepRecentTokens === undefined ||
      (Number.isInteger(draft.compactionKeepRecentTokens) &&
        draft.compactionKeepRecentTokens >= 0)) &&
    (draft.mcpNamespaceThreshold === undefined ||
      (Number.isInteger(draft.mcpNamespaceThreshold) && draft.mcpNamespaceThreshold >= 0))
  );
}

export function OmpSettingsSection({
  instance,
  savedInstance = instance,
  models,
  ompVersion,
  readOnly,
  canSave = true,
  onSavingChange,
  onReset,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly savedInstance?: ProviderInstanceConfig | undefined;
  readonly models: readonly OmpRoleModel[];
  readonly ompVersion?: string | null | undefined;
  readonly readOnly: boolean;
  readonly canSave?: boolean | undefined;
  readonly onSavingChange?: ((saving: boolean) => void) | undefined;
  readonly onReset?: (() => void) | undefined;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
}) {
  const { t } = useTranslation();
  const managed = instance.modelService !== undefined;
  const [draft, setDraft] = useState(() => readOmpSettings(instance.config));
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflict] = useState(false);
  const [roleName, setRoleName] = useState("");
  const [agentName, setAgentName] = useState("");
  const [recommendationPreviewOpen, setRecommendationPreviewOpen] = useState(false);
  const [showMoreRoles, setShowMoreRoles] = useState(false);
  const savedDraft = readOmpSettings(savedInstance.config);
  const sourceKey = ompConfigurationKey(savedInstance.modelService, savedDraft);
  const [baseline, setBaseline] = useState(sourceKey);
  const [source, setSource] = useState(sourceKey);
  const [snapshot, setSnapshot] = useState(savedInstance);
  const currentKey = ompConfigurationKey(instance.modelService, draft);
  const dirty = currentKey !== baseline;
  if (source !== sourceKey) {
    setSource(sourceKey);
    setSnapshot(savedInstance);
    setBaseline(sourceKey);
    if (dirty && !saving && sourceKey !== currentKey) setConflict(true);
    if (!dirty) setDraft(readOmpSettings(savedInstance.config));
  }
  const updateDraft = (next: OmpSettingsDraft) => {
    setDraft(next);
    setSaveStatus("idle");
  };
  const patchDraft = (patch: Partial<OmpSettingsDraft>) => updateDraft({ ...draft, ...patch });
  const disabled = readOnly || saving;
  const customRoles = Object.keys(draft.roleModels).filter(
    (role) => !(OMP_MODEL_ROLES as readonly string[]).includes(role),
  );
  const roleNames = [...OMP_MODEL_ROLES, ...customRoles];
  const bundledAgents = OMP_BUNDLED_AGENTS.filter(
    (agent) => agent !== "seance" || ompVersionGate(ompVersion, "18.20.3"),
  );
  const agentNames = [...new Set([...bundledAgents, ...Object.keys(draft.agentModels)])];
  const modelSlugs = models.map((model) => model.slug);
  const cycleRoles = ompRoleReferenceCycles(draft.roleModels);
  const invalid = cycleRoles.size > 0 || !validFallbacks(draft, modelSlugs) || !validNumbers(draft);
  const modelPresetGate = ompVersionGate(ompVersion, OMP_VERSION_GATED_SETTINGS.modelPreset);
  const mcpGate = ompVersionGate(ompVersion, OMP_VERSION_GATED_SETTINGS.mcpNamespaceThreshold);
  const magicGate = ompVersionGate(ompVersion, OMP_VERSION_GATED_SETTINGS.magicEditMode);
  const capEffortGate = ompVersionGate(
    ompVersion,
    OMP_VERSION_GATED_SETTINGS.taskCapEffortAtParent,
  );
  const thinkingTitlesGate = ompVersionGate(ompVersion, OMP_VERSION_GATED_SETTINGS.thinkingTitles);
  const inheritedDepth = inheritedOmpRecursionDepth(ompVersion);
  const defaultId = instance.modelService
    ? modelServiceDefaultRuntimeId(instance.modelService)
    : undefined;
  const inheritedRoleModel = managed
    ? (models.find((model) => model.slug === `cox/${defaultId}`) ?? models[0])
    : undefined;
  const inheritedModel = managed ? inheritedRoleModel?.name : readDefaultModel(instance);
  const catalog = ompRecommendationCatalog(models, managed);
  const recommendations = managed
    ? ompAutomaticRoleRecommendations(catalog, {
        preferredServiceId: inheritedRoleModel?.serviceId,
      })
    : ompRoleRecommendations(catalog);
  const snapshotDraft = readOmpSettings(snapshot.config);
  const bindingChanged =
    JSON.stringify(instance.modelService ?? null) !== JSON.stringify(snapshot.modelService ?? null);
  const changeCount = changedOmpSettingsCount(snapshotDraft, draft) + (bindingChanged ? 1 : 0);
  const hasCustomization = changedOmpSettingsCount(emptyOmpSettings(), draft) > 0;
  const summary = (count: number) =>
    count > 0 ? t("{count} customized", { count }) : t("Using Oh My Pi defaults");
  const explicitRoleCount = Object.values(draft.roleModels).filter(Boolean).length;
  const changedRoleCount = [
    ...new Set([...Object.keys(snapshotDraft.roleModels), ...Object.keys(draft.roleModels)]),
  ].filter((role) => snapshotDraft.roleModels[role] !== draft.roleModels[role]).length;
  const roleGroupSummary =
    explicitRoleCount > 0
      ? summary(explicitRoleCount)
      : managed
        ? draft.autoRoleModels === false
          ? t("Automatic recommendations off")
          : t("Automatic recommendations on")
        : t("Let Oh My Pi decide for unset roles");
  const subagentCount =
    Object.values(draft.agentModels).filter(Boolean).length +
    configuredCount(draft, [
      "taskMaxConcurrency",
      "taskMaxRecursionDepth",
      "taskIsolation",
      "taskCapEffortAtParent",
    ]);
  const fallbackCount =
    Object.keys(draft.roleFallbacks).length +
    Object.keys(draft.modelPresets).length +
    (draft.modelPreset ? 1 : 0);
  const advisorCount = configuredCount(draft, ["advisorEnabled", "prewalkEnabled"]);
  const contextCount = configuredCount(draft, [
    "compactionEnabled",
    "compactionThresholdPercent",
    "compactionKeepRecentTokens",
    "memoryBackend",
  ]);
  const toolsCount = configuredCount(draft, [
    "editMode",
    "lspEnabled",
    "evalPython",
    "evalJavaScript",
    "mcpNamespaceThreshold",
    "thinkingTitles",
  ]);
  const setRoleSelector = (role: string, selector: string) =>
    patchDraft({ roleModels: { ...draft.roleModels, [role]: selector } });
  const setRoleFallbacks = (role: string, entries: string[] | undefined) => {
    const next =
      entries === undefined
        ? withoutOmpKey(draft.roleFallbacks, role)
        : { ...draft.roleFallbacks, [role]: entries };
    patchDraft({ roleFallbacks: next });
  };
  const roleTitle = (role: string) => {
    const info = ROLE_INFO[role];
    return info ? t(info.title) : role;
  };
  const modelLabel = (model: OmpRoleModel | undefined, fallback: string) => {
    if (!model) return fallback;
    const name = model.recommendationName ?? model.name;
    return model.serviceName
      ? t("{model} ({service})", { model: name, service: model.serviceName })
      : name;
  };
  const mainModelLabel =
    inheritedRoleModel || inheritedModel
      ? modelLabel(inheritedRoleModel, inheritedModel ?? "")
      : undefined;
  const automaticRoleLabel = (role: string, source: "role" | "agent" = "role") => {
    const resolved = resolveOmpInheritedRoleModel(
      role,
      draft.roleModels,
      recommendations,
      managed && draft.autoRoleModels !== false,
    );
    const unresolved = () =>
      source === "agent" ? t("Follow {role}", { role: roleTitle(role) }) : t("Let Oh My Pi decide");
    if (!resolved) return unresolved();
    const model =
      resolved.selector === "@default"
        ? mainModelLabel
        : modelLabel(
            models.find((model) => model.slug === resolved.selector),
            resolved.selector,
          );
    if (!model) return unresolved();
    const followPath = source === "agent" ? [role] : ompRoleInheritancePath(role);
    if (followPath.length > 0) {
      return t("Follow {path} → {model}", {
        path: followPath.map(roleTitle).join(" → "),
        model: resolved.recommended ? t("{model} (OMP recommended)", { model }) : model,
      });
    }
    return resolved.recommended
      ? t("Automatic: {model} (OMP recommended)", { model })
      : t("Inherit ({model})", { model });
  };
  const automaticAgentLabel = (agent: string) => {
    const role = BUNDLED_AGENT_ROLES.get(agent);
    return role ? automaticRoleLabel(role, "agent") : t("Let Oh My Pi decide");
  };
  const roleStatus = (role: string) => {
    const configured = parseOmpSelector(draft.roleModels[role] ?? "")?.target;
    if (configured) return configured.startsWith("@") ? "follow" : "custom";
    const resolved = resolveOmpInheritedRoleModel(
      role,
      draft.roleModels,
      recommendations,
      managed && draft.autoRoleModels !== false,
    );
    if (!resolved) return "inherit";
    return ompRoleInheritancePath(role).length > 0 ? "follow" : "automatic";
  };
  const renderRole = (role: string) => {
    const info = ROLE_INFO[role];
    return (
      <OmpRoleRow
        key={role}
        id={`omp-role-${role}`}
        role={role}
        title={roleTitle(role)}
        description={info ? t(info.description) : undefined}
        selector={draft.roleModels[role] ?? ""}
        configured={Object.hasOwn(draft.roleModels, role)}
        fallbacks={draft.roleFallbacks[role]}
        models={models}
        roleSelectors={draft.roleModels}
        roleNames={roleNames}
        automaticLabel={automaticRoleLabel(role)}
        status={roleStatus(role)}
        unsaved={
          snapshotDraft.roleModels[role] !== draft.roleModels[role] ||
          JSON.stringify(snapshotDraft.roleFallbacks[role]) !==
            JSON.stringify(draft.roleFallbacks[role])
        }
        roleLabel={roleTitle}
        managed={managed}
        readOnly={disabled}
        onSelectorChange={(selector) => setRoleSelector(role, selector)}
        onFallbackChange={(entries) => setRoleFallbacks(role, entries)}
        onReset={() =>
          updateDraft({
            ...draft,
            roleModels: withoutOmpKey(draft.roleModels, role),
            roleFallbacks: withoutOmpKey(draft.roleFallbacks, role),
          })
        }
      />
    );
  };
  const validRoleName = NAME_PATTERN.test(roleName) && !roleNames.includes(roleName);
  const validAgentName = NAME_PATTERN.test(agentName) && !agentNames.includes(agentName);
  const fallbackRoles = roleNames.filter((role) => Object.hasOwn(draft.roleFallbacks, role));
  const availableFallbackRoles = roleNames.filter(
    (role) => !Object.hasOwn(draft.roleFallbacks, role),
  );
  const specialisedAttention = [...SECONDARY_ROLES, ...SPECIALISED_ROLES].some((role) => {
    if (cycleRoles.has(role)) return true;
    const target = parseOmpSelector(draft.roleModels[role] ?? "", modelSlugs)?.target;
    return Boolean(
      target &&
      !target.startsWith("@") &&
      (managed || models.length > 0) &&
      !models.some((model) => model.slug === target),
    );
  });
  const moreRolesOpen = showMoreRoles || specialisedAttention;
  return (
    <>
      <SettingsRow
        title={t("Oh My Pi behavior")}
        description={t(
          "These settings only affect Oh My Pi started by Cox. Unset options use your Oh My Pi configuration.",
        )}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !hasCustomization}
            onClick={() => updateDraft(emptyOmpSettings())}
          >
            {t("Reset all")}
          </Button>
        }
      />
      <OmpGroup
        title={t("Role models")}
        description={t(
          "Choose models for common, secondary and specialised work, or add your own roles.",
        )}
        summary={roleGroupSummary}
        attention={cycleRoles.size > 0}
        action={
          !readOnly ? (
            <Button
              size="sm-touch"
              variant="outline"
              disabled={disabled || (managed && models.length === 0)}
              onClick={() => setRecommendationPreviewOpen(true)}
            >
              <WandSparklesIcon aria-hidden />
              {t("Configure with OMP recommendations")}
            </Button>
          ) : undefined
        }
      >
        {managed && models.length === 0 ? (
          <p
            role="status"
            className="rounded-lg bg-muted/35 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
          >
            {t(
              "No bound models are available. Bind a model service above to choose models or use recommendations.",
            )}
          </p>
        ) : null}
        {managed ? (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-1 py-1">
            <div className="grid min-w-0 gap-1">
              <h4 className="text-sm font-medium text-foreground">
                {t("Recommend models automatically")}
              </h4>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  "Unset roles automatically use OMP-recommended models. Project .omp/config.yml still takes precedence. Charges may change.",
                )}
              </p>
            </div>
            <label className="flex size-11 items-start justify-end">
              <Switch
                aria-label={t("Recommend models automatically")}
                checked={draft.autoRoleModels !== false}
                disabled={disabled || models.length === 0}
                onCheckedChange={(checked) =>
                  patchDraft({ autoRoleModels: checked ? undefined : false })
                }
              />
            </label>
          </div>
        ) : (
          <p className="rounded-lg bg-muted/35 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            {t("On independent instances, Oh My Pi picks these recommendations itself.")}
          </p>
        )}
        <OmpSubheading title={t("Common roles")} />
        <div className="@container">{COMMON_ROLES.map(renderRole)}</div>
        <Button
          size="sm-touch"
          variant="ghost-muted"
          fill
          align="between"
          data-omp-more-roles={moreRolesOpen ? undefined : ""}
          aria-expanded={moreRolesOpen}
          disabled={specialisedAttention}
          onClick={() => setShowMoreRoles(!moreRolesOpen)}
        >
          {moreRolesOpen
            ? t("Hide secondary and specialised roles")
            : t("Show secondary and specialised roles")}
          <ChevronDownIcon className={moreRolesOpen ? "rotate-180" : undefined} aria-hidden />
        </Button>
        {moreRolesOpen ? (
          <div className="space-y-4">
            <OmpSubheading title={t("Secondary roles")} />
            <div className="@container">{SECONDARY_ROLES.map(renderRole)}</div>
            <OmpSubheading title={t("Specialised roles")} />
            <div className="@container">{SPECIALISED_ROLES.map(renderRole)}</div>
          </div>
        ) : null}
        {customRoles.length > 0 ? (
          <>
            <OmpSubheading title={t("Custom roles")} />
            <div className="@container">{customRoles.map(renderRole)}</div>
          </>
        ) : null}
        {!readOnly ? (
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 gap-2">
              <label className="min-w-0 flex-1">
                <span className="sr-only">{t("Custom role name")}</span>
                <Input
                  size="lg"
                  value={roleName}
                  aria-label={t("Custom role name")}
                  placeholder={t("Custom role name")}
                  onChange={(event) => setRoleName(event.target.value)}
                />
              </label>
              <Button
                size="xl"
                variant="outline"
                disabled={!validRoleName || saving}
                onClick={() => {
                  setRoleSelector(roleName, "");
                  setRoleName("");
                }}
              >
                {t("Add role")}
              </Button>
            </div>
            {roleName && !validRoleName ? (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  "Use a unique role name starting with a letter, followed by letters, digits, underscores or hyphens (up to 64 characters).",
                )}
              </p>
            ) : null}
          </div>
        ) : null}
      </OmpGroup>
      {recommendationPreviewOpen ? (
        <OmpRecommendationDialog
          managed={managed}
          models={models}
          draft={draft}
          recommendations={recommendations}
          roleTitle={roleTitle}
          onClose={() => setRecommendationPreviewOpen(false)}
          onConfirm={(mode, roles, manualSelections) =>
            updateDraft(
              applyOmpRoleRecommendations(draft, recommendations, {
                mode,
                roles,
                manualSelections,
              }),
            )
          }
        />
      ) : null}
      <OmpGroup
        title={t("Subagents")}
        description={t("Assign agent models and control concurrency, nesting and isolation.")}
        summary={summary(subagentCount)}
      >
        <div className="@container">
          {agentNames.map((agent) => (
            <OmpRoleRow
              key={agent}
              id={`omp-agent-${agent}`}
              role={agent}
              title={agent}
              selector={draft.agentModels[agent] ?? ""}
              configured={Object.hasOwn(draft.agentModels, agent)}
              models={models}
              roleSelectors={draft.roleModels}
              roleNames={roleNames}
              automaticLabel={automaticAgentLabel(agent)}
              roleLabel={roleTitle}
              managed={managed}
              readOnly={disabled}
              onSelectorChange={(selector) =>
                patchDraft({ agentModels: { ...draft.agentModels, [agent]: selector } })
              }
              onReset={() => patchDraft({ agentModels: withoutOmpKey(draft.agentModels, agent) })}
            />
          ))}
        </div>
        {!readOnly ? (
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 gap-2">
              <label className="min-w-0 flex-1">
                <span className="sr-only">{t("Custom agent name")}</span>
                <Input
                  size="lg"
                  value={agentName}
                  aria-label={t("Custom agent name")}
                  placeholder={t("Custom agent name")}
                  onChange={(event) => setAgentName(event.target.value)}
                />
              </label>
              <Button
                size="xl"
                variant="outline"
                disabled={!validAgentName || saving}
                onClick={() => {
                  patchDraft({ agentModels: { ...draft.agentModels, [agentName]: "" } });
                  setAgentName("");
                }}
              >
                {t("Add agent")}
              </Button>
            </div>
            {agentName && !validAgentName ? (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  "Use a unique agent name starting with a letter, followed by letters, digits, underscores or hyphens (up to 64 characters).",
                )}
              </p>
            ) : null}
          </div>
        ) : null}
        <SettingsRow
          title={t("Maximum concurrent tasks")}
          description={t(
            "Limits concurrent tasks per session. Each workpool has its own limit. Set 0 for no limit, or leave empty to inherit.",
          )}
          control={
            <OmpOptionalNumber
              label={t("Maximum concurrent tasks")}
              value={draft.taskMaxConcurrency}
              disabled={disabled}
              onChange={(taskMaxConcurrency) => patchDraft({ taskMaxConcurrency })}
            />
          }
        />
        <SettingsRow
          title={t("Subagent nesting depth")}
          description={t("Choose how many times a subagent can delegate work to another subagent.")}
          control={
            <select
              aria-label={t("Subagent nesting depth")}
              className={OMP_SELECT_CLASS_NAME}
              value={
                draft.taskMaxRecursionDepth === undefined
                  ? "inherit"
                  : String(draft.taskMaxRecursionDepth)
              }
              disabled={disabled}
              onChange={(event) =>
                patchDraft({
                  taskMaxRecursionDepth:
                    event.target.value === "inherit" ? undefined : Number(event.target.value),
                })
              }
            >
              <option value="inherit">
                {inheritedDepth
                  ? t("Inherit (Oh My Pi default: {count})", { count: inheritedDepth })
                  : t("Inherit Oh My Pi default")}
              </option>
              <option value="-1">{t("Unlimited · keep delegating")}</option>
              <option value="0">{t("0 · disable subagents")}</option>
              <option value="1">{t("1 · direct subagents only")}</option>
              <option value="2">{t("2 · subagents can delegate once")}</option>
              <option value="3">{t("3 · up to three nested levels")}</option>
              <option value="4">{t("4 · up to four nested levels")}</option>
            </select>
          }
        />
        <SettingsRow
          title={t("Subagent isolation")}
          description={t(
            "Keep delegated work separate from the main workspace when Oh My Pi supports isolation.",
          )}
          control={
            <OmpTriStateSelect
              label={t("Subagent isolation")}
              value={draft.taskIsolation}
              disabled={disabled}
              onChange={(taskIsolation) => patchDraft({ taskIsolation })}
            />
          }
        />
        {capEffortGate ? <OmpVersionGateNote minimum={capEffortGate} /> : null}
        <SettingsRow
          title={t("Cap subagent effort at parent")}
          description={t(
            "Keep subagents from thinking harder than the parent session. On by default; Off lets each subagent think at its own level and may increase reasoning costs.",
          )}
          control={
            <OmpTriStateSelect
              label={t("Cap subagent effort at parent")}
              value={draft.taskCapEffortAtParent}
              disabled={disabled || capEffortGate !== undefined}
              onChange={(taskCapEffortAtParent) => patchDraft({ taskCapEffortAtParent })}
            />
          }
        />
      </OmpGroup>
      <OmpGroup
        title={t("Fallbacks & presets")}
        description={t("Order backup models for each role and manage reusable model presets.")}
        summary={summary(fallbackCount)}
      >
        <OmpSubheading
          title={t("Role fallbacks")}
          description={t(
            "Oh My Pi tries fallbacks from top to bottom. An empty custom list explicitly disables fallback.",
          )}
        />
        {fallbackRoles.map((role) => (
          <section
            key={role}
            className="grid min-w-0 gap-2 rounded-lg border border-border/60 p-3"
            aria-label={t("Fallbacks for {role}", { role })}
          >
            <h4 className="text-sm font-medium text-foreground">{roleTitle(role)}</h4>
            <OmpFallbackEditor
              id={`omp-fallback-overview-${role}`}
              role={role}
              value={draft.roleFallbacks[role]}
              primarySelector={draft.roleModels[role]}
              models={models}
              readOnly={disabled}
              onChange={(entries) => setRoleFallbacks(role, entries)}
            />
          </section>
        ))}
        {availableFallbackRoles.length > 0 ? (
          <select
            aria-label={t("Configure fallbacks for a role")}
            className={OMP_SELECT_CLASS_NAME}
            value=""
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value)
                setRoleFallbacks(event.target.value, models[0] ? [models[0].slug] : []);
            }}
          >
            <option value="">{t("Configure fallbacks for a role")}</option>
            {availableFallbackRoles.map((role) => (
              <option key={role} value={role}>
                {roleTitle(role)}
              </option>
            ))}
          </select>
        ) : null}
        <OmpPresetEditor
          presets={draft.modelPresets}
          defaultPreset={draft.modelPreset}
          roleModels={draft.roleModels}
          disabled={disabled}
          defaultDisabled={disabled || modelPresetGate !== undefined}
          defaultVersionGate={modelPresetGate}
          onPresetsChange={(modelPresets) => patchDraft({ modelPresets })}
          onDefaultChange={(modelPreset) => patchDraft({ modelPreset })}
        />
      </OmpGroup>
      <OmpGroup
        title={t("Advisor & planning")}
        description={t("Control second-opinion advice and planning passes before implementation.")}
        summary={summary(advisorCount)}
      >
        <SettingsRow
          title={t("Advisor")}
          description={t("Ask another model for guidance during a task.")}
          control={
            <OmpTriStateSelect
              label={t("Advisor")}
              value={draft.advisorEnabled}
              disabled={disabled}
              onChange={(advisorEnabled) => patchDraft({ advisorEnabled })}
            />
          }
        />
        {draft.advisorEnabled === true ? (
          <p className="rounded-md border border-warning/25 bg-warning-surface/50 px-2.5 py-2 text-xs text-warning-foreground">
            {t("Advisor calls use additional model requests and may increase charges.")}
          </p>
        ) : null}
        <SettingsRow
          title={t("Planning prewalk")}
          description={t("Review the work with a planning pass before making changes.")}
          control={
            <OmpTriStateSelect
              label={t("Planning prewalk")}
              value={draft.prewalkEnabled}
              disabled={disabled}
              onChange={(prewalkEnabled) => patchDraft({ prewalkEnabled })}
            />
          }
        />
        {draft.prewalkEnabled === true ? (
          <p className="rounded-md border border-warning/25 bg-warning-surface/50 px-2.5 py-2 text-xs text-warning-foreground">
            {t("Planning prewalks use additional model requests and may increase charges.")}
          </p>
        ) : null}
      </OmpGroup>
      <OmpGroup
        title={t("Context & memory")}
        description={t("Control conversation compaction and the backend used for saved memory.")}
        summary={summary(contextCount)}
      >
        <SettingsRow
          title={t("Automatic compaction")}
          description={t("Shorten older context when a conversation grows large.")}
          control={
            <OmpTriStateSelect
              label={t("Automatic compaction")}
              value={draft.compactionEnabled}
              disabled={disabled}
              onChange={(compactionEnabled) => patchDraft({ compactionEnabled })}
            />
          }
        />
        <SettingsRow
          title={t("Compaction threshold (%)")}
          description={t("Start compacting when context use reaches this percentage.")}
          control={
            <OmpOptionalNumber
              label={t("Compaction threshold (%)")}
              value={draft.compactionThresholdPercent}
              max={100}
              disabled={disabled}
              onChange={(compactionThresholdPercent) => patchDraft({ compactionThresholdPercent })}
            />
          }
        />
        <SettingsRow
          title={t("Recent tokens to keep")}
          description={t("How many recent tokens remain untouched during compaction.")}
          control={
            <OmpOptionalNumber
              label={t("Recent tokens to keep")}
              value={draft.compactionKeepRecentTokens}
              disabled={disabled}
              onChange={(compactionKeepRecentTokens) => patchDraft({ compactionKeepRecentTokens })}
            />
          }
        />
        <SettingsRow
          title={t("Memory backend")}
          description={t("Choose where Oh My Pi stores and retrieves long-term memory.")}
          control={
            <select
              aria-label={t("Memory backend")}
              className={OMP_SELECT_CLASS_NAME}
              value={draft.memoryBackend ?? ""}
              disabled={disabled}
              onChange={(event) =>
                patchDraft({
                  memoryBackend: event.target.value
                    ? (event.target.value as NonNullable<OmpSettingsDraft["memoryBackend"]>)
                    : undefined,
                })
              }
            >
              <option value="">{t("Inherit")}</option>
              {OMP_MEMORY_BACKENDS.map((backend) => (
                <option key={backend} value={backend}>
                  {backend === "off" ? t("Off") : backend === "local" ? t("Local") : backend}
                </option>
              ))}
            </select>
          }
        />
      </OmpGroup>
      <OmpGroup
        title={t("Tools & execution")}
        description={t("Choose editing behavior, language tools and local evaluation features.")}
        summary={summary(toolsCount)}
      >
        {thinkingTitlesGate ? <OmpVersionGateNote minimum={thinkingTitlesGate} /> : null}
        <SettingsRow
          title={t("Thinking titles")}
          description={t(
            "Show short live titles of what the model is working on instead of thinking summaries (supported Claude models on the Anthropic API).",
          )}
          control={
            <OmpTriStateSelect
              label={t("Thinking titles")}
              value={draft.thinkingTitles}
              disabled={disabled || thinkingTitlesGate !== undefined}
              onChange={(thinkingTitles) => patchDraft({ thinkingTitles })}
            />
          }
        />
        <SettingsRow
          title={t("Edit mode")}
          description={t("Choose the strategy Oh My Pi uses to change files.")}
          control={
            <select
              aria-label={t("Edit mode")}
              className={OMP_SELECT_CLASS_NAME}
              value={draft.editMode ?? ""}
              disabled={disabled}
              onChange={(event) =>
                patchDraft({
                  editMode: event.target.value
                    ? (event.target.value as NonNullable<OmpSettingsDraft["editMode"]>)
                    : undefined,
                })
              }
            >
              <option value="">{t("Inherit")}</option>
              {OMP_EDIT_MODES.map((mode) => (
                <option
                  key={mode}
                  value={mode}
                  disabled={mode === "magic" && magicGate !== undefined}
                >
                  {mode}
                  {mode === "magic" && magicGate
                    ? ` · ${t("requires {version}", { version: magicGate })}`
                    : ""}
                </option>
              ))}
            </select>
          }
        />
        {magicGate ? <OmpVersionGateNote minimum={magicGate} /> : null}
        <SettingsRow
          title={t("Language server (LSP)")}
          description={t("Use language servers for code intelligence while editing.")}
          control={
            <OmpTriStateSelect
              label={t("Language server (LSP)")}
              value={draft.lspEnabled}
              disabled={disabled}
              onChange={(lspEnabled) => patchDraft({ lspEnabled })}
            />
          }
        />
        <SettingsRow
          title={t("Python evaluation")}
          description={t("Allow Oh My Pi to run Python snippets as a tool.")}
          control={
            <OmpTriStateSelect
              label={t("Python evaluation")}
              value={draft.evalPython}
              disabled={disabled}
              onChange={(evalPython) => patchDraft({ evalPython })}
            />
          }
        />
        <SettingsRow
          title={t("JavaScript evaluation")}
          description={t("Allow Oh My Pi to run JavaScript snippets as a tool.")}
          control={
            <OmpTriStateSelect
              label={t("JavaScript evaluation")}
              value={draft.evalJavaScript}
              disabled={disabled}
              onChange={(evalJavaScript) => patchDraft({ evalJavaScript })}
            />
          }
        />
        {mcpGate ? <OmpVersionGateNote minimum={mcpGate} /> : null}
        <SettingsRow
          title={t("MCP namespace threshold")}
          description={t(
            "Set how many tools trigger namespacing. Set 0 to always namespace tools.",
          )}
          control={
            <OmpOptionalNumber
              label={t("MCP namespace threshold")}
              value={draft.mcpNamespaceThreshold}
              disabled={disabled || mcpGate !== undefined}
              onChange={(mcpNamespaceThreshold) => patchDraft({ mcpNamespaceThreshold })}
            />
          }
        />
      </OmpGroup>
      <div aria-hidden className="h-36 sm:h-28" />
      {!readOnly || invalid ? (
        <div
          data-omp-save-bar
          className="sticky bottom-0 z-10 space-y-3 border-t border-border/60 bg-background px-3 py-3 sm:px-4"
        >
          {invalid ? (
            <p role="alert" className="text-xs text-destructive">
              {cycleRoles.size > 0
                ? t("Break role reference cycles before saving.")
                : !validFallbacks(draft, modelSlugs)
                  ? t(
                      "Use up to 8 unique, non-empty fallback models per role, different from its primary model.",
                    )
                  : t("Check numeric settings before saving.")}
            </p>
          ) : null}
          {!readOnly ? (
            <div className="space-y-3" aria-busy={saving}>
              <p role="status" className="text-xs text-muted-foreground">
                {saving
                  ? t("Saving configuration…")
                  : saveStatus === "saved" && !dirty
                    ? t("Configuration saved")
                    : dirty && changedRoleCount > 0
                      ? changedRoleCount === 1
                        ? t("Not saved · 1 role changed")
                        : t("Not saved · {count} roles changed", { count: changedRoleCount })
                      : dirty && changeCount > 0
                        ? t("Not saved · {count} settings changed", { count: changeCount })
                        : dirty
                          ? t("Settings changed · not saved")
                          : t("Service binding and Oh My Pi settings save together.")}
              </p>
              {saveStatus === "failed" ? (
                <p role="alert" className="text-xs text-destructive">
                  {t("Configuration was not saved. Your draft is preserved.")}
                </p>
              ) : null}
              {conflict ? (
                <div className="space-y-2">
                  <p role="alert" className="text-xs text-destructive">
                    {t(
                      "Saved Oh My Pi configuration changed elsewhere. Discard to load it, or keep this draft and apply it explicitly.",
                    )}
                  </p>
                  <Button
                    size="xl"
                    variant="outline"
                    disabled={saving}
                    onClick={() => {
                      setConflict(false);
                      setSaveStatus("idle");
                    }}
                  >
                    {t("Keep my draft for review")}
                  </Button>
                </div>
              ) : null}
              <div className="flex flex-wrap justify-between gap-2">
                <Button
                  size="xl"
                  variant="ghost-muted"
                  disabled={!dirty || saving}
                  onClick={() => {
                    setDraft(readOmpSettings(snapshot.config));
                    setSaveStatus("idle");
                    setConflict(false);
                    onReset?.();
                  }}
                >
                  {t("Discard changes")}
                </Button>
                <Button
                  size="xl"
                  disabled={invalid || !canSave || saving || !dirty || conflict}
                  onClick={async () => {
                    setSaving(true);
                    onSavingChange?.(true);
                    setSaveStatus("idle");
                    const next = { ...instance, config: applyOmpSettings(instance.config, draft) };
                    try {
                      const saved = await onUpdate(next);
                      if (saved === true) {
                        setSnapshot(next);
                        setBaseline(currentKey);
                        setSaveStatus("saved");
                      } else if (saved === false) setSaveStatus("failed");
                    } catch {
                      setSaveStatus("failed");
                    }
                    setSaving(false);
                    onSavingChange?.(false);
                  }}
                >
                  {saving
                    ? t("Saving configuration…")
                    : saveStatus === "failed"
                      ? t("Retry saving")
                      : t("Apply Oh My Pi settings")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function thinkingLevels(
  driver: string,
  capabilities: ServerProviderModel["capabilities"],
): readonly string[] {
  return (
    modelServiceReasoningDescriptor(driver, capabilities)?.options.map((option) => option.id) ?? []
  );
}

export function ompBoundRoleModels(
  targets: readonly ModelServiceTarget[],
  services: ServerSettings["modelServices"],
): readonly OmpRoleModel[] {
  const showSource = new Set(targets.map((target) => target.ref.serviceId)).size > 1;
  const sourceLabels = modelServiceSourceLabels(services);
  return targets.filter(isModelServiceTargetAvailable).map((target) => {
    const name = modelServiceTargetName(target, false);
    const source = sourceLabels.get(target.ref.serviceId);
    return {
      slug: `cox/${target.id}`,
      name: showSource && source ? `${source} · ${name}` : name,
      recommendationName: name,
      serviceId: target.ref.serviceId,
      serviceName: source,
      modelId: target.model.id,
      kind: "chat",
      thinkingLevels: thinkingLevels("omp", target.model.capabilities),
    };
  });
}

export function ompLiveRoleModels(models: readonly ServerProviderModel[]): readonly OmpRoleModel[] {
  return models.map((model) => ({
    slug: model.slug,
    name: model.name,
    modelId: model.slug,
    thinkingLevels: thinkingLevels("omp", model.capabilities),
  }));
}
