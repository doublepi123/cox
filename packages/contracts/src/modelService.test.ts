import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_MODEL_SERVICE_RECOVERY,
  ModelServiceRecovery,
  ModelServiceBaseUrl,
  ModelServiceConfig,
  ModelServiceDiscoveryInput,
  ModelServiceDriver,
  ModelServiceId,
  ModelServicePluginAuth,
  ModelServicePluginChannel,
  ModelServicePluginField,
  ModelServicePluginInput,
  ModelServicePluginManifest,
  ModelServicePluginResult,
  ModelServiceStaticChannel,
} from "./modelService.ts";
import { ModelServiceBinding } from "./modelServiceBinding.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";
import { isSecretSetting, secretSettingsFields, ServerSettings } from "./settings.ts";

const decodeSettings = Schema.decodeSync(ServerSettings);
const encodeSettings = Schema.encodeSync(ServerSettings);
const decodeInstance = Schema.decodeSync(ProviderInstanceConfig);
const encodeInstance = Schema.encodeSync(ProviderInstanceConfig);
const decodeService = Schema.decodeSync(ModelServiceConfig);
const encodeService = Schema.encodeSync(ModelServiceConfig);
const decodeUnknownService = Schema.decodeUnknownSync(ModelServiceConfig);
const decodeDriver = Schema.decodeUnknownSync(ModelServiceDriver);
const decodeManifest = Schema.decodeUnknownSync(ModelServicePluginManifest);
const encodeManifest = Schema.encodeSync(ModelServicePluginManifest);
const decodePluginField = Schema.decodeUnknownSync(ModelServicePluginField);
const encodePluginField = Schema.encodeSync(ModelServicePluginField);
const decodePluginInput = Schema.decodeUnknownSync(ModelServicePluginInput);
const encodePluginInput = Schema.encodeSync(ModelServicePluginInput);
const decodePluginAuth = Schema.decodeUnknownSync(ModelServicePluginAuth);
const encodePluginAuth = Schema.encodeSync(ModelServicePluginAuth);
const decodePluginResult = Schema.decodeUnknownSync(ModelServicePluginResult);
const encodePluginResult = Schema.encodeSync(ModelServicePluginResult);
const decodePluginChannel = Schema.decodeUnknownSync(ModelServicePluginChannel);
const encodePluginChannel = Schema.encodeSync(ModelServicePluginChannel);
const decodeBinding = Schema.decodeUnknownSync(ModelServiceBinding);
const encodeBinding = Schema.encodeSync(ModelServiceBinding);
const decodeUrl = Schema.decodeSync(ModelServiceBaseUrl);
const decodeId = Schema.decodeSync(ModelServiceId);

