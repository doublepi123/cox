import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import {
  applyPreferredCodexDefaultModel,
  codexSupportedRuntimeModes,
  mapCodexModelCapabilities,
  parseCodexModelListResponse,
  shouldRefreshCodexProviderOnInterval,
} from "./CodexProvider.ts";

it.each(["gpt-test", "qwen-model", "vendor/exact"])(
  "adds native Codex Ultra when %s supports max",
  (model) => {
    const capabilities = mapCodexModelCapabilities({
      id: model,
      model,
      displayName: model,
      description: "Test",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "max",
      supportedReasoningEfforts: [
        { reasoningEffort: "high", description: "High" },
        { reasoningEffort: "max", description: "Maximum" },
      ],
    });
    assert.deepEqual(capabilities.optionDescriptors?.[0], {
      id: "reasoningEffort",
      label: "Reasoning",
      currentValue: "max",
      type: "select",
      options: [
        { id: "high", label: "High" },
        { id: "max", label: "Max", isDefault: true },
        { id: "ultra", label: "Ultra", description: "Enable Codex Ultra mode" },
      ],
    });
  },
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("preserves Codex model display names verbatim", () => {
  const models = parseCodexModelListResponse({
    data: [
      {
        defaultReasoningEffort: "medium",
        description: "Test model",
        displayName: "custom-model",
        hidden: false,
        id: "custom-model",
        isDefault: false,
        model: "custom-model",
        supportedReasoningEfforts: [],
      },
    ],
  });

  assert.strictEqual(models[0]?.name, "custom-model");
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("ranks qualified Codex models while preserving their wire ids", () => {
  const models = applyPreferredCodexDefaultModel([
    {
      slug: "openai.gpt-5.6-luna",
      name: "Luna",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
    { slug: "openai.gpt-5.6-sol", name: "Sol", isCustom: false, capabilities: null },
  ]);
  assert.deepStrictEqual(
    models.filter((model) => model.isDefault).map((model) => model.slug),
    ["openai.gpt-5.6-sol"],
  );
});

it("ignores custom models that shadow a preferred slug", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-sol", name: "gpt-5.6-sol", isCustom: true, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});

it("offers only the modes whose sandbox Codex's managed requirements allow", () => {
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({
      requirements: { allowedSandboxModes: ["read-only", "workspace-write"] },
    }),
    ["approval-required", "auto-accept-edits", "auto"],
  );
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({ requirements: { allowedSandboxModes: ["workspace-write"] } }),
    ["auto-accept-edits", "auto"],
  );
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: null }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: {} }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes(undefined), undefined);
});

it("rechecks Codex on the interval only while it is unhealthy or its usage probe failed", () => {
  const provider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    version: "0.177.3",
    models: [],
    slashCommands: [],
    skills: [],
  } as const satisfies ServerProvider;
  assert.isFalse(shouldRefreshCodexProviderOnInterval(provider));
  assert.isFalse(
    shouldRefreshCodexProviderOnInterval({
      ...provider,
      status: "error",
      auth: { status: "unauthenticated" },
    }),
  );
  assert.isTrue(shouldRefreshCodexProviderOnInterval({ ...provider, status: "warning" }));
  assert.isTrue(
    shouldRefreshCodexProviderOnInterval({
      ...provider,
      usageLimits: {
        checkedAt: provider.checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    }),
  );
});
