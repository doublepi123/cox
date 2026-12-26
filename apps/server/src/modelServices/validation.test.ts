import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  type ModelServiceBinding,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { modelServiceReadableId, modelServiceTargets } from "@t3tools/shared/modelServices";
import {
  modelServiceFingerprint,
  resolveModelServiceImport,
  validateModelServiceBindings,
} from "./validation.ts";

const serviceId = ModelServiceId.make("omo-service");
const instanceId = ProviderInstanceId.make("omo-test");
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "Models",
  baseUrl: "https://api.test/v1",
  protocols: ["openai-chat"],
  models: [
    { id: "Vendor/Exact" },
    { id: "other" },
    { id: "unavailable", available: false },
    { id: "no-tools", supportsTools: false },
    { id: "wrong-protocol", protocols: ["gemini"] },
  ],
});
function settings(config: unknown = {}): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: { [serviceId]: service },
    providerInstances: {
      [instanceId]: {
        driver: ProviderDriverKind.make("omo"),
        modelService: { serviceId, modelIds: [] },
        config,
      },
    },
  };
}

describe("OMO model service validation", () => {
  it("validates logical aliases, duplicate source routes, and physical defaults and roles", () => {
    const other = ModelServiceId.make("secondary");
    const raw = "Vendor/Exact";
    const pin = modelServiceReadableId(other, "other");
    const current = settings({
      agentModels: { oracle: `cox/${pin}` },
      categoryFallbacks: { quick: [`cox/${raw}`] },
    });
    const validate = (overrides: Partial<ModelServiceBinding>) =>
      validateModelServiceBindings({
        ...current,
        modelServices: { [serviceId]: service, [other]: service },
        providerInstances: {
          [instanceId]: {
            ...current.providerInstances[instanceId]!,
            modelService: {
              routingMode: "model",
              modelIds: [],
              sources: [
                { serviceId, modelIds: [raw] },
                { serviceId: other, modelIds: ["other"], modelAliases: { other: raw } },
              ],
              defaultModelRef: { serviceId: other, modelId: "other" },
              legacyAliases: [{ id: raw, model: { serviceId, modelId: raw } }],
              ...overrides,
            },
          },
        },
      });
    expect(validate({})).toBeNull();
    expect(validate({ defaultModelRef: { serviceId, modelId: "other" } })).toContain(
      "default model",
    );
    expect(
      validate({ sources: [{ serviceId, modelIds: [], modelAliases: { other: raw } }] }),
    ).toContain("unique");
    expect(
      validate({ sources: [{ serviceId, modelIds: [raw], modelAliases: { other: raw } }] }),
    ).toContain("included");
    expect(
      validate({ legacyAliases: [{ id: raw, model: { serviceId, modelId: "other" } }] }),
    ).toContain("included");
    expect(
      validate({
        sources: [
          { serviceId, modelIds: [raw], modelAliases: { [raw]: "renamed" } },
          { serviceId: other, modelIds: ["other"], modelAliases: { other: raw } },
        ],
      }),
    ).toContain("conflicting");
  });

  it("rejects a binding to an absent source whose ID matches an inherited property", () => {
    const current = settings();
    const instance = current.providerInstances[instanceId]!;
    expect(
      validateModelServiceBindings({
        ...current,
        providerInstances: {
          [instanceId]: {
            ...instance,
            modelService: {
              modelIds: [],
              sources: [
                { serviceId, modelIds: [] },
                { serviceId: ModelServiceId.make("constructor"), modelIds: [] },
              ],
            },
          },
        },
      }),
    ).toContain("Unbind agents");
  });

  it("accepts native defaults and valid custom role names in the same binding", () => {
    expect(
      validateModelServiceBindings(
        settings({
          agentModels: { oracle: "cox/Vendor/Exact", custom_role: "" },
          categoryModels: { "custom-category": "cox/other" },
        }),
      ),
    ).toBeNull();
  });
  it.each(["Vendor/Exact", "cox/missing"])("rejects invalid bound role model %s", (slug) => {
    for (const field of ["agentModels", "categoryModels"])
      expect(validateModelServiceBindings(settings({ [field]: { oracle: slug } }))).toContain(
        "OMO role models",
      );
  });
  it.each(["agentFallbacks", "categoryFallbacks"])(
    "rejects fallback role models outside the binding: %s",
    (field) => {
      expect(validateModelServiceBindings(settings({ [field]: { oracle: ["cox/missing"] } }))).toBe(
        "OMO role models must exist in the bound model service. Clear or reassign roles before removing their models.",
      );
      expect(
        validateModelServiceBindings(
          settings({ [field]: { oracle: [{ model: "cox/missing", reasoning: "high" }] } }),
        ),
      ).toBe(
        "OMO role models must exist in the bound model service. Clear or reassign roles before removing their models.",
      );
      expect(
        validateModelServiceBindings(
          settings({ [field]: { oracle: [{ model: "cox/other", reasoning: "medium" }] } }),
        ),
      ).toBeNull();
    },
  );
  it.each(["cox/unavailable", "cox/no-tools", "cox/wrong-protocol"])(
    "preserves role selection when model availability changes: %s",
    (slug) => {
      for (const field of ["agentModels", "categoryModels"])
        expect(validateModelServiceBindings(settings({ [field]: { oracle: slug } }))).toBeNull();
    },
  );
  it("rejects a role outside the binding and blocks deletion of an explicit role reference", () => {
    const current = settings({ agentModels: { oracle: "cox/Vendor/Exact" } });
    const instance = current.providerInstances[instanceId]!;
    expect(
      validateModelServiceBindings({
        ...current,
        providerInstances: {
          [instanceId]: { ...instance, modelService: { serviceId, modelIds: ["other"] } },
        },
      }),
    ).toContain("OMO role models");
    expect(
      validateModelServiceBindings({
        ...current,
        modelServices: {
          [serviceId]: {
            ...service,
            models: service.models.filter((model) => model.id !== "Vendor/Exact"),
          },
        },
      }),
    ).toContain("OMO role models");
  });
  it("rejects invalid role names even for independent instances", () => {
    const current = settings({ agentModels: { "../oracle": "cox/Vendor/Exact" } });
    expect(
      validateModelServiceBindings({
        ...current,
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("omo"),
            config: current.providerInstances[instanceId]!.config,
          },
        },
      }),
    ).toContain("Role names");
  });
  it("rejects a stale import fingerprint without requiring a revision change", () => {
    const current = {
      ...settings(),
      modelServices: { [serviceId]: { ...service, name: "Edited in settings" } },
    };
    expect(current.modelServices[serviceId]?.revision).toBe(service.revision);
    const error = Effect.runSync(
      Effect.flip(
        resolveModelServiceImport(current, current, {
          modelServiceImport: {
            serviceId,
            fingerprint: Effect.runSync(modelServiceFingerprint(service)),
            models: [{ id: "new", capabilities: null }],
            discoveredAt: "2026-11-09T00:00:00Z",
          },
        }),
      ),
    );
    expect(error.detail).toContain("model service changed");
  });

  it("applies a matching import against the current service configuration", () => {
    const current = settings();
    const resolved = Effect.runSync(
      resolveModelServiceImport(current, current, {
        modelServiceImport: {
          serviceId,
          fingerprint: Effect.runSync(modelServiceFingerprint(service)),
          models: [{ id: "new", capabilities: null }],
          discoveredAt: "2026-11-09T00:00:00Z",
        },
      }),
    );
    expect(resolved.modelServices?.[serviceId]).toMatchObject({
      name: "Models",
      models: [{ id: "new", capabilities: null }],
      discoveredAt: "2026-11-09T00:00:00Z",
    });
  });

  it("accepts multiple legacy aliases per model and rejects conflicting ids", () => {
    const current = settings();
    const instance = current.providerInstances[instanceId]!;
    const exactRef = { serviceId, modelId: "Vendor/Exact" };
    const otherRef = { serviceId, modelId: "other" };
    const validateAliases = (
      legacyAliases: ReadonlyArray<{
        readonly id: string;
        readonly model: { readonly serviceId: typeof serviceId; readonly modelId: string };
      }>,
    ) =>
      validateModelServiceBindings({
        ...current,
        providerInstances: {
          [instanceId]: {
            ...instance,
            modelService: {
              modelIds: [],
              sources: [{ serviceId, modelIds: [] }],
              legacyAliases,
            },
          },
        },
      });
    expect(
      validateAliases([
        { id: "cox-ms-first", model: exactRef },
        { id: "cox-ms-second", model: exactRef },
        { id: "cox-ms-third", model: otherRef },
      ]),
    ).toBeNull();
    expect(
      validateAliases([
        { id: "cox-ms-first", model: exactRef },
        { id: "cox-ms-first", model: otherRef },
      ]),
    ).toContain("conflicting model identifiers");
    expect(
      validateAliases([{ id: modelServiceReadableId(serviceId, "other"), model: exactRef }]),
    ).toBeNull();
    const collisionTargets = modelServiceTargets(current.modelServices, {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: modelServiceReadableId(serviceId, "other"), model: exactRef }],
    });
    expect(new Set(collisionTargets.map((target) => target.id)).size).toBe(collisionTargets.length);
    const targets = modelServiceTargets(current.modelServices, {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
    });
    const otherDerived = targets.find((target) => target.ref.modelId === "other")!.legacyIds[0]!;
    expect(validateAliases([{ id: otherDerived, model: exactRef }])).toContain(
      "conflicting model identifiers",
    );
  });

  it("preserves unavailable explicit main models for OMO and other providers", () => {
    const current = settings();
    const instance = current.providerInstances[instanceId]!;
    const modelService = { serviceId, modelIds: [], defaultModel: "unavailable" };
    expect(
      validateModelServiceBindings({
        ...current,
        providerInstances: { [instanceId]: { ...instance, modelService } },
      }),
    ).toBeNull();
    expect(
      validateModelServiceBindings({
        ...current,
        providerInstances: {
          [instanceId]: { ...instance, driver: ProviderDriverKind.make("pi"), modelService },
        },
      }),
    ).toBeNull();
  });
});
