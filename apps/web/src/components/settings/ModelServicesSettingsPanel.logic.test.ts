import {
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelServiceBinding,
  type ModelServiceModel,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { MODEL_SERVICE_AGENT_DRIVERS } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { modelRemovalChanges, unlistedModelRemovalPlan } from "./ModelServicesSettingsPanel.logic";

const serviceId = ModelServiceId.make("shared");
const instanceId = ProviderInstanceId.make("work");
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "Shared",
  baseUrl: "https://models.test/v1",
  protocols: ["openai-chat"],
  models: [{ id: "remove" }, { id: "keep" }],
});
const instance = (binding: Partial<ModelServiceBinding> = {}): ProviderInstanceConfig => ({
  driver: ProviderDriverKind.make("codex"),
  displayName: "Work Agent",
  modelService: { serviceId, modelIds: [], ...binding },
});

describe("unlisted model cleanup", () => {
  const stale = {
    id: "stale",
    source: "discovered" as const,
    available: false,
    capabilities: null,
  };
  const anotherStale = { ...stale, id: "another-stale" };
  const active = {
    id: "active",
    source: "discovered" as const,
    available: true,
    capabilities: null,
  };

  it("only removes confirmed missing non-manual entries, including legacy entries", () => {
    const models: readonly ModelServiceModel[] = [
      active,
      stale,
      { ...stale, id: "manual", source: "manual" },
      anotherStale,
      { id: "unknown", capabilities: null },
      { id: "legacy", available: false, capabilities: null },
    ];
    const plan = unlistedModelRemovalPlan(serviceId, { ...service, models }, {});
    expect(plan.removable.map((model) => model.id)).toEqual(["stale", "another-stale", "legacy"]);
    expect(plan.protected).toEqual([]);
    expect(models[1]).toBe(stale);
  });

  it.each(MODEL_SERVICE_AGENT_DRIVERS)(
    "keeps default and explicit selections for %s while cleaning other entries",
    (driver) => {
      const models = [active, stale, anotherStale, { ...stale, id: "free" }];
      const instances = {
        [instanceId]: {
          ...instance({ modelIds: ["stale", "active"], defaultModel: "active" }),
          driver: ProviderDriverKind.make(driver),
        },
        [ProviderInstanceId.make("default")]: instance({ defaultModel: "another-stale" }),
      };
      const original = structuredClone({ models, instances });
      const plan = unlistedModelRemovalPlan(serviceId, { ...service, models }, instances);
      expect(plan.removable.map((model) => model.id)).toEqual(["free"]);
      expect(plan.protected.map((model) => model.id)).toEqual(["stale", "another-stale"]);
      expect({ models, instances }).toEqual(original);
    },
  );

  it("protects the combined deletion from emptying an automatic agent binding", () => {
    const plan = unlistedModelRemovalPlan(
      serviceId,
      { ...service, models: [stale, anotherStale] },
      { [instanceId]: instance() },
    );
    expect(plan.removable).toEqual([]);
    expect(plan.protected).toEqual([stale, anotherStale]);
  });

  it("can empty an unbound service but never touches models from another service", () => {
    const plan = unlistedModelRemovalPlan(
      serviceId,
      { ...service, models: [stale, anotherStale] },
      { [instanceId]: instance({ serviceId: ModelServiceId.make("other"), modelIds: ["stale"] }) },
    );
    expect(plan.removable).toEqual([stale, anotherStale]);
    expect(plan.protected).toEqual([]);
  });

  it("does not offer cleanup for current or manual-only catalogs", () => {
    expect(
      unlistedModelRemovalPlan(
        serviceId,
        { ...service, models: [active, { ...stale, source: "manual" }] },
        { [instanceId]: instance() },
      ),
    ).toEqual({ removable: [], protected: [] });
  });
});
describe("model removal binding updates", () => {
  const all = new Set(service.models.map((model) => model.id));
  const remove = new Set(["remove"]);

  it("clears an unbound service without touching agents or the caller's catalog", () => {
    const original = structuredClone(service);
    expect(modelRemovalChanges(serviceId, service, all, {})).toEqual({
      service: { ...service, models: [] },
      providerInstances: undefined,
      updatedAgents: [],
      unboundAgents: [],
    });
    expect(service).toEqual(original);
  });

  it.each(MODEL_SERVICE_AGENT_DRIVERS)("drops a removed explicit selection for %s", (driver) => {
    const changes = modelRemovalChanges(serviceId, service, remove, {
      [instanceId]: {
        ...instance({ modelIds: ["remove", "keep"] }),
        driver: ProviderDriverKind.make(driver),
      },
    });
    expect(changes.providerInstances?.[instanceId]?.modelService).toEqual({
      serviceId,
      modelIds: ["keep"],
    });
    expect(changes.updatedAgents).toEqual(["Work Agent"]);
    expect(changes.unboundAgents).toEqual([]);
  });

  it("moves a removed default to the first usable remaining model", () => {
    const changes = modelRemovalChanges(
      serviceId,
      {
        ...service,
        models: [
          { id: "remove", capabilities: null },
          { id: "offline", available: false, capabilities: null },
          { id: "keep", capabilities: null },
        ],
      },
      remove,
      { [instanceId]: instance({ defaultModel: "remove" }) },
    );
    expect(changes.providerInstances?.[instanceId]?.modelService).toEqual({
      serviceId,
      modelIds: [],
      defaultModel: "keep",
    });
  });

  it("leaves an automatic binding unchanged when its default survives", () => {
    const changes = modelRemovalChanges(serviceId, service, remove, {
      [instanceId]: instance({ defaultModel: "keep" }),
    });
    expect(changes.providerInstances).toBeUndefined();
    expect(changes.updatedAgents).toEqual([]);
  });

  it.each([
    { name: "the only selected model", ids: remove, binding: { modelIds: ["remove"] } },
    { name: "the whole catalog", ids: all, binding: { defaultModel: "keep" } },
  ])("unbinds the service when $name is removed", ({ ids, binding }) => {
    const changes = modelRemovalChanges(serviceId, service, ids, {
      [instanceId]: { ...instance(binding), displayName: undefined, enabled: true },
    });
    expect(changes.providerInstances?.[instanceId]).toEqual({
      driver: ProviderDriverKind.make("codex"),
      displayName: undefined,
      enabled: true,
    });
    expect(changes.unboundAgents).toEqual(["work"]);
    expect(changes.updatedAgents).toEqual([]);
  });

  it("drops an emptied source from a multi-source binding and repoints its default", () => {
    const other = ModelServiceId.make("other");
    const otherService = { ...service, name: "Other", models: [{ id: "alt", capabilities: null }] };
    const changes = modelRemovalChanges(
      serviceId,
      service,
      remove,
      {
        [instanceId]: {
          driver: ProviderDriverKind.make("pi"),
          modelService: {
            modelIds: [],
            sources: [
              { serviceId, modelIds: ["remove"] },
              { serviceId: other, modelIds: [] },
            ],
            defaultModelRef: { serviceId, modelId: "remove" },
            legacyAliases: [
              { id: "old-remove", model: { serviceId, modelId: "remove" } },
              { id: "old-alt", model: { serviceId: other, modelId: "alt" } },
            ],
          },
        },
      },
      { [serviceId]: service, [other]: otherService },
    );
    expect(changes.providerInstances?.[instanceId]?.modelService).toEqual({
      modelIds: [],
      sources: [{ serviceId: other, modelIds: [] }],
      defaultModelRef: { serviceId: other, modelId: "alt" },
      legacyAliases: [{ id: "old-alt", model: { serviceId: other, modelId: "alt" } }],
    });
  });

  it("clears OMO role models and fallbacks that pointed at removed models", () => {
    const config = {
      agentModels: { oracle: "cox/remove", explore: "cox/keep", inherit: "" },
      categoryModels: { quick: "cox/remove" },
      agentFallbacks: {
        oracle: ["cox/remove", { model: "cox/keep", reasoning: "high" }],
        explore: ["cox/remove"],
      },
      categoryFallbacks: {},
      automaticMemory: true,
    };
    const omo = {
      [instanceId]: { ...instance(), driver: ProviderDriverKind.make("omo"), config },
    };
    expect(
      modelRemovalChanges(serviceId, service, remove, omo).providerInstances?.[instanceId]?.config,
    ).toEqual({
      agentModels: { explore: "cox/keep", inherit: "" },
      categoryModels: {},
      agentFallbacks: { oracle: [{ model: "cox/keep", reasoning: "high" }] },
      categoryFallbacks: {},
      automaticMemory: true,
    });
    expect(
      modelRemovalChanges(serviceId, service, all, omo).providerInstances?.[instanceId],
    ).toEqual({
      driver: ProviderDriverKind.make("omo"),
      displayName: "Work Agent",
      config: {
        agentModels: { inherit: "" },
        categoryModels: {},
        agentFallbacks: {},
        categoryFallbacks: {},
        automaticMemory: true,
      },
    });
  });

  it("ignores other services and preserves caller-owned configuration", () => {
    const instances = {
      [instanceId]: instance({ serviceId: ModelServiceId.make("other"), modelIds: ["remove"] }),
      [ProviderInstanceId.make("independent")]: { driver: ProviderDriverKind.make("claudeAgent") },
    };
    const original = structuredClone({ service, instances });
    expect(modelRemovalChanges(serviceId, service, remove, instances).providerInstances).toBe(
      undefined,
    );
    expect({ service, instances }).toEqual(original);
  });
});
