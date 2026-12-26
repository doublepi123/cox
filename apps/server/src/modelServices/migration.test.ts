import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  type ModelServiceBinding,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  isModelServiceSelection,
  modelServiceReadableId,
  modelServiceRouteCandidates,
  modelServiceTargets,
  normalizeModelServiceSelection,
  resolveModelServiceTarget,
} from "@t3tools/shared/modelServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  migrateReadableModelServiceIds,
  migrateSingleModelServices,
  splitModelService,
} from "./migration.ts";
import { validateModelServiceBindings } from "./validation.ts";

const decodeService = Schema.decodeSync(ModelServiceConfig);

const serviceOneId = ModelServiceId.make("service_12345678-9abc-def0-1234-56789abcdef0");
const serviceTwoId = ModelServiceId.make("backup");
const omoInstanceId = ProviderInstanceId.make("omo-instance");
const ompInstanceId = ProviderInstanceId.make("omp-instance");
const opencodeInstanceId = ProviderInstanceId.make("opencode-instance");
const projectId = ProjectId.make("project-1");

const serviceOne = decodeService({
  name: "Primary",
  baseUrl: "https://primary.test/v1",
  protocol: "openai-chat",
  models: [{ id: "gpt-6.2-sol" }],
});
const serviceTwo = decodeService({
  name: "Backup",
  baseUrl: "https://backup.test/v1",
  protocol: "openai-chat",
  models: [{ id: "vendor/model:x" }, { id: "derived-model" }],
});
const refOne = { serviceId: serviceOneId, modelId: "gpt-6.2-sol" };
const refTwo = { serviceId: serviceTwoId, modelId: "vendor/model:x" };
const oldOne = "cox-ms-legacy-one";
const oldTwo = "cox-ms-legacy-two";
const canonicalOne = modelServiceReadableId(serviceOneId, "gpt-6.2-sol");
const canonicalTwo = modelServiceReadableId(serviceTwoId, "vendor/model:x");
const canonicalThree = modelServiceReadableId(serviceTwoId, "derived-model");
const binding = {
  modelIds: [],
  sources: [
    { serviceId: serviceOneId, modelIds: [] },
    { serviceId: serviceTwoId, modelIds: [] },
  ],
  legacyAliases: [
    { id: oldOne, model: refOne },
    { id: oldTwo, model: refTwo },
  ],
} satisfies ModelServiceBinding;
const derivedThree = modelServiceTargets(
  { [serviceOneId]: serviceOne, [serviceTwoId]: serviceTwo },
  binding,
)
  .find(
    (target) => target.ref.serviceId === serviceTwoId && target.ref.modelId === "derived-model",
  )!
  .legacyIds.find((id) => id.startsWith("cox-ms-"))!;

