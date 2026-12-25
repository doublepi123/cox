import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  type ServerSettings,
  NotificationWebhookChannel,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "./config.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as Settings from "./serverSettings.ts";
import { resolveWebhookChannelSecret } from "./notifications/WebhookNotificationService.ts";
import {
  mapSettingsSecrets,
  mapSettingsSecretValues,
  SECRET_REDACTED,
  withoutRedirectedSecrets,
  withoutRemovedSecretProviderReferences,
} from "./settingsSecrets.ts";

const removed = SecretProviderId.make("removed");
const kept = SecretProviderId.make("kept");
const instanceId = ProviderInstanceId.make("pi_secrets");
const reference = { provider: removed, reference: "op://Private/item/field" };
const retained = { provider: kept, reference: "op://Work/item/field" };
const decodeWebhookChannel = Schema.decodeSync(NotificationWebhookChannel);
const decodeModelService = Schema.decodeSync(ModelServiceConfig);
const provider = {
  kind: SecretProviderKind.make("one_password"),
  label: "Vault",
  config: { account: "test" },
};
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  secretProviders: { [removed]: provider, [kept]: provider },
  sourceControlHosts: {
    gitcafe: { token: reference },
    bitbucket: { accessToken: retained, email: "me@example.test" },
  },
  providerInstances: {
    [instanceId]: {
      driver: ProviderDriverKind.make("pi"),
      config: { apiKey: reference, agentDir: "/configured" },
      environment: [
        { name: "TOKEN", value: reference, sensitive: true },
        { name: "RETAINED", value: retained, sensitive: true },
        { name: "BASE_URL", value: "https://example.test", sensitive: false },
      ],
    },
  },
};

describe("removed secret provider references", () => {
  it.each(["omo", "omp"])(
    "handles %s API keys through the same secret mapping and removal flow",
    (driver) => {
      const current = {
        ...settings,
        providerInstances: {
          [instanceId]: {
            ...settings.providerInstances[instanceId]!,
            driver: ProviderDriverKind.make(driver),
          },
        },
      };
      const mapped = mapSettingsSecretValues(current, (value) =>
        typeof value === "string" ? value : "replaced",
      );
      expect(mapped.providerInstances[instanceId]?.config).toEqual({
        apiKey: "replaced",
        agentDir: "/configured",
      });
      const cleaned = withoutRemovedSecretProviderReferences(current, {
        ...current,
        secretProviders: { [kept]: provider },
      });
      expect(cleaned.providerInstances[instanceId]?.config).toEqual({
        apiKey: "",
        agentDir: "/configured",
      });
    },
  );
  it("clears only credentials referencing a removed provider, without mutating saved settings", () => {
    const next = { ...settings, secretProviders: { [kept]: provider } };
    const cleaned = withoutRemovedSecretProviderReferences(settings, next);
    expect(cleaned.sourceControlHosts.gitcafe?.token).toBe("");
    expect(cleaned.sourceControlHosts.bitbucket).toEqual(settings.sourceControlHosts.bitbucket);
    expect(cleaned.providerInstances[instanceId]?.config).toEqual({
      apiKey: "",
      agentDir: "/configured",
    });
    expect(cleaned.providerInstances[instanceId]?.environment).toEqual(
      settings.providerInstances[instanceId]?.environment?.slice(1),
    );
    expect(settings.sourceControlHosts.gitcafe?.token).toEqual(reference);
    expect(settings.providerInstances[instanceId]?.environment).toHaveLength(3);
  });

  it("leaves unchanged settings and provider variables alone during field mapping", () => {
    expect(withoutRemovedSecretProviderReferences(settings, settings)).toBe(settings);
    const slots: string[] = [];
    const mapped = mapSettingsSecretValues(settings, (value, name) => {
      slots.push(name);
      return typeof value === "string" ? value : "replaced";
    });
    expect(mapped.sourceControlHosts.gitcafe?.token).toBe("replaced");
    expect(mapped.providerInstances[instanceId]?.environment).toEqual(
      settings.providerInstances[instanceId]?.environment,
    );
    expect(new Set(slots).size).toBe(slots.length);
  });
});

