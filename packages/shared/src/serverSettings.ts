import type { ModelPreferences } from "@t3tools/contracts/settings";
import {
  codexMcpToolApprovalKey,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  globalIdleCompaction,
  type IdleCompactionMode,
  isProviderAvailable,
  isProviderCheckoutInvestigationCapable,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  isProviderTextGenerationCapable,
  type McpServerName,
  type McpServerProjectOverride,
  type ModelSelection,
  type ModelServiceConfig,
  type ModelServiceModel,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  ProjectSettingsOverrides,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ServerSettings,
  type ServerSettingsPatch,
  withIdleCompaction,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { deepMerge } from "./Struct.ts";
import { fromLenientJson } from "./schemaJson.ts";
import { createModelSelection, readCustomModelEntries, resolveSelectableModel } from "./model.ts";
import {
  isModelServiceTargetAvailable,
  modelServiceDefaultRuntimeId,
  modelServiceLogicalId,
  modelServiceModelSlug,
  modelServiceReasoningDescriptor,
  modelServiceTargets,
  resolveModelServiceSelectionTarget,
} from "./modelServices.ts";
import * as Equal from "effect/Equal";
import {
  getBackgroundActivityBaseProfile,
  normalizeBackgroundActivitySettings,
  normalizeServerBackgroundActivitySettings,
  resolveBackgroundActivitySettings,
} from "./backgroundActivitySettings.ts";

// Only observability: a value the server migrates on load elsewhere in the file must not drop it.
const ServerObservabilitySettingsJson = fromLenientJson(
  Schema.Struct({ observability: ServerSettings.fields.observability }),
);
const decodeServerObservabilitySettingsJson = Schema.decodeUnknownOption(
  ServerObservabilitySettingsJson,
);

export function isModelSelectionProviderEnabled(
  settings: ServerSettings,
  selection: ModelSelection,
): boolean {
  const instanceConfig = Object.hasOwn(settings.providerInstances, selection.instanceId)
    ? settings.providerInstances[selection.instanceId]
    : undefined;
  return instanceConfig !== undefined && resolveProviderInstanceEnabled(instanceConfig);
}

const TEXT_GENERATION_FALLBACK_DRIVERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "cursorCli",
  "dsh",
  "grok",
  "muse",
  "pi",
  "omo",
  "omp",
  "opencode",
  "antigravity",
].map((driver) => ProviderDriverKind.make(driver));

export function textGenerationModelSelectionForInstance(
  settings: Pick<ServerSettings, "providerInstances" | "modelServices" | "defaultModelSelection">,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  selection?: ModelSelection,
  models?: ServerProvider["models"],
): ModelSelection | null {
  const instance = settings.providerInstances[instanceId];
  const binding = instance?.modelService;
  const threadDefault = settings.defaultModelSelection;
  const preferred = defaultTextGenerationModel(driver);
  if (binding) {
    if (binding.routingMode === "model" && selection?.instanceId === instanceId) {
      const target = resolveModelServiceSelectionTarget(settings, selection);
      if (target && target.id !== modelServiceLogicalId(binding, target.ref)) return selection;
    }
    const available = modelServiceTargets(settings.modelServices, binding)
      .filter(isModelServiceTargetAvailable)
      .map((model) => ({ ...model, slug: modelServiceModelSlug(driver, model.id) }));
    if (selection && available.some((model) => model.slug === selection.model)) return selection;
    const defaultRuntimeId = modelServiceDefaultRuntimeId(binding);
    const model =
      available.find((model) => model.id === defaultRuntimeId) ??
      available.find(
        (model) => threadDefault?.instanceId === instanceId && model.slug === threadDefault.model,
      ) ??
      available.find((model) => model.slug === preferred) ??
      available[0];
    if (!model) return null;
    const defaultReasoning = binding.defaultReasoning;
    const descriptor =
      defaultReasoning && model.id === (defaultRuntimeId ?? available[0]?.id)
        ? modelServiceReasoningDescriptor(driver, model.model.capabilities)
        : undefined;
    const defaultOptions =
      defaultReasoning && descriptor?.options.some((option) => option.id === defaultReasoning)
        ? [{ id: descriptor.id, value: defaultReasoning }]
        : undefined;
    return createModelSelection(instanceId, model.slug, defaultOptions);
  }
  if (
    selection &&
    (selection.model !== preferred ||
      !models?.length ||
      resolveSelectableModel(driver, selection.model, models) !== null)
  )
    return selection;
  const config = instance?.config as
    | { customModels?: unknown; model?: unknown; provider?: unknown; defaultReasoning?: unknown }
    | undefined;
  if (
    threadDefault?.instanceId === instanceId &&
    readCustomModelEntries(config?.customModels).some((entry) => entry.slug === threadDefault.model)
  ) {
    return threadDefault;
  }
  const configuredModel =
    typeof config?.model === "string" && config.model.trim()
      ? typeof config.provider === "string" &&
        config.provider.trim() &&
        !config.model.trim().startsWith(`${config.provider.trim()}/`)
        ? `${config.provider.trim()}/${config.model.trim()}`
        : config.model.trim()
      : undefined;
  const model =
    (configuredModel
      ? (resolveSelectableModel(driver, configuredModel, models ?? []) ??
        (!models?.length ? configuredModel : null))
      : null) ??
    resolveSelectableModel(driver, preferred, models ?? []) ??
    models?.find((model) => model.isDefault)?.slug ??
    models?.[0]?.slug ??
    preferred;
  const configuredReasoning =
    typeof config?.defaultReasoning === "string" && config.defaultReasoning.trim()
      ? config.defaultReasoning.trim()
      : undefined;
  const independentOptions =
    configuredReasoning && (driver === "omo" || driver === "pi" || driver === "omp")
      ? [{ id: "thinking", value: configuredReasoning }]
      : undefined;
  return createModelSelection(instanceId, model, independentOptions);
}

