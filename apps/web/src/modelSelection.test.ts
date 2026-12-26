import {
  ANTIGRAVITY_DEFAULT_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ModelServiceId,
  ModelServiceConfig,
  type ModelServiceBinding,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import { createModelSelection } from "@t3tools/shared/model";
import {
  modelServiceAgentCapabilities,
  modelServiceQualifiedId,
  modelServiceReadableId,
} from "@t3tools/shared/modelServices";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import { deriveEffectiveComposerModelState } from "./composerDraftStore";
import { getComposerProviderState } from "./components/chat/composerProviderState";
import { resolveComposerProviderSelection } from "./components/ChatView.logic";
import {
  deriveProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
} from "./providerInstances";
import {
  getAppModelOptionsForInstance,
  resolveAppModelSelectionForInstance,
  resolveAppModelSelectionState,
  resolveEffectiveDefaultModelSelection,
} from "./modelSelection";

const decodeModelService = Schema.decodeSync(ModelServiceConfig);

function provider(input: {
  provider?: ProviderDriverKind;
  instanceId: string;
  models?: ReadonlyArray<string>;
  supportsTextGeneration?: boolean;
}): ServerProvider {
  const driver =
    input.provider ??
    (input.instanceId.startsWith("claude_")
      ? ProviderDriverKind.make("claudeAgent")
      : ProviderDriverKind.make("codex"));
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver,
    ...(input.supportsTextGeneration === undefined
      ? {}
      : { supportsTextGeneration: input.supportsTextGeneration }),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: (input.models ?? []).map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

function settingsWithProviderInstances(): UnifiedSettings {
  return {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [ProviderInstanceId.make("claudeAgent")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        config: { customModels: [] },
      },
      [ProviderInstanceId.make("claude_openrouter")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        config: { customModels: ["openai/gpt-5.5"] },
      },
    },
  };
}

describe("instance-scoped model selection", () => {
  it("keeps logical models in picker order without source labels, including missing selections", () => {
    const instanceId = ProviderInstanceId.make("codex-logical");
    const first = ModelServiceId.make("first");
    const second = ModelServiceId.make("second");
    const service = (name: string, ids: string[]) =>
      decodeModelService({
        name,
        baseUrl: `https://${name}.test/v1`,
        protocol: "openai-responses",
        models: ids.map((id) => ({ id, name: id })),
      });
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      modelServices: {
        [first]: service("one", ["shared", "absent"]),
        [second]: service("two", ["shared", "other"]),
      },
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: {
            routingMode: "model",
            modelIds: [],
            sources: [
              { serviceId: first, modelIds: [] },
              { serviceId: second, modelIds: [] },
            ],
          },
        },
      },
    };
    const snapshot = provider({ instanceId, models: ["other", "shared"] });
    const entry = deriveProviderInstanceEntries([snapshot])[0]!;
    const options = getAppModelOptionsForInstance(settings, entry, "absent");
    expect(options.map((option) => option.slug)).toEqual(["other", "shared", "absent"]);
    expect(options.every((option) => option.subProvider === undefined)).toBe(true);
    expect(options.at(-1)?.isUnavailable).toBe(true);
  });

  it("distinguishes identical model and connection names while retaining the exact selected route", () => {
    const instanceId = ProviderInstanceId.make("codex-service");
    const primary = ModelServiceId.make("primary");
    const secondary = ModelServiceId.make("secondary");
    const modelId = "gpt-fixture";
    const primaryModel = modelServiceQualifiedId({ serviceId: primary, modelId });
    const secondaryModel = modelServiceQualifiedId({ serviceId: secondary, modelId });
    const driver = ProviderDriverKind.make("codex");
    const primaryService = decodeModelService({
      name: "Gateway",
      baseUrl: "https://first.test/v1",
      protocol: "openai-responses",
      models: [{ id: modelId, name: "GPT Fixture" }],
    });
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      modelServices: {
        [primary]: primaryService,
        [secondary]: { ...primaryService, baseUrl: "https://second.test/v1" },
      },
      providerInstances: {
        [instanceId]: {
          driver,
          modelService: {
            modelIds: [],
            sources: [
              { serviceId: primary, modelIds: [] },
              { serviceId: secondary, modelIds: [] },
            ],
          },
        },
      },
    };
    const snapshot: ServerProvider = {
      ...provider({ instanceId, models: [primaryModel, secondaryModel] }),
      modelCatalogSource: "model-service",
    };
    const entry = deriveProviderInstanceEntries([snapshot])[0]!;
    expect(getAppModelOptionsForInstance(settings, entry, secondaryModel)).toEqual([
      expect.objectContaining({
        slug: primaryModel,
        name: "GPT Fixture",
        subProvider: "Gateway · first.test",
      }),
      expect.objectContaining({
        slug: secondaryModel,
        name: "GPT Fixture",
        subProvider: "Gateway · second.test",
      }),
    ]);
    expect(
      resolveAppModelSelectionForInstance(instanceId, settings, [snapshot], secondaryModel),
    ).toBe(secondaryModel);
  });

  it("names an OMO profile's target without repeating its model service", () => {
    const instanceId = ProviderInstanceId.make("omo");
    const responses = ModelServiceId.make("responses");
    const anthropic = ModelServiceId.make("anthropic");
    const opus = `cox/${modelServiceQualifiedId({ serviceId: anthropic, modelId: "claude-opus-5-5" })}`;
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      modelServices: {
        [responses]: decodeModelService({
          name: "Responses",
          baseUrl: "https://responses.test/v1",
          protocol: "openai-responses",
          models: [{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" }],
        }),
        [anthropic]: decodeModelService({
          name: "Anthropic",
          baseUrl: "https://anthropic.test",
          protocol: "anthropic-messages",
          models: [{ id: "claude-opus-5-5", name: "Claude Opus 5.5" }],
        }),
      },
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: {
            modelIds: [],
            sources: [
              { serviceId: responses, modelIds: [] },
              { serviceId: anthropic, modelIds: [] },
            ],
          },
        },
      },
    };
    const snapshot: ServerProvider = {
      ...provider({ instanceId, provider: ProviderDriverKind.make("omo"), models: [opus] }),
      modelCatalogSource: "model-service",
    };
    const entry = deriveProviderInstanceEntries([
      {
        ...snapshot,
        models: [
          {
            slug: "default",
            name: "Daily · Normal → Claude Opus 5.5 · Anthropic",
            isCustom: false,
            capabilities: {},
          },
          {
            slug: opus,
            name: "Claude Opus 5.5 · Anthropic",
            isCustom: false,
            capabilities: {},
          },
        ],
      },
    ])[0]!;
    const options = getAppModelOptionsForInstance(settings, entry);
    expect(options.find((option) => option.slug === "default")?.name).toBe(
      "Daily · Normal → Claude Opus 5.5",
    );
    expect(options.find((option) => option.slug === opus)).toMatchObject({
      name: "Claude Opus 5.5",
      shortName: "Opus 5.5",
      subProvider: "Anthropic",
    });
  });

  it.each([false, true])(
    "keeps service-bound custom snapshot rows visible before and after source refresh (%s)",
    (refreshed) => {
      const instanceId = ProviderInstanceId.make("codex-service");
      const snapshot: ServerProvider = {
        ...provider({ instanceId }),
        ...(refreshed ? { modelCatalogSource: "model-service" as const } : {}),
        models: ["gpt-6.1-sol", "vendor/second"].map((slug) => ({
          slug,
          name: slug,
          isCustom: !refreshed,
          capabilities: null,
        })),
      };
      const settings: UnifiedSettings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            modelService: { serviceId: ModelServiceId.make("service"), modelIds: [] },
            config: { customModels: ["stale-independent-model"] },
          },
        },
        providerModelPreferences: {
          [instanceId]: { hiddenModels: ["vendor/second"], modelOrder: [] },
        },
      };
      const options = getAppModelOptionsForInstance(
        settings,
        deriveProviderInstanceEntries([snapshot])[0]!,
      );
      expect(options.map((model) => model.slug)).toEqual(["gpt-6.1-sol"]);
      expect(options[0]?.isCustom).toBe(false);
    },
  );
  it("keeps custom models on the provider instance that declared them", () => {
    const providers = [
      provider({
        instanceId: "claudeAgent",
        models: ["claude-sonnet-4-6"],
      }),
      provider({
        instanceId: "claude_openrouter",
        models: ["claude-sonnet-4-6"],
      }),
    ];
    const entries = deriveProviderInstanceEntries(providers);
    const stock = entries.find((entry) => entry.instanceId === "claudeAgent")!;
    const openrouter = entries.find((entry) => entry.instanceId === "claude_openrouter")!;

    expect(
      getAppModelOptionsForInstance(settingsWithProviderInstances(), stock).map(
        (option) => option.slug,
      ),
    ).not.toContain("openai/gpt-5.5");
    expect(
      getAppModelOptionsForInstance(settingsWithProviderInstances(), openrouter).map(
        (option) => option.slug,
      ),
    ).toContain("openai/gpt-5.5");
  });

  it("preserves a custom slug that collides with a provider alias", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claude_openrouter",
        models: ["claude-opus-4-8"],
      }),
    ];
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      providerInstances: {
        ...settingsWithProviderInstances().providerInstances,
        [ProviderInstanceId.make("claude_openrouter")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels: ["opus"] },
        },
      },
    };
    const openrouter = deriveProviderInstanceEntries(providers)[0]!;

    expect(
      getAppModelOptionsForInstance(settings, openrouter).map((option) => option.slug),
    ).toEqual(["claude-opus-4-8", "opus"]);
    expect(
      resolveAppModelSelectionForInstance(
        ProviderInstanceId.make("claude_openrouter"),
        settings,
        providers,
        "opus",
      ),
    ).toBe("opus");
  });

  it("offers and resolves every saved custom model, past the first 32", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claude_openrouter",
      }),
    ];
    const customModels = Array.from({ length: 40 }, (_, index) => `proxy/model-${index + 1}`);
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      providerInstances: {
        ...settingsWithProviderInstances().providerInstances,
        [ProviderInstanceId.make("claude_openrouter")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels },
        },
      },
    };
    const openrouter = deriveProviderInstanceEntries(providers)[0]!;

    expect(
      getAppModelOptionsForInstance(settings, openrouter).map((option) => option.slug),
    ).toEqual(customModels);
    expect(
      resolveAppModelSelectionForInstance(
        ProviderInstanceId.make("claude_openrouter"),
        settings,
        providers,
        "proxy/model-40",
      ),
    ).toBe("proxy/model-40");
  });

  it("drops server-reported custom rows that are no longer in settings", () => {
    const baseProvider = provider({
      instanceId: "claude_openrouter",
      models: ["claude-sonnet-4-6"],
    });
    const providers = [
      {
        ...baseProvider,
        models: [
          ...baseProvider.models,
          { slug: "removed/custom", name: "removed/custom", isCustom: true, capabilities: {} },
        ],
      },
    ];
    const openrouter = deriveProviderInstanceEntries(providers)[0]!;

    expect(
      getAppModelOptionsForInstance(settingsWithProviderInstances(), openrouter).map(
        (option) => option.slug,
      ),
    ).toEqual(["claude-sonnet-4-6", "openai/gpt-5.5"]);
  });

  it("falls back when the selected model is hidden", () => {
    const providers = [
      provider({
        instanceId: "claudeAgent",
        models: ["claude-opus-4-6", "claude-sonnet-4-6"],
      }),
    ];
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      providerModelPreferences: {
        [ProviderInstanceId.make("claudeAgent")]: {
          hiddenModels: ["claude-opus-4-6"],
          modelOrder: [],
        },
      },
    };

    expect(
      resolveAppModelSelectionForInstance(
        ProviderInstanceId.make("claudeAgent"),
        settings,
        providers,
        "claude-opus-4-6",
      ),
    ).toBe("claude-sonnet-4-6");
    expect(
      resolveAppModelSelectionForInstance(
        ProviderInstanceId.make("claudeAgent"),
        settings,
        providers,
        "claude-opus-4-6",
        { preserveUnavailableSelection: true },
      ),
    ).toBe("claude-sonnet-4-6");
  });

  it("falls back instead of resolving a custom slug against the wrong instance", () => {
    const providers = [
      provider({
        instanceId: "claudeAgent",
        models: ["claude-sonnet-4-6"],
      }),
      provider({
        instanceId: "claude_openrouter",
        models: ["claude-sonnet-4-6"],
      }),
    ];

    expect(
      resolveAppModelSelectionForInstance(
        ProviderInstanceId.make("claudeAgent"),
        settingsWithProviderInstances(),
        providers,
        "openai/gpt-5.5",
      ),
    ).toBe("claude-sonnet-4-6");
  });

  describe.each([
    {
      driverName: "opencode",
      availableModel: "opencode/big-pickle",
      missingModel: "opencode/kimi-k3",
    },
    {
      driverName: "antigravity",
      availableModel: "gemini-3.1-pro",
      missingModel: "gemini-3.1-pro-high",
    },
  ])("$driverName catalog gaps", ({ driverName, availableModel, missingModel }) => {
    it("preserves a selected model when a catalog refresh no longer contains it", () => {
      const providers = [
        provider({
          provider: ProviderDriverKind.make(driverName),
          instanceId: driverName,
          models: [availableModel],
        }),
      ];

      expect(
        resolveAppModelSelectionForInstance(
          ProviderInstanceId.make(driverName),
          settingsWithProviderInstances(),
          providers,
          missingModel,
          { preserveUnavailableSelection: true },
        ),
      ).toBe(missingModel);
      expect(
        resolveAppModelSelectionForInstance(
          ProviderInstanceId.make(driverName),
          settingsWithProviderInstances(),
          providers,
          missingModel,
        ),
      ).toBe(availableModel);
    });

    it("adds the selected missing model as an unavailable option", () => {
      const providers = [
        provider({
          provider: ProviderDriverKind.make(driverName),
          instanceId: driverName,
          models: [availableModel],
        }),
      ];
      const entry = deriveProviderInstanceEntries(providers)[0]!;

      expect(
        getAppModelOptionsForInstance(settingsWithProviderInstances(), entry, missingModel),
      ).toEqual([
        expect.objectContaining({ slug: availableModel }),
        expect.objectContaining({
          slug: missingModel,
          name: missingModel,
          isUnavailable: true,
        }),
      ]);
    });

    it("does not resurrect a hidden model when the raw catalog omits it", () => {
      const instanceId = ProviderInstanceId.make(driverName);
      const driver = ProviderDriverKind.make(driverName);
      const settings: UnifiedSettings = {
        ...settingsWithProviderInstances(),
        providerModelPreferences: {
          [instanceId]: {
            hiddenModels: [missingModel],
            modelOrder: [],
          },
        },
      };
      const providers = [provider({ provider: driver, instanceId, models: [] })];
      const entry = deriveProviderInstanceEntries(providers)[0]!;

      expect(getAppModelOptionsForInstance(settings, entry, missingModel)).toEqual([]);
      expect(
        resolveAppModelSelectionForInstance(instanceId, settings, providers, missingModel, {
          preserveUnavailableSelection: true,
        }),
      ).toBeNull();
    });
  });

  it("keeps a hidden model for a started thread and falls back in a new thread", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const driver = ProviderDriverKind.make("codex");
    const hiddenModel = "gpt-6.2-sol";
    const availableModel = "gpt-6-astra";
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      providerModelPreferences: {
        [instanceId]: { hiddenModels: [hiddenModel], modelOrder: [] },
      },
    };
    const providers = [
      provider({ provider: driver, instanceId, models: [hiddenModel, availableModel] }),
    ];
    const entry = deriveProviderInstanceEntries(providers)[0]!;
    expect(
      getAppModelOptionsForInstance(settings, entry, hiddenModel, {
        keepHiddenSelection: true,
      }).map((model) => model.slug),
    ).toContain(hiddenModel);

    const threadModelSelection = createModelSelection(instanceId, hiddenModel);
    const state = deriveEffectiveComposerModelState({
      draft: null,
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection,
      threadStarted: true,
      projectModelSelection: null,
      settings,
    });
    const draftState = deriveEffectiveComposerModelState({
      draft: null,
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection,
      threadStarted: false,
      projectModelSelection: null,
      settings,
    });

    expect(state.selectedModel).toBe(hiddenModel);
    expect(draftState.selectedModel).toBe(availableModel);
  });

  it("falls back from an explicit draft with a missing model on a static catalog", () => {
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const driver = ProviderDriverKind.make("claudeAgent");
    const providers = [provider({ provider: driver, instanceId, models: ["claude-opus-5-5"] })];
    const state = deriveEffectiveComposerModelState({
      draft: {
        activeProvider: instanceId,
        modelSelectionByProvider: {
          [instanceId]: createModelSelection(instanceId, "claude-missing", [
            { id: "effort", value: "max" },
          ]),
        },
      },
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection: null,
      projectModelSelection: null,
      settings: settingsWithProviderInstances(),
    });
    const dispatch = getComposerProviderState({
      provider: driver,
      model: state.selectedModel,
      models: providers[0]!.models,
      modelOptions: state.modelOptions?.[instanceId],
      planModeEnabled: false,
    });

    expect(state.selectedModel).toBe("claude-opus-5-5");
    expect(dispatch.modelOptionsForDispatch).toBeUndefined();
  });

  it("keeps a Codex thread's stored model when a catalog refresh omits it", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const driver = ProviderDriverKind.make("codex");
    const stored = createModelSelection(instanceId, "gpt-6.2-sol", [
      { id: "effort", value: "high" },
    ]);
    const codex = provider({ provider: driver, instanceId, models: ["gpt-6-astra"] });
    const providers = [
      { ...codex, models: codex.models.map((model) => ({ ...model, isDefault: true })) },
    ];
    const state = deriveEffectiveComposerModelState({
      draft: null,
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection: stored,
      projectModelSelection: null,
      settings: settingsWithProviderInstances(),
    });

    expect(state.selectedModel).toBe("gpt-6.2-sol");
  });

  it("preserves an explicit draft OpenCode selection while the catalog is empty", () => {
    const instanceId = ProviderInstanceId.make("opencode_work");
    const driver = ProviderDriverKind.make("opencode");
    const draftSelection = createModelSelection(instanceId, "openrouter/kimi-k3", [
      { id: "variant", value: "max" },
      { id: "agent", value: "build" },
    ]);
    const providers = [provider({ provider: driver, instanceId, models: [] })];
    const state = deriveEffectiveComposerModelState({
      draft: {
        activeProvider: instanceId,
        modelSelectionByProvider: { [instanceId]: draftSelection },
      },
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection: null,
      projectModelSelection: null,
      settings: settingsWithProviderInstances(),
    });

    expect(state.selectedModel).toBe("openrouter/kimi-k3");
    expect(state.modelOptions?.[instanceId]).toEqual(draftSelection.options);
  });

  it("preserves the Antigravity model in drafts and existing threads after sign-out", () => {
    const instanceId = ProviderInstanceId.make("antigravity_work");
    const driver = ProviderDriverKind.make("antigravity");
    const saved = createModelSelection(instanceId, "gemini-3.1-pro-high");
    const providers = [
      {
        ...provider({ provider: driver, instanceId, models: [] }),
        status: "error" as const,
        auth: { status: "unauthenticated" as const },
      },
    ];
    for (const draft of [
      null,
      { activeProvider: instanceId, modelSelectionByProvider: { [instanceId]: saved } },
    ]) {
      const state = deriveEffectiveComposerModelState({
        draft,
        providers,
        selectedProvider: driver,
        selectedInstanceId: instanceId,
        threadModelSelection: saved,
        projectModelSelection: null,
        settings: settingsWithProviderInstances(),
      });
      expect(state.selectedModel).toBe(saved.model);
    }
  });

  it("does not borrow a default model while a new Antigravity account has no catalog", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const instanceId = ProviderInstanceId.make("antigravity_work");
    const providers = [
      provider({ instanceId: "codex", models: ["gpt-5.6-sol"] }),
      provider({ provider: driver, instanceId: "antigravity", models: ["gemini-other-account"] }),
      provider({ provider: driver, instanceId, models: [] }),
    ];

    const otherAccountId = ProviderInstanceId.make("antigravity");
    for (const draft of [
      null,
      {
        activeProvider: instanceId,
        modelSelectionByProvider: {
          [otherAccountId]: createModelSelection(otherAccountId, "gemini-other-account"),
        },
      },
    ]) {
      const state = deriveEffectiveComposerModelState({
        draft,
        providers,
        selectedProvider: driver,
        selectedInstanceId: instanceId,
        threadModelSelection: null,
        projectModelSelection: createModelSelection(
          ProviderInstanceId.make("codex"),
          "gpt-5.6-sol",
        ),
        settings: settingsWithProviderInstances(),
      });
      expect(state.selectedModel).toBe("");
    }
  });

  it("offers only account catalog models for Antigravity despite custom model settings", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const customId = ProviderInstanceId.make("antigravity_work");
    const nativeModel = "gemini-3.1-pro";
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("antigravity")]: {
          driver,
          config: { customModels: ["api-only-model"] },
        },
        [customId]: { driver, config: { customModels: ["unknown-model"] } },
      },
    };
    const entries = deriveProviderInstanceEntries([
      provider({ provider: driver, instanceId: "antigravity", models: [nativeModel] }),
      provider({ provider: driver, instanceId: customId, models: [nativeModel] }),
    ]);

    for (const entry of entries) {
      expect(getAppModelOptionsForInstance(settings, entry).map((model) => model.slug)).toEqual([
        nativeModel,
      ]);
    }
  });

  it("resolves the Antigravity default marker without creating an unavailable model", () => {
    const instanceId = ProviderInstanceId.make("antigravity_work");
    const nativeModel = "gemini-3.1-pro";
    const base = provider({
      provider: ProviderDriverKind.make("antigravity"),
      instanceId,
      models: [nativeModel],
    });
    const liveProvider = {
      ...base,
      models: base.models.map((model) => ({
        ...model,
        isDefault: true,
        aliases: [ANTIGRAVITY_DEFAULT_MODEL],
      })),
    };
    const settings = settingsWithProviderInstances();

    expect(
      getAppModelOptionsForInstance(
        settings,
        deriveProviderInstanceEntries([liveProvider])[0]!,
        ANTIGRAVITY_DEFAULT_MODEL,
      ).map((model) => model.slug),
    ).toEqual([nativeModel]);
    expect(
      resolveAppModelSelectionForInstance(
        instanceId,
        settings,
        [liveProvider],
        ANTIGRAVITY_DEFAULT_MODEL,
        {
          preserveUnavailableSelection: true,
        },
      ),
    ).toBe(nativeModel);

    const hiddenSettings: UnifiedSettings = {
      ...settings,
      providerModelPreferences: {
        [instanceId]: { hiddenModels: [nativeModel], modelOrder: [] },
      },
    };
    expect(
      resolveAppModelSelectionForInstance(
        instanceId,
        hiddenSettings,
        [liveProvider],
        ANTIGRAVITY_DEFAULT_MODEL,
        { preserveUnavailableSelection: true },
      ),
    ).toBeNull();
    expect(
      getAppModelOptionsForInstance(
        settings,
        deriveProviderInstanceEntries([{ ...base, models: [] }])[0]!,
        ANTIGRAVITY_DEFAULT_MODEL,
      ),
    ).toEqual([]);
  });

  it("preserves saved options through dispatch when the model is absent from the catalog", () => {
    const instanceId = ProviderInstanceId.make("opencode");
    const driver = ProviderDriverKind.make("opencode");
    const providers = [provider({ provider: driver, instanceId, models: ["opencode/big-pickle"] })];
    const saved = createModelSelection(instanceId, "opencode/kimi-k3", [
      { id: "variant", value: "max" },
      { id: "agent", value: "build" },
    ]);
    const state = deriveEffectiveComposerModelState({
      draft: null,
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection: saved,
      projectModelSelection: null,
      settings: settingsWithProviderInstances(),
    });
    const dispatch = getComposerProviderState({
      provider: driver,
      model: state.selectedModel,
      models: providers[0]!.models,
      modelOptions: state.modelOptions?.[instanceId],
      planModeEnabled: false,
    });

    expect(
      createModelSelection(instanceId, state.selectedModel, dispatch.modelOptionsForDispatch),
    ).toEqual(saved);
  });

  it("keeps a custom-instance draft model while dropping unsupported options", () => {
    const instanceId = ProviderInstanceId.make("claude_openrouter");
    const driver = ProviderDriverKind.make("claudeAgent");
    const providers = [
      provider({ provider: driver, instanceId: "claudeAgent", models: ["claude-opus-5"] }),
      provider({ provider: driver, instanceId, models: ["claude-opus-5"] }),
    ];
    const threadSelection = createModelSelection(instanceId, "claude-opus-5", [
      { id: "effort", value: "high" },
    ]);
    const draftSelection = createModelSelection(instanceId, "openai/gpt-5.5", [
      { id: "effort", value: "max" },
    ]);
    const state = deriveEffectiveComposerModelState({
      draft: {
        activeProvider: instanceId,
        modelSelectionByProvider: { [instanceId]: draftSelection },
      },
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      threadModelSelection: threadSelection,
      projectModelSelection: null,
      settings: settingsWithProviderInstances(),
    });
    const dispatch = getComposerProviderState({
      provider: driver,
      model: state.selectedModel,
      models: providers[1]!.models,
      modelOptions: state.modelOptions?.[instanceId],
      planModeEnabled: false,
    });

    expect(
      createModelSelection(instanceId, state.selectedModel, dispatch.modelOptionsForDispatch),
    ).toEqual(createModelSelection(instanceId, "openai/gpt-5.5"));
  });

  it("preserves the native model of an existing bound OmO profile chat after Manual is selected", () => {
    const driver = ProviderDriverKind.make("omo");
    const instanceId = ProviderInstanceId.make("omo_bound");
    const providers: ServerProvider[] = [
      {
        ...provider({ provider: driver, instanceId, models: ["cox/current"] }),
        modelCatalogSource: "model-service",
      },
    ];
    const input = {
      draft: null,
      providers,
      selectedProvider: driver,
      selectedInstanceId: instanceId,
      projectModelSelection: null,
      settings: DEFAULT_UNIFIED_SETTINGS,
    };
    const threadModelSelection = createModelSelection(instanceId, "default");
    expect(
      deriveEffectiveComposerModelState({ ...input, threadModelSelection }).selectedModel,
    ).toBe("default");
    expect(
      deriveEffectiveComposerModelState({ ...input, threadModelSelection: null }).selectedModel,
    ).toBe("cox/current");
    const explicit = createModelSelection(instanceId, "cox/current");
    expect(
      deriveEffectiveComposerModelState({
        ...input,
        threadModelSelection,
        draft: { activeProvider: instanceId, modelSelectionByProvider: { [instanceId]: explicit } },
      }).selectedModel,
    ).toBe("cox/current");
  });

  it("keeps a default instance draft model off a custom instance of the same driver", () => {
    const driver = ProviderDriverKind.make("opencode");
    const defaultInstanceId = ProviderInstanceId.make("opencode");
    const customInstanceId = ProviderInstanceId.make("opencode_custom");
    const defaultModel = "opencode-go/kimi-k3.1-pro";
    const customModel = "kimi-code-plan-global/k3.1-pro";
    const providers = [
      provider({ provider: driver, instanceId: defaultInstanceId, models: [defaultModel] }),
      provider({ provider: driver, instanceId: customInstanceId, models: [customModel] }),
    ];
    const input = {
      draft: {
        activeProvider: customInstanceId,
        modelSelectionByProvider: {
          [defaultInstanceId]: createModelSelection(defaultInstanceId, defaultModel),
        },
      },
      providers,
      selectedProvider: driver,
      threadModelSelection: null,
      projectModelSelection: null,
      settings: DEFAULT_UNIFIED_SETTINGS,
    };

    expect(
      deriveEffectiveComposerModelState({ ...input, selectedInstanceId: customInstanceId })
        .selectedModel,
    ).toBe(customModel);
    expect(
      deriveEffectiveComposerModelState({ ...input, selectedInstanceId: defaultInstanceId })
        .selectedModel,
    ).toBe(defaultModel);
  });

  it("self-heals a persisted selection pointing at a text-generation-incapable instance", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("acpRegistry"),
        instanceId: "acp_gemini",
        models: ["default"],
        supportsTextGeneration: false,
      }),
      provider({
        instanceId: "codex",
        models: ["gpt-5.6-luna"],
      }),
    ];
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      textGenerationModelSelection: {
        instanceId: ProviderInstanceId.make("acp_gemini"),
        model: "default",
      },
    };

    expect(resolveAppModelSelectionState(settings, providers).instanceId).toBe(
      ProviderInstanceId.make("codex"),
    );
  });

  it.each(["codex", "claudeAgent", "pi", "opencode"])(
    "shows the configured %s agent's bound default for automatic text generation",
    (kind) => {
      const instanceId = ProviderInstanceId.make(`${kind}-bound`);
      const serviceId = ModelServiceId.make("auto-text");
      const driver = ProviderDriverKind.make(kind);
      const slug = kind === "pi" || kind === "opencode" ? "cox/gpt-6.1-sol" : "gpt-6.1-sol";
      const service = decodeModelService({
        name: "Automatic",
        baseUrl: "https://models.test/v1",
        protocols: ["openai-chat"],
        models: [{ id: "gpt-5.6-luna" }, { id: "gpt-6.1-sol" }],
      });
      const settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        modelServices: { [serviceId]: service },
        providerInstances: {
          [instanceId]: {
            driver,
            enabled: true,
            config: {},
            modelService: { serviceId, modelIds: [], defaultModel: "gpt-6.1-sol" },
          },
        },
      };
      const snapshot = {
        ...provider({ provider: driver, instanceId, models: [slug] }),
        modelCatalogSource: "model-service" as const,
      };
      expect(resolveAppModelSelectionState(settings, [snapshot])).toEqual(
        createModelSelection(instanceId, slug),
      );
      const selected = createModelSelection(
        instanceId,
        kind === "pi" || kind === "opencode" ? "cox/gpt-5.6-luna" : "gpt-5.6-luna",
      );
      expect(
        resolveAppModelSelectionState({ ...settings, textGenerationModelSelection: selected }, [
          {
            ...snapshot,
            models: [
              { slug: selected.model, name: "Luna", isCustom: false, capabilities: null },
              ...snapshot.models,
            ],
          },
        ]),
      ).toEqual(selected);
    },
  );
  it("falls back to the text generation default, not the chat default, for a removed model", () => {
    const codex = provider({ instanceId: "codex", models: ["gpt-6-astra", "gpt-6-luna"] });
    const providers = [
      { ...codex, models: codex.models.map((m, i) => (i === 0 ? { ...m, isDefault: true } : m)) },
    ];
    const settings: UnifiedSettings = {
      ...settingsWithProviderInstances(),
      textGenerationModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.6-luna",
      ),
    };

    expect(resolveAppModelSelectionState(settings, providers).model).toBe(
      DEFAULT_TEXT_GENERATION_MODEL,
    );
  });

  it("does not select a provider that cannot generate system text", () => {
    const instanceId = ProviderInstanceId.make("antigravity");
    const unsupported = {
      ...provider({
        provider: ProviderDriverKind.make("antigravity"),
        instanceId,
        models: ["gemini-3.1-pro"],
      }),
      supportsTextGeneration: false,
    };
    const supported = provider({ instanceId: "codex", models: ["gpt-5.6-sol"] });
    const settings = {
      ...settingsWithProviderInstances(),
      textGenerationModelSelection: createModelSelection(instanceId, "gemini-3.1-pro"),
    };

    expect(resolveAppModelSelectionState(settings, [unsupported, supported])).toEqual(
      createModelSelection(supported.instanceId, "gpt-5.6-sol"),
    );
    expect(resolveAppModelSelectionState(settings, [unsupported])).toEqual(
      NO_PROVIDER_MODEL_SELECTION,
    );
  });
});

