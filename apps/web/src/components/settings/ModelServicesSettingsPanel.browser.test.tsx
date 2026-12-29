import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  type ModelServicePluginInfo,
  type ProviderInstanceConfig,
  type ServerSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { modelServiceRuntimeId } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "~/index.css";
import { LANGUAGE_STORAGE_KEY, setLanguagePreference } from "../../i18n";
import { parseLanguagePreference } from "../../i18n/language";
import { formatDateTimeTimestamp } from "../../timestampFormat";

const state = vi.hoisted(() => ({
  settings: null as unknown as UnifiedSettings,
  manage: true,
  save: vi.fn(),
  discover: vi.fn(),
  testModel: vi.fn(),
  plugin: vi.fn(),
  listeners: new Set<() => void>(),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => {
  const actual = await original();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useEnvironmentSettings: ((_id: string, selector?: (value: UnifiedSettings) => unknown) => {
      const value = useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => state.settings,
      );
      return selector ? selector(value) : value;
    }) as never,
  };
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.manage) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    featureFlags: { secretProviders: true },
    secretReferences: true,
  } as never);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      updateSettings: state.save as never,
      discoverModelService: state.discover as never,
      testModelService: state.testModel as never,
      modelServicePlugin: state.plugin as never,
      configValueAtom: (() => config) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  Link: (({ children }: { children: ReactNode }) => (
    <a href="/settings/model-services">{children}</a>
  )) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsSection: (({
    title,
    headerAction,
    children,
  }: {
    title: ReactNode;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section>
      <h2>{title}</h2>
      {headerAction}
      {children}
    </section>
  )) as never,
  SettingsRow: (({
    title,
    description,
    control,
    children,
  }: {
    title: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      <h3>{title}</h3>
      {description}
      {control}
      {children}
    </div>
  )) as never,
}));

import { EnvironmentModelServices } from "./ModelServicesSettingsPanel";
import { ModelServiceBindingSection } from "./ModelServiceBindingSection";

const environmentId = EnvironmentId.make("local-model-services");
const id = ModelServiceId.make("shared");
const decodeService = Schema.decodeSync(ModelServiceConfig);
const configured = decodeService({
  name: "Shared API",
  baseUrl: "https://models.test/v1",
  apiKey: "••••••",
  protocol: "openai-chat",
  models: [{ id: "Vendor/Exact", name: "Exact model", capabilities: { contextWindow: 64000 } }],
});
const plugin: ModelServicePluginInfo = {
  id: "acme",
  name: "Acme Gateway",
  permissions: {
    allowedHosts: ["api.acme.test:8443"],
    allowedEnv: ["ACME_TOKEN"],
  },
  capabilities: [
    "request.prepare",
    "models.discover",
    "auth.status",
    "auth.loginBegin",
    "auth.loginComplete",
    "usage.snapshot",
  ],
  configSchema: {
    type: "object",
    required: ["endpoint"],
    properties: {
      region: { type: "string", title: "Region", enum: ["us", "eu"], default: "us", order: 1 },
      endpoint: {
        type: "string",
        title: "Endpoint",
        description: "Gateway endpoint",
        placeholder: "https://gateway.acme.test",
        order: 2,
      },
      retries: { type: "integer", title: "Retries", default: 2, order: 3 },
      mode: {
        type: "string",
        title: "Mode",
        enum: ["basic", "custom"],
        default: "custom",
        order: 4,
      },
      customToken: {
        type: "string",
        title: "Custom token",
        visibleWhen: { mode: "custom" },
        order: 5,
      },
      advanced: { type: "boolean", title: "Advanced mode", order: 6 },
      advancedLabel: {
        type: "string",
        title: "Advanced label",
        visibleWhen: { advanced: true },
        order: 7,
      },
      apiSecret: { type: "string", title: "Plugin secret", secret: true, order: 8 },
      maskedSecret: { type: "string", title: "Masked secret", secret: true, order: 9 },
    },
  },
};
const otherPlugin: ModelServicePluginInfo = {
  id: "other",
  name: "Other Gateway",
  permissions: { allowedHosts: ["api.other.test"], allowedEnv: [] },
  capabilities: ["request.prepare", "models.discover"],
  configSchema: {
    type: "object",
    properties: {
      otherToken: { type: "string", title: "Other token", secret: true, order: 1 },
      otherMode: { type: "string", title: "Other mode", default: "fast", order: 2 },
    },
  },
};
const otherAuthPlugin: ModelServicePluginInfo = {
  ...otherPlugin,
  capabilities: ["request.prepare", "models.discover", "auth.status", "auth.loginBegin"],
};
const routedService = decodeService({
  name: "Acme API",
  baseUrl: "",
  driver: {
    kind: "plugin:acme",
    config: {
      endpoint: "https://gateway.acme.test",
      region: "eu",
      extra: { nested: true },
    },
    secrets: {
      apiSecret: "••••••",
      maskedSecret: { provider: "personal", reference: "op://vault/item/key" },
    },
  },
  models: [
    {
      id: "Vendor/Routed",
      name: "Routed model",
      baseUrl: "https://route.acme.test/v1",
      protocols: ["gemini"],
      capabilities: null,
    },
  ],
});
const notify = () => {
  for (const listener of state.listeners) listener();
};

function setup(services: UnifiedSettings["modelServices"] = {}) {
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, modelServices: services };
  state.manage = true;
  state.testModel
    .mockReset()
    .mockImplementation(async ({ input }: { input: { modelId: string; revision: number } }) => ({
      _tag: "Success",
      value: {
        modelId: input.modelId,
        revision: input.revision,
        ok: !input.modelId.includes("bad"),
        protocol: "openai-chat",
        durationMs: 10,
        message: input.modelId.includes("bad") ? "Model test failed (HTTP 404)." : null,
      },
    }));
  state.save
    .mockReset()
    .mockImplementation(async ({ input }: { input: { patch: ServerSettingsPatch } }) => {
      const services = { ...state.settings.modelServices };
      for (const [key, entry] of Object.entries(input.patch.modelServices ?? {})) {
        if (entry === null) delete services[key as ModelServiceId];
        else
          services[key as ModelServiceId] = {
            ...entry,
            apiKey: entry.apiKey ? "••••••" : "",
            revision: entry.revision + 1,
            ...(entry.driver === undefined
              ? {}
              : {
                  driver: {
                    ...entry.driver,
                    secrets: Object.fromEntries(
                      Object.entries(entry.driver.secrets).map(([secretKey, secret]) => [
                        secretKey,
                        typeof secret === "string" && secret.length > 0 ? "••••••" : secret,
                      ]),
                    ),
                  },
                }),
          } as ModelServiceConfig;
      }
      const modelImport = input.patch.modelServiceImport;
      if (modelImport) {
        const current = services[modelImport.serviceId];
        if (current)
          services[modelImport.serviceId] = {
            ...current,
            models: modelImport.models,
            discoveredAt: modelImport.discoveredAt,
            revision: current.revision + 1,
          };
      }
      state.settings = {
        ...state.settings,
        modelServices: services,
        ...(input.patch.modelServiceOrder === undefined
          ? {}
          : { modelServiceOrder: [...input.patch.modelServiceOrder] }),
        ...(input.patch.providerInstances === undefined
          ? {}
          : { providerInstances: input.patch.providerInstances }),
      };
      notify();
      return { _tag: "Success", value: undefined };
    });
  state.plugin.mockReset().mockImplementation(async ({ input }: { input: { action: string } }) => {
    if (input.action === "list") return { _tag: "Success", value: { plugins: [] } };
    return { _tag: "Success", value: {} };
  });
  state.discover.mockReset().mockImplementation(
    async ({
      input,
    }: {
      input: {
        serviceId: ModelServiceId;
        preview?: boolean;
        metadataOnly?: boolean;
        metadataModelIds?: readonly string[];
      };
    }) => {
      const service = state.settings.modelServices[input.serviceId]!;
      const discoveredAt = "2026-11-09T00:00:00Z";
      const discovered = [
        {
          id: "New/Model",
          name: "Discovered model",
          capabilities: null,
          source: "discovered" as const,
        },
        {
          id: "Other/Model",
          name: "Other discovered model",
          capabilities: null,
          source: "discovered" as const,
        },
      ];
      if (input.preview)
        return {
          _tag: "Success",
          value: {
            models: discovered,
            discoveredAt,
            revision: service.revision,
            fingerprint: "preview-fingerprint",
          },
        };
      const models = input.metadataOnly
        ? service.models.map((model) =>
            model.id === "New/Model" &&
            (!input.metadataModelIds || input.metadataModelIds.includes(model.id))
              ? { ...model, capabilities: { contextWindow: 128000 } }
              : model,
          )
        : discovered.slice(0, 1);
      state.settings = {
        ...state.settings,
        modelServices: {
          ...state.settings.modelServices,
          [input.serviceId]: { ...service, models, discoveredAt },
        },
      };
      notify();
      return {
        _tag: "Success",
        value: {
          models,
          discoveredAt,
          revision: service.revision,
          fingerprint: "preview-fingerprint",
        },
      };
    },
  );
}

async function openModelActions(
  screen: Awaited<ReturnType<typeof render>>,
  model: string,
  language: "en" | "zh" = "en",
) {
  await screen
    .getByRole("button", {
      name: language === "zh" ? `模型 ${model} 的更多操作` : `Model actions for ${model}`,
      exact: true,
    })
    .click();
}

async function requestModelDeletion(
  screen: Awaited<ReturnType<typeof render>>,
  model = "Exact model",
  language: "en" | "zh" = "en",
) {
  await openModelActions(screen, model, language);
  await page
    .getByRole("menuitem", {
      name: language === "zh" ? `删除模型 ${model}` : `Delete model ${model}`,
      exact: true,
    })
    .click();
}