export function fallbackTextGenerationModelSelection(
  settings: Pick<ServerSettings, "providerInstances" | "modelServices" | "defaultModelSelection">,
  isEnabled: (
    instanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
    selection: ModelSelection,
  ) => boolean,
  options?: {
    readonly includeConfiguredInstances?: boolean;
    readonly providers?: ReadonlyArray<ServerProvider>;
  },
): ModelSelection | null {
  const { providerInstances } = settings;
  const preferred = settings.defaultModelSelection;
  const preferredInstance = preferred && providerInstances[preferred.instanceId];
  const configured = options?.includeConfiguredInstances
    ? Object.entries(providerInstances).flatMap(([instanceId, instance]) =>
        TEXT_GENERATION_FALLBACK_DRIVERS.includes(instance.driver)
          ? [[ProviderInstanceId.make(instanceId), instance.driver] as const]
          : [],
      )
    : [];
  const candidates = [
    ...(options?.includeConfiguredInstances &&
    preferredInstance &&
    TEXT_GENERATION_FALLBACK_DRIVERS.includes(preferredInstance.driver)
      ? [[preferred.instanceId, preferredInstance.driver] as const]
      : []),
    ...configured.toSorted(
      (left, right) =>
        TEXT_GENERATION_FALLBACK_DRIVERS.indexOf(left[1]) -
          TEXT_GENERATION_FALLBACK_DRIVERS.indexOf(right[1]) ||
        Number(right[0] === defaultInstanceIdForDriver(right[1])) -
          Number(left[0] === defaultInstanceIdForDriver(left[1])),
    ),
    ...TEXT_GENERATION_FALLBACK_DRIVERS.map(
      (driver) => [defaultInstanceIdForDriver(driver), driver] as const,
    ),
  ];
  for (const [instanceId, driver] of candidates) {
    const configuredInstance = providerInstances[instanceId];
    if (configuredInstance && configuredInstance.driver !== driver) continue;
    const models = options?.providers?.find(
      (provider) => provider.instanceId === instanceId,
    )?.models;
    const selection = textGenerationModelSelectionForInstance(
      settings,
      instanceId,
      driver,
      undefined,
      models,
    );
    if (selection && isEnabled(instanceId, driver, selection)) return selection;
    for (const model of models ?? []) {
      if (model.slug === selection?.model) continue;
      const candidate = createModelSelection(instanceId, model.slug);
      if (
        textGenerationModelSelectionForInstance(settings, instanceId, driver, candidate, models)
          ?.model === model.slug &&
        isEnabled(instanceId, driver, candidate)
      )
        return candidate;
    }
  }
  return null;
}

export function resolveTextGenerationModelSelection(
  settings: ServerSettings,
  isEnabled: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => boolean = (
    instanceId,
  ) =>
    settings.providerInstances[instanceId] !== undefined &&
    resolveProviderInstanceEnabled(settings.providerInstances[instanceId]),
): ModelSelection | null {
  const selection = settings.textGenerationModelSelection;
  const instance = settings.providerInstances[selection.instanceId];
  const driver = instance?.driver ?? ProviderDriverKind.make(selection.instanceId);
  if (
    !instance?.modelService &&
    Equal.equals(selection, DEFAULT_SERVER_SETTINGS.textGenerationModelSelection)
  ) {
    const configured = fallbackTextGenerationModelSelection(
      settings,
      (instanceId, driver) =>
        settings.providerInstances[instanceId]?.modelService !== undefined &&
        isEnabled(instanceId, driver),
      { includeConfiguredInstances: true },
    );
    if (configured) return configured;
  }
  if (isEnabled(selection.instanceId, driver) && instance?.driver !== "acpRegistry") {
    const resolved = textGenerationModelSelectionForInstance(
      settings,
      selection.instanceId,
      driver,
      selection,
    );
    if (resolved) {
      if (
        !instance &&
        Equal.equals(selection, DEFAULT_SERVER_SETTINGS.textGenerationModelSelection)
      ) {
        return (
          fallbackTextGenerationModelSelection(
            settings,
            (instanceId, driver) =>
              Object.hasOwn(settings.providerInstances, instanceId) &&
              isEnabled(instanceId, driver),
            { includeConfiguredInstances: true },
          ) ?? resolved
        );
      }
      return resolved;
    }
  }
  return fallbackTextGenerationModelSelection(settings, isEnabled, {
    includeConfiguredInstances: true,
  });
}