function referenceSettings(): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: { [serviceOneId]: serviceOne, [serviceTwoId]: serviceTwo },
    providerInstances: {
      [opencodeInstanceId]: {
        driver: ProviderDriverKind.make("opencode"),
        modelService: binding,
        config: {
          model: `cox/${oldOne}`,
          smallModel: `cox/${oldTwo}`,
          customModels: [`cox/${oldOne}`],
        },
      },
      [omoInstanceId]: {
        driver: ProviderDriverKind.make("omo"),
        modelService: binding,
        config: {
          model: oldOne,
          customModels: [
            `cox/${oldOne}`,
            { slug: `cox/${oldTwo}`, name: "Backup" },
            `cox/${derivedThree}`,
          ],
          agentModels: { oracle: `cox/${oldOne}`, librarian: `cox/${oldTwo}` },
          categoryModels: { quick: `cox/${oldOne}` },
          agentFallbacks: {
            oracle: [`cox/${oldOne}`, { model: `cox/${oldTwo}`, reasoning: "high" }],
          },
          categoryFallbacks: { quick: [`cox/${oldTwo}`] },
          modelServiceUpstreamIds: {
            [`cox/${oldOne}`]: "upstream-1",
            [`cox/${oldTwo}`]: "upstream-2",
          },
          launchArgs: "--preserve",
        },
      },
      [ompInstanceId]: {
        driver: ProviderDriverKind.make("omp"),
        modelService: binding,
        config: {
          model: `${oldOne}:high`,
          customModels: [`cox/${oldOne}:high`, { slug: `cox/${oldTwo}:low`, name: "Backup" }],
          roleModels: {
            default: `cox/${oldOne}:high`,
            smol: "@default",
            custom: "@default:medium",
            other: `cox/${oldTwo}`,
          },
          roleFallbacks: {
            [`cox/${oldOne}:high`]: [`cox/${oldOne}`, "@default", `cox/${oldTwo}:low`],
            other: [`cox/${oldTwo}`],
          },
          agentModels: {
            scout: `cox/${oldOne}:max`,
            oracle: "@default",
          },
          modelPresets: {
            fast: {
              modelRoles: { default: `cox/${oldOne}:high`, smol: "@default" },
              defaultThinkingLevel: "high",
            },
            other: { modelRoles: { default: `cox/${oldTwo}` } },
          },
          compactionEnabled: false,
        },
      },
    },
    defaultModelSelection: {
      instanceId: omoInstanceId,
      model: `cox/${oldOne}`,
      options: [{ id: "thinking", value: "high" }],
    },
    fallbackModelSelection: {
      instanceId: ompInstanceId,
      model: `cox/${oldTwo}:low`,
      options: [{ id: "thinking", value: "low" }],
    },
    textGenerationModelSelection: {
      instanceId: omoInstanceId,
      model: `cox/${oldTwo}`,
    },
    sourceControlWriterModelSelection: {
      instanceId: ompInstanceId,
      model: `cox/${oldOne}:max`,
    },
    reviewGuideModelSelection: {
      instanceId: omoInstanceId,
      model: `cox/${derivedThree}`,
    },
    providerModelPreferences: {
      [omoInstanceId]: {
        hiddenModels: [`cox/${oldOne}`],
        modelOrder: [`cox/${oldTwo}`, "manual"],
      },
      [ompInstanceId]: {
        hiddenModels: [`cox/${oldOne}:high`],
        modelOrder: [`cox/${oldTwo}:low`, `cox/${canonicalOne}:high`],
      },
    },
    favorites: [
      { provider: omoInstanceId, model: `cox/${oldOne}` },
      { provider: ompInstanceId, model: `cox/${oldTwo}:low` },
    ],
    projectSettingsOverrides: {
      [projectId]: {
        defaultModelSelection: { instanceId: omoInstanceId, model: `cox/${oldOne}` },
        textGenerationModelSelection: {
          instanceId: ompInstanceId,
          model: `cox/${oldTwo}:low`,
        },
        sourceControlWriterModelSelection: {
          instanceId: omoInstanceId,
          model: `cox/${derivedThree}`,
        },
        reviewGuideModelSelection: null,
      },
    },
  };
}