describe("model services settings", () => {
  it("saves a manual price and can switch back to the synced price", async () => {
    const catalogPrice = { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 3 };
    setup({
      [id]: { ...configured, models: [{ ...configured.models[0]!, modelsDevPrice: catalogPrice }] },
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const edit = screen.getByRole("button", { name: "Edit model Exact model", exact: true });
    const form = screen.getByRole("form", { name: "Edit model Exact model" });
    await edit.click();
    await form.getByLabelText("Price source").selectOptions("manual");
    await form.getByLabelText("Input price", { exact: true }).fill("0");
    await form.getByLabelText("Output price", { exact: true }).fill("5.5");
    await form.getByLabelText("Cache read price", { exact: true }).fill("0.25");
    await form.getByRole("button", { name: "Save model" }).click();
    expect(state.settings.modelServices[id]?.models[0]).toMatchObject({
      price: {
        inputCostPerMillionTokens: 0,
        outputCostPerMillionTokens: 5.5,
        cacheReadCostPerMillionTokens: 0.25,
      },
      modelsDevPrice: catalogPrice,
    });
    await edit.click();
    await form.getByLabelText("Price source").selectOptions("models-dev");
    await form.getByRole("button", { name: "Save model" }).click();
    expect(state.settings.modelServices[id]?.models[0]?.price).toBeUndefined();
    expect(state.settings.modelServices[id]?.models[0]?.modelsDevPrice).toEqual(catalogPrice);
  });
  it("saves a persistent replay policy without refreshing models or changing other service settings", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const replay = screen.getByRole("combobox", {
      name: "Encrypted reasoning replay",
      exact: true,
    });
    await expect.element(replay).toHaveValue("preserve");
    await replay.selectOptions("omit");
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.discover).not.toHaveBeenCalled();
    expect(state.testModel).not.toHaveBeenCalled();
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.save.mock.calls[0]![0].input.patch.modelServices[id]).toEqual({
      ...configured,
      encryptedReasoningReplay: "omit",
      modelsPath: "",
    });
    await screen.unmount();
    await using reopened = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(reopened.getByRole("combobox", { name: "Encrypted reasoning replay", exact: true }))
      .toHaveValue("omit");
  });

  it("persists changed static channel priorities and disabled rows without refreshing models", async () => {
    const staticChannels = [
      { id: "primary", name: "Primary", apiKey: "••••••", group: "Core" },
      { id: "backup", name: "Backup", apiKey: "••••••" },
    ] as const;
    const service = decodeService({
      ...configured,
      staticChannels,
      channelOverrides: { backup: { priority: 200 } },
    });
    setup({ [id]: service });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const priority = screen.getByLabelText("Priority for Primary", { exact: true });
    await expect.element(priority).toHaveValue(100);
    await priority.fill("25");
    await screen.getByRole("switch", { name: "Enable Backup", exact: true }).click();
    await expect.element(screen.getByText("Disabled", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.save).toHaveBeenCalledOnce();
    const saved = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(saved.channelOverrides).toEqual({
      primary: { priority: 25 },
      backup: { priority: 200, enabled: false },
    });
    expect(saved.staticChannels).toEqual(staticChannels);
    expect(saved.apiKey).toBe(service.apiKey);
    expect(state.settings.modelServices[id]).toMatchObject({
      staticChannels,
      channelOverrides: {
        primary: { priority: 25 },
        backup: { priority: 200, enabled: false },
      },
    });
    expect(state.discover).not.toHaveBeenCalled();
    expect(state.testModel).not.toHaveBeenCalled();
  });

  it("saves a model replay override and allows restoring service inheritance", async () => {
    setup({ [id]: { ...configured, encryptedReasoningReplay: "omit" } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await openModelActions(screen, "Exact model");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const replay = screen.getByRole("combobox", {
      name: "Model encrypted reasoning replay",
      exact: true,
    });
    await expect.element(replay).toHaveValue("");
    await replay.selectOptions("preserve");
    await screen.getByRole("button", { name: "Save model", exact: true }).click();
    expect(state.settings.modelServices[id]?.encryptedReasoningReplay).toBe("omit");
    expect(state.settings.modelServices[id]?.models[0]).toMatchObject({
      id: "Vendor/Exact",
      encryptedReasoningReplay: "preserve",
      capabilities: { contextWindow: 64000 },
    });
    await openModelActions(screen, "Exact model");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await expect.element(replay).toHaveValue("preserve");
    await replay.selectOptions("");
    await screen.getByRole("button", { name: "Save model", exact: true }).click();
    expect(state.settings.modelServices[id]?.models[0]?.encryptedReasoningReplay).toBeUndefined();
    expect(state.discover).not.toHaveBeenCalled();
    expect(state.testModel).not.toHaveBeenCalled();
  });

  it("retains the replay policy when another model field is edited and prevents read-only changes", async () => {
    setup({
      [id]: {
        ...configured,
        encryptedReasoningReplay: "omit",
        models: [{ ...configured.models[0]!, encryptedReasoningReplay: "preserve" }],
      },
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await openModelActions(screen, "Exact model");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await screen.getByLabelText("Display name", { exact: true }).fill("Renamed model");
    await screen.getByRole("button", { name: "Save model", exact: true }).click();
    expect(state.settings.modelServices[id]?.models[0]).toMatchObject({
      name: "Renamed model",
      encryptedReasoningReplay: "preserve",
    });
    state.manage = false;
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("combobox", { name: "Encrypted reasoning replay", exact: true }))
      .toBeDisabled();
    expect(state.save).toHaveBeenCalledOnce();
  });

  const staleModels = [
    {
      id: "Vendor/Old",
      name: "Old model",
      source: "discovered" as const,
      available: false,
      capabilities: null,
    },
    {
      id: "Vendor/OtherOld",
      source: "discovered" as const,
      available: false,
      capabilities: null,
    },
  ];
  const manualModel = {
    id: "Vendor/Manual",
    name: "Manual model",
    source: "manual" as const,
    available: false,
    capabilities: null,
  };

  it("offers one cleanup action after refresh and removes only the confirmed unlisted models", async () => {
    const other = ModelServiceId.make("other");
    setup({
      [id]: {
        ...configured,
        models: [
          ...configured.models,
          ...staleModels.map((model) => ({ ...model, available: true })),
          manualModel,
        ],
      },
      [other]: configured,
    });
    state.discover.mockImplementationOnce(async () => {
      const service = state.settings.modelServices[id]!;
      return {
        _tag: "Success",
        value: {
          revision: service.revision,
          discoveredAt: "2026-11-09T00:00:00Z",
          models: configured.models,
        },
      };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: /^Delete unlisted models/ }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    expect(state.save).not.toHaveBeenCalled();
    await page.getByRole("checkbox", { name: "Import model Exact model", exact: true }).click();
    await page.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
    const cleanup = screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true });
    await expect.element(cleanup).toBeVisible();
    await cleanup.click();
    await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
    const list = page.getByRole("list", { name: "Models to delete", exact: true });
    expect(list.element().textContent).toContain("Vendor/Old");
    expect(list.element().textContent).toContain("Vendor/OtherOld");
    expect(list.element().textContent).not.toContain("Vendor/Manual");
    expect(list.element().textContent).not.toContain("Vendor/Exact");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(state.save).toHaveBeenCalledOnce();
    await cleanup.click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.save).toHaveBeenCalledTimes(2);
    const patch = state.save.mock.calls[1]![0].input.patch.modelServices[id];
    expect(patch).toEqual({
      ...configured,
      revision: 1,
      discoveredAt: "2026-11-09T00:00:00Z",
      models: [...configured.models, manualModel],
    });
    expect(state.settings.modelServices[other]).toEqual(configured);
    expect(state.discover).toHaveBeenCalledTimes(2);
    expect(state.testModel).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Deleted 2 unlisted models.");
    await expect
      .element(screen.getByRole("button", { name: /^Delete unlisted models/ }))
      .not.toBeInTheDocument();
  });

  it("keeps bound defaults and selections while deleting other missing models", async () => {
    const work = ProviderInstanceId.make("work");
    const bound = { ...staleModels[0]! };
    const removable = staleModels[1]!;
    const defaultModel = { ...bound, id: "Vendor/Default" };
    setup({
      [id]: { ...configured, models: [...configured.models, bound, removable, defaultModel] },
    });
    const instances = {
      [work]: {
        driver: ProviderDriverKind.make("pi"),
        modelService: { serviceId: id, modelIds: ["Vendor/Exact", bound.id] },
      },
      [ProviderInstanceId.make("default")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        modelService: { serviceId: id, modelIds: [], defaultModel: defaultModel.id },
      },
    };
    state.settings = { ...state.settings, providerInstances: instances };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Delete unlisted models (1)", exact: true }).click();
    await expect
      .element(page.getByText("Keeping 2 models required by agent bindings.", { exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    expect(state.settings.modelServices[id]?.models).toEqual([
      ...configured.models,
      bound,
      defaultModel,
    ]);
    expect(state.settings.providerInstances).toEqual(instances);
    expect(state.testModel).not.toHaveBeenCalled();
  });

  it("never empties a bound catalog when every discovered model disappears", async () => {
    setup({ [id]: { ...configured, models: staleModels } });
    state.settings = {
      ...state.settings,
      providerInstances: {
        [ProviderInstanceId.make("work")]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: { serviceId: id, modelIds: [] },
        },
      },
    };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Delete unlisted models (0)", exact: true }))
      .toBeDisabled();
    await expect
      .element(
        screen.getByText(
          "All unlisted models are required by agent bindings. Adjust the bindings before cleaning up.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(state.save).not.toHaveBeenCalled();
  });

  it("can remove all missing models from an unbound service", async () => {
    setup({ [id]: { ...configured, models: staleModels } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    expect(state.settings.modelServices[id]?.models).toEqual([]);
    await expect
      .element(screen.getByText("Fetch models or add them manually before binding an agent."))
      .toBeVisible();
  });

  it("retains the catalog after a cleanup failure and allows retry", async () => {
    const service = { ...configured, models: [...configured.models, ...staleModels, manualModel] };
    setup({ [id]: service });
    state.save.mockRejectedValueOnce(new Error("Controlled cleanup failure"));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The model service operation failed.");
    expect(state.settings.modelServices[id]).toEqual(service);
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    expect(state.save).toHaveBeenCalledTimes(2);
    expect(state.settings.modelServices[id]?.models).toEqual([...configured.models, manualModel]);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("rechecks the catalog revision instead of applying an outdated cleanup confirmation", async () => {
    setup({ [id]: { ...configured, models: [...configured.models, ...staleModels] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true }).click();
    await act(() => {
      const service = state.settings.modelServices[id]!;
      state.settings = {
        ...state.settings,
        modelServices: {
          [id]: {
            ...service,
            revision: service.revision + 1,
            models: [
              ...configured.models,
              { ...staleModels[0]!, available: true },
              staleModels[1]!,
            ],
          },
        },
      };
      notify();
    });
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "The model catalog or connection changed. Close this dialog and review the cleanup again.",
      );
    expect(state.save).not.toHaveBeenCalled();
  });

  it("rechecks bindings and permissions while the cleanup confirmation is open", async () => {
    setup({ [id]: { ...configured, models: [...configured.models, staleModels[0]!] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Delete unlisted models (1)", exact: true }).click();
    await act(() => {
      state.settings = {
        ...state.settings,
        providerInstances: {
          [ProviderInstanceId.make("work")]: {
            driver: ProviderDriverKind.make("opencode"),
            modelService: { serviceId: id, modelIds: [staleModels[0]!.id] },
          },
        },
      };
      notify();
    });
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    await act(() => {
      state.settings = { ...state.settings, providerInstances: {} };
      notify();
    });
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
    state.manage = false;
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    expect(state.save).not.toHaveBeenCalled();
  });

  it("hides cleanup without missing discovered entries or manage permission", async () => {
    setup({ [id]: { ...configured, models: [...configured.models, manualModel] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: /^Delete unlisted models/ }))
      .not.toBeInTheDocument();
    await act(() => {
      state.settings = {
        ...state.settings,
        modelServices: { [id]: { ...configured, models: staleModels } },
      };
      notify();
    });
    await expect
      .element(screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true }))
      .toBeEnabled();
    await screen.getByLabelText("API URL", { exact: true }).fill("https://different.test/v1");
    await expect
      .element(screen.getByRole("button", { name: "Delete unlisted models (2)", exact: true }))
      .toBeDisabled();
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} projectScoped />);
    await expect
      .element(screen.getByRole("button", { name: /^Delete unlisted models/ }))
      .not.toBeInTheDocument();
  });

  it("does not offer newly missing models when discovery fails", async () => {
    setup({
      [id]: { ...configured, models: staleModels.map((model) => ({ ...model, available: true })) },
    });
    state.discover.mockRejectedValueOnce(new Error("Controlled discovery failure"));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^Delete unlisted models/ }))
      .not.toBeInTheDocument();
    expect(state.save).not.toHaveBeenCalled();
  });

  it.each(["en", "zh"] as const)(
    "keeps batch cleanup and its confirmation readable on a 320px screen in %s",
    async (language) => {
      setup({ [id]: { ...configured, models: [...configured.models, ...staleModels] } });
      const originalWidth = window.innerWidth;
      const originalHeight = window.innerHeight;
      const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(320, 812);
      setLanguagePreference(language);
      try {
        await using screen = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        const action = screen.getByRole("button", {
          name: language === "zh" ? "一键清理不再列出的模型（2）" : "Delete unlisted models (2)",
          exact: true,
        });
        await expect.element(action).toBeVisible();
        expect(screen.container.scrollWidth).toBeLessThanOrEqual(320);
        await action.click();
        const popup = page.getByRole("alertdialog").element();
        expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
        expect(popup.getBoundingClientRect().right).toBeLessThanOrEqual(320);
        await page
          .getByRole("button", { name: language === "zh" ? "取消" : "Cancel", exact: true })
          .click();
        expect(state.save).not.toHaveBeenCalled();
      } finally {
        setLanguagePreference(parseLanguagePreference(originalLanguage));
        if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
        await page.viewport(originalWidth, originalHeight);
      }
    },
  );

  it("retains the selected model when deletion fails and allows retry in the dialog", async () => {
    setup({ [id]: configured });
    state.save.mockRejectedValueOnce(new Error("controlled deletion failure"));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: "Delete", exact: true });
    await confirm.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("The model service operation failed.");
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
    await confirm.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models).toEqual([]);
  });

  it("confirms model removal with cancel focused and keeps cancellation side-effect free", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
    await expect.element(page.getByText(/You can import it again/)).toBeVisible();
    expect(state.save).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
    expect(state.save).not.toHaveBeenCalled();
  });

  it.each(["manual", "discovered"] as const)(
    "deletes a %s model without changing the service or other models",
    async (source) => {
      const otherService = ModelServiceId.make("other");
      const removed = { ...configured.models[0]!, source };
      const retained = {
        id: "Vendor/Keep",
        name: "Keep model",
        capabilities: { contextWindow: 32000 },
      };
      setup({
        [id]: { ...configured, models: [removed, retained] },
        [otherService]: { ...configured, name: "Other service" },
      });
      state.settings = {
        ...state.settings,
        providerInstances: {
          [ProviderInstanceId.make("work")]: {
            driver: ProviderDriverKind.make("codex"),
            modelService: { serviceId: id, modelIds: [], defaultModel: retained.id },
          },
        },
      };
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await requestModelDeletion(screen);
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      await expect
        .element(screen.getByText("Exact model", { exact: true }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByText("Keep model", { exact: true })).toBeVisible();
      expect(state.save).toHaveBeenCalledOnce();
      expect(state.save.mock.calls[0]![0]).toEqual({
        environmentId,
        input: { patch: { modelServices: { [id]: { ...configured, models: [retained] } } } },
      });
      expect(state.settings.modelServices[otherService]).toEqual({
        ...configured,
        name: "Other service",
      });
      expect(
        state.settings.providerInstances[ProviderInstanceId.make("work")]?.modelService
          ?.defaultModel,
      ).toBe(retained.id);
      expect(state.discover).not.toHaveBeenCalled();
      expect(state.testModel).not.toHaveBeenCalled();
    },
  );

  it("allows removing the last model from an unbound service", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models).toEqual([]);
    await expect
      .element(screen.getByText("Fetch models or add them manually before binding an agent."))
      .toBeVisible();
  });

  it.each([360, 390, 1280])(
    "edits beside the selected model and preserves catalog order at %spx",
    async (width) => {
      setup({
        [id]: {
          ...configured,
          models: [configured.models[0]!, { id: "next", name: "Next model", capabilities: null }],
        },
      });
      const originalWidth = window.innerWidth;
      const originalHeight = window.innerHeight;
      await page.viewport(width, 850);
      try {
        await using screen = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        await screen.getByRole("button", { name: "Edit model Exact model", exact: true }).click();
        const editor = screen.getByRole("form", { name: "Edit model Exact model", exact: true });
        await expect.element(editor).toBeVisible();
        const row = editor.element().closest("[data-model-row]");
        expect(row?.getAttribute("data-model-row")).toBe("Vendor/Exact");
        expect(row?.nextElementSibling?.getAttribute("data-model-row")).toBe("next");
        expect(
          screen.container.querySelectorAll('form[aria-label="Edit model Exact model"]'),
        ).toHaveLength(1);
        expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
        const edit = screen
          .getByRole("button", { name: "Edit model Exact model", exact: true })
          .element()
          .getBoundingClientRect();
        expect(edit.width).toBeGreaterThanOrEqual(40);
        expect(edit.height).toBeGreaterThanOrEqual(40);
        await screen.getByLabelText("Display name", { exact: true }).fill("Updated model");
        await screen.getByRole("button", { name: "Save model", exact: true }).click();
        await expect.element(editor).not.toBeInTheDocument();
        expect(state.settings.modelServices[id]?.models.map((model) => model.id)).toEqual([
          "Vendor/Exact",
          "next",
        ]);
        expect(state.settings.modelServices[id]?.models[0]?.name).toBe("Updated model");
        expect(state.discover).not.toHaveBeenCalled();
        expect(state.testModel).not.toHaveBeenCalled();
      } finally {
        await page.viewport(originalWidth, originalHeight);
      }
    },
  );

  it("opens new-model fields before the catalog and keeps failed edits local", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model", exact: true }).click();
    const added = screen.getByRole("form", { name: "Add model", exact: true });
    await expect.element(added).toBeVisible();
    expect(added.element().closest("[data-model-row]")).toBeNull();
    expect(added.element().nextElementSibling?.querySelector("[data-model-row]")).not.toBeNull();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.getByRole("button", { name: "Edit model Exact model", exact: true }).click();
    state.save.mockResolvedValueOnce({ _tag: "Failure", cause: {} });
    await screen.getByLabelText("Display name", { exact: true }).fill("Unsaved name");
    await screen.getByRole("button", { name: "Save model", exact: true }).click();
    const editor = screen.getByRole("form", { name: "Edit model Exact model", exact: true });
    await expect.element(editor).toBeVisible();
    expect(editor.element().querySelector('[role="alert"]')).not.toBeNull();
    expect(state.settings.modelServices[id]?.models[0]?.name).toBe("Exact model");
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(editor).not.toBeInTheDocument();
  });

  it.each([390, 1280])(
    "clears the selected service catalog only after confirmation at %spx",
    async (width) => {
      const other = ModelServiceId.make("other");
      const models = [
        { ...configured.models[0]!, source: "manual" as const },
        { id: "discovered", source: "discovered" as const, capabilities: null },
      ];
      setup({ [id]: { ...configured, models }, [other]: { ...configured, name: "Other" } });
      const originalWidth = window.innerWidth,
        originalHeight = window.innerHeight;
      await page.viewport(width, 850);
      try {
        await using screen = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        await screen.getByRole("button", { name: "Clear models", exact: true }).click();
        const dialog = page.getByRole("alertdialog");
        await expect.element(dialog).toBeVisible();
        expect(state.save).not.toHaveBeenCalled();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect.element(dialog).not.toBeInTheDocument();
        expect(state.settings.modelServices[id]?.models).toEqual(models);
        await screen.getByRole("button", { name: "Clear models", exact: true }).click();
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: "Clear models", exact: true })
          .click();
        await expect.element(dialog).not.toBeInTheDocument();
        expect(state.save).toHaveBeenCalledOnce();
        expect(state.save.mock.calls[0]![0].input.patch.modelServices[id]).toEqual({
          ...configured,
          models: [],
        });
        expect(state.settings.modelServices[other]).toEqual({ ...configured, name: "Other" });
        await expect
          .element(screen.getByText("Fetch models or add them manually before binding an agent."))
          .toBeVisible();
        expect(state.discover).not.toHaveBeenCalled();
        expect(state.testModel).not.toHaveBeenCalled();
        expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
      } finally {
        await page.viewport(originalWidth, originalHeight);
      }
    },
  );

  it("unbinds agents on clear-all and protects stale confirmations and read-only scopes", async () => {
    setup({ [id]: configured });
    state.settings = {
      ...state.settings,
      providerInstances: {
        [ProviderInstanceId.make("bound")]: {
          driver: ProviderDriverKind.make("omo"),
          displayName: "Bound OMO",
          modelService: { serviceId: id, modelIds: [] },
        },
      },
    };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Clear models", exact: true }).click();
    await expect
      .element(
        page.getByText(
          "These agents have no other models from this service and will be unbound from it: Bound OMO.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Clear models", exact: true })
      .click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.save.mock.calls[0]![0].input.patch.providerInstances).toEqual({
      [ProviderInstanceId.make("bound")]: {
        driver: ProviderDriverKind.make("omo"),
        displayName: "Bound OMO",
      },
    });
    setup({ [id]: configured });
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Clear models", exact: true }).click();
    await act(() => {
      state.settings = {
        ...state.settings,
        modelServices: { [id]: { ...configured, revision: configured.revision + 1 } },
      };
      notify();
    });
    await expect
      .element(
        page.getByRole("alertdialog").getByRole("button", { name: "Clear models", exact: true }),
      )
      .toBeDisabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    state.manage = false;
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Clear models", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Edit model Exact model", exact: true }))
      .not.toBeInTheDocument();
    expect(state.save).not.toHaveBeenCalled();
  });

  it("retains the catalog and clear dialog when saving fails", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    state.save.mockRejectedValueOnce(new Error("controlled clear failure"));
    await screen.getByRole("button", { name: "Clear models", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Clear models", exact: true })
      .click();
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The model service operation failed.");
    expect(state.settings.modelServices[id]).toEqual(configured);
  });

  it("keeps direct editing and clear confirmation usable in Chinese with long model names at 320px", async () => {
    const longName = "VendorModelName".repeat(12);
    setup({ [id]: { ...configured, models: [{ ...configured.models[0]!, name: longName }] } });
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const preference = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    await page.viewport(320, 812);
    setLanguagePreference("zh");
    try {
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await screen.getByRole("button", { name: `编辑模型 ${longName}`, exact: true }).click();
      const editor = screen.getByRole("form", { name: `编辑模型 ${longName}`, exact: true });
      await expect.element(editor).toBeVisible();
      expect(editor.element().closest("[data-model-row]")?.getAttribute("data-model-row")).toBe(
        "Vendor/Exact",
      );
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(320);
      await screen.getByRole("button", { name: "取消", exact: true }).click();
      await screen.getByRole("button", { name: "清空模型", exact: true }).click();
      await expect.element(page.getByRole("alertdialog")).toBeVisible();
      await expect.element(page.getByText("清空全部 1 个模型？", { exact: true })).toBeVisible();
      expect(
        page.getByRole("alertdialog").element().getBoundingClientRect().width,
      ).toBeLessThanOrEqual(320);
      expect(state.save).not.toHaveBeenCalled();
    } finally {
      setLanguagePreference(parseLanguagePreference(preference));
      if (preference === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(originalWidth, originalHeight);
    }
  });

  it.each([
    { modelIds: ["Vendor/Exact", "Vendor/Keep"] },
    { modelIds: [], defaultModel: "Vendor/Exact" },
  ])("updates an explicitly bound agent when its model is deleted: %j", async (binding) => {
    setup({
      [id]: {
        ...configured,
        models: [...configured.models, { id: "Vendor/Keep", capabilities: null }],
      },
    });
    state.settings = {
      ...state.settings,
      providerInstances: {
        [ProviderInstanceId.make("work")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Work Claude",
          modelService: { serviceId: id, ...binding },
        },
      },
    };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    await expect
      .element(
        page.getByText("This also updates the model bindings of these agents: Work Claude.", {
          exact: true,
        }),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    const patch = state.save.mock.calls[0]![0].input.patch;
    expect(patch.modelServices[id].models.map((model: { id: string }) => model.id)).toEqual([
      "Vendor/Keep",
    ]);
    expect(patch.providerInstances[ProviderInstanceId.make("work")].modelService).toEqual({
      serviceId: id,
      modelIds: binding.modelIds.length ? ["Vendor/Keep"] : [],
      ...("defaultModel" in binding ? { defaultModel: "Vendor/Keep" } : {}),
    });
  });

  it.each(["agentModels", "categoryModels"])(
    "clears OMO %s references when their model is deleted",
    async (field) => {
      setup({
        [id]: {
          ...configured,
          models: [...configured.models, { id: "Vendor/Keep", capabilities: null }],
        },
      });
      state.settings = {
        ...state.settings,
        providerInstances: {
          [ProviderInstanceId.make("omo-work")]: {
            driver: ProviderDriverKind.make("omo"),
            displayName: "Work OMO",
            modelService: { serviceId: id, modelIds: [] },
            config: { [field]: { custom_role: "cox/Vendor/Exact" } },
          },
        },
      };
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await requestModelDeletion(screen);
      await expect
        .element(
          page.getByText("This also updates the model bindings of these agents: Work OMO.", {
            exact: true,
          }),
        )
        .toBeVisible();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      expect(
        state.save.mock.calls[0]![0].input.patch.providerInstances[
          ProviderInstanceId.make("omo-work")
        ].config[field],
      ).toEqual({});
    },
  );

  it("rechecks bindings and access while the deletion confirmation is open", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    await act(() => {
      state.settings = {
        ...state.settings,
        providerInstances: {
          [ProviderInstanceId.make("work")]: {
            driver: ProviderDriverKind.make("pi"),
            modelService: { serviceId: id, modelIds: [] },
          },
        },
      };
      notify();
    });
    const unbindNotice =
      "These agents have no other models from this service and will be unbound from it: work.";
    await expect.element(page.getByText(unbindNotice, { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
    await act(() => {
      state.settings = { ...state.settings, providerInstances: {} };
      notify();
    });
    await expect.element(page.getByText(unbindNotice, { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
    state.manage = false;
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await expect.element(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    expect(state.save).not.toHaveBeenCalled();
  });

  it("keeps the model and confirmation after a failed save and permits retry", async () => {
    setup({ [id]: configured });
    state.save.mockRejectedValueOnce(new Error("controlled deletion failure"));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await requestModelDeletion(screen);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The model service operation failed.");
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
    await expect.element(screen.getByText("Exact model", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models).toEqual([]);
  });

  it("uses one save action and only fetches models when the connection changes", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Save changes", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Save and fetch models", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Refresh models", exact: true }))
      .toBeEnabled();
    await screen.getByLabelText("Service name", { exact: true }).fill("Renamed API");
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.discover).not.toHaveBeenCalled();
    await screen.getByLabelText("API key", { exact: true }).fill("replacement-key");
    await expect
      .element(screen.getByRole("button", { name: "Save and fetch models", exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
    expect(state.save).toHaveBeenCalledTimes(2);
    expect(state.discover).toHaveBeenCalledWith({
      environmentId,
      input: { serviceId: id, preview: true },
    });
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
  });

  it("shows the selected service clearly and switches editors from the service picker", async () => {
    const backupId = ModelServiceId.make("backup");
    setup({
      [id]: configured,
      [backupId]: {
        ...configured,
        name: "Backup API",
        baseUrl: "https://backup.test/v1",
        models: [],
      },
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("group", { name: "Configured model services" }))
      .toBeVisible();
    const primary = screen.getByRole("button", { name: /^Shared API/ });
    const backup = screen.getByRole("button", { name: /^Backup API/ });
    await expect.element(primary).toHaveAttribute("aria-pressed", "true");
    await expect.element(backup).toHaveAttribute("aria-pressed", "false");
    expect(primary.element().textContent).toContain("1 model");
    expect(backup.element().textContent).toContain("0 models");
    expect(primary.element().textContent).toContain("Current");
    expect(backup.element().textContent).not.toContain("Current");
    await expect
      .element(screen.getByRole("heading", { name: "Shared API", exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("https://models.test/v1", { exact: true })).toBeVisible();
    await backup.click();
    await expect.element(backup).toHaveAttribute("aria-pressed", "true");
    await expect.element(primary).toHaveAttribute("aria-pressed", "false");
    expect(backup.element().textContent).toContain("Current");
    expect(primary.element().textContent).not.toContain("Current");
    await expect
      .element(screen.getByRole("heading", { name: "Backup API", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByLabelText("API URL", { exact: true }))
      .toHaveValue("https://backup.test/v1");
  });

  it("wraps long service and model identifiers at phone widths", async () => {
    const serviceName = "service-with-an-extra-long-identifier-without-natural-breaks";
    const baseUrl =
      "https://gateway.example.test/v1/organizations/very-long-organization-identifier";
    const modelId = "gpt-very-long-model-identifier-without-natural-break-opportunities";
    setup({
      [id]: {
        ...configured,
        name: serviceName,
        baseUrl,
        models: [{ id: modelId, capabilities: null }],
      },
    });
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    await page.viewport(390, 844);
    try {
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      const pickerButton = screen.getByRole("button", { name: /^service-with-an-extra-long/ });
      await expect.element(pickerButton).toBeVisible();
      const pickerName = Array.from(pickerButton.element().querySelectorAll("span")).find(
        (span) => span.textContent === serviceName,
      );
      if (!pickerName) throw new Error("Missing service picker name");
      expect(pickerName.scrollWidth).toBeLessThanOrEqual(pickerName.clientWidth + 1);
      const heading = screen.getByRole("heading", { name: serviceName, exact: true });
      expect(heading.element().scrollWidth).toBeLessThanOrEqual(heading.element().clientWidth + 1);
      const url = screen.getByText(baseUrl, { exact: true });
      expect(url.element().scrollWidth).toBeLessThanOrEqual(url.element().clientWidth + 1);
      const modelIdText = screen.getByText(modelId, { exact: true });
      expect(modelIdText.element().scrollWidth).toBeLessThanOrEqual(
        modelIdText.element().clientWidth + 1,
      );
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(390);
    } finally {
      await page.viewport(originalWidth, originalHeight);
    }
  });

  it.each(["Move Shared API down", "Move Backup API up"] as const)(
    "persists phone-accessible service reordering with %s across remounts",
    async (actionLabel) => {
      const backupId = ModelServiceId.make("backup");
      setup({
        [id]: configured,
        [backupId]: {
          ...configured,
          name: "Backup API",
          baseUrl: "https://backup.test/v1",
          models: [],
        },
      });
      const originalWidth = window.innerWidth;
      const originalHeight = window.innerHeight;
      await page.viewport(390, 844);
      try {
        await using screen = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        const serviceOrder = () =>
          Array.from(
            document.querySelectorAll<HTMLElement>("[data-model-service-row]"),
            (element) => element.getAttribute("data-model-service-row"),
          );
        expect(serviceOrder()).toEqual([id, backupId]);
        await expect
          .element(screen.getByRole("button", { name: "Move Shared API up", exact: true }))
          .toBeDisabled();
        await expect
          .element(screen.getByRole("button", { name: "Move Backup API down", exact: true }))
          .toBeDisabled();

        const action = screen.getByRole("button", { name: actionLabel, exact: true });
        const box = action.element().getBoundingClientRect();
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(document.querySelector("[aria-label='Drag Shared API']")).toBeNull();
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
        await action.click();

        expect(state.save).toHaveBeenCalledWith({
          environmentId,
          input: { patch: { modelServiceOrder: [backupId, id] } },
        });
        expect(state.settings.modelServiceOrder).toEqual([backupId, id]);
        expect(serviceOrder()).toEqual([backupId, id]);

        await screen.unmount();
        await using _reopened = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        expect(serviceOrder()).toEqual([backupId, id]);
      } finally {
        await page.viewport(originalWidth, originalHeight);
      }
    },
  );

  it("keeps the remove-service action at least 44px tall on a phone", async () => {
    setup({ [id]: configured });
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    await page.viewport(390, 844);
    try {
      await using _screen = await render(
        <EnvironmentModelServices environmentId={environmentId} />,
      );
      const remove = _screen.getByRole("button", { name: "Remove service", exact: true });
      const box = remove.element().getBoundingClientRect();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    } finally {
      await page.viewport(originalWidth, originalHeight);
    }
  });

  it("deletes only confirmed failed models that are not required by agents", async () => {
    const models = [
      { id: "good", capabilities: null },
      { id: "bad", capabilities: null },
      { id: "bad-bound", capabilities: null },
    ];
    setup({ [id]: { ...configured, models } });
    state.settings = {
      ...state.settings,
      providerInstances: {
        [ProviderInstanceId.make("work")]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: { serviceId: id, modelIds: ["bad-bound"] },
        },
      },
    };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Test all models", exact: true }).click();
    const review = screen.getByRole("button", { name: "Review failed models (2)" });
    await expect.element(review).toBeEnabled();
    await review.click();
    const dialog = page.getByRole("alertdialog");
    const deletionList = dialog.getByRole("list", { name: "Models to delete" });
    await expect.element(deletionList).toBeVisible();
    expect(deletionList.element().textContent).toBe("bad");
    await expect
      .element(dialog.getByText("Keeping one model required by an agent binding."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(state.settings.modelServices[id]?.models).toEqual(models);
    await review.click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models.map((model) => model.id)).toEqual([
      "good",
      "bad-bound",
    ]);
  });

  it("does not offer tests with unsaved credentials or without management permission", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByLabelText("API key", { exact: true }).fill("unsaved-key");
    await expect
      .element(screen.getByRole("button", { name: "Test all models", exact: true }))
      .toBeDisabled();
    expect(state.testModel).not.toHaveBeenCalled();
  });
  it.each([
    ["Recovery budget (seconds)", "budgetMs", 600, "650", 650000],
    ["Response headers timeout (seconds)", "responseHeadersTimeoutMs", 300, "350", 350000],
    ["Maximum concurrent requests", "maxConcurrent", 5, "10", 10],
  ] as const)(
    "allows clearing and replacing %s without retaining zero",
    async (label, key, initial, replacement, saved) => {
      setup({ [id]: configured });
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await screen.getByText("Recovery limits and timing", { exact: true }).click();
      const input = screen.getByLabelText(label, { exact: true });
      await expect.element(input).toHaveValue(initial);
      await input.fill("0");
      await expect.element(input).toHaveValue(0);
      await input.fill("");
      await expect.element(input).toHaveValue(null);
      await input.fill(replacement);
      await screen.getByRole("button", { name: "Save changes", exact: true }).click();
      expect(state.save.mock.calls[0]![0].input.patch.modelServices[id].recovery[key]).toBe(saved);
    },
  );

  it("saves independent recovery switches, thresholds and shared limits", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(
        screen.getByRole("checkbox", {
          name: "Automatically retry temporary failures",
          exact: true,
        }),
      )
      .toBeChecked();
    await screen
      .getByRole("checkbox", { name: "Automatically retry temporary failures", exact: true })
      .click();
    await expect
      .element(screen.getByRole("checkbox", { name: "Respect 429 cooldown", exact: true }))
      .not.toBeInTheDocument();
    const retry429 = screen.getByRole("checkbox", {
      name: "Retry all 429 responses, including quota limits",
      exact: true,
    });
    await expect.element(retry429).not.toBeChecked();
    await retry429.click();
    await screen.getByText("Recovery limits and timing", { exact: true }).click();
    for (const name of [
      "Retry non-transient upstream errors (e.g. HTTP 400)",
      "Retry failed requests with upstream tools",
    ]) {
      await expect.element(screen.getByRole("checkbox", { name, exact: true })).toBeChecked();
      await screen.getByRole("checkbox", { name, exact: true }).click();
    }
    await expect
      .element(
        screen.getByRole("checkbox", {
          name: "Start backup requests when responses are slow",
          exact: true,
        }),
      )
      .toBeChecked();
    await screen.getByLabelText("Backup delay (seconds)", { exact: true }).fill("2");
    await screen.getByLabelText("Reasoning backup delay (seconds)", { exact: true }).fill("5");
    await screen.getByLabelText("Maximum attempts (including backups)", { exact: true }).fill("7");
    await screen.getByLabelText("Recovery budget (seconds)", { exact: true }).fill("60");
    await screen.getByLabelText("Response headers timeout (seconds)", { exact: true }).fill("30");
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.save.mock.calls[0]![0].input.patch.modelServices[id].recovery).toEqual({
      retryEnabled: false,
      retryOn429: true,
      retryNonTransientErrors: false,
      retryToolRequests: false,
      hedgeEnabled: true,
      hedgeDelayMs: 2000,
      reasoningHedgeDelayMs: 5000,
      maxAttempts: 7,
      budgetMs: 60000,
      responseHeadersTimeoutMs: 30000,
      maxConcurrent: 5,
    });
  });
  it("localizes the non-transient retry switch and warning with live language changes", async () => {
    setup({
      [id]: { ...configured, recovery: { ...configured.recovery, retryNonTransientErrors: false } },
    });
    const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    setLanguagePreference("zh");
    try {
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await screen.getByText("恢复上限与等待时间", { exact: true }).click();
      const toggle = screen.getByRole("checkbox", {
        name: "重试非常规上游错误（如 HTTP 400）",
        exact: true,
      });
      await expect.element(toggle).not.toBeChecked();
      await toggle.click();
      await expect.element(screen.getByText(/需开启自动重试。在开始输出前/)).toBeVisible();
      await expect
        .element(screen.getByText(/Requires automatic retries\./))
        .not.toBeInTheDocument();
      await act(() => setLanguagePreference("en"));
      await expect
        .element(
          screen.getByRole("checkbox", {
            name: "Retry non-transient upstream errors (e.g. HTTP 400)",
            exact: true,
          }),
        )
        .toBeChecked();
      await expect.element(screen.getByText(/Requires automatic retries\./)).toBeVisible();
      await screen.getByRole("button", { name: "Save changes", exact: true }).click();
      expect(
        state.save.mock.calls[0]![0].input.patch.modelServices[id].recovery.retryNonTransientErrors,
      ).toBe(true);
    } finally {
      setLanguagePreference(parseLanguagePreference(originalLanguage));
      if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    }
  });
  it.each([
    { width: 320, language: "zh" as const, desktop: false },
    { width: 390, language: "en" as const, desktop: false },
    { width: 1280, language: "zh" as const, desktop: true },
  ])("fits the editor at $widthpx", async ({ width, language, desktop }) => {
    setup({ [id]: { ...configured, name: "newapi" } });
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    await page.viewport(width, 812);
    setLanguagePreference(language);
    try {
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      for (const label of language === "zh"
        ? ["服务名称", "API 地址", "API 密钥", "API 协议"]
        : ["Service name", "API URL", "API key", "API protocol"]) {
        const element = screen.getByText(label, { exact: true }).element();
        expect(Number.parseFloat(getComputedStyle(element).fontSize)).toBeGreaterThanOrEqual(12);
      }
      const picker = screen.getByRole("group", {
        name: language === "zh" ? "已配置的模型服务" : "Configured model services",
      });
      expect(picker.element().scrollWidth).toBeLessThanOrEqual(picker.element().clientWidth);
      expect(
        screen
          .getByRole("button", { name: /^newapi/ })
          .element()
          .getBoundingClientRect().height,
      ).toBeGreaterThanOrEqual(44);
      const fetchButton = screen
        .getByRole("button", {
          name: language === "zh" ? "保存更改" : "Save changes",
          exact: true,
        })
        .element()
        .getBoundingClientRect();
      expect(width < 640 ? fetchButton.width : fetchButton.right).toBeGreaterThan(250);
      if (desktop) {
        const name = screen.getByLabelText("服务名称", { exact: true }).element();
        const protocols = screen.getByText("API 协议", { exact: true }).element();
        const nameBox = name.getBoundingClientRect();
        const protocolBox = protocols.getBoundingClientRect();
        expect(protocolBox.left).toBeGreaterThan(nameBox.right);
        expect(Math.abs(protocolBox.top - nameBox.top)).toBeLessThan(40);
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
      const sync = screen
        .getByRole("button", {
          name:
            language === "zh"
              ? "从 models.dev 同步价格和参数"
              : "Sync prices and metadata from models.dev",
        })
        .element();
      const toolbar = screen
        .getByRole("heading", { name: /^Models \(|^模型（|^模型 \(/ })
        .element().parentElement;
      if (!toolbar) throw new Error("Missing model toolbar");
      expect(sync.getBoundingClientRect().right).toBeLessThanOrEqual(
        toolbar.getBoundingClientRect().right,
      );
      await requestModelDeletion(screen, "Exact model", language);
      const confirmation = page.getByRole("alertdialog").element();
      expect(confirmation.scrollWidth).toBeLessThanOrEqual(confirmation.clientWidth);
      expect(confirmation.getBoundingClientRect().right).toBeLessThanOrEqual(width);
      await page
        .getByRole("button", { name: language === "zh" ? "取消" : "Cancel", exact: true })
        .click();
    } finally {
      setLanguagePreference(parseLanguagePreference(originalLanguage));
      if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(originalWidth, originalHeight);
    }
  });

  it("fills metadata for existing models without saving or rediscovering the connection", async () => {
    setup({ [id]: { ...configured, models: [{ id: "gpt-5", capabilities: null }] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect.element(screen.getByText("GPT-5", { exact: true })).toBeVisible();
    await screen
      .getByRole("button", { name: "Sync prices and metadata from models.dev", exact: true })
      .click();
    expect(state.save).not.toHaveBeenCalled();
    expect(state.discover).toHaveBeenCalledWith({
      environmentId,
      input: { serviceId: id, metadataOnly: true },
    });
  });
  it("saves one centralized connection before fetching its models for the selected environment", async () => {
    setup();
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model service", exact: true }).click();
    await screen.getByLabelText("Service name", { exact: true }).fill("New API");
    await screen.getByLabelText("API URL", { exact: true }).fill("https://models.test/v1");
    await screen.getByLabelText("API key", { exact: true }).fill("replacement-test-key");
    await screen.getByText("Additional request headers", { exact: true }).click();
    await screen
      .getByLabelText("Request headers JSON", { exact: true })
      .fill('{"x-private":"private-header-value"}');
    await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
    expect(state.save).toHaveBeenCalledOnce();
    const saved = state.save.mock.calls[0]![0];
    expect(saved.environmentId).toBe(environmentId);
    const entries = Object.entries(saved.input.patch.modelServices) as Array<
      [string, ModelServiceConfig]
    >;
    expect(entries[0]![1]).toMatchObject({
      name: "New API",
      baseUrl: "https://models.test/v1",
      apiKey: "replacement-test-key",
      protocol: "openai-chat",
    });
    const serviceId = ModelServiceId.make(entries[0]![0]);
    expect(state.discover).toHaveBeenCalledWith({
      environmentId,
      input: { serviceId, preview: true },
    });
    expect(state.settings.modelServices[serviceId]?.models).toEqual([]);
    await page
      .getByRole("checkbox", { name: "Import model Discovered model", exact: true })
      .click();
    await page.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
    await expect.element(screen.getByText("Discovered model", { exact: true })).toBeVisible();
    expect(state.settings.modelServices[serviceId]?.models.map((model) => model.id)).toEqual([
      "New/Model",
    ]);
    await expect.element(screen.getByLabelText("API key", { exact: true })).toHaveValue("");
    expect(
      (
        screen
          .getByLabelText("Request headers JSON", { exact: true })
          .element() as HTMLTextAreaElement
      ).value,
    ).not.toContain("private-header-value");
    expect(screen.container.textContent).not.toContain("replacement-test-key");
  });

  it("keeps unchecked existing model metadata when importing a new model", async () => {
    const originalPrice = { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 3 };
    setup({
      [id]: {
        ...configured,
        models: [{ ...configured.models[0]!, modelsDevPrice: originalPrice }],
      },
    });
    state.discover.mockImplementationOnce(async () => {
      const service = state.settings.modelServices[id]!;
      return {
        _tag: "Success",
        value: {
          revision: service.revision,
          fingerprint: "changed-upstream-preview",
          discoveredAt: "2026-11-09T00:00:00Z",
          models: [
            {
              ...configured.models[0]!,
              name: "Upstream renamed model",
              modelsDevPrice: { inputCostPerMillionTokens: 99, outputCostPerMillionTokens: 100 },
            },
            {
              id: "New/Model",
              name: "Discovered model",
              capabilities: null,
              source: "discovered",
            },
          ],
        },
      };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Import models", exact: true });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Import model Upstream renamed model" }))
      .not.toBeChecked();
    await dialog
      .getByRole("checkbox", { name: "Import model Discovered model", exact: true })
      .click();
    const search = dialog.getByRole("searchbox", { name: "Search models" });
    await search.fill("no such model");
    await expect.element(dialog.getByText("No models match your search.")).toBeVisible();
    await dialog.getByRole("button", { name: "Clear search" }).click();
    await expect.element(search).toHaveFocus();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Import model Discovered model" }))
      .toBeChecked();
    await dialog.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
    await expect.element(screen.getByText(/Context: 128[,.]?000/)).toBeVisible();
    expect(state.discover).toHaveBeenCalledTimes(2);
    expect(state.discover).toHaveBeenLastCalledWith({
      environmentId,
      input: { serviceId: id, metadataOnly: true, metadataModelIds: ["New/Model"] },
    });
    const models = state.settings.modelServices[id]?.models;
    expect(models?.map((model) => model.id)).toEqual(["Vendor/Exact", "New/Model"]);
    expect(models?.[0]).toEqual({ ...configured.models[0], modelsDevPrice: originalPrice });
  });

  it.each(["import", "metadata"] as const)(
    "keeps the selection recoverable when %s fails",
    async (failure) => {
      setup({ [id]: configured });
      if (failure === "import") state.save.mockRejectedValueOnce(new Error("Import failed"));
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
      const dialog = page.getByRole("alertdialog", { name: "Import models", exact: true });
      await dialog
        .getByRole("checkbox", { name: "Import model Discovered model", exact: true })
        .click();
      if (failure === "metadata")
        state.discover.mockRejectedValueOnce(new Error("Catalog unavailable"));
      await dialog.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
      if (failure === "import") {
        await expect
          .element(dialog.getByRole("alert"))
          .toHaveTextContent("The model service operation failed.");
        expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
        expect(state.discover).toHaveBeenCalledOnce();
      } else {
        await expect.element(dialog).not.toBeInTheDocument();
        await expect.element(screen.getByRole("alert")).toBeVisible();
        await expect.element(screen.getByText("Discovered model", { exact: true })).toBeVisible();
        await expect
          .element(
            screen.getByRole("button", {
              name: "Sync prices and metadata from models.dev",
              exact: true,
            }),
          )
          .toBeEnabled();
      }
    },
  );

  it("adds model metadata without guessing unknown capabilities or losing a stored secret", async () => {
    setup({ [id]: { ...configured, models: [] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model", exact: true }).click();
    await screen.getByLabelText("Model ID", { exact: true }).fill("Vendor/Case");
    await screen.getByLabelText("Context window", { exact: true }).fill("96000");
    await screen.getByRole("button", { name: "Save model", exact: true }).click();
    const next = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(next.apiKey).toBe("••••••");
    expect(next.models[0]).toMatchObject({
      id: "Vendor/Case",
      capabilities: { contextWindow: 96000 },
      source: "manual",
    });
    expect(next.models[0].capabilities.supportsImages).toBeUndefined();
    expect(next.models[0].capabilities.optionDescriptors).toBeUndefined();
    expect(next.models[0].supportsTools).toBeUndefined();
    await expect.element(screen.getByText("Vendor/Case", { exact: true }).first()).toBeVisible();
  });

  it.each([
    { width: 320, language: "zh" as const },
    { width: 390, language: "en" as const },
  ])("edits explicit service tiers for Fast routing at $widthpx", async ({ width, language }) => {
    setup({ [id]: configured });
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    await page.viewport(width, 812);
    setLanguagePreference(language);
    try {
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await openModelActions(screen, "Exact model", language);
      await page
        .getByRole("menuitem", { name: language === "zh" ? "编辑" : "Edit", exact: true })
        .click();
      const field = screen.getByLabelText(language === "zh" ? "服务优先级档位" : "Service tiers", {
        exact: true,
      });
      await expect.element(field).toHaveValue("");
      await field.fill("default，priority, priority");
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
      await screen
        .getByRole("button", { name: language === "zh" ? "保存模型" : "Save model", exact: true })
        .click();
      const next = decodeService(state.save.mock.calls[0]![0].input.patch.modelServices[id]);
      expect(next.models[0]?.capabilities?.optionDescriptors).toEqual([
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "priority", label: "Fast" },
          ],
        },
      ]);
    } finally {
      setLanguagePreference(parseLanguagePreference(originalLanguage));
      if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(originalWidth, originalHeight);
    }
  });

  it.each([
    { width: 320, language: "zh" as const },
    { width: 390, language: "en" as const },
  ])(
    "edits reasoning levels at $widthpx without losing model metadata",
    async ({ width, language }) => {
      const speed = { id: "fastMode", label: "Fast Mode", type: "boolean" as const };
      setup({
        [id]: {
          ...configured,
          models: [
            {
              ...configured.models[0]!,
              capabilities: {
                contextWindow: 64000,
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select",
                    currentValue: "high",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "high", label: "High", description: "Deep thought", isDefault: true },
                    ],
                  },
                  speed,
                ],
              },
            },
          ],
        },
      });
      const originalWidth = window.innerWidth;
      const originalHeight = window.innerHeight;
      const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(width, 812);
      setLanguagePreference(language);
      try {
        await using screen = await render(
          <EnvironmentModelServices environmentId={environmentId} />,
        );
        await openModelActions(screen, "Exact model", language);
        await page
          .getByRole("menuitem", { name: language === "zh" ? "编辑" : "Edit", exact: true })
          .click();
        const input = screen.getByLabelText(
          language === "zh" ? "思考强度档位" : "Reasoning levels",
          { exact: true },
        );
        await expect.element(input).toHaveValue("low, high");
        await input.fill("low，high, max, ultra, ultra");
        expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
        await screen
          .getByRole("button", { name: language === "zh" ? "保存模型" : "Save model", exact: true })
          .click();
        const next = decodeService(state.save.mock.calls[0]![0].input.patch.modelServices[id]);
        expect(next.models[0]?.source).toBe("manual");
        expect(next.models[0]?.capabilities).toEqual({
          contextWindow: 64000,
          optionDescriptors: [
            speed,
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              currentValue: "high",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High", description: "Deep thought", isDefault: true },
                { id: "max", label: "max" },
                { id: "ultra", label: "ultra" },
              ],
            },
          ],
        });
      } finally {
        setLanguagePreference(parseLanguagePreference(originalLanguage));
        if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
        await page.viewport(originalWidth, originalHeight);
      }
    },
  );

  it.each(["ultra", ""])(
    "removes stale reasoning defaults when levels change to '%s'",
    async (levels) => {
      setup({
        [id]: {
          ...configured,
          models: [
            {
              ...configured.models[0]!,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select",
                    currentValue: "high",
                    options: [{ id: "high", label: "High", isDefault: true }],
                  },
                ],
              },
            },
          ],
        },
      });
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await openModelActions(screen, "Exact model");
      await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
      await screen.getByLabelText("Reasoning levels", { exact: true }).fill(levels);
      await screen.getByRole("button", { name: "Save model", exact: true }).click();
      const next = state.save.mock.calls[0]![0].input.patch.modelServices[id];
      expect(next.models[0].capabilities.optionDescriptors).toEqual(
        levels
          ? [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [{ id: "ultra", label: "ultra" }],
              },
            ]
          : [],
      );
    },
  );

  it("keeps the previous catalog after discovery failure and permits retry", async () => {
    setup({ [id]: configured });
    state.discover.mockRejectedValueOnce(new Error("test failure"));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The model service operation failed.");
    await expect.element(screen.getByText("Exact model", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    expect(state.discover).toHaveBeenCalledTimes(2);
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
    await page
      .getByRole("checkbox", { name: "Import model Discovered model", exact: true })
      .click();
    await page.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
    await expect.element(screen.getByText("Discovered model", { exact: true })).toBeVisible();
    expect(state.settings.modelServices[id]?.models.map((model) => model.id)).toEqual([
      "Vendor/Exact",
      "New/Model",
    ]);
  });

  it("discards a pending preview when the fetch is cancelled", async () => {
    setup({ [id]: configured });
    type PreviewResult = {
      _tag: "Success";
      value: {
        revision: number;
        discoveredAt: string;
        models: Array<{ id: string; capabilities: null; source: "discovered" }>;
      };
    };
    let resolvePreview: ((result: PreviewResult) => void) | undefined;
    const pending = new Promise<PreviewResult>((resolve) => {
      resolvePreview = resolve;
    });
    state.discover.mockImplementationOnce(() => pending);
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Fetching models from Shared API…");
    await screen.getByRole("button", { name: "Cancel fetch", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Refresh models", exact: true }))
      .toBeEnabled();
    await act(async () => {
      resolvePreview?.({
        _tag: "Success",
        value: {
          revision: 0,
          discoveredAt: "2026-11-09T00:00:00Z",
          models: [{ id: "New/Model", capabilities: null, source: "discovered" }],
        },
      });
    });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.settings.modelServices[id]?.models).toEqual(configured.models);
    expect(state.save).not.toHaveBeenCalled();
  });

  it("marks previously discovered models unavailable when the gateway returns none", async () => {
    setup({
      [id]: {
        ...configured,
        models: [{ ...configured.models[0]!, source: "discovered", available: true }, manualModel],
      },
    });
    state.discover.mockImplementationOnce(async () => ({
      _tag: "Success",
      value: { revision: 0, discoveredAt: "2026-11-09T00:00:00Z", models: [] },
    }));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    await page.getByRole("button", { name: "Mark models unavailable (1)", exact: true }).click();
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.settings.modelServices[id]?.models[0]?.available).toBe(false);
    expect(state.settings.modelServices[id]?.models[1]).toEqual(manualModel);
    expect(state.discover).toHaveBeenCalledOnce();
  });

  it("requires unbinding before removal and enforces read-only provider access", async () => {
    setup({ [id]: configured });
    state.settings = {
      ...state.settings,
      providerInstances: {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          modelService: { serviceId: id, modelIds: [] },
        },
      },
    };
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Remove service", exact: true }))
      .toBeDisabled();
    state.manage = false;
    await screen.rerender(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Save changes", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByLabelText("API URL", { exact: true })).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: /^Delete model / }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /^Model actions for / }))
      .not.toBeInTheDocument();
    expect(state.save).not.toHaveBeenCalled();
  });
});

describe("agent model service binding", () => {
  it("prunes only deselected model and removed source aliases in the editor", async () => {
    const other = ModelServiceId.make("other");
    setup({
      [id]: { ...configured, models: [...configured.models, { id: "remove", capabilities: null }] },
      [other]: { ...configured, name: "Backup" },
    });
    const backup = { serviceId: other, modelIds: [], modelAliases: { "Vendor/Exact": "shared" } };
    const keep = { id: "first", model: { serviceId: id, modelId: "Vendor/Exact" } };
    const alternate = { id: "second", model: { serviceId: other, modelId: "Vendor/Exact" } };
    const update = vi.fn();
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{
          driver: ProviderDriverKind.make("codex"),
          modelService: {
            routingMode: "model",
            modelIds: [],
            sources: [
              {
                serviceId: id,
                modelIds: ["Vendor/Exact", "remove"],
                modelAliases: { "Vendor/Exact": "shared", remove: "gone" },
              },
              backup,
            ],
            legacyAliases: [
              keep,
              alternate,
              { id: "old", model: { serviceId: id, modelId: "remove" } },
            ],
          },
        }}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await screen.getByRole("checkbox", { name: /remove/i }).click();
    const apply = screen.getByRole("button", { name: "Apply model service" });
    await apply.click();
    expect(update.mock.calls[0]![0].modelService).toEqual({
      routingMode: "model",
      modelIds: [],
      sources: [
        { serviceId: id, modelIds: ["Vendor/Exact"], modelAliases: { "Vendor/Exact": "shared" } },
        backup,
      ],
      legacyAliases: [keep, alternate],
    });
    await screen.getByRole("button", { name: "Remove model source Shared API" }).click();
    await apply.click();
    expect(update.mock.calls[1]![0].modelService).toEqual({
      routingMode: "model",
      modelIds: [],
      sources: [backup],
      legacyAliases: [alternate],
    });
  });
  it("explains why the only configured connection cannot be added again on mobile", async () => {
    setup({ [id]: configured });
    const { innerWidth, innerHeight } = window;
    await page.viewport(390, 844);
    try {
      await using screen = await render(
        <ModelServiceBindingSection
          environmentId={environmentId}
          instance={{
            driver: ProviderDriverKind.make("codex"),
            modelService: { modelIds: [], sources: [{ serviceId: id, modelIds: [] }] },
          }}
          readOnly={false}
          onUpdate={vi.fn()}
        />,
      );
      await expect
        .element(screen.getByText("All configured model services have been added."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("combobox", { name: "Add model source", exact: true }))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("link", { name: "Manage model services" }))
        .toBeVisible();
    } finally {
      await page.viewport(innerWidth, innerHeight);
    }
  });

  it("explains which unbound connections must be configured before adding them", async () => {
    const disabled = ModelServiceId.make("disabled");
    const legacy = ModelServiceId.make("legacy");
    const empty = ModelServiceId.make("empty");
    setup({
      [disabled]: { ...configured, name: "Disabled API", enabled: false },
      [legacy]: decodeService({
        name: "Legacy API",
        baseUrl: "https://legacy.test",
        protocols: ["openai-chat", "anthropic-messages"],
        models: [{ id: "Vendor/Exact" }],
      }),
      [empty]: { ...configured, name: "Empty API", models: [] },
    });
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{ driver: ProviderDriverKind.make("codex") }}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    for (const reason of [
      "No model services are available to add.",
      "Disabled API · Connection disabled",
      "Legacy API · Split this connection by protocol first",
      "Empty API · No available models for agents",
    ]) {
      await expect.element(screen.getByText(reason, { exact: true })).toBeVisible();
    }
  });

  it("offers a plugin connection without protocols without requiring a legacy split", async () => {
    const gatewayId = ModelServiceId.make("gateway");
    setup({
      [gatewayId]: decodeService({
        name: "Gateway API",
        baseUrl: "",
        driver: {
          kind: "plugin:acme",
          config: { endpoint: "https://gateway.acme.test" },
          secrets: {},
        },
        models: [
          {
            id: "Vendor/Exact",
            name: "Exact model",
            capabilities: { contextWindow: 64000 },
          },
        ],
      }),
    });
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{ driver: ProviderDriverKind.make("codex") }}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await screen
      .getByRole("combobox", { name: "Connection", exact: true })
      .selectOptions(gatewayId);
    await expect
      .element(screen.getByRole("checkbox", { name: "Use all compatible models", exact: true }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("button", { name: "Apply model service", exact: true }))
      .toBeEnabled();
  });

  it("groups new routes, persists priority and policies and keeps a surviving default", async () => {
    const second = ModelServiceId.make("second");
    setup({
      [id]: configured,
      [second]: {
        ...configured,
        name: "Backup",
        models: [{ ...configured.models[0]!, id: "other" }],
      },
    });
    const update = vi.fn();
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{ driver: ProviderDriverKind.make("codex") }}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await screen.getByRole("combobox", { name: "Connection", exact: true }).selectOptions(id);
    await screen.getByRole("combobox", { name: "Add model source" }).selectOptions(second);
    await screen.getByText("Model aliases", { exact: true }).nth(1).click();
    await screen.getByRole("textbox", { name: "Logical ID for other" }).fill("Vendor/Exact");
    await expect.element(screen.getByText("Sources: 2")).toBeVisible();
    await expect.element(screen.getByText("Shared API → Backup (other)")).toBeVisible();
    const model = screen.getByRole("combobox", { name: "Default model" });
    await model.selectOptions("Vendor/Exact");
    await screen.getByRole("button", { name: "Move Backup up" }).click();
    await expect.element(screen.getByText("Backup (other) → Shared API")).toBeVisible();
    await expect.element(model).toHaveValue("Vendor/Exact");
    const retry = screen.getByRole("checkbox", { name: "Retry on the next source" });
    const paid = screen.getByRole("checkbox", {
      name: "Allow switching after quota exhaustion (may incur charges)",
    });
    await expect.element(retry).toBeChecked();
    await expect.element(paid).not.toBeChecked();
    await retry.click();
    await expect.element(paid).toBeDisabled();
    await retry.click();
    await paid.click();
    const policy = screen.getByRole("combobox", { name: "Model capabilities" });
    await expect.element(policy).toHaveValue("primary");
    await policy.selectOptions("common");
    await screen.getByRole("button", { name: "Apply model service" }).click();
    expect(update.mock.calls[0]![0].modelService).toEqual({
      modelIds: [],
      routingMode: "model",
      failoverEnabled: true,
      allowPaidFallback: true,
      capabilityPolicy: "common",
      sources: [
        { serviceId: second, modelIds: [], modelAliases: { other: "Vendor/Exact" } },
        { serviceId: id, modelIds: [] },
      ],
      defaultModelRef: { serviceId: second, modelId: "other" },
    });
    await screen.getByRole("button", { name: "Remove model source Backup" }).click();
    await expect.element(model).toHaveValue("Vendor/Exact");
    await screen.getByRole("button", { name: "Apply model service" }).click();
    expect(update.mock.calls[1]![0].modelService.defaultModelRef).toEqual({
      serviceId: id,
      modelId: "Vendor/Exact",
    });
  });

  it("migrates the default and OMO roles and collapses duplicate fallbacks only after consent", async () => {
    const second = ModelServiceId.make("second");
    setup({ [id]: configured, [second]: { ...configured, name: "Backup" } });
    const binding = {
      modelIds: [],
      sources: [
        { serviceId: id, modelIds: [] },
        { serviceId: second, modelIds: [] },
      ] as const,
      defaultModelRef: { serviceId: second, modelId: "Vendor/Exact" },
    };
    const firstSlug = `cox/${modelServiceRuntimeId(binding, { serviceId: id, modelId: "Vendor/Exact" })}`;
    const secondSlug = `cox/${modelServiceRuntimeId(binding, binding.defaultModelRef)}`;
    const update = vi.fn();
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{
          driver: ProviderDriverKind.make("omo"),
          modelService: binding,
          config: {
            agentModels: { explore: secondSlug },
            categoryModels: { deep: firstSlug },
            agentFallbacks: { explore: [firstSlug] },
            categoryFallbacks: { quick: [firstSlug, secondSlug] },
          },
        }}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await expect.element(screen.getByText("Model routes")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Model aliases")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Group models by ID" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Default model" }))
      .toHaveValue("Vendor/Exact");
    expect(update).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(update.mock.calls[0]![0]).toMatchObject({
      modelService: {
        routingMode: "model",
        defaultModelRef: { serviceId: id, modelId: "Vendor/Exact" },
      },
      config: {
        agentModels: { explore: "cox/Vendor/Exact" },
        categoryModels: { deep: "cox/Vendor/Exact" },
        agentFallbacks: { explore: [] },
        categoryFallbacks: { quick: ["cox/Vendor/Exact"] },
      },
    });
  });

  it("saves two legacy model sources and a source-qualified default for matching upstream IDs", async () => {
    const secondId = ModelServiceId.make("other");
    setup({
      [id]: configured,
      [secondId]: {
        ...configured,
        baseUrl: "https://second.test",
        protocol: "anthropic-messages",
      },
    });
    const update = vi.fn();
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{
          driver: ProviderDriverKind.make("codex"),
          modelService: { modelIds: [], sources: [{ serviceId: id, modelIds: [] }] },
        }}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await screen
      .getByRole("combobox", { name: "Add model source", exact: true })
      .selectOptions(secondId);
    const binding = {
      modelIds: [],
      sources: [
        { serviceId: id, modelIds: [] },
        { serviceId: secondId, modelIds: [] },
      ] as const,
    };
    const defaultModelRef = { serviceId: secondId, modelId: "Vendor/Exact" };
    const defaultModel = screen.getByRole("combobox", { name: "Default model" });
    await expect
      .element(defaultModel.getByRole("option", { name: "Shared API · models.test · Exact model" }))
      .toHaveValue(modelServiceRuntimeId(binding, { serviceId: id, modelId: "Vendor/Exact" }));
    await expect
      .element(defaultModel.getByRole("option", { name: "Shared API · second.test · Exact model" }))
      .toHaveValue(modelServiceRuntimeId(binding, defaultModelRef));
    await defaultModel.selectOptions(modelServiceRuntimeId(binding, defaultModelRef));
    await screen.getByRole("button", { name: "Apply model service", exact: true }).click();
    expect(update.mock.calls[0]![0].modelService).toEqual({ ...binding, defaultModelRef });
    await screen.rerender(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={update.mock.calls[0]![0]}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await screen
      .getByRole("button", { name: "Remove model source Shared API · second.test", exact: true })
      .click();
    await expect.element(defaultModel).toHaveValue("");
    await screen.getByRole("button", { name: "Apply model service", exact: true }).click();
    expect(update.mock.calls[1]![0].modelService).toEqual({
      modelIds: [],
      sources: [{ serviceId: id, modelIds: [] }],
    });
  });

  it("shows both sources when assigning the same upstream model to an OMO role", async () => {
    const secondId = ModelServiceId.make("other");
    setup({
      [id]: configured,
      [secondId]: { ...configured, name: "Second API", protocol: "anthropic-messages" },
    });
    const binding = {
      modelIds: [],
      sources: [
        { serviceId: id, modelIds: [] },
        { serviceId: secondId, modelIds: [] },
      ] as const,
    };
    const update = vi.fn().mockResolvedValue(true);
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{ driver: ProviderDriverKind.make("omo"), modelService: binding }}
        readOnly={false}
        onUpdate={update}
      />,
    );
    await screen.getByRole("button", { name: "Customize specialized tasks" }).click();
    await screen.getByRole("button", { name: /^Model for explore: / }).click();
    const role = page.getByRole("combobox", { name: "explore", exact: true });
    const first = `cox/${modelServiceRuntimeId(binding, { serviceId: id, modelId: "Vendor/Exact" })}`;
    const second = `cox/${modelServiceRuntimeId(binding, { serviceId: secondId, modelId: "Vendor/Exact" })}`;
    await expect
      .element(role.getByRole("option", { name: "Shared API · Exact model" }))
      .toHaveValue(first);
    await expect
      .element(role.getByRole("option", { name: "Second API · Exact model" }))
      .toHaveValue(second);
    await role.selectOptions(second);
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(update.mock.calls[0]![0].config.agentModels.explore).toBe(second);
  });

  it.each(["codex", "claudeAgent"])(
    "binds a %s instance and restores its preserved independent configuration when unbound",
    async (driver) => {
      setup({ [id]: configured });
      const update = vi.fn();
      const instance: ProviderInstanceConfig = {
        driver: ProviderDriverKind.make(driver),
        config: { binaryPath: "custom-codex", baseUrl: "https://independent.test/v1" },
      };
      await using screen = await render(
        <ModelServiceBindingSection
          environmentId={environmentId}
          instance={instance}
          readOnly={false}
          onUpdate={update}
        />,
      );
      const select = screen.getByRole("combobox", { name: "Connection", exact: true });
      await act(async () => {
        const element = select.element() as HTMLSelectElement;
        element.value = id;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await screen
        .getByRole("checkbox", { name: "Use all compatible models", exact: true })
        .click();
      await expect.element(screen.getByText("Protocol conversion", { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "Apply model service", exact: true }).click();
      const bound = update.mock.calls[0]![0] as ProviderInstanceConfig;
      expect(bound.modelService).toEqual({
        routingMode: "model",
        modelIds: [],
        sources: [{ serviceId: id, modelIds: ["Vendor/Exact"] }],
      });
      expect(bound.config).toEqual(instance.config);
      await screen.rerender(
        <ModelServiceBindingSection
          environmentId={environmentId}
          instance={bound}
          readOnly={false}
          onUpdate={update}
        />,
      );
      await screen
        .getByRole("button", { name: "Remove model source Shared API", exact: true })
        .click();
      await screen.getByRole("button", { name: "Apply model service", exact: true }).click();
      expect(update.mock.calls[1]![0]).toEqual(instance);
    },
  );

  it("does not offer centralized binding to a closed agent backend", async () => {
    setup({ [id]: configured });
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={environmentId}
        instance={{ driver: ProviderDriverKind.make("cursor") }}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Apply model service", exact: true }))
      .not.toBeInTheDocument();
  });
});

it("previews a legacy protocol split before sending its saved revision", async () => {
  setup({
    [id]: decodeService({
      name: "Legacy gateway",
      baseUrl: "https://models.test",
      revision: 7,
      protocols: ["openai-responses", "anthropic-messages"],
      models: [
        { id: "gpt-fixture", name: "GPT fixture" },
        { id: "claude-fixture", name: "Claude fixture" },
      ],
    }),
  });
  await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
  await screen.getByRole("button", { name: "Preview protocol split" }).click();
  const preview = screen.getByRole("alertdialog", { name: "Split model service by protocol" });
  await expect.element(preview.getByText("OpenAI Responses (1)", { exact: true })).toBeVisible();
  await expect.element(preview.getByText("Anthropic Messages (1)", { exact: true })).toBeVisible();
  expect(state.save).not.toHaveBeenCalled();
  await preview.getByRole("button", { name: "Split model service", exact: true }).click();
  expect(state.save).toHaveBeenCalledWith({
    environmentId,
    input: { patch: { splitModelService: { serviceId: id, revision: 7 } } },
  });
});

describe("model service plugins", () => {
  it.each(["empty", "quota-only"])("hides plugin controls for a %s catalog", async (catalog) => {
    setup();
    const plugins = catalog === "empty" ? [] : [{ ...plugin, capabilities: ["usage.snapshot"] }];
    state.plugin.mockResolvedValue({ _tag: "Success", value: { plugins } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model service", exact: true }).click();
    await expect.element(screen.getByLabelText("API key", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByLabelText("Service type", { exact: true }))
      .not.toBeInTheDocument();
    expect(state.plugin).toHaveBeenCalledWith({ environmentId, input: { action: "list" } });
  });

  it("keeps missing driver settings without offering an empty picker", async () => {
    setup({ [id]: routedService });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(
        screen.getByText(
          "This installed plugin is not available. Its saved settings will be kept.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByLabelText("Service type", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText("Installed plugin", { exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.save.mock.calls[0]?.[0].input.patch.modelServices[id].driver).toEqual(
      routedService.driver,
    );
  });

  it("retries a failed plugin list without losing static edits", async () => {
    setup();
    state.plugin
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ _tag: "Success", value: { plugins: [plugin] } });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model service", exact: true }).click();
    const name = screen.getByLabelText("Service name", { exact: true });
    await name.fill("My service");
    await expect
      .element(screen.getByLabelText("Service type", { exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await expect
      .element(screen.getByLabelText("Service type", { exact: true }))
      .toHaveValue("static");
    await expect.element(name).toHaveValue("My service");
  });

  it("selects an installed plugin, shows permissions and schema fields, and saves the driver", async () => {
    setup();
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Add model service", exact: true }).click();
    await screen.getByLabelText("Service name", { exact: true }).fill("Acme API");
    await screen.getByLabelText("Service type", { exact: true }).selectOptions("plugin");
    const picker = screen.getByLabelText("Installed plugin", { exact: true });
    await expect.element(picker.getByRole("option", { name: "Acme Gateway" })).toHaveValue("acme");
    await picker.selectOptions("acme");
    const advanced = screen.getByText("Advanced connection settings", { exact: true });
    await expect.element(advanced).toBeVisible();
    expect(advanced.element().closest("details")?.open).toBe(false);
    await advanced.click();
    const permissions = screen.getByText("Plugin permissions", { exact: true });
    expect(permissions.element().closest("details")?.open).toBe(false);
    await permissions.click();
    await expect
      .element(screen.getByLabelText("API protocol", { exact: true }))
      .toHaveValue("auto");
    await expect
      .element(screen.getByRole("button", { name: "Preview protocol split", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("checkbox", { name: "api.acme.test:8443", exact: true }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("checkbox", { name: "api.acme.test:8443", exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("checkbox", { name: "ACME_TOKEN", exact: true }))
      .toBeChecked();
    await expect.element(screen.getByText("Gateway endpoint", { exact: true })).toBeVisible();
    await expect.element(screen.getByLabelText("Mode", { exact: true })).toHaveValue("custom");
    await screen.getByLabelText("Mode", { exact: true }).selectOptions("basic");
    await expect
      .element(screen.getByLabelText("Custom token", { exact: true }))
      .not.toBeInTheDocument();
    await screen.getByLabelText("Mode", { exact: true }).selectOptions("custom");
    await expect.element(screen.getByLabelText("Custom token", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByLabelText("Advanced label", { exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("checkbox", { name: "Advanced mode", exact: true }).click();
    await expect.element(screen.getByLabelText("Advanced label", { exact: true })).toBeVisible();
    const orderedLabels = [
      "Region",
      "Endpoint",
      "Retries",
      "Mode",
      "Custom token",
      "Advanced mode",
      "Advanced label",
      "Plugin secret",
      "Masked secret",
    ];
    for (let index = 0; index < orderedLabels.length - 1; index += 1) {
      const left = screen.getByText(orderedLabels[index]!, { exact: true }).element();
      const right = screen.getByText(orderedLabels[index + 1]!, { exact: true }).element();
      expect(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    await screen.getByLabelText("Endpoint", { exact: true }).fill("https://gateway.acme.test");
    await screen.getByLabelText("Retries", { exact: true }).fill("4");
    await screen.getByLabelText("Custom token", { exact: true }).fill("custom-token");
    await screen.getByLabelText("Advanced label", { exact: true }).fill("details");
    const secret = screen.getByLabelText("Plugin secret", { exact: true });
    await secret.fill("top-secret");
    (secret.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
    await expect
      .element(page.getByRole("alertdialog", { name: "Import models", exact: true }))
      .toBeVisible();
    const [serviceId, saved] = Object.entries(
      state.save.mock.calls[0]![0].input.patch.modelServices,
    )[0] as [string, ModelServiceConfig];
    expect(saved).toMatchObject({
      name: "Acme API",
      baseUrl: "",
      driver: {
        kind: "plugin:acme",
        config: {
          region: "us",
          endpoint: "https://gateway.acme.test",
          retries: 4,
          mode: "custom",
          customToken: "custom-token",
          advanced: true,
          advancedLabel: "details",
        },
        secrets: { apiSecret: "top-secret" },
      },
    });
    expect(saved).not.toHaveProperty("protocol");
    expect(saved).not.toHaveProperty("protocols");
    expect(saved).not.toHaveProperty("authCommand");
    expect(saved).not.toHaveProperty("authHeaderMode");
    expect(
      state.settings.modelServices[ModelServiceId.make(serviceId)]?.driver?.secrets.apiSecret,
    ).toBe("••••••");
    expect(screen.container.textContent).not.toContain("top-secret");
  });

  it("preserves driver data, secrets and per-model routes when editing and switching plugins", async () => {
    setup({ [id]: routedService });
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list")
        return { _tag: "Success", value: { plugins: [plugin, otherPlugin] } };
      if (input.action === "auth.status")
        return { _tag: "Success", value: { auth: { status: "authenticated" } } };
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByLabelText("Endpoint", { exact: true }))
      .toHaveValue("https://gateway.acme.test");
    await expect.element(screen.getByLabelText("Plugin secret", { exact: true })).toHaveValue("");
    await expect
      .element(screen.getByRole("textbox", { name: "Masked secret reference", exact: true }))
      .toHaveValue("op://vault/item/key");
    await screen.getByLabelText("Service name", { exact: true }).fill("Renamed Acme");
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    const saved = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(saved).toMatchObject({
      name: "Renamed Acme",
      baseUrl: "",
      driver: {
        kind: "plugin:acme",
        config: {
          endpoint: "https://gateway.acme.test",
          region: "eu",
          extra: { nested: true },
        },
        secrets: {
          apiSecret: "••••••",
          maskedSecret: { provider: "personal", reference: "op://vault/item/key" },
        },
      },
      models: [
        {
          id: "Vendor/Routed",
          baseUrl: "https://route.acme.test/v1",
          protocols: ["gemini"],
        },
      ],
    });
    expect(saved).not.toHaveProperty("protocol");
    expect(saved).not.toHaveProperty("protocols");
    expect(state.discover).not.toHaveBeenCalled();

    await openModelActions(screen, "Routed model");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editor = screen.getByRole("form", { name: "Edit model Routed model", exact: true });
    await editor.getByLabelText("Display name", { exact: true }).fill("Renamed route");
    await editor.getByRole("button", { name: "Save model", exact: true }).click();
    expect(state.settings.modelServices[id]?.models[0]).toMatchObject({
      name: "Renamed route",
      baseUrl: "https://route.acme.test/v1",
      protocols: ["gemini"],
    });

    await screen.getByLabelText("Installed plugin", { exact: true }).selectOptions("other");
    await expect
      .element(screen.getByLabelText("Endpoint", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByLabelText("Other mode", { exact: true })).toHaveValue("fast");
    await expect
      .element(screen.getByLabelText("Plugin secret", { exact: true }))
      .not.toBeInTheDocument();
    const otherToken = screen.getByLabelText("Other token", { exact: true });
    await otherToken.fill("other-secret");
    (otherToken.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
    const switched = state.save.mock.calls.at(-1)![0].input.patch.modelServices[id];
    expect(switched?.driver).toEqual({
      kind: "plugin:other",
      config: { otherMode: "fast" },
      secrets: { otherToken: "other-secret" },
    });
    expect(switched?.models[0]).toMatchObject({
      name: "Renamed route",
      baseUrl: "https://route.acme.test/v1",
      protocols: ["gemini"],
    });
    expect(switched?.driver?.config).not.toHaveProperty("endpoint");
    expect(switched?.driver?.config).not.toHaveProperty("extra");
    expect(switched?.driver?.secrets).not.toHaveProperty("apiSecret");
    expect(switched?.driver?.secrets).not.toHaveProperty("maskedSecret");
  });

  it("preserves driver data and per-model routes when importing discovered models", async () => {
    setup({ [id]: routedService });
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      if (input.action === "auth.status")
        return { _tag: "Success", value: { auth: { status: "authenticated" } } };
      return { _tag: "Success", value: {} };
    });
    state.discover.mockImplementationOnce(async () => ({
      _tag: "Success",
      value: {
        revision: 0,
        discoveredAt: "2026-11-09T00:00:00Z",
        fingerprint: "preview-fingerprint",
        models: [
          {
            id: "Vendor/Routed",
            name: "Updated from plugin",
            capabilities: null,
            source: "discovered" as const,
          },
          {
            id: "Vendor/New",
            name: "New plugin model",
            capabilities: null,
            source: "discovered" as const,
          },
        ],
      },
    }));
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await screen.getByRole("button", { name: "Refresh models", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Import models", exact: true });
    await dialog
      .getByRole("checkbox", { name: "Import model Updated from plugin", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Import selected models (1)", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    const service = state.settings.modelServices[id];
    expect(service?.driver).toEqual(routedService.driver);
    expect(service?.models[0]).toMatchObject({
      id: "Vendor/Routed",
      name: "Updated from plugin",
      baseUrl: "https://route.acme.test/v1",
      protocols: ["gemini"],
    });
  });

  it("masks plugin secrets and preserves secret provider references", async () => {
    const reference = { provider: "personal", reference: "op://vault/item/key" };
    setup({
      [id]: decodeService({
        name: "Reference API",
        baseUrl: "",
        driver: {
          kind: "plugin:acme",
          config: { endpoint: "https://gateway.acme.test", region: "us" },
          secrets: { apiSecret: reference },
        },
        models: [],
      }),
    });
    state.settings = {
      ...state.settings,
      secretProviders: {
        [SecretProviderId.make("personal")]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Personal",
          config: { account: "me" },
        },
      },
    };
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      if (input.action === "auth.status")
        return { _tag: "Success", value: { auth: { status: "authenticated" } } };
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("textbox", { name: "Plugin secret reference", exact: true }))
      .toHaveValue("op://vault/item/key");
    await expect
      .element(screen.getByRole("combobox", { name: "Plugin secret source", exact: true }))
      .toBeVisible();
    await screen.getByLabelText("Service name", { exact: true }).fill("Reference API 2");
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    const saved = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(saved.driver?.secrets.apiSecret).toEqual(reference);
    expect(screen.container.textContent).not.toContain("op://vault/item/key");
  });

  it("refreshes saved plugin options without losing selections and saves priorities as arrays", async () => {
    setup({
      [id]: decodeService({
        name: "Routes",
        driver: { kind: "plugin:acme", config: { routes: ["a", "b"], blocked: ["old"] } },
      }),
    });
    const routes: ModelServicePluginInfo = {
      ...plugin,
      capabilities: ["request.prepare", "config.options"],
      configSchema: {
        type: "object",
        properties: {
          blocked: {
            type: "array",
            widget: "multi-select",
            optionsSource: "dynamic",
            title: "Block list",
            section: "Filters",
          },
          routes: {
            type: "array",
            widget: "ordered-list",
            enum: ["a", "b", "c"],
            title: "Priority",
          },
        },
      },
    };
    let reads = 0;
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [routes] } };
      reads++;
      return {
        _tag: "Success",
        value: {
          options: [
            { value: "1", label: "First", badge: "Pro", description: "Billing" },
            { value: "2", label: "Second", disabled: true },
            ...(reads > 1 ? [{ value: "3", label: "Third" }] : []),
          ],
        },
      };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const filters = screen.getByText("Filters", { exact: true });
    await expect.element(filters).toBeVisible();
    expect(filters.element().closest("details")?.open).toBe(false);
    await filters.click();
    const first = screen.getByRole("checkbox", { name: "First", exact: true });
    await first.click();
    await expect
      .element(screen.getByRole("checkbox", { name: "Second", exact: true }))
      .toBeDisabled();
    await expect.element(screen.getByText("Pro", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Billing", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Refresh options" }).click();
    await screen.getByRole("checkbox", { name: "Third", exact: true }).click();
    await expect.element(first).toBeChecked();
    await screen.getByRole("button", { name: "Move b up" }).click();
    await expect.element(screen.getByRole("button", { name: "Move b up" })).toBeDisabled();
    await screen.getByRole("button", { name: "Save and fetch models" }).click();
    expect(state.plugin).toHaveBeenCalledWith({
      environmentId,
      input: { action: "config.options", serviceId: id, field: "blocked" },
    });
    expect(state.save.mock.calls[0]![0].input.patch.modelServices[id].driver.config).toEqual({
      blocked: ["old", "1", "3"],
      routes: ["b", "a"],
    });
  });

  it("places auth above plugin fields, honors hidden settings and preserves drafts on channel refresh", async () => {
    const discoveringPlugin: ModelServicePluginInfo = {
      ...plugin,
      capabilities: ["request.prepare", "channels.discover", "auth.status", "auth.loginBegin"],
      connectionFields: {
        baseUrl: "hidden",
        modelsPath: "hidden",
        protocols: "hidden",
        headers: "hidden",
      },
    };
    const service = decodeService({
      ...routedService,
      enabled: true,
      baseUrl: "https://hidden.acme.test/v1",
      modelsPath: "/internal/models",
      protocols: ["gemini"],
      headers: { "X-Hidden": "••••••" },
      models: [],
    });
    setup({ [id]: service });
    let channelReads = 0;
    const europe = {
      id: "europe",
      name: "Europe",
      models: [{ id: "Vendor/Routed", name: "Routed model", capabilities: null }],
    };
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list")
        return { _tag: "Success", value: { plugins: [discoveringPlugin] } };
      if (input.action === "auth.status")
        return {
          _tag: "Success",
          value: {
            auth: {
              status: "authenticated",
              expiresAt: "2031-01-01T00:00:00.000Z",
              summary: {
                account: "Team account",
                site: "Acme EU",
                availableChannels: 1,
                totalChannels: 1,
              },
            },
          },
        };
      if (input.action === "channels.discover") {
        channelReads += 1;
        return {
          _tag: "Success",
          value: {
            channels:
              channelReads === 1
                ? [europe]
                : [europe, { id: "america", name: "America", models: [], defaultEnabled: false }],
          },
        };
      }
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const auth = screen.getByRole("group", { name: "Plugin sign-in", exact: true });
    await expect.element(auth.getByText("Authenticated", { exact: true })).toBeVisible();
    await expect.element(auth.getByText("Team account · Acme EU", { exact: true })).toBeVisible();
    expect(auth.element().querySelector("time")?.getAttribute("datetime")).toBe(
      "2031-01-01T00:00:00.000Z",
    );
    const name = screen.getByLabelText("Service name", { exact: true });
    const endpoint = screen.getByLabelText("Endpoint", { exact: true });
    expect(
      name.element().compareDocumentPosition(auth.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      auth.element().compareDocumentPosition(endpoint.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect
      .element(screen.getByRole("link", { name: "Open verification link", exact: true }))
      .not.toBeInTheDocument();
    await screen.getByText("Advanced connection settings", { exact: true }).click();
    for (const label of ["API URL", "Model-list path", "API protocol", "Request headers JSON"]) {
      await expect.element(screen.getByLabelText(label, { exact: true })).not.toBeInTheDocument();
    }
    await expect
      .element(screen.getByText("Additional request headers", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Europe", { exact: true })).toBeVisible();
    const channelTable = screen.getByRole("region", {
      name: "Model service channels",
      exact: true,
    });
    await expect
      .element(channelTable.getByText("1 of 1 channels available", { exact: true }))
      .toBeVisible();
    const priority = screen.getByLabelText("Priority for Europe", { exact: true });
    await priority.fill("25");
    await endpoint.fill("https://draft.acme.test");
    await screen.getByRole("button", { name: "Refresh channels", exact: true }).click();
    await expect.element(screen.getByText("Channels refreshed.", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("America", { exact: true })).toBeVisible();
    await expect
      .element(channelTable.getByText("1 of 2 channels available", { exact: true }))
      .toBeVisible();
    await expect.element(priority).toHaveValue(25);
    await expect.element(endpoint).toHaveValue("https://draft.acme.test");
    expect(state.save).not.toHaveBeenCalled();
    const discoveries = state.plugin.mock.calls.filter(
      (call) => (call[0] as { input: { action: string } }).input.action === "channels.discover",
    );
    expect(discoveries).toHaveLength(2);
    for (const discovery of discoveries) {
      expect(discovery[0]).toEqual({
        environmentId,
        input: { action: "channels.discover", serviceId: id },
      });
    }
    await endpoint.fill(service.driver!.config.endpoint as string);
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    const saved = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(saved).toMatchObject({
      baseUrl: service.baseUrl,
      modelsPath: service.modelsPath,
      protocols: service.protocols,
      headers: service.headers,
      driver: service.driver,
      channelOverrides: { europe: { priority: 25 } },
    });
    expect(saved).not.toHaveProperty("staticChannels");
    expect(state.discover).not.toHaveBeenCalled();
  });

  it("only offers device confirmation after login begins and never sends a code", async () => {
    setup({ [id]: decodeService({ name: "Device", driver: { kind: "plugin:acme" } }) });
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      const status = input.action === "auth.loginBegin" ? "pending" : "authenticated";
      return {
        _tag: "Success",
        value: {
          auth: { status, verificationUrl: "https://login.acme.test/device", userCode: "DEVICE" },
        },
      };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const login = screen.getByRole("button", { name: "Sign in again", exact: true });
    const complete = screen.getByRole("button", { name: "I've authorized", exact: true });
    await expect.element(login).toBeVisible();
    expect(screen.container.textContent).not.toContain("DEVICE");
    expect(screen.container.textContent).not.toContain("Authorization code");
    await expect.element(complete).not.toBeInTheDocument();
    await login.click();
    await expect.element(complete).toBeVisible();
    await expect.element(screen.getByText("DEVICE", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Authorization code");
    await complete.click();
    await expect.element(login).toBeVisible();
    await expect.element(complete).not.toBeInTheDocument();
    expect(state.plugin).toHaveBeenCalledWith({
      environmentId,
      input: { action: "auth.loginComplete", serviceId: id },
    });
  });

  it("localizes plugin authorization code login", async () => {
    const authService = decodeService({
      name: "Auth API",
      baseUrl: "",
      driver: {
        kind: "plugin:acme",
        config: { endpoint: "https://gateway.acme.test", region: "us" },
        secrets: {},
      },
      models: [],
    });
    setup({ [id]: authService });
    state.plugin.mockImplementation(
      async ({ input }: { input: { action: string; serviceId?: string; code?: string } }) => {
        if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
        if (input.action === "auth.status")
          return {
            _tag: "Success",
            value: {
              auth: { status: "expired", expiresAt: "2030-01-01T00:00:00.000Z" },
            },
          };
        if (input.action === "auth.loginBegin")
          return {
            _tag: "Success",
            value: {
              auth: {
                status: "unauthenticated",
                requiresCode: true,
                verificationUrl: "https://login.acme.test/device",
                userCode: "ABCD-1234",
                message: "Enter this code to sign in",
              },
            },
          };
        if (input.action === "auth.loginComplete")
          return {
            _tag: "Success",
            value: {
              auth: {
                status: "authenticated",
                expiresAt: "2031-01-01T00:00:00.000Z",
              },
            },
          };
        return { _tag: "Success", value: {} };
      },
    );
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const expired = formatDateTimeTimestamp("2030-01-01T00:00:00.000Z", "locale");
    const renewed = formatDateTimeTimestamp("2031-01-01T00:00:00.000Z", "locale");
    await expect.element(screen.getByText(`Expires: ${expired}`, { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    const link = screen.getByRole("link", { name: "Open verification link", exact: true });
    await expect.element(link).toHaveAttribute("href", "https://login.acme.test/device");
    await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect.element(screen.getByText("ABCD-1234", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Enter this code to sign in", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Complete sign in", exact: true }))
      .toBeDisabled();
    await screen.getByLabelText("Authorization code", { exact: true }).fill("device-code");
    await screen.getByRole("button", { name: "Complete sign in", exact: true }).click();
    await expect.element(screen.getByText(`Expires: ${renewed}`, { exact: true })).toBeVisible();
    expect(screen.container.querySelector("form time")?.getAttribute("datetime")).toBe(
      "2031-01-01T00:00:00.000Z",
    );
    await expect
      .element(screen.getByRole("button", { name: "Sign in again", exact: true }))
      .toBeVisible();
    const completeCall = state.plugin.mock.calls.find((call) => {
      const args = call[0] as { input: { action: string } };
      return args.input.action === "auth.loginComplete";
    });
    expect(completeCall?.[0]).toEqual({
      environmentId,
      input: { action: "auth.loginComplete", serviceId: id, code: "device-code" },
    });
    const preference = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    try {
      await act(() => setLanguagePreference("zh"));
      await expect.element(screen.getByText("已认证", { exact: true })).toBeVisible();
      await expect
        .element(screen.getByLabelText("授权码", { exact: true }))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "完成登录", exact: true }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByText("插件权限", { exact: true })).toBeVisible();
      await screen.getByText("1 个主机 · 1 个环境变量", { exact: true }).click();
      await screen.getByText("高级连接设置", { exact: true }).click();
      const host = screen.getByRole("checkbox", { name: "api.acme.test:8443", exact: true });
      await expect.element(host).toBeChecked();
      await expect.element(host).toBeDisabled();
      await expect
        .element(screen.getByRole("checkbox", { name: "ACME_TOKEN", exact: true }))
        .toBeChecked();
      const zhProtocol = screen.getByLabelText("API 协议", { exact: true });
      await expect.element(zhProtocol).toHaveValue("auto");
      await expect
        .element(zhProtocol.getByRole("option", { name: "自动（按模型选择）", exact: true }))
        .toHaveValue("auto");
      await expect
        .element(screen.getByText("自动模式会优先使用每个模型声明或适配的协议。", { exact: true }))
        .toBeVisible();
      await expect.element(screen.getByText(`过期时间：${renewed}`, { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "重新登录", exact: true }).click();
      await expect
        .element(screen.getByRole("link", { name: "打开验证链接", exact: true }))
        .toHaveAttribute("href", "https://login.acme.test/device");
      await expect.element(screen.getByText("验证码: ABCD-1234", { exact: true })).toBeVisible();
      await expect.element(screen.getByText("ABCD-1234", { exact: true })).toBeVisible();
      await screen.getByLabelText("授权码", { exact: true }).fill("device-code");
      await screen.getByRole("button", { name: "完成登录", exact: true }).click();
      await expect.element(screen.getByText(`过期时间：${renewed}`, { exact: true })).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "重新登录", exact: true }))
        .toBeVisible();
    } finally {
      await act(() => setLanguagePreference(parseLanguagePreference(preference)));
      if (preference === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    }
  });

  it("does not read or offer sign-in for an unsaved plugin selection", async () => {
    const authService = decodeService({
      name: "Auth API",
      baseUrl: "",
      driver: {
        kind: "plugin:acme",
        config: { endpoint: "https://gateway.acme.test", region: "us" },
        secrets: {},
      },
      models: [],
    });
    setup({ [id]: authService });
    state.plugin.mockImplementation(
      async ({ input }: { input: { action: string; serviceId?: string } }) => {
        if (input.action === "list")
          return { _tag: "Success", value: { plugins: [plugin, otherAuthPlugin] } };
        if (input.action === "auth.status")
          return { _tag: "Success", value: { auth: { status: "authenticated" } } };
        return { _tag: "Success", value: {} };
      },
    );
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Sign in again", exact: true }))
      .toBeVisible();
    const authStatusCalls = () =>
      state.plugin.mock.calls.filter((call) => {
        const args = call[0] as { input: { action: string } };
        return args.input.action === "auth.status";
      });
    expect(authStatusCalls()).toHaveLength(1);
    await screen.getByLabelText("Installed plugin", { exact: true }).selectOptions("other");
    await expect.element(screen.getByLabelText("Other mode", { exact: true })).toHaveValue("fast");
    await expect
      .element(screen.getByRole("button", { name: "Sign in", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Sign in again", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Plugin sign-in", { exact: true }))
      .not.toBeInTheDocument();
    expect(authStatusCalls()).toHaveLength(1);
  });

  it("preserves an unknown saved driver kind when editing", async () => {
    setup({
      [id]: decodeService({
        name: "Custom runtime",
        baseUrl: "",
        driver: { kind: "custom-runtime", config: {}, secrets: {} },
        models: [],
      }),
    });
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByLabelText("Installed plugin", { exact: true }))
      .toHaveValue("custom-runtime");
    await expect
      .element(
        screen.getByText(
          "This installed plugin is not available. Its saved settings will be kept.",
          {
            exact: true,
          },
        ),
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Save changes", exact: true }).click();
    expect(state.save.mock.calls[0]![0].input.patch.modelServices[id]?.driver?.kind).toBe(
      "custom-runtime",
    );
  });

  it("does not render unsafe verification URLs or plugin HTML", async () => {
    const authService = decodeService({
      name: "Auth API",
      baseUrl: "",
      driver: {
        kind: "plugin:acme",
        config: { endpoint: "https://gateway.acme.test", region: "us" },
        secrets: {},
      },
      models: [],
    });
    setup({ [id]: authService });
    state.plugin.mockImplementation(async ({ input }: { input: { action: string } }) => {
      if (input.action === "list") return { _tag: "Success", value: { plugins: [plugin] } };
      if (input.action === "auth.status")
        return { _tag: "Success", value: { auth: { status: "unauthenticated" } } };
      if (input.action === "auth.loginBegin")
        return {
          _tag: "Success",
          value: {
            auth: {
              status: "unauthenticated",
              verificationUrl: "javascript:alert(1)",
              userCode: "<img src=x onerror=alert(1)>",
              message: "<b>plugin html</b>",
            },
          },
        };
      return { _tag: "Success", value: {} };
    });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    await expect
      .element(screen.getByRole("button", { name: "Sign in", exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect
      .element(screen.getByText("<img src=x onerror=alert(1)>", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("<b>plugin html</b>", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Open verification link", exact: true }))
      .not.toBeInTheDocument();
    expect(screen.container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("offers only static APIs and installed plugins and preserves header mode across languages", async () => {
    setup();
    state.plugin.mockResolvedValue({ _tag: "Success", value: { plugins: [plugin] } });
    const preference = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    try {
      setLanguagePreference("zh");
      await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
      await screen.getByRole("button", { name: "添加模型服务", exact: true }).click();
      await screen.getByLabelText("服务名称", { exact: true }).fill("Example API");
      const type = screen.getByLabelText("服务类型", { exact: true });
      await expect.element(type).toHaveValue("static");
      await expect
        .element(type.getByRole("option", { name: "静态 API", exact: true }))
        .toHaveValue("static");
      await expect
        .element(type.getByRole("option", { name: "已安装插件", exact: true }))
        .toHaveValue("plugin");
      expect(type.element().querySelectorAll("option")).toHaveLength(2);
      await screen.getByLabelText("API 地址", { exact: true }).fill("https://models.test/v1");
      const header = screen.getByLabelText("鉴权请求头", { exact: true });
      await expect
        .element(header.getByRole("option", { name: "默认（按协议决定）", exact: true }))
        .toHaveValue("default");
      await header.selectOptions("x-api-key");
      await act(() => setLanguagePreference("en"));
      await expect
        .element(screen.getByLabelText("Service name", { exact: true }))
        .toHaveValue("Example API");
      await expect
        .element(screen.getByLabelText("Service type", { exact: true }))
        .toHaveValue("static");
      await expect
        .element(screen.getByLabelText("API URL", { exact: true }))
        .toHaveValue("https://models.test/v1");
      await expect
        .element(screen.getByLabelText("Authentication header", { exact: true }))
        .toHaveValue("x-api-key");
      await expect.element(screen.getByLabelText("API key", { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
      const saved = Object.values(state.save.mock.calls[0]![0].input.patch.modelServices)[0]!;
      expect(saved).toMatchObject({
        name: "Example API",
        baseUrl: "https://models.test/v1",
        authHeaderMode: "x-api-key",
        protocol: "openai-chat",
      });
      expect(saved).not.toHaveProperty("driver");
    } finally {
      await act(() => setLanguagePreference(parseLanguagePreference(preference)));
      if (preference === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    }
  });

  it("saves an authentication header mode for static services", async () => {
    setup({ [id]: configured });
    await using screen = await render(<EnvironmentModelServices environmentId={environmentId} />);
    const header = screen.getByLabelText("Authentication header", { exact: true });
    await expect.element(header).toHaveValue("default");
    await header.selectOptions("bearer");
    await expect
      .element(screen.getByRole("button", { name: "Save and fetch models", exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Save and fetch models", exact: true }).click();
    const saved = state.save.mock.calls[0]![0].input.patch.modelServices[id];
    expect(saved).toMatchObject({ authHeaderMode: "bearer" });
    expect(saved).not.toHaveProperty("driver");
    expect(saved).not.toHaveProperty("authCommand");
  });
});
