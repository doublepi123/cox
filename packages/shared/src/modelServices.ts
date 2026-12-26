import { ModelServiceId } from "@t3tools/contracts";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import type {
  ModelServiceBinding,
  ModelCapabilities,
  ModelServiceConfig,
  ModelServiceModel,
  ModelServiceModelRef,
  ModelServicePluginChannel,
  ModelServiceProtocol,
  ModelServiceSource,
  ModelSelection,
  ProviderOptionDescriptor,
  ServerProviderModel,
  ProviderInstanceConfig,
  ServerSettings,
} from "@t3tools/contracts";
import {
  readCustomModelEntries,
  withCodexUltraCapabilities,
  withClaudeUltracodeCapabilities,
} from "./model.ts";

export const MODEL_SERVICE_AGENT_DRIVERS = [
  "codex",
  "claudeAgent",
  "pi",
  "omo",
  "omp",
  "opencode",
  "dsh",
  "antigravity",
  "cursorCli",
  "fx",
] as const;

export function modelServiceDisplayName(id: string): string {
  const match =
    /^(?:(?:openai|anthropic|google|models)\/)?(gpt|claude|gemini|grok|deepseek|qwen)(?:-|$)(.*)$/i.exec(
      id,
    );
  if (!match) return id;
  const brand: Readonly<Record<string, string>> = {
    gpt: "GPT",
    claude: "Claude",
    gemini: "Gemini",
    grok: "Grok",
    deepseek: "DeepSeek",
    qwen: "Qwen",
  };
  const words = match[2]!.split("-").map((word) => {
    if (/^\d{8}$/.test(word)) return word;
    if (/^\d+[bB]$/.test(word)) return word.toUpperCase();
    return word ? word[0]!.toUpperCase() + word.slice(1) : word;
  });
  const prefix = brand[match[1]!.toLowerCase()];
  if (prefix === "GPT" && /^\d/.test(words[0] ?? "")) {
    return [`${prefix}-${words[0]}`, ...words.slice(1)].filter(Boolean).join(" ");
  }
  return [prefix, ...words].filter(Boolean).join(" ");
}

const MODEL_SERVICE_PROTOCOL_PREFERENCE = {
  gpt: ["openai-responses", "openai-chat", "anthropic-messages", "gemini"],
  kimi: ["openai-chat", "anthropic-messages", "openai-responses", "gemini"],
  gemini: ["anthropic-messages", "gemini", "openai-chat", "openai-responses"],
  default: ["anthropic-messages", "openai-chat", "openai-responses", "gemini"],
} as const satisfies Record<string, ReadonlyArray<ModelServiceProtocol>>;

const CONVERTIBLE_MODEL_SERVICE_PROTOCOLS: ReadonlySet<ModelServiceProtocol> = new Set([
  "openai-responses",
  "openai-chat",
  "anthropic-messages",
  "gemini",
]);

const MODEL_SERVICE_ALL_PROTOCOLS: ReadonlyArray<ModelServiceProtocol> = [
  "openai-responses",
  "openai-chat",
  "anthropic-messages",
  "gemini",
];

export function preferredModelServiceProtocols(
  modelId: string,
): ReadonlyArray<ModelServiceProtocol> {
  const slug = modelId.split("/").at(-1) ?? "";
  return /^gpt(?:-|$)/i.test(slug)
    ? MODEL_SERVICE_PROTOCOL_PREFERENCE.gpt
    : /^kimi(?:-|$)/i.test(slug)
      ? MODEL_SERVICE_PROTOCOL_PREFERENCE.kimi
      : /^gemini(?:-|$)/i.test(slug)
        ? MODEL_SERVICE_PROTOCOL_PREFERENCE.gemini
        : MODEL_SERVICE_PROTOCOL_PREFERENCE.default;
}