describe("resolveAppModelSelectionState in a project scope", () => {
  it("skips a provider the project turned off", () => {
    const projectId = ProjectId.make("project");
    const codex = ProviderInstanceId.make("codex");
    const lab = ProviderInstanceId.make("lab");
    const providers = [
      provider({ instanceId: "codex", models: ["gpt-6-luna"] }),
      provider({ instanceId: "lab", models: ["gpt-6-sol"] }),
    ];
    const environmentSettings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [lab]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [codex]: { enabled: false } } },
      },
      textGenerationModelSelection: createModelSelection(codex, "gpt-6-luna"),
    };
    const settings = {
      ...environmentSettings,
      textGenerationModelSelection: resolveProjectSettings(environmentSettings, projectId).settings
        .textGenerationModelSelection,
    };

    expect(resolveAppModelSelectionState(settings, providers)).toEqual(
      createModelSelection(lab, "gpt-6-sol"),
    );
  });
});

describe("resolveAppModelSelectionState with the opencode plan agent", () => {
  const instanceId = ProviderInstanceId.make("opencode");
  const model = "opencode/gpt-5.4";
  const opencode: ServerProvider = {
    ...provider({ provider: ProviderDriverKind.make("opencode"), instanceId: "opencode" }),
    models: [
      {
        slug: model,
        name: model,
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "agent",
              label: "Agent",
              type: "select",
              options: [
                { id: "build", label: "Build", isDefault: true },
                { id: "plan", label: "Plan" },
              ],
              currentValue: "build",
            },
          ],
        },
      },
    ],
  };
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    planModeEnabled: false,
    textGenerationModelSelection: createModelSelection(instanceId, model, [
      { id: "agent", value: "plan" },
    ]),
  };

  it("keeps a stored plan agent this device did not pick", () => {
    expect(resolveAppModelSelectionState(settings, [opencode])).toEqual(
      createModelSelection(instanceId, model, [{ id: "agent", value: "plan" }]),
    );
  });
});

