// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous legacy identity hash inside the pure usage pricing builder.
import * as NodeCrypto from "node:crypto";
import {
  ModelServiceId,
  type ModelServiceConfig,
  type ModelServiceModel,
  type ModelServiceModelRef,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  modelServiceDisplayName,
  modelServiceQualifiedId,
  modelServicePhysicalTargets,
} from "@t3tools/shared/modelServices";
import * as Equal from "effect/Equal";
import { modelTokenRates, type ModelServiceUsageRate } from "./usagePricing.ts";

const QUALIFIED_MODEL_SERVICE_ID_PATTERNS = [
  /^cox-ms-[0-9a-f]{48}$/,
  /^[A-Za-z0-9._-]{1,64}~(?:[0-9a-f]{10}|[0-9a-f]{64})$/,
] as const;

export function isQualifiedModelServiceIdentity(id: string): boolean {
  return QUALIFIED_MODEL_SERVICE_ID_PATTERNS.some((pattern) => pattern.test(id));
}

function legacyModelServiceQualifiedId(model: ModelServiceModelRef): string {
  const key = JSON.stringify([model.serviceId, model.modelId]);
  return `cox-ms-${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 48)}`;
}

export interface ModelServiceUsagePrice {
  readonly name: string;
  readonly rateModel: string;
  readonly pricing: ModelServiceUsageRate | undefined;
}

export interface ModelServiceUsagePricing {
  (model: string, sourcePath?: string): ModelServiceUsagePrice | undefined;
  isAmbiguousIdentity(model: string): boolean;
}

const modelServiceIdentity = (model: string) => (model.startsWith("cox/") ? model.slice(4) : model);

export function createModelServiceUsagePricing(
  settings: Pick<ServerSettings, "modelServices" | "providerInstances">,
  instanceForSource: (sourcePath: string) => string | undefined,
): ModelServiceUsagePricing {
  const globalClaims = new Map<string, Map<string, ModelServiceUsagePrice>>();
  const pricesByInstance = new Map<string, Map<string, ModelServiceUsagePrice>>();
  const ambiguous = new Set<string>();
  const entry = (service: ModelServiceConfig, model: ModelServiceModel, name: string) => {
    const price = model.price ?? model.modelsDevPrice;
    return {
      name: `${name} · ${service.name}`,
      rateModel: model.id,
      pricing: price
        ? { rate: modelTokenRates(price), manual: model.price !== undefined }
        : undefined,
    };
  };
  const claim = (id: string, refKey: string, pricing: ModelServiceUsagePrice) => {
    if (!isQualifiedModelServiceIdentity(id)) return;
    let claims = globalClaims.get(id);
    if (claims === undefined) {
      claims = new Map();
      globalClaims.set(id, claims);
    }
    if (!claims.has(refKey)) claims.set(refKey, pricing);
  };
  for (const [id, service] of Object.entries(settings.modelServices)) {
    const serviceId = ModelServiceId.make(id);
    for (const model of service.models) {
      const name = model.name ?? modelServiceDisplayName(model.id);
      const ref = { serviceId, modelId: model.id };
      const refKey = JSON.stringify([ref.serviceId, ref.modelId]);
      const pricing = entry(service, model, name);
      claim(modelServiceQualifiedId(ref), refKey, pricing);
      claim(legacyModelServiceQualifiedId(ref), refKey, pricing);
    }
  }
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    if (!instance.modelService) continue;
    const byInstance = new Map<string, ModelServiceUsagePrice>();
    const logical = instance.modelService.routingMode === "model";
    const targets = modelServicePhysicalTargets(settings.modelServices, instance.modelService);
    const logicalPrices = new Map<string, ModelServiceUsagePrice[]>();
    if (logical) {
      for (const target of targets) {
        if (!logicalPrices.has(target.id)) logicalPrices.set(target.id, []);
        if (isQualifiedModelServiceIdentity(target.id)) ambiguous.add(target.id);
      }
    }
    for (const target of targets) {
      const name = target.model.name ?? modelServiceDisplayName(target.model.id);
      const pricing = entry(target.service, target.model, name);
      logicalPrices.get(target.id)?.push(pricing);
      const refKey = JSON.stringify([target.ref.serviceId, target.ref.modelId]);
      for (const id of logical ? target.legacyIds : [target.id, ...target.legacyIds]) {
        if (logicalPrices.has(id)) continue;
        byInstance.set(id, pricing);
        claim(id, refKey, pricing);
      }
    }
    for (const [id, candidates] of logicalPrices) {
      if (candidates.length === 1) {
        byInstance.set(id, candidates[0]!);
        continue;
      }
      const known = candidates.flatMap(({ pricing }) => (pricing ? [pricing] : []));
      const price = known.find((candidate) => candidate.manual) ?? known[0];
      if (known.some((candidate) => !Equal.equals(candidate.rate, price?.rate))) {
        ambiguous.add(id);
        continue;
      }
      byInstance.set(id, { name: id, rateModel: id, pricing: price });
    }
    if (byInstance.size) pricesByInstance.set(instanceId, byInstance);
  }
  const qualified = new Map<string, ModelServiceUsagePrice>();
  for (const [id, claims] of globalClaims) {
    if (claims.size === 1 && !ambiguous.has(id)) {
      qualified.set(id, claims.values().next().value!);
    } else {
      ambiguous.add(id);
    }
  }
  const pricing = ((model: string, sourcePath?: string) => {
    const id = modelServiceIdentity(model);
    const instanceId = sourcePath === undefined ? undefined : instanceForSource(sourcePath);
    const instancePrice =
      instanceId === undefined ? undefined : pricesByInstance.get(instanceId)?.get(id);
    if (instancePrice !== undefined) return instancePrice;
    return qualified.get(id);
  }) as ModelServiceUsagePricing;
  pricing.isAmbiguousIdentity = (model) => ambiguous.has(modelServiceIdentity(model));
  return pricing;
}