export function defaultTextGenerationModel(driver: ProviderDriverKind): string {
  return (
    DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver] ??
    DEFAULT_MODEL_BY_PROVIDER[driver] ??
    DEFAULT_TEXT_GENERATION_MODEL
  );
}

export function resolveSourceControlWriterModelSelection(
  settings: ServerSettings,
  providers: ReadonlyArray<ServerProvider> | undefined,
  projectId: ProjectId | null,
): ModelSelection {
  const selection = settings.sourceControlWriterModelSelection;
  if (
    !selection ||
    !resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId)
  ) {
    return settings.textGenerationModelSelection;
  }
  if (providers === undefined) {
    return selection;
  }

  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return provider?.enabled === true &&
    isProviderAvailable(provider) &&
    isProviderTextGenerationCapable(provider)
    ? selection
    : settings.textGenerationModelSelection;
}

export function resolveReviewGuideModelSelection(
  settings: ServerSettings,
  providers: ReadonlyArray<ServerProvider> | undefined,
  projectId: ProjectId | null,
): ModelSelection {
  const selection = settings.reviewGuideModelSelection;
  if (
    selection &&
    resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId)
  ) {
    const provider = providers?.find((candidate) => candidate.instanceId === selection.instanceId);
    if (
      providers === undefined ||
      (provider?.enabled === true &&
        isProviderAvailable(provider) &&
        isProviderTextGenerationCapable(provider) &&
        isProviderCheckoutInvestigationCapable(provider))
    ) {
      return selection;
    }
  }
  return resolveSourceControlWriterModelSelection(settings, providers, projectId);
}

export interface PersistedServerObservabilitySettings {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
  readonly otlpLogsUrl: string | undefined;
}

function normalizePersistedServerSettingString(
  value: string | null | undefined,
): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function extractPersistedServerObservabilitySettings(input: {
  readonly observability?: {
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
    readonly otlpLogsUrl?: string;
  };
}): PersistedServerObservabilitySettings {
  return {
    otlpTracesUrl: normalizePersistedServerSettingString(input.observability?.otlpTracesUrl),
    otlpMetricsUrl: normalizePersistedServerSettingString(input.observability?.otlpMetricsUrl),
    otlpLogsUrl: normalizePersistedServerSettingString(input.observability?.otlpLogsUrl),
  };
}

export function parsePersistedServerObservabilitySettings(
  raw: string,
): PersistedServerObservabilitySettings {
  const decoded = decodeServerObservabilitySettingsJson(raw);
  if (Option.isSome(decoded)) {
    return extractPersistedServerObservabilitySettings(decoded.value);
  }
  return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined, otlpLogsUrl: undefined };
}

function shouldReplaceTextGenerationModelSelection(
  patch: ServerSettingsPatch["textGenerationModelSelection"] | undefined,
): boolean {
  return Boolean(patch && (patch.instanceId !== undefined || patch.model !== undefined));
}

function mergeModelSelectionOptionsById(input: {
  current: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
  patch: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
}): Array<{ id: string; value: string | boolean }> | undefined {
  if (input.patch === undefined) {
    return input.current ? [...input.current] : undefined;
  }
  if (input.patch.length === 0) {
    return undefined;
  }

  const merged = new Map((input.current ?? []).map((selection) => [selection.id, selection.value]));
  for (const selection of input.patch) {
    merged.set(selection.id, selection.value);
  }
  return [...merged.entries()].map(([id, value]) => ({ id, value }));
}

function mergeSettingsEntries<Value>(
  current: Readonly<Record<string, Value>>,
  patch: Readonly<Record<string, Value | null>>,
): Record<string, Value> {
  const next = new Map(Object.entries(current));
  for (const [id, config] of Object.entries(patch)) {
    if (config === null) {
      next.delete(id);
    } else {
      next.set(id, config);
    }
  }
  return Object.fromEntries(next);
}

function modelServiceHost(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
}

function modelServiceConnectionChanged(
  current: ModelServiceConfig | undefined,
  next: ModelServiceConfig,
): boolean {
  if (!current) return false;
  return (
    current.driver?.kind !== next.driver?.kind ||
    modelServiceHost(current.baseUrl) !== modelServiceHost(next.baseUrl)
  );
}

