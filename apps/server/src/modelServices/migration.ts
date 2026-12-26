import {
  ModelServiceError,
  ProviderInstanceId,
  ProjectId,
  type ModelServiceId,
  type ModelServiceModelRef,
  type ModelServiceSource,
  type ProviderInstanceConfig,
  type ProjectSettingsOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  isModelServiceCollisionFallbackId,
  isModelServiceTargetAvailable,
  modelServiceDefaultRef,
  modelServicePhysicalTargets,
  modelServiceProtocols,
  modelServiceSources,
  modelServiceSplitPlan,
  modelServiceTargets,
  multiSourceModelServiceBinding,
  normalizeModelServiceSelection,
} from "@t3tools/shared/modelServices";
import * as Effect from "effect/Effect";

export function migrateSingleModelServices(settings: ServerSettings): ServerSettings {
  let changed = false;
  const modelServices = { ...settings.modelServices };
  for (const [id, service] of Object.entries(settings.modelServices)) {
    if (!service.protocols || new Set(service.protocols).size !== 1) continue;
    const { protocols, ...connection } = service;
    modelServices[id as ModelServiceId] = { ...connection, protocol: protocols[0] };
    changed = true;
  }
  const providerInstances = { ...settings.providerInstances };
  for (const id of Object.keys(providerInstances) as Array<keyof typeof providerInstances>) {
    const instance = providerInstances[id];
    const binding = instance?.modelService;
    if (!instance || !binding?.serviceId || !modelServices[binding.serviceId]?.protocol) continue;
    providerInstances[id] = {
      ...instance,
      modelService: multiSourceModelServiceBinding(binding, modelServices),
    };
    changed = true;
  }
  return changed ? { ...settings, modelServices, providerInstances } : settings;
}

export function migrateIgnoredModelServiceModels(
  settings: ServerSettings,
  legacyServices: Readonly<
    Record<string, { readonly models?: readonly { readonly ignored?: boolean }[] }>
  >,
): ServerSettings {
  const modelServices = { ...settings.modelServices };
  const removed = new Map<string, Set<string>>();
  let changed = false;
  for (const id of Object.keys(modelServices) as ModelServiceId[]) {
    const service = modelServices[id];
    const legacyModels = legacyServices[id]?.models;
    if (!service || !legacyModels?.some((model) => model.ignored !== undefined)) continue;
    changed = true;
    const removedIds = new Set<string>();
    const models = service.models.filter((model, index) => {
      if (legacyModels[index]?.ignored !== true) return true;
      removedIds.add(model.id);
      return false;
    });
    if (removedIds.size) {
      removed.set(id, removedIds);
      modelServices[id] = { ...service, models, revision: service.revision + 1 };
    }
  }
  if (!changed) return settings;

  const providerInstances = { ...settings.providerInstances };
  for (const id of Object.keys(providerInstances) as Array<keyof typeof providerInstances>) {
    const instance = providerInstances[id];
    const binding = instance?.modelService;
    if (!instance || !binding) continue;
    const removedTargets = modelServicePhysicalTargets(settings.modelServices, binding).filter(
      ({ ref }) => removed.get(ref.serviceId)?.has(ref.modelId),
    );
    if (!removedTargets.length) continue;
    const normalized = multiSourceModelServiceBinding(binding, settings.modelServices);
    const [first, ...rest] = modelServiceSources(normalized).flatMap((source) => {
      const removedIds = removed.get(source.serviceId);
      if (!removedIds) return [source];
      const modelIds = source.modelIds.filter((modelId) => !removedIds.has(modelId));
      if (source.modelIds.length && !modelIds.length) return [];
      return [
        {
          ...source,
          modelIds,
          ...(source.modelAliases
            ? {
                modelAliases: Object.fromEntries(
                  Object.entries(source.modelAliases).filter(([key]) => !removedIds.has(key)),
                ),
              }
            : {}),
        },
      ];
    });
    const { modelService: _binding, ...unbound } = instance;
    const { defaultModelRef, ...remainingBinding } = normalized;
    const nextBinding = first && {
      ...remainingBinding,
      ...(normalized.legacyAliases
        ? {
            legacyAliases: normalized.legacyAliases.filter(
              ({ model }) => !removed.get(model.serviceId)?.has(model.modelId),
            ),
          }
        : {}),
      sources: [first, ...rest] as const,
      ...(defaultModelRef && !removed.get(defaultModelRef.serviceId)?.has(defaultModelRef.modelId)
        ? { defaultModelRef }
        : {}),
    };
    let config = instance.config;
    if (
      instance.driver === "omo" &&
      config &&
      typeof config === "object" &&
      !Array.isArray(config)
    ) {
      const retiredSlugs = new Set(
        removedTargets.flatMap(({ id, legacyIds }) =>
          [id, ...legacyIds].map((slug) => "cox/" + slug),
        ),
      );
      if (nextBinding) {
        for (const target of modelServicePhysicalTargets(modelServices, nextBinding)) {
          retiredSlugs.delete("cox/" + target.id);
        }
      }
      const nextConfig: Record<string, unknown> = { ...config };
      for (const field of ["agentModels", "categoryModels"]) {
        const roles = nextConfig[field];
        if (roles && typeof roles === "object" && !Array.isArray(roles)) {
          nextConfig[field] = Object.fromEntries(
            Object.entries(roles).filter(
              ([, slug]) => typeof slug !== "string" || !retiredSlugs.has(slug),
            ),
          );
        }
      }
      config = nextConfig;
    }
    const updated = { ...unbound, ...(config !== undefined ? { config } : {}) };
    providerInstances[id] =
      nextBinding && modelServiceTargets(modelServices, nextBinding).length
        ? { ...updated, modelService: nextBinding }
        : { ...updated, enabled: false };
  }
  return { ...settings, modelServices, providerInstances };
}