export function modelServiceCandidateProtocols(
  service: ModelServiceConfig,
  model: ModelServiceModel,
  incoming?: ModelServiceProtocol,
): ReadonlyArray<ModelServiceProtocol> {
  if (service.protocol !== undefined) {
    const protocol = service.protocol;
    return incoming === undefined ||
      incoming === protocol ||
      (CONVERTIBLE_MODEL_SERVICE_PROTOCOLS.has(incoming) &&
        CONVERTIBLE_MODEL_SERVICE_PROTOCOLS.has(protocol))
      ? [protocol]
      : [];
  }
  const configured = modelServiceProtocols(service);
  const serviceProtocols = new Set(configured);
  const allowed = new Set(
    (model.protocols ?? configured).filter(
      (protocol) =>
        serviceProtocols.has(protocol) &&
        (incoming === undefined ||
          protocol === incoming ||
          (CONVERTIBLE_MODEL_SERVICE_PROTOCOLS.has(incoming) &&
            CONVERTIBLE_MODEL_SERVICE_PROTOCOLS.has(protocol))),
    ),
  );
  if (allowed.size === 0) return [];
  const candidates = preferredModelServiceProtocols(model.id).filter((protocol) =>
    allowed.has(protocol),
  );
  if (incoming === undefined || !allowed.has(incoming) || candidates[0] === incoming)
    return candidates;
  return [incoming, ...candidates.filter((protocol) => protocol !== incoming)];
}

export function modelServiceUpstreamProtocol(
  service: ModelServiceConfig,
  model: ModelServiceModel,
  incoming?: ModelServiceProtocol,
): ModelServiceProtocol | undefined {
  return modelServiceCandidateProtocols(service, model, incoming)[0];
}

export function modelServiceProtocols(
  service: ModelServiceConfig,
): ReadonlyArray<ModelServiceProtocol> {
  if (service.protocol !== undefined) return [service.protocol];
  return service.protocols ?? MODEL_SERVICE_ALL_PROTOCOLS;
}

export function isBoundModelServiceModelAllowed(
  binding: Pick<ModelServiceSource, "modelIds">,
  model: ModelServiceModel,
): boolean {
  return (
    (binding.modelIds.length === 0 || binding.modelIds.includes(model.id)) &&
    model.supportsTools !== false
  );
}

export function modelServiceAgentProtocol(
  driver: string,
  service: ModelServiceConfig,
): ModelServiceProtocol {
  if (driver === "codex") return "openai-responses";
  if (driver === "claudeAgent") return "anthropic-messages";
  if (driver === "antigravity") return "gemini";
  return modelServiceProtocols(service)[0]!;
}

export function boundModelServiceModels(
  service: ModelServiceConfig,
  binding: ModelServiceSource,
): ReadonlyArray<ModelServiceModel> {
  return service.models
    .filter(
      (model) =>
        isBoundModelServiceModelAllowed(binding, model) &&
        modelServiceUpstreamProtocol(service, model) !== undefined,
    )
    .map((model) => ({
      ...model,
      name: !model.name || model.name === model.id ? modelServiceDisplayName(model.id) : model.name,
    }));
}

export function modelServiceSources(
  binding: ModelServiceBinding,
): ReadonlyArray<ModelServiceSource> {
  return (
    binding.sources ??
    (binding.serviceId ? [{ serviceId: binding.serviceId, modelIds: binding.modelIds }] : [])
  );
}

export function modelServiceDefaultRef(
  binding: ModelServiceBinding,
): ModelServiceModelRef | undefined {
  return (
    binding.defaultModelRef ??
    (binding.serviceId && binding.defaultModel
      ? { serviceId: binding.serviceId, modelId: binding.defaultModel }
      : undefined)
  );
}

export function sameModelServiceRef(
  left: ModelServiceModelRef,
  right: ModelServiceModelRef,
): boolean {
  return left.serviceId === right.serviceId && left.modelId === right.modelId;
}

const modelServiceRefKey = (model: ModelServiceModelRef) =>
  JSON.stringify([model.serviceId, model.modelId]);
const modelServiceDigest = (key: string) =>
  Hex.encode(sha256(new TextEncoder().encode(key)).subarray(0, 5)).toLowerCase();
