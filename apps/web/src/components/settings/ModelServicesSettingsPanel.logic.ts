import type {
  ModelServiceBinding,
  ModelServiceConfig,
  ModelServiceId,
  ModelServiceModel,
  ModelServiceModelRef,
  ModelServiceSource,
  ProviderInstanceConfig,
  ProviderInstanceConfigMap,
  ServerSettings,
} from "@t3tools/contracts";
import { omoFallbackModelSlug, type OmoRoleFallbackEntry } from "@t3tools/provider-omo/settings";
import { OMP_MODEL_ROLES, parseOmpSelector } from "@t3tools/provider-omp/settings";
import {
  isModelServiceTargetAvailable,
  modelServiceDefaultRef,
  modelServiceDefaultRuntimeId,
  modelServiceEffectiveDefaultTarget,
  modelServiceReasoningDescriptor,
  modelServiceRoleReferences,
  modelServiceSources,
  modelServiceTargets,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";

export interface ModelRemovalChanges {
  readonly service: ModelServiceConfig;
  readonly providerInstances: ProviderInstanceConfigMap | undefined;
  readonly updatedAgents: readonly string[];
  readonly unboundAgents: readonly string[];
}

export function pruneModelServiceAliases(
  binding: ModelServiceBinding,
  removed?: (ref: ModelServiceModelRef) => boolean,
): ModelServiceBinding {
  if (!binding.sources) return binding;
  const selected = (ref: ModelServiceModelRef) =>
    !removed?.(ref) &&
    binding.sources?.some(
      (source) =>
        source.serviceId === ref.serviceId &&
        (!source.modelIds.length || source.modelIds.includes(ref.modelId)),
    );
  const prune = (source: ModelServiceSource): ModelServiceSource => {
    const { modelAliases, ...rest } = source;
    if (!modelAliases) return source;
    const entries = Object.entries(modelAliases).filter(([modelId]) =>
      selected({ serviceId: source.serviceId, modelId }),
    );
    return entries.length ? { ...rest, modelAliases: Object.fromEntries(entries) } : rest;
  };
  const { legacyAliases, ...base } = binding;
  const [first, ...rest] = binding.sources;
  const aliases = legacyAliases?.filter(({ model }) => selected(model));
  return {
    ...base,
    sources: [prune(first), ...rest.map(prune)],
    ...(aliases?.length ? { legacyAliases: aliases } : {}),
  };
}

export function modelRemovalChanges(
  serviceId: ModelServiceId,
  service: ModelServiceConfig,
  modelIds: ReadonlySet<string>,
  instances: ProviderInstanceConfigMap,
  services: ServerSettings["modelServices"] = { [serviceId]: service },
): ModelRemovalChanges {
  const remaining = {
    ...service,
    models: service.models.filter((model) => !modelIds.has(model.id)),
  };
  const nextServices = { ...services, [serviceId]: remaining };
  const updatedAgents: string[] = [];
  const unboundAgents: string[] = [];
  let changed = false;
  const nextInstances = Object.fromEntries(
    Object.entries(instances).map(([id, instance]) => {
      const next = instanceWithoutModels(instance, serviceId, modelIds, services, nextServices);
      if (JSON.stringify(next) === JSON.stringify(instance)) return [id, instance];
      changed = true;
      (next.modelService ? updatedAgents : unboundAgents).push(instance.displayName || id);
      return [id, next];
    }),
  ) as ProviderInstanceConfigMap;
  return {
    service: remaining,
    providerInstances: changed ? nextInstances : undefined,
    updatedAgents,
    unboundAgents,
  };
}

const OMP_BUILTIN_ROLES = new Set<string>([...OMP_MODEL_ROLES, "speech", "dictation"]);

function ompSelectorTargetsRemoved(
  selector: unknown,
  removedSlugs: ReadonlySet<string>,
  catalogSlugs: ReadonlySet<string>,
): boolean {
  if (typeof selector !== "string") return false;
  const trimmed = selector.trim();
  if (!trimmed) return false;
  const parsed = parseOmpSelector(trimmed, catalogSlugs);
  return parsed !== undefined && removedSlugs.has(parsed.target);
}

function ompSelectorRoleName(
  selector: unknown,
  catalogSlugs: ReadonlySet<string>,
): string | undefined {
  if (typeof selector !== "string") return undefined;
  const parsed = parseOmpSelector(selector, catalogSlugs);
  if (parsed === undefined) return undefined;
  if (parsed.target === "*") return "default";
  if (!parsed.target.startsWith("@") || parsed.target.length < 2) return undefined;
  return parsed.target.slice(1);
}

function withoutOmpModelReferences(
  config: Record<string, unknown>,
  removedSlugs: ReadonlySet<string>,
  catalogSlugs: ReadonlySet<string>,
): Record<string, unknown> {
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const originalRoleModels = record(config.roleModels);
  const originalRoleFallbacks = record(config.roleFallbacks);
  const originalAgentModels = record(config.agentModels);
  const originalModelPresets = record(config.modelPresets);
  const roleModels = originalRoleModels === undefined ? undefined : { ...originalRoleModels };
  const roleFallbacks =
    originalRoleFallbacks === undefined ? undefined : { ...originalRoleFallbacks };
  const agentModels = originalAgentModels === undefined ? undefined : { ...originalAgentModels };
  const modelPresets =
    originalModelPresets === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(originalModelPresets).map(([name, preset]) => {
            const entry = record(preset);
            if (entry === undefined) return [name, preset];
            const modelRoles = record(entry.modelRoles);
            return [
              name,
              modelRoles === undefined ? entry : { ...entry, modelRoles: { ...modelRoles } },
            ];
          }),
        );

  const removeRemovedModels = (map: Record<string, unknown> | undefined) => {
    if (map === undefined) return;
    for (const [key, value] of Object.entries(map)) {
      if (ompSelectorTargetsRemoved(value, removedSlugs, catalogSlugs)) delete map[key];
    }
  };
  removeRemovedModels(roleModels);
  removeRemovedModels(agentModels);
  if (modelPresets !== undefined) {
    for (const preset of Object.values(modelPresets)) {
      const entry = record(preset);
      const modelRoles = entry === undefined ? undefined : record(entry.modelRoles);
      if (modelRoles !== undefined) removeRemovedModels(modelRoles);
    }
  }
  if (roleFallbacks !== undefined) {
    for (const [key, chain] of Object.entries(roleFallbacks)) {
      if (ompSelectorTargetsRemoved(key, removedSlugs, catalogSlugs)) {
        delete roleFallbacks[key];
        continue;
      }
      if (!Array.isArray(chain)) continue;
      const retained = chain.filter(
        (entry) => !ompSelectorTargetsRemoved(entry, removedSlugs, catalogSlugs),
      );
      if (retained.length === chain.length) continue;
      if (retained.length === 0) delete roleFallbacks[key];
      else roleFallbacks[key] = retained;
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    const configuredRoles = new Set<string>();
    if (roleModels !== undefined) {
      for (const role of Object.keys(roleModels)) configuredRoles.add(role);
    }
    if (modelPresets !== undefined) {
      for (const preset of Object.values(modelPresets)) {
        const entry = record(preset);
        const modelRoles = entry === undefined ? undefined : record(entry.modelRoles);
        if (modelRoles === undefined) continue;
        for (const role of Object.keys(modelRoles)) configuredRoles.add(role);
      }
    }
    const referencesDanglingRole = (selector: unknown) => {
      const role = ompSelectorRoleName(selector, catalogSlugs);
      return role !== undefined && !OMP_BUILTIN_ROLES.has(role) && !configuredRoles.has(role);
    };
    const pruneMap = (map: Record<string, unknown> | undefined): boolean => {
      if (map === undefined) return false;
      let pruned = false;
      for (const [key, value] of Object.entries(map)) {
        if (referencesDanglingRole(value)) {
          delete map[key];
          pruned = true;
        }
      }
      return pruned;
    };
    if (pruneMap(roleModels)) changed = true;
    if (pruneMap(agentModels)) changed = true;
    if (modelPresets !== undefined) {
      for (const [name, preset] of Object.entries(modelPresets)) {
        const entry = record(preset);
        const modelRoles = entry === undefined ? undefined : record(entry.modelRoles);
        if (entry === undefined || modelRoles === undefined) continue;
        if (pruneMap(modelRoles)) {
          modelPresets[name] = { ...entry, modelRoles };
          changed = true;
        }
      }
    }
    if (roleFallbacks !== undefined) {
      for (const [key, chain] of Object.entries(roleFallbacks)) {
        if (referencesDanglingRole(key)) {
          delete roleFallbacks[key];
          changed = true;
          continue;
        }
        if (!Array.isArray(chain)) continue;
        const retained = chain.filter((entry) => !referencesDanglingRole(entry));
        if (retained.length === chain.length) continue;
        changed = true;
        if (retained.length === 0) delete roleFallbacks[key];
        else roleFallbacks[key] = retained;
      }
    }
  }

  return {
    ...config,
    ...(roleModels === undefined ? {} : { roleModels }),
    ...(roleFallbacks === undefined ? {} : { roleFallbacks }),
    ...(agentModels === undefined ? {} : { agentModels }),
    ...(modelPresets === undefined ? {} : { modelPresets }),
  };
}

function instanceWithoutModels(
  instance: ProviderInstanceConfig,
  serviceId: ModelServiceId,
  modelIds: ReadonlySet<string>,
  services: ServerSettings["modelServices"],
  nextServices: ServerSettings["modelServices"],
): ProviderInstanceConfig {
  const binding = instance.modelService;
  if (!binding) return instance;
  const sources = modelServiceSources(binding);
  const source = sources.find((entry) => entry.serviceId === serviceId);
  if (!source) return instance;
  const nextBinding = bindingWithoutModels(
    instance.driver,
    binding,
    sources,
    source,
    modelIds,
    nextServices,
  );
  const { modelService: _removed, ...unbound } = instance;
  const rebound = nextBinding ? { ...unbound, modelService: nextBinding } : unbound;
  const nextTargets = nextBinding ? modelServiceTargets(nextServices, nextBinding) : [];
  const nextRefs = new Set(nextTargets.map((target) => JSON.stringify(target.ref)));
  const nextIds = new Set(nextTargets.map((target) => target.id));
  const oldTargets = modelServiceTargets(services, binding);
  const catalogSlugs = new Set(
    oldTargets.flatMap((target) => [target.id, ...target.legacyIds].map((id) => `cox/${id}`)),
  );
  const removedSlugs = new Set(
    oldTargets.flatMap((target) =>
      (
        binding.routingMode === "model"
          ? nextIds.has(target.id)
          : nextRefs.has(JSON.stringify(target.ref))
      )
        ? []
        : [target.id, ...target.legacyIds].map((id) => `cox/${id}`),
    ),
  );
  if (
    (instance.driver !== "omo" && instance.driver !== "omp") ||
    instance.config === null ||
    typeof instance.config !== "object" ||
    removedSlugs.size === 0
  )
    return rebound;
  const config = instance.config as Record<string, unknown>;
  if (instance.driver === "omp") {
    return {
      ...rebound,
      config: withoutOmpModelReferences(config, removedSlugs, catalogSlugs),
    };
  }
  const roles = (value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>)
      : undefined;
  const withoutRoleModels = (field: "agentModels" | "categoryModels") => {
    const entries = roles(config[field]);
    return entries
      ? {
          [field]: Object.fromEntries(
            entries.filter(([, slug]) => typeof slug !== "string" || !removedSlugs.has(slug)),
          ),
        }
      : {};
  };
  const withoutFallbacks = (field: "agentFallbacks" | "categoryFallbacks") => {
    const entries = roles(config[field]);
    return entries
      ? {
          [field]: Object.fromEntries(
            entries.flatMap(([role, chain]) => {
              if (!Array.isArray(chain)) return [[role, chain]];
              const retained = (chain as OmoRoleFallbackEntry[]).filter(
                (entry) => !removedSlugs.has(omoFallbackModelSlug(entry)),
              );
              return retained.length ? [[role, retained]] : [];
            }),
          ),
        }
      : {};
  };
  return {
    ...rebound,
    config: {
      ...config,
      ...withoutRoleModels("agentModels"),
      ...withoutRoleModels("categoryModels"),
      ...withoutFallbacks("agentFallbacks"),
      ...withoutFallbacks("categoryFallbacks"),
    },
  };
}

function bindingWithoutModels(
  driver: string,
  binding: ModelServiceBinding,
  sources: ReadonlyArray<ModelServiceSource>,
  source: ModelServiceSource,
  modelIds: ReadonlySet<string>,
  nextServices: ServerSettings["modelServices"],
): ModelServiceBinding | undefined {
  const remainingModels = nextServices[source.serviceId]?.models ?? [];
  const selected = source.modelIds.filter((modelId) => !modelIds.has(modelId));
  const keepsSource = remainingModels.some(
    (model) => source.modelIds.length === 0 || selected.includes(model.id),
  );
  const nextSources = sources.flatMap((entry) =>
    entry !== source ? [entry] : keepsSource ? [{ ...entry, modelIds: selected }] : [],
  );
  const [first, ...rest] = nextSources;
  if (!first) return undefined;
  const removed = (ref: ModelServiceModelRef) =>
    ref.serviceId === source.serviceId && modelIds.has(ref.modelId);
  const defaultRef = modelServiceDefaultRef(binding);
  const { defaultModel: _legacyDefault, defaultModelRef: _default, ...base } = binding;
  const draft: ModelServiceBinding = binding.sources
    ? pruneModelServiceAliases(
        {
          ...base,
          sources: [first, ...rest],
        },
        removed,
      )
    : { ...base, modelIds: selected };
  const targets = modelServiceTargets(nextServices, draft);
  if (targets.length === 0) return undefined;
  const survivingDefault =
    binding.routingMode === "model"
      ? targets.find((target) => target.id === modelServiceDefaultRuntimeId(binding))
      : undefined;
  const nextDefault =
    defaultRef && removed(defaultRef)
      ? (survivingDefault ?? targets.find(isModelServiceTargetAvailable) ?? targets[0])!.ref
      : defaultRef;
  const withDefault: ModelServiceBinding = !nextDefault
    ? draft
    : draft.sources
      ? { ...draft, defaultModelRef: nextDefault }
      : { ...draft, defaultModel: nextDefault.modelId };
  const capabilities = modelServiceEffectiveDefaultTarget(nextServices, withDefault)?.model
    .capabilities;
  const { defaultReasoning, ...withoutReasoning } = withDefault;
  return !defaultReasoning ||
    !capabilities ||
    (modelServiceReasoningDescriptor(driver, capabilities)?.options ?? []).some(
      (option) => option.id === defaultReasoning,
    )
    ? withDefault
    : withoutReasoning;
}

const modelServiceTargetSlugs = (target: ModelServiceTarget): ReadonlyArray<string> =>
  [target.id, ...target.legacyIds].map((id) => `cox/${id}`);

function modelsRemovalBlockingAgents(
  serviceId: ModelServiceId,
  service: ModelServiceConfig,
  modelIds: ReadonlySet<string>,
  instances: ProviderInstanceConfigMap,
  services: ServerSettings["modelServices"] = { [serviceId]: service },
): readonly string[] {
  if (modelIds.size === 0) return [];
  const remaining = {
    ...service,
    models: service.models.filter((model) => !modelIds.has(model.id)),
  };
  return Object.entries(instances).flatMap(([id, instance]) => {
    const binding = instance.modelService;
    if (!binding) return [];
    const source = modelServiceSources(binding).find((entry) => entry.serviceId === serviceId);
    if (!source) return [];
    const defaultModel = modelServiceDefaultRef(binding);
    const roles = modelServiceRoleReferences(instance);
    const removed = modelServiceTargets(services, binding).filter(
      (target) => target.ref.serviceId === serviceId && modelIds.has(target.ref.modelId),
    );
    const remainingTargets = modelServiceTargets({ ...services, [serviceId]: remaining }, binding);
    if (
      source.modelIds.some((modelId) => modelIds.has(modelId)) ||
      (defaultModel?.serviceId === serviceId && modelIds.has(defaultModel.modelId)) ||
      removed.some((target) =>
        modelServiceTargetSlugs(target).some((slug) => roles.includes(slug)),
      ) ||
      remainingTargets.length === 0 ||
      (removed.some(isModelServiceTargetAvailable) &&
        !remainingTargets.some(isModelServiceTargetAvailable))
    ) {
      return [instance.displayName || id];
    }
    return [];
  });
}

export function unlistedModelRemovalPlan(
  serviceId: ModelServiceId,
  service: ModelServiceConfig,
  instances: ProviderInstanceConfigMap,
  services: ServerSettings["modelServices"] = { [serviceId]: service },
) {
  const unlisted = service.models.filter(
    (model) => model.available === false && model.source !== "manual",
  );
  return modelRemovalPlan(serviceId, service, unlisted, instances, services);
}

export function modelRemovalPlan(
  serviceId: ModelServiceId,
  service: ModelServiceConfig,
  candidates: readonly ModelServiceModel[],
  instances: ProviderInstanceConfigMap,
  services: ServerSettings["modelServices"] = { [serviceId]: service },
): {
  readonly removable: readonly ModelServiceModel[];
  readonly protected: readonly ModelServiceModel[];
} {
  if (!candidates.length) return { removable: [], protected: [] };
  const selectedIds = new Set(
    Object.values(instances).flatMap((instance) => {
      const binding = instance.modelService;
      if (!binding) return [];
      const source = modelServiceSources(binding).find((entry) => entry.serviceId === serviceId);
      if (!source) return [];
      const defaultModel = modelServiceDefaultRef(binding);
      const roles = modelServiceRoleReferences(instance);
      return [
        ...source.modelIds,
        ...(defaultModel?.serviceId === serviceId ? [defaultModel.modelId] : []),
        ...modelServiceTargets(services, binding).flatMap((target) =>
          target.ref.serviceId === serviceId &&
          modelServiceTargetSlugs(target).some((slug) => roles.includes(slug))
            ? [target.ref.modelId]
            : [],
        ),
      ];
    }),
  );
  const removable = candidates.filter((model) => !selectedIds.has(model.id));
  const removedIds = new Set(removable.map((model) => model.id));
  if (modelsRemovalBlockingAgents(serviceId, service, removedIds, instances, services).length > 0)
    return { removable: [], protected: candidates };
  return {
    removable,
    protected: candidates.filter((model) => !removedIds.has(model.id)),
  };
}
