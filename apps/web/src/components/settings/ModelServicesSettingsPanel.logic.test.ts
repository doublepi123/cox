import {
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelServiceBinding,
  type ModelServiceModel,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import {
  MODEL_SERVICE_AGENT_DRIVERS,
  modelServiceReadableId,
  modelServiceTargets,
  resolveModelServiceTarget,
} from "@t3tools/shared/modelServices";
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
const collisionService = Schema.decodeSync(ModelServiceConfig)({
  name: "Collision",
  baseUrl: "https://models.test/v1",
  protocols: ["openai-chat"],
  models: [{ id: "x" }, { id: "x:max" }],
});
const collisionPinService = Schema.decodeSync(ModelServiceConfig)({
  name: "Collision",
  baseUrl: "https://models.test/v1",
  protocols: ["openai-chat"],
  models: [
    { id: "one", capabilities: null },
    { id: "two", capabilities: null },
  ],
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

  it("prunes only removed aliases and preserves a logical default and role through another source", () => {
    const other = ModelServiceId.make("other");
    const primary = { serviceId, modelIds: [], modelAliases: { remove: "shared", keep: "stable" } };
    const backup = { serviceId: other, modelIds: [], modelAliases: { keep: "shared" } };
    const retained = { id: "saved", model: { serviceId, modelId: "keep" } };
    const alternate = { id: "backup", model: { serviceId: other, modelId: "keep" } };
    const config = { agentModels: { explore: "cox/shared" } };
    const instances = {
      [instanceId]: {
        driver: ProviderDriverKind.make("omo"),
        config,
        modelService: {
          routingMode: "model" as const,
          modelIds: [],
          sources: [primary, backup] as const,
          defaultModelRef: { serviceId, modelId: "remove" },
          legacyAliases: [
            { id: "gone", model: { serviceId, modelId: "remove" } },
            retained,
            alternate,
          ],
        },
      },
    };
    const services = { [serviceId]: service, [other]: service };
    const changes = modelRemovalChanges(serviceId, service, remove, instances, services);
    expect(changes.providerInstances?.[instanceId]?.config).toEqual(config);
    expect(changes.providerInstances?.[instanceId]?.modelService).toEqual({
      routingMode: "model",
      modelIds: [],
      sources: [{ ...primary, modelAliases: { keep: "stable" } }, backup],
      defaultModelRef: alternate.model,
      legacyAliases: [retained, alternate],
    });
    const cleared = modelRemovalChanges(serviceId, service, all, instances, services);
    expect(cleared.providerInstances?.[instanceId]?.modelService).toEqual({
      routingMode: "model",
      modelIds: [],
      sources: [backup],
      defaultModelRef: alternate.model,
      legacyAliases: [alternate],
    });
  });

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

  it("clears OMP role models, fallbacks, agent models and preset roles that pointed at removed models", () => {
    const config = {
      roleModels: { default: "cox/remove:high", smol: "cox/keep", custom: "@smol" },
      roleFallbacks: {
        default: ["cox/remove", "cox/keep:high"],
        smol: ["cox/remove"],
        other: [],
      },
      agentModels: { oracle: "cox/remove", scout: "cox/keep" },
      modelPresets: {
        fast: {
          modelRoles: { default: "cox/remove", smol: "cox/keep" },
          defaultThinkingLevel: "high",
        },
        cleared: { modelRoles: { default: "cox/remove" } },
      },
      compactionEnabled: false,
    };
    const omp = {
      [instanceId]: { ...instance(), driver: ProviderDriverKind.make("omp"), config },
    };
    expect(
      modelRemovalChanges(serviceId, service, remove, omp).providerInstances?.[instanceId]?.config,
    ).toEqual({
      roleModels: { smol: "cox/keep", custom: "@smol" },
      roleFallbacks: { default: ["cox/keep:high"], other: [] },
      agentModels: { scout: "cox/keep" },
      modelPresets: {
        fast: {
          modelRoles: { smol: "cox/keep" },
          defaultThinkingLevel: "high",
        },
        cleared: { modelRoles: {} },
      },
      compactionEnabled: false,
    });
  });

  it("removes deleted fallback-chain keys and dangling custom role references", () => {
    const config = {
      roleModels: {
        default: "@removedRole",
        custom: "cox/remove",
        keep: "@custom",
        smol: "cox/keep",
      },
      roleFallbacks: {
        "cox/remove:high": ["cox/keep"],
        "cox/remove": ["cox/keep"],
        default: ["@custom", "cox/keep"],
        keep: ["@custom"],
        other: [],
      },
      agentModels: { oracle: "@custom", scout: "cox/keep" },
      modelPresets: {
        fast: { modelRoles: { default: "@custom", plan: "cox/keep" } },
        clear: { modelRoles: { default: "cox/remove" } },
      },
      compactionEnabled: false,
    };
    const omp = {
      [instanceId]: { ...instance(), driver: ProviderDriverKind.make("omp"), config },
    };
    expect(
      modelRemovalChanges(serviceId, service, remove, omp).providerInstances?.[instanceId]?.config,
    ).toEqual({
      roleModels: { smol: "cox/keep" },
      roleFallbacks: { default: ["cox/keep"], other: [] },
      agentModels: { scout: "cox/keep" },
      modelPresets: {
        fast: { modelRoles: { plan: "cox/keep" } },
        clear: { modelRoles: {} },
      },
      compactionEnabled: false,
    });
  });

  it("prefers the complete pre-deletion catalog when model slugs collide with thinking suffixes", () => {
    const collisionServiceId = ModelServiceId.make("collision");
    const collisionInstanceId = ProviderInstanceId.make("collision-work");
    const config = {
      roleModels: { default: "cox/x:max", smol: "cox/x:high", plan: "cox/x" },
      roleFallbacks: {
        default: ["cox/x:max", "cox/x:high", "cox/x"],
        "cox/x:max": ["cox/x:max"],
      },
      agentModels: { scout: "cox/x:max", oracle: "cox/x:high" },
      modelPresets: {
        fast: { modelRoles: { default: "cox/x:max", smol: "cox/x:high" } },
      },
    };
    const instances = {
      [collisionInstanceId]: {
        driver: ProviderDriverKind.make("omp"),
        displayName: "Collision Agent",
        modelService: { serviceId: collisionServiceId, modelIds: [] },
        config,
      },
    };
    const services = { [collisionServiceId]: collisionService };
    expect(
      modelRemovalChanges(collisionServiceId, collisionService, new Set(["x"]), instances, services)
        .providerInstances?.[collisionInstanceId]?.config,
    ).toEqual({
      roleModels: { default: "cox/x:max" },
      roleFallbacks: { default: ["cox/x:max"], "cox/x:max": ["cox/x:max"] },
      agentModels: { scout: "cox/x:max" },
      modelPresets: { fast: { modelRoles: { default: "cox/x:max" } } },
    });
    expect(
      modelRemovalChanges(
        collisionServiceId,
        collisionService,
        new Set(["x:max"]),
        instances,
        services,
      ).providerInstances?.[collisionInstanceId]?.config,
    ).toEqual({
      roleModels: { smol: "cox/x:high", plan: "cox/x" },
      roleFallbacks: { default: ["cox/x:high", "cox/x"] },
      agentModels: { oracle: "cox/x:high" },
      modelPresets: { fast: { modelRoles: { smol: "cox/x:high" } } },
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

  it("removes canonical and legacy references while keeping aliases of remaining models", () => {
    const omoId = ProviderInstanceId.make("omo-work");
    const ompId = ProviderInstanceId.make("omp-work");
    const removeRef = { serviceId, modelId: "remove" };
    const keepRef = { serviceId, modelId: "keep" };
    const removeCanonical = `cox/${modelServiceReadableId(serviceId, "remove")}`;
    const keepCanonical = `cox/${modelServiceReadableId(serviceId, "keep")}`;
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [
        { id: "cox-ms-legacy-remove", model: removeRef },
        { id: "cox-ms-legacy-keep", model: keepRef },
      ],
    };
    const instances = {
      [omoId]: {
        driver: ProviderDriverKind.make("omo"),
        displayName: "OMO Agent",
        modelService: binding,
        config: {
          agentModels: {
            oracle: removeCanonical,
            librarian: "cox/cox-ms-legacy-remove",
            explore: keepCanonical,
          },
          categoryModels: { quick: "cox/cox-ms-legacy-remove" },
          agentFallbacks: {
            oracle: ["cox/cox-ms-legacy-remove", "cox/cox-ms-legacy-keep"],
          },
          categoryFallbacks: { quick: [removeCanonical] },
        },
      },
      [ompId]: {
        driver: ProviderDriverKind.make("omp"),
        displayName: "OMP Agent",
        modelService: binding,
        config: {
          roleModels: {
            default: "cox/cox-ms-legacy-remove:high",
            smol: keepCanonical,
            custom: "cox/cox-ms-legacy-keep:low",
            plan: "@smol",
          },
          roleFallbacks: {
            "cox/cox-ms-legacy-remove:high": [keepCanonical, "cox/cox-ms-legacy-keep:low"],
            [keepCanonical]: ["cox/cox-ms-legacy-keep"],
          },
          agentModels: { scout: removeCanonical, oracle: "cox/cox-ms-legacy-keep:max" },
          modelPresets: {
            fast: { modelRoles: { default: "cox/cox-ms-legacy-remove", smol: keepCanonical } },
          },
        },
      },
    };
    const changes = modelRemovalChanges(serviceId, service, remove, instances, {
      [serviceId]: service,
    });
    expect(changes.providerInstances?.[omoId]?.modelService).toEqual({
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: "cox-ms-legacy-keep", model: keepRef }],
    });
    expect(changes.providerInstances?.[omoId]?.config).toEqual({
      agentModels: { explore: keepCanonical },
      categoryModels: {},
      agentFallbacks: { oracle: ["cox/cox-ms-legacy-keep"] },
      categoryFallbacks: {},
    });
    expect(changes.providerInstances?.[ompId]?.modelService).toEqual({
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: "cox-ms-legacy-keep", model: keepRef }],
    });
    expect(changes.providerInstances?.[ompId]?.config).toEqual({
      roleModels: {
        smol: keepCanonical,
        custom: "cox/cox-ms-legacy-keep:low",
        plan: "@smol",
      },
      roleFallbacks: {
        [keepCanonical]: ["cox/cox-ms-legacy-keep"],
      },
      agentModels: { oracle: "cox/cox-ms-legacy-keep:max" },
      modelPresets: { fast: { modelRoles: { smol: keepCanonical } } },
    });
  });

  it("protects models referenced through legacy aliases", () => {
    const stale = {
      id: "remove",
      source: "discovered" as const,
      available: false,
      capabilities: null,
    };
    const active = { id: "keep", available: true, capabilities: null };
    const serviceWithModels = { ...service, models: [stale, active] };
    const removeRef = { serviceId, modelId: "remove" };
    const plan = unlistedModelRemovalPlan(
      serviceId,
      serviceWithModels,
      {
        [instanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: {
            modelIds: [],
            sources: [{ serviceId, modelIds: [] }],
            legacyAliases: [{ id: "cox-ms-legacy-remove", model: removeRef }],
          },
          config: { agentModels: { oracle: "cox/cox-ms-legacy-remove" } },
        },
      },
      { [serviceId]: serviceWithModels },
    );
    expect(plan.removable).toEqual([]);
    expect(plan.protected.map((model) => model.id)).toEqual(["remove"]);
  });

  it("keeps collision fallback pins for remaining models when another model is removed", () => {
    const refOne = { serviceId, modelId: "one" };
    const refTwo = { serviceId, modelId: "two" };
    const generatedTwo = modelServiceReadableId(serviceId, "two");
    const collisionBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: generatedTwo, model: refOne }],
    };
    const fullTwo = modelServiceTargets({ [serviceId]: collisionPinService }, collisionBinding)[1]!
      .id;
    const pinnedBinding: ModelServiceBinding = {
      ...collisionBinding,
      legacyAliases: [
        { id: generatedTwo, model: refOne },
        { id: fullTwo, model: refTwo },
      ],
    };
    const changes = modelRemovalChanges(
      serviceId,
      collisionPinService,
      new Set(["one"]),
      {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: pinnedBinding,
        },
      },
      { [serviceId]: collisionPinService },
    );
    expect(changes.service.models.map((model) => model.id)).toEqual(["two"]);
    const remainingBinding = {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: fullTwo, model: refTwo }],
    } satisfies ModelServiceBinding;
    expect(changes.providerInstances?.[instanceId]?.modelService).toEqual(remainingBinding);
    const remainingTargets = modelServiceTargets(
      { [serviceId]: changes.service },
      remainingBinding,
    );
    expect(remainingTargets.map((target) => target.id)).toEqual([fullTwo]);
    expect(resolveModelServiceTarget(remainingTargets, generatedTwo)).toBeUndefined();
    expect(resolveModelServiceTarget(remainingTargets, fullTwo)?.ref).toEqual(refTwo);
  });
});