const modelServiceFullDigest = (key: string) =>
  Hex.encode(sha256(new TextEncoder().encode(key))).toLowerCase();
const managedModelId = (key: string) =>
  `cox-ms-${Hex.encode(sha256(new TextEncoder().encode(key)).subarray(0, 24))}`;
const READABLE_MODEL_SERVICE_ID = /^([A-Za-z0-9._-]{1,64})~[0-9a-f]{10}(?:[0-9a-f]{54})?$/;

function isGeneratedModelServiceId(id: string): boolean {
  return /^cox-ms-[0-9a-f]{48}$/.test(id) || READABLE_MODEL_SERVICE_ID.test(id);
}

export function modelServiceSlugFallbackName(slug: string): string | undefined {
  if (!slug.startsWith("cox/")) return undefined;
  const name = READABLE_MODEL_SERVICE_ID.exec(slug.slice(4))?.[1];
  return name ? modelServiceDisplayName(name) : undefined;
}

function modelServiceSlugSegment(value: string, fallback: string): string {
  const slug = value
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  const bounded = slug.slice(0, 64).replace(/^[-.]+|[-.]+$/g, "");
  return bounded || fallback;
}

function modelServiceReadableIdFor(serviceId: string, modelId: string, digest: string): string {
  return `${modelServiceSlugSegment(modelId, "model")}~${digest}`;
}

export function modelServiceReadableId(serviceId: string, modelId: string): string {
  return modelServiceReadableIdFor(
    serviceId,
    modelId,
    modelServiceDigest(JSON.stringify([serviceId, modelId])),
  );
}

function modelServiceFullReadableId(serviceId: string, modelId: string): string {
  return modelServiceReadableIdFor(
    serviceId,
    modelId,
    modelServiceFullDigest(JSON.stringify([serviceId, modelId])),
  );
}

export function isModelServiceCollisionFallbackId(
  model: ModelServiceModelRef,
  id: string,
): boolean {
  const key = modelServiceRefKey(model);
  if (id === modelServiceReadableId(model.serviceId, model.modelId)) return false;
  return (
    id === modelServiceFullReadableId(model.serviceId, model.modelId) || id === managedModelId(key)
  );
}

function generatedRuntimeId(
  serviceId: string,
  modelId: string,
  collides: (candidate: string) => boolean,
): string {
  const key = JSON.stringify([serviceId, modelId]);
  const short = modelServiceReadableId(serviceId, modelId);
  if (!collides(short)) return short;
  const full = modelServiceFullReadableId(serviceId, modelId);
  if (!collides(full)) return full;
  return managedModelId(key);
}

export function modelServiceQualifiedId(model: ModelServiceModelRef): string {
  return modelServiceReadableId(model.serviceId, model.modelId);
}

export function modelServiceLogicalId(
  binding: ModelServiceBinding,
  ref: ModelServiceModelRef,
): string {
  const aliases = binding.sources?.find(
    (source) => source.serviceId === ref.serviceId,
  )?.modelAliases;
  return aliases && Object.hasOwn(aliases, ref.modelId) ? aliases[ref.modelId]! : ref.modelId;
}

export function modelServiceRuntimeId(
  binding: ModelServiceBinding,
  model: ModelServiceModelRef,
): string {
  if (binding.routingMode === "model") return modelServiceLogicalId(binding, model);
  if (!binding.sources) return model.modelId;
  const legacy = binding.legacyAliases?.find(
    (entry) => sameModelServiceRef(entry.model, model) && !entry.id.startsWith("cox-ms-"),
  );
  if (legacy) return legacy.id;
  const otherAliasIds = new Set(
    (binding.legacyAliases ?? [])
      .filter((entry) => !sameModelServiceRef(entry.model, model))
      .map((entry) => entry.id.toLowerCase()),
  );
  return generatedRuntimeId(model.serviceId, model.modelId, (candidate) =>
    otherAliasIds.has(candidate.toLowerCase()),
  );
}

export function modelServiceDefaultRuntimeId(binding: ModelServiceBinding): string | undefined {
  const model = modelServiceDefaultRef(binding);
  return model ? modelServiceRuntimeId(binding, model) : undefined;
}

