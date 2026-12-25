import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  type ModelServiceModel,
  NotificationWebhookChannel,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  ServerSettings,
  ServerSettingsPatch,
  UsageLimitSourceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "./backgroundActivitySettings.ts";
import { createModelSelection } from "./model.ts";
import { resolveProjectScripts } from "./projectScripts.ts";
import {
  applyServerSettingsPatch,
  fallbackTextGenerationModelSelection,
  modelFavoriteChanges,
  modelPreferencesMigrationPatch,
  resolveModelFavoriteSlug,
  resolveModelPreferences,
  isModelSelectionProviderEnabled,
  parsePersistedServerObservabilitySettings,
  resolveSourceControlWriterModelSelection,
  resolveReviewGuideModelSelection,
  resolveTextGenerationModelSelection,
  textGenerationModelSelectionForInstance,
} from "./serverSettings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const decodeModelService = Schema.decodeSync(ModelServiceConfig);

const FOLDED_SERVER_SETTINGS = { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true };

it("replaces the sidebar row layout whole, so an empty one restores the stock layout", () => {
  const custom = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    defaultSidebarRowLayout: { top: ["title"], keep: ["middle"] },
  });
  expect(
    applyServerSettingsPatch(custom, { defaultSidebarRowLayout: {} }).defaultSidebarRowLayout,
  ).toEqual({});
});