describe("readable model service id migration", () => {
  it("rewrites every managed settings reference and is idempotent", () => {
    const source = referenceSettings();
    const options = source.defaultModelSelection?.options;
    const migrated = migrateReadableModelServiceIds(source);
    expect(migrated).not.toBe(source);
    expect(migrated.defaultModelSelection).toEqual({
      instanceId: omoInstanceId,
      model: `cox/${canonicalOne}`,
      options,
    });
    expect(migrated.defaultModelSelection?.options).toBe(options);
    expect(migrated.fallbackModelSelection).toEqual({
      instanceId: ompInstanceId,
      model: `cox/${canonicalTwo}:low`,
      options: [{ id: "thinking", value: "low" }],
    });
    expect(migrated.textGenerationModelSelection).toEqual({
      instanceId: omoInstanceId,
      model: `cox/${canonicalTwo}`,
    });
    expect(migrated.sourceControlWriterModelSelection).toEqual({
      instanceId: ompInstanceId,
      model: `cox/${canonicalOne}:max`,
    });
    expect(migrated.reviewGuideModelSelection).toEqual({
      instanceId: omoInstanceId,
      model: `cox/${canonicalThree}`,
    });
    expect(migrated.providerModelPreferences).toEqual({
      [omoInstanceId]: {
        hiddenModels: [`cox/${canonicalOne}`],
        modelOrder: [`cox/${canonicalTwo}`, "manual"],
      },
      [ompInstanceId]: {
        hiddenModels: [`cox/${canonicalOne}:high`],
        modelOrder: [`cox/${canonicalTwo}:low`, `cox/${canonicalOne}:high`],
      },
    });
    expect(migrated.favorites).toEqual([
      { provider: omoInstanceId, model: `cox/${canonicalOne}` },
      { provider: ompInstanceId, model: `cox/${canonicalTwo}:low` },
    ]);
    expect(migrated.projectSettingsOverrides[projectId]).toEqual({
      defaultModelSelection: { instanceId: omoInstanceId, model: `cox/${canonicalOne}` },
      textGenerationModelSelection: {
        instanceId: ompInstanceId,
        model: `cox/${canonicalTwo}:low`,
      },
      sourceControlWriterModelSelection: {
        instanceId: omoInstanceId,
        model: `cox/${canonicalThree}`,
      },
      reviewGuideModelSelection: null,
    });
    expect(migrated.providerInstances[opencodeInstanceId]?.config).toEqual({
      model: `cox/${canonicalOne}`,
      smallModel: `cox/${canonicalTwo}`,
      customModels: [`cox/${canonicalOne}`],
    });
    expect(migrated.providerInstances[omoInstanceId]?.config).toEqual({
      model: canonicalOne,
      customModels: [
        `cox/${canonicalOne}`,
        { slug: `cox/${canonicalTwo}`, name: "Backup" },
        `cox/${canonicalThree}`,
      ],
      agentModels: { oracle: `cox/${canonicalOne}`, librarian: `cox/${canonicalTwo}` },
      categoryModels: { quick: `cox/${canonicalOne}` },
      agentFallbacks: {
        oracle: [`cox/${canonicalOne}`, { model: `cox/${canonicalTwo}`, reasoning: "high" }],
      },
      categoryFallbacks: { quick: [`cox/${canonicalTwo}`] },
      modelServiceUpstreamIds: {
        [`cox/${canonicalOne}`]: "upstream-1",
        [`cox/${canonicalTwo}`]: "upstream-2",
      },
      launchArgs: "--preserve",
    });
    expect(migrated.providerInstances[ompInstanceId]?.config).toEqual({
      model: `${canonicalOne}:high`,
      customModels: [
        `cox/${canonicalOne}:high`,
        { slug: `cox/${canonicalTwo}:low`, name: "Backup" },
      ],
      roleModels: {
        default: `cox/${canonicalOne}:high`,
        smol: "@default",
        custom: "@default:medium",
        other: `cox/${canonicalTwo}`,
      },
      roleFallbacks: {
        [`cox/${canonicalOne}:high`]: [
          `cox/${canonicalOne}`,
          "@default",
          `cox/${canonicalTwo}:low`,
        ],
        other: [`cox/${canonicalTwo}`],
      },
      agentModels: {
        scout: `cox/${canonicalOne}:max`,
        oracle: "@default",
      },
      modelPresets: {
        fast: {
          modelRoles: { default: `cox/${canonicalOne}:high`, smol: "@default" },
          defaultThinkingLevel: "high",
        },
        other: { modelRoles: { default: `cox/${canonicalTwo}` } },
      },
      compactionEnabled: false,
    });
    expect(validateModelServiceBindings(migrated)).toBeNull();
    const second = migrateReadableModelServiceIds(migrated);
    expect(second).toBe(migrated);
  });

  it("returns the original object when no legacy reference exists", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [serviceOneId]: serviceOne },
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: {
            modelIds: [],
            sources: [{ serviceId: serviceOneId, modelIds: [] }],
          },
          config: {
            model: `cox/${canonicalOne}`,
            agentModels: { oracle: `cox/${canonicalOne}` },
          },
        },
      },
      defaultModelSelection: { instanceId: omoInstanceId, model: `cox/${canonicalOne}` },
      fallbackModelSelection: null,
      sourceControlWriterModelSelection: null,
      reviewGuideModelSelection: { instanceId: omoInstanceId, model: `cox/${canonicalOne}` },
    };
    expect(migrateReadableModelServiceIds(settings)).toBe(settings);
  });

  it("keeps readable legacy aliases canonical and rewrites only hash references", () => {
    const service = decodeService({
      name: "Shared",
      baseUrl: "https://shared.test/v1",
      protocol: "openai-chat",
      models: [{ id: "Vendor/Exact" }],
    });
    const ref = { serviceId: ModelServiceId.make("shared"), modelId: "Vendor/Exact" };
    const hash = "cox-ms-legacy-shared";
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [ref.serviceId]: service },
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: {
            modelIds: [],
            sources: [{ serviceId: ref.serviceId, modelIds: [] }],
            legacyAliases: [
              { id: "Vendor/Exact", model: ref },
              { id: hash, model: ref },
            ],
          },
          config: {
            model: hash,
            agentModels: { oracle: `cox/${hash}`, librarian: "cox/Vendor/Exact" },
          },
        },
      },
    };
    const migrated = migrateReadableModelServiceIds(settings);
    expect(migrated.providerInstances[omoInstanceId]?.config).toEqual({
      model: "Vendor/Exact",
      agentModels: { oracle: "cox/Vendor/Exact", librarian: "cox/Vendor/Exact" },
    });
    expect(validateModelServiceBindings(migrated)).toBeNull();
    expect(migrateReadableModelServiceIds(migrated)).toBe(migrated);
  });

  it("migrates colliding slugs, long ids and equal uuid prefixes to distinct valid ids", () => {
    const uuidA = ModelServiceId.make("service_abcdef12-1111-4111-8111-111111111111");
    const uuidB = ModelServiceId.make("service_abcdef12-2222-4222-8222-222222222222");
    const longA = `${"a".repeat(70)}x`;
    const longB = `${"a".repeat(70)}y`;
    const first = decodeService({
      name: "First",
      baseUrl: "https://first.test/v1",
      protocol: "openai-chat",
      models: [{ id: "vendor/model" }, { id: longA }],
    });
    const second = decodeService({
      name: "Second",
      baseUrl: "https://second.test/v1",
      protocol: "openai-chat",
      models: [{ id: "vendor-model" }, { id: longB }],
    });
    const modelServices = { [uuidA]: first, [uuidB]: second };
    const bind = {
      modelIds: [],
      sources: [
        { serviceId: uuidA, modelIds: [] },
        { serviceId: uuidB, modelIds: [] },
      ],
    } satisfies ModelServiceBinding;
    const targets = modelServiceTargets(modelServices, bind);
    const ids = targets.map((target) => target.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const oldHashes = targets.map((target) =>
      target.legacyIds.find((legacyId) => legacyId.startsWith("cox-ms-"))!,
    );
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices,
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: bind,
          config: {
            agentModels: Object.fromEntries(
              oldHashes.map((hash, index) => [`role${index}`, `cox/${hash}`]),
            ),
          },
        },
      },
    };
    const migrated = migrateReadableModelServiceIds(settings);
    expect(migrated.providerInstances[omoInstanceId]?.config).toEqual({
      agentModels: Object.fromEntries(
        targets.map((target, index) => [`role${index}`, `cox/${target.id}`]),
      ),
    });
    expect(validateModelServiceBindings(migrated)).toBeNull();
    expect(migrateReadableModelServiceIds(migrated)).toBe(migrated);
  });

  it("preserves routing choices and historical pins across single-source promotion and splits", () => {
    const options = {
      routingMode: "model",
      capabilityPolicy: "common",
      failoverEnabled: false,
      allowPaidFallback: true,
    } as const;
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [serviceOneId]: serviceOne },
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: {
            ...options,
            serviceId: serviceOneId,
            modelIds: [],
            defaultModel: refOne.modelId,
          },
          config: { agentModels: { oracle: `cox/${canonicalOne}` } },
        },
      },
      defaultModelSelection: { instanceId: omoInstanceId, model: `cox/${canonicalOne}` },
    };
    const promoted = migrateSingleModelServices(settings);
    const instance = promoted.providerInstances[omoInstanceId]!;
    expect(instance.modelService).toMatchObject({
      ...options,
      defaultModelRef: refOne,
      legacyAliases: [{ id: refOne.modelId, model: refOne }],
    });
    expect(migrateReadableModelServiceIds(promoted)).toBe(promoted);
    const split = Effect.runSync(
      splitModelService(
        {
          ...promoted,
          modelServices: {
            [serviceOneId]: decodeService({
              name: serviceOne.name,
              baseUrl: serviceOne.baseUrl,
              protocols: ["anthropic-messages", "openai-responses"],
              models: [{ id: refOne.modelId, protocols: ["openai-responses"] }],
            }),
          },
          providerInstances: {
            [omoInstanceId]: {
              ...instance,
              modelService: {
                ...instance.modelService!,
                sources: [
                  {
                    serviceId: serviceOneId,
                    modelIds: [],
                    modelAliases: { [refOne.modelId]: "logical" },
                  },
                ],
              },
            },
          },
        },
        { serviceId: serviceOneId, revision: serviceOne.revision },
      ),
    );
    const moved = split.providerInstances[omoInstanceId]!.modelService!;
    expect(moved).toMatchObject(options);
    expect(moved.defaultModelRef?.serviceId).not.toBe(serviceOneId);
    for (const requested of ["logical", refOne.modelId, canonicalOne]) {
      expect(modelServiceRouteCandidates(split.modelServices, moved, requested)).toMatchObject([
        { ref: moved.defaultModelRef },
      ]);
    }
    expect(validateModelServiceBindings(split)).toBeNull();
    expect(migrateReadableModelServiceIds(split)).toBe(split);
  });

  it("persists pre-split canonical and historical ids across a protocol split", () => {
    const splitServiceId = ModelServiceId.make("split-source");
    const reviewerModelId = "reviewer-model";
    const service = decodeService({
      name: "Split",
      baseUrl: "https://split.test/v1",
      revision: 3,
      protocols: ["openai-responses", "anthropic-messages"],
      models: [
        { id: "primary-model", protocols: ["openai-responses"] },
        { id: reviewerModelId, protocols: ["anthropic-messages"] },
      ],
    });
    const binding = {
      modelIds: [],
      sources: [{ serviceId: splitServiceId, modelIds: [] }],
      defaultModelRef: { serviceId: splitServiceId, modelId: "primary-model" },
    } satisfies ModelServiceBinding;
    const preSplitTargets = modelServiceTargets({ [splitServiceId]: service }, binding);
    const reviewerTarget = preSplitTargets.find(
      (target) => target.ref.modelId === reviewerModelId,
    )!;
    const preSplitCanonical = reviewerTarget.id;
    const oldHash = reviewerTarget.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [splitServiceId]: service },
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: binding,
        },
      },
    };
    const split = Effect.runSync(
      splitModelService(settings, { serviceId: splitServiceId, revision: service.revision }),
    );
    const splitBinding = split.providerInstances[omoInstanceId]!.modelService!;
    const splitTargets = modelServiceTargets(split.modelServices, splitBinding);
    const moved = resolveModelServiceTarget(splitTargets, oldHash);
    expect(moved?.ref.modelId).toBe(reviewerModelId);
    expect(moved?.ref.serviceId).not.toBe(splitServiceId);
    expect(moved?.id).toBe(preSplitCanonical);
    expect(resolveModelServiceTarget(splitTargets, preSplitCanonical)?.ref).toEqual(moved?.ref);
    expect(
      normalizeModelServiceSelection(split, {
        instanceId: omoInstanceId,
        model: `cox/${oldHash}`,
      }),
    ).toEqual({ instanceId: omoInstanceId, model: `cox/${preSplitCanonical}` });
    const canonicalSelection = {
      instanceId: omoInstanceId,
      model: `cox/${preSplitCanonical}`,
    };
    expect(normalizeModelServiceSelection(split, canonicalSelection)).toBe(canonicalSelection);
  });

  it("migrates alias and generated id collisions to distinct canonical ids idempotently", () => {
    const sharedId = ModelServiceId.make("collision-source");
    const service = decodeService({
      name: "Collision",
      baseUrl: "https://collision.test/v1",
      protocol: "openai-chat",
      models: [{ id: "one" }, { id: "two" }],
    });
    const refOne = { serviceId: sharedId, modelId: "one" };
    const refTwo = { serviceId: sharedId, modelId: "two" };
    const generatedTwo = modelServiceReadableId(sharedId, "two");
    const binding = {
      modelIds: [],
      sources: [{ serviceId: sharedId, modelIds: [] }],
      legacyAliases: [{ id: generatedTwo, model: refOne }],
    } satisfies ModelServiceBinding;
    const targets = modelServiceTargets({ [sharedId]: service }, binding);
    expect(targets.map((target) => target.id)).toEqual([
      generatedTwo,
      expect.stringMatching(/^two~[0-9a-f]{64}$/),
    ]);
    expect(new Set(targets.map((target) => target.id)).size).toBe(2);
    const oldOne = targets[0]!.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
    const oldTwo = targets[1]!.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [sharedId]: service },
      providerInstances: {
        [omoInstanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: binding,
          config: {
            agentModels: {
              first: `cox/${oldOne}`,
              second: `cox/${oldTwo}`,
            },
          },
        },
      },
    };
    const migrated = migrateReadableModelServiceIds(settings);
    expect(migrated.providerInstances[omoInstanceId]?.config).toEqual({
      agentModels: {
        first: `cox/${targets[0]!.id}`,
        second: `cox/${targets[1]!.id}`,
      },
    });
    const fullTwo = targets[1]!.id;
    expect(migrated.providerInstances[omoInstanceId]?.modelService?.legacyAliases).toEqual([
      { id: generatedTwo, model: refOne },
      { id: fullTwo, model: refTwo },
    ]);
    expect(validateModelServiceBindings(migrated)).toBeNull();
    expect(migrateReadableModelServiceIds(migrated)).toBe(migrated);
    const reloaded = JSON.parse(JSON.stringify(migrated)) as ServerSettings;
    expect(migrateReadableModelServiceIds(reloaded)).toBe(reloaded);

    const migratedInstance = migrated.providerInstances[omoInstanceId]!;
    const migratedBinding = migratedInstance.modelService!;
    const removedBinding: ModelServiceBinding = {
      ...migratedBinding,
      legacyAliases: (migratedBinding.legacyAliases ?? []).filter(
        (entry) => entry.model.modelId !== "one",
      ),
    };
    expect(removedBinding.legacyAliases).toEqual([{ id: fullTwo, model: refTwo }]);
    const removedService = decodeService({
      ...service,
      models: service.models.filter((model) => model.id !== "one"),
    });
    const removedSettings: ServerSettings = {
      ...migrated,
      modelServices: { [sharedId]: removedService },
      providerInstances: {
        [omoInstanceId]: {
          ...migratedInstance,
          modelService: removedBinding,
          config: { agentModels: { second: `cox/${fullTwo}` } },
        },
      },
    };
    const removedTargets = modelServiceTargets(removedSettings.modelServices, removedBinding);
    expect(removedTargets.map((target) => target.id)).toEqual([fullTwo]);
    expect(resolveModelServiceTarget(removedTargets, generatedTwo)).toBeUndefined();
    expect(resolveModelServiceTarget(removedTargets, fullTwo)?.ref).toEqual(refTwo);
    expect(isModelServiceSelection(removedBinding, "omo", `cox/${generatedTwo}`)).toBe(true);
    const staleSelection = { instanceId: omoInstanceId, model: `cox/${generatedTwo}` };
    expect(normalizeModelServiceSelection(removedSettings, staleSelection)).toBe(staleSelection);
    const fullSelection = { instanceId: omoInstanceId, model: `cox/${fullTwo}` };
    expect(normalizeModelServiceSelection(removedSettings, fullSelection)).toBe(fullSelection);
    expect(validateModelServiceBindings(removedSettings)).toBeNull();
    expect(migrateReadableModelServiceIds(removedSettings)).toBe(removedSettings);
  });
});