export function isModelServiceSelection(
  binding: ModelServiceBinding | undefined,
  driver: string,
  slug: string,
): boolean {
  const candidates = new Set<string>();
  const addCandidate = (value: string) => {
    candidates.add(value);
    if (value.startsWith("cox/")) candidates.add(value.slice(4));
  };
  addCandidate(slug);
  const prefix = modelServiceModelSlug(driver, "");
  if (prefix !== "" && slug.startsWith(prefix)) addCandidate(slug.slice(prefix.length));
  const matches = (id: string) =>
    isGeneratedModelServiceId(id) ||
    binding?.legacyAliases?.some((entry) => entry.id === id) === true;
  for (const candidate of candidates) {
    if (matches(candidate)) return true;
  }
  if (driver === "omp") {
    for (const candidate of candidates) {
      const separator = candidate.lastIndexOf(":");
      if (
        separator > 0 &&
        separator < candidate.length - 1 &&
        matches(candidate.slice(0, separator))
      )
        return true;
    }
  }
  return false;
}

export interface ModelServiceTarget {
  readonly channel?: ModelServicePluginChannel;
  readonly ref: ModelServiceModelRef;
  readonly id: string;
  readonly legacyIds: ReadonlyArray<string>;
  readonly model: ModelServiceModel;
  readonly service: ModelServiceConfig;
}

export function resolveModelServiceTarget(
  targets: ReadonlyArray<ModelServiceTarget>,
  requestedId: string,
): ModelServiceTarget | undefined {
  const canonical = targets.filter((target) => target.id === requestedId);
  if (canonical.length > 1) return undefined;
  if (canonical.length === 1) return canonical[0];
  const legacy = targets.filter((target) => target.legacyIds.includes(requestedId));
  return legacy.length === 1 ? legacy[0] : undefined;
}

export function canonicalModelServiceRuntimeId(
  services: ServerSettings["modelServices"],
  binding: ModelServiceBinding,
  requestedId: string,
): string | undefined {
  return modelServiceRouteCandidates(services, binding, requestedId)[0]?.id;
}

type ModelServiceSelectionSettings = Pick<ServerSettings, "providerInstances" | "modelServices">;

function modelServiceSelectionResolution(
  settings: ModelServiceSelectionSettings,
  selection: ModelSelection,
):
  | {
      readonly target: ModelServiceTarget;
      readonly suffix: string;
      readonly driver: string;
    }
  | undefined {
  const instance = Object.hasOwn(settings.providerInstances, selection.instanceId)
    ? settings.providerInstances[selection.instanceId]
    : undefined;
  const binding = instance?.modelService;
  if (!instance || !binding) return undefined;
  const prefix = modelServiceModelSlug(instance.driver, "");
  if (!selection.model.startsWith(prefix)) return undefined;
  const rest = selection.model.slice(prefix.length);
  const resolve = (id: string) => {
    const candidates = modelServiceRouteCandidates(settings.modelServices, binding, id);
    return candidates.find(isModelServiceTargetAvailable) ?? candidates[0];
  };
  const direct = resolve(rest);
  if (direct) return { target: direct, suffix: "", driver: instance.driver };
  if (instance.driver !== "omp") return undefined;
  const separator = rest.lastIndexOf(":");
  if (separator <= 0 || separator >= rest.length - 1) return undefined;
  const target = resolve(rest.slice(0, separator));
  if (target === undefined) return undefined;
  return { target, suffix: rest.slice(separator), driver: instance.driver };
}

export function resolveModelServiceSelectionTarget(
  settings: ModelServiceSelectionSettings,
  selection: ModelSelection,
): ModelServiceTarget | undefined {
  return modelServiceSelectionResolution(settings, selection)?.target;
}

export function normalizeModelServiceSelection(
  settings: ModelServiceSelectionSettings,
  selection: ModelSelection,
): ModelSelection {
  const resolved = modelServiceSelectionResolution(settings, selection);
  if (!resolved) return selection;
  const model = modelServiceModelSlug(resolved.driver, resolved.target.id) + resolved.suffix;
  return model === selection.model ? selection : { ...selection, model };
}

