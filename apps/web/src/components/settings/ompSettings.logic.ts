import {
  OMP_BUNDLED_AGENTS,
  OMP_EDIT_MODES,
  OMP_MEMORY_BACKENDS,
  OMP_MODEL_ROLES,
  OMP_VERSION_GATED_SETTINGS,
  parseOmpSelector,
  type ParsedOmpSelector,
} from "@t3tools/provider-omp/settings";
import {
  recommendOmpRoleModel,
  recommendOmpRoleModels,
  type OmpCatalogModel,
  type OmpRoleRecommendation,
} from "@t3tools/shared/ompRoles";
import {
  resolveOmpAutoRoles,
  type OmpAutoRoleCatalogModel,
  type OmpAutoRoleOptions,
} from "@t3tools/shared/ompAutoRoles";

export {
  OMP_BUNDLED_AGENTS,
  OMP_EDIT_MODES,
  OMP_MEMORY_BACKENDS,
  OMP_MODEL_ROLES,
  OMP_VERSION_GATED_SETTINGS,
  parseOmpSelector,
  type ParsedOmpSelector,
};

export type OmpEditMode = (typeof OMP_EDIT_MODES)[number];
export type OmpMemoryBackend = (typeof OMP_MEMORY_BACKENDS)[number];
export type OmpTriState = "inherit" | "on" | "off";
export type OmpRecommendationMode = "fill-unset" | "overwrite";

export const OMP_CONFIGURABLE_RECOMMENDATION_ROLES = ["smol", "slow", "judge"] as const;
const OMP_MANUAL_RECOMMENDATION_ROLES: ReadonlySet<string> = new Set([
  ...OMP_CONFIGURABLE_RECOMMENDATION_ROLES,
  "image",
  "web",
]);

export interface OmpRecommendationSource {
  readonly slug: string;
  readonly modelId?: string | undefined;
  readonly kind?: OmpCatalogModel["kind"] | undefined;
  readonly serviceId?: string | undefined;
  readonly serviceName?: string | undefined;
}

export interface OmpRecommendedSelector {
  readonly selector: string;
}

export interface OmpModelPreset {
  readonly modelRoles: Record<string, string>;
  readonly defaultThinkingLevel?: string | undefined;
}

export interface OmpSettingsDraft {
  readonly roleModels: Record<string, string>;
  readonly roleFallbacks: Record<string, string[]>;
  readonly agentModels: Record<string, string>;
  readonly taskMaxConcurrency?: number | undefined;
  readonly taskMaxRecursionDepth?: number | undefined;
  readonly taskIsolation?: boolean | undefined;
  readonly taskCapEffortAtParent?: boolean | undefined;
  readonly thinkingTitles?: boolean | undefined;
  readonly advisorEnabled?: boolean | undefined;
  readonly prewalkEnabled?: boolean | undefined;
  readonly modelPresets: Record<string, OmpModelPreset>;
  readonly modelPreset?: string | undefined;
  readonly compactionEnabled?: boolean | undefined;
  readonly compactionThresholdPercent?: number | undefined;
  readonly compactionKeepRecentTokens?: number | undefined;
  readonly memoryBackend?: OmpMemoryBackend | undefined;
  readonly editMode?: OmpEditMode | undefined;
  readonly lspEnabled?: boolean | undefined;
  readonly evalPython?: boolean | undefined;
  readonly evalJavaScript?: boolean | undefined;
  readonly mcpNamespaceThreshold?: number | undefined;
  readonly autoRoleModels?: boolean | undefined;
}