type ConfigRecord = Record<string, unknown>;

const isConfigRecord = (value: unknown): value is ConfigRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface ModelReferenceRewriteOptions {
  readonly coxPrefix: boolean;
  readonly thinkingSuffix: boolean;
  readonly skipRoleReferences?: boolean;
}

function splitThinkingSuffix(
  value: string,
): { readonly base: string; readonly suffix: string } | undefined {
  const separator = value.lastIndexOf(":");
  if (separator <= 0 || separator >= value.length - 1) return undefined;
  return { base: value.slice(0, separator), suffix: value.slice(separator) };
}

function rewriteModelReference(
  value: string,
  mapping: ReadonlyMap<string, string>,
  options: ModelReferenceRewriteOptions,
): string | undefined {
  if (options.skipRoleReferences === true && value.startsWith("@")) return undefined;
  const exact = mapping.get(value);
  if (exact !== undefined) return exact === value ? undefined : exact;
  if (options.coxPrefix) {
    for (const prefix of ["cox/", "models/"]) {
      if (!value.startsWith(prefix)) continue;
      const rest = value.slice(prefix.length);
      const mapped = mapping.get(rest);
      if (mapped !== undefined) return mapped === rest ? undefined : prefix + mapped;
      if (options.thinkingSuffix) {
        const split = splitThinkingSuffix(rest);
        if (split) {
          const baseMapped = mapping.get(split.base);
          if (baseMapped !== undefined)
            return baseMapped === split.base ? undefined : prefix + baseMapped + split.suffix;
        }
      }
    }
  }
  if (options.thinkingSuffix) {
    const split = splitThinkingSuffix(value);
    if (split) {
      const mapped = mapping.get(split.base);
      if (mapped !== undefined) return mapped === split.base ? undefined : mapped + split.suffix;
    }
  }
  return undefined;
}

function rewriteStringValue(
  value: unknown,
  mapping: ReadonlyMap<string, string>,
  options: ModelReferenceRewriteOptions,
): unknown {
  if (typeof value !== "string") return value;
  return rewriteModelReference(value, mapping, options) ?? value;
}

function rewriteRecordValues(value: unknown, rewrite: (entry: unknown) => unknown): unknown {
  if (!isConfigRecord(value)) return value;
  let changed = false;
  const next: ConfigRecord = {};
  for (const [key, entry] of Object.entries(value)) {
    const rewritten = rewrite(entry);
    if (rewritten !== entry) changed = true;
    next[key] = rewritten;
  }
  return changed ? next : value;
}