export function modelServicePhysicalTargets(
  services: ServerSettings["modelServices"],
  binding: ModelServiceBinding,
): ReadonlyArray<ModelServiceTarget> {
  const sources = modelServiceSources(binding);
  const ordered =
    binding.routingMode === "model" && sources.some((source) => source.priority !== undefined)
      ? sources.toSorted((a, b) => (a.priority ?? 100) - (b.priority ?? 100))
      : sources;
  const rawTargets = ordered.flatMap((source) => {
    if (!Object.hasOwn(services, source.serviceId)) return [];
    const service = services[source.serviceId];
    if (!service) return [];
    return service.models.flatMap((model) => {
      if (source.modelIds.length && !source.modelIds.includes(model.id)) return [];
      const ref = { serviceId: source.serviceId, modelId: model.id };
      const key = modelServiceRefKey(ref);
      const aliases =
        binding.legacyAliases?.filter((entry) => sameModelServiceRef(entry.model, ref)) ?? [];
      const readable = aliases.find((entry) => !entry.id.startsWith("cox-ms-"));
      const legacyIds = new Set([...aliases.map((entry) => entry.id), managedModelId(key)]);
      return [{ ref, key, aliases, readable, legacyIds, model, service, id: "" }];
    });
  });
  if (!binding.sources && binding.routingMode !== "model") {
    return rawTargets.map((target) => ({
      ref: target.ref,
      id: target.model.id,
      legacyIds: [],
      model: target.model,
      service: target.service,
    }));
  }
  const claimedCanonical = new Set<string>();
  const legacyOwners = new Map<string, Set<number>>();
  rawTargets.forEach((target, index) => {
    for (const legacyId of target.legacyIds) {
      const lower = legacyId.toLowerCase();
      const owners = legacyOwners.get(lower);
      if (owners === undefined) legacyOwners.set(lower, new Set([index]));
      else owners.add(index);
    }
  });
  const collides = (candidate: string, index: number) => {
    const lower = candidate.toLowerCase();
    if (claimedCanonical.has(lower)) return true;
    const owners = legacyOwners.get(lower);
    return owners !== undefined && [...owners].some((owner) => owner !== index);
  };
  rawTargets.forEach((target) => {
    if (target.readable && binding.routingMode !== "model") {
      target.id = target.readable.id;
      claimedCanonical.add(target.id.toLowerCase());
    }
  });
  rawTargets.forEach((target, index) => {
    if (target.id !== "") return;
    target.id = generatedRuntimeId(target.ref.serviceId, target.ref.modelId, (candidate) =>
      collides(candidate, index),
    );
    claimedCanonical.add(target.id.toLowerCase());
    if (binding.routingMode === "model") {
      target.legacyIds.add(target.id);
      target.id = modelServiceLogicalId(binding, target.ref);
    }
  });
  return rawTargets.map((target) => ({
    ref: target.ref,
    id: target.id,
    legacyIds: [...target.legacyIds].filter((candidate) => candidate !== target.id),
    model: target.model,
    service: target.service,
  }));
}

