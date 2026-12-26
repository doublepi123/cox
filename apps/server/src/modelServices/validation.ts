import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ModelServiceError,
  type ModelServiceConfig,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import {
  MODEL_SERVICE_AGENT_DRIVERS,
  modelServiceDefaultRef,
  modelServicePhysicalTargets,
  modelServiceRoleReferences,
  modelServiceSources,
  sameModelServiceRef,
} from "@t3tools/shared/modelServices";
import { omoFallbackModelSlug, OmoSettings } from "@t3tools/provider-omo/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeOmoSettings = Schema.decodeUnknownExit(OmoSettings);
const decodeOmoSettingsOption = Schema.decodeUnknownOption(OmoSettings);

export function validateModelServiceBindings(settings: ServerSettings): string | null {
  for (const service of Object.values(settings.modelServices)) {
    if (new Set(service.models.map((model) => model.id)).size !== service.models.length)
      return "Model IDs must be unique within a model service.";
    for (const [name, value] of Object.entries(service.headers)) {
      if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
        /[\r\n]/.test(value) ||
        ["host", "connection", "content-length", "transfer-encoding"].includes(name.toLowerCase())
      )
        return "The model service contains an invalid request header.";
    }
  }
  for (const instance of Object.values(settings.providerInstances)) {
    if (instance.driver === "omo" && decodeOmoSettings(instance.config ?? {})._tag === "Failure")
      return "OMO settings are invalid. Role names must start with a letter and contain only letters, digits, underscores or hyphens (up to 64 characters).";
    const binding = instance.modelService;
    if (!binding) continue;
    if (!(MODEL_SERVICE_AGENT_DRIVERS as ReadonlyArray<string>).includes(instance.driver))
      return "This agent does not support a centrally managed model service.";
    const sources = modelServiceSources(binding);
    if (new Set(sources.map((source) => source.serviceId)).size !== sources.length)
      return "Each model service can be bound to an agent only once.";
    for (const source of sources) {
      if (!Object.hasOwn(settings.modelServices, source.serviceId))
        return "Unbind agents before removing their model service.";
      const service = settings.modelServices[source.serviceId];
      if (!service) return "Unbind agents before removing their model service.";
      const ids = new Set(service.models.map((model) => model.id));
      if (source.modelIds.some((id) => !ids.has(id)))
        return "The agent binding contains a missing or incompatible model.";
      for (const key of Object.keys(source.modelAliases ?? {})) {
        if (!ids.has(key) || (source.modelIds.length && !source.modelIds.includes(key)))
          return "Model aliases must refer to models included in the agent binding.";
      }
    }
    const models = modelServicePhysicalTargets(settings.modelServices, binding);
    if (!models.length) return "The agent binding needs at least one compatible model.";
    const aliases = binding.legacyAliases ?? [];
    const aliasIds = new Set<string>();
    for (const alias of aliases) {
      if (aliasIds.has(alias.id))
        return "The agent binding contains conflicting model identifiers.";
      aliasIds.add(alias.id);
    }
    const owners = new Map<string, string>();
    const boundRefs = new Set<string>();
    const logicalSources = new Map<string, Set<string>>();
    const claim = (id: string, refKey: string) => {
      const existing = owners.get(id);
      if (existing !== undefined && existing !== refKey) return false;
      owners.set(id, refKey);
      return true;
    };
    for (const model of models) {
      const refKey = JSON.stringify([model.ref.serviceId, model.ref.modelId]);
      boundRefs.add(refKey);
      if (binding.routingMode === "model") {
        const services = logicalSources.get(model.id) ?? new Set<string>();
        if (services.has(model.ref.serviceId))
          return "Each logical model identifier must be unique within a model service.";
        services.add(model.ref.serviceId);
        logicalSources.set(model.id, services);
      }
      if (!claim(model.id, binding.routingMode === "model" ? "logical" : refKey))
        return "The agent binding contains conflicting model identifiers.";
      for (const legacyId of model.legacyIds) {
        if (!claim(legacyId, refKey))
          return "The agent binding contains conflicting model identifiers.";
      }
    }
    for (const alias of aliases) {
      if (!boundRefs.has(JSON.stringify([alias.model.serviceId, alias.model.modelId])))
        return "Legacy aliases must refer to models included in the agent binding.";
    }
    const defaultModel = modelServiceDefaultRef(binding);
    if (defaultModel && !models.some((model) => sameModelServiceRef(model.ref, defaultModel)))
      return "The default model must be included in the agent binding.";
    const matchesBounds = (slug: string) =>
      models.some((model) => [model.id, ...model.legacyIds].some((id) => `cox/${id}` === slug));
    if (instance.driver === "omo") {
      const decoded = decodeOmoSettingsOption(instance.config);
      const fallbackSlugs = Option.isSome(decoded)
        ? [decoded.value.agentFallbacks, decoded.value.categoryFallbacks].flatMap((roles) =>
            Object.values(roles)
              .flat()
              .map(omoFallbackModelSlug)
              .filter((slug) => slug !== ""),
          )
        : [];
      if (
        modelServiceRoleReferences(instance).some((slug) => !matchesBounds(slug)) ||
        fallbackSlugs.some((slug) => !matchesBounds(slug))
      )
        return "OMO role models must exist in the bound model service. Clear or reassign roles before removing their models.";
    }
  }
  return null;
}

