import { DEFAULT_SERVER_SETTINGS, ModelServiceConfig, ModelServiceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { applyServerSettingsPatch } from "./serverSettings.ts";
import {
  boundModelServiceModels,
  modelServiceAgentCapabilities,
  modelServiceCandidateProtocols,
  modelServiceDisplayName,
  modelServiceEffectiveDefaultTarget,
  modelServiceProviderModels,
  modelServiceModelSlug,
  modelServiceReasoningDescriptor,
  modelServiceUpstreamProtocol,
  multiSourceModelServiceBinding,
} from "./modelServices.ts";

const id = ModelServiceId.make("shared");
const other = ModelServiceId.make("other");
const decodeModelServiceConfig = Schema.decodeSync(ModelServiceConfig);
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
});