function commonModelServiceModel(
  primary: ModelServiceModel,
  models: ReadonlyArray<ModelServiceModel>,
): ModelServiceModel {
  const minimum = (values: ReadonlyArray<number | undefined>) => {
    const known = values.filter((value) => value !== undefined);
    return known.length ? Math.min(...known) : undefined;
  };
  const maxOutputTokens = minimum(models.map((model) => model.maxOutputTokens));
  const contextWindow = minimum(models.map((model) => model.capabilities?.contextWindow));
  const supportsImages = models.every(
    (model) => model.capabilities?.supportsImages ?? model.inputModalities?.includes("image"),
  );
  const isReasoning = (descriptor: ProviderOptionDescriptor) =>
    descriptor.type === "select" &&
    (descriptor.role === "reasoning" || MODEL_SERVICE_REASONING_DESCRIPTOR_IDS.has(descriptor.id));
  const optionDescriptors =
    primary.capabilities?.optionDescriptors?.flatMap<ProviderOptionDescriptor>((descriptor) => {
      if (descriptor.type !== "select" || !isReasoning(descriptor)) return [descriptor];
      const options = descriptor.options.filter(({ id }) =>
        models.every(
          (model) =>
            model.supportsReasoning !== false &&
            model.capabilities?.optionDescriptors?.some(
              (other) =>
                other.type === "select" &&
                isReasoning(other) &&
                other.options.some((option) => option.id === id),
            ),
        ),
      );
      if (!options.length) return [];
      const { currentValue, ...rest } = descriptor;
      return [
        {
          ...rest,
          options,
          ...(options.some((option) => option.id === currentValue) ? { currentValue } : {}),
        },
      ];
    });
  return {
    ...primary,
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(models.some((model) => model.supportsReasoning === false)
      ? { supportsReasoning: false }
      : {}),
    ...(primary.inputModalities && !supportsImages
      ? { inputModalities: primary.inputModalities.filter((value) => value !== "image") }
      : {}),
    capabilities: { contextWindow, supportsImages, optionDescriptors },
  };
}

export function modelServiceTargets(
  services: ServerSettings["modelServices"],
  binding: ModelServiceBinding,
): ReadonlyArray<ModelServiceTarget> {
  const targets = modelServicePhysicalTargets(services, binding);
  if (binding.routingMode !== "model") return targets;
  const catalog = new Map<string, ModelServiceTarget[]>();
  for (const target of targets) {
    const group = catalog.get(target.id);
    if (group) group.push(target);
    else catalog.set(target.id, [target]);
  }
  return [...catalog.values()].map((group) => {
    const available = group.filter(isModelServiceTargetAvailable);
    const primary = available[0] ?? group[0]!;
    const model =
      binding.capabilityPolicy === "common" && available.length > 1
        ? commonModelServiceModel(
            primary.model,
            available.map((target) => target.model),
          )
        : primary.model;
    return { ...primary, model, legacyIds: [] };
  });
}

export function modelServiceRouteCandidates(
  services: ServerSettings["modelServices"],
  binding: ModelServiceBinding,
  requested: string,
): ReadonlyArray<ModelServiceTarget> {
  const targets = modelServicePhysicalTargets(services, binding);
  if (binding.routingMode !== "model") {
    const target = resolveModelServiceTarget(targets, requested);
    return target ? [target] : [];
  }
  const matches = targets.filter((target) => target.id === requested);
  const pinned = targets.filter((target) => target.legacyIds.includes(requested));
  if (!pinned.length) return matches;
  if (matches.length || pinned.length !== 1) return [];
  return [{ ...pinned[0]!, id: requested }];
}

export function isModelServiceTargetAvailable(target: ModelServiceTarget): boolean {
  return target.model.available !== false && isModelServiceTargetCompatible(target);
}

export function modelServiceEffectiveDefaultTarget(
  services: ServerSettings["modelServices"],
  binding: ModelServiceBinding,
): ModelServiceTarget | undefined {
  const targets = modelServiceTargets(services, binding);
  const defaultId = modelServiceDefaultRuntimeId(binding);
  return (
    (defaultId
      ? targets.find((target) => target.id === defaultId && isModelServiceTargetAvailable(target))
      : undefined) ?? targets.find(isModelServiceTargetAvailable)
  );
}

export function isModelServiceTargetCompatible(target: ModelServiceTarget): boolean {
  return (
    target.service.enabled &&
    target.model.supportsTools !== false &&
    modelServiceUpstreamProtocol(target.service, target.model) !== undefined
  );
}