describe("model service driver secrets", () => {
  const serviceId = ModelServiceId.make("driver-secrets");
  const pluginService = decodeModelService({
    name: "Plugin service",
    driver: {
      kind: "acme",
      config: { region: "us" },
      secrets: {
        token: "driver-token",
        removedReference: reference,
        retainedReference: retained,
      },
    },
  });
  const pluginSettings: ServerSettings = {
    ...settings,
    modelServices: { [serviceId]: pluginService },
  };

  it("maps, redacts and clears nested driver secrets with provider references", () => {
    const names: string[] = [];
    const mapped = mapSettingsSecrets(pluginSettings, (secret) => {
      if (secret.value === "driver-token") {
        names.push(secret.secretName);
        return { value: "mapped-driver-token", redacted: false };
      }
      return secret;
    });
    expect(names).toHaveLength(1);
    expect(mapped.modelServices[serviceId]?.driver?.secrets).toEqual({
      token: "mapped-driver-token",
      removedReference: reference,
      retainedReference: retained,
    });
    const redacted = mapSettingsSecrets(pluginSettings, (secret) =>
      secret.sensitive
        ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
        : secret,
    );
    expect(redacted.modelServices[serviceId]?.driver?.secrets).toEqual({
      token: SECRET_REDACTED,
      removedReference: reference,
      retainedReference: retained,
    });
    const valueNames: string[] = [];
    mapSettingsSecretValues(pluginSettings, (value, name) => {
      valueNames.push(name);
      return value;
    });
    expect(new Set(valueNames).size).toBe(valueNames.length);
    const cleaned = withoutRemovedSecretProviderReferences(pluginSettings, {
      ...pluginSettings,
      secretProviders: { [kept]: provider },
    });
    expect(cleaned.modelServices[serviceId]?.driver?.secrets).toEqual({
      token: "driver-token",
      removedReference: "",
      retainedReference: retained,
    });
  });

  it("clears retained secrets on driver kind changes and static or dynamic handoff", () => {
    const current = decodeModelService({
      name: "Plugin",
      baseUrl: "https://models.test/v1",
      protocols: ["openai-chat"],
      apiKey: SECRET_REDACTED,
      headers: { "x-key": SECRET_REDACTED, "x-plain": "plain" },
      driver: {
        kind: "acme",
        config: {},
        secrets: {
          token: SECRET_REDACTED,
          retainedReference: retained,
          fresh: "old",
        },
      },
      models: [{ id: "model" }],
    });
    const currentSettings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      secretProviders: { [kept]: provider },
      modelServices: { [serviceId]: current },
    };
    const sameKind = decodeModelService({
      ...current,
      name: "Renamed",
    });
    expect(
      withoutRedirectedSecrets(currentSettings, {
        ...currentSettings,
        modelServices: { [serviceId]: sameKind },
      }).modelServices[serviceId]?.driver?.secrets,
    ).toEqual(current.driver?.secrets);
    const changedKind = decodeModelService({
      ...current,
      driver: {
        kind: "other",
        config: {},
        secrets: {
          token: SECRET_REDACTED,
          retainedReference: retained,
          fresh: "new",
        },
      },
    });
    const changed = withoutRedirectedSecrets(currentSettings, {
      ...currentSettings,
      modelServices: { [serviceId]: changedKind },
    }).modelServices[serviceId];
    expect(changed?.apiKey).toBe("");
    expect(changed?.headers).toEqual({ "x-key": "", "x-plain": "plain" });
    expect(changed?.driver?.secrets).toEqual({
      token: "",
      retainedReference: "",
      fresh: "new",
    });
    const legacy = decodeModelService({
      name: "Static",
      baseUrl: "https://models.test/v1",
      protocols: ["openai-chat"],
      apiKey: SECRET_REDACTED,
      headers: { "x-key": SECRET_REDACTED, "x-plain": "plain" },
      models: [{ id: "model" }],
    });
    const handoff = decodeModelService({
      ...legacy,
      driver: {
        kind: "acme",
        config: {},
        secrets: { token: SECRET_REDACTED, fresh: "new" },
      },
    });
    const handed = withoutRedirectedSecrets(
      { ...DEFAULT_SERVER_SETTINGS, modelServices: { [serviceId]: legacy } },
      { ...DEFAULT_SERVER_SETTINGS, modelServices: { [serviceId]: handoff } },
    ).modelServices[serviceId];
    expect(handed?.apiKey).toBe("");
    expect(handed?.headers).toEqual({ "x-key": "", "x-plain": "plain" });
    expect(handed?.driver?.secrets).toEqual({ token: "", fresh: "new" });
    const auth = decodeModelService({
      ...legacy,
      authCommand: "installed-auth",
    });
    const authed = withoutRedirectedSecrets(
      { ...DEFAULT_SERVER_SETTINGS, modelServices: { [serviceId]: legacy } },
      { ...DEFAULT_SERVER_SETTINGS, modelServices: { [serviceId]: auth } },
    ).modelServices[serviceId];
    expect(authed?.apiKey).toBe("");
    expect(authed?.headers).toEqual({ "x-key": "", "x-plain": "plain" });
  });
});