describe("bound text generation defaults", () => {
  const serviceId = ModelServiceId.make("text-models");
  const instanceId = ProviderInstanceId.make("codex");
  const driver = ProviderDriverKind.make("codex");
  const service = decodeModelService({
    name: "Text models",
    baseUrl: "https://models.test/v1",
    protocols: ["openai-chat"],
    models: [
      { id: "not-bound" },
      { id: "removed", available: false },
      { id: "no-tools", supportsTools: false },
      { id: "wrong-protocol", protocols: ["gemini"] },
      { id: "gpt-5.6-luna" },
      { id: "gpt-6.1-sol" },
    ],
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: { [serviceId]: service },
    providerInstances: {
      [instanceId]: {
        driver,
        enabled: true,
        config: {},
        modelService: {
          serviceId,
          modelIds: ["removed", "no-tools", "wrong-protocol", "gpt-5.6-luna", "gpt-6.1-sol"],
          defaultModel: "gpt-6.1-sol",
        },
      },
    },
  };

  it.each(["codex", "claudeAgent", "pi", "opencode"])(
    "uses the configured binding default for %s rather than an unadvertised built-in",
    (kind) => {
      const selected = ProviderInstanceId.make(kind);
      const configured = {
        ...settings,
        providerInstances: {
          [selected]: {
            ...settings.providerInstances[instanceId]!,
            driver: ProviderDriverKind.make(kind),
          },
        },
        textGenerationModelSelection: createModelSelection(selected, "unavailable-built-in", [
          { id: "reasoningEffort", value: "low" },
        ]),
      };
      expect(resolveTextGenerationModelSelection(configured)).toEqual(
        createModelSelection(
          selected,
          kind === "pi" || kind === "opencode" ? "cox/gpt-6.1-sol" : "gpt-6.1-sol",
        ),
      );
      expect(configured.textGenerationModelSelection.model).toBe("unavailable-built-in");
    },
  );

  it("preserves explicit valid selections and options on the bound instance", () => {
    const selection = createModelSelection(instanceId, "gpt-5.6-luna", [
      { id: "reasoningEffort", value: "high" },
    ]);
    expect(
      resolveTextGenerationModelSelection({ ...settings, textGenerationModelSelection: selection }),
    ).toBe(selection);
  });

  it("attaches bound and independent defaultReasoning options to default selections when supported", () => {
    const omoInstance = ProviderInstanceId.make("omo");
    const omoDriver = ProviderDriverKind.make("omo");
    const reasoningService = decodeModelService({
      ...service,
      models: [
        {
          id: "gpt-6.2-sol",
          capabilities: {
            optionDescriptors: [
              {
                id: "thinking",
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
    const bound = textGenerationModelSelectionForInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        modelServices: { [serviceId]: reasoningService },
        providerInstances: {
          [omoInstance]: {
            driver: omoDriver,
            enabled: true,
            config: {},
            modelService: {
              serviceId,
              modelIds: [],
              defaultModel: "gpt-6.2-sol",
              defaultReasoning: "xhigh",
            },
          },
        },
      },
      omoInstance,
      omoDriver,
    );
    expect(bound).toEqual(
      createModelSelection(omoInstance, "cox/gpt-6.2-sol", [{ id: "thinking", value: "xhigh" }]),
    );

    const independent = textGenerationModelSelectionForInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [omoInstance]: {
            driver: omoDriver,
            enabled: true,
            config: {
              provider: "openai",
              model: "gpt-6.2-sol",
              defaultReasoning: "high",
            },
          },
        },
      },
      omoInstance,
      omoDriver,
    );
    expect(independent).toEqual(
      createModelSelection(omoInstance, "openai/gpt-6.2-sol", [{ id: "thinking", value: "high" }]),
    );
  });

  it("selects an enabled OMP binding when the default text provider is disabled", () => {
    const ompId = ProviderInstanceId.make("omp");
    const bound = settings.providerInstances[instanceId];
    if (bound === undefined) throw new Error("OMP fixture requires the configured binding");
    const configured = {
      ...settings,
      providerInstances: {
        [ompId]: {
          ...bound,
          driver: ProviderDriverKind.make("omp"),
        },
      },
    };
    expect(
      resolveTextGenerationModelSelection(configured, (candidate) => candidate === ompId),
    ).toEqual(createModelSelection(ompId, "cox/gpt-6.1-sol"));
  });

  it("falls back within the binding when its configured default is unavailable", () => {
    const configured = {
      ...settings,
      providerInstances: {
        [instanceId]: {
          ...settings.providerInstances[instanceId]!,
          modelService: {
            ...settings.providerInstances[instanceId]!.modelService,
            defaultModel: "removed",
          },
        },
      },
    };
    expect(resolveTextGenerationModelSelection(configured)).toEqual(
      createModelSelection(instanceId, "gpt-5.6-luna"),
    );
    const withThreadDefault = {
      ...configured,
      defaultModelSelection: createModelSelection(instanceId, "gpt-6.1-sol", [
        { id: "reasoningEffort", value: "ultra" },
      ]),
    };
    expect(resolveTextGenerationModelSelection(withThreadDefault)).toEqual(
      createModelSelection(instanceId, "gpt-6.1-sol"),
    );
  });

  it("finds a custom configured agent without requiring the default Codex instance to be disabled", () => {
    const customId = ProviderInstanceId.make("codex-service");
    const configured = {
      ...settings,
      providerInstances: { [customId]: settings.providerInstances[instanceId]! },
    };
    expect(resolveTextGenerationModelSelection(configured)).toEqual(
      createModelSelection(customId, "gpt-6.1-sol"),
    );
    expect(
      resolveTextGenerationModelSelection({
        ...configured,
        providerInstances: {
          ...configured.providerInstances,
          [instanceId]: { driver, enabled: true, config: { binaryPath: "codex" } },
        },
      }),
    ).toEqual(createModelSelection(customId, "gpt-6.1-sol"));
    expect(
      resolveTextGenerationModelSelection({
        ...configured,
        providerInstances: {
          [ProviderInstanceId.make("pi")]: {
            ...settings.providerInstances[instanceId]!,
            driver: ProviderDriverKind.make("pi"),
          },
          ...configured.providerInstances,
        },
      }),
    ).toEqual(createModelSelection(customId, "gpt-6.1-sol"));
    expect(
      resolveTextGenerationModelSelection({
        ...configured,
        providerInstances: { ...configured.providerInstances, [instanceId]: { driver } },
        textGenerationModelSelection: createModelSelection(instanceId, "my-explicit-native-model"),
      }),
    ).toEqual(createModelSelection(instanceId, "my-explicit-native-model"));
    expect(
      resolveTextGenerationModelSelection({
        ...configured,
        textGenerationModelSelection: createModelSelection(instanceId, "my-explicit-native-model"),
      }),
    ).toEqual(createModelSelection(customId, "gpt-6.1-sol"));
  });

  it("does not choose an unavailable, disabled, non-tool or incompatible binding entry", () => {
    const unavailable = {
      ...service,
      models: service.models.filter(
        (model) => model.id !== "gpt-5.6-luna" && model.id !== "gpt-6.1-sol",
      ),
    };
    expect(
      textGenerationModelSelectionForInstance(
        { ...settings, modelServices: { [serviceId]: unavailable } },
        instanceId,
        driver,
      ),
    ).toBeNull();
    expect(
      textGenerationModelSelectionForInstance(
        { ...settings, modelServices: { [serviceId]: { ...service, enabled: false } } },
        instanceId,
        driver,
      ),
    ).toBeNull();
  });

  it("uses a fallback provider's actual catalog instead of its missing generation default", () => {
    const selected = ProviderInstanceId.make("claude-work");
    const configured = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [selected]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true, config: {} },
      },
    };
    const snapshot: ServerProvider = {
      instanceId: selected,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-04T00:00:00Z",
      models: [{ slug: "actual-model", name: "Actual", isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    };
    expect(
      fallbackTextGenerationModelSelection(configured, (id) => id === selected, {
        includeConfiguredInstances: true,
        providers: [snapshot],
      }),
    ).toEqual(createModelSelection(selected, "actual-model"));
  });
});

describe("fallbackTextGenerationModelSelection", () => {
  it("replaces and clears the fallback without carrying model options", () => {
    const fallbackModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "new" };
    const settings = applyServerSettingsPatch(
      {
        ...DEFAULT_SERVER_SETTINGS,
        fallbackModelSelection: {
          ...fallbackModelSelection,
          model: "old",
          options: [{ id: "effort", value: "high" }],
        },
      },
      { fallbackModelSelection },
    );
    expect(settings.fallbackModelSelection).toEqual(fallbackModelSelection);
    expect(
      applyServerSettingsPatch(settings, { fallbackModelSelection: null }).fallbackModelSelection,
    ).toBeNull();
  });
  it("ignores a configured non-default instance at machine scope, matching no fallback", () => {
    const configured = ProviderInstanceId.make("codex_work");
    const providerInstances = {
      [configured]: { driver: ProviderDriverKind.make("codex"), config: {} },
    };
    const fallback = fallbackTextGenerationModelSelection(
      { ...DEFAULT_SERVER_SETTINGS, providerInstances },
      (instanceId) => instanceId === configured,
    );
    expect(fallback).toBeNull();
  });

  it("considers a configured non-default instance only when asked to", () => {
    const configured = ProviderInstanceId.make("codex_work");
    const providerInstances = {
      [configured]: { driver: ProviderDriverKind.make("codex"), config: {} },
    };
    const fallback = fallbackTextGenerationModelSelection(
      { ...DEFAULT_SERVER_SETTINGS, providerInstances },
      (instanceId) => instanceId === configured,
      { includeConfiguredInstances: true },
    );
    expect(fallback?.instanceId).toBe(configured);
  });

  it("never evaluates a configured account under a different default driver", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const driver = ProviderDriverKind.make("claudeAgent");
    const providerInstances = { [instanceId]: { driver, config: {} } };
    const evaluatedDrivers: string[] = [];
    const fallback = fallbackTextGenerationModelSelection(
      { ...DEFAULT_SERVER_SETTINGS, providerInstances },
      (candidate, candidateDriver) => {
        if (candidate !== instanceId) return false;
        evaluatedDrivers.push(candidateDriver);
        return candidateDriver !== driver;
      },
      { includeConfiguredInstances: true },
    );
    expect(fallback).toBeNull();
    expect(evaluatedDrivers).toEqual([driver]);
  });
  // Cursor retired Composer 2; its runs now fail with "Composer 2 is retired".
  it("uses Composer 2.5 when only Cursor is enabled", () => {
    expect(
      fallbackTextGenerationModelSelection(
        { ...DEFAULT_SERVER_SETTINGS },
        (instanceId) => instanceId === "cursor",
      ),
    ).toEqual({ instanceId: "cursor", model: "composer-2.5" });
  });
});