const OMP_RECORD_KEYS = ["roleModels", "roleFallbacks", "agentModels", "modelPresets"] as const;
const OMP_SCALAR_KEYS = [
  "taskMaxConcurrency",
  "taskMaxRecursionDepth",
  "taskIsolation",
  "taskCapEffortAtParent",
  "thinkingTitles",
  "advisorEnabled",
  "prewalkEnabled",
  "modelPreset",
  "compactionEnabled",
  "compactionThresholdPercent",
  "compactionKeepRecentTokens",
  "memoryBackend",
  "editMode",
  "lspEnabled",
  "evalPython",
  "evalJavaScript",
  "mcpNamespaceThreshold",
  "autoRoleModels",
] as const;

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringRecord(value: unknown): Record<string, string> {
  const record = objectValue(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function fallbackRecord(value: unknown): Record<string, string[]> {
  const record = objectValue(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record).flatMap(([role, entries]) =>
      Array.isArray(entries) && entries.every((entry) => typeof entry === "string")
        ? [[role, [...entries]]]
        : [],
    ),
  );
}

function presetRecord(value: unknown): Record<string, OmpModelPreset> {
  const record = objectValue(value);
  if (!record) return {};
  const presets: Record<string, OmpModelPreset> = {};
  for (const [name, entry] of Object.entries(record)) {
    const preset = objectValue(entry);
    if (!preset) continue;
    const defaultThinkingLevel = preset.defaultThinkingLevel;
    presets[name] = {
      modelRoles: stringRecord(preset.modelRoles),
      ...(typeof defaultThinkingLevel === "string" && defaultThinkingLevel
        ? { defaultThinkingLevel }
        : {}),
    };
  }
  return presets;
}

function optionalBoolean(config: Record<string, unknown>, key: string): boolean | undefined {
  const value = config[key];
  return typeof value === "boolean" ? value : undefined;
}

function optionalNumber(config: Record<string, unknown>, key: string): number | undefined {
  const value = config[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalString(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value ? value : undefined;
}

function optionalLiteral<Value extends string>(
  config: Record<string, unknown>,
  key: string,
  values: readonly Value[],
): Value | undefined {
  const value = config[key];
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as Value)
    : undefined;
}

export function emptyOmpSettings(): OmpSettingsDraft {
  return { roleModels: {}, roleFallbacks: {}, agentModels: {}, modelPresets: {} };
}

export function readOmpSettings(value: unknown): OmpSettingsDraft {
  const config = objectValue(value) ?? {};
  return {
    roleModels: stringRecord(config.roleModels),
    roleFallbacks: fallbackRecord(config.roleFallbacks),
    agentModels: stringRecord(config.agentModels),
    taskMaxConcurrency: optionalNumber(config, "taskMaxConcurrency"),
    taskMaxRecursionDepth: optionalNumber(config, "taskMaxRecursionDepth"),
    taskIsolation: optionalBoolean(config, "taskIsolation"),
    taskCapEffortAtParent: optionalBoolean(config, "taskCapEffortAtParent"),
    thinkingTitles: optionalBoolean(config, "thinkingTitles"),
    advisorEnabled: optionalBoolean(config, "advisorEnabled"),
    prewalkEnabled: optionalBoolean(config, "prewalkEnabled"),
    modelPresets: presetRecord(config.modelPresets),
    modelPreset: optionalString(config, "modelPreset"),
    compactionEnabled: optionalBoolean(config, "compactionEnabled"),
    compactionThresholdPercent: optionalNumber(config, "compactionThresholdPercent"),
    compactionKeepRecentTokens: optionalNumber(config, "compactionKeepRecentTokens"),
    memoryBackend: optionalLiteral(config, "memoryBackend", OMP_MEMORY_BACKENDS),
    editMode: optionalLiteral(config, "editMode", OMP_EDIT_MODES),
    lspEnabled: optionalBoolean(config, "lspEnabled"),
    evalPython: optionalBoolean(config, "evalPython"),
    evalJavaScript: optionalBoolean(config, "evalJavaScript"),
    mcpNamespaceThreshold: optionalNumber(config, "mcpNamespaceThreshold"),
    autoRoleModels: optionalBoolean(config, "autoRoleModels"),
  };
}

function nonEmptySelectors(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter(([, selector]) => selector.trim().length > 0),
  );
}

export function normalizeOmpSettings(draft: OmpSettingsDraft): OmpSettingsDraft {
  return {
    ...draft,
    roleModels: nonEmptySelectors(draft.roleModels),
    agentModels: nonEmptySelectors(draft.agentModels),
    modelPresets: Object.fromEntries(
      Object.entries(draft.modelPresets).map(([name, preset]) => [
        name,
        {
          modelRoles: nonEmptySelectors(preset.modelRoles),
          ...(preset.defaultThinkingLevel
            ? { defaultThinkingLevel: preset.defaultThinkingLevel }
            : {}),
        },
      ]),
    ),
  };
}

export function applyOmpSettings(
  config: unknown,
  value: OmpSettingsDraft,
): Record<string, unknown> {
  const draft = normalizeOmpSettings(value);
  const next = { ...objectValue(config) };
  for (const key of OMP_RECORD_KEYS) {
    const value = draft[key];
    if (Object.keys(value).length === 0) Reflect.deleteProperty(next, key);
    else next[key] = value;
  }
  for (const key of OMP_SCALAR_KEYS) {
    const value = draft[key];
    if (value === undefined) Reflect.deleteProperty(next, key);
    else next[key] = value;
  }
  return next;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const record = objectValue(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record)
      .filter((entry) => entry[1] !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

export function ompConfigurationKey(modelService: unknown, draft: OmpSettingsDraft): string {
  return JSON.stringify(canonical([modelService ?? null, normalizeOmpSettings(draft)]));
}

type OmpKnownModels = ReadonlyArray<string> | ReadonlySet<string> | undefined;

export function formatOmpSelector(
  target: string,
  thinkingLevel?: string,
  modelSlugs?: OmpKnownModels,
): string {
  const parsed = parseOmpSelector(target, modelSlugs);
  const base = parsed?.target ?? target.trim();
  const level = thinkingLevel?.trim();
  return base && level ? `${base}:${level}` : base;
}

export function ompSelectorRole(
  selector: string | undefined,
  modelSlugs?: OmpKnownModels,
): string | undefined {
  const target = selector ? parseOmpSelector(selector, modelSlugs)?.target : undefined;
  return target?.startsWith("@") && target.length > 1 ? target.slice(1) : undefined;
}

export function ompSelectorModel(
  selector: string | undefined,
  modelSlugs?: OmpKnownModels,
): string | undefined {
  const target = selector ? parseOmpSelector(selector, modelSlugs)?.target : undefined;
  return target && !target.startsWith("@") ? target : undefined;
}

export function ompRecommendationCatalog(
  models: readonly OmpRecommendationSource[],
  bound: boolean,
): readonly OmpAutoRoleCatalogModel[] {
  return models.map((model) => {
    if (bound) {
      return {
        slug: model.slug,
        provider: "cox",
        modelId: model.modelId ?? model.slug.replace(/^cox\//, ""),
        kind: "chat",
        ...(model.serviceId ? { serviceId: model.serviceId } : {}),
        ...(model.serviceName ? { serviceName: model.serviceName } : {}),
      };
    }
    const separator = model.slug.indexOf("/");
    const provider = separator > 0 ? model.slug.slice(0, separator) : undefined;
    const modelId = separator > 0 ? model.slug.slice(separator + 1) : model.slug;
    const base = {
      slug: model.slug,
      ...(provider ? { provider } : {}),
      ...(modelId ? { modelId } : {}),
    };
    const kind =
      model.kind ??
      (recommendOmpRoleModel("web", [{ ...base, kind: "search" }])
        ? "search"
        : recommendOmpRoleModel("image", [{ ...base, kind: "image" }])
          ? "image"
          : undefined);
    return { ...base, ...(kind ? { kind } : {}) };
  });
}

export function ompRoleRecommendations(
  catalog: readonly OmpCatalogModel[],
): Readonly<Record<string, OmpRoleRecommendation>> {
  return recommendOmpRoleModels(catalog);
}

export function ompAutomaticRoleRecommendations(
  catalog: readonly OmpAutoRoleCatalogModel[],
  options: OmpAutoRoleOptions = {},
): ReturnType<typeof resolveOmpAutoRoles> {
  return resolveOmpAutoRoles(catalog, options);
}

export function concreteOmpRoleRecommendation<Recommendation extends OmpRecommendedSelector>(
  recommendation: Recommendation | undefined,
): Recommendation | undefined {
  return recommendation && !recommendation.selector.trim().startsWith("@")
    ? recommendation
    : undefined;
}

const OMP_NATIVE_ROLE_FOLLOW: Readonly<Record<string, string>> = {
  advisor: "slow",
  tiny: "smol",
  memory: "tiny",
  widget: "smol",
};

export interface OmpInheritedRoleModel {
  readonly selector: string;
  readonly recommended: boolean;
}

export function ompRoleInheritancePath(role: string): readonly string[] {
  const path: string[] = [];
  let current = OMP_NATIVE_ROLE_FOLLOW[role];
  while (current && !path.includes(current)) {
    path.push(current);
    current = OMP_NATIVE_ROLE_FOLLOW[current];
  }
  return path;
}

export function resolveOmpInheritedRoleModel(
  role: string,
  roleModels: Readonly<Record<string, string | undefined>>,
  recommendations: Readonly<Record<string, OmpRecommendedSelector>>,
  automaticRoleModels: boolean,
): OmpInheritedRoleModel | undefined {
  const visited = new Set<string>();
  let current: string | undefined = role;
  while (current && !visited.has(current)) {
    visited.add(current);
    const configured: string | undefined = roleModels[current]?.trim();
    if (configured) {
      const target: string | undefined = parseOmpSelector(configured)?.target;
      if (!target) return undefined;
      if (target === "@default") return { selector: target, recommended: false };
      if (target.startsWith("@")) {
        current = target.slice(1);
        continue;
      }
      return { selector: target, recommended: false };
    }
    if (automaticRoleModels) {
      const recommendation = concreteOmpRoleRecommendation(recommendations[current]);
      if (recommendation) return { selector: recommendation.selector, recommended: true };
    }
    current = OMP_NATIVE_ROLE_FOLLOW[current];
  }
  return undefined;
}

export function applyOmpRoleRecommendations(
  draft: OmpSettingsDraft,
  recommendations: Readonly<Record<string, OmpRecommendedSelector>>,
  options: {
    readonly mode: OmpRecommendationMode;
    readonly roles: readonly string[];
    readonly manualSelections?: Readonly<Record<string, string | undefined>> | undefined;
  },
): OmpSettingsDraft {
  const selected = new Set(options.roles);
  const manualSelections = options.manualSelections ?? {};
  const roleModels = { ...draft.roleModels };
  const roles = new Set([
    ...OMP_CONFIGURABLE_RECOMMENDATION_ROLES,
    ...Object.keys(manualSelections),
  ]);
  for (const role of roles) {
    if (!selected.has(role)) continue;
    if (Object.hasOwn(manualSelections, role)) {
      if (!OMP_MANUAL_RECOMMENDATION_ROLES.has(role)) continue;
      const selector = manualSelections[role]?.trim();
      if (selector) roleModels[role] = selector;
      else Reflect.deleteProperty(roleModels, role);
      continue;
    }
    if (!(OMP_CONFIGURABLE_RECOMMENDATION_ROLES as readonly string[]).includes(role)) continue;
    const recommendation = concreteOmpRoleRecommendation(recommendations[role]);
    if (!recommendation) continue;
    if (options.mode === "fill-unset" && roleModels[role]?.trim()) continue;
    roleModels[role] = recommendation.selector;
  }
  return { ...draft, roleModels };
}

export function withOmpThinkingLevel(
  selector: string,
  thinkingLevel?: string,
  modelSlugs?: OmpKnownModels,
): string {
  const parsed = parseOmpSelector(selector, modelSlugs);
  return parsed ? formatOmpSelector(parsed.target, thinkingLevel, modelSlugs) : "";
}

export function createsOmpRoleCycle(
  selectors: Record<string, string>,
  sourceRole: string,
  targetRole: string,
): boolean {
  if (sourceRole === targetRole) return true;
  const visited = new Set<string>();
  let current: string | undefined = targetRole;
  while (current && !visited.has(current)) {
    if (current === sourceRole) return true;
    visited.add(current);
    current = ompSelectorRole(selectors[current]);
  }
  return false;
}

export function ompRoleReferenceCycles(selectors: Record<string, string>): ReadonlySet<string> {
  const cycleRoles = new Set<string>();
  for (const role of Object.keys(selectors)) {
    const visited = new Set<string>();
    let current: string | undefined = role;
    while (current && !visited.has(current)) {
      visited.add(current);
      current = ompSelectorRole(selectors[current]);
    }
    if (current) visited.forEach((visitedRole) => cycleRoles.add(visitedRole));
  }
  return cycleRoles;
}

export function resolveOmpRoleModel(
  role: string,
  selectors: Record<string, string>,
  modelSlugs?: OmpKnownModels,
): ParsedOmpSelector | undefined {
  const visited = new Set<string>();
  let current: string | undefined = role;
  let thinkingLevel: string | undefined;
  while (current && !visited.has(current)) {
    visited.add(current);
    const parsed = parseOmpSelector(selectors[current] ?? "", modelSlugs);
    if (!parsed) return undefined;
    thinkingLevel ??= parsed.thinkingLevel;
    const reference = ompSelectorRole(selectors[current], modelSlugs);
    if (!reference) return { target: parsed.target, thinkingLevel };
    current = reference;
  }
  return undefined;
}

export function ompTriState(value: boolean | undefined): OmpTriState {
  return value === undefined ? "inherit" : value ? "on" : "off";
}

export function ompBooleanFromTriState(value: OmpTriState): boolean | undefined {
  return value === "inherit" ? undefined : value === "on";
}

export function compareOmpVersions(current: string, minimum: string): number {
  const parts = (version: string) =>
    version
      .trim()
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(current);
  const right = parts(minimum);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function ompVersionGate(
  version: string | null | undefined,
  minimum: string,
): string | undefined {
  return version && compareOmpVersions(version, minimum) < 0 ? minimum : undefined;
}

export function inheritedOmpRecursionDepth(version: string | null | undefined): 1 | 2 | undefined {
  if (!version) return undefined;
  const major = Number.parseInt(version.trim().replace(/^v/i, "").split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? (major >= 19 ? 1 : 2) : undefined;
}

export function withoutOmpKey<Value>(
  record: Record<string, Value>,
  key: string,
): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key));
}

export function changedOmpSettingsCount(
  saved: OmpSettingsDraft,
  current: OmpSettingsDraft,
): number {
  const normalizedSaved = normalizeOmpSettings(saved);
  const normalizedCurrent = normalizeOmpSettings(current);
  let count = 0;
  for (const key of OMP_RECORD_KEYS) {
    const savedRecord = normalizedSaved[key];
    const currentRecord = normalizedCurrent[key];
    const names = new Set([...Object.keys(savedRecord), ...Object.keys(currentRecord)]);
    for (const name of names) {
      if (JSON.stringify(savedRecord[name]) !== JSON.stringify(currentRecord[name])) count += 1;
    }
  }
  for (const key of OMP_SCALAR_KEYS) {
    if (normalizedSaved[key] !== normalizedCurrent[key]) count += 1;
  }
  return count;
}