function rewriteRecordKeys(value: unknown, rewrite: (key: string) => string | undefined): unknown {
  if (!isConfigRecord(value)) return value;
  let changed = false;
  const next: ConfigRecord = {};
  for (const [key, entry] of Object.entries(value)) {
    const rewritten = rewrite(key);
    if (rewritten !== undefined && rewritten !== key) {
      changed = true;
      next[rewritten] = entry;
    } else {
      next[key] = entry;
    }
  }
  return changed ? next : value;
}

function migrateCustomModels(
  value: unknown,
  mapping: ReadonlyMap<string, string>,
  driver: string,
): unknown {
  if (!Array.isArray(value)) return value;
  const options: ModelReferenceRewriteOptions = {
    coxPrefix: true,
    thinkingSuffix: driver === "omp",
  };
  let changed = false;
  const next = value.map((entry) => {
    if (typeof entry === "string") {
      const rewritten = rewriteModelReference(entry, mapping, options);
      if (rewritten === undefined) return entry;
      changed = true;
      return rewritten;
    }
    if (!isConfigRecord(entry) || typeof entry.slug !== "string") return entry;
    const rewritten = rewriteModelReference(entry.slug, mapping, options);
    if (rewritten === undefined) return entry;
    changed = true;
    return { ...entry, slug: rewritten };
  });
  return changed ? next : value;
}

function migrateOmoFallbacks(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
  const options: ModelReferenceRewriteOptions = { coxPrefix: true, thinkingSuffix: false };
  return rewriteRecordValues(value, (chain) => {
    if (!Array.isArray(chain)) return chain;
    let changed = false;
    const next = chain.map((entry) => {
      if (typeof entry === "string") {
        const rewritten = rewriteModelReference(entry, mapping, options);
        if (rewritten === undefined) return entry;
        changed = true;
        return rewritten;
      }
      if (!isConfigRecord(entry) || typeof entry.model !== "string") return entry;
      const rewritten = rewriteModelReference(entry.model, mapping, options);
      if (rewritten === undefined) return entry;
      changed = true;
      return { ...entry, model: rewritten };
    });
    return changed ? next : chain;
  });
}

function migrateOmpRoleFallbacks(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
  if (!isConfigRecord(value)) return value;
  const options: ModelReferenceRewriteOptions = {
    coxPrefix: true,
    thinkingSuffix: true,
    skipRoleReferences: true,
  };
  let changed = false;
  const next: ConfigRecord = {};
  for (const [key, chain] of Object.entries(value)) {
    const nextKey = rewriteModelReference(key, mapping, options) ?? key;
    let nextChain = chain;
    if (Array.isArray(chain)) {
      let chainChanged = false;
      const entries = chain.map((entry) => {
        if (typeof entry !== "string") return entry;
        const rewritten = rewriteModelReference(entry, mapping, options);
        if (rewritten === undefined) return entry;
        chainChanged = true;
        return rewritten;
      });
      if (chainChanged) nextChain = entries;
    }
    if (nextKey !== key || nextChain !== chain) changed = true;
    next[nextKey] = nextChain;
  }
  return changed ? next : value;
}

function migrateOmpModelPresets(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
  if (!isConfigRecord(value)) return value;
  const options: ModelReferenceRewriteOptions = {
    coxPrefix: true,
    thinkingSuffix: true,
    skipRoleReferences: true,
  };
  let changed = false;
  const next: ConfigRecord = {};
  for (const [name, preset] of Object.entries(value)) {
    if (!isConfigRecord(preset)) {
      next[name] = preset;
      continue;
    }
    const modelRoles = rewriteRecordValues(preset.modelRoles, (entry) =>
      rewriteStringValue(entry, mapping, options),
    );
    if (modelRoles !== preset.modelRoles) {
      changed = true;
      next[name] = { ...preset, modelRoles };
    } else {
      next[name] = preset;
    }
  }
  return changed ? next : value;
}