describe("serverSettings helpers", () => {
  it("translates a shipped client's idle compaction switch into a mode", () => {
    const off = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { idleCompaction: "off" });
    expect([off.idleCompaction, off.compactIdleThreads]).toEqual(["off", false]);
    // Turning the old switch off keeps "Never" instead of reverting to the default.
    const stillOff = applyServerSettingsPatch(off, { compactIdleThreads: false });
    expect(stillOff.idleCompaction).toBe("off");
    const on = applyServerSettingsPatch(off, { compactIdleThreads: true });
    expect([on.idleCompaction, on.compactIdleThreads]).toEqual(["beforeCacheExpires", true]);
  });

  it("changes a cleanup rule without replacing the machine's other rules", () => {
    const enabled = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: { worktreeAfterDays: 8, worktreeOnMerge: true, logsAfterDays: 30 },
    });
    expect(
      applyServerSettingsPatch(enabled, {
        storageCleanup: { worktreeAfterDays: null },
      }).storageCleanup,
    ).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: true,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: 30,
    });
  });
  it("replaces a source control host's patched field so a cleared account pin does not survive", () => {
    const pinned = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sourceControlHosts: {
        github: { hosts: { "github.com": { account: "work", enabled: true } }, tokens: {} },
      },
    });
    const unpinned = applyServerSettingsPatch(pinned, {
      sourceControlHosts: { github: { hosts: { "github.com": { enabled: false } } } },
    });
    expect(unpinned.sourceControlHosts.github).toEqual({
      hosts: { "github.com": { enabled: false } },
      tokens: {},
    });
  });

  it("inherits actions, preserves existing actions, and supports empty overrides and reset", () => {
    const project = { id: ProjectId.make("project-actions"), scripts: [] };
    const action = {
      id: "check",
      name: "Check",
      command: "npm test",
      icon: "play" as const,
      runOnWorktreeCreate: false,
    };
    const existing = { ...project, scripts: [{ ...action, command: "npm run lint" }] };
    const unfolded = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultProjectScripts: [action],
    });
    expect(resolveProjectScripts(unfolded, existing)).toEqual(existing.scripts);
    const defaults = applyServerSettingsPatch(FOLDED_SERVER_SETTINGS, {
      defaultProjectScripts: [action],
    });
    expect(resolveProjectScripts(defaults, project)).toEqual([action]);
    expect(resolveProjectScripts(defaults, existing)).toEqual([action]);
    const disabled = applyServerSettingsPatch(defaults, {
      projectScriptOverrides: { [project.id]: [] },
    });
    expect(resolveProjectScripts(disabled, project)).toEqual([]);
    const changedDefault = applyServerSettingsPatch(disabled, {
      defaultProjectScripts: [{ ...action, command: "npm run build" }],
    });
    expect(resolveProjectScripts(changedDefault, project)).toEqual([]);
    const reset = applyServerSettingsPatch(changedDefault, {
      projectScriptOverrides: { [project.id]: null },
    });
    expect(resolveProjectScripts(reset, existing)).toEqual(changedDefault.defaultProjectScripts);
    expect(
      resolveProjectScripts(
        applyServerSettingsPatch(reset, { defaultProjectScripts: [] }),
        existing,
      ),
    ).toEqual([]);
  });

  it("preserves other projects' actions when overriding, clearing, or resetting one project", () => {
    const firstProject = { id: ProjectId.make("first-project"), scripts: [] };
    const secondProject = { id: ProjectId.make("second-project"), scripts: [] };
    const defaultAction = {
      id: "check",
      name: "Check",
      command: "npm test",
      icon: "play" as const,
      runOnWorktreeCreate: false,
    };
    const firstAction = { ...defaultAction, command: "npm run lint" };
    const secondAction = { ...defaultAction, command: "npm run build" };
    const firstUpdate = applyServerSettingsPatch(FOLDED_SERVER_SETTINGS, {
      defaultProjectScripts: [defaultAction],
      projectScriptOverrides: { [firstProject.id]: [firstAction] },
    });
    const secondUpdate = applyServerSettingsPatch(firstUpdate, {
      projectScriptOverrides: { [secondProject.id]: [secondAction] },
    });
    expect(resolveProjectScripts(secondUpdate, firstProject)).toEqual([firstAction]);
    expect(resolveProjectScripts(secondUpdate, secondProject)).toEqual([secondAction]);

    const cleared = applyServerSettingsPatch(secondUpdate, {
      projectScriptOverrides: { [firstProject.id]: [] },
    });
    expect(resolveProjectScripts(cleared, firstProject)).toEqual([]);
    expect(resolveProjectScripts(cleared, secondProject)).toEqual([secondAction]);

    const reset = applyServerSettingsPatch(cleared, {
      projectScriptOverrides: { [firstProject.id]: null },
    });
    expect(resolveProjectScripts(reset, { ...firstProject, scripts: [firstAction] })).toEqual([
      defaultAction,
    ]);
    expect(resolveProjectScripts(reset, secondProject)).toEqual([secondAction]);
    expect(resolveProjectScripts(secondUpdate, firstProject)).toEqual([firstAction]);
  });

  it("preserves other projects' boolean overrides across separate updates and resets", () => {
    const firstProjectId = ProjectId.make("first-project");
    const secondProjectId = ProjectId.make("second-project");
    const firstUpdate = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultAutoPull: true,
      projectAutoPullOverrides: { [firstProjectId]: false },
      projectAgentBrowserAccessOverrides: { [firstProjectId]: false },
    });
    const secondUpdate = applyServerSettingsPatch(firstUpdate, {
      projectAutoPullOverrides: { [secondProjectId]: false },
      projectAgentBrowserAccessOverrides: { [secondProjectId]: false },
    });
    expect(secondUpdate.projectAutoPullOverrides).toEqual({
      [firstProjectId]: false,
      [secondProjectId]: false,
    });
    expect(secondUpdate.projectAgentBrowserAccessOverrides).toEqual({
      [firstProjectId]: false,
      [secondProjectId]: false,
    });

    const reset = applyServerSettingsPatch(secondUpdate, {
      projectAutoPullOverrides: { [firstProjectId]: null },
      projectAgentBrowserAccessOverrides: { [firstProjectId]: null },
    });
    expect(reset.projectAutoPullOverrides[firstProjectId]).toBeUndefined();
    expect(reset.projectAgentBrowserAccessOverrides[firstProjectId]).toBeUndefined();
    expect(reset.projectAutoPullOverrides[secondProjectId]).toBe(false);
    expect(reset.projectAgentBrowserAccessOverrides[secondProjectId]).toBe(false);
    expect(secondUpdate.projectAutoPullOverrides[firstProjectId]).toBe(false);
    expect(secondUpdate.projectAgentBrowserAccessOverrides[firstProjectId]).toBe(false);
  });

  it("parses lenient persisted settings JSON and trims observability URLs", () => {
    expect(
      parsePersistedServerObservabilitySettings(
        JSON.stringify({
          observability: {
            otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
            otlpMetricsUrl: "  http://localhost:4318/v1/metrics  ",
            otlpLogsUrl: "  http://localhost:4318/v1/logs  ",
          },
        }),
      ),
    ).toEqual({
      otlpTracesUrl: "http://localhost:4318/v1/traces",
      otlpMetricsUrl: "http://localhost:4318/v1/metrics",
      otlpLogsUrl: "http://localhost:4318/v1/logs",
    });
    // The server still loads a file holding the retired token streaming mode.
    expect(
      parsePersistedServerObservabilitySettings(
        JSON.stringify({
          responseStreamingMode: "token",
          observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        }),
      ).otlpTracesUrl,
    ).toBe("http://localhost:4318/v1/traces");
  });

  it("falls back cleanly when persisted settings are invalid", () => {
    expect(parsePersistedServerObservabilitySettings("{")).toEqual({
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpLogsUrl: undefined,
    });
  });

  it("still deep merges text generation selection when only options are provided", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
        [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
        ],
      ),
    };

    expect(
      applyServerSettingsPatch(current, {
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      }).textGenerationModelSelection,
    ).toEqual({
      instanceId: "codex",
      model: "gpt-5.4-mini",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: false },
      ],
    });
  });

  it("replaces text generation selection across providers without leaking stale options", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
        [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
        ],
      ),
    };

    expect(
      applyServerSettingsPatch(current, {
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        },
      }).textGenerationModelSelection,
    ).toEqual({
      instanceId: "opencode",
      model: "openai/gpt-5",
    });
  });

  it("falls back from a disabled source control writer provider without clearing its selection", () => {
    const instanceId = ProviderInstanceId.make("codex_writer");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "gpt-5.4-mini");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          config: {},
        },
      },
      sourceControlWriterModelSelection,
    };

    expect(isModelSelectionProviderEnabled(settings, sourceControlWriterModelSelection)).toBe(
      false,
    );
    expect(resolveSourceControlWriterModelSelection(settings, undefined, null)).toBe(
      settings.textGenerationModelSelection,
    );
    expect(settings.sourceControlWriterModelSelection).toBe(sourceControlWriterModelSelection);
  });

  it("falls back from a removed instance whose id matches an inherited object key", () => {
    for (const id of ["constructor", "toString", "valueOf"]) {
      const sourceControlWriterModelSelection = createModelSelection(
        ProviderInstanceId.make(id),
        "gpt-5.4-mini",
      );
      const settings = { ...FOLDED_SERVER_SETTINGS, sourceControlWriterModelSelection };

      expect(isModelSelectionProviderEnabled(settings, sourceControlWriterModelSelection)).toBe(
        false,
      );
      expect(resolveSourceControlWriterModelSelection(settings, undefined, null)).toBe(
        settings.textGenerationModelSelection,
      );
    }
  });

  it("falls back from a writer provider that cannot generate application text", () => {
    const instanceId = ProviderInstanceId.make("acp_writer");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "default");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: {},
        },
      },
      sourceControlWriterModelSelection,
    };
    const incapableProvider = {
      instanceId,
      driver: ProviderDriverKind.make("acpRegistry"),
      supportsTextGeneration: false,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-07-27T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    } satisfies ServerProvider;

    expect(resolveSourceControlWriterModelSelection(settings, [incapableProvider], null)).toBe(
      settings.textGenerationModelSelection,
    );
    expect(settings.sourceControlWriterModelSelection).toBe(sourceControlWriterModelSelection);
  });

  it("falls back from a writer provider a project turned off, keeping it for other projects", () => {
    const instanceId = ProviderInstanceId.make("codex_writer");
    const projectId = ProjectId.make("project-a");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "gpt-5.4-mini");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
      sourceControlWriterModelSelection,
    };
    const provider = {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-07-27T00:00:00.000Z",
      availability: "available",
      models: [],
      slashCommands: [],
      skills: [],
    } satisfies ServerProvider;

    expect(resolveSourceControlWriterModelSelection(settings, [provider], projectId)).toBe(
      settings.textGenerationModelSelection,
    );
    expect(resolveSourceControlWriterModelSelection(settings, [provider], null)).toBe(
      sourceControlWriterModelSelection,
    );
  });

  it("keeps a writer on an instance the project turned on while the machine has it off", () => {
    const instanceId = ProviderInstanceId.make("codex_writer");
    const projectId = ProjectId.make("project-a");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "gpt-5.4-mini");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false, config: {} },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
      sourceControlWriterModelSelection,
    };
    const provider = {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-07-27T00:00:00.000Z",
      availability: "available",
      models: [],
      slashCommands: [],
      skills: [],
    } satisfies ServerProvider;

    expect(resolveSourceControlWriterModelSelection(settings, [provider], projectId)).toBe(
      sourceControlWriterModelSelection,
    );
    expect(resolveSourceControlWriterModelSelection(settings, [provider], null)).toBe(
      settings.textGenerationModelSelection,
    );
  });

  it("replaces providerInstances maps so omitted instance fields are cleared", () => {
    const codexId = ProviderInstanceId.make("codex");
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex Work",
          accentColor: "#7c3aed",
          enabled: true,
          config: { homePath: "~/.codex" },
        },
      },
    };

    expect(
      applyServerSettingsPatch(current, {
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      }).providerInstances[codexId],
    ).toEqual({
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex Work",
      enabled: true,
      config: { homePath: "~/.codex" },
    });
  });

  it("keeps a project's providerInstances override when a patch entry omits the key", () => {
    const instanceId = ProviderInstanceId.make("codex_work");
    const projectId = ProjectId.make("project-a");
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: false } },
        },
      },
    };

    const patched = applyServerSettingsPatch(current, {
      projectSettingsOverrides: {
        [projectId]: { newWorktreesStartFromOrigin: false },
      },
    });

    expect(patched.projectSettingsOverrides[projectId]).toEqual({
      newWorktreesStartFromOrigin: false,
      providerInstances: { [instanceId]: { enabled: false } },
    });
  });

  // regression: #18334 a newer client must still see this server drop a key it does not know
  it("drops an override key this server does not know from a patch and keeps one it stored", () => {
    const projectId = ProjectId.make("project-a");
    const current = decodeServerSettings({
      projectSettingsFolded: true,
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: 3 },
      },
    });
    const patch = decodeServerSettingsPatch({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: false, addedByNewerServer: 4, addedByNewerClient: "x" },
      },
    });

    const updated = applyServerSettingsPatch(current, patch);
    expect(updated.projectSettingsOverrides[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: 3,
    });
    const reset = applyServerSettingsPatch(updated, {
      projectSettingsOverrides: { [projectId]: {} },
    });
    expect(reset.projectSettingsOverrides[projectId]).toEqual({ addedByNewerServer: 3 });
    expect(
      applyServerSettingsPatch(reset, {
        projectSettingsOverrides: { [projectId]: null },
      }).projectSettingsOverrides[projectId],
    ).toBeUndefined();
  });

  it("clears a project's providerInstances override when a patch entry sends an empty map", () => {
    const instanceId = ProviderInstanceId.make("codex_work");
    const projectId = ProjectId.make("project-a");
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: false } },
        },
      },
    };

    const patched = applyServerSettingsPatch(current, {
      projectSettingsOverrides: {
        [projectId]: { newWorktreesStartFromOrigin: true, providerInstances: {} },
      },
    });

    expect(patched.projectSettingsOverrides[projectId]).toEqual({
      newWorktreesStartFromOrigin: true,
      providerInstances: {},
    });
  });

  it("upserts and removes usageLimitSources per entry so concurrent edits cannot clobber", () => {
    const hubA = UsageLimitSourceId.make("cliproxy-a");
    const hubB = UsageLimitSourceId.make("cliproxy-b");
    const source = (url: string) => ({
      kind: "cliproxy" as const,
      url,
      managementKey: "secret",
      enabled: true,
    });
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: { [hubA]: source("http://a:8318") },
    };

    const added = applyServerSettingsPatch(current, {
      usageLimitSources: { [hubB]: source("http://b:8318") },
    });
    expect(Object.keys(added.usageLimitSources)).toEqual([hubA, hubB]);

    const removed = applyServerSettingsPatch(added, { usageLimitSources: { [hubA]: null } });
    expect(Object.keys(removed.usageLimitSources)).toEqual([hubB]);
  });

  it("upserts and removes secretProviders per entry so concurrent edits cannot clobber", () => {
    const personal = SecretProviderId.make("personal");
    const work = SecretProviderId.make("work");
    const onePassword = (label: string, account: string) => ({
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account },
    });
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      secretProviders: { [personal]: onePassword("Personal", "my.1password.com") },
    };

    const added = applyServerSettingsPatch(current, {
      secretProviders: { [work]: onePassword("Work", "team.1password.com") },
    });
    expect(Object.keys(added.secretProviders)).toEqual([personal, work]);

    const removed = applyServerSettingsPatch(added, { secretProviders: { [personal]: null } });
    expect(Object.keys(removed.secretProviders)).toEqual([work]);
  });

  it("replaces and removes individual usage prices without clobbering other models", () => {
    const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };
    const current = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      usagePriceOverrides: { "example-model": { ...prices, cacheReadCostPerMillionTokens: 0.5 } },
    });
    const added = applyServerSettingsPatch(current, {
      usagePriceOverrides: { "other-model": prices },
    });
    const replaced = applyServerSettingsPatch(added, {
      usagePriceOverrides: { "example-model": prices },
    });
    expect(replaced.usagePriceOverrides).toEqual({
      "example-model": prices,
      "other-model": prices,
    });
    const removed = applyServerSettingsPatch(replaced, {
      usagePriceOverrides: { "example-model": null },
    });
    expect(removed.usagePriceOverrides).toEqual({ "other-model": prices });
    expect(current.usagePriceOverrides["example-model"]?.cacheReadCostPerMillionTokens).toBe(0.5);
  });

  it("stores background activity profiles as a versioned object and syncs legacy aliases", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "battery-saver",
        overrides: {},
      },
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "battery-saver",
      overrides: {},
    });
    expect(next.backgroundActivityProfile).toBe("battery-saver");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(0);
    expect(Duration.toMillis(next.providerHealthRefreshInterval)).toBe(
      Duration.toMillis(Duration.minutes(15)),
    );
  });

  it("turns legacy interval patches into custom background activity overrides", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      automaticGitFetchInterval: Duration.seconds(15),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(15),
      },
    });
    expect(resolveServerBackgroundActivitySettings(next).profile).toBe("balanced");
    expect(
      Duration.toMillis(resolveServerBackgroundActivitySettings(next).automaticGitFetchInterval),
    ).toBe(15_000);
  });

  it("keeps the chosen base profile when custom values match another preset", () => {
    const { profile: _profile, ...performanceValues } =
      getBackgroundActivityPresetSettings("performance");
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "balanced",
        overrides: performanceValues,
      },
    });

    expect(next.backgroundActivity.profile).toBe("custom");
    expect(next.backgroundActivity.baseProfile).toBe("balanced");
    expect(next.backgroundActivityProfile).toBe("balanced");
  });

  it("preserves legacy background activity settings when applying an unrelated patch", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivityProfile: "performance" as const,
      automaticGitFetchInterval: Duration.seconds(7),
      providerHealthRefreshInterval: Duration.minutes(4),
    };

    const next = applyServerSettingsPatch(current, {
      sourceControlWriterModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
      ),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "performance",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(7),
        providerHealthRefreshInterval: Duration.minutes(4),
      },
    });
    expect(next.backgroundActivityProfile).toBe("performance");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(7_000);
    expect(Duration.toMillis(next.providerHealthRefreshInterval)).toBe(240_000);
  });

  it("does not reactivate dormant overrides from a concrete profile", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivity: {
        schemaVersion: 1 as const,
        profile: "battery-saver" as const,
        overrides: {
          providerHealthRefreshInterval: Duration.seconds(5),
        },
      },
    };

    const next = applyServerSettingsPatch(current, {
      automaticGitFetchInterval: Duration.seconds(15),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "battery-saver",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(15),
      },
    });
  });

  it("prefers structured background activity settings over legacy aliases", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "battery-saver",
        overrides: {},
      },
      automaticGitFetchInterval: Duration.seconds(5),
      backgroundActivityProfile: "performance",
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "battery-saver",
      overrides: {},
    });
    expect(next.backgroundActivityProfile).toBe("battery-saver");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(0);
  });

  it("reconciles custom background activity back to a preset when overrides match the preset", () => {
    const custom = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      automaticGitFetchInterval: Duration.seconds(15),
    });
    const next = applyServerSettingsPatch(custom, {
      automaticGitFetchInterval: Duration.seconds(30),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "balanced",
      overrides: {},
    });
    expect(next.backgroundActivityProfile).toBe("balanced");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(30_000);
  });

  it("replaces the complete background override record", () => {
    const current = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "balanced",
        overrides: {
          automaticGitFetchInterval: Duration.seconds(15),
          providerHealthRefreshInterval: Duration.minutes(3),
        },
      },
    });

    const next = applyServerSettingsPatch(current, {
      backgroundActivity: {
        overrides: {
          automaticGitFetchInterval: Duration.seconds(10),
        },
      },
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(10),
      },
    });
  });

  it("keeps interval overrides supplied with a profile patch", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivityProfile: "performance",
      automaticGitFetchInterval: Duration.seconds(0),
      providerHealthRefreshInterval: Duration.minutes(4),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "performance",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(0),
        providerHealthRefreshInterval: Duration.minutes(4),
      },
    });
  });
});