export function ensureModelServiceRevisions(
  settings: ServerSettings,
  patch: ServerSettingsPatch,
): Effect.Effect<void, ModelServiceError> {
  for (const [id, entry] of Object.entries(patch.modelServices ?? {})) {
    const prior = settings.modelServices[id as keyof typeof settings.modelServices];
    if (entry && entry.revision !== (prior?.revision ?? 0))
      return Effect.fail(
        new ModelServiceError({
          detail: "The model service changed. Reload its current settings before saving.",
        }),
      );
    if (entry && JSON.stringify(entry.protocols) !== JSON.stringify(prior?.protocols)) {
      const allProtocols =
        entry.driver !== undefined && entry.protocol === undefined && entry.protocols === undefined;
      if (new Set(prior?.protocols).size > 1 && !allProtocols)
        return Effect.fail(
          new ModelServiceError({
            detail: "Preview and split this service before changing its protocols.",
          }),
        );
      if (new Set(entry.protocols).size > 1)
        return Effect.fail(
          new ModelServiceError({ detail: "Choose one API protocol per model service." }),
        );
    }
  }
  return Effect.void;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export const modelServiceFingerprint = Effect.fn("modelServiceFingerprint")(function* (
  service: ModelServiceConfig,
) {
  const crypto = yield* Digest.Digest;
  return yield* crypto
    .digest(Digest.sha256, new TextEncoder().encode(canonicalJson(service)))
    .pipe(Effect.map(Hex.encode), Effect.orDie);
}, Effect.provide(NodeCrypto.layer));

export function resolveModelServiceImport(
  persistedSettings: ServerSettings,
  materializedSettings: ServerSettings,
  patch: ServerSettingsPatch,
): Effect.Effect<ServerSettingsPatch, ModelServiceError> {
  return Effect.gen(function* () {
    const input = patch.modelServiceImport;
    if (!input) return patch;
    const service = persistedSettings.modelServices[input.serviceId];
    const fingerprintSource = materializedSettings.modelServices[input.serviceId];
    if (
      !service ||
      !fingerprintSource ||
      (yield* modelServiceFingerprint(fingerprintSource)) !== input.fingerprint
    )
      return yield* new ModelServiceError({
        detail: "The model service changed. Close this dialog and fetch the models again.",
      });
    return {
      ...patch,
      modelServices: {
        ...patch.modelServices,
        [input.serviceId]: {
          ...service,
          models: input.models,
          discoveredAt: input.discoveredAt,
        },
      },
    };
  });
}
