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
import {
  OMO_LEGACY_AGENT_NAMES,
  OMO_NATIVE_AGENT_ROLES,
  OMO_NATIVE_CATEGORY_ROLES,
  officialOmoAssignment,
  omoRoleInfo,
  type OmoRoleKind,
} from "@t3tools/shared/omoRoles";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";
import { OmoOfficialRecommendations } from "./OmoRecommendationControl";
import { OmoLegacyRoles, OmoRoleCard, type OmoRoleModel } from "./OmoRoleCard";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { OmoMemoryInspectorDialog } from "./OmoMemoryInspectorDialog";

const AGENT_ROLES = OMO_NATIVE_AGENT_ROLES.map((role) => role.name);
const CATEGORY_ROLES = OMO_NATIVE_CATEGORY_ROLES.map((role) => role.name);
const isOmoRoleName = Schema.is(OmoRoleName);
const isOmoReasoningLevel = Schema.is(OmoReasoningLevel);
type RoleModel = OmoRoleModel;

function categoryAssignments(value: Record<string, string>): Record<string, string> {
  return Object.hasOwn(value, "deep-low")
    ? { ...value, deep: value["deep-low"]! }
    : Object.hasOwn(value, "deep")
      ? { ...value, "deep-low": value.deep! }
      : value;
}