describe("model service catalog metadata", () => {
  const serviceId = ModelServiceId.make("catalog-models");
  const catalogPrice = { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 3 };
  const model: ModelServiceModel = {
    id: "catalog-model",
    baseUrl: "https://model-router.test/v1",
    protocols: ["openai-chat"],
    capabilities: null,
    modelsDevPrice: catalogPrice,
  };
  const staticService = decodeModelService({
    name: "Catalog service",
    baseUrl: "https://api.test/v1",
    protocol: "openai-chat",
    authHeaderMode: "bearer",
    models: [model],
  });
  const driverService = decodeModelService({
    name: "Catalog service",
    driver: { kind: "acme", config: { region: "us" }, secrets: {} },
    authHeaderMode: "x-api-key",
    models: [model],
  });

  it("keeps catalog metadata across repeated static and driver patches", () => {
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      modelServices: { [serviceId]: staticService },
    });
    const repeated = applyServerSettingsPatch(saved, {
      modelServices: { [serviceId]: saved.modelServices[serviceId]! },
    });
    expect(repeated.modelServices[serviceId]).toMatchObject({
      revision: 2,
      authHeaderMode: "bearer",
      models: [model],
    });

    const swapped = applyServerSettingsPatch(repeated, {
      modelServices: { [serviceId]: driverService },
    });
    expect(swapped.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: model.baseUrl,
      protocols: model.protocols,
    });
    expect(swapped.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();
    const withPrice = applyServerSettingsPatch(swapped, {
      modelServices: {
        [serviceId]: {
          ...swapped.modelServices[serviceId]!,
          models: [model],
        },
      },
    });
    const driverRepeated = applyServerSettingsPatch(withPrice, {
      modelServices: { [serviceId]: withPrice.modelServices[serviceId]! },
    });
    expect(driverRepeated.modelServices[serviceId]).toMatchObject({
      revision: 5,
      driver: driverService.driver,
      authHeaderMode: "x-api-key",
      models: [model],
    });
  });

  it("clears catalog prices on driver transitions, driver kind changes, and host changes", () => {
    const driverSaved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      modelServices: { [serviceId]: driverService },
    });
    const withPrice = applyServerSettingsPatch(driverSaved, {
      modelServices: {
        [serviceId]: { ...driverSaved.modelServices[serviceId]!, models: [model] },
      },
    });
    const changedKind = applyServerSettingsPatch(withPrice, {
      modelServices: {
        [serviceId]: {
          ...withPrice.modelServices[serviceId]!,
          driver: { ...driverService.driver!, kind: "other" },
        },
      },
    });
    expect(changedKind.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: model.baseUrl,
      protocols: model.protocols,
    });
    expect(changedKind.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();

    const hostChanged = applyServerSettingsPatch(withPrice, {
      modelServices: {
        [serviceId]: {
          ...withPrice.modelServices[serviceId]!,
          baseUrl: "https://other.test/v1",
        },
      },
    });
    expect(hostChanged.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: model.baseUrl,
      protocols: model.protocols,
    });
    expect(hostChanged.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();

    const modelHostChanged = applyServerSettingsPatch(withPrice, {
      modelServices: {
        [serviceId]: {
          ...withPrice.modelServices[serviceId]!,
          models: [{ ...model, baseUrl: "https://elsewhere.test/v1" }],
        },
      },
    });
    expect(modelHostChanged.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: "https://elsewhere.test/v1",
      protocols: model.protocols,
    });
    expect(modelHostChanged.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();

    const staticSaved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      modelServices: { [serviceId]: staticService },
    });
    const staticWithPrice = applyServerSettingsPatch(staticSaved, {
      modelServices: {
        [serviceId]: { ...staticSaved.modelServices[serviceId]!, models: [model] },
      },
    });
    const toDriver = applyServerSettingsPatch(staticWithPrice, {
      modelServices: {
        [serviceId]: {
          ...driverService,
          models: [model],
        },
      },
    });
    expect(toDriver.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: model.baseUrl,
      protocols: model.protocols,
    });
    expect(toDriver.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();
    const toStatic = applyServerSettingsPatch(
      applyServerSettingsPatch(toDriver, {
        modelServices: {
          [serviceId]: { ...driverService, models: [model] },
        },
      }),
      {
        modelServices: { [serviceId]: { ...staticService, models: [model] } },
      },
    );
    expect(toStatic.modelServices[serviceId]?.models[0]).toMatchObject({
      id: model.id,
      baseUrl: model.baseUrl,
      protocols: model.protocols,
    });
    expect(toStatic.modelServices[serviceId]?.models[0]?.modelsDevPrice).toBeUndefined();
  });
});

