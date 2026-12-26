import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  ModelServiceBinding,
  type ServerSettings,
} from "@t3tools/contracts";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  applyServerSettingsPatch,
  textGenerationModelSelectionForInstance,
} from "./serverSettings.ts";
import {
  boundModelServiceModels,
  canonicalModelServiceRuntimeId,
  isModelServiceSelection,
  modelServiceAgentCapabilities,
  modelServiceCandidateProtocols,
  modelServiceDisplayName,
  modelServiceEffectiveDefaultTarget,
  modelServiceLogicalId,
  modelServiceProviderModels,
  modelServiceModelSlug,
  modelServiceProtocols,
  modelServiceQualifiedId,
  modelServiceReadableId,
  modelServiceReasoningDescriptor,
  modelServiceRouteCandidates,
  modelServiceRuntimeId,
  modelServiceSplitPlan,
  modelServiceTargets,
  modelServiceUpstreamProtocol,
  multiSourceModelServiceBinding,
  normalizeModelServiceSelection,
  resolveModelServiceSelectionTarget,
  resolveModelServiceTarget,
} from "./modelServices.ts";

const id = ModelServiceId.make("shared");
const other = ModelServiceId.make("other");
const decodeModelServiceConfig = Schema.decodeSync(ModelServiceConfig);
const decodeBinding = Schema.decodeSync(ModelServiceBinding);
const service = decodeModelServiceConfig({
  name: "Shared",
  baseUrl: "https://api.test",
  protocols: ["openai-chat"],
  models: [
    { id: "Vendor/Exact", capabilities: { contextWindow: 64000 } },
    { id: "embed", supportsTools: false },
    { id: "different", protocols: ["gemini"] },
  ],
});