function categoryFallbackAssignments(
  value: Record<string, OmoRoleFallbackEntry[]>,
): Record<string, OmoRoleFallbackEntry[]> {
  return Object.hasOwn(value, "deep-low")
    ? { ...value, deep: value["deep-low"] ?? [] }
    : Object.hasOwn(value, "deep")
      ? { ...value, "deep-low": value.deep ?? [] }
      : value;
}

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
  return JSON.stringify([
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

function hiddenRoleNames(kind: OmoRoleKind): ReadonlyArray<string> {
  return kind === "agent" ? OMO_LEGACY_AGENT_NAMES : ["deep"];
}

function visibleRoles(
  kind: OmoRoleKind,
  value: Record<string, string>,
  reasoning: Record<string, string>,
  fallbacks: Record<string, OmoRoleFallbackEntry[]>,
): string[] {
  const hidden = hiddenRoleNames(kind);
  return [
    ...new Set([
      ...(kind === "agent" ? AGENT_ROLES : CATEGORY_ROLES),
      ...Object.keys(value),
      ...Object.keys(reasoning),
      ...Object.keys(fallbacks),
    ]),
  ].filter((role) => !hidden.includes(role));
}

function updateAssignment(
  kind: OmoRoleKind,
  assignments: Record<string, string>,
  role: string,
  selected: string,
): Record<string, string> {
  const next = { ...assignments, [role]: selected };
  if (kind === "category" && ["deep", "deep-low"].includes(role)) {
    const alias = role === "deep" ? "deep-low" : "deep";
    if (Object.hasOwn(assignments, alias)) next[alias] = selected;
  }
  return next;
}

function updateFallbackAssignment(
  kind: OmoRoleKind,
  fallbacks: Record<string, OmoRoleFallbackEntry[]>,
  role: string,
  selected: ReadonlyArray<OmoRoleFallbackEntry>,
): Record<string, OmoRoleFallbackEntry[]> {
  const next = { ...fallbacks, [role]: [...selected] };
  if (kind === "category" && ["deep", "deep-low"].includes(role)) {
    const alias = role === "deep" ? "deep-low" : "deep";
    if (Object.hasOwn(fallbacks, alias)) next[alias] = [...selected];
  }
  return next;
}

function legacyRoleNames(
  value: Record<string, string>,
  reasoning: Record<string, string>,
): string[] {
  return OMO_LEGACY_AGENT_NAMES.filter(
    (name) => Object.hasOwn(value, name) || Object.hasOwn(reasoning, name),
  );
}

function withoutRole(assignments: Record<string, string>, role: string): Record<string, string> {
  return Object.fromEntries(Object.entries(assignments).filter(([name]) => name !== role));
}

function RoleModelFields({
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
  expandVersion,
  routing,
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
  readonly expandVersion: number;
  readonly routing: ReadonlyArray<OmoModelRoutingRow> | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const effectiveValue = kind === "category" ? categoryAssignments(value) : value;
  const effectiveReasoning = kind === "category" ? categoryAssignments(reasoning) : reasoning;
  const effectiveFallbacks =
    kind === "category" ? categoryFallbackAssignments(fallbacks) : fallbacks;
  const roles = visibleRoles(kind, value, reasoning, fallbacks);
  const invalidCount = roles.filter(
    (role) =>
      (managed &&
        effectiveValue[role] &&
        !models.some((model) => model.slug === effectiveValue[role])) ||
      (effectiveReasoning[role] &&
        !reasoningLevelsForRole(models, managed, effectiveValue[role] || inheritedSlug).some(
          (level) => level === effectiveReasoning[role],
        )) ||
      (effectiveFallbacks[role] ?? []).some((entry) => {
        const slug = omoFallbackModelSlug(entry);
        const level = omoFallbackReasoning(entry);
        return (
          (managed && !models.some((model) => model.slug === slug)) ||
          Boolean(
            level &&
            !reasoningLevelsForRole(models, managed, slug).some((candidate) => candidate === level),
          )
        );
      }),
  ).length;
  const [disclosure, setDisclosure] = useState({
    open: kind === "agent" || Object.keys(value).length > 0 || invalidCount > 0,
    version: expandVersion,
    invalidCount,
  });
  if (disclosure.version !== expandVersion || disclosure.invalidCount !== invalidCount) {
    setDisclosure({
      open: disclosure.open || expandVersion !== disclosure.version || invalidCount > 0,
      version: expandVersion,
      invalidCount,
    });
  }
  const open = disclosure.open;
  const query = search.trim().toLowerCase();
  const matchingRoles = roles.filter((role) => {
    const info = omoRoleInfo(kind, role);
    return [role, ...(info ? [t(info.title), t(info.summary)] : [])].some((text) =>
      text.toLowerCase().includes(query),
    );
  });
  const validName =
    isOmoRoleName(name) &&
    !roles.includes(name) &&
    !hiddenRoleNames(kind).includes(name) &&
    !Object.hasOwn(value, name);
  return (
    <div className="min-w-0 border-b border-border/60 pb-3">
      <Collapsible
        open={open}
        onOpenChange={(next) => setDisclosure({ ...disclosure, open: next })}
      >
        <CollapsibleTrigger variant="omo-roles">
          <ChevronRightIcon
            aria-hidden
            className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span className="text-sm font-medium">{title}</span>
          <span className="ml-auto text-xs text-muted-foreground">
            {t("{count} roles · {assigned} assigned", {
              count: roles.length,
              assigned: roles.filter((role) => effectiveValue[role]).length,
            })}
          </span>
          {invalidCount > 0 ? (
            <span className="text-xs text-destructive">
              {t("{count} unavailable", { count: invalidCount })}
            </span>
          ) : null}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <fieldset className="min-w-0 space-y-2 pt-2" disabled={readOnly}>
            <legend className="sr-only">{title}</legend>
            <label className="flex min-h-11 min-w-0 items-center">
              <Input
                size="lg"
                aria-label={t("Search {group}", { group: title })}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("Search roles")}
              />
            </label>
            <div className="grid min-w-0 gap-3">
              {matchingRoles.map((role) => {
                const info = omoRoleInfo(kind, role);
                const slug = effectiveValue[role] ?? "";
                const official = managed && info ? officialOmoAssignment(info, models) : undefined;
                return (
                  <OmoRoleCard
                    key={role}
                    id={`${id}-${role}`}
                    role={role}
                    info={info}
                    routing={routing?.find(
                      (row) =>
                        row.kind === kind &&
                        (row.name === role ||
                          (kind === "category" && role === "deep-low" && row.name === "deep")),
                    )}
                    slug={slug}
                    fallbacks={effectiveFallbacks[role] ?? []}
                    level={effectiveReasoning[role] ?? ""}
                    levels={reasoningLevelsForRole(models, managed, slug || inheritedSlug)}
                    models={models}
                    managed={managed}
                    readOnly={readOnly}
                    inheritedModel={inheritedModel}
                    inheritedReasoning={inheritedReasoning}
                    official={official}
                    onModelChange={(selected) =>
                      onChange(updateAssignment(kind, value, role, selected))
                    }
                    onReasoningChange={(selected) =>
                      onReasoningChange(updateAssignment(kind, reasoning, role, selected))
                    }
                    onFallbackChange={(selected) =>
                      onFallbackChange(updateFallbackAssignment(kind, fallbacks, role, selected))
                    }
                    onUseOfficial={() => {
                      if (!official) return;
                      onChange(updateAssignment(kind, value, role, official.model));
                      onReasoningChange(
                        updateAssignment(kind, reasoning, role, official.reasoning),
                      );
                    }}
                  />
                );
              })}
            </div>
            {matchingRoles.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("No matching roles")}</p>
            ) : null}
            {!readOnly ? (
              <div className="flex min-w-0 gap-2">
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
              <p role="alert" className="text-xs text-destructive">
                {t(
                  "Use a unique role name starting with a letter, followed by letters, digits, underscores or hyphens (up to 64 characters).",
                )}
              </p>
            ) : null}
          </fieldset>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

export function OmoSettingsSection({
  instance,
  environmentId,
  instanceId,
  savedInstance = instance,
  modelRouting,
  onReset,
  onSavingChange,
  models,
  readOnly,
  canSave = true,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly savedInstance?: ProviderInstanceConfig;
  readonly modelRouting?: ReadonlyArray<OmoModelRoutingRow> | undefined;
  readonly onReset?: () => void;
  readonly onSavingChange?: (saving: boolean) => void;
  readonly models: readonly RoleModel[];
  readonly readOnly: boolean;
  readonly canSave?: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
}) {
  const { t } = useTranslation();
  const [memoryInspectorOpen, setMemoryInspectorOpen] = useState(false);
  const [agentModels, setAgentModels] = useState(() => roleModels(instance.config, "agentModels"));
  const [categoryModels, setCategoryModels] = useState(() =>
    roleModels(instance.config, "categoryModels"),
  );
  const [agentFallbacks, setAgentFallbacks] = useState(() =>
    roleFallbacks(instance.config, "agentFallbacks"),
  );
  const [categoryFallbacks, setCategoryFallbacks] = useState(() =>
    roleFallbacks(instance.config, "categoryFallbacks"),
  );
  const [agentReasoning, setAgentReasoning] = useState(() =>
    roleModels(instance.config, "agentReasoning"),
  );
  const [categoryReasoning, setCategoryReasoning] = useState(() =>
    roleModels(instance.config, "categoryReasoning"),
  );
  const managed = instance.modelService !== undefined;
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflict] = useState(false);
  const [expandVersion, setExpandVersion] = useState(0);
  const savedTaskMaxDepth: unknown =
    savedInstance.config && typeof savedInstance.config === "object"
      ? Reflect.get(savedInstance.config, "taskMaxDepth")
      : undefined;
  const savedTaskWorktreeIsolation =
    savedInstance.config && typeof savedInstance.config === "object"
      ? Reflect.get(savedInstance.config, "taskWorktreeIsolation") === true
      : false;
  const sourceKey = configurationKey(savedInstance, {
    agents: roleModels(savedInstance.config, "agentModels"),
    categories: roleModels(savedInstance.config, "categoryModels"),
    agentReasoning: roleModels(savedInstance.config, "agentReasoning"),
    categoryReasoning: roleModels(savedInstance.config, "categoryReasoning"),
    agentFallbacks: roleFallbacks(savedInstance.config, "agentFallbacks"),
    categoryFallbacks: roleFallbacks(savedInstance.config, "categoryFallbacks"),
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
    categories: categoryModels,
    agentReasoning,
    categoryReasoning,
    agentFallbacks,
    categoryFallbacks,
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
      setCategoryModels(roleModels(savedInstance.config, "categoryModels"));
      setAgentReasoning(roleModels(savedInstance.config, "agentReasoning"));
      setCategoryReasoning(roleModels(savedInstance.config, "categoryReasoning"));
      setAgentFallbacks(roleFallbacks(savedInstance.config, "agentFallbacks"));
      setCategoryFallbacks(roleFallbacks(savedInstance.config, "categoryFallbacks"));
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
    ([...Object.values(agentModels), ...Object.values(categoryModels)].some(
      (slug) => slug !== "" && !models.some((model) => model.slug === slug),
    ) ||
      [...Object.values(agentFallbacks), ...Object.values(categoryFallbacks)]
        .flat()
        .some((entry) => !models.some((model) => model.slug === omoFallbackModelSlug(entry))));
  const invalidReasoning =
    (
      [
        [agentModels, agentReasoning],
        [categoryAssignments(categoryModels), categoryAssignments(categoryReasoning)],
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
    [
      ...Object.values(agentFallbacks),
      ...Object.values(categoryFallbackAssignments(categoryFallbacks)),
    ]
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
  return (
    <SettingsRow
      title={t("OMO native roles")}
      description={t(
        "Assign models to native agents and categories. Empty assignments inherit the main model.",
      )}
    >
      <div className="min-w-0 space-y-4">
        {environmentId && instanceId ? (
          <div className="flex justify-end">
            <Button size="sm" variant="outline" onClick={() => setMemoryInspectorOpen(true)}>
              {t("Inspect memory")}
            </Button>
            <OmoMemoryInspectorDialog
              environmentId={environmentId}
              instanceId={instanceId}
              readOnly={readOnly}
              open={memoryInspectorOpen}
              onOpenChange={setMemoryInspectorOpen}
            />
          </div>
        ) : null}
        {readOnly ? (
          <p className="text-xs text-muted-foreground">{t("These settings are read-only.")}</p>
        ) : null}
        {managed && !readOnly ? (
          <OmoOfficialRecommendations
            dirty={dirty}
            disabled={saving || models.length === 0}
            onApply={() => {
              const unmatched: string[] = [];
              let nextAgents = agentModels;
              let nextAgentReasoning = agentReasoning;
              let nextCategories = categoryModels;
              let nextCategoryReasoning = categoryReasoning;
              for (const info of [...OMO_NATIVE_AGENT_ROLES, ...OMO_NATIVE_CATEGORY_ROLES]) {
                const official = officialOmoAssignment(info, models);
                if (!official) {
                  unmatched.push(info.name);
                } else if (info.kind === "agent") {
                  nextAgents = updateAssignment("agent", nextAgents, info.name, official.model);
                  nextAgentReasoning = updateAssignment(
                    "agent",
                    nextAgentReasoning,
                    info.name,
                    official.reasoning,
                  );
                } else {
                  nextCategories = updateAssignment(
                    "category",
                    nextCategories,
                    info.name,
                    official.model,
                  );
                  nextCategoryReasoning = updateAssignment(
                    "category",
                    nextCategoryReasoning,
                    info.name,
                    official.reasoning,
                  );
                }
              }
              setAgentModels(nextAgents);
              setAgentReasoning(nextAgentReasoning);
              setCategoryModels(nextCategories);
              setCategoryReasoning(nextCategoryReasoning);
              setExpandVersion((version) => version + 1);
              setSaveStatus("idle");
              return unmatched;
            }}
          />
        ) : null}
        <div className="grid gap-2 rounded-lg border border-border/60 p-3">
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
        <RoleModelFields
          title={t("Agents")}
          kind="agent"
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
          expandVersion={expandVersion}
        />
        <RoleModelFields
          title={t("Categories")}
          kind="category"
          routing={modelRouting}
          value={categoryModels}
          reasoning={categoryReasoning}
          fallbacks={categoryFallbacks}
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
          expandVersion={expandVersion}
        />
        {legacyRoleNames(agentModels, agentReasoning).length > 0 ? (
          <OmoLegacyRoles
            readOnly={readOnly || saving}
            roles={legacyRoleNames(agentModels, agentReasoning).map((name) => {
              const slug = agentModels[name] ?? "";
              const level = agentReasoning[name] ?? "";
              return {
                name,
                summary: [slug || t("Inherit main model"), level].filter(Boolean).join(" · "),
                error:
                  managed && slug && !models.some((model) => model.slug === slug)
                    ? t("Unavailable model: {model}", { model: slug })
                    : level &&
                        !reasoningLevelsForRole(models, managed, slug || inheritedSlug).some(
                          (candidate) => candidate === level,
                        )
                      ? t("This thinking strength is not supported by the selected model.")
                      : undefined,
              };
            })}
            onRemove={(name) => {
              setAgentModels(withoutRole(agentModels, name));
              setAgentReasoning(withoutRole(agentReasoning, name));
              setSaveStatus("idle");
            }}
          />
        ) : null}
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
          <div className="space-y-3 border-t border-border/60 pt-3" aria-busy={saving}>
            <p role="status" className="text-xs text-muted-foreground">
              {saving
                ? t("Saving configuration…")
                : saveStatus === "saved" && !dirty
                  ? t("Configuration saved")
                  : dirty
                    ? t("Unapplied changes · service binding, main model and roles save together.")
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
                  setCategoryModels(roleModels(snapshot.config, "categoryModels"));
                  setAgentReasoning(roleModels(snapshot.config, "agentReasoning"));
                  setCategoryReasoning(roleModels(snapshot.config, "categoryReasoning"));
                  setAgentFallbacks(roleFallbacks(snapshot.config, "agentFallbacks"));
                  setCategoryFallbacks(roleFallbacks(snapshot.config, "categoryFallbacks"));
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
                    categoryModels,
                    agentReasoning,
                    categoryReasoning,
                  };
                  if (
                    JSON.stringify(agentFallbacks) !==
                    JSON.stringify(roleFallbacks(snapshot.config, "agentFallbacks"))
                  )
                    nextConfig.agentFallbacks = agentFallbacks;
                  if (
                    JSON.stringify(categoryFallbacks) !==
                    JSON.stringify(roleFallbacks(snapshot.config, "categoryFallbacks"))
                  )
                    nextConfig.categoryFallbacks = categoryFallbacks;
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
    </SettingsRow>
  );
}

export function omoBoundRoleModels(
  targets: readonly ModelServiceTarget[],
  services: ServerSettings["modelServices"],
) {
  const showSource = new Set(targets.map((target) => target.ref.serviceId)).size > 1;
  const sourceLabels = modelServiceSourceLabels(services);
  return targets.filter(isModelServiceTargetAvailable).map((target) => {
    const name = modelServiceTargetName(target, false);
    const source = sourceLabels.get(target.ref.serviceId);
    return {
      slug: `cox/${target.id}`,
      name: showSource && source ? `${source} · ${name}` : name,
      modelId: target.ref.modelId,
      reasoningLevels: omoModelReasoningLevels(target.model),
    };
  });
}