describe("worktreesDirectory", () => {
  it("remembers previous custom locations so their worktrees stay managed", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { worktreesDirectory: "/a" });
    expect(first.previousWorktreesDirectories).toEqual([]);
    const second = applyServerSettingsPatch(first, { worktreesDirectory: "/b" });
    expect(second.previousWorktreesDirectories).toEqual(["/a"]);
    const reset = applyServerSettingsPatch(second, { worktreesDirectory: "" });
    expect(reset.previousWorktreesDirectories).toEqual(["/a", "/b"]);
    const back = applyServerSettingsPatch(reset, { worktreesDirectory: "/a" });
    expect(back.previousWorktreesDirectories).toEqual(["/b"]);
  });
});

describe("synchronized model preferences", () => {
  it("supports provider identifiers that match inherited object keys", () => {
    const provider = ProviderInstanceId.make("toString");
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelsHidden: [{ provider, model: "example", hidden: true }],
    });
    expect(next.providerModelPreferences?.[provider]?.hiddenModels).toEqual(["example"]);
  });
  const provider = ProviderInstanceId.make("codex_work");
  const legacy = {
    favorites: [{ provider, model: "sol" }],
    providerModelPreferences: { [provider]: { hiddenModels: ["astra"], modelOrder: ["sol"] } },
  };

  it("keeps concurrent adds and removes of the same favorite idempotent", () => {
    const add = { setModelFavorites: [{ provider, model: "sol", favorite: true }] };
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, add);
    expect(applyServerSettingsPatch(first, add).favorites).toEqual([{ provider, model: "sol" }]);
    const remove = { setModelFavorites: [{ provider, model: "sol", favorite: false }] };
    const removed = applyServerSettingsPatch(first, remove);
    expect(applyServerSettingsPatch(removed, remove).favorites).toEqual([]);
    expect(first.favorites).toEqual([{ provider, model: "sol" }]);
  });

  it("preserves unrelated models and providers during bulk visibility and order edits", () => {
    const otherProvider = ProviderInstanceId.make("claude_work");
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerModelPreferences: {
        ...legacy.providerModelPreferences,
        [otherProvider]: { hiddenModels: ["opus"], modelOrder: ["sonnet", "opus"] },
      },
    });
    const mobile = applyServerSettingsPatch(initial, {
      setModelsHidden: [{ provider, model: "luna", hidden: true }],
    });
    const web = applyServerSettingsPatch(mobile, {
      setModelsHidden: [
        { provider, model: "astra", hidden: false },
        { provider, model: "sol", hidden: true },
      ],
      setProviderModelOrder: { provider, modelOrder: ["sol", "luna", "astra"] },
    });
    expect(initial.providerModelPreferences?.[provider]).toEqual(
      legacy.providerModelPreferences[provider],
    );
    expect(web.providerModelPreferences?.[provider]).toEqual({
      hiddenModels: ["luna", "sol"],
      modelOrder: ["sol", "luna", "astra"],
    });
    expect(web.providerModelPreferences?.[otherProvider]).toEqual(
      initial.providerModelPreferences?.[otherProvider],
    );
    expect(
      applyServerSettingsPatch(web, {
        setProviderModelOrder: { provider, modelOrder: [] },
      }).providerModelPreferences?.[provider],
    ).toEqual({ hiddenModels: ["luna", "sol"], modelOrder: [] });
  });

  it("migrates saved lists independently without claiming empty legacy lists", () => {
    expect(modelPreferencesMigrationPatch(DEFAULT_SERVER_SETTINGS, {})).toBeNull();
    const patch = modelPreferencesMigrationPatch(DEFAULT_SERVER_SETTINGS, legacy)!;
    const migrated = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch);
    expect(resolveModelPreferences(migrated)).toEqual(legacy);
    expect(modelPreferencesMigrationPatch(migrated, legacy)).toBeNull();
    const favoritesOnly = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { favorites: [] });
    expect(modelPreferencesMigrationPatch(favoritesOnly, legacy)).toEqual({
      migrateModelPreferences: { providerModelPreferences: legacy.providerModelPreferences },
    });
  });

  it("replaces visibility records so showing every model clears removed entries", () => {
    const migrated = applyServerSettingsPatch(
      DEFAULT_SERVER_SETTINGS,
      modelPreferencesMigrationPatch(DEFAULT_SERVER_SETTINGS, legacy)!,
    );
    const cleared = applyServerSettingsPatch(migrated, { providerModelPreferences: {} });
    expect(cleared.providerModelPreferences).toEqual({});
    expect(cleared.favorites).toEqual(legacy.favorites);
  });

  it("sets favorites without losing changes from other clients", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelFavorites: [{ provider, model: "sol", favorite: true }],
    });
    const second = applyServerSettingsPatch(first, {
      setModelFavorites: [{ provider, model: "astra", favorite: true }],
      migrateModelPreferences: { favorites: [] },
    });
    expect(second.favorites).toEqual([
      { provider, model: "sol" },
      { provider, model: "astra" },
    ]);
    const removed = applyServerSettingsPatch(second, {
      setModelFavorites: [{ provider, model: "sol", favorite: false }],
    });
    expect(removed.favorites).toEqual([{ provider, model: "astra" }]);
    expect(
      applyServerSettingsPatch(removed, {
        setModelFavorites: [{ provider, model: "astra", favorite: false }],
      }).favorites,
    ).toEqual([]);
  });

  it("unstars a favorite saved under an alias and stars it again by slug", () => {
    const other = ProviderInstanceId.make("codex_home");
    const model = (slug: string, aliases: ReadonlyArray<string>) => ({
      slug,
      name: slug,
      aliases,
      isCustom: false,
      capabilities: null,
    });
    // "carbon" is a slug here and an alias of another model. The slug wins.
    const providers = [
      { instanceId: provider, models: [model("carbon", ["default"]), model("flash", ["carbon"])] },
      { instanceId: other, models: [model("flash", ["default"])] },
    ];
    const favorites = [
      { provider, model: "default" },
      { provider, model: "carbon" },
      { provider, model: "default" },
      { provider, model: "sol" },
      { provider: other, model: "default" },
    ];
    expect(favorites.map((favorite) => resolveModelFavoriteSlug(providers, favorite))).toEqual([
      "carbon",
      "carbon",
      "carbon",
      "sol",
      "flash",
    ]);
    const row = { provider, model: "carbon" };
    const unstarred = applyServerSettingsPatch(
      { ...DEFAULT_SERVER_SETTINGS, favorites },
      { setModelFavorites: modelFavoriteChanges(providers, favorites, row, false) },
    );
    expect(unstarred.favorites).toEqual([favorites[3], favorites[4]]);
    expect(
      applyServerSettingsPatch(unstarred, {
        setModelFavorites: modelFavoriteChanges(providers, unstarred.favorites ?? [], row, true),
      }).favorites,
    ).toEqual([favorites[3], favorites[4], row]);
  });

  it("keeps the same model on different provider instances as separate favorites", () => {
    const otherProvider = ProviderInstanceId.make("codex_personal");
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelFavorites: [{ provider, model: "sol", favorite: true }],
    });
    const second = applyServerSettingsPatch(first, {
      setModelFavorites: [{ provider: otherProvider, model: "sol", favorite: true }],
    });
    expect(second.favorites).toEqual([
      { provider, model: "sol" },
      { provider: otherProvider, model: "sol" },
    ]);
    expect(
      applyServerSettingsPatch(second, {
        setModelFavorites: [{ provider, model: "sol", favorite: false }],
      }).favorites,
    ).toEqual([{ provider: otherProvider, model: "sol" }]);
  });
});