function withoutModelsDevPrice(model: ModelServiceModel): ModelServiceModel {
  if (model.modelsDevPrice === undefined) return model;
  const { modelsDevPrice: _catalogPrice, ...rest } = model;
  return rest;
}

function modelServicePatchWithCatalogPrices(
  current: ModelServiceConfig | undefined,
  next: ModelServiceConfig,
): ModelServiceConfig {
  const connectionChanged = modelServiceConnectionChanged(current, next);
  if (!current) return next;
  if (connectionChanged) {
    return { ...next, models: next.models.map(withoutModelsDevPrice) };
  }
  const currentById = new Map(current.models.map((model) => [model.id, model]));
  let changed = false;
  const models = next.models.map((model) => {
    if (model.modelsDevPrice === undefined) return model;
    const previous = currentById.get(model.id);
    if (
      !previous ||
      modelServiceHost(previous.baseUrl ?? current.baseUrl) ===
        modelServiceHost(model.baseUrl ?? next.baseUrl)
    ) {
      return model;
    }
    changed = true;
    return withoutModelsDevPrice(model);
  });
  return changed ? { ...next, models } : next;
}

const knownProjectOverrideKeys = new Set(Object.keys(ProjectSettingsOverrides.fields));

function pickOverrideKeys(entry: ProjectSettingsOverrides | undefined, known: boolean) {
  return Object.fromEntries(
    Object.entries<unknown>(entry ?? {}).filter(
      ([key]) => knownProjectOverrideKeys.has(key) === known,
    ),
  );
}

// Older clients omit providerInstances during whole-entry replacement; preserve it to avoid wiping overrides.
function mergeProjectSettingsOverridesPatch(
  current: Readonly<Record<string, ProjectSettingsOverrides>>,
  patch: Readonly<Record<string, ProjectSettingsOverrides | null>>,
): Record<string, ProjectSettingsOverrides> {
  const next = new Map(Object.entries(current));
  for (const [projectId, entry] of Object.entries(patch)) {
    if (entry === null) {
      next.delete(projectId);
      continue;
    }
    const storedProviderInstances = current[projectId]?.providerInstances;
    next.set(projectId, {
      // Preserve downgraded storage, but reject new unknown writes so clients can detect unsupported settings.
      ...pickOverrideKeys(current[projectId], false),
      ...pickOverrideKeys(entry, true),
      ...(Object.hasOwn(entry, "providerInstances") || storedProviderInstances === undefined
        ? {}
        : { providerInstances: storedProviderInstances }),
    });
  }
  return Object.fromEntries(next);
}

export function deriveLegacyProjectOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
): Pick<
  ServerSettings,
  "projectAgentBrowserAccessOverrides" | "projectAutoPullOverrides" | "projectScriptOverrides"
> {
  const projectAgentBrowserAccessOverrides: Record<string, boolean> = {};
  const projectAutoPullOverrides: Record<string, boolean> = {};
  const projectScriptOverrides: Record<string, ServerSettings["defaultProjectScripts"] | null> = {};
  for (const [projectId, entry] of Object.entries(settings.projectSettingsOverrides)) {
    if (entry.enableAgentBrowserAccess !== undefined) {
      projectAgentBrowserAccessOverrides[projectId] = entry.enableAgentBrowserAccess;
    }
    if (entry.defaultAutoPull !== undefined) {
      projectAutoPullOverrides[projectId] = entry.defaultAutoPull;
    }
    if (entry.defaultProjectScripts !== undefined) {
      projectScriptOverrides[projectId] = entry.defaultProjectScripts;
    }
  }
  return { projectAgentBrowserAccessOverrides, projectAutoPullOverrides, projectScriptOverrides };
}

function translateLegacyProjectOverridePatch(
  current: Pick<ServerSettings, "projectSettingsOverrides">,
  patch: ServerSettingsPatch,
): ServerSettingsPatch {
  const {
    projectAgentBrowserAccessOverrides,
    projectAutoPullOverrides,
    projectScriptOverrides,
    ...rest
  } = patch;
  if (
    projectAgentBrowserAccessOverrides === undefined &&
    projectAutoPullOverrides === undefined &&
    projectScriptOverrides === undefined
  ) {
    return patch;
  }
  const currentEntries: Readonly<Record<string, ProjectSettingsOverrides>> =
    current.projectSettingsOverrides;
  const entries = new Map<string, ProjectSettingsOverrides | null>(
    Object.entries(rest.projectSettingsOverrides ?? {}),
  );
  // Canonical entries outrank legacy maps, including deliberately omitted keys.
  const canonicalProjectIds = new Set(Object.keys(rest.projectSettingsOverrides ?? {}));
  const applyKey = <K extends ProjectScopedServerSettingKey>(
    map: Readonly<Record<string, ProjectSettingsOverrides[K] | null>> | undefined,
    key: K,
  ) => {
    if (map === undefined) return;
    for (const [projectId, value] of Object.entries(map)) {
      if (canonicalProjectIds.has(projectId)) continue;
      const entry: ProjectSettingsOverrides = {
        ...(entries.get(projectId) ?? currentEntries[projectId]),
      };
      if (value === null || value === undefined) {
        delete entry[key];
      } else {
        entry[key] = value;
      }
      entries.set(projectId, Object.keys(entry).length === 0 ? null : entry);
    }
  };
  applyKey(projectAgentBrowserAccessOverrides, "enableAgentBrowserAccess");
  applyKey(projectAutoPullOverrides, "defaultAutoPull");
  applyKey(projectScriptOverrides, "defaultProjectScripts");
  return {
    ...rest,
    projectSettingsOverrides: Object.fromEntries(entries),
  } as ServerSettingsPatch;
}

