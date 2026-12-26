import {
  OMO_REASONING_LEVELS,
  OmoReasoningLevel,
  type EnvironmentId,
  type OmoModelRoutingRow,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  modelServiceDefaultRuntimeId,
  modelServiceLogicalId,
  modelServiceSources,
  modelServiceTargets,
  resolveModelServiceTarget,
  modelServiceSourceLabels,
  modelServiceTargetName,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";
import {
  normalizeOmoFallbackEntry,
  omoFallbackModelSlug,
  omoFallbackReasoning,
  OmoRoleName,
  type OmoRoleFallbackEntry,
} from "@t3tools/provider-omo/settings";
import { omoModelReasoningLevels } from "@t3tools/shared/omoRecommendations";
import { stableStringify } from "@t3tools/shared/stableStringify";
import {
  canonicalOmoCategoryRoleSettings,
  omoLegacyAgentNames,
  omoLegacyCategoryNames,
  omoNativeAgentRoles,
  omoNativeCategoryRoles,
  officialOmoAssignment,
  omoRoleInfo,
  type OmoRoleKind,
} from "@t3tools/shared/omoRoles";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";
import { OmoLegacyRoles, OmoRoleRow, type OmoRoleModel } from "./OmoRoleRow";
import { Switch } from "../ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { OmoMemoryInspectorDialog } from "./OmoMemoryInspectorDialog";

const isOmoRoleName = Schema.is(OmoRoleName);
const isOmoReasoningLevel = Schema.is(OmoReasoningLevel);
type RoleModel = OmoRoleModel;

function parseFallbackEntry(item: unknown): OmoRoleFallbackEntry | undefined {
  if (typeof item === "string") return item;
  if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
  const model: unknown = Reflect.get(item, "model");
  if (typeof model !== "string") return undefined;
  const reasoning: unknown = Reflect.get(item, "reasoning");
  if (reasoning === undefined || reasoning === "") return model;
  return typeof reasoning === "string" && isOmoReasoningLevel(reasoning)
    ? normalizeOmoFallbackEntry(model, reasoning)
    : undefined;
}

function roleFallbacks(config: unknown, key: string): Record<string, OmoRoleFallbackEntry[]> {
  if (!config || typeof config !== "object") return {};
  const value: unknown = Reflect.get(config, key);
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, OmoRoleFallbackEntry[]> = {};
  for (const [role, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue;
    const parsed = list.map(parseFallbackEntry);
    if (parsed.every((entry): entry is OmoRoleFallbackEntry => entry !== undefined)) {
      out[role] = parsed;
    }
  }
  return out;
}

function reasoningLevelsForRole(
  models: readonly RoleModel[],
  managed: boolean,
  slug: string | undefined,
): ReadonlyArray<OmoReasoningLevel> {
  return managed
    ? (models.find((model) => model.slug === slug)?.reasoningLevels ?? [])
    : OMO_REASONING_LEVELS;
}

function roleModels(config: unknown, key: string): Record<string, string> {
  if (!config || typeof config !== "object") return {};
  const value: unknown = Reflect.get(config, key);
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};
}

function categoryRoleSettings(config: unknown, version: string | null | undefined) {
  return canonicalOmoCategoryRoleSettings(
    {
      models: roleModels(config, "categoryModels"),
      reasoning: roleModels(config, "categoryReasoning"),
      fallbacks: roleFallbacks(config, "categoryFallbacks"),
    },
    version,
  );
}

function configurationKey(
  instance: ProviderInstanceConfig,
  configuration: {
    readonly agents: Record<string, string>;
    readonly categories: Record<string, string>;
    readonly agentReasoning: Record<string, string>;
    readonly categoryReasoning: Record<string, string>;
    readonly agentFallbacks: Record<string, OmoRoleFallbackEntry[]>;
    readonly categoryFallbacks: Record<string, OmoRoleFallbackEntry[]>;
    readonly taskMaxDepth: number;
    readonly taskWorktreeIsolation: boolean;
  },
) {
  return stableStringify([
    instance.modelService ?? null,
    Object.entries(configuration.agents).sort(),
    Object.entries(configuration.categories).sort(),
    Object.entries(configuration.agentReasoning).sort(),
    Object.entries(configuration.categoryReasoning).sort(),
    Object.entries(configuration.agentFallbacks).sort(),
    Object.entries(configuration.categoryFallbacks).sort(),
    configuration.taskMaxDepth,
    configuration.taskWorktreeIsolation,
  ]);
}

function hiddenRoleNames(
  kind: OmoRoleKind,
  version: string | null | undefined,
): ReadonlyArray<string> {
  return kind === "agent" ? omoLegacyAgentNames(version) : omoLegacyCategoryNames(version);
}

function visibleRoles(
  kind: OmoRoleKind,
  value: Record<string, string>,
  reasoning: Record<string, string>,
  fallbacks: Record<string, OmoRoleFallbackEntry[]>,
  version: string | null | undefined,
): string[] {
  const hidden = hiddenRoleNames(kind, version);
  const builtinNames = (
    kind === "agent" ? omoNativeAgentRoles(version) : omoNativeCategoryRoles(version)
  ).map((role) => role.name);
  return [
    ...new Set([
      ...builtinNames,
      ...Object.keys(value),
      ...Object.keys(reasoning),
      ...Object.keys(fallbacks),
    ]),
  ].filter((role) => !hidden.includes(role));
}

function legacyRoleNames(
  value: Record<string, string>,
  reasoning: Record<string, string>,
  fallbacks: Record<string, OmoRoleFallbackEntry[]>,
  version: string | null | undefined,
): string[] {
  return omoLegacyAgentNames(version).filter(
    (name) =>
      Object.hasOwn(value, name) ||
      Object.hasOwn(reasoning, name) ||
      Object.hasOwn(fallbacks, name),
  );
}

function withoutAssignment<Value>(
  assignments: Record<string, Value>,
  role: string,
): Record<string, Value> {
  return Object.fromEntries(Object.entries(assignments).filter(([name]) => name !== role));
}

function changedRoleCount<Value>(
  current: Record<string, Value>,
  saved: Record<string, Value>,
): number {
  return [...new Set([...Object.keys(current), ...Object.keys(saved)])].filter(
    (role) => JSON.stringify(current[role] ?? "") !== JSON.stringify(saved[role] ?? ""),
  ).length;
}

function savedDepthOf(instance: ProviderInstanceConfig): number {
  const value: unknown =
    instance.config && typeof instance.config === "object"
      ? Reflect.get(instance.config, "taskMaxDepth")
      : undefined;
  return typeof value === "number" ? value : 2;
}

function savedIsolationOf(instance: ProviderInstanceConfig): boolean {
  return (
    instance.config !== null &&
    typeof instance.config === "object" &&
    Reflect.get(instance.config, "taskWorktreeIsolation") === true
  );
}

function customizedRoleCount(
  kind: OmoRoleKind,
  value: Record<string, string>,
  reasoning: Record<string, string>,
  fallbacks: Record<string, OmoRoleFallbackEntry[]>,
  version: string | null | undefined,
): number {
  return visibleRoles(kind, value, reasoning, fallbacks, version).filter(
    (role) => value[role] || reasoning[role] || (fallbacks[role] ?? []).length,
  ).length;
}

function RoleGroup({
  title,
  kind,
  value,
  reasoning,
  fallbacks,
  models,
  managed,
  readOnly,
  onChange,
  onReasoningChange,
  onFallbackChange,
  inheritedModel,
  inheritedSlug,
  inheritedReasoning,
  routing,
  omoVersion,
}: {
  readonly title: string;
  readonly kind: OmoRoleKind;
  readonly value: Record<string, string>;
  readonly reasoning: Record<string, string>;
  readonly fallbacks: Record<string, OmoRoleFallbackEntry[]>;
  readonly models: readonly RoleModel[];
  readonly managed: boolean;
  readonly readOnly: boolean;
  readonly onChange: (next: Record<string, string>) => void;
  readonly onReasoningChange: (next: Record<string, string>) => void;
  readonly onFallbackChange: (next: Record<string, OmoRoleFallbackEntry[]>) => void;
  readonly inheritedModel: string | undefined;
  readonly inheritedSlug: string | undefined;
  readonly inheritedReasoning: string | undefined;
  readonly routing: ReadonlyArray<OmoModelRoutingRow> | undefined;
  readonly omoVersion: string | null | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const roles = visibleRoles(kind, value, reasoning, fallbacks, omoVersion);
  const validName =
    isOmoRoleName(name) &&
    !roles.includes(name) &&
    !hiddenRoleNames(kind, omoVersion).includes(name) &&
    !Object.hasOwn(value, name);
  const headingId = `${id}-heading`;
  return (
    <section aria-labelledby={headingId} className="@container min-w-0">
      <h3 id={headingId} className="pt-1 text-sm font-medium text-foreground">
        {title}
      </h3>
      <div className="divide-y divide-border/60">
        {roles.map((role) => {
          const info = omoRoleInfo(kind, role, omoVersion);
          const slug = value[role] ?? "";
          const official = managed && info ? officialOmoAssignment(info, models) : undefined;
          const automatic = official
            ? {
                slug: official.model,
                name: models.find((model) => model.slug === official.model)?.name ?? official.model,
                reasoning: official.reasoning,
              }
            : { slug: inheritedSlug, name: inheritedModel, reasoning: inheritedReasoning ?? "" };
          return (
            <OmoRoleRow
              key={role}
              id={`${id}-${role}`}
              role={role}
              info={info}
              routing={routing?.find((row) => row.kind === kind && row.name === role)}
              slug={slug}
              fallbacks={fallbacks[role] ?? []}
              level={reasoning[role] ?? ""}
              levels={reasoningLevelsForRole(models, managed, slug || automatic.slug)}
              models={models}
              managed={managed}
              readOnly={readOnly}
              automatic={automatic}
              onModelChange={(selected) => onChange({ ...value, [role]: selected })}
              onReasoningChange={(selected) =>
                onReasoningChange({ ...reasoning, [role]: selected })
              }
              onFallbackChange={(selected) =>
                onFallbackChange({ ...fallbacks, [role]: [...selected] })
              }
              onReset={() => {
                onChange(info ? withoutAssignment(value, role) : { ...value, [role]: "" });
                onReasoningChange(withoutAssignment(reasoning, role));
                onFallbackChange(withoutAssignment(fallbacks, role));
              }}
            />
          );
        })}
      </div>
      {!readOnly ? (
        <div className="flex min-w-0 gap-2 pt-2">
          <label className="flex min-h-11 min-w-0 flex-1 items-center">
            <Input
              size="lg"
              aria-label={t("{group} role name", { group: title })}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("Custom role name")}
            />
          </label>
          <Button
            size="xl"
            variant="outline"
            disabled={!validName}
            onClick={() => {
              onChange({ ...value, [name]: "" });
              setName("");
            }}
          >
            {t("Add role")}
          </Button>
        </div>
      ) : null}
      {name && !validName ? (
        <p role="alert" className="pt-1 text-xs text-destructive">
          {t(
            "Use a unique role name starting with a letter, followed by letters, digits, underscores or hyphens (up to 64 characters).",
          )}
        </p>
      ) : null}
    </section>
  );
}

export function OmoSettingsSection({
  instance,
  services,
  environmentId,
  instanceId,
  savedInstance = instance,
  modelRouting,
  omoVersion,
  onReset,
  onSavingChange,
  models,
  readOnly,
  canSave = true,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly services?: ServerSettings["modelServices"];
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly savedInstance?: ProviderInstanceConfig;
  readonly modelRouting?: ReadonlyArray<OmoModelRoutingRow> | undefined;
  readonly omoVersion?: string | null | undefined;
  readonly onReset?: () => void;
  readonly onSavingChange?: (saving: boolean) => void;
  readonly models: readonly RoleModel[];
  readonly readOnly: boolean;
  readonly canSave?: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
}) {
  const { t } = useTranslation();
  const initialCategoryRoles = categoryRoleSettings(instance.config, omoVersion);
  const [memoryInspectorOpen, setMemoryInspectorOpen] = useState(false);
  const [agentModels, setAgentModels] = useState(() => roleModels(instance.config, "agentModels"));
  const [categoryModelState, setCategoryModels] = useState(() => initialCategoryRoles.models);
  const [agentFallbacks, setAgentFallbacks] = useState(() =>
    roleFallbacks(instance.config, "agentFallbacks"),
  );
  const [categoryFallbackState, setCategoryFallbacks] = useState(
    () => initialCategoryRoles.fallbacks,
  );
  const [agentReasoning, setAgentReasoning] = useState(() =>
    roleModels(instance.config, "agentReasoning"),
  );
  const [categoryReasoning, setCategoryReasoning] = useState(() => initialCategoryRoles.reasoning);
  const managed = instance.modelService !== undefined;
  const [previousBinding, setPreviousBinding] = useState(instance.modelService);
  const binding = instance.modelService;
  if (previousBinding !== binding) {
    setPreviousBinding(binding);
    if (
      services &&
      previousBinding &&
      binding?.routingMode === "model" &&
      binding !== savedInstance.modelService
    ) {
      const previous = modelServiceTargets(services, previousBinding);
      const migrate = (slug: string) => {
        if (!slug.startsWith("cox/") || models.some((model) => model.slug === slug)) return slug;
        const target = resolveModelServiceTarget(previous, slug.slice(4));
        if (
          !target ||
          !modelServiceSources(binding).some(
            (source) =>
              source.serviceId === target.ref.serviceId &&
              (!source.modelIds.length || source.modelIds.includes(target.ref.modelId)),
          )
        )
          return slug;
        return `cox/${modelServiceLogicalId(binding, target.ref)}`;
      };
      const migrateRoles = (
        assignments: Record<string, string>,
        fallbacks: Record<string, OmoRoleFallbackEntry[]>,
      ) => {
        const roles = Object.fromEntries(
          Object.entries(assignments).map(([role, slug]) => [role, migrate(slug)]),
        );
        const chains = Object.fromEntries(
          Object.entries(fallbacks).map(([role, entries]) => {
            const seen = new Set([roles[role]]);
            return [
              role,
              entries.flatMap((entry) => {
                const model = migrate(omoFallbackModelSlug(entry));
                if (seen.has(model)) return [];
                seen.add(model);
                return [typeof entry === "string" ? model : { ...entry, model }];
              }),
            ];
          }),
        );
        return { roles, chains };
      };
      const agents = migrateRoles(agentModels, agentFallbacks);
      const categories = migrateRoles(categoryModelState, categoryFallbackState);
      setAgentModels(agents.roles);
      setAgentFallbacks(agents.chains);
      setCategoryModels(categories.roles);
      setCategoryFallbacks(categories.chains);
    }
  }
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflict] = useState(false);
  const [routingOpen, setRoutingOpen] = useState(false);
  const savedTaskMaxDepth: unknown =
    savedInstance.config && typeof savedInstance.config === "object"
      ? Reflect.get(savedInstance.config, "taskMaxDepth")
      : undefined;
  const savedTaskWorktreeIsolation =
    savedInstance.config && typeof savedInstance.config === "object"
      ? Reflect.get(savedInstance.config, "taskWorktreeIsolation") === true
      : false;
  const savedCategoryRoles = categoryRoleSettings(savedInstance.config, omoVersion);
  const sourceKey = configurationKey(savedInstance, {
    agents: roleModels(savedInstance.config, "agentModels"),
    categories: savedCategoryRoles.models,
    agentReasoning: roleModels(savedInstance.config, "agentReasoning"),
    categoryReasoning: savedCategoryRoles.reasoning,
    agentFallbacks: roleFallbacks(savedInstance.config, "agentFallbacks"),
    categoryFallbacks: savedCategoryRoles.fallbacks,
    taskMaxDepth: typeof savedTaskMaxDepth === "number" ? savedTaskMaxDepth : 2,
    taskWorktreeIsolation: savedTaskWorktreeIsolation,
  });
  const [baseline, setBaseline] = useState(sourceKey);
  const [source, setSource] = useState(sourceKey);
  const [snapshot, setSnapshot] = useState(savedInstance);
  const [taskMaxDepth, setTaskMaxDepth] = useState(() => {
    const value: unknown =
      instance.config && typeof instance.config === "object"
        ? Reflect.get(instance.config, "taskMaxDepth")
        : undefined;
    return typeof value === "number" && value >= 1 && value <= 4 ? value : 2;
  });
  const [taskWorktreeIsolation, setTaskWorktreeIsolation] = useState(() =>
    instance.config && typeof instance.config === "object"
      ? Reflect.get(instance.config, "taskWorktreeIsolation") === true
      : false,
  );
  const currentKey = configurationKey(instance, {
    agents: agentModels,
    categories: categoryModelState,
    agentReasoning,
    categoryReasoning,
    agentFallbacks,
    categoryFallbacks: categoryFallbackState,
    taskMaxDepth,
    taskWorktreeIsolation,
  });
  const dirty = currentKey !== baseline;
  if (source !== sourceKey) {
    setSource(sourceKey);
    setSnapshot(savedInstance);
    setBaseline(sourceKey);
    if (dirty && !saving && sourceKey !== currentKey) setConflict(true);
    if (!dirty) {
      setAgentModels(roleModels(savedInstance.config, "agentModels"));
      setCategoryModels(savedCategoryRoles.models);
      setAgentReasoning(roleModels(savedInstance.config, "agentReasoning"));
      setCategoryReasoning(savedCategoryRoles.reasoning);
      setAgentFallbacks(roleFallbacks(savedInstance.config, "agentFallbacks"));
      setCategoryFallbacks(savedCategoryRoles.fallbacks);
      const savedDepth: unknown =
        savedInstance.config && typeof savedInstance.config === "object"
          ? Reflect.get(savedInstance.config, "taskMaxDepth")
          : undefined;
      setTaskMaxDepth(
        typeof savedDepth === "number" && savedDepth >= 1 && savedDepth <= 4 ? savedDepth : 2,
      );
      setTaskWorktreeIsolation(
        savedInstance.config && typeof savedInstance.config === "object"
          ? Reflect.get(savedInstance.config, "taskWorktreeIsolation") === true
          : false,
      );
    }
  }
  const independentModel: unknown =
    instance.config && typeof instance.config === "object"
      ? Reflect.get(instance.config, "model")
      : undefined;
  const independentDefaultReasoning: unknown =
    instance.config && typeof instance.config === "object"
      ? Reflect.get(instance.config, "defaultReasoning")
      : undefined;
  const defaultId = instance.modelService
    ? modelServiceDefaultRuntimeId(instance.modelService)
    : undefined;
  const defaultModel = defaultId
    ? models.find((model) => model.slug === `cox/${defaultId}`)
    : models[0];
  const inheritedModel = managed
    ? defaultModel?.name
    : typeof independentModel === "string" && independentModel.trim()
      ? independentModel
      : undefined;
  const inheritedSlug = managed ? defaultModel?.slug : undefined;
  const inheritedReasoning = managed
    ? instance.modelService?.defaultReasoning &&
      (defaultModel?.reasoningLevels ?? []).some(
        (candidate) => candidate === instance.modelService?.defaultReasoning,
      )
      ? instance.modelService.defaultReasoning
      : undefined
    : typeof independentDefaultReasoning === "string" && independentDefaultReasoning.trim()
      ? independentDefaultReasoning.trim()
      : undefined;
  const invalid =
    managed &&
    ([...Object.values(agentModels), ...Object.values(categoryModelState)].some(
      (slug) => slug !== "" && !models.some((model) => model.slug === slug),
    ) ||
      [...Object.values(agentFallbacks), ...Object.values(categoryFallbackState)]
        .flat()
        .some((entry) => !models.some((model) => model.slug === omoFallbackModelSlug(entry))));
  const invalidReasoning =
    (
      [
        [agentModels, agentReasoning],
        [categoryModelState, categoryReasoning],
      ] as const
    ).some(([assignments, reasoning]) =>
      Object.entries(reasoning).some(
        ([role, level]) =>
          level &&
          !reasoningLevelsForRole(models, managed, assignments[role] || inheritedSlug).some(
            (candidate) => candidate === level,
          ),
      ),
    ) ||
    [...Object.values(agentFallbacks), ...Object.values(categoryFallbackState)]
      .flat()
      .some((entry) => {
        const level = omoFallbackReasoning(entry);
        return Boolean(
          level &&
          !reasoningLevelsForRole(models, managed, omoFallbackModelSlug(entry)).some(
            (candidate) => candidate === level,
          ),
        );
      });
  const customizedCount =
    customizedRoleCount("agent", agentModels, agentReasoning, agentFallbacks, omoVersion) +
    customizedRoleCount(
      "category",
      categoryModelState,
      categoryReasoning,
      categoryFallbackState,
      omoVersion,
    );
  const snapshotCategoryRoles = categoryRoleSettings(snapshot.config, omoVersion);
  const changeCount =
    changedRoleCount(agentModels, roleModels(snapshot.config, "agentModels")) +
    changedRoleCount(categoryModelState, snapshotCategoryRoles.models) +
    changedRoleCount(agentReasoning, roleModels(snapshot.config, "agentReasoning")) +
    changedRoleCount(categoryReasoning, snapshotCategoryRoles.reasoning) +
    changedRoleCount(agentFallbacks, roleFallbacks(snapshot.config, "agentFallbacks")) +
    changedRoleCount(categoryFallbackState, snapshotCategoryRoles.fallbacks) +
    (taskMaxDepth !== savedDepthOf(snapshot) ? 1 : 0) +
    (taskWorktreeIsolation !== savedIsolationOf(snapshot) ? 1 : 0);
  const needsAttention = invalid || invalidReasoning;
  const showRouting = routingOpen || needsAttention;
  const legacyAgents = legacyRoleNames(agentModels, agentReasoning, agentFallbacks, omoVersion);
  return (
    <>
      {environmentId && instanceId ? (
        <SettingsRow
          title={t("OMO memory")}
          description={t("Review and edit what OMO remembers for this instance.")}
          control={
            <Button size="sm" variant="outline" onClick={() => setMemoryInspectorOpen(true)}>
              {t("Inspect memory")}
            </Button>
          }
        >
          <OmoMemoryInspectorDialog
            environmentId={environmentId}
            instanceId={instanceId}
            readOnly={readOnly}
            open={memoryInspectorOpen}
            onOpenChange={setMemoryInspectorOpen}
          />
        </SettingsRow>
      ) : null}
      <SettingsRow
        title={t("Subagents")}
        description={t("Control how deeply OMO Native nests subagents and where they run.")}
      >
        <div className="grid gap-2 pb-2">
          <SettingsRow
            title={t("Subagent nesting depth")}
            description={t("Maximum subagent nesting depth.")}
          >
            <Select
              value={String(taskMaxDepth)}
              onValueChange={(value) => {
                if (value !== null) {
                  setTaskMaxDepth(Number(value));
                  setSaveStatus("idle");
                }
              }}
              disabled={readOnly || saving}
            >
              <SelectTrigger aria-label={t("Subagent nesting depth")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 2, 3, 4].map((depth) => (
                  <SelectItem key={depth} value={String(depth)}>
                    {depth}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
          <SettingsRow
            title={t("Subagent worktree isolation")}
            description={t("Run subagents in isolated worktrees.")}
          >
            <Switch
              aria-label={t("Subagent worktree isolation")}
              checked={taskWorktreeIsolation}
              disabled={readOnly || saving}
              onCheckedChange={(checked) => {
                setTaskWorktreeIsolation(checked);
                setSaveStatus("idle");
              }}
            />
          </SettingsRow>
        </div>
      </SettingsRow>
      <SettingsRow
        title={t("Category & agent routing")}
        description={t(
          "Choose which models handle visual, deep, research and other specialist work. Most users can leave this automatic.",
        )}
        status={
          needsAttention ? (
            <span className="text-destructive">{t("Some roles need attention")}</span>
          ) : customizedCount > 0 ? (
            t("Customized roles: {count}. The rest choose their model automatically.", {
              count: customizedCount,
            })
          ) : (
            t("All roles choose their model automatically.")
          )
        }
        control={
          <Button
            size="sm"
            variant="outline"
            aria-expanded={showRouting}
            disabled={needsAttention}
            onClick={() => setRoutingOpen(!showRouting)}
          >
            {showRouting ? t("Hide specialized tasks") : t("Customize specialized tasks")}
          </Button>
        }
      >
        {showRouting ? (
          <div className="min-w-0 space-y-4 pb-3 pt-2">
            {readOnly ? (
              <p className="text-xs text-muted-foreground">{t("These settings are read-only.")}</p>
            ) : null}
            <RoleGroup
              title={t("Categories")}
              kind="category"
              omoVersion={omoVersion}
              routing={modelRouting}
              value={categoryModelState}
              reasoning={categoryReasoning}
              fallbacks={categoryFallbackState}
              models={models}
              managed={managed}
              readOnly={readOnly || saving}
              onChange={(next) => {
                setCategoryModels(next);
                setSaveStatus("idle");
              }}
              inheritedModel={inheritedModel}
              inheritedSlug={inheritedSlug}
              inheritedReasoning={inheritedReasoning}
              onReasoningChange={(next) => {
                setCategoryReasoning(next);
                setSaveStatus("idle");
              }}
              onFallbackChange={(next) => {
                setCategoryFallbacks(next);
                setSaveStatus("idle");
              }}
            />
            <RoleGroup
              title={t("Agents")}
              kind="agent"
              omoVersion={omoVersion}
              routing={modelRouting}
              value={agentModels}
              reasoning={agentReasoning}
              fallbacks={agentFallbacks}
              models={models}
              managed={managed}
              readOnly={readOnly || saving}
              onChange={(next) => {
                setAgentModels(next);
                setSaveStatus("idle");
              }}
              inheritedModel={inheritedModel}
              inheritedSlug={inheritedSlug}
              inheritedReasoning={inheritedReasoning}
              onReasoningChange={(next) => {
                setAgentReasoning(next);
                setSaveStatus("idle");
              }}
              onFallbackChange={(next) => {
                setAgentFallbacks(next);
                setSaveStatus("idle");
              }}
            />
            {legacyAgents.length > 0 ? (
              <OmoLegacyRoles
                readOnly={readOnly || saving}
                roles={legacyAgents.map((name) => {
                  const slug = agentModels[name] ?? "";
                  const level = agentReasoning[name] ?? "";
                  const fallbacks = agentFallbacks[name] ?? [];
                  const invalidFallback = fallbacks.find((entry) => {
                    const fallbackSlug = omoFallbackModelSlug(entry);
                    const fallbackLevel = omoFallbackReasoning(entry);
                    return (
                      (managed && !models.some((model) => model.slug === fallbackSlug)) ||
                      Boolean(
                        fallbackLevel &&
                        !reasoningLevelsForRole(models, managed, fallbackSlug).some(
                          (candidate) => candidate === fallbackLevel,
                        ),
                      )
                    );
                  });
                  const invalidFallbackSlug = invalidFallback
                    ? omoFallbackModelSlug(invalidFallback)
                    : "";
                  const fallbackUnavailable =
                    invalidFallback !== undefined &&
                    managed &&
                    !models.some((model) => model.slug === invalidFallbackSlug);
                  return {
                    name,
                    summary: [
                      slug || t("Inherit main model"),
                      level,
                      fallbacks.length > 0
                        ? t("Fallback models: {count}", { count: fallbacks.length })
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    error:
                      managed && slug && !models.some((model) => model.slug === slug)
                        ? t("Unavailable model: {model}", { model: slug })
                        : level &&
                            !reasoningLevelsForRole(models, managed, slug || inheritedSlug).some(
                              (candidate) => candidate === level,
                            )
                          ? t("This thinking strength is not supported by the selected model.")
                          : fallbackUnavailable
                            ? t("Unavailable model: {model}", { model: invalidFallbackSlug })
                            : invalidFallback
                              ? t("This thinking strength is not supported by the selected model.")
                              : undefined,
                  };
                })}
                onRemove={(name) => {
                  setAgentModels(withoutAssignment(agentModels, name));
                  setAgentReasoning(withoutAssignment(agentReasoning, name));
                  setAgentFallbacks(withoutAssignment(agentFallbacks, name));
                  setSaveStatus("idle");
                }}
              />
            ) : null}
          </div>
        ) : null}
      </SettingsRow>
      {!readOnly || needsAttention ? (
        <div className="sticky bottom-0 z-10 space-y-3 border-t border-border/60 bg-background px-3 py-3 sm:px-4">
          {invalid ? (
            <p role="alert" className="text-xs text-destructive">
              {t("Clear or reassign unavailable role models before saving.")}
            </p>
          ) : null}
          {invalidReasoning ? (
            <p role="alert" className="text-xs text-destructive">
              {t("Clear or reassign unsupported thinking strengths before saving.")}
            </p>
          ) : null}
          {!readOnly ? (
            <div className="space-y-3" aria-busy={saving}>
              <p role="status" className="text-xs text-muted-foreground">
                {saving
                  ? t("Saving configuration…")
                  : saveStatus === "saved" && !dirty
                    ? t("Configuration saved")
                    : dirty && changeCount > 0
                      ? t(
                          "Unapplied changes: {count} · service binding, main model and roles save together.",
                          { count: changeCount },
                        )
                      : dirty
                        ? t(
                            "Unapplied changes · service binding, main model and roles save together.",
                          )
                        : t("Service binding, main model and roles save together.")}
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
                      "Saved OMO configuration changed elsewhere. Discard to load it, or keep this draft and apply it explicitly.",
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
                    setAgentModels(roleModels(snapshot.config, "agentModels"));
                    setCategoryModels(snapshotCategoryRoles.models);
                    setAgentReasoning(roleModels(snapshot.config, "agentReasoning"));
                    setCategoryReasoning(snapshotCategoryRoles.reasoning);
                    setAgentFallbacks(roleFallbacks(snapshot.config, "agentFallbacks"));
                    setCategoryFallbacks(snapshotCategoryRoles.fallbacks);
                    const savedDepth: unknown =
                      snapshot.config && typeof snapshot.config === "object"
                        ? Reflect.get(snapshot.config, "taskMaxDepth")
                        : undefined;
                    setTaskMaxDepth(
                      typeof savedDepth === "number" && savedDepth >= 1 && savedDepth <= 4
                        ? savedDepth
                        : 2,
                    );
                    setTaskWorktreeIsolation(
                      snapshot.config && typeof snapshot.config === "object"
                        ? Reflect.get(snapshot.config, "taskWorktreeIsolation") === true
                        : false,
                    );
                    setSaveStatus("idle");
                    setConflict(false);
                    onReset?.();
                  }}
                >
                  {t("Discard changes")}
                </Button>
                <Button
                  size="xl"
                  disabled={invalid || invalidReasoning || !canSave || saving || !dirty || conflict}
                  onClick={async () => {
                    setSaving(true);
                    onSavingChange?.(true);
                    setSaveStatus("idle");
                    const nextConfig: Record<string, unknown> = {
                      ...(instance.config && typeof instance.config === "object"
                        ? instance.config
                        : {}),
                      agentModels,
                      categoryModels: categoryModelState,
                      agentReasoning,
                      categoryReasoning,
                    };
                    if (
                      JSON.stringify(agentFallbacks) !==
                      JSON.stringify(roleFallbacks(snapshot.config, "agentFallbacks"))
                    )
                      nextConfig.agentFallbacks = agentFallbacks;
                    if (
                      JSON.stringify(categoryFallbackState) !==
                      JSON.stringify(roleFallbacks(snapshot.config, "categoryFallbacks"))
                    )
                      nextConfig.categoryFallbacks = categoryFallbackState;
                    const savedDepth: unknown =
                      snapshot.config && typeof snapshot.config === "object"
                        ? Reflect.get(snapshot.config, "taskMaxDepth")
                        : undefined;
                    if (taskMaxDepth !== (typeof savedDepth === "number" ? savedDepth : 2))
                      nextConfig.taskMaxDepth = taskMaxDepth;
                    const savedIsolation =
                      snapshot.config &&
                      typeof snapshot.config === "object" &&
                      Reflect.get(snapshot.config, "taskWorktreeIsolation") === true;
                    if (taskWorktreeIsolation !== savedIsolation)
                      nextConfig.taskWorktreeIsolation = taskWorktreeIsolation;
                    const next = { ...instance, config: nextConfig };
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
                      : t("Apply OMO models")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function omoBoundRoleModels(
  targets: readonly ModelServiceTarget[],
  services: ServerSettings["modelServices"],
  logical = false,
) {
  const showSource = new Set(targets.map((target) => target.ref.serviceId)).size > 1;
  const sourceLabels = modelServiceSourceLabels(services);
  return targets.filter(isModelServiceTargetAvailable).map((target) => {
    const name = modelServiceTargetName(target, false);
    const source = sourceLabels.get(target.ref.serviceId);
    return {
      slug: `cox/${target.id}`,
      name: logical ? target.id : showSource && source ? `${source} · ${name}` : name,
      modelId: target.ref.modelId,
      reasoningLevels: omoModelReasoningLevels(target.model),
    };
  });
}