describe("notification settings patches", () => {
  const decodeChannel = Schema.decodeUnknownSync(NotificationWebhookChannel);
  const barkChannel = decodeChannel({
    id: "bark-phone",
    label: "Bark on my phone",
    provider: "bark",
    url: "https://api.day.app/abcdef/",
    events: ["turn_failed", "human_attention"],
  });
  const ntfyChannel = decodeChannel({
    ...barkChannel,
    id: "ntfy-tablet",
    provider: "ntfy",
    secret: "tk_presentation_poll",
  });

  it("merges notification patch fields and replaces the webhook list wholesale", () => {
    const withChannel = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      notifications: { webhooks: [barkChannel] },
    });
    expect(withChannel.notifications).toEqual({
      publicBaseUrl: null,
      webPushEnabled: true,
      webhooks: [barkChannel],
    });

    const disabled = applyServerSettingsPatch(withChannel, {
      notifications: { webPushEnabled: false },
    });
    expect(disabled.notifications).toEqual({
      publicBaseUrl: null,
      webPushEnabled: false,
      webhooks: [barkChannel],
    });

    const replaced = applyServerSettingsPatch(disabled, {
      notifications: { webhooks: [ntfyChannel] },
    });
    expect(replaced.notifications).toEqual({
      publicBaseUrl: null,
      webPushEnabled: false,
      webhooks: [ntfyChannel],
    });
  });

  it("keeps patched notification settings decodable for the next settings read", () => {
    const patched = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      notifications: { webPushEnabled: true, webhooks: [barkChannel, ntfyChannel] },
    });
    expect(decodeServerSettings(encodeServerSettings(patched)).notifications).toEqual(
      patched.notifications,
    );
  });
});