/**
 * A client from before `idleCompaction` patches the old boolean switch. Turning
 * it off keeps "Never" rather than reverting to the default.
 */
function patchedIdleCompaction(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): IdleCompactionMode {
  if (patch.idleCompaction !== undefined) return patch.idleCompaction;
  const legacy = patch.compactIdleThreads;
  if (legacy === undefined) return globalIdleCompaction(current);
  if (typeof legacy === "string") return legacy;
  if (legacy) return "beforeCacheExpires";
  return globalIdleCompaction(current) === "off" ? "off" : "onReturn";
}

/**
 * `settings` with one server in a project's overrides set, or removed with `null`; the rest is kept.
 * A server saved without a startup choice keeps its stored one, which a policy lock hides from callers.
 */
export function setProjectMcpServer(
  settings: ServerSettings,
  projectId: ProjectId,
  name: McpServerName,
  server: McpServerProjectOverride | null,
): ServerSettings {
  const entry = settings.projectSettingsOverrides[projectId];
  if (server === null && !Object.hasOwn(entry?.mcpServers ?? {}, name)) return settings;
  const { [name]: replaced, ...others } = entry?.mcpServers ?? {};
  const kept =
    server?.transport && server.eager === undefined && replaced?.eager !== undefined
      ? { ...server, eager: replaced.eager }
      : server;
  return {
    ...settings,
    projectSettingsOverrides: {
      ...settings.projectSettingsOverrides,
      [projectId]: {
        ...entry,
        mcpServers: kept === null ? others : { ...others, [name]: kept },
      },
    },
  };
}