describe("model service contracts", () => {
  it("rejects combined preview and metadata-only discovery", () => {
    const decode = Schema.decodeUnknownSync(ModelServiceDiscoveryInput);
    expect(() => decode({ serviceId: "shared", preview: true, metadataOnly: true })).toThrow();
  });

  it("round-trips a single API protocol and rejects conflicting legacy settings", () => {
    const input = {
      name: "Single API",
      baseUrl: "https://models.test",
      protocol: "gemini",
    } as const;
    const service = decodeUnknownService(input);
    expect(decodeService(encodeService(service))).toEqual(service);
    expect(() => decodeUnknownService({ ...input, protocols: ["openai-chat"] })).toThrow();
  });

  it("keeps encrypted replay opt-in and round-trips service and model overrides", () => {
    const legacy = decodeService({
      name: "Old service",
      baseUrl: "https://models.test",
      protocols: ["openai-responses"],
      models: [{ id: "old" }],
    });
    expect(legacy.encryptedReasoningReplay).toBeUndefined();
    expect(legacy.models[0]?.encryptedReasoningReplay).toBeUndefined();
    for (const policy of ["preserve", "omit"] as const) {
      const service = decodeService({
        ...legacy,
        encryptedReasoningReplay: policy,
        models: [
          { id: "inherit" },
          { id: "keep", encryptedReasoningReplay: "preserve" },
          { id: "drop", encryptedReasoningReplay: "omit" },
        ],
      });
      expect(decodeService(encodeService(service))).toEqual(service);
      const id = ModelServiceId.make("shared");
      const settings = decodeSettings({ modelServices: { [id]: service } });
      expect(decodeSettings(encodeSettings(settings)).modelServices[id]).toEqual(service);
    }
    expect(() =>
      decodeUnknownService({ ...legacy, encryptedReasoningReplay: "automatic" }),
    ).toThrow();
    expect(() =>
      decodeUnknownService({ ...legacy, models: [{ id: "bad", encryptedReasoningReplay: true }] }),
    ).toThrow();
  });

  it("defaults recovery for existing services and validates bounded overrides", () => {
    const recovery = Schema.decodeUnknownSync(ModelServiceRecovery);
    expect(recovery({})).toEqual(DEFAULT_MODEL_SERVICE_RECOVERY);
    expect(DEFAULT_MODEL_SERVICE_RECOVERY).toEqual({
      retryEnabled: true,
      retryOn429: false,
      retryNonTransientErrors: true,
      retryToolRequests: true,
      hedgeEnabled: true,
      hedgeDelayMs: 30000,
      reasoningHedgeDelayMs: 60000,
      maxAttempts: 12,
      budgetMs: 600000,
      responseHeadersTimeoutMs: 300000,
      maxConcurrent: 5,
    });
    expect(recovery({ retryEnabled: false, hedgeEnabled: true }).retryEnabled).toBe(false);
    expect(recovery({ retryNonTransientErrors: false, retryToolRequests: false })).toMatchObject({
      retryNonTransientErrors: false,
      retryToolRequests: false,
    });
    expect(recovery({ maxConcurrent: 10 }).maxConcurrent).toBe(10);
    for (const retryOn429 of [false, true]) {
      for (const respectRetryAfter of [false, true]) {
        const decoded = recovery({ retryOn429, respectRetryAfter });
        expect(decoded.retryOn429).toBe(retryOn429);
        expect(decoded).not.toHaveProperty("respectRetryAfter");
      }
    }
    for (const invalid of [
      { maxAttempts: 0 },
      { maxConcurrent: 11 },
      { hedgeDelayMs: -1 },
      { reasoningHedgeDelayMs: 0 },
      { budgetMs: 0 },
      { responseHeadersTimeoutMs: 0 },
      { responseHeadersTimeoutMs: 1800001 },
      { maxAttempts: 1.5 },
    ])
      expect(() => recovery(invalid)).toThrow();
    const service = decodeService({
      name: "Old service",
      baseUrl: "https://api.test",
      protocols: ["openai-chat"],
    });
    expect(service.recovery).toEqual(DEFAULT_MODEL_SERVICE_RECOVERY);
    expect(recovery({ hedgeDelayMs: 15000, reasoningHedgeDelayMs: 45000 })).toMatchObject({
      hedgeDelayMs: 15000,
      reasoningHedgeDelayMs: 45000,
      responseHeadersTimeoutMs: 300000,
    });
    expect(
      decodeService(
        encodeService({
          ...service,
          recovery: recovery({
            retryOn429: true,
            retryNonTransientErrors: true,
            retryToolRequests: true,
            maxAttempts: 20,
          }),
        }),
      ).recovery,
    ).toMatchObject({
      retryOn429: true,
      retryNonTransientErrors: true,
      retryToolRequests: true,
      maxAttempts: 20,
    });
  });
  it("retains multimodal metadata across settings serialization", () => {
    const service = decodeService({
      name: "Shared",
      baseUrl: "https://api.test",
      protocols: ["openai-chat"],
      models: [
        {
          id: "gpt-test",
          inputModalities: ["text", "image", "audio"],
          outputModalities: ["text"],
          supportsReasoning: true,
          supportsTools: false,
          capabilities: { contextWindow: 128000, supportsImages: true },
        },
      ],
    });
    expect(decodeService(encodeService(service))).toEqual(service);
    expect(service.models[0]?.inputModalities).toEqual(["text", "image", "audio"]);
  });
  it("keeps existing settings compatible and preserves exact model IDs in bindings", () => {
    expect(decodeSettings({}).modelServices).toEqual({});
    const instance = decodeInstance({
      driver: "codex",
      modelService: {
        serviceId: "shared",
        modelIds: ["Vendor/Exact"],
        defaultModel: "Vendor/Exact",
      },
    });
    expect(decodeInstance(encodeInstance(instance))).toEqual(instance);
    expect(instance.modelService?.modelIds).toEqual(["Vendor/Exact"]);
    expect(
      decodeService({
        name: "Shared",
        baseUrl: "https://api.test",
        protocols: ["openai-chat"],
      }),
    ).toMatchObject({ revision: 0, enabled: true, headers: {}, models: [] });
  });

  it("rejects unsafe URLs, empty protocol lists and path-like service IDs", () => {
    for (const url of [
      "file:///tmp/key",
      "https://user:secret@api.test",
      "https://api.test?key=secret",
      "https://api.test#fragment",
    ])
      expect(() => decodeUrl(url)).toThrow();
    expect(() => decodeId("../shared")).toThrow();
    expect(() =>
      decodeUnknownService({
        name: "Shared",
        baseUrl: "https://api.test",
        protocols: [],
      }),
    ).toThrow();
  });

  it("decodes plugin-only services without a URL or protocol and preserves driver config", () => {
    const config = {
      endpoint: "https://driver.test/v1",
      nested: { retries: 3, flags: [true, null] },
    };
    const input = {
      name: "Plugin service",
      driver: { kind: "future-driver", config },
    };
    const service = decodeUnknownService(input);
    expect(service.baseUrl).toBe("");
    expect(service.driver).toEqual({ kind: "future-driver", config, secrets: {} });
    expect(service).not.toHaveProperty("protocol");
    expect(service).not.toHaveProperty("protocols");
    expect(service).not.toHaveProperty("authHeaderMode");
    expect(service).not.toHaveProperty("authCommand");
    expect(decodeUnknownService(encodeService(service))).toEqual(service);
  });

  it("defaults driver config and secrets while preserving unknown values and secret references", () => {
    expect(decodeDriver({ kind: "future-driver" })).toEqual({
      kind: "future-driver",
      config: {},
      secrets: {},
    });
    const reference = { provider: "1Password", reference: "op://vault/item/key" };
    const service = decodeUnknownService({
      name: "Configured driver",
      driver: {
        kind: "future-driver",
        config: { region: "eu", retries: 2, options: { streaming: true } },
        secrets: { apiKey: reference, base: "literal" },
      },
    });
    expect(service.driver?.config).toEqual({
      region: "eu",
      retries: 2,
      options: { streaming: true },
    });
    expect(service.driver?.secrets).toEqual({ apiKey: reference, base: "literal" });
    expect(decodeUnknownService(encodeService(service))).toEqual(service);
  });

  it("rejects incomplete static services, conflicting protocols and retired credentials", () => {
    expect(() => decodeUnknownService({ name: "No URL", protocols: ["openai-chat"] })).toThrow();
    expect(() =>
      decodeUnknownService({ name: "Empty URL", baseUrl: "", protocols: ["openai-chat"] }),
    ).toThrow();
    expect(() =>
      decodeUnknownService({ name: "No protocol", baseUrl: "https://api.test" }),
    ).toThrow();
    expect(() =>
      decodeUnknownService({
        name: "Mixed auth",
        baseUrl: "https://api.test",
        protocols: ["openai-chat"],
        authCommand: "installed-auth",
        driver: { kind: "future-driver" },
      }),
    ).toThrow();
    expect(() =>
      decodeUnknownService({
        name: "Shell command",
        baseUrl: "https://api.test",
        protocols: ["openai-chat"],
        authCommand: "sh -c token",
      }),
    ).toThrow();
    expect(() =>
      decodeUnknownService({
        name: "Both protocols",
        driver: { kind: "future-driver" },
        protocol: "gemini",
        protocols: ["openai-chat"],
      }),
    ).toThrow();
    const staticService = decodeUnknownService({
      name: "Static API",
      baseUrl: "https://api.test",
      protocols: ["openai-chat"],
      authHeaderMode: "x-api-key",
    });
    expect(staticService.authHeaderMode).toBe("x-api-key");
    expect(decodeUnknownService(encodeService(staticService))).toEqual(staticService);
    expect(() =>
      decodeUnknownService({ ...staticService, authCommand: "installed-auth" }),
    ).toThrow();
    const driverService = decodeUnknownService({
      name: "Explicit driver protocol",
      driver: { kind: "future-driver" },
      protocol: "gemini",
    });
    expect(decodeUnknownService(encodeService(driverService))).toEqual(driverService);
  });

  it("rejects invalid URLs on services, drivers and models", () => {
    for (const baseUrl of [
      "file:///tmp/key",
      "https://user:secret@api.test",
      "https://api.test?key=secret",
      "https://api.test#fragment",
      "not-a-url",
    ]) {
      expect(() => decodeUnknownService({ name: "Static", baseUrl, protocol: "gemini" })).toThrow();
      expect(() =>
        decodeUnknownService({ name: "Driver", baseUrl, driver: { kind: "future-driver" } }),
      ).toThrow();
      expect(() =>
        decodeUnknownService({
          name: "Model URL",
          baseUrl: "https://api.test",
          protocol: "gemini",
          models: [{ id: "model", baseUrl }],
        }),
      ).toThrow();
    }
    const modelService = decodeUnknownService({
      name: "Model URL",
      baseUrl: "https://api.test",
      protocol: "gemini",
      models: [{ id: "model", baseUrl: "https://model.test/v1" }],
    });
    expect(modelService.models[0]?.baseUrl).toBe("https://model.test/v1");
    expect(decodeUnknownService(encodeService(modelService))).toEqual(modelService);
    const modelWithoutUrl = decodeUnknownService({
      name: "Model without URL",
      baseUrl: "https://api.test",
      protocol: "gemini",
      models: [{ id: "model" }],
    });
    const encoded = encodeService(modelWithoutUrl);
    expect(encoded.models).toHaveLength(1);
    expect(encoded.models?.[0]).not.toHaveProperty("baseUrl");
  });

  it("defaults manifest args and allowed environment and round-trips exact optional fields", () => {
    const manifest = decodeManifest({
      id: "vendor.plugin-1",
      name: "Vendor",
      command: "/opt/vendor/plugin",
      permissions: { allowedHosts: ["api.vendor.test:8443"] },
      capabilities: ["models.discover"],
    });
    expect(manifest.args).toEqual([]);
    expect(manifest.permissions).toEqual({
      allowedHosts: ["api.vendor.test:8443"],
      allowedEnv: [],
    });
    expect(manifest).not.toHaveProperty("configSchema");
    expect(decodeManifest(encodeManifest(manifest))).toEqual(manifest);

    const configured = decodeManifest({
      ...manifest,
      args: ["serve", "--stdio"],
      permissions: { allowedHosts: [], allowedEnv: ["API_TOKEN"] },
      configSchema: {
        type: "object",
        properties: {
          endpoint: { type: "string", title: "Endpoint", order: 1 },
          retries: { type: "integer", default: 2, visibleWhen: { endpoint: "custom" } },
        },
      },
    });
    expect(configured.configSchema?.properties.endpoint).toEqual({
      type: "string",
      title: "Endpoint",
      order: 1,
    });
    expect(configured.configSchema).not.toHaveProperty("required");
    expect(decodeManifest(encodeManifest(configured))).toEqual(configured);
    expect(decodePluginField({ type: "number" })).toEqual({ type: "number" });
    expect(encodePluginField(decodePluginField({ type: "string" }))).toEqual({ type: "string" });
    expect(() => decodeManifest({ ...manifest, id: "../vendor" })).toThrow();
  });

  it("round-trips plugin RPC inputs and results with exact optional fields", () => {
    for (const input of [
      { action: "list" },
      { action: "auth.status", serviceId: "shared" },
      { action: "auth.loginBegin", serviceId: "shared" },
      { action: "auth.loginComplete", serviceId: "shared", code: "device-code" },
    ] as const) {
      const decoded = decodePluginInput(input);
      expect(encodePluginInput(decoded)).toEqual(decoded);
    }
    const auth = decodePluginAuth({ status: "unauthenticated" });
    expect(encodePluginAuth(auth)).toEqual({ status: "unauthenticated" });
    const result = decodePluginResult({
      plugins: [
        {
          id: "vendor.plugin-1",
          name: "Vendor",
          permissions: { allowedHosts: ["api.vendor.test:8443"], allowedEnv: [] },
          capabilities: ["models.discover"],
        },
      ],
      auth: { status: "authenticated", expiresAt: "2030-01-01T00:00:00.000Z" },
    });
    expect(result.plugins?.[0]).not.toHaveProperty("command");
    expect(result.plugins?.[0]).not.toHaveProperty("args");
    expect(decodePluginResult(encodePluginResult(result))).toEqual(result);
  });

  it("adds optional scheduling fields to bindings without changing legacy payloads", () => {
    const legacy = decodeBinding({
      routingMode: "model",
      serviceId: "shared",
      defaultModel: "vendor/exact",
    });
    expect(legacy).not.toHaveProperty("schedulingPolicy");
    expect(legacy).not.toHaveProperty("stickyTtlMs");
    expect(decodeBinding(encodeBinding(legacy))).toEqual(legacy);

    const scheduled = decodeBinding({
      routingMode: "model",
      schedulingPolicy: "sticky",
      stickyTtlMs: 900000,
      sources: [
        { serviceId: "primary", priority: 0, modelIds: ["model-a"] },
        { serviceId: "legacy-order", modelIds: ["model-b"] },
      ],
    });
    expect(scheduled.schedulingPolicy).toBe("sticky");
    expect(scheduled.stickyTtlMs).toBe(900000);
    expect(scheduled.sources?.[0]).toMatchObject({ serviceId: "primary", priority: 0 });
    expect(scheduled.sources?.[1]).not.toHaveProperty("priority");
    expect(decodeBinding(encodeBinding(scheduled))).toEqual(scheduled);

    expect(
      decodeBinding({ serviceId: "shared", schedulingPolicy: "round-robin" }).schedulingPolicy,
    ).toBe("round-robin");
    expect(
      decodeBinding({ serviceId: "shared", schedulingPolicy: "ordered", stickyTtlMs: 0 })
        .stickyTtlMs,
    ).toBe(0);
    expect(
      decodeBinding({ routingMode: "model", sources: [{ serviceId: "edge", priority: 9999 }] })
        .sources?.[0]?.priority,
    ).toBe(9999);
    expect(() => decodeBinding({ serviceId: "shared", schedulingPolicy: "fastest" })).toThrow();
    expect(() => decodeBinding({ serviceId: "shared", stickyTtlMs: -1 })).toThrow();
    expect(() => decodeBinding({ serviceId: "shared", stickyTtlMs: 1.5 })).toThrow();
    expect(() =>
      decodeBinding({ routingMode: "model", sources: [{ serviceId: "over", priority: 10000 }] }),
    ).toThrow();
    expect(() =>
      decodeBinding({ routingMode: "model", sources: [{ serviceId: "under", priority: -1 }] }),
    ).toThrow();
  });

  it("extends service configs with scheduling, quota threshold and channel overrides", () => {
    const base = {
      name: "Pooled",
      baseUrl: "https://api.test",
      protocols: ["openai-chat"],
    } as const;
    const legacy = decodeUnknownService(base);
    for (const key of [
      "schedulingPolicy",
      "stickyTtlMs",
      "quotaThreshold",
      "channelOverrides",
      "staticChannels",
    ])
      expect(legacy).not.toHaveProperty(key);

    const service = decodeUnknownService({
      ...base,
      schedulingPolicy: "round-robin",
      stickyTtlMs: 1800000,
      quotaThreshold: 80,
      channelOverrides: { primary: { enabled: true, priority: 10 }, backup: {} },
    });
    expect(service.schedulingPolicy).toBe("round-robin");
    expect(service.stickyTtlMs).toBe(1800000);
    expect(service.quotaThreshold).toBe(80);
    expect(service.channelOverrides?.primary).toEqual({ enabled: true, priority: 10 });
    expect(service.channelOverrides?.backup).toEqual({});
    expect(decodeUnknownService(encodeService(service))).toEqual(service);
    const id = ModelServiceId.make("pooled");
    const settings = decodeSettings({ modelServices: { [id]: service } });
    expect(decodeSettings(encodeSettings(settings)).modelServices[id]).toEqual(service);

    expect(decodeUnknownService({ ...base, quotaThreshold: 1 }).quotaThreshold).toBe(1);
    expect(decodeUnknownService({ ...base, quotaThreshold: 100 }).quotaThreshold).toBe(100);
    for (const invalid of [
      { quotaThreshold: 0 },
      { quotaThreshold: 101 },
      { quotaThreshold: 60.5 },
      { schedulingPolicy: "fastest" },
      { stickyTtlMs: -1 },
      { channelOverrides: { primary: { priority: 10000 } } },
      { channelOverrides: { "bad id": {} } },
    ])
      expect(() => decodeUnknownService({ ...base, ...invalid })).toThrow();
  });

  it("declares static channel keys as nested settings secrets with stable slug IDs", () => {
    const base = {
      name: "Pooled",
      baseUrl: "https://api.test",
      protocols: ["openai-chat"],
    } as const;
    const service = decodeUnknownService({
      ...base,
      staticChannels: [
        { id: "primary", name: "Primary", apiKey: "key-one" },
        { id: "backup", name: "Backup", apiKey: "key-two", group: "free" },
      ],
    });
    expect(service.staticChannels).toEqual([
      { id: "primary", name: "Primary", apiKey: "key-one" },
      { id: "backup", name: "Backup", apiKey: "key-two", group: "free" },
    ]);
    expect(decodeUnknownService(encodeService(service))).toEqual(service);
    const id = ModelServiceId.make("static");
    const settings = decodeSettings({ modelServices: { [id]: service } });
    expect(decodeSettings(encodeSettings(settings)).modelServices[id]).toEqual(service);

    expect(isSecretSetting(ModelServiceStaticChannel.fields.apiKey)).toBe(true);
    expect(isSecretSetting(ModelServiceStaticChannel.fields.id)).toBe(false);
    expect(isSecretSetting(ModelServiceStaticChannel.fields.group)).toBe(false);
    expect(secretSettingsFields(ModelServiceConfig)).toEqual(["apiKey", "headers"]);

    for (const invalid of [
      { staticChannels: [] },
      { staticChannels: [{ id: "primary", name: "Primary", apiKey: "" }] },
      { staticChannels: [{ id: "bad id", name: "Primary", apiKey: "key" }] },
      { staticChannels: [{ id: ".hidden", name: "Primary", apiKey: "key" }] },
      {
        staticChannels: [
          { id: "dup", name: "First", apiKey: "key-one" },
          { id: "dup", name: "Second", apiKey: "key-two" },
        ],
      },
    ])
      expect(() => decodeUnknownService({ ...base, ...invalid })).toThrow();
    const stripped = decodeUnknownService({
      ...base,
      staticChannels: [
        { id: "orphan", name: "Orphan", apiKey: "key", baseUrl: "https://api.test" },
      ],
    });
    expect(stripped.staticChannels).toEqual([{ id: "orphan", name: "Orphan", apiKey: "key" }]);
    expect(() =>
      decodeUnknownService({
        name: "Driver pool",
        driver: { kind: "future-driver" },
        staticChannels: [{ id: "primary", name: "Primary", apiKey: "key-one" }],
      }),
    ).toThrow();
  });

  it("round-trips plugin channel declarations and strips unknown members", () => {
    const channel = decodePluginChannel({
      id: "primary",
      name: "Primary",
      group: "team",
      models: [{ id: "model-a" }, { id: "model-b", available: false }],
      baseUrl: "https://channel.test/v1",
      defaultEnabled: true,
      defaultPriority: 5,
      quota: {
        usedPercent: 42.5,
        exhausted: false,
        detail: "Pool at 42.5%",
        resetsAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-26T12:00:00.000Z",
        overageAllowed: true,
        poolId: "pool-1",
      },
      cooldownUntil: 1790000000000,
    });
    expect(decodePluginChannel(encodePluginChannel(channel))).toEqual(channel);
    const result = decodePluginResult({
      channels: [channel, { id: "backup", name: "Backup", models: [] }],
    });
    expect(result.channels?.[1]).toEqual({ id: "backup", name: "Backup", models: [] });
    expect(result.channels?.[1]).not.toHaveProperty("group");
    expect(decodePluginResult(encodePluginResult(result))).toEqual(result);

    const legacy = decodePluginResult({ auth: { status: "authenticated" } });
    expect(legacy).not.toHaveProperty("channels");
    const future = decodePluginResult({
      channels: [
        {
          id: "future",
          name: "Future",
          models: [],
          apiKey: "sk-raw",
          quota: { usedPercent: 1, novelty: true },
        },
      ],
    });
    expect(future.channels?.[0]).toEqual({
      id: "future",
      name: "Future",
      models: [],
      quota: { usedPercent: 1 },
    });

    expect(() => decodePluginChannel({ name: "No ID", models: [] })).toThrow();
    expect(() => decodePluginChannel({ id: "bad id", name: "Bad", models: [] })).toThrow();
    expect(() =>
      decodePluginChannel({
        id: "c",
        name: "Bad URL",
        models: [],
        baseUrl: "https://user:pw@channel.test",
      }),
    ).toThrow();
  });

  it("adds channels.discover and config option dependencies to plugin inputs", () => {
    const discover = decodePluginInput({ action: "channels.discover", serviceId: "shared" });
    expect(encodePluginInput(discover)).toEqual(discover);
    const options = decodePluginInput({
      action: "config.options",
      serviceId: "shared",
      field: "workspace",
      dependencies: { tier: "team", seats: 5, sso: true, regions: ["eu", "us"] },
    });
    expect(encodePluginInput(options)).toEqual(options);
    expect(
      decodePluginInput({ action: "config.options", serviceId: "shared", field: "workspace" }),
    ).not.toHaveProperty("dependencies");
    expect(() => decodePluginInput({ action: "channels.discover" })).toThrow();
    expect(() =>
      decodePluginInput({ action: "channels.discover", serviceId: "../shared" }),
    ).toThrow();
    expect(() =>
      decodePluginInput({
        action: "config.options",
        serviceId: "shared",
        field: "workspace",
        dependencies: { nested: { object: true } },
      }),
    ).toThrow();
  });

  it("annotates manifest and plugin info connection fields and auth summaries", () => {
    const manifest = decodeManifest({
      id: "vendor.plugin-1",
      name: "Vendor",
      command: "/opt/vendor/plugin",
      permissions: { allowedHosts: [] },
      capabilities: ["channels.discover"],
      connectionFields: {
        baseUrl: "required",
        modelsPath: "hidden",
        protocols: "optional",
        headers: "optional",
      },
    });
    expect(manifest.connectionFields).toEqual({
      baseUrl: "required",
      modelsPath: "hidden",
      protocols: "optional",
      headers: "optional",
    });
    expect(decodeManifest(encodeManifest(manifest))).toEqual(manifest);
    expect(
      decodeManifest({
        id: "vendor.plugin-1",
        name: "Vendor",
        command: "/opt/vendor/plugin",
        permissions: { allowedHosts: [] },
        capabilities: [],
      }),
    ).not.toHaveProperty("connectionFields");
    expect(() => decodeManifest({ ...manifest, connectionFields: { baseUrl: "maybe" } })).toThrow();

    const result = decodePluginResult({
      plugins: [
        {
          id: "vendor.plugin-1",
          name: "Vendor",
          permissions: { allowedHosts: [], allowedEnv: [] },
          capabilities: ["channels.discover"],
          connectionFields: { baseUrl: "hidden" },
        },
      ],
      auth: {
        status: "authenticated",
        summary: { account: "acct-1", site: "site-1", availableChannels: 2, totalChannels: 3 },
      },
    });
    expect(result.plugins?.[0]?.connectionFields).toEqual({ baseUrl: "hidden" });
    expect(result.auth?.summary).toEqual({
      account: "acct-1",
      site: "site-1",
      availableChannels: 2,
      totalChannels: 3,
    });
    expect(decodePluginResult(encodePluginResult(result))).toEqual(result);
    expect(decodePluginAuth({ status: "authenticated" })).not.toHaveProperty("summary");
  });

  it("accepts enum options and field dependencies on plugin config fields", () => {
    const field = decodePluginField({
      type: "string",
      enumOptions: [
        { value: "us", label: "US" },
        { value: "eu", label: "EU", disabled: true, badge: "soon" },
      ],
      dependsOn: ["region"],
    });
    expect(encodePluginField(field)).toEqual(field);
    expect(decodePluginField({ type: "boolean" })).not.toHaveProperty("enumOptions");
    expect(decodePluginField({ type: "boolean" })).not.toHaveProperty("dependsOn");
    expect(() =>
      decodePluginField({ type: "string", enumOptions: [{ label: "No value" }] }),
    ).toThrow();
    expect(() => decodePluginField({ type: "string", dependsOn: "region" })).toThrow();
  });
});