describe("default model settings and new-thread composer parity", () => {
  it.each([
    ["hidden", "claudeAgent", "claude-opus-5", "claude-opus-5-5", "medium"],
    ["visible", "claudeAgent", "claude-opus-5", "claude-opus-5", "max"],
    ["unavailable", "opencode", "openrouter/kimi-k3", "openrouter/kimi-k3", null],
  ] as const)(
    "resolves the %s default and its traits",
    (visibility, kind, model, expectedModel, effort) => {
      const driver = ProviderDriverKind.make(kind);
      const instanceId = ProviderInstanceId.make(`${kind}_work`);
      const snapshot = provider({ provider: driver, instanceId });
      const models: ServerProvider["models"] = ["claude-opus-5-5", "claude-opus-5"].map(
        (slug, index) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: (index === 0 ? ["medium", "high"] : ["high", "max"]).map(
                  (id, optionIndex) => ({ id, label: id, isDefault: optionIndex === 0 }),
                ),
              },
            ],
          },
        }),
      );
      const providers = [{ ...snapshot, models }];
      const stored = createModelSelection(instanceId, model, [{ id: "effort", value: "max" }]);
      const settings: UnifiedSettings = {
        ...settingsWithProviderInstances(),
        providerModelPreferences: {
          [instanceId]: { hiddenModels: visibility === "hidden" ? [model] : [], modelOrder: [] },
        },
      };
      // ChatView builds the local draft with the project default as its thread selection.
      const composer = deriveEffectiveComposerModelState({
        draft: null,
        providers,
        selectedProvider: driver,
        selectedInstanceId: instanceId,
        threadModelSelection: stored,
        projectModelSelection: stored,
        settings,
      });
      const effective = resolveEffectiveDefaultModelSelection(settings, providers, stored);
      const traits = (model: string, modelOptions: typeof stored.options) =>
        getComposerProviderState({
          provider: driver,
          model,
          models,
          modelOptions,
          planModeEnabled: settings.planModeEnabled,
        });
      const composerTraits = traits(composer.selectedModel, composer.modelOptions?.[instanceId]);

      expect(composer.selectedModel).toBe(expectedModel);
      expect(traits(effective.model, effective.options)).toEqual(composerTraits);
      expect(effective).toEqual({ ...stored, model: composer.selectedModel });
      expect(composerTraits.promptEffort).toBe(effort);
    },
  );
});