export function applyServerSettingsPatch(
  current: ServerSettings,
  rawPatch: ServerSettingsPatch,
): ServerSettings {
  const patch = translateLegacyProjectOverridePatch(current, rawPatch);
  const selectionPatch = patch.textGenerationModelSelection;
  const {
    migrateModelPreferences,
    setModelFavorites,
    setModelsHidden,
    setProviderModelOrder,
    providerModelPreferences,
    automaticGitFetchInterval,
    providerHealthRefreshInterval,
    backgroundActivityProfile,
    backgroundActivity,
    worktreeCleanup: worktreeCleanupPatch,
    // Merged per entry below; its `null` removals must not reach deepMerge.
    usageLimitSources: usageLimitSourcesPatch,
    modelServices: modelServicesPatch,
    splitModelService: _splitModelService,
    secretProviders: secretProvidersPatch,
    sourceControlHosts: sourceControlHostsPatch,
    usagePriceOverrides: usagePriceOverridesPatch,
    usageModelAliases: usageModelAliasesPatch,
    mcpServers: mcpServersPatch,
    removeProjectMcpServer,
    setProjectMcpServer: projectMcpServer,
    rememberCodexMcpToolApproval,
    setMcpServerEager,
    revokeCodexMcpToolApprovals,
    setAgentMcpServerOff,
    // Entry replacement: deepMerge would keep keys the client meant to clear.
    projectSettingsOverrides: projectSettingsOverridesPatch,
    projectAgentBrowserAccessOverrides: _legacyBrowserAccess,
    projectAutoPullOverrides: _legacyAutoPull,
    projectScriptOverrides: _legacyScripts,
    ...patchForMerge
  } = patch;
  let codexMcpToolApprovals = current.codexMcpToolApprovals;
  if (rememberCodexMcpToolApproval !== undefined) {
    const key = codexMcpToolApprovalKey(rememberCodexMcpToolApproval);
    if (!codexMcpToolApprovals.some((approval) => codexMcpToolApprovalKey(approval) === key)) {
      codexMcpToolApprovals = [...codexMcpToolApprovals, rememberCodexMcpToolApproval];
    }
  }
  if (revokeCodexMcpToolApprovals !== undefined) {
    const revoked = new Set(revokeCodexMcpToolApprovals.map(codexMcpToolApprovalKey));
    codexMcpToolApprovals = codexMcpToolApprovals.filter(
      (approval) => !revoked.has(codexMcpToolApprovalKey(approval)),
    );
  }
  const currentBackgroundActivity = normalizeServerBackgroundActivitySettings(current);
  const backgroundActivityPatch =
    backgroundActivityProfile !== undefined
      ? {
          schemaVersion: 1 as const,
          profile:
            automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
              ? ("custom" as const)
              : backgroundActivityProfile,
          ...(automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
            ? { baseProfile: backgroundActivityProfile }
            : {}),
          overrides: {
            ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
            ...(providerHealthRefreshInterval !== undefined
              ? { providerHealthRefreshInterval }
              : {}),
          },
        }
      : automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
        ? {
            schemaVersion: 1 as const,
            profile: "custom" as const,
            baseProfile: getBackgroundActivityBaseProfile(currentBackgroundActivity),
            overrides: {
              ...(currentBackgroundActivity.profile === "custom"
                ? currentBackgroundActivity.overrides
                : {}),
              ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
              ...(providerHealthRefreshInterval !== undefined
                ? { providerHealthRefreshInterval }
                : {}),
            },
          }
        : undefined;
  const initialFavorites =
    patch.favorites ?? current.favorites ?? migrateModelPreferences?.favorites ?? null;
  const favorites =
    setModelFavorites?.reduce(
      (current, change) => {
        const exists = current.some(
          (favorite) => favorite.provider === change.provider && favorite.model === change.model,
        );
        if (change.favorite) {
          if (!exists) current.push({ provider: change.provider, model: change.model });
          return current;
        }
        return current.filter(
          (favorite) => favorite.provider !== change.provider || favorite.model !== change.model,
        );
      },
      [...(initialFavorites ?? [])],
    ) ?? initialFavorites;
  const initialModelPreferences =
    providerModelPreferences ??
    current.providerModelPreferences ??
    migrateModelPreferences?.providerModelPreferences ??
    null;
  let nextModelPreferences = initialModelPreferences;
  if (setModelsHidden?.length) {
    const updated = { ...initialModelPreferences };
    for (const change of setModelsHidden) {
      const preferences = (Object.hasOwn(updated, change.provider)
        ? updated[change.provider]
        : undefined) ?? {
        hiddenModels: [],
        modelOrder: [],
      };
      const hiddenModels = preferences.hiddenModels.filter((model) => model !== change.model);
      if (change.hidden) hiddenModels.push(change.model);
      updated[change.provider] = { ...preferences, hiddenModels };
    }
    nextModelPreferences = updated;
  }
  if (setProviderModelOrder) {
    const preferences = nextModelPreferences?.[setProviderModelOrder.provider] ?? {
      hiddenModels: [],
      modelOrder: [],
    };
    nextModelPreferences = {
      ...nextModelPreferences,
      [setProviderModelOrder.provider]: {
        ...preferences,
        modelOrder: [...setProviderModelOrder.modelOrder],
      },
    };
  }
  const next = deepMerge(current, patchForMerge);
  const eager = next.eagerMcpServers;
  const disabled = next.disabledAgentMcpServers;
  const nextWithReplacementsBase = {
    ...next,
    eagerMcpServers:
      !setMcpServerEager || eager.includes(setMcpServerEager.name) === setMcpServerEager.eager
        ? eager
        : setMcpServerEager.eager
          ? [...eager, setMcpServerEager.name]
          : eager.filter((name) => name !== setMcpServerEager.name),
    disabledAgentMcpServers:
      !setAgentMcpServerOff ||
      disabled.includes(setAgentMcpServerOff.name) === setAgentMcpServerOff.off
        ? disabled
        : setAgentMcpServerOff.off
          ? [...disabled, setAgentMcpServerOff.name]
          : disabled.filter((name) => name !== setAgentMcpServerOff.name),
    favorites,
    providerModelPreferences: nextModelPreferences,
    ...(worktreeCleanupPatch === undefined
      ? {}
      : {
          worktreeCleanup:
            worktreeCleanupPatch?.mode === "custom"
              ? {
                  mode: "custom" as const,
                  rules: {
                    worktreeKeepWhen: next.storageCleanup.worktreeKeepWhen,
                    worktreeAfterDays: next.storageCleanup.worktreeAfterDays,
                    worktreeSettledAfterDays: next.storageCleanup.worktreeSettledAfterDays,
                    worktreeOnMerge: next.storageCleanup.worktreeOnMerge,
                    worktreeOnDelete: next.storageCleanup.worktreeOnDelete,
                    worktreeUnchanged: next.storageCleanup.worktreeUnchanged,
                    ...(current.worktreeCleanup?.mode === "custom"
                      ? current.worktreeCleanup.rules
                      : {}),
                    ...worktreeCleanupPatch.rules,
                  },
                }
              : worktreeCleanupPatch,
        }),
    ...(backgroundActivity !== undefined
      ? {
          backgroundActivity: {
            ...deepMerge(currentBackgroundActivity, backgroundActivity),
            ...(backgroundActivity.overrides !== undefined
              ? { overrides: backgroundActivity.overrides }
              : {}),
          },
        }
      : { backgroundActivity: currentBackgroundActivity }),
    ...(backgroundActivity === undefined && backgroundActivityPatch !== undefined
      ? { backgroundActivity: backgroundActivityPatch }
      : {}),
    ...(patch.providerInstances !== undefined
      ? { providerInstances: patch.providerInstances }
      : {}),
    ...(patch.defaultSidebarRowLayout !== undefined
      ? { defaultSidebarRowLayout: patch.defaultSidebarRowLayout }
      : {}),
    ...(patch.worktreesDirectory !== undefined &&
    patch.worktreesDirectory !== current.worktreesDirectory
      ? {
          previousWorktreesDirectories: [
            ...current.previousWorktreesDirectories.filter(
              (directory) => directory !== patch.worktreesDirectory,
            ),
            ...(current.worktreesDirectory !== "" &&
            !current.previousWorktreesDirectories.includes(current.worktreesDirectory)
              ? [current.worktreesDirectory]
              : []),
          ],
        }
      : {}),
    // Per host, a patched field replaces the saved one: deepMerge would keep a cleared account pin.
    ...(sourceControlHostsPatch !== undefined
      ? {
          sourceControlHosts: {
            ...current.sourceControlHosts,
            ...Object.fromEntries(
              Object.entries(sourceControlHostsPatch).map(([kind, fields]) => [
                kind,
                { ...current.sourceControlHosts[kind], ...fields },
              ]),
            ),
          },
        }
      : {}),
    ...(projectSettingsOverridesPatch !== undefined
      ? {
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(
              mergeProjectSettingsOverridesPatch(
                current.projectSettingsOverrides,
                projectSettingsOverridesPatch,
              ),
            ).filter(([, entry]) => Object.keys(entry).length > 0),
          ),
        }
      : {}),
    ...(patch.defaultModelSelection !== undefined
      ? { defaultModelSelection: patch.defaultModelSelection }
      : {}),
    ...(patch.fallbackModelSelection !== undefined
      ? { fallbackModelSelection: patch.fallbackModelSelection }
      : {}),
    ...(patch.defaultProjectScripts !== undefined
      ? { defaultProjectScripts: patch.defaultProjectScripts }
      : {}),
    ...(modelServicesPatch !== undefined
      ? {
          modelServices: mergeSettingsEntries(
            current.modelServices,
            Object.fromEntries(
              Object.entries(modelServicesPatch).map(([id, service]) => {
                const currentService =
                  current.modelServices[id as keyof typeof current.modelServices];
                return [
                  id,
                  service === null
                    ? null
                    : {
                        ...modelServicePatchWithCatalogPrices(currentService, service),
                        revision: (currentService?.revision ?? 0) + 1,
                      },
                ];
              }),
            ),
          ),
        }
      : {}),
    ...(usageLimitSourcesPatch !== undefined
      ? {
          usageLimitSources: mergeSettingsEntries(
            current.usageLimitSources,
            usageLimitSourcesPatch,
          ),
        }
      : {}),
    ...(secretProvidersPatch !== undefined
      ? { secretProviders: mergeSettingsEntries(current.secretProviders, secretProvidersPatch) }
      : {}),
    ...(usagePriceOverridesPatch !== undefined
      ? {
          usagePriceOverrides: mergeSettingsEntries(
            current.usagePriceOverrides,
            usagePriceOverridesPatch,
          ),
        }
      : {}),
    ...(usageModelAliasesPatch !== undefined
      ? {
          usageModelAliases: mergeSettingsEntries(
            current.usageModelAliases,
            usageModelAliasesPatch,
          ),
        }
      : {}),
    // Each server is replaced whole: deepMerge would mix a stdio and an http
    // transport, or keep a variable the client removed.
    ...(mcpServersPatch !== undefined
      ? { mcpServers: mergeSettingsEntries(current.mcpServers, mcpServersPatch) }
      : {}),
    ...(patch.disabledSkills !== undefined ? { disabledSkills: patch.disabledSkills } : {}),
    ...(patch.sourceControlWriterModelSelection !== undefined
      ? { sourceControlWriterModelSelection: patch.sourceControlWriterModelSelection }
      : {}),
    ...(patch.reviewGuideModelSelection !== undefined
      ? { reviewGuideModelSelection: patch.reviewGuideModelSelection }
      : {}),
    ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
    ...(providerHealthRefreshInterval !== undefined ? { providerHealthRefreshInterval } : {}),
  };
  const normalizedBackgroundActivity = normalizeBackgroundActivitySettings(
    nextWithReplacementsBase.backgroundActivity,
  );
  const resolvedBackgroundActivity = resolveBackgroundActivitySettings(
    normalizedBackgroundActivity,
  );
  const updated = {
    ...withIdleCompaction(nextWithReplacementsBase, patchedIdleCompaction(current, patch)),
    codexMcpToolApprovals,
    ...deriveLegacyProjectOverrides(nextWithReplacementsBase),
    backgroundActivity: normalizedBackgroundActivity,
    automaticGitFetchInterval: resolvedBackgroundActivity.automaticGitFetchInterval,
    providerHealthRefreshInterval: resolvedBackgroundActivity.providerHealthRefreshInterval,
    backgroundActivityProfile: resolvedBackgroundActivity.profile,
  };
  const projectServer =
    projectMcpServer ?? (removeProjectMcpServer && { ...removeProjectMcpServer, server: null });
  const nextWithReplacements = projectServer
    ? setProjectMcpServer(
        updated,
        projectServer.projectId,
        projectServer.name,
        projectServer.server,
      )
    : updated;
  if (!selectionPatch) {
    return nextWithReplacements;
  }

  const instanceId = selectionPatch.instanceId ?? current.textGenerationModelSelection.instanceId;
  const model = selectionPatch.model ?? current.textGenerationModelSelection.model;
  const options = shouldReplaceTextGenerationModelSelection(selectionPatch)
    ? selectionPatch.options
    : mergeModelSelectionOptionsById({
        current: current.textGenerationModelSelection.options,
        patch: selectionPatch.options,
      });

  return {
    ...nextWithReplacements,
    textGenerationModelSelection: createModelSelection(instanceId, model, options),
  };
}