describe("webhook secret persistence", () => {
  it("stores, redacts, preserves, clears and removes channel credentials through settings patches", async () => {
    const channel = decodeWebhookChannel({
      id: "private/channel",
      label: "Private channel",
      provider: "json",
      url: "https://example.test/hook",
      secret: "webhook-private-key",
      events: ["human_attention"],
    });
    const layer = Settings.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "cox-webhook-secrets-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* Settings.ServerSettingsService;
        const store = yield* ServerSecretStore.ServerSecretStore;
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const name = `notifications.webhook.${Buffer.from(channel.id).toString("base64url")}.secret`;
        const saved = yield* service.updateSettings({ notifications: { webhooks: [channel] } });
        const redacted = Settings.redactServerSettingsForClient(saved).notifications.webhooks[0];
        expect(redacted?.secret).toBe(SECRET_REDACTED);
        expect(yield* store.get(name)).toEqual(
          Option.some(new TextEncoder().encode("webhook-private-key")),
        );
        expect(yield* fs.readFileString(config.settingsPath)).not.toContain("webhook-private-key");
        const sentinel = { ...channel, secret: SECRET_REDACTED };
        yield* service.updateSettings({ notifications: { webhooks: [sentinel] } });
        expect((yield* service.getSettings).notifications.webhooks[0]?.secret).toBe(
          "webhook-private-key",
        );
        expect(
          yield* resolveWebhookChannelSecret(sentinel).pipe(
            Effect.provideService(ServerSecretStore.ServerSecretStore, store),
            Effect.provideService(SecretResolver, {
              read: () => Effect.succeed([]),
              invalidate: () => Effect.void,
              label: () => Effect.succeed(""),
            }),
          ),
        ).toBe("webhook-private-key");
        yield* service.updateSettings({
          notifications: { webhooks: [{ ...channel, secret: "" }] },
        });
        expect(yield* store.get(name)).toEqual(Option.none());
        expect((yield* service.getSettings).notifications.webhooks[0]?.secret).toBe("");
        yield* service.updateSettings({ notifications: { webhooks: [channel] } });
        yield* service.updateSettings({ notifications: { webhooks: [] } });
        expect(yield* store.get(name)).toEqual(Option.none());
      }).pipe(Effect.provide(layer), Effect.scoped),
    );
  });

  it("removes webhook references when their secret provider is removed", () => {
    const channel = decodeWebhookChannel({
      id: "reference",
      label: "Reference",
      provider: "json",
      url: "https://example.test/hook",
      secret: reference,
      events: [],
    });
    const current = {
      ...settings,
      notifications: { ...settings.notifications, webhooks: [channel] },
    };
    const cleaned = withoutRemovedSecretProviderReferences(current, {
      ...current,
      secretProviders: { [kept]: provider },
    });
    expect(cleaned.notifications.webhooks[0]?.secret).toBe("");
  });
});
