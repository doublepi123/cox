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
import {
  isModelServiceTargetAvailable,
  modelServiceDefaultRef,
  modelServiceEffectiveDefaultTarget,
  modelServiceReasoningDescriptor,
  modelServiceRoleReferences,
  modelServiceSources,
  modelServiceTargets,
} from "@t3tools/shared/modelServices";

export interface ModelRemovalChanges {
  readonly service: ModelServiceConfig;
  readonly providerInstances: ProviderInstanceConfigMap | undefined;
  readonly updatedAgents: readonly string[];
  readonly unboundAgents: readonly string[];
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
  const kept = new Set(
    nextBinding ? modelServiceTargets(nextServices, nextBinding).map((target) => target.id) : [],
  );
  const removedSlugs = new Set(
    modelServiceTargets(services, binding).flatMap((target) =>
      kept.has(target.id) ? [] : [`cox/${target.id}`],
    ),
  );
  if (
    instance.driver !== "omo" ||
    instance.config === null ||
    typeof instance.config !== "object" ||
    removedSlugs.size === 0
  )
    return rebound;
  const config = instance.config as Record<string, unknown>;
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
    ? {
        ...base,
        sources: [first, ...rest],
        ...(binding.legacyAliases
          ? { legacyAliases: binding.legacyAliases.filter((entry) => !removed(entry.model)) }
          : {}),
      }
    : { ...base, modelIds: selected };
  const targets = modelServiceTargets(nextServices, draft);
  if (targets.length === 0) return undefined;
  const nextDefault =
    defaultRef && removed(defaultRef)
      ? (targets.find(isModelServiceTargetAvailable) ?? targets[0])!.ref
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
      removed.some((target) => roles.includes(`cox/${target.id}`)) ||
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
          target.ref.serviceId === serviceId && roles.includes(`cox/${target.id}`)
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