export function resolveModelPreferences(
  settings: Pick<ServerSettings, "favorites" | "providerModelPreferences">,
  legacy: Partial<ModelPreferences> = {},
): ModelPreferences {
  return {
    favorites: settings.favorites ?? legacy.favorites ?? [],
    providerModelPreferences:
      settings.providerModelPreferences ?? legacy.providerModelPreferences ?? {},
  };
}

type ModelFavorite = ModelPreferences["favorites"][number];
type FavoriteCatalog = ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>;

// A provider's model list is replaced, never changed, so each list is indexed once.
const slugsByModelName = new WeakMap<ServerProvider["models"], Map<string, string>>();

/**
 * The catalog slug of the row a saved favorite sits on. Older mobile builds saved a favorite
 * under an alias of its model, such as Antigravity's default. An exact slug wins over an alias,
 * and a model the instance does not list keeps its saved name.
 */
export function resolveModelFavoriteSlug(
  providers: FavoriteCatalog,
  favorite: ModelFavorite,
): string {
  const models = providers.find((provider) => provider.instanceId === favorite.provider)?.models;
  if (!models) return favorite.model;
  let slugs = slugsByModelName.get(models);
  if (!slugs) {
    slugs = new Map();
    for (const model of models) {
      for (const alias of model.aliases ?? []) {
        if (!slugs.has(alias)) slugs.set(alias, model.slug);
      }
    }
    for (const model of models) slugs.set(model.slug, model.slug);
    slugsByModelName.set(models, slugs);
  }
  return slugs.get(favorite.model) ?? favorite.model;
}