describe("resolveReviewGuideModelSelection", () => {
  it("falls back when the saved review guide provider cannot investigate a checkout", () => {
    const writer = createModelSelection(ProviderInstanceId.make("codex"), "gpt-6-luna");
    const openCode = createModelSelection(ProviderInstanceId.make("opencode"), "gpt-5");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      sourceControlWriterModelSelection: writer,
      reviewGuideModelSelection: openCode,
      providerInstances: {
        [writer.instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          config: {},
        },
        [openCode.instanceId]: {
          driver: ProviderDriverKind.make("opencode"),
          enabled: true,
          config: {},
        },
      },
    };
    const codexSnapshot = {
      instanceId: writer.instanceId,
      enabled: true,
      installed: true,
      investigatesCheckout: true,
    };

    expect(
      resolveReviewGuideModelSelection(
        settings,
        [
          codexSnapshot,
          {
            instanceId: openCode.instanceId,
            enabled: true,
            installed: true,
            investigatesCheckout: false,
          },
        ] as never,
        null,
      ),
    ).toBe(writer);

    // Legacy servers omit investigatesCheckout; keep the saved selection until reported.
    expect(
      resolveReviewGuideModelSelection(
        settings,
        [
          codexSnapshot,
          {
            instanceId: openCode.instanceId,
            enabled: true,
            installed: true,
          },
        ] as never,
        null,
      ),
    ).toBe(openCode);
  });
});