describe("central model settings", () => {
  it("groups explicit aliases, intersecting advertised capabilities only with common policy", () => {
    const variant = (id: string, size: number, levels: string[], images: boolean) =>
      decodeModelServiceConfig({
        ...service,
        models: [
          {
            id,
            maxOutputTokens: size,
            capabilities: {
              contextWindow: size * 4,
              supportsImages: images,
              optionDescriptors: [
                {
                  type: "select",
                  label: "Thinking",
                  id: "reasoningEffort",
                  currentValue: levels[0],
                  options: levels.map((id) => ({ id, label: id })),
                },
              ],
            },
          },
        ],
      });
    const services = {
      [id]: variant("first", 8192, ["high", "medium"], true),
      [other]: variant("second", 4096, ["medium", "low"], false),
    };
    const ref = { serviceId: other, modelId: "second" };
    const binding = decodeBinding({
      routingMode: "model",
      failoverEnabled: true,
      allowPaidFallback: false,
      capabilityPolicy: "common",
      defaultModelRef: ref,
      sources: [{ serviceId: id }, { serviceId: other, modelAliases: { second: "first" } }],
    });
    expect(modelServiceLogicalId(binding, ref)).toBe("first");
    expect(modelServiceRuntimeId(binding, ref)).toBe("first");
    expect(modelServiceTargets(services, binding)).toMatchObject([
      {
        id: "first",
        model: {
          maxOutputTokens: 4096,
          capabilities: {
            contextWindow: 16384,
            supportsImages: false,
            optionDescriptors: [{ options: [{ id: "medium" }] }],
          },
        },
      },
    ]);
    const candidates = modelServiceRouteCandidates(services, binding, "first");
    expect(candidates.map((entry) => entry.model.id)).toEqual(["first", "second"]);
    expect(candidates[0]?.model.maxOutputTokens).toBe(8192);
    expect(modelServiceRouteCandidates(services, binding, "second")).toEqual([]);
    expect(
      modelServiceTargets(services, { ...binding, capabilityPolicy: "primary" })[0]?.model,
    ).toEqual(candidates[0]?.model);
    expect(
      modelServiceRouteCandidates(services, binding, modelServiceReadableId(other, "second"))[0]
        ?.ref,
    ).toEqual(ref);
  });

  it("groups exact ids without changing physical order or normalizing historical pins", () => {
    const raw = "Vendor/Exact";
    const services = {
      [id]: { ...service, enabled: false },
      [other]: {
        ...service,
        models: [service.models[0]!, { id: raw.toLowerCase(), capabilities: null }],
      },
    };
    const binding: ModelServiceBinding = {
      routingMode: "model",
      failoverEnabled: false,
      modelIds: [],
      sources: [
        { serviceId: id, modelIds: [raw] },
        { serviceId: other, modelIds: [] },
      ],
      defaultModelRef: { serviceId: id, modelId: raw },
    };
    const catalog = modelServiceTargets(services, binding);
    expect(catalog.map((target) => target.id)).toEqual([raw, raw.toLowerCase()]);
    expect(catalog[0]?.ref.serviceId).toBe(other);
    expect(modelServiceEffectiveDefaultTarget(services, binding)?.ref.serviceId).toBe(other);
    expect(
      modelServiceRouteCandidates(services, binding, raw).map((target) => target.ref.serviceId),
    ).toEqual([id, other]);
    expect(
      modelServiceRouteCandidates(services, binding, modelServiceReadableId(id, "embed")),
    ).toEqual([]);
    const legacy = { ...binding, routingMode: "legacy" as const };
    const [first] = modelServiceTargets(services, legacy);
    expect(modelServiceRouteCandidates(services, legacy, raw)).toEqual([]);
    const instanceId = ProviderInstanceId.make("omp-test");
    const driver = ProviderDriverKind.make("omp");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: services,
      providerInstances: { [instanceId]: { driver, modelService: binding } },
    };
    for (const pin of [first!.id, ...first!.legacyIds]) {
      const selection = { instanceId, model: `cox/${pin}:high` };
      expect(modelServiceRouteCandidates(services, binding, pin)).toMatchObject([
        { id: pin, ref: first!.ref },
      ]);
      expect(resolveModelServiceSelectionTarget(settings, selection)?.ref).toEqual(first!.ref);
      expect(normalizeModelServiceSelection(settings, selection)).toBe(selection);
      expect(textGenerationModelSelectionForInstance(settings, instanceId, driver, selection)).toBe(
        selection,
      );
    }
  });

  it("uses exact upstream slugs and Pi thinking capabilities for OMO", () => {
    expect(modelServiceModelSlug("omo", "Vendor/Exact/ID")).toBe("cox/Vendor/Exact/ID");
    const capabilities = {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          options: [
            { id: "none", label: "Off" },
            { id: "high", label: "High" },
            { id: "unsupported", label: "Unsupported" },
          ],
        },
      ],
    };
    expect(modelServiceAgentCapabilities("omo", capabilities)).toEqual(
      modelServiceAgentCapabilities("pi", capabilities),
    );
    expect(
      modelServiceAgentCapabilities("omo", capabilities)?.optionDescriptors?.[0],
    ).toMatchObject({ id: "thinking", options: [{ id: "off" }, { id: "high" }] });
  });
  it("binds DeepSeek Harness with cox slugs and its reasoning_effort option", () => {
    expect(modelServiceModelSlug("dsh", "Vendor/Exact/ID")).toBe("cox/Vendor/Exact/ID");
    expect(
      modelServiceAgentCapabilities("dsh", {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select" as const,
            options: [
              { id: "none", label: "Off" },
              { id: "high", label: "High" },
              { id: "unsupported", label: "Unsupported" },
            ],
          },
        ],
      })?.optionDescriptors,
    ).toEqual([
      {
        id: "reasoning_effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "off", label: "Off" },
          { id: "high", label: "High" },
        ],
      },
    ]);
  });
  it("binds omp model services with the cox slug prefix and Pi-native thinking ladder", () => {
    expect(modelServiceModelSlug("omp", "Vendor/Exact/ID")).toBe("cox/Vendor/Exact/ID");
    const capabilities = {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          options: [
            { id: "none", label: "Off" },
            { id: "minimal", label: "Minimal" },
            { id: "max", label: "Max" },
            { id: "unsupported", label: "Unsupported" },
          ],
        },
      ],
    };
    expect(modelServiceAgentCapabilities("omp", capabilities)).toEqual(
      modelServiceAgentCapabilities("pi", capabilities),
    );
    expect(
      modelServiceAgentCapabilities("omp", capabilities)?.optionDescriptors?.[0],
    ).toMatchObject({
      id: "thinking",
      options: [{ id: "off" }, { id: "minimal" }, { id: "max" }],
    });
  });
  it("keeps models without tool support out of agent bindings while preserving their configuration", () => {
    const config = {
      ...service,
      models: [...service.models, { id: "no-tools", supportsTools: false, capabilities: null }],
    };
    expect(
      boundModelServiceModels(config, { serviceId: id, modelIds: [] }).some(
        (model) => model.id === "no-tools",
      ),
    ).toBe(false);
    expect(config.models.some((model) => model.id === "no-tools")).toBe(true);
  });
  it("retains OpenCode agent and variant descriptors when binding a model service", () => {
    const descriptors = [
      {
        id: "agent",
        label: "Agent",
        type: "select" as const,
        options: [{ id: "orchestrator", label: "Orchestrator", isDefault: true }],
        currentValue: "orchestrator",
      },
      {
        id: "variant",
        label: "Reasoning",
        type: "select" as const,
        options: [{ id: "high", label: "High" }],
      },
    ];
    expect(
      modelServiceAgentCapabilities("opencode", { optionDescriptors: descriptors })
        ?.optionDescriptors,
    ).toEqual(descriptors);
  });
  it("treats bound service models as an authoritative catalog, not user-added rows", () => {
    const models = modelServiceProviderModels(
      [
        { slug: "vendor/first", name: "First", capabilities: { contextWindow: 64000 } },
        "vendor/second",
      ],
      "vendor/second",
    );
    expect(models.map((model) => [model.slug, model.isCustom, model.isDefault])).toEqual([
      ["vendor/first", false, false],
      ["vendor/second", false, true],
    ]);
    expect(models[0]?.capabilities?.contextWindow).toBe(64000);
    expect(modelServiceProviderModels([])).toEqual([]);
    expect(modelServiceProviderModels(["first"], "missing")[0]?.isDefault).toBe(true);
  });

  it.each(["codex", "claudeAgent"])(
    "preserves declared service tiers beside reasoning for %s",
    (driver) => {
      const tiers = {
        id: "serviceTier",
        label: "Service Tier",
        type: "select" as const,
        currentValue: "default",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast" },
        ],
      };
      const fast = { id: "fastMode", label: "Fast Mode", type: "boolean" as const };
      expect(
        modelServiceAgentCapabilities(driver, {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [{ id: "ultra", label: "Ultra" }],
            },
            tiers,
            fast,
          ],
        })?.optionDescriptors,
      ).toEqual([
        {
          id: driver === "codex" ? "reasoningEffort" : "effort",
          label: "Reasoning",
          type: "select",
          options: [{ id: "ultra", label: "Ultra" }],
        },
        tiers,
        ...(driver === "claudeAgent"
          ? [fast, { id: "ultracode", label: "Ultracode", type: "boolean" }]
          : []),
      ]);
      expect(
        modelServiceAgentCapabilities(driver, { optionDescriptors: [tiers] })?.optionDescriptors,
      ).toEqual([
        tiers,
        ...(driver === "claudeAgent"
          ? [{ id: "ultracode", label: "Ultracode", type: "boolean" }]
          : []),
      ]);
    },
  );
  it("formats familiar model names without changing unknown IDs or custom display names", () => {
    expect(modelServiceDisplayName("gpt-5.2-codex")).toBe("GPT-5.2 Codex");
    expect(modelServiceDisplayName("gemini-2.5-pro")).toBe("Gemini 2.5 Pro");
    expect(modelServiceDisplayName("anthropic/claude-sonnet-4.5")).toBe("Claude Sonnet 4.5");
    expect(modelServiceDisplayName("deepseek-v3")).toBe("DeepSeek V3");
    expect(modelServiceDisplayName("Vendor/Exact")).toBe("Vendor/Exact");
    expect(
      boundModelServiceModels(
        { ...service, models: [{ id: "gpt-5", name: "My name", capabilities: null }] },
        { serviceId: id, modelIds: [] },
      )[0]?.name,
    ).toBe("My name");
  });
  it("updates and deletes connections independently while advancing their revisions", () => {
    const initial = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [id]: service, [other]: service },
    };
    const changed = applyServerSettingsPatch(initial, {
      modelServices: { [id]: { ...service, name: "Changed" } },
    });
    expect(changed.modelServices[id]).toMatchObject({ name: "Changed", revision: 1 });
    expect(changed.modelServices[other]).toBe(service);
    const removed = applyServerSettingsPatch(changed, { modelServices: { [id]: null } });
    expect(removed.modelServices[id]).toBeUndefined();
    expect(removed.modelServices[other]).toBe(service);
  });

  it("filters explicit incompatibilities while retaining models with unknown capabilities", () => {
    expect(
      boundModelServiceModels(service, { serviceId: id, modelIds: [] }).map((model) => model.id),
    ).toEqual(["Vendor/Exact"]);
    expect(boundModelServiceModels(service, { serviceId: id, modelIds: ["different"] })).toEqual(
      [],
    );
    const multiProtocolService = decodeModelServiceConfig({
      name: "Multi",
      baseUrl: "https://api.test",
      protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
      models: [
        { id: "gpt-6.1-sol", protocols: ["openai-chat"], capabilities: null },
        { id: "gpt-empty", protocols: [], capabilities: null },
        { id: "gemini-only", protocols: ["gemini"], capabilities: null },
      ],
    });
    expect(
      boundModelServiceModels(multiProtocolService, { serviceId: id, modelIds: [] }).map(
        (model) => [model.id, modelServiceUpstreamProtocol(multiProtocolService, model)],
      ),
    ).toEqual([["gpt-6.1-sol", "openai-chat"]]);
  });

  it("promotes the allowed incoming protocol once and keeps family order for fallbacks", () => {
    const multi = decodeModelServiceConfig({
      name: "Multi",
      baseUrl: "https://api.test",
      protocols: ["openai-chat", "openai-responses", "anthropic-messages", "gemini"],
    });
    const model = {
      id: "deepseek-v4.1-flash",
      capabilities: null,
      protocols: ["openai-chat", "openai-responses", "anthropic-messages", "openai-responses"],
    } as const;
    expect(modelServiceCandidateProtocols(multi, model, "openai-responses")).toEqual([
      "openai-responses",
      "anthropic-messages",
      "openai-chat",
    ]);
    expect(modelServiceCandidateProtocols(multi, model, "gemini")).toEqual([
      "anthropic-messages",
      "openai-chat",
      "openai-responses",
    ]);
    expect(modelServiceCandidateProtocols(service, model, "openai-responses")).toEqual([
      "openai-chat",
    ]);
  });

  it("routes every model of a single-protocol service through its configured protocol", () => {
    const responsesService = decodeModelServiceConfig({
      name: "Responses",
      baseUrl: "https://api.test",
      protocol: "openai-responses",
      models: [
        { id: "deepseek-v4.1-flash", protocols: [], capabilities: null },
        { id: "chat-declared", protocols: ["openai-chat"], capabilities: null },
        { id: "undeclared", capabilities: null },
      ],
    });
    expect(
      boundModelServiceModels(responsesService, { serviceId: id, modelIds: [] }).map((model) => [
        model.id,
        modelServiceCandidateProtocols(responsesService, model),
      ]),
    ).toEqual([
      ["deepseek-v4.1-flash", ["openai-responses"]],
      ["chat-declared", ["openai-responses"]],
      ["undeclared", ["openai-responses"]],
    ]);
    expect(
      modelServiceCandidateProtocols(responsesService, responsesService.models[0]!, "gemini"),
    ).toEqual(["openai-responses"]);
  });

  it("selects protocols per model when a driver service omits service protocols", () => {
    const pluginService = decodeModelServiceConfig({
      name: "Plugin",
      driver: { kind: "future-driver" },
      models: [
        { id: "gpt-6", protocols: ["openai-chat"], capabilities: null },
        { id: "gemini-only", protocols: ["gemini"], capabilities: null },
        { id: "undeclared", capabilities: null },
        { id: "none", protocols: [], capabilities: null },
      ],
    });
    expect(modelServiceProtocols(pluginService)).toEqual([
      "openai-responses",
      "openai-chat",
      "anthropic-messages",
      "gemini",
    ]);
    expect(
      pluginService.models.map((model) => [
        model.id,
        modelServiceCandidateProtocols(pluginService, model),
      ]),
    ).toEqual([
      ["gpt-6", ["openai-chat"]],
      ["gemini-only", ["gemini"]],
      ["undeclared", ["anthropic-messages", "openai-chat", "openai-responses", "gemini"]],
      ["none", []],
    ]);
    expect(
      boundModelServiceModels(pluginService, { serviceId: id, modelIds: [] }).map(
        (model) => model.id,
      ),
    ).toEqual(["gpt-6", "gemini-only", "undeclared"]);
    expect(modelServiceSplitPlan({ [id]: pluginService }, id)).toEqual([]);
  });

  it("maps reported reasoning controls and adds Codex Ultra when max is supported", () => {
    const capabilities = {
      contextWindow: 64000,
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          options: ["none", "high", "max", "unknown"].map((value) => ({ id: value, label: value })),
        },
      ],
    };
    expect(
      modelServiceAgentCapabilities("codex", capabilities)?.optionDescriptors?.[0],
    ).toMatchObject({
      id: "reasoningEffort",
      options: [{ id: "none" }, { id: "high" }, { id: "max" }, { id: "ultra" }, { id: "unknown" }],
    });
    expect(
      modelServiceAgentCapabilities("claudeAgent", capabilities)?.optionDescriptors?.[0],
    ).toMatchObject({ id: "effort", options: capabilities.optionDescriptors[0]!.options });
    expect(modelServiceAgentCapabilities("pi", capabilities)?.optionDescriptors?.[0]).toMatchObject(
      { id: "thinking", options: [{ id: "off" }, { id: "high" }, { id: "max" }] },
    );
    expect(modelServiceAgentCapabilities("codex", null)).toBeUndefined();
    expect(modelServiceAgentCapabilities("pi", { contextWindow: 64000 })).toEqual({
      contextWindow: 64000,
    });
  });

  it("preserves reported Codex Ultra metadata without adding duplicates", () => {
    const options = [
      { id: "max", label: "Maximum", description: "Maximum effort" },
      { id: "ultra", label: "Ultra", isDefault: true },
      { id: "vendor-effort", label: "Vendor effort" },
    ];
    expect(
      modelServiceAgentCapabilities("codex", {
        optionDescriptors: [{ id: "effort", label: "Effort", type: "select", options }],
      })?.optionDescriptors,
    ).toEqual([{ id: "reasoningEffort", label: "Reasoning", type: "select", options }]);
    expect(
      modelServiceAgentCapabilities("codex", {
        optionDescriptors: [
          { id: "reasoningEffort", label: "Reasoning", type: "select", options: [] },
        ],
      })?.optionDescriptors,
    ).toEqual([]);
  });

  it("exposes an independent Claude Ultracode toggle without replacing declared ultra or xhigh effort", () => {
    const capabilities = {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          currentValue: "ultra",
          options: [
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra High" },
            { id: "max", label: "Maximum" },
            { id: "ultra", label: "Old Ultra", isDefault: true },
          ],
        },
      ],
    };
    const mapped = modelServiceAgentCapabilities("claudeAgent", capabilities);
    expect(mapped?.optionDescriptors?.[0]).toMatchObject({
      id: "effort",
      currentValue: "ultra",
      options: capabilities.optionDescriptors[0]!.options,
    });
    expect(mapped?.optionDescriptors?.[1]).toEqual({
      id: "ultracode",
      label: "Ultracode",
      type: "boolean",
    });
    expect(modelServiceAgentCapabilities("claudeAgent", mapped!)?.optionDescriptors).toEqual(
      mapped?.optionDescriptors,
    );
    expect(capabilities.optionDescriptors[0]?.currentValue).toBe("ultra");
    expect(capabilities.optionDescriptors[0]?.options.at(-1)?.id).toBe("ultra");
  });

  it("preserves Claude service reasoning choices, defaults and current values", () => {
    const options = [
      { id: "max", label: "Maximum", description: "Maximum effort" },
      { id: "ultra", label: "Ultra", isDefault: true },
      { id: "vendor-effort", label: "Vendor effort" },
    ];
    expect(
      modelServiceAgentCapabilities("claudeAgent", {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            currentValue: "ultra",
            options,
          },
        ],
      })?.optionDescriptors,
    ).toEqual([
      { id: "effort", label: "Reasoning", type: "select", currentValue: "ultra", options },
      { id: "ultracode", label: "Ultracode", type: "boolean" },
    ]);
    expect(
      modelServiceAgentCapabilities("claudeAgent", { optionDescriptors: [] })?.optionDescriptors,
    ).toEqual([{ id: "ultracode", label: "Ultracode", type: "boolean" }]);
  });

  it.each([
    null,
    {},
    { contextWindow: 64000 },
    { optionDescriptors: [] },
    {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          currentValue: "high",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High", isDefault: true },
          ],
        },
      ],
    },
  ])("exposes Claude workflows independently of reasoning support: %j", (capabilities) => {
    const mapped = modelServiceAgentCapabilities("claudeAgent", capabilities)!;
    expect(mapped.optionDescriptors).toContainEqual({
      id: "ultracode",
      label: "Ultracode",
      type: "boolean",
    });
    const effort = mapped.optionDescriptors?.find((descriptor) => descriptor.id === "effort");
    if (effort?.type === "select")
      expect(effort.options.map((option) => option.id)).toEqual(["low", "high"]);
    expect(modelServiceAgentCapabilities("claudeAgent", mapped)).toEqual(mapped);
    for (const driver of ["pi", "codex", "opencode"])
      expect(
        modelServiceAgentCapabilities(driver, capabilities)?.optionDescriptors?.some(
          (descriptor) => descriptor.id === "ultracode",
        ),
      ).not.toBe(true);
  });

  it("applies defaultReasoning to supported agent reasoning descriptors and preserves it across multi-source promotion", () => {
    const capabilities = {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          currentValue: "medium",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
            { id: "max", label: "Max" },
          ],
        },
      ],
    };
    const omoCaps = modelServiceAgentCapabilities("omo", capabilities, "high");
    expect(omoCaps?.optionDescriptors?.[0]).toEqual({
      id: "thinking",
      label: "Reasoning",
      type: "select",
      currentValue: "high",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "max", label: "Max" },
      ],
    });
    const codexUltra = modelServiceAgentCapabilities("codex", capabilities, "ultra");
    expect(codexUltra?.optionDescriptors?.[0]).toMatchObject({
      id: "reasoningEffort",
      currentValue: "ultra",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "max", label: "Max" },
        { id: "ultra", isDefault: true },
      ],
    });
    expect(
      modelServiceAgentCapabilities("omo", capabilities, "unsupported")?.optionDescriptors?.[0],
    ).toMatchObject({
      currentValue: "medium",
      options: [{ id: "medium", isDefault: true }, { id: "high" }, { id: "max" }],
    });

    const promoted = multiSourceModelServiceBinding(
      {
        serviceId: id,
        modelIds: [],
        defaultModel: "Vendor/Exact",
        defaultReasoning: "high",
      },
      { [id]: service },
    );
    expect(promoted.defaultReasoning).toBe("high");
    expect(modelServiceEffectiveDefaultTarget({ [id]: service }, promoted)?.id).toBe(
      promoted.legacyAliases?.[0]?.id,
    );
    expect(modelServiceReasoningDescriptor("omo", capabilities)?.id).toBe("thinking");
  });

  it("builds readable ids from bounded slugs and ref digests", () => {
    const digest = (serviceId: string, modelId: string) =>
      Hex.encode(
        sha256(new TextEncoder().encode(JSON.stringify([serviceId, modelId]))).subarray(0, 5),
      ).toLowerCase();
    const cases = [
      ["Vendor/Exact", "Vendor-Exact"],
      ["Vendor/Exact/ID", "Vendor-Exact-ID"],
      ["  a::b,,c@@d/e ", "a-b-c-d-e"],
      ["..foo..bar--", "foo..bar"],
      ["///", "model"],
      ["...---", "model"],
    ] as const;
    for (const [modelId, slug] of cases) {
      expect(modelServiceReadableId("shared", modelId)).toBe(
        `${slug}~${digest("shared", modelId)}`,
      );
    }
    expect(modelServiceReadableId("shared", "Vendor/Exact")).toMatch(/^Vendor-Exact~[0-9a-f]{10}$/);
    expect(modelServiceReadableId("shared", "A".repeat(80)).split("~")[0]).toHaveLength(64);
    expect(modelServiceReadableId("shared", "Vendor/Exact")).not.toMatch(/[:@/, \s]/);
  });

  it("distinguishes colliding slugs, long ids and equal uuid prefixes", () => {
    const slash = modelServiceReadableId("shared", "vendor/model");
    const dash = modelServiceReadableId("shared", "vendor-model");
    expect(slash.split("~")[0]).toBe("vendor-model");
    expect(dash.split("~")[0]).toBe("vendor-model");
    expect(slash).not.toBe(dash);
    const longBase = "a".repeat(70);
    const longA = modelServiceReadableId("shared", `${longBase}x`);
    const longB = modelServiceReadableId("shared", `${longBase}y`);
    expect(longA.split("~")[0]).toHaveLength(64);
    expect(longB.split("~")[0]).toBe(longA.split("~")[0]);
    expect(longA).not.toBe(longB);
    const serviceUuidA = ModelServiceId.make("service_ABCDEF12-3456-7890-ABCD-EF1234567890");
    const serviceUuidB = ModelServiceId.make("service_abcdef12-0000-4000-8000-000000000000");
    const uuidA = modelServiceReadableId(serviceUuidA, "gpt-model");
    const uuidB = modelServiceReadableId(serviceUuidB, "gpt-model");
    expect(uuidA).toMatch(/^gpt-model~[0-9a-f]{10}$/);
    expect(uuidB).toMatch(/^gpt-model~[0-9a-f]{10}$/);
    expect(uuidA).not.toBe(uuidB);
    expect(uuidA).toBe(modelServiceReadableId(serviceUuidA, "gpt-model"));
  });

  it("moves generated ids to a full digest or old hash when an alias collides", () => {
    const collisionServiceId = ModelServiceId.make("collision");
    const readme = (models: ReadonlyArray<string>) =>
      decodeModelServiceConfig({
        name: "Collision",
        baseUrl: "https://collision.test/v1",
        protocol: "openai-chat",
        models: models.map((id) => ({ id })),
      });
    const collisionService = readme(["one", "two"]);
    const refOne = { serviceId: collisionServiceId, modelId: "one" };
    const refTwo = { serviceId: collisionServiceId, modelId: "two" };
    const generatedTwo = modelServiceReadableId(collisionServiceId, "two");
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: collisionServiceId, modelIds: [] }],
      legacyAliases: [{ id: generatedTwo, model: refOne }],
    };
    const targets = modelServiceTargets({ [collisionServiceId]: collisionService }, binding);
    expect(targets.map((target) => target.id)).toEqual([
      generatedTwo,
      expect.stringMatching(/^two~[0-9a-f]{64}$/),
    ]);
    expect(new Set(targets.map((target) => target.id.toLowerCase())).size).toBe(2);
    const fullTwo = targets[1]!.id;
    expect(resolveModelServiceTarget(targets, generatedTwo)?.ref).toEqual(refOne);
    expect(resolveModelServiceTarget(targets, fullTwo)?.ref).toEqual(refTwo);
    const derivedOne = targets[0]!.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
    const derivedTwo = targets[1]!.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
    expect(resolveModelServiceTarget(targets, derivedOne)?.ref).toEqual(refOne);
    expect(resolveModelServiceTarget(targets, derivedTwo)?.ref).toEqual(refTwo);
    expect(modelServiceRuntimeId(binding, refOne)).toBe(generatedTwo);
    expect(modelServiceRuntimeId(binding, refTwo)).toBe(fullTwo);

    const upperBinding: ModelServiceBinding = {
      ...binding,
      legacyAliases: [{ id: generatedTwo.toUpperCase(), model: refOne }],
    };
    const upperTargets = modelServiceTargets(
      { [collisionServiceId]: collisionService },
      upperBinding,
    );
    expect(upperTargets.map((target) => target.id)).toEqual([
      generatedTwo.toUpperCase(),
      expect.stringMatching(/^two~[0-9a-f]{64}$/),
    ]);
    expect(new Set(upperTargets.map((target) => target.id.toLowerCase())).size).toBe(2);

    const threeService = readme(["alpha", "beta", "gamma"]);
    const refAlpha = { serviceId: collisionServiceId, modelId: "alpha" };
    const refBeta = { serviceId: collisionServiceId, modelId: "beta" };
    const refGamma = { serviceId: collisionServiceId, modelId: "gamma" };
    const shortBeta = modelServiceReadableId(collisionServiceId, "beta");
    const fullBeta = `beta~${Hex.encode(
      sha256(new TextEncoder().encode(JSON.stringify([collisionServiceId, "beta"]))),
    ).toLowerCase()}`;
    const oldBeta = `cox-ms-${Hex.encode(
      sha256(new TextEncoder().encode(JSON.stringify([collisionServiceId, "beta"]))).subarray(
        0,
        24,
      ),
    )}`;
    const fullBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: collisionServiceId, modelIds: [] }],
      legacyAliases: [
        { id: shortBeta, model: refAlpha },
        { id: fullBeta, model: refGamma },
      ],
    };
    const fullTargets = modelServiceTargets({ [collisionServiceId]: threeService }, fullBinding);
    const betaTarget = fullTargets.find((target) => target.ref.modelId === "beta")!;
    expect(betaTarget.id).toBe(oldBeta);
    expect(resolveModelServiceTarget(fullTargets, oldBeta)?.ref).toEqual(refBeta);
    expect(modelServiceRuntimeId(fullBinding, refBeta)).toBe(oldBeta);
  });

  it("leaves an ambiguous legacy id unresolved", () => {
    const ambiguousServiceId = ModelServiceId.make("ambiguous");
    const ambiguousService = decodeModelServiceConfig({
      name: "Ambiguous",
      baseUrl: "https://ambiguous.test/v1",
      protocol: "openai-chat",
      models: [{ id: "one" }, { id: "two" }],
    });
    const refOne = { serviceId: ambiguousServiceId, modelId: "one" };
    const refTwo = { serviceId: ambiguousServiceId, modelId: "two" };
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: ambiguousServiceId, modelIds: [] }],
      legacyAliases: [
        { id: "cox-ms-ambiguous", model: refOne },
        { id: "cox-ms-ambiguous", model: refTwo },
      ],
    };
    const targets = modelServiceTargets({ [ambiguousServiceId]: ambiguousService }, binding);
    expect(targets).toHaveLength(2);
    expect(resolveModelServiceTarget(targets, "cox-ms-ambiguous")).toBeUndefined();
    expect(resolveModelServiceTarget(targets, targets[0]!.id)?.ref).toEqual(refOne);
    expect(resolveModelServiceTarget(targets, targets[1]!.id)?.ref).toEqual(refTwo);
  });

  it("recognizes generated ids by shape independently of bound sources", () => {
    const legacyHash = `cox-ms-${"a".repeat(48)}`;
    const generated = modelServiceReadableId(id, "Vendor/Exact");
    for (const [driver, slug] of [
      ["codex", legacyHash],
      ["omp", `cox/${legacyHash}:high`],
      ["codex", generated],
      ["omo", `cox/${generated}`],
      ["pi", generated],
    ] as const)
      expect(isModelServiceSelection(undefined, driver, slug)).toBe(true);
    expect(isModelServiceSelection(undefined, "codex", "gpt-5")).toBe(false);
    expect(isModelServiceSelection(undefined, "codex", "cox-ms-not-a-hash")).toBe(false);
    expect(isModelServiceSelection(undefined, "codex", "model~short")).toBe(false);
  });

  it("keeps readable legacy aliases canonical and treats hash aliases as historical", () => {
    const ref = { serviceId: id, modelId: "Vendor/Exact" };
    const legacyHash = `cox-ms-${Hex.encode(
      sha256(new TextEncoder().encode(JSON.stringify([ref.serviceId, ref.modelId]))).subarray(
        0,
        24,
      ),
    )}`;
    const readableBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: id, modelIds: [] }],
      legacyAliases: [{ id: "Vendor/Exact", model: ref }],
    };
    const readableTargets = modelServiceTargets({ [id]: service }, readableBinding);
    expect(readableTargets[0]?.id).toBe("Vendor/Exact");
    expect(readableTargets[0]?.legacyIds).not.toContain("Vendor/Exact");
    expect(modelServiceRuntimeId(readableBinding, ref)).toBe("Vendor/Exact");

    const hashedBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: id, modelIds: [] }],
      legacyAliases: [{ id: legacyHash, model: ref }],
    };
    const hashedTargets = modelServiceTargets({ [id]: service }, hashedBinding);
    const expectedId = modelServiceReadableId(id, "Vendor/Exact");
    expect(hashedTargets[0]?.id).toBe(expectedId);
    expect(hashedTargets[0]?.legacyIds).toContain(legacyHash);
    expect(modelServiceRuntimeId(hashedBinding, ref)).toBe(expectedId);
    expect(resolveModelServiceTarget(hashedTargets, legacyHash)?.id).toBe(expectedId);
    expect(resolveModelServiceTarget(hashedTargets, expectedId)?.id).toBe(expectedId);
  });

  it("resolves derived hashes and split aliases only within the binding", () => {
    const ref = { serviceId: id, modelId: "Vendor/Exact" };
    const otherRef = { serviceId: other, modelId: "Vendor/Exact" };
    const derivedHash = `cox-ms-${Hex.encode(
      sha256(new TextEncoder().encode(JSON.stringify([ref.serviceId, ref.modelId]))).subarray(
        0,
        24,
      ),
    )}`;
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: id, modelIds: [] }],
    };
    const targets = modelServiceTargets({ [id]: service }, binding);
    expect(targets[0]?.id).toBe(modelServiceReadableId(id, "Vendor/Exact"));
    expect(targets[0]?.legacyIds).toContain(derivedHash);
    expect(resolveModelServiceTarget(targets, derivedHash)?.ref).toEqual(ref);
    expect(resolveModelServiceTarget(targets, "unknown")).toBeUndefined();
    expect(canonicalModelServiceRuntimeId({ [id]: service }, binding, derivedHash)).toBe(
      modelServiceReadableId(id, "Vendor/Exact"),
    );

    const splitHash = "cox-ms-split-original";
    const splitBinding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: other, modelIds: [] }],
      legacyAliases: [
        { id: "older-readable", model: otherRef },
        { id: splitHash, model: otherRef },
      ],
    };
    const splitTargets = modelServiceTargets({ [other]: service }, splitBinding);
    expect(splitTargets[0]?.id).toBe("older-readable");
    expect(splitTargets[0]?.ref).toEqual(otherRef);
    expect(resolveModelServiceTarget(splitTargets, splitHash)?.ref).toEqual(otherRef);
    expect(canonicalModelServiceRuntimeId({ [other]: service }, splitBinding, splitHash)).toBe(
      "older-readable",
    );
    expect(resolveModelServiceTarget(splitTargets, "unknown")).toBeUndefined();
    expect(canonicalModelServiceRuntimeId({ [id]: service }, binding, "unknown")).toBeUndefined();
  });

  it("normalizes legacy selections to canonical slugs while preserving options and OMP suffixes", () => {
    const ref = { serviceId: id, modelId: "Vendor/Exact" };
    const legacyHash = "cox-ms-historical";
    const ompId = ProviderInstanceId.make("omp-instance");
    const omoId = ProviderInstanceId.make("omo-instance");
    const canonicalId = modelServiceReadableId(id, "Vendor/Exact");
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: id, modelIds: [] }],
      legacyAliases: [{ id: legacyHash, model: ref }],
    };
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelServices: { [id]: service },
      providerInstances: {
        [ompId]: { driver: ProviderDriverKind.make("omp"), modelService: binding },
        [omoId]: { driver: ProviderDriverKind.make("omo"), modelService: binding },
      },
    };
    const ompSelection: ModelSelection = {
      instanceId: ompId,
      model: `cox/${legacyHash}:high`,
      options: [{ id: "thinking", value: "high" }],
    };
    const normalized = normalizeModelServiceSelection(settings, ompSelection);
    expect(normalized).toEqual({
      instanceId: ompId,
      model: `cox/${canonicalId}:high`,
      options: ompSelection.options,
    });
    expect(normalized.options).toBe(ompSelection.options);
    expect(normalizeModelServiceSelection(settings, normalized)).toBe(normalized);
    expect(
      normalizeModelServiceSelection(settings, {
        instanceId: omoId,
        model: `cox/${legacyHash}`,
        options: [{ id: "thinking", value: "low" }],
      }),
    ).toMatchObject({ model: `cox/${canonicalId}` });
    const canonicalOmp: ModelSelection = {
      instanceId: ompId,
      model: `cox/${canonicalId}:high`,
    };
    expect(normalizeModelServiceSelection(settings, canonicalOmp)).toBe(canonicalOmp);
    const unresolved: ModelSelection = {
      instanceId: ompId,
      model: "cox/unknown",
      options: [{ id: "thinking", value: "low" }],
    };
    expect(normalizeModelServiceSelection(settings, unresolved)).toBe(unresolved);
    const unresolvedGenerated: ModelSelection = {
      instanceId: ompId,
      model: `cox/vendor-model~${"b".repeat(10)}:high`,
      options: [{ id: "thinking", value: "low" }],
    };
    expect(normalizeModelServiceSelection(settings, unresolvedGenerated)).toBe(unresolvedGenerated);
    expect(modelServiceQualifiedId(ref)).toBe(canonicalId);
  });
});