/**
 * The `setModelFavorites` changes that star or unstar the catalog row `row.model`. A star saves
 * the slug. An unstar also names each saved alias of the row, because the server removes by exact
 * model.
 */
export function modelFavoriteChanges(
  providers: FavoriteCatalog,
  favorites: ReadonlyArray<ModelFavorite>,
  row: ModelFavorite,
  favorite: boolean,
): NonNullable<ServerSettingsPatch["setModelFavorites"]> {
  const saved = favorite
    ? []
    : favorites
        .filter(
          (candidate) =>
            candidate.provider === row.provider &&
            resolveModelFavoriteSlug(providers, candidate) === row.model,
        )
        .map((candidate) => candidate.model);
  return [...new Set([row.model, ...saved])].map((model) => ({
    provider: row.provider,
    model,
    favorite,
  }));
}

/** Empty legacy values do not claim ownership before another client can migrate its saved list. */
export function modelPreferencesMigrationPatch(
  settings: Pick<ServerSettings, "favorites" | "providerModelPreferences">,
  legacy: Partial<ModelPreferences>,
): ServerSettingsPatch | null {
  const favorites =
    settings.favorites === null && (legacy.favorites?.length ?? 0) > 0
      ? legacy.favorites
      : undefined;
  const providerModelPreferences =
    settings.providerModelPreferences === null &&
    Object.keys(legacy.providerModelPreferences ?? {}).length > 0
      ? legacy.providerModelPreferences
      : undefined;
  return favorites === undefined && providerModelPreferences === undefined
    ? null
    : {
        migrateModelPreferences: {
          ...(favorites === undefined ? {} : { favorites }),
          ...(providerModelPreferences === undefined ? {} : { providerModelPreferences }),
        },
      };
}