describe("composer fallback to another instance of the same driver", () => {
  const claude = ProviderDriverKind.make("claudeAgent");
  const codex = ProviderDriverKind.make("codex");
  const disabled = ProviderInstanceId.make("claudeAgent");
  const fallback = ProviderInstanceId.make("claude_team");
  const effortModels: ServerProvider["models"] = [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: ["medium", "high", "xhigh"].map((id) => ({
              id,
              label: id,
              isDefault: id === "medium",
            })),
          },
        ],
      },
    },
  ];
  const providers: ReadonlyArray<ServerProvider> = [
    {
      ...provider({ provider: claude, instanceId: disabled }),
      enabled: false,
      models: effortModels,
    },
    { ...provider({ provider: claude, instanceId: fallback }), models: effortModels },
  ];
  const picked = createModelSelection(disabled, "claude-opus-5-5", [
    { id: "effort", value: "xhigh" },
  ]);

  // The same steps useComposerProviderModel takes, without the draft store.
  function composerFor(input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly draft?: Parameters<typeof deriveEffectiveComposerModelState>[0]["draft"];
    readonly threadModelSelection: ReturnType<typeof createModelSelection>;
    readonly customModels?: Partial<Record<string, ReadonlyArray<string>>>;
  }) {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: Object.fromEntries(
        input.providers.map((provider) => [
          provider.instanceId,
          {
            driver: provider.driver,
            enabled: provider.enabled,
            config: {
              customModels: (input.customModels?.[provider.instanceId] ?? []).map((slug) => ({
                slug,
                name: slug,
                capabilities: null,
              })),
            },
          },
        ]),
      ),
    };
    const selection = resolveComposerProviderSelection({
      entries: providerInstanceEntriesFor(input.providers, settings, null),
      candidateInstanceIds: [input.threadModelSelection.instanceId],
      lockedProvider: null,
      lockedInstanceId: undefined,
    });
    const selectedInstanceId = selection.selectedProviderEntry!.instanceId;
    const selectedProvider = selection.selectedProviderEntry!.driverKind;
    const state = deriveEffectiveComposerModelState({
      draft: input.draft ?? null,
      providers: input.providers,
      selectedProvider,
      selectedInstanceId,
      requestedInstanceId: selection.requestedInstanceId,
      threadModelSelection: input.threadModelSelection,
      projectModelSelection: null,
      settings,
    });
    const traits = getComposerProviderState({
      provider: selectedProvider,
      model: state.selectedModel,
      models: selection.selectedProviderEntry!.models,
      modelOptions: state.modelOptions?.[selectedInstanceId],
      planModeEnabled: false,
    });
    return { selectedInstanceId, state, traits };
  }

  it("keeps the requested instance's effort on the fallback instance", () => {
    const { selectedInstanceId, state, traits } = composerFor({
      providers,
      threadModelSelection: picked,
    });

    expect(selectedInstanceId).toBe(fallback);
    expect(state.selectedModel).toBe("claude-opus-5-5");
    expect(traits.promptEffort).toBe("xhigh");
    expect(
      createModelSelection(fallback, state.selectedModel, traits.modelOptionsForDispatch),
    ).toEqual(
      createModelSelection(fallback, "claude-opus-5-5", [{ id: "effort", value: "xhigh" }]),
    );
  });

  it("keeps options the fallback instance already has", () => {
    const { traits } = composerFor({
      providers,
      threadModelSelection: picked,
      draft: {
        activeProvider: disabled,
        modelSelectionByProvider: {
          [disabled]: picked,
          [fallback]: createModelSelection(fallback, "claude-opus-5-5", [
            { id: "effort", value: "high" },
          ]),
        },
      },
    });

    expect(traits.promptEffort).toBe("high");
  });

  it("does not carry options picked with another model", () => {
    // An optionless draft pick takes its options from the thread, which holds another model.
    const { state, traits } = composerFor({
      providers,
      threadModelSelection: createModelSelection(disabled, "claude-sonnet-4-6", [
        { id: "effort", value: "high" },
      ]),
      draft: {
        activeProvider: disabled,
        modelSelectionByProvider: { [disabled]: createModelSelection(disabled, "claude-opus-5-5") },
      },
    });

    expect(state.selectedModel).toBe("claude-opus-5-5");
    expect(traits.promptEffort).toBe("medium");
    expect(traits.modelOptionsForDispatch).toBeUndefined();
  });

  describe("with model aliases", () => {
    const reasoningModel = (
      slug: string,
      id: string,
      extra: Partial<ServerProvider["models"][number]> = {},
    ): ServerProvider["models"][number] => ({
      slug,
      name: slug,
      isCustom: false,
      ...extra,
      capabilities: {
        optionDescriptors: [
          {
            id,
            label: id,
            type: "select",
            options: ["medium", "high", "xhigh"].map((value) => ({
              id: value,
              label: value,
              isDefault: value === "medium",
            })),
          },
        ],
      },
    });

    it.each([
      ["5.4", "gpt-5.4"],
      ["gpt-5-codex", "gpt-5.4"],
      ["gpt-5.4", "5.4"],
    ])("keeps the effort from %s on fallback %s", (savedModel, fallbackModel) => {
      const disabledCodex = ProviderInstanceId.make("codex");
      const fallbackCodex = ProviderInstanceId.make("codex_team");
      const models = [reasoningModel(fallbackModel, "reasoningEffort")];
      const { selectedInstanceId, state, traits } = composerFor({
        providers: [
          { ...provider({ provider: codex, instanceId: disabledCodex }), enabled: false, models },
          { ...provider({ provider: codex, instanceId: fallbackCodex }), models },
        ],
        threadModelSelection: createModelSelection(disabledCodex, savedModel, [
          { id: "reasoningEffort", value: "xhigh" },
        ]),
      });

      expect(selectedInstanceId).toBe(fallbackCodex);
      expect(state.selectedModel).toBe(fallbackModel);
      expect(traits.promptEffort).toBe("xhigh");
    });

    it.each([
      {
        // A disabled Codex instance reports only its custom models.
        state: "disabled",
        requested: {
          enabled: false,
          models: [reasoningModel("5.4", "reasoningEffort", { isCustom: true })],
        },
      },
      {
        // An unavailable instance reports no models; its custom models are only in settings.
        state: "unavailable",
        requested: { enabled: false, availability: "unavailable" as const, models: [] },
      },
    ])(
      "does not alias-expand a custom model named 5.4 when the requested instance is $state",
      ({ requested }) => {
        const disabledCodex = ProviderInstanceId.make("codex");
        const { state, traits } = composerFor({
          providers: [
            { ...provider({ provider: codex, instanceId: disabledCodex }), ...requested },
            {
              ...provider({ provider: codex, instanceId: "codex_team" }),
              models: [reasoningModel("gpt-5.4", "reasoningEffort")],
            },
          ],
          customModels: { [disabledCodex]: ["5.4"] },
          threadModelSelection: createModelSelection(disabledCodex, "5.4", [
            { id: "reasoningEffort", value: "xhigh" },
          ]),
        });

        expect(state.selectedModel).toBe("gpt-5.4");
        expect(traits.modelOptionsForDispatch).toBeUndefined();
      },
    );

    it("does not alias-expand the fallback instance's custom model", () => {
      const { state, traits } = composerFor({
        providers: [
          { ...provider({ provider: codex, instanceId: "codex" }), enabled: false },
          {
            ...provider({ provider: codex, instanceId: "codex_team" }),
            models: [reasoningModel("5.4", "reasoningEffort", { isCustom: true })],
          },
        ],
        customModels: { codex_team: ["5.4"] },
        threadModelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
          { id: "reasoningEffort", value: "xhigh" },
        ]),
      });

      expect(state.selectedModel).toBe("5.4");
      expect(traits.modelOptionsForDispatch).toBeUndefined();
    });

    it("does not carry options through an alias that names another model per instance", () => {
      // "antigravity-default" is each Antigravity instance's current model.
      const antigravity = ProviderDriverKind.make("antigravity");
      const disabledAntigravity = ProviderInstanceId.make("antigravity");
      const current = { isDefault: true, aliases: [ANTIGRAVITY_DEFAULT_MODEL] };
      const { state, traits } = composerFor({
        providers: [
          {
            ...provider({ provider: antigravity, instanceId: disabledAntigravity }),
            enabled: false,
            models: [reasoningModel("gemini-3-pro", "thinking", current)],
          },
          {
            ...provider({ provider: antigravity, instanceId: "antigravity_work" }),
            models: [reasoningModel("claude-sonnet-4-6", "thinking", current)],
          },
        ],
        threadModelSelection: createModelSelection(disabledAntigravity, ANTIGRAVITY_DEFAULT_MODEL, [
          { id: "thinking", value: "high" },
        ]),
      });

      expect(state.selectedModel).toBe("claude-sonnet-4-6");
      expect(traits.modelOptionsForDispatch).toBeUndefined();
    });
  });

  it("does not carry options to another driver", () => {
    const codexOnly: ReadonlyArray<ServerProvider> = [
      {
        ...provider({ provider: claude, instanceId: disabled }),
        enabled: false,
        models: effortModels,
      },
      provider({ provider: codex, instanceId: "codex", models: ["gpt-6-astra"] }),
    ];
    const { selectedInstanceId, state } = composerFor({
      providers: codexOnly,
      threadModelSelection: picked,
    });

    expect(selectedInstanceId).toBe(ProviderInstanceId.make("codex"));
    expect(state.modelOptions?.[selectedInstanceId]).toBeUndefined();
  });

  it("initializes new-chat composer selection with the binding's defaultReasoning option", () => {
    const omoDriver = ProviderDriverKind.make("omo");
    const omoInstance = ProviderInstanceId.make("omo");
    const serviceId = ModelServiceId.make("flagship");
    const service = decodeModelService({
      name: "Flagship",
      baseUrl: "https://models.test/v1",
      protocol: "openai-responses",
      models: [
        {
          id: "gpt-6.2-sol",
          name: "GPT-6.2 Sol",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                  { id: "xhigh", label: "Extra High" },
                ],
              },
            ],
          },
        },
      ],
    });
    const resolved = resolveAppModelSelectionState(
      {
        ...DEFAULT_UNIFIED_SETTINGS,
        modelServices: { [serviceId]: service },
        providerInstances: {
          [omoInstance]: {
            driver: omoDriver,
            enabled: true,
            config: { enabled: true },
            modelService: {
              serviceId,
              modelIds: [],
              defaultModel: "gpt-6.2-sol",
              defaultReasoning: "xhigh",
            },
          },
        },
        textGenerationModelSelection: createModelSelection(omoInstance, "cox/gpt-6.2-sol"),
      },
      [
        {
          ...provider({ provider: omoDriver, instanceId: "omo" }),
          models: [
            {
              slug: "cox/gpt-6.2-sol",
              name: "GPT-6.2 Sol",
              isCustom: false,
              isDefault: true,
              capabilities:
                modelServiceAgentCapabilities("omo", service.models[0]!.capabilities, "xhigh") ??
                {},
            },
          ],
        },
      ],
    );

    expect(resolved).toEqual(
      createModelSelection(omoInstance, "cox/gpt-6.2-sol", [{ id: "thinking", value: "xhigh" }]),
    );
  });

  it("resolves legacy model-service ids to canonical ids for display and selection", () => {
    const codexId = ProviderInstanceId.make("codex-legacy");
    const omoId = ProviderInstanceId.make("omo-legacy");
    const serviceId = ModelServiceId.make("shared");
    const legacyId = "cox-ms-historical";
    const canonical = modelServiceReadableId(serviceId, "Vendor/Exact");
    const service = decodeModelService({
      name: "Shared",
      baseUrl: "https://models.test/v1",
      protocol: "openai-responses",
      models: [{ id: "Vendor/Exact", name: "Exact" }],
    });
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId, modelIds: [] }],
      legacyAliases: [{ id: legacyId, model: { serviceId, modelId: "Vendor/Exact" } }],
    };
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      modelServices: { [serviceId]: service },
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: binding,
        },
        [omoId]: {
          driver: ProviderDriverKind.make("omo"),
          modelService: binding,
        },
      },
    };
    const codexSnapshot: ServerProvider = {
      ...provider({ instanceId: codexId, models: [] }),
      modelCatalogSource: "model-service",
      models: [{ slug: canonical, name: "Exact", isCustom: false, capabilities: {} }],
    };
    const omoSnapshot: ServerProvider = {
      ...provider({
        provider: ProviderDriverKind.make("omo"),
        instanceId: omoId,
        models: [`cox/${canonical}`],
      }),
      modelCatalogSource: "model-service",
    };
    const entry = deriveProviderInstanceEntries([codexSnapshot])[0]!;
    expect(getAppModelOptionsForInstance(settings, entry, legacyId)).toEqual([
      expect.objectContaining({ slug: canonical, name: "Exact" }),
    ]);
    expect(resolveAppModelSelectionForInstance(codexId, settings, [codexSnapshot], legacyId)).toBe(
      canonical,
    );
    expect(
      resolveAppModelSelectionForInstance(omoId, settings, [omoSnapshot], `cox/${legacyId}`),
    ).toBe(`cox/${canonical}`);
    const options = [{ id: "thinking", value: "high" }];
    expect(
      resolveEffectiveDefaultModelSelection(settings, [codexSnapshot], {
        instanceId: codexId,
        model: legacyId,
        options,
      }),
    ).toEqual({ instanceId: codexId, model: canonical, options });
  });

  it("keeps unresolvable generated selections unavailable instead of choosing another model", () => {
    const codexId = ProviderInstanceId.make("codex-removed-source");
    const omoId = ProviderInstanceId.make("omo-removed-source");
    const ompId = ProviderInstanceId.make("omp-removed-source");
    const removedServiceId = ModelServiceId.make("removed-service");
    const keptServiceId = ModelServiceId.make("kept-service");
    const removedModel = decodeModelService({
      name: "Removed",
      baseUrl: "https://removed.test/v1",
      protocol: "openai-responses",
      models: [{ id: "paid-model", name: "Paid" }],
    });
    const keptModel = decodeModelService({
      name: "Kept",
      baseUrl: "https://kept.test/v1",
      protocol: "openai-chat",
      models: [{ id: "default-model", name: "Default" }],
    });
    const binding: ModelServiceBinding = {
      modelIds: [],
      sources: [{ serviceId: keptServiceId, modelIds: [] }],
    };
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      modelServices: {
        [removedServiceId]: removedModel,
        [keptServiceId]: keptModel,
      },
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex"), modelService: binding },
        [omoId]: { driver: ProviderDriverKind.make("omo"), modelService: binding },
        [ompId]: { driver: ProviderDriverKind.make("omp"), modelService: binding },
      },
    };
    const removedId = modelServiceReadableId(removedServiceId, "paid-model");
    const keptId = modelServiceReadableId(keptServiceId, "default-model");
    const codexSnapshot: ServerProvider = {
      ...provider({ instanceId: codexId, models: [] }),
      modelCatalogSource: "model-service",
      models: [
        { slug: keptId, name: "Default", isCustom: false, isDefault: true, capabilities: {} },
      ],
    };
    const omoSnapshot: ServerProvider = {
      ...provider({
        provider: ProviderDriverKind.make("omo"),
        instanceId: omoId,
        models: [],
      }),
      modelCatalogSource: "model-service",
      models: [
        {
          slug: `cox/${keptId}`,
          name: "Default",
          isCustom: false,
          isDefault: true,
          capabilities: {},
        },
      ],
    };
    const ompSnapshot: ServerProvider = {
      ...provider({
        provider: ProviderDriverKind.make("omp"),
        instanceId: ompId,
        models: [],
      }),
      modelCatalogSource: "model-service",
      models: [
        {
          slug: `cox/${keptId}`,
          name: "Default",
          isCustom: false,
          isDefault: true,
          capabilities: {},
        },
      ],
    };
    const codexEntry = deriveProviderInstanceEntries([codexSnapshot])[0]!;
    expect(getAppModelOptionsForInstance(settings, codexEntry, removedId)).toEqual([
      expect.objectContaining({ slug: keptId }),
      expect.objectContaining({ slug: removedId, isUnavailable: true }),
    ]);
    expect(resolveAppModelSelectionForInstance(codexId, settings, [codexSnapshot], removedId)).toBe(
      removedId,
    );
    expect(
      resolveAppModelSelectionForInstance(codexId, settings, [codexSnapshot], removedId, {
        preserveUnavailableSelection: true,
      }),
    ).toBe(removedId);
    expect(
      resolveAppModelSelectionForInstance(omoId, settings, [omoSnapshot], `cox/${removedId}`),
    ).toBe(`cox/${removedId}`);
    expect(
      resolveAppModelSelectionForInstance(ompId, settings, [ompSnapshot], `cox/${removedId}:high`),
    ).toBe(`cox/${removedId}:high`);
    const composerState = deriveEffectiveComposerModelState({
      draft: null,
      providers: [codexSnapshot],
      selectedProvider: ProviderDriverKind.make("codex"),
      selectedInstanceId: codexId,
      requestedInstanceId: codexId,
      threadModelSelection: null,
      projectModelSelection: { instanceId: codexId, model: removedId },
      settings,
    });
    expect(composerState.selectedModel).toBe(removedId);
  });
});