export function modelServiceSourceLabels(services: ServerSettings["modelServices"]) {
  const entries = Object.entries(services);
  const nameCounts = new Map<string, number>();
  for (const [, service] of entries) {
    nameCounts.set(service.name, (nameCounts.get(service.name) ?? 0) + 1);
  }
  const labels = entries.map(([id, service]) => {
    const host =
      nameCounts.get(service.name)! > 1 && URL.canParse(service.baseUrl)
        ? new URL(service.baseUrl).host
        : "";
    return [ModelServiceId.make(id), host ? `${service.name} · ${host}` : service.name] as const;
  });
  const labelCounts = new Map<string, number>();
  for (const [, label] of labels) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return new Map(
    labels.map(([id, label]) => [id, labelCounts.get(label)! > 1 ? `${label} (${id})` : label]),
  );
}

export function modelServiceTargetName(target: ModelServiceTarget, showSource: boolean): string {
  const { model, service } = target;
  const name =
    model.name && model.name !== model.id ? model.name : modelServiceDisplayName(model.id);
  return showSource ? `${name} · ${service.name}` : name;
}

export function multiSourceModelServiceBinding(
  binding: ModelServiceBinding,
  services: ServerSettings["modelServices"],
): ModelServiceBinding {
  if (binding.sources) return binding;
  const [source] = modelServiceSources(binding);
  if (!source) return binding;
  const defaultModelRef = modelServiceDefaultRef(binding);
  const { serviceId: _serviceId, defaultModel: _defaultModel, ...options } = binding;
  return {
    ...options,
    modelIds: [],
    sources: [source],
    ...(defaultModelRef ? { defaultModelRef } : {}),
    legacyAliases: modelServiceTargets(services, binding).map((target) => ({
      id: target.id,
      model: target.ref,
    })),
  };
}

export function modelServiceSplitPlan(
  services: ServerSettings["modelServices"],
  serviceId: ModelServiceId,
) {
  if (!Object.hasOwn(services, serviceId)) return [];
  const service = services[serviceId];
  if (!service) return [];
  if (service.driver !== undefined) return [];
  const protocols = [...new Set(modelServiceProtocols(service))];
  if (protocols.length < 2) return [];
  const ids = new Set(Object.keys(services));
  const models = service.models.map((model) => {
    const candidates = modelServiceCandidateProtocols(service, model);
    return { model, protocol: candidates[0] ?? protocols[0]!, alternatives: candidates.slice(1) };
  });
  return protocols.map((protocol, index) => {
    let id = serviceId;
    if (index > 0) {
      const base = `${serviceId.slice(0, 40)}-${protocol}`;
      let candidate = base;
      for (let suffix = 2; ids.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
      ids.add(candidate);
      id = ModelServiceId.make(candidate);
    }
    return {
      serviceId: id,
      protocol,
      models: models.filter((entry) => entry.protocol === protocol),
    };
  });
}

export function modelServiceModelSlug(driver: string, id: string): string {
  return driver === "pi" ||
    driver === "omo" ||
    driver === "omp" ||
    driver === "opencode" ||
    driver === "dsh"
    ? `cox/${id}`
    : id;
}

export function modelServiceRoleReferences(
  instance: ProviderInstanceConfig,
): ReadonlyArray<string> {
  if (instance.driver !== "omo" || instance.config === null || typeof instance.config !== "object")
    return [];
  const config = instance.config as Record<string, unknown>;
  return [config.agentModels, config.categoryModels].flatMap((roles) =>
    roles !== null && typeof roles === "object" && !Array.isArray(roles)
      ? Object.values(roles).filter(
          (slug): slug is string => typeof slug === "string" && slug !== "",
        )
      : [],
  );
}

export function modelServiceProviderModels(
  customModels: unknown,
  defaultModel?: string,
): ReadonlyArray<ServerProviderModel> {
  const entries = readCustomModelEntries(customModels);
  const selected = entries.find((entry) => entry.slug === defaultModel)?.slug ?? entries[0]?.slug;
  return entries.map((entry) => ({
    ...entry,
    isCustom: false,
    isDefault: entry.slug === selected,
  }));
}

const MODEL_SERVICE_REASONING_DESCRIPTOR_IDS: ReadonlySet<string> = new Set([
  "reasoningEffort",
  "effort",
  "thinking",
  "reasoning_effort",
  "variant",
]);

export function modelServiceReasoningDescriptor(
  driver: string,
  capabilities: ModelCapabilities | null | undefined,
): Extract<ProviderOptionDescriptor, { type: "select" }> | undefined {
  return modelServiceAgentCapabilities(driver, capabilities ?? null)?.optionDescriptors?.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" && MODEL_SERVICE_REASONING_DESCRIPTOR_IDS.has(descriptor.id),
  );
}