function migrateProviderConfig(
  driver: string,
  config: unknown,
  mapping: ReadonlyMap<string, string>,
): unknown {
  if (!isConfigRecord(config)) return config;
  const updates = new Map<string, unknown>();
  const set = (field: string, value: unknown) => {
    if (value !== config[field]) updates.set(field, value);
  };
  if (typeof config.model === "string") {
    const rewritten = rewriteModelReference(config.model, mapping, {
      coxPrefix: true,
      thinkingSuffix: driver === "omp",
    });
    if (rewritten !== undefined) set("model", rewritten);
  }
  if (driver === "opencode" && typeof config.smallModel === "string") {
    const rewritten = rewriteModelReference(config.smallModel, mapping, {
      coxPrefix: true,
      thinkingSuffix: false,
    });
    if (rewritten !== undefined) set("smallModel", rewritten);
  }
  if (config.customModels !== undefined) {
    set("customModels", migrateCustomModels(config.customModels, mapping, driver));
  }
  if (driver === "omo") {
    const options: ModelReferenceRewriteOptions = { coxPrefix: true, thinkingSuffix: false };
    for (const field of ["agentModels", "categoryModels"]) {
      if (config[field] !== undefined) {
        set(
          field,
          rewriteRecordValues(config[field], (entry) =>
            rewriteStringValue(entry, mapping, options),
          ),
        );
      }
    }
    for (const field of ["agentFallbacks", "categoryFallbacks"]) {
      if (config[field] !== undefined) {
        set(field, migrateOmoFallbacks(config[field], mapping));
      }
    }
    if (config.modelServiceUpstreamIds !== undefined) {
      set(
        "modelServiceUpstreamIds",
        rewriteRecordKeys(config.modelServiceUpstreamIds, (key) =>
          rewriteModelReference(key, mapping, options),
        ),
      );
    }
  }
  if (driver === "omp") {
    const options: ModelReferenceRewriteOptions = {
      coxPrefix: true,
      thinkingSuffix: true,
      skipRoleReferences: true,
    };
    for (const field of ["roleModels", "agentModels"]) {
      if (config[field] !== undefined) {
        set(
          field,
          rewriteRecordValues(config[field], (entry) =>
            rewriteStringValue(entry, mapping, options),
          ),
        );
      }
    }
    if (config.roleFallbacks !== undefined) {
      set("roleFallbacks", migrateOmpRoleFallbacks(config.roleFallbacks, mapping));
    }
    if (config.modelPresets !== undefined) {
      set("modelPresets", migrateOmpModelPresets(config.modelPresets, mapping));
    }
  }
  if (updates.size === 0) return config;
  const next: ConfigRecord = { ...config };
  for (const [field, value] of updates) next[field] = value;
  return next;
}

function modelServiceIdMapping(
  services: ServerSettings["modelServices"],
  binding: ProviderInstanceConfig,
): Map<string, string> {
  const mapping = new Map<string, string>();
  if (!binding.modelService) return mapping;
  for (const target of modelServiceTargets(services, binding.modelService)) {
    if (!mapping.has(target.id)) mapping.set(target.id, target.id);
    for (const legacyId of target.legacyIds) {
      if (!mapping.has(legacyId)) mapping.set(legacyId, target.id);
    }
  }
  return mapping;
}

function migrateProviderInstances(settings: ServerSettings): ServerSettings["providerInstances"] {
  let changed = false;
  const providerInstances = { ...settings.providerInstances };
  for (const [rawId, instance] of Object.entries(settings.providerInstances)) {
    const binding = instance.modelService;
    if (!binding) continue;
    const mapping = modelServiceIdMapping(settings.modelServices, instance);
    if (mapping.size === 0) continue;
    const config = migrateProviderConfig(instance.driver, instance.config, mapping);
    if (config === instance.config) continue;
    providerInstances[ProviderInstanceId.make(rawId)] = { ...instance, config };
    changed = true;
  }
  return changed ? providerInstances : settings.providerInstances;
}

function canonicalModelSlug(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
  model: string,
): string {
  return normalizeModelServiceSelection(settings, { instanceId, model }).model;
}