function applyDefaultReasoningToCapabilities(
  capabilities: ModelCapabilities | undefined,
  defaultReasoning: string | undefined,
): ModelCapabilities | undefined {
  if (!capabilities?.optionDescriptors || !defaultReasoning) return capabilities;
  const target = capabilities.optionDescriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" && MODEL_SERVICE_REASONING_DESCRIPTOR_IDS.has(descriptor.id),
  );
  if (!target || !target.options.some((option) => option.id === defaultReasoning))
    return capabilities;
  return {
    ...capabilities,
    optionDescriptors: capabilities.optionDescriptors.map((descriptor) =>
      descriptor !== target
        ? descriptor
        : {
            ...target,
            currentValue: defaultReasoning,
            options: target.options.map((option) => {
              const { isDefault: _previous, ...rest } = option;
              return option.id === defaultReasoning ? { ...rest, isDefault: true } : rest;
            }),
          },
    ),
  };
}

export function modelServiceAgentCapabilities(
  driver: string,
  capabilities: ModelCapabilities | null,
  defaultReasoning?: string,
): ModelCapabilities | undefined {
  const nativeThinkingDriver =
    driver === "pi" || driver === "omo" || driver === "omp" || driver === "dsh";
  if (!capabilities)
    return driver === "claudeAgent"
      ? (withClaudeUltracodeCapabilities(null) ?? undefined)
      : undefined;
  const descriptor = capabilities.optionDescriptors?.find(
    (option) =>
      ["reasoningEffort", "effort", "thinking"].includes(option.id) && option.type === "select",
  );
  const allowed = nativeThinkingDriver
    ? ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
    : [];
  const options =
    descriptor?.type === "select"
      ? descriptor.options.flatMap((option) => {
          const id = nativeThinkingDriver && option.id === "none" ? "off" : option.id;
          return driver === "codex" || driver === "claudeAgent" || allowed.includes(id)
            ? [{ ...option, id }]
            : [];
        })
      : [];
  const currentValue = descriptor?.currentValue;
  const mapped: ModelCapabilities = {
    ...capabilities,
    ...(capabilities.optionDescriptors === undefined
      ? {}
      : {
          optionDescriptors: [
            ...(options.length
              ? [
                  {
                    id:
                      driver === "dsh"
                        ? "reasoning_effort"
                        : nativeThinkingDriver
                          ? "thinking"
                          : driver === "claudeAgent"
                            ? "effort"
                            : "reasoningEffort",
                    label: "Reasoning",
                    type: "select" as const,
                    options,
                    ...(typeof currentValue === "string" &&
                    options.some((option) => option.id === currentValue)
                      ? { currentValue }
                      : {}),
                  },
                ]
              : []),
            ...(capabilities.optionDescriptors ?? []).filter(
              (option) =>
                option !== descriptor &&
                ((driver === "opencode" &&
                  (option.id === "agent" || option.id === "variant") &&
                  option.type === "select") ||
                  ((driver === "codex" ||
                    driver === "claudeAgent" ||
                    driver === "pi" ||
                    driver === "omo") &&
                    option.id === "serviceTier" &&
                    option.type === "select") ||
                  (driver === "claudeAgent" &&
                    ["fastMode", "ultracode"].includes(option.id) &&
                    option.type === "boolean")),
            ),
          ],
        }),
  };
  const resolved =
    driver === "codex"
      ? withCodexUltraCapabilities(mapped)
      : driver === "claudeAgent"
        ? (withClaudeUltracodeCapabilities(mapped) ?? undefined)
        : mapped;
  return applyDefaultReasoningToCapabilities(resolved, defaultReasoning);
}