function migrateProviderModelPreferences(
  settings: ServerSettings,
): ServerSettings["providerModelPreferences"] {
  const preferences = settings.providerModelPreferences;
  if (preferences === null) return preferences;
  let changed = false;
  const next: Record<
    ProviderInstanceId,
    { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
  > = { ...preferences };
  for (const [rawId, entry] of Object.entries(preferences)) {
    const instanceId = ProviderInstanceId.make(rawId);
    const migrateList = (values: ReadonlyArray<string>) => {
      let listChanged = false;
      const list = values.map((value) => {
        const canonical = canonicalModelSlug(settings, instanceId, value);
        if (canonical === value) return value;
        listChanged = true;
        return canonical;
      });
      return listChanged ? list : values;
    };
    const hiddenModels = migrateList(entry.hiddenModels);
    const modelOrder = migrateList(entry.modelOrder);
    if (hiddenModels !== entry.hiddenModels || modelOrder !== entry.modelOrder) {
      next[instanceId] = { hiddenModels, modelOrder };
      changed = true;
    }
  }
  return changed ? next : preferences;
}

function migrateFavorites(settings: ServerSettings): ServerSettings["favorites"] {
  const favorites = settings.favorites;
  if (favorites === null) return favorites;
  let changed = false;
  const next = favorites.map((favorite) => {
    const model = canonicalModelSlug(settings, favorite.provider, favorite.model);
    if (model === favorite.model) return favorite;
    changed = true;
    return { ...favorite, model };
  });
  return changed ? next : favorites;
}

function migrateProjectOverrideEntry(
  settings: ServerSettings,
  entry: ProjectSettingsOverrides,
): ProjectSettingsOverrides {
  const defaultModelSelection =
    entry.defaultModelSelection === undefined || entry.defaultModelSelection === null
      ? entry.defaultModelSelection
      : normalizeModelServiceSelection(settings, entry.defaultModelSelection);
  const textGenerationModelSelection =
    entry.textGenerationModelSelection === undefined
      ? entry.textGenerationModelSelection
      : normalizeModelServiceSelection(settings, entry.textGenerationModelSelection);
  const sourceControlWriterModelSelection =
    entry.sourceControlWriterModelSelection === undefined ||
    entry.sourceControlWriterModelSelection === null
      ? entry.sourceControlWriterModelSelection
      : normalizeModelServiceSelection(settings, entry.sourceControlWriterModelSelection);
  const reviewGuideModelSelection =
    entry.reviewGuideModelSelection === undefined || entry.reviewGuideModelSelection === null
      ? entry.reviewGuideModelSelection
      : normalizeModelServiceSelection(settings, entry.reviewGuideModelSelection);
  if (
    defaultModelSelection === entry.defaultModelSelection &&
    textGenerationModelSelection === entry.textGenerationModelSelection &&
    sourceControlWriterModelSelection === entry.sourceControlWriterModelSelection &&
    reviewGuideModelSelection === entry.reviewGuideModelSelection
  )
    return entry;
  return {
    ...entry,
    ...(defaultModelSelection !== entry.defaultModelSelection ? { defaultModelSelection } : {}),
    ...(textGenerationModelSelection !== entry.textGenerationModelSelection
      ? { textGenerationModelSelection }
      : {}),
    ...(sourceControlWriterModelSelection !== entry.sourceControlWriterModelSelection
      ? { sourceControlWriterModelSelection }
      : {}),
    ...(reviewGuideModelSelection !== entry.reviewGuideModelSelection
      ? { reviewGuideModelSelection }
      : {}),
  };
}

function migrateProjectSettingsOverrides(
  settings: ServerSettings,
): ServerSettings["projectSettingsOverrides"] {
  let changed = false;
  const overrides = { ...settings.projectSettingsOverrides };
  for (const [projectId, entry] of Object.entries(settings.projectSettingsOverrides)) {
    const nextEntry = migrateProjectOverrideEntry(settings, entry);
    if (nextEntry === entry) continue;
    overrides[ProjectId.make(projectId)] = nextEntry;
    changed = true;
  }
  return changed ? overrides : settings.projectSettingsOverrides;
}

function migrateCollisionFallbackPins(settings: ServerSettings): ServerSettings {
  let changed = false;
  const providerInstances = { ...settings.providerInstances };
  for (const [rawId, instance] of Object.entries(settings.providerInstances)) {
    const binding = instance.modelService;
    if (!binding?.sources || binding.routingMode === "model") continue;
    const aliases = [...(binding.legacyAliases ?? [])];
    let pinned = false;
    for (const target of modelServiceTargets(settings.modelServices, binding)) {
      if (!isModelServiceCollisionFallbackId(target.ref, target.id)) continue;
      if (aliases.some((entry) => entry.id === target.id)) continue;
      aliases.push({ id: target.id, model: target.ref });
      pinned = true;
    }
    if (!pinned) continue;
    providerInstances[ProviderInstanceId.make(rawId)] = {
      ...instance,
      modelService: { ...binding, legacyAliases: aliases },
    };
    changed = true;
  }
  return changed ? { ...settings, providerInstances } : settings;
}

export function migrateReadableModelServiceIds(settings: ServerSettings): ServerSettings {
  const pinned = migrateCollisionFallbackPins(settings);
  const providerInstances = migrateProviderInstances(pinned);
  const defaultModelSelection =
    pinned.defaultModelSelection === null
      ? null
      : normalizeModelServiceSelection(pinned, pinned.defaultModelSelection);
  const fallbackModelSelection =
    pinned.fallbackModelSelection === null
      ? null
      : normalizeModelServiceSelection(pinned, pinned.fallbackModelSelection);
  const textGenerationModelSelection = normalizeModelServiceSelection(
    pinned,
    pinned.textGenerationModelSelection,
  );
  const sourceControlWriterModelSelection =
    pinned.sourceControlWriterModelSelection === null
      ? null
      : normalizeModelServiceSelection(pinned, pinned.sourceControlWriterModelSelection);
  const reviewGuideModelSelection =
    pinned.reviewGuideModelSelection === null
      ? null
      : normalizeModelServiceSelection(pinned, pinned.reviewGuideModelSelection);
  const providerModelPreferences = migrateProviderModelPreferences(pinned);
  const favorites = migrateFavorites(pinned);
  const projectSettingsOverrides = migrateProjectSettingsOverrides(pinned);
  const changed =
    providerInstances !== settings.providerInstances ||
    defaultModelSelection !== settings.defaultModelSelection ||
    fallbackModelSelection !== settings.fallbackModelSelection ||
    textGenerationModelSelection !== settings.textGenerationModelSelection ||
    sourceControlWriterModelSelection !== settings.sourceControlWriterModelSelection ||
    reviewGuideModelSelection !== settings.reviewGuideModelSelection ||
    providerModelPreferences !== settings.providerModelPreferences ||
    favorites !== settings.favorites ||
    projectSettingsOverrides !== settings.projectSettingsOverrides;
  if (!changed) return settings;
  return {
    ...pinned,
    ...(providerInstances !== settings.providerInstances ? { providerInstances } : {}),
    ...(defaultModelSelection !== settings.defaultModelSelection ? { defaultModelSelection } : {}),
    ...(fallbackModelSelection !== settings.fallbackModelSelection
      ? { fallbackModelSelection }
      : {}),
    ...(textGenerationModelSelection !== settings.textGenerationModelSelection
      ? { textGenerationModelSelection }
      : {}),
    ...(sourceControlWriterModelSelection !== settings.sourceControlWriterModelSelection
      ? { sourceControlWriterModelSelection }
      : {}),
    ...(reviewGuideModelSelection !== settings.reviewGuideModelSelection
      ? { reviewGuideModelSelection }
      : {}),
    ...(providerModelPreferences !== settings.providerModelPreferences
      ? { providerModelPreferences }
      : {}),
    ...(favorites !== settings.favorites ? { favorites } : {}),
    ...(projectSettingsOverrides !== settings.projectSettingsOverrides
      ? { projectSettingsOverrides }
      : {}),
  };
}

export const splitModelService = Effect.fn("splitModelService")(function* (
  settings: ServerSettings,
  input: NonNullable<ServerSettingsPatch["splitModelService"]>,
) {
  const { serviceId, revision } = input;
  const service = settings.modelServices[serviceId];
  if (service?.revision !== revision || service.driver || modelServiceProtocols(service).length < 2)
    return yield* new ModelServiceError({
      detail: "The model service changed. Reload its current settings before splitting it.",
    });
  const plan = modelServiceSplitPlan(settings.modelServices, serviceId);
  const routes = new Map(
    plan.flatMap((part) => part.models.map(({ model }) => [model.id, part.serviceId] as const)),
  );
  const { protocols: _protocols, ...connection } = service;
  const modelServices = { ...settings.modelServices };
  for (const part of plan) {
    modelServices[part.serviceId] = {
      ...connection,
      name: `${service.name} · ${part.protocol}`,
      revision: part.serviceId === serviceId ? revision + 1 : 1,
      protocol: part.protocol,
      models: part.models.map(({ model }) => model),
    };
  }

  const providerInstances = { ...settings.providerInstances };
  for (const id of Object.keys(providerInstances) as Array<keyof typeof providerInstances>) {
    const instance = providerInstances[id];
    const binding = instance?.modelService;
    if (!instance || !binding) continue;
    const sources = modelServiceSources(binding);
    const source = sources.find((entry) => entry.serviceId === serviceId);
    if (!source) continue;
    const targets = modelServicePhysicalTargets(settings.modelServices, binding).filter(
      (target) => target.ref.serviceId === serviceId,
    );
    const replacementTargets = [...targets.filter(isModelServiceTargetAvailable), ...targets];
    const partIds = new Set(replacementTargets.map((target) => routes.get(target.ref.modelId)!));
    const replaced: ReadonlyArray<ModelServiceSource> = [...partIds].map((partId) => ({
      serviceId: partId,
      ...(source.priority === undefined ? {} : { priority: source.priority }),
      ...(source.modelAliases
        ? {
            modelAliases: Object.fromEntries(
              Object.entries(source.modelAliases).filter(([key]) => routes.get(key) === partId),
            ),
          }
        : {}),
      modelIds: source.modelIds.length
        ? targets
            .filter((target) => routes.get(target.ref.modelId) === partId)
            .map((target) => target.ref.modelId)
        : [],
    }));
    const [first, ...rest] = sources.flatMap((entry) => (entry === source ? replaced : [entry]));
    if (!first)
      return yield* new ModelServiceError({
        detail: "The agent binding needs at least one compatible model.",
      });
    const remap = (model: ModelServiceModelRef): ModelServiceModelRef =>
      model.serviceId === serviceId
        ? { ...model, serviceId: routes.get(model.modelId) ?? serviceId }
        : model;
    const defaultModel = modelServiceDefaultRef(binding);
    const splitRefKeys = new Set(targets.map((target) => JSON.stringify(target.ref)));
    const persistedAliases = (binding.legacyAliases ?? [])
      .filter(
        (alias) =>
          binding.routingMode === "model" || !splitRefKeys.has(JSON.stringify(alias.model)),
      )
      .map((alias) => ({ ...alias, model: remap(alias.model) }));
    const splitAliases = targets.flatMap((target) =>
      (binding.routingMode === "model" ? target.legacyIds : [target.id, ...target.legacyIds]).map(
        (aliasId) => ({
          id: aliasId,
          model: remap(target.ref),
        }),
      ),
    );
    const legacyAliases = new Map<
      string,
      { readonly id: string; readonly model: ModelServiceModelRef }
    >();
    for (const alias of [...persistedAliases, ...splitAliases]) {
      if (!legacyAliases.has(alias.id)) legacyAliases.set(alias.id, alias);
    }
    providerInstances[id] = {
      ...instance,
      modelService: {
        ...multiSourceModelServiceBinding(binding, settings.modelServices),
        modelIds: [],
        sources: [first, ...rest],
        ...(defaultModel ? { defaultModelRef: remap(defaultModel) } : {}),
        legacyAliases: [...legacyAliases.values()],
      },
    };
  }
  return {
    ...settings,
    modelServices,
    providerInstances,
    modelServiceOrder: [
      ...new Set([
        ...settings.modelServiceOrder.flatMap((id) =>
          id === serviceId ? plan.map((part) => part.serviceId) : [id],
        ),
        ...plan.map((part) => part.serviceId),
      ]),
    ],
  };
});
