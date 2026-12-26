import { SECRET_REDACTED } from "./settingsSecrets.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelSelection,
  ModelServiceError,
  ModelServiceId,
  ModelServiceConfig,
  ProjectId,
  ProjectScript,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  SecretProviderId,
  type SettingsSecretValue,
  SecretProviderKind,
  ServerSettings,
  ServerSettingsPatch,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { mcpServerStartsEagerly } from "@t3tools/shared/agentTools";
import { createModelSelection } from "@t3tools/shared/model";
import { modelServiceRuntimeId, modelServiceSources } from "@t3tools/shared/modelServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import { sourceControlHostSecretName } from "./sourceControl/sourceControlHostSecrets.ts";
import * as ServerConfig from "./config.ts";
import { discoverModelService } from "./modelServices/discovery.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { redactConfiguredUrl } from "@t3tools/shared/httpObservability";
import * as ServerSettingsModule from "./serverSettings.ts";
import { resolveProviderInstanceTerminalEnvironment } from "./terminal/Manager.ts";

const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

it("filters HTTP quota settings for older clients and redacts the bearer token", () => {
  const id = UsageLimitSourceId.make("custom");
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    usageLimitSources: {
      [id]: {
        kind: "http",
        url: "https://quota.test/v1",
        managementKey: "quota-token",
        enabled: true,
      },
    },
  };
  const supported = ServerSettingsModule.redactServerSettingsForClient(settings, true);
  assert.propertyVal(supported.usageLimitSources[id]!, "kind", "http");
  assert.notInclude(JSON.stringify(supported), "quota-token");
  assert.deepEqual(
    ServerSettingsModule.redactServerSettingsForClient(settings, false).usageLimitSources,
    {},
  );
});
const decodeServerSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const decodeServerSettingsPatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const decodeModelService = Schema.decodeSync(ModelServiceConfig);
const isModelServiceError = Schema.is(ModelServiceError);

const layerServerSettings = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

const layerServerSettingsWithSecrets = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

const layerFailingSecretStore = (cause: ServerSecretStore.SecretStoreError) =>
  Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.fail(cause),
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
      remove: () => Effect.void,
    }),
  );

const recordProviderUsage = (provider: string, instanceId: string | null = provider) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_thread_sessions (
        thread_id,
        status,
        provider_name,
        provider_instance_id,
        updated_at
      )
      VALUES (
        ${`thread-${instanceId ?? provider}`},
        ${"ready"},
        ${provider},
        ${instanceId},
        ${"2026-08-25T00:00:00.000Z"}
      )
    `;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings", (it) => {
  it.effect("persists and revokes one Codex tool approval without losing another", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const approval = {
        projectId: ProjectId.make("project-first"),
        instanceId: ProviderInstanceId.make("codex"),
        server: "cox",
        tool: "delegate_task",
      } as const;
      const other = { ...approval, projectId: ProjectId.make("project-other") };
      yield* Effect.all(
        [
          service.updateSettings({ rememberCodexMcpToolApproval: approval }),
          service.updateSettings({ rememberCodexMcpToolApproval: other }),
        ],
        { concurrency: "unbounded" },
      );
      const saved = yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath));
      assert.sameDeepMembers([...saved.codexMcpToolApprovals], [approval, other]);
      const secondTool = { ...approval, tool: "cox_thread_wait" };
      yield* service.updateSettings({ rememberCodexMcpToolApproval: secondTool });
      yield* service.updateSettings({ revokeCodexMcpToolApprovals: [approval, secondTool] });
      const revoked = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.deepEqual(revoked.codexMcpToolApprovals, [other]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each(["openai-chat", "openai-responses"] as const)(
    "persists service protocol changes to %s while preserving OMO selections",
    (protocol) =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("omo-protocol-change");
        const instanceId = ProviderInstanceId.make("omo-protocol-change");
        const service = decodeModelService({
          name: "OMO models",
          baseUrl: "https://models.test",
          protocols: ["anthropic-messages"],
          models: [{ id: "selected", protocols: ["anthropic-messages"] }],
        });
        yield* settings.updateSettings({ modelServices: { [id]: service } });
        const instance = {
          driver: ProviderDriverKind.make("omo"),
          modelService: { serviceId: id, modelIds: ["selected"], defaultModel: "selected" },
          config: {
            agentModels: { librarian: "cox/selected" },
            categoryModels: { quick: "cox/selected" },
          },
        };
        yield* settings.updateProviderInstance({ operation: "upsert", instanceId, instance });
        const current = (yield* settings.getSettings).modelServices[id]!;
        const saved = yield* settings.updateSettings({
          modelServices: { [id]: { ...current, protocol } },
        });
        assert.strictEqual(saved.modelServices[id]?.protocol, protocol);
        const migrated = saved.providerInstances[instanceId]!;
        assert.deepEqual(migrated.config, instance.config);
        assert.deepEqual(migrated.modelService?.sources, [
          { serviceId: id, modelIds: ["selected"] },
        ]);
        assert.deepEqual(migrated.modelService?.defaultModelRef, {
          serviceId: id,
          modelId: "selected",
        });
        assert.strictEqual(
          modelServiceRuntimeId(migrated.modelService!, { serviceId: id, modelId: "selected" }),
          "selected",
        );
        const persisted = yield* decodeServerSettingsJson(
          yield* fs.readFileString(config.settingsPath),
        );
        assert.strictEqual(persisted.modelServices[id]?.protocol, protocol);
        assert.deepEqual(persisted.providerInstances[instanceId], migrated);
        const fresh = yield* Effect.gen(function* () {
          const reloaded = yield* ServerSettingsModule.ServerSettingsService;
          return yield* reloaded.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.deepEqual(fresh.modelServices[id], saved.modelServices[id]);
        assert.deepEqual(fresh.providerInstances[instanceId], migrated);
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "splits an existing service and atomically migrates its credentials, default and OMO role bindings",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("legacy-mixed");
        const instanceId = ProviderInstanceId.make("mixed-omo");
        const primary = "gpt-fixture";
        const reviewer = "claude-fixture";
        const connection = decodeModelService({
          name: "Legacy mixed",
          revision: 5,
          baseUrl: "https://models.test",
          apiKey: "split-test-key",
          headers: { "x-tenant": "split-test-tenant" },
          protocols: ["openai-responses", "anthropic-messages"],
          models: [{ id: primary }, { id: reviewer }],
        });
        yield* settings.updateSettings({});
        yield* writeFileStringAtomically({
          filePath: config.settingsPath,
          contents: JSON.stringify({
            modelServices: { [id]: connection },
            providerInstances: {
              [instanceId]: {
                driver: "omo",
                config: { agentModels: { oracle: `cox/${reviewer}` } },
                modelService: { serviceId: id, modelIds: [], defaultModel: primary },
              },
            },
          }),
        });
        const stale = yield* Effect.exit(
          settings.updateSettings({ splitModelService: { serviceId: id, revision: 4 } }),
        );
        assert.strictEqual(stale._tag, "Failure");
        const migrated = yield* settings.updateSettings({
          splitModelService: { serviceId: id, revision: 5 },
        });
        const binding = migrated.providerInstances[instanceId]!.modelService!;
        const [first, second] = modelServiceSources(binding);
        assert.strictEqual(first?.serviceId, id);
        const otherId = second!.serviceId;
        assert.strictEqual(migrated.modelServices[id]?.protocol, "openai-responses");
        assert.strictEqual(migrated.modelServices[otherId]?.protocol, "anthropic-messages");
        assert.strictEqual(migrated.modelServices[otherId]?.apiKey, "split-test-key");
        assert.strictEqual(
          migrated.modelServices[otherId]?.headers["x-tenant"],
          "split-test-tenant",
        );
        assert.deepEqual(binding.defaultModelRef, { serviceId: id, modelId: primary });
        assert.strictEqual(
          modelServiceRuntimeId(binding, { serviceId: otherId, modelId: reviewer }),
          reviewer,
        );
        assert.deepEqual(migrated.providerInstances[instanceId]?.config, {
          agentModels: { oracle: `cox/${reviewer}` },
        });
        const raw = yield* fs.readFileString(config.settingsPath);
        assert.isFalse(raw.includes("split-test-key"));
        assert.isFalse(raw.includes("split-test-tenant"));
        const fresh = yield* ServerSettingsModule.ServerSettingsService.pipe(
          Effect.flatMap((reloaded) => reloaded.getSettings),
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.deepEqual(fresh.providerInstances[instanceId]?.modelService, binding);
        assert.strictEqual(fresh.modelServices[otherId]?.apiKey, "split-test-key");
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "persists encrypted replay policies across a fresh settings service without changing secrets",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("replay-policy");
        const service = decodeModelService({
          name: "Replay",
          baseUrl: "https://models.test",
          protocols: ["openai-responses"],
          encryptedReasoningReplay: "omit",
          apiKey: "private-replay-key",
          headers: { "x-extra": "private-replay-header" },
          models: [{ id: "inherit" }, { id: "keep", encryptedReasoningReplay: "preserve" }],
        });
        const saved = yield* settings.updateSettings({ modelServices: { [id]: service } });
        const raw = yield* fs.readFileString(config.settingsPath);
        assert.equal(JSON.parse(raw).modelServices[id].encryptedReasoningReplay, "omit");
        assert.notInclude(raw, "private-replay-key");
        assert.notInclude(raw, "private-replay-header");
        const fresh = yield* Effect.gen(function* () {
          const reloaded = yield* ServerSettingsModule.ServerSettingsService;
          return yield* reloaded.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.deepEqual(fresh.modelServices[id], saved.modelServices[id]);
        assert.equal(fresh.modelServices[id]?.encryptedReasoningReplay, "omit");
        assert.equal(fresh.modelServices[id]?.models[1]?.encryptedReasoningReplay, "preserve");
        assert.equal(fresh.modelServices[id]?.apiKey, "private-replay-key");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "stores centralized API keys and request headers separately, preserves masked edits, and rejects stale writes",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("central-secrets");
        const service = decodeModelService({
          name: "Private service",
          baseUrl: "https://provider.test/v1",
          protocols: ["openai-chat"],
          apiKey: "private-central-key",
          headers: { "x-vendor-key": "private-header-value" },
          models: [{ id: "Model-Case", capabilities: null }],
        });
        const first = yield* settings.updateSettings({ modelServices: { [id]: service } });
        assert.equal(first.modelServices[id]?.apiKey, "private-central-key");
        assert.equal(first.modelServices[id]?.headers["x-vendor-key"], "private-header-value");
        const disk = yield* fs.readFileString(config.settingsPath);
        assert.notInclude(disk, "private-central-key");
        assert.notInclude(disk, "private-header-value");
        const redacted =
          ServerSettingsModule.redactServerSettingsForClient(first).modelServices[id]!;
        assert.notInclude(JSON.stringify(redacted), "private-central-key");
        assert.notInclude(JSON.stringify(redacted), "private-header-value");
        const updated = yield* settings.updateSettings({
          modelServices: { [id]: { ...redacted, name: "Renamed" } },
        });
        assert.equal(updated.modelServices[id]?.apiKey, "private-central-key");
        assert.equal(updated.modelServices[id]?.headers["x-vendor-key"], "private-header-value");
        const stale = yield* Effect.flip(
          settings.updateSettings({
            modelServices: { [id]: { ...redacted, apiKey: "stale-replacement" } },
          }),
        );
        assert.equal(stale.operation, "normalize");
        assert.equal((yield* settings.getSettings).modelServices[id]?.name, "Renamed");
        const latest =
          ServerSettingsModule.redactServerSettingsForClient(updated).modelServices[id]!;
        const cleared = yield* settings.updateSettings({
          modelServices: { [id]: { ...latest, apiKey: "", headers: {} } },
        });
        assert.equal(cleared.modelServices[id]?.apiKey, "");
        assert.deepEqual(cleared.modelServices[id]?.headers, {});
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "keeps static channel secrets by ID, rejects redirected masks and deletes removed keys",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("channel-secrets");
        const files = fs
          .readDirectory(config.secretsDir)
          .pipe(Effect.map((names) => names.filter((name) => name.startsWith("model-channel-"))));
        const save = (service: ModelServiceConfig | null) =>
          settings.updateSettings({ modelServices: { [id]: service } });
        const masked = (saved: ServerSettings) =>
          ServerSettingsModule.redactServerSettingsForClient(saved).modelServices[id]!;
        const first = yield* save(
          decodeModelService({
            name: "Channels",
            baseUrl: "https://provider.test/v1",
            protocol: "openai-chat",
            staticChannels: [
              { id: "a", name: "One", apiKey: "private-first" },
              { id: "A", name: "Two", apiKey: "private-second" },
            ],
          }),
        );
        const client = masked(first);
        const [one, two] = client.staticChannels!;
        assert.equal(one.apiKey, SECRET_REDACTED);
        assert.equal(two!.apiKey, SECRET_REDACTED);
        assert.notInclude(JSON.stringify(client), "private-");
        assert.notInclude(yield* fs.readFileString(config.settingsPath), "private-");
        assert.lengthOf(yield* files, 2);
        const reordered = yield* save({
          ...client,
          modelsPath: "",
          baseUrl: "https://provider.test/v1/",
          staticChannels: [two!, { ...one, name: "Renamed" }],
        });
        assert.deepEqual(
          reordered.modelServices[id]?.staticChannels?.map((channel) => channel.apiKey),
          ["private-second", "private-first"],
        );
        const current = masked(reordered);
        for (const changed of [
          { ...current, baseUrl: "https://other.test" },
          { ...current, modelsPath: "/other/models" },
          { ...current, models: [{ id: "m", capabilities: null, baseUrl: "https://other.test" }] },
          { ...current, staticChannels: [{ ...one, id: "unknown" }] as const },
        ]) {
          const error = yield* Effect.flip(save(changed));
          assert.equal(error.operation, "normalize");
        }
        const rotated = yield* save({
          ...current,
          staticChannels: [{ ...two!, apiKey: "private-rotated" }, one],
        });
        assert.equal(rotated.modelServices[id]?.staticChannels?.[0].apiKey, "private-rotated");
        assert.notInclude(yield* fs.readFileString(config.settingsPath), "private-");
        const removed = yield* save({ ...masked(rotated), staticChannels: [one] });
        assert.equal(removed.modelServices[id]?.staticChannels?.[0].apiKey, "private-first");
        assert.lengthOf(yield* files, 1);
        yield* save({
          ...masked(removed),
          baseUrl: "https://other.test",
          staticChannels: [{ ...one, apiKey: "private-new" }],
        });
        yield* save(null);
        assert.lengthOf(yield* files, 0);
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "stores nested plugin driver secrets separately, preserves echoed masks and drops them across driver kinds",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("plugin-driver-secrets");
        const reference = {
          provider: SecretProviderId.make("vault"),
          reference: "op://vault/item/field",
        };
        const service = decodeModelService({
          name: "Plugin service",
          driver: {
            kind: "acme",
            config: { region: "us" },
            secrets: {
              token: "plugin-driver-token",
              plain: "plugin-visible-token",
              reference,
            },
          },
          models: [{ id: "model" }],
        });
        const saved = yield* settings.updateSettings({ modelServices: { [id]: service } });
        assert.equal(saved.modelServices[id]?.driver?.secrets.token, "plugin-driver-token");
        assert.equal(saved.modelServices[id]?.driver?.secrets.plain, "plugin-visible-token");
        assert.deepEqual(saved.modelServices[id]?.driver?.secrets.reference, reference);
        const disk = yield* fs.readFileString(config.settingsPath);
        assert.notInclude(disk, "plugin-driver-token");
        assert.notInclude(disk, "plugin-visible-token");
        const redacted =
          ServerSettingsModule.redactServerSettingsForClient(saved).modelServices[id]!;
        assert.equal(redacted.driver?.secrets.token, SECRET_REDACTED);
        assert.equal(redacted.driver?.secrets.plain, SECRET_REDACTED);
        assert.deepEqual(redacted.driver?.secrets.reference, reference);
        const renamed = yield* settings.updateSettings({
          modelServices: { [id]: { ...redacted, name: "Renamed" } },
        });
        assert.equal(renamed.modelServices[id]?.driver?.secrets.token, "plugin-driver-token");
        assert.equal(renamed.modelServices[id]?.driver?.secrets.plain, "plugin-visible-token");
        assert.deepEqual(renamed.modelServices[id]?.driver?.secrets.reference, reference);
        const fresh = yield* Effect.gen(function* () {
          const reloaded = yield* ServerSettingsModule.ServerSettingsService;
          return yield* reloaded.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.equal(fresh.modelServices[id]?.driver?.secrets.token, "plugin-driver-token");
        assert.equal(fresh.modelServices[id]?.driver?.secrets.plain, "plugin-visible-token");
        assert.deepEqual(fresh.modelServices[id]?.driver?.secrets.reference, reference);
        const latest = ServerSettingsModule.redactServerSettingsForClient(
          yield* settings.getSettings,
        ).modelServices[id]!;
        const changed = yield* settings.updateSettings({
          modelServices: {
            [id]: { ...latest, driver: { ...latest.driver!, kind: "other" } },
          },
        });
        assert.equal(changed.modelServices[id]?.driver?.kind, "other");
        assert.equal(changed.modelServices[id]?.driver?.secrets.token, "");
        assert.equal(changed.modelServices[id]?.driver?.secrets.plain, "");
        assert.equal(changed.modelServices[id]?.driver?.secrets.reference, "");
        const after = yield* fs.readFileString(config.settingsPath);
        assert.notInclude(after, "plugin-driver-token");
        assert.notInclude(after, "plugin-visible-token");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("clears masked API keys and headers on a static or plugin driven handoff", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const id = ModelServiceId.make("static-plugin-handoff");
      const service = decodeModelService({
        name: "Static service",
        baseUrl: "https://provider.test/v1",
        protocols: ["openai-chat"],
        apiKey: "static-api-key",
        headers: { "x-tenant": "static-header" },
        models: [{ id: "model" }],
      });
      yield* settings.updateSettings({ modelServices: { [id]: service } });
      const redacted = ServerSettingsModule.redactServerSettingsForClient(
        yield* settings.getSettings,
      ).modelServices[id]!;
      const handed = yield* settings.updateSettings({
        modelServices: {
          [id]: {
            ...redacted,
            driver: { kind: "acme", config: {}, secrets: { token: redacted.apiKey! } },
          },
        },
      });
      assert.equal(handed.modelServices[id]?.driver?.kind, "acme");
      assert.equal(handed.modelServices[id]?.apiKey, "");
      assert.equal(handed.modelServices[id]?.headers["x-tenant"], "");
      assert.equal(handed.modelServices[id]?.driver?.secrets.token, "");
      const disk = yield* fs.readFileString(config.settingsPath);
      assert.notInclude(disk, "static-api-key");
      assert.notInclude(disk, "static-header");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "blocks removing a model service bound to an agent without changing the agent driver",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ModelServiceId.make("bound-plugin");
        const instanceId = ProviderInstanceId.make("bound-agent");
        const service = decodeModelService({
          name: "Bound plugin",
          driver: { kind: "acme", config: {}, secrets: { token: "bound-secret" } },
          models: [{ id: "model-a" }],
        });
        yield* settings.updateSettings({ modelServices: { [id]: service } });
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("pi"),
            enabled: true,
            modelService: { serviceId: id, modelIds: ["model-a"] },
          },
        });
        const before = yield* settings.getSettings;
        const failed = yield* Effect.flip(
          settings.updateSettings({ modelServices: { [id]: null } }),
        );
        assert.equal(failed.operation, "normalize");
        if (!isModelServiceError(failed.cause)) throw failed;
        assert.include(failed.cause.detail, "Unbind agents before removing their model service.");
        const failedWithDriverChange = yield* Effect.flip(
          settings.updateSettings({
            modelServices: { [id]: null },
            providerInstances: {
              [instanceId]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                modelService: { serviceId: id, modelIds: ["model-a"] },
              },
            },
          }),
        );
        assert.equal(failedWithDriverChange.operation, "normalize");
        const after = yield* settings.getSettings;
        assert.deepEqual(after.providerInstances[instanceId], before.providerInstances[instanceId]);
        assert.equal(after.providerInstances[instanceId]?.driver, ProviderDriverKind.make("pi"));
        assert.deepEqual(after.modelServices[id], before.modelServices[id]);
        assert.equal(after.modelServices[id]?.driver?.kind, "acme");
        assert.equal(after.modelServices[id]?.driver?.secrets.token, "bound-secret");
        const raw = yield* fs.readFileString(config.settingsPath);
        assert.notInclude(raw, "bound-secret");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("lets a plugin driver without protocols replace a legacy multi-protocol service", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const id = ModelServiceId.make("legacy-to-plugin");
      const legacy = decodeModelService({
        name: "Legacy",
        baseUrl: "https://legacy.test/v1",
        protocols: ["openai-chat", "anthropic-messages"],
        models: [{ id: "model" }],
      });
      const rejected = yield* Effect.flip(
        settings.updateSettings({ modelServices: { [id]: legacy } }),
      );
      assert.equal(rejected.operation, "normalize");
      if (!isModelServiceError(rejected.cause)) throw rejected;
      assert.include(rejected.cause.detail, "Choose one API protocol per model service.");
      yield* settings.updateSettings({});
      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: JSON.stringify({ modelServices: { [id]: legacy } }),
      });
      const { protocols: _protocols, ...legacyFields } = legacy;
      const plugin = decodeModelService({
        ...legacyFields,
        name: "Plugin",
        driver: { kind: "acme", config: {}, secrets: { token: "plugin-token" } },
      });
      const saved = yield* settings.updateSettings({ modelServices: { [id]: plugin } });
      assert.equal(saved.modelServices[id]?.driver?.kind, "acme");
      assert.isUndefined(saved.modelServices[id]?.protocol);
      assert.isUndefined(saved.modelServices[id]?.protocols);
      assert.equal(saved.modelServices[id]?.driver?.secrets.token, "plugin-token");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect.each([
    { label: "API key only", apiKey: "catalog-test-key", header: "", rotateKey: false },
    { label: "request header only", apiKey: "", header: "catalog-test-header", rotateKey: false },
    {
      label: "both credentials",
      apiKey: "catalog-test-key",
      header: "catalog-test-header",
      rotateKey: false,
    },
    {
      label: "rotated API key",
      apiKey: "catalog-test-key",
      header: "catalog-test-header",
      rotateKey: true,
    },
  ])(
    "checks a model catalog preview with $label against persisted settings",
    ({ apiKey, header, rotateKey }) =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const serviceId = ModelServiceId.make("catalog-import");
        const headers = header ? { "x-tenant": header } : {};
        const connection = decodeModelService({
          name: "Import catalog",
          baseUrl: "https://catalog.test",
          protocol: "anthropic-messages",
          ...(apiKey ? { apiKey } : {}),
          headers,
        });
        const saved = yield* settings.updateSettings({
          modelServices: { [serviceId]: connection },
        });
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            assert.strictEqual(request.method, "GET");
            assert.strictEqual(request.url, "https://catalog.test/v1/models");
            assert.strictEqual(request.headers["x-api-key"], apiKey || undefined);
            assert.strictEqual(request.headers["x-tenant"], header || undefined);
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ data: [{ id: "first" }, { id: "second" }] }),
            );
          }),
        );
        const preview = yield* discoverModelService({ serviceId, preview: true }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        assert.deepEqual(
          preview.models.map((model) => model.id),
          ["first", "second"],
        );
        const patch = {
          modelServiceImport: {
            serviceId,
            fingerprint: preview.fingerprint,
            models: preview.models.filter((model) => model.id === "second"),
            discoveredAt: preview.discoveredAt,
          },
        };
        if (rotateKey) {
          const current = saved.modelServices[serviceId];
          assert.isDefined(current);
          yield* settings.updateSettings({
            modelServices: { [serviceId]: { ...current, apiKey: "catalog-rotated-key" } },
          });
          const beforeImport = yield* fs.readFileString(config.settingsPath);
          const rejected = yield* Effect.flip(settings.updateSettings(patch));
          if (!isModelServiceError(rejected.cause)) throw rejected;
          assert.include(rejected.cause.detail, "The model service changed");
          assert.strictEqual(yield* fs.readFileString(config.settingsPath), beforeImport);
          return;
        }

        const before = (yield* decodeServerSettingsJson(
          yield* fs.readFileString(config.settingsPath),
        )).modelServices[serviceId];
        yield* settings.updateSettings(patch);
        const raw = yield* fs.readFileString(config.settingsPath);
        const persisted = (yield* decodeServerSettingsJson(raw)).modelServices[serviceId];
        assert.deepEqual(
          persisted?.models.map((model) => model.id),
          ["second"],
        );
        assert.strictEqual(persisted?.discoveredAt, preview.discoveredAt);
        assert.strictEqual(persisted?.apiKey, before?.apiKey);
        assert.deepEqual(persisted?.headers, before?.headers);
        assert.notInclude(raw, "catalog-test-key");
        assert.notInclude(raw, "catalog-test-header");

        const reloaded = yield* ServerSettingsModule.ServerSettingsService.pipe(
          Effect.flatMap((settings) => settings.getSettings),
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.strictEqual(reloaded.modelServices[serviceId]?.apiKey, apiKey || undefined);
        assert.deepEqual(reloaded.modelServices[serviceId]?.headers, headers);
        assert.deepEqual(reloaded.modelServices[serviceId]?.models, persisted?.models);
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("serializes concurrent model preference edits without cancelling duplicate adds", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const provider = ProviderInstanceId.make("codex_work");
      yield* Effect.all(
        [
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "luna", favorite: true }],
          }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "astra", hidden: true }] }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "luna", hidden: true }] }),
          service.updateSettings({
            setProviderModelOrder: { provider, modelOrder: ["luna", "sol"] },
          }),
        ],
        { concurrency: "unbounded" },
      );
      const settings = yield* service.getSettings;
      assert.deepEqual(settings.favorites?.map((entry) => entry.model).sort(), ["luna", "sol"]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.hiddenModels.toSorted(), [
        "astra",
        "luna",
      ]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.modelOrder, ["luna", "sol"]);
    }).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("persists and broadcasts model preferences to other connected clients", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const provider = ProviderInstanceId.make("codex_work");
        const patch = {
          favorites: [{ provider, model: "sol" }],
          providerModelPreferences: {
            [provider]: { hiddenModels: ["astra"], modelOrder: ["sol"] },
          },
        };
        const changes = yield* service.subscribeChanges;
        yield* service.updateSettings(patch);
        const received = Option.getOrThrow(yield* Stream.runHead(changes));
        assert.deepEqual(received.favorites, patch.favorites);
        assert.deepEqual(received.providerModelPreferences, patch.providerModelPreferences);
        const saved = yield* decodeServerSettingsJson(
          yield* fs.readFileString(config.settingsPath),
        );
        assert.deepEqual(saved.favorites, patch.favorites);
        assert.deepEqual(saved.providerModelPreferences, patch.providerModelPreferences);
        const hidden = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "sol", hidden: true }],
        });
        assert.deepEqual(hidden.providerModelPreferences?.[provider], {
          hiddenModels: ["astra", "sol"],
          modelOrder: ["sol"],
        });
        const shown = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "astra", hidden: false }],
        });
        assert.deepEqual(shown.providerModelPreferences?.[provider], {
          hiddenModels: ["sol"],
          modelOrder: ["sol"],
        });
        assert.deepEqual(
          (yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath)))
            .providerModelPreferences,
          shown.providerModelPreferences,
        );
        yield* service.updateSettings({ favorites: [], providerModelPreferences: {} });

        const migrated = yield* service.updateSettings({ migrateModelPreferences: patch });
        assert.deepEqual(migrated.favorites, []);
        assert.deepEqual(migrated.providerModelPreferences, {});
      }),
    ).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("removing a custom provider instance drops the preferences that name it", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const removed = ProviderInstanceId.make("pi_work");
      const kept = ProviderInstanceId.make("codex");
      const projectId = ProjectId.make("project-a");
      yield* service.updateProviderInstance({
        operation: "create",
        instanceId: removed,
        instance: { driver: ProviderDriverKind.make("pi"), enabled: true },
      });
      yield* service.updateSettings({
        favorites: [
          { provider: removed, model: "anthropic/claude-fable-5-2" },
          { provider: kept, model: "sol" },
        ],
        providerModelPreferences: {
          [removed]: { hiddenModels: ["openai/o3"], modelOrder: ["anthropic/claude-fable-5-2"] },
          [kept]: { hiddenModels: ["astra"], modelOrder: [] },
        },
        projectSettingsOverrides: {
          [projectId]: {
            defaultModelSelection: createModelSelection(removed, "anthropic/claude-fable-5-2"),
          },
        },
      });

      const settings = yield* service.updateProviderInstance({
        operation: "remove",
        instanceId: removed,
      });

      assert.isUndefined(settings.providerInstances[removed]);
      assert.deepEqual(settings.favorites, [{ provider: kept, model: "sol" }]);
      assert.deepEqual(settings.providerModelPreferences, {
        [kept]: { hiddenModels: ["astra"], modelOrder: [] },
      });
      assert.isUndefined(settings.projectSettingsOverrides[projectId]?.defaultModelSelection);
    }).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("disables retired command credentials without losing the model catalog", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const id = ModelServiceId.make("retired-command");
      const api = {
        name: "Enterprise",
        baseUrl: "https://models.test/v1",
        protocol: "openai-chat",
        models: [{ id: "kept" }],
      };
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({ modelServices: { [id]: { ...api, authCommand: "old", enabled: true } } }),
      );
      const saved = (yield* service.getSettings).modelServices[id];
      assert.isFalse(saved?.enabled);
      assert.equal(saved?.baseUrl, api.baseUrl);
      assert.equal(saved?.models[0]?.id, "kept");
      assert.notProperty(saved, "authCommand");
    }).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("migrates saved token delivery to paragraph buffering without resetting settings", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(
        config.settingsPath,
        `{
          "responseStreamingMode": "token",
          "enableAgentBrowserAccess": false,
          "projectSettingsOverrides": {
            "legacy": { "responseStreamingMode": "token", "defaultAutoPull": true },
            "buffered": { "responseStreamingMode": "turn" },
            "inherited": { "defaultAutoPull": false }
          }
        }`,
      );

      const settings = yield* service.getSettings;
      assert.equal(settings.responseStreamingMode, "paragraph");
      assert.isFalse(settings.enableAgentBrowserAccess);
      assert.deepEqual(settings.projectSettingsOverrides, {
        [ProjectId.make("legacy")]: { responseStreamingMode: "paragraph", defaultAutoPull: true },
        [ProjectId.make("buffered")]: { responseStreamingMode: "turn" },
        [ProjectId.make("inherited")]: { defaultAutoPull: false },
      });

      yield* service.updateSettings({ responseStreamingMode: "turn" });
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "turn");
      assert.deepEqual(persisted.projectSettingsOverrides, settings.projectSettingsOverrides);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps an override key a newer server saved when a project setting is edited", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const projectId = ProjectId.make("project-a");
      yield* fs.writeFileString(
        config.settingsPath,
        `{ "projectSettingsOverrides": { "project-a": { "defaultAutoPull": true, "addedByNewerServer": 3 } } }`,
      );
      const loaded = yield* service.getSettings;

      yield* service.updateSettings({
        projectSettingsOverrides: {
          [projectId]: { ...loaded.projectSettingsOverrides[projectId], defaultAutoPull: false },
        },
      });

      const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
      assert.deepEqual(persisted.projectSettingsOverrides, {
        [projectId]: { defaultAutoPull: false, addedByNewerServer: 3 },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("never pairs a settings read with the token of a save it overlapped", () => {
    // Set once a save stores "new-token": its next secret read waits until released.
    let paused:
      | { readonly entered: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
      | undefined;
    let pauseNextGet: typeof paused;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        set: (name: string, value: Uint8Array) =>
          store.set(name, value).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (new TextDecoder().decode(value) === "new-token") pauseNextGet = paused;
              }),
            ),
          ),
        get: (name: string) =>
          Effect.suspend(() => {
            const held = pauseNextGet;
            pauseNextGet = undefined;
            return held === undefined
              ? store.get(name)
              : Deferred.succeed(held.entered, undefined).pipe(
                  Effect.andThen(Deferred.await(held.release)),
                  Effect.andThen(store.get(name)),
                );
          }),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "cox-settings-secret-race-test-" }),
        ),
      ),
    );
    const id = ModelServiceId.make("racing-secrets");
    const endpoint = (settings: ServerSettings) => {
      const saved = settings.modelServices[id];
      return `${saved?.baseUrl} ${saved?.apiKey}`;
    };
    // A client edits the service it last read, as the settings form does.
    const save = (baseUrl: string, apiKey: string) =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const current = yield* serverSettings.getSettings;
        const latest =
          ServerSettingsModule.redactServerSettingsForClient(current).modelServices[id];
        return yield* serverSettings.updateSettings({
          modelServices: {
            [id]:
              latest === undefined
                ? decodeModelService({
                    name: "Private service",
                    baseUrl,
                    protocols: ["openai-chat"],
                    apiKey,
                    models: [{ id: "Model", capabilities: null }],
                  })
                : { ...latest, baseUrl, apiKey },
          },
        });
      });
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* save("https://old.example/v1", "old-token");
      paused = { entered: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };

      // The save stops after storing the new token, before it updates the settings.
      const saving = yield* save("https://new.example/v1", "new-token").pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(paused.entered);
      const read = endpoint(yield* serverSettings.getSettings);
      yield* Deferred.succeed(paused.release, undefined);
      yield* Fiber.join(saving);

      assert.equal(read, "https://old.example/v1 old-token");
      assert.equal(endpoint(yield* serverSettings.getSettings), "https://new.example/v1 new-token");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("sends each change with the token saved alongside it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;
        const id = ModelServiceId.make("changed-secrets");
        const save = (baseUrl: string, apiKey: string) =>
          Effect.gen(function* () {
            const current = yield* serverSettings.getSettings;
            const latest =
              ServerSettingsModule.redactServerSettingsForClient(current).modelServices[id];
            return yield* serverSettings.updateSettings({
              modelServices: {
                [id]:
                  latest === undefined
                    ? decodeModelService({
                        name: "Private service",
                        baseUrl,
                        protocols: ["openai-chat"],
                        apiKey,
                        models: [{ id: "Model", capabilities: null }],
                      })
                    : { ...latest, baseUrl, apiKey },
              },
            });
          });

        // Both saves land before the first change is read.
        yield* save("https://old.example/v1", "old-token");
        yield* save("https://new.example/v1", "new-token");

        const received = yield* changes.pipe(Stream.take(2), Stream.runCollect);
        assert.deepEqual(
          Array.from(received, (settings) => {
            const saved = settings.modelServices[id];
            return [saved?.baseUrl, saved?.apiKey];
          }),
          [
            ["https://old.example/v1", "old-token"],
            ["https://new.example/v1", "new-token"],
          ],
        );
      }),
    ).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("drops a removed custom instance's per-project overrides only", () =>
    Effect.sync(() => {
      const gone = ProviderInstanceId.make("codex_work");
      const kept = ProviderInstanceId.make("codex_home");
      const project = ProjectId.make("project-a");
      const next = ServerSettingsModule.applyProviderInstanceMutation(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: { [gone]: { driver: ProviderDriverKind.make("codex") } },
          projectSettingsOverrides: {
            [project]: {
              providerInstances: { [gone]: { enabled: false }, [kept]: { enabled: false } },
            },
          },
        },
        { operation: "remove", instanceId: gone },
      );
      assert.deepEqual(next.projectSettingsOverrides[project]?.providerInstances, {
        [kept]: { enabled: false },
      });

      const builtIn = ProviderInstanceId.make("codex");
      const reset = ServerSettingsModule.applyProviderInstanceMutation(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: { [builtIn]: { driver: ProviderDriverKind.make("codex") } },
          projectSettingsOverrides: {
            [project]: { providerInstances: { [builtIn]: { enabled: false } } },
          },
        },
        { operation: "remove", instanceId: builtIn },
      );
      assert.deepEqual(reset.projectSettingsOverrides[project]?.providerInstances, {
        [builtIn]: { enabled: false },
      });
    }),
  );

  it.effect("moves an idle compaction mode saved in the legacy switch to its own field", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(config.settingsPath, `{ "compactIdleThreads": "off" }`);

      const settings = yield* service.getSettings;
      // Shipped clients decode the switch as a boolean and drop the config otherwise.
      assert.strictEqual(settings.compactIdleThreads, false);
      assert.equal(settings.idleCompaction, "off");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("tells clients it reads idle compaction modes before any settings are saved", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.equal(settings.idleCompaction, "onReturn");
      assert.strictEqual(settings.compactIdleThreads, false);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("sends clients a known secret provider's config but never an unknown kind's", () =>
    Effect.gen(function* () {
      const settings = yield* decodeServerSettings({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          vault: { kind: "openbao", label: "Vault", config: { token: "bao-token" } },
        },
      });
      assert.deepStrictEqual<unknown>(
        ServerSettingsModule.redactServerSettingsForClient(settings).secretProviders,
        {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          vault: { kind: "openbao", label: "Vault" },
        },
      );
    }),
  );

  it.effect("stores no secret provider of an unloaded kind or with a config its kind rejects", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const write = (entry: unknown) =>
        decodeServerSettingsPatch({ secretProviders: { personal: entry } }).pipe(
          Effect.flatMap(service.updateSettings),
          Effect.flip,
        );
      for (const entry of [
        { kind: "one_password", label: "Personal", config: { account: "--help" } },
        { kind: "one_password", label: "Personal" },
        { kind: "openbao", label: "Vault", config: { address: "https://x" } },
      ]) {
        assert.deepInclude(yield* write(entry), { operation: "write-secret-provider" });
      }
      assert.deepStrictEqual((yield* service.getSettings).secretProviders, {});
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("clears references to a removed secret provider before persisting the settings", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const personal = SecretProviderId.make("personal");
      const instanceId = ProviderInstanceId.make("codex_secret_removal");
      const reference = { provider: personal, reference: "op://Private/item/token" };
      yield* service.updateSettings({
        secretProviders: {
          [personal]: {
            kind: SecretProviderKind.make("one_password"),
            label: "Personal",
            config: { account: "my" },
          },
        },
        sourceControlHosts: { bitbucket: { accessToken: reference, email: "me@example.test" } },
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "TOKEN", value: reference, sensitive: true },
              { name: "BASE_URL", value: "https://example.test", sensitive: false },
            ],
          },
        },
      });
      const saved = yield* service.updateSettings({ secretProviders: { [personal]: null } });
      assert.deepEqual(saved.secretProviders, {});
      assert.equal(saved.sourceControlHosts.bitbucket?.accessToken, "");
      assert.equal(saved.sourceControlHosts.bitbucket?.email, "me@example.test");
      assert.deepEqual(saved.providerInstances[instanceId]?.environment, [
        { name: "BASE_URL", value: "https://example.test", sensitive: false },
      ]);
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      assert.notInclude(yield* fs.readFileString(config.settingsPath), reference.reference);
      yield* service.updateSettings({
        secretProviders: {
          [personal]: {
            kind: SecretProviderKind.make("one_password"),
            label: "Personal",
            config: { account: "my" },
          },
        },
      });
      assert.equal((yield* service.getSettings).sourceControlHosts.bitbucket?.accessToken, "");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("saves through a symlinked settings file without replacing the link", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
      const linkedSettingsPath = path.join(dotfiles, "settings.json");
      yield* fs.writeFileString(linkedSettingsPath, `{ "responseStreamingMode": "turn" }`);
      yield* fs.remove(config.settingsPath, { force: true });
      yield* fs.symlink(linkedSettingsPath, config.settingsPath);

      yield* service.updateSettings({ responseStreamingMode: "paragraph" });

      assert.equal(yield* fs.readLink(config.settingsPath), linkedSettingsPath);
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(linkedSettingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "paragraph");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("retries a failed settings read instead of keeping the failure", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.makeDirectory(serverConfig.settingsPath);

      const error = yield* Effect.flip(serverSettings.getSettings);
      assert.deepInclude(error, { _tag: "ServerSettingsError", operation: "read-file" });

      yield* fileSystem.remove(serverConfig.settingsPath, { recursive: true });
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        `{ "responseStreamingMode": "turn" }`,
      );

      const settings = yield* serverSettings.getSettings;
      assert.equal(settings.responseStreamingMode, "turn");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "decodes legacy object-shaped textGenerationModelSelection.options from settings.json",
    () =>
      Effect.gen(function* () {
        const decoded = yield* decodeServerSettings({
          textGenerationModelSelection: {
            provider: ProviderDriverKind.make("codex"),
            model: "gpt-5.4-mini",
            options: { reasoningEffort: "low" },
          },
        });

        assert.deepEqual(decoded.textGenerationModelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          options: [{ id: "reasoningEffort", value: "low" }],
        });
      }),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        observability: { otlpMetricsUrl: "http://localhost:4318/v1/metrics" },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.equal(next.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");
      assert.equal(next.observability.otlpMetricsUrl, "http://localhost:4318/v1/metrics");
      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(
          ProviderInstanceId.make("codex"),
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: false },
          ],
        ),
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "shows clients saved OTLP URLs redacted and keeps them when the redacted form is saved back",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const tracesUrl = "https://user:otlp-password@otel.example/v1/traces?api_key=otlp-key";
        const metricsUrl = "http://localhost:4318/v1/metrics";
        const saved = yield* serverSettings.updateSettings({
          observability: { otlpTracesUrl: tracesUrl, otlpMetricsUrl: metricsUrl },
        });

        const client = ServerSettingsModule.redactServerSettingsForClient(saved, true);
        assert.notInclude(JSON.stringify(client), "otlp-password");
        assert.notInclude(JSON.stringify(client), "otlp-key");
        assert.equal(client.observability.otlpMetricsUrl, metricsUrl);
        // The same form the server config reports for a running endpoint, so Settings can compare them.
        assert.equal(client.observability.otlpTracesUrl, redactConfiguredUrl(tracesUrl));

        const echoed = yield* serverSettings.updateSettings({
          observability: client.observability,
        });
        assert.equal(echoed.observability.otlpTracesUrl, tracesUrl);
        assert.equal(echoed.observability.otlpMetricsUrl, metricsUrl);

        const edited = yield* serverSettings.updateSettings({
          observability: { otlpTracesUrl: "https://otel.example/v1/traces" },
        });
        assert.equal(edited.observability.otlpTracesUrl, "https://otel.example/v1/traces");
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps an external settings edit that the watcher has not reloaded yet", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "turn" }`,
      });
      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
      });

      const saved = yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath));
      assert.equal(saved.responseStreamingMode, "turn");
      assert.equal(saved.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "paragraph" }`,
      });
      const instanceId = ProviderInstanceId.make("acpRegistry_kilo");
      yield* serverSettings.updateProviderInstance({
        operation: "upsert",
        instanceId,
        instance: {
          driver: ProviderDriverKind.make("acpRegistry"),
          displayName: "Kilo",
          config: { agentId: "kilo", distribution: "auto" },
        },
      });

      const afterProviderSave = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(afterProviderSave.responseStreamingMode, "paragraph");
      assert.equal(afterProviderSave.providerInstances[instanceId]?.displayName, "Kilo");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("refuses to save over a settings file it cannot parse", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;
      const raw = `{ "responseStreamingMode": "turn", `;
      yield* fs.writeFileString(config.settingsPath, raw);

      const error = yield* Effect.flip(
        serverSettings.updateSettings({
          observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        }),
      );

      assert.equal(error.operation, "read-file");
      assert.equal(error.settingsPath, config.settingsPath);
      assert.instanceOf(error.cause, Error);
      assert.equal(yield* fs.readFileString(config.settingsPath), raw);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("creates provider instances atomically without overwriting a concurrent add", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const instanceId = ProviderInstanceId.make("acpRegistry_shared");
      const results = yield* Effect.forEach(
        ["First", "Second"],
        (displayName) =>
          serverSettings
            .updateProviderInstance({
              operation: "create",
              instanceId,
              instance: {
                driver: ProviderDriverKind.make("acpRegistry"),
                displayName,
                config: { agentId: "shared", distribution: "auto" },
              },
            })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );

      assert.equal(results.filter((result) => result._tag === "Success").length, 1);
      assert.equal(results.filter((result) => result._tag === "Failure").length, 1);
      assert.isTrue(
        ["First", "Second"].includes(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.displayName ?? "",
        ),
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("creates provider instances named after inherited Object properties", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      for (const name of ["constructor", "toString", "valueOf"]) {
        const instanceId = ProviderInstanceId.make(name);
        const created = yield* serverSettings.updateProviderInstance({
          operation: "create",
          instanceId,
          instance: { driver: ProviderDriverKind.make("codex") },
        });
        assert.isTrue(Object.hasOwn(created.providerInstances, instanceId));
      }
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("persists provider and model-service ordering and default deletion markers", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claudeAgent");
      const shared = ModelServiceId.make("shared");
      const backup = ModelServiceId.make("backup");

      const saved = yield* serverSettings.updateSettings({
        providerInstanceOrder: [claude, codex],
        deletedDefaultProviderInstances: [codex],
        modelServiceOrder: [backup, shared],
      });

      assert.deepEqual(saved.providerInstanceOrder, [claude, codex]);
      assert.deepEqual(saved.deletedDefaultProviderInstances, [codex]);
      assert.deepEqual(saved.modelServiceOrder, [backup, shared]);
      const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
      assert.deepEqual(persisted.providerInstanceOrder, ["claudeAgent", "codex"]);
      assert.deepEqual(persisted.deletedDefaultProviderInstances, ["codex"]);
      assert.deepEqual(persisted.modelServiceOrder, ["backup", "shared"]);
      assert.deepEqual(
        ServerSettingsModule.redactServerSettingsForClient(saved).deletedDefaultProviderInstances,
        [codex],
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("restores a deleted default when its instance is created again", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");

      const removed = yield* serverSettings.updateProviderInstance({
        operation: "remove",
        instanceId: codex,
      });
      assert.deepEqual(removed.deletedDefaultProviderInstances, [codex]);
      assert.isUndefined(removed.providerInstances[codex]);

      const restored = yield* serverSettings.updateProviderInstance({
        operation: "create",
        instanceId: codex,
        instance: { driver, enabled: true },
      });
      assert.deepEqual(restored.deletedDefaultProviderInstances, []);
      assert.deepEqual(restored.providerInstances[codex], { driver, enabled: true });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("clears a default deletion marker on upsert", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");
      yield* serverSettings.updateSettings({ deletedDefaultProviderInstances: [codex] });

      const restored = yield* serverSettings.updateProviderInstance({
        operation: "upsert",
        instanceId: codex,
        instance: { driver, enabled: true },
      });

      assert.deepEqual(restored.deletedDefaultProviderInstances, []);
      assert.deepEqual(restored.providerInstances[codex], { driver, enabled: true });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("resets default customization without removing the added default", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");
      yield* serverSettings.updateProviderInstance({
        operation: "upsert",
        instanceId: codex,
        instance: { driver, displayName: "Work" },
      });

      const reset = yield* serverSettings.updateProviderInstance({
        operation: "reset",
        instanceId: codex,
      });

      assert.deepEqual(reset.providerInstances[codex], { driver, enabled: true });
      assert.deepEqual(reset.deletedDefaultProviderInstances, []);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("pauses provider-instance mutations while a settings snapshot is in use", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const snapshotEntered = yield* Deferred.make<void>();
      const releaseSnapshot = yield* Deferred.make<void>();
      const mutationCompleted = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acpRegistry_kilo");

      const snapshotFiber = yield* serverSettings
        .withSettingsSnapshot(() =>
          Deferred.succeed(snapshotEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseSnapshot)),
          ),
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(snapshotEntered);

      const mutationFiber = yield* serverSettings
        .updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Kilo",
            config: { agentId: "kilo", distribution: "auto" },
          },
        })
        .pipe(
          Effect.tap(() => Deferred.succeed(mutationCompleted, undefined)),
          Effect.forkChild({ startImmediately: true }),
        );
      yield* Effect.yieldNow;

      assert.isTrue(Option.isNone(yield* Deferred.poll(mutationCompleted)));
      yield* Deferred.succeed(releaseSnapshot, undefined);
      yield* Fiber.join(snapshotFiber);
      yield* Fiber.join(mutationFiber);
      assert.equal(
        (yield* serverSettings.getSettings).providerInstances[instanceId]?.displayName,
        "Kilo",
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("buffers changes after a subscription is acquired but before it is consumed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;

        yield* serverSettings.updateSettings({
          addProjectBaseDirectory: "~/next",
        });

        const firstChange = yield* changes.pipe(Stream.runHead, Effect.timeout("1 second"));
        assert.equal(Option.getOrUndefined(firstChange)?.addProjectBaseDirectory, "~/next");
      }),
    ).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("preserves saved usage settings during cleanup edits and removes custom prices", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const prices = {
          inputCostPerMillionTokens: 2,
          outputCostPerMillionTokens: 8,
          cacheReadCostPerMillionTokens: 0,
        };
        const readPersisted = fileSystem
          .readFileString(serverConfig.settingsPath)
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings))));

        yield* serverSettings.updateSettings({ usagePriceOverrides: { "example-model": prices } });
        const usageModelAliases = { "example-preview": "example-model" };
        const sourceId = UsageLimitSourceId.make("hub");
        const usageLimitSources = {
          [sourceId]: {
            kind: "cliproxy" as const,
            url: "https://hub.example.test",
            managementKey: "",
            enabled: true,
          },
        };
        const saved = yield* serverSettings.updateSettings({
          usageModelAliases,
          usageLimitSources,
        });
        const updated = yield* serverSettings.updateSettings({
          storageCleanup: { worktreeSettledAfterDays: 0, worktreeKeepWhen: "any-local-files" },
        });
        assert.deepStrictEqual(updated.usageLimitSources, saved.usageLimitSources);
        const persisted = yield* readPersisted;
        assert.deepStrictEqual(persisted.usagePriceOverrides, { "example-model": prices });
        assert.deepStrictEqual(persisted.usageModelAliases, usageModelAliases);
        assert.deepStrictEqual(persisted.usageLimitSources, usageLimitSources);
        assert.equal(persisted.storageCleanup.worktreeSettledAfterDays, 0);
        assert.equal(persisted.storageCleanup.worktreeKeepWhen, "any-local-files");

        yield* serverSettings.updateSettings({ usagePriceOverrides: { "example-model": null } });
        const restored = yield* readPersisted;
        assert.deepStrictEqual(restored.usagePriceOverrides, {});
      }),
    ).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("preserves model when switching providers via textGenerationModelSelection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
          options: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            "claude-sonnet-4-6",
            [{ id: "effort", value: "high" }],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
            { id: "reasoningEffort", value: "high" },
          ]).options!,
        },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
          { id: "reasoningEffort", value: "high" },
        ]),
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each(["codex", "codex-service"])(
    "defaults auxiliary text to the bound catalog after configuring %s without overwriting manual settings",
    (id) =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const serviceId = ModelServiceId.make("default-text-test");
        const instanceId = ProviderInstanceId.make(id);
        if (id !== "codex") {
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: ProviderInstanceId.make("codex"),
            instance: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: { binaryPath: "codex" },
            },
          });
        }
        yield* serverSettings.updateSettings({
          modelServices: {
            [serviceId]: decodeModelService({
              name: "Configured models",
              baseUrl: "https://models.test/v1",
              protocols: ["openai-chat"],
              models: [{ id: "gpt-5.6-luna" }, { id: "gpt-6.1-sol" }],
            }),
          },
        });
        const changes = yield* serverSettings.subscribeChanges;
        const next = yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: {},
            modelService: {
              serviceId,
              modelIds: ["gpt-5.6-luna", "gpt-6.1-sol"],
              defaultModel: "gpt-6.1-sol",
            },
          },
        });
        const expected = { instanceId, model: "gpt-6.1-sol" };
        assert.deepEqual(next.textGenerationModelSelection, expected);
        assert.deepEqual(
          (yield* serverSettings.getSettings).textGenerationModelSelection,
          expected,
        );
        assert.deepEqual(
          (yield* serverSettings.withSettingsSnapshot(Effect.succeed)).textGenerationModelSelection,
          expected,
        );
        const change = Option.getOrUndefined(yield* Stream.runHead(changes));
        assert.deepEqual(change?.textGenerationModelSelection, expected);
        const raw = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isUndefined(raw.textGenerationModelSelection);

        const custom = {
          instanceId,
          model: "gpt-5.6-luna",
          options: [{ id: "reasoningEffort", value: "high" }],
        };
        yield* serverSettings.updateSettings({ textGenerationModelSelection: custom });
        const current = (yield* serverSettings.getSettings).modelServices[serviceId]!;
        const renamed = yield* serverSettings.updateSettings({
          modelServices: { [serviceId]: { ...current, name: "Renamed" } },
        });
        assert.deepEqual(renamed.textGenerationModelSelection, custom);
        const after = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(after.textGenerationModelSelection, custom);
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "keeps a custom instance's selection when the driver's default instance is disabled",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("claude_openrouter");

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: false,
            },
            [instanceId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: { customModels: ["openai/gpt-5.5"] },
            },
          },
          textGenerationModelSelection: {
            instanceId,
            model: "openai/gpt-5.5",
          },
        });

        assert.deepEqual(next.textGenerationModelSelection, {
          instanceId,
          model: "openai/gpt-5.5",
        });
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each(["codex"])(
    "falls back to enabled instance %s after disabling the selection",
    (fallbackId) =>
      Effect.scoped(
        Effect.gen(function* () {
          const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
          const serverConfig = yield* ServerConfig.ServerConfig;
          const fileSystem = yield* FileSystem.FileSystem;
          const writerId = ProviderInstanceId.make("writer");
          const fallbackInstanceId = ProviderInstanceId.make(fallbackId);
          const selection = { instanceId: writerId, model: "claude-sonnet-4-6" };
          const providerInstances = {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: false,
            },
            [fallbackInstanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
            [writerId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: {},
            },
          };

          yield* serverSettings.updateSettings({
            providerInstances,
            textGenerationModelSelection: selection,
          });
          const changes = yield* serverSettings.subscribeChanges;

          const next = yield* serverSettings.updateSettings({
            providerInstances: {
              ...providerInstances,
              [writerId]: { ...providerInstances[writerId]!, enabled: false },
            },
          });
          const fallbackSelection = {
            instanceId: fallbackInstanceId,
            model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          };
          assert.deepEqual(next.textGenerationModelSelection, fallbackSelection);
          assert.deepEqual(
            (yield* serverSettings.getSettings).textGenerationModelSelection,
            fallbackSelection,
          );
          const change = Option.getOrUndefined(yield* Stream.runHead(changes));
          assert.deepEqual(change?.textGenerationModelSelection, fallbackSelection);

          const persisted = yield* fileSystem
            .readFileString(serverConfig.settingsPath)
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings))),
            );
          assert.deepEqual(persisted.textGenerationModelSelection, selection);

          const restored = yield* serverSettings.updateSettings({ providerInstances });
          assert.deepEqual(restored.textGenerationModelSelection, selection);
        }),
      ).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("skips explicitly disabled default instances when choosing a fallback", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: {},
          },
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
          },
        },
      });

      assert.equal(next.textGenerationModelSelection.instanceId, "claudeAgent");
      assert.equal(next.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("skips a deleted default when choosing a text-generation fallback", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        deletedDefaultProviderInstances: [ProviderInstanceId.make("codex")],
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
          },
        },
      });

      assert.equal(next.textGenerationModelSelection.instanceId, "claudeAgent");
      assert.equal(next.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  // A backend behind a custom model may refuse the built-in default.
  it.effect("falls back to the thread default when it is a custom model on that instance", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const claude = ProviderInstanceId.make("claudeAgent");
      const providerInstances = {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          config: {},
        },
        [claude]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels: ["z-ai/glm-5.3-flash"] },
        },
      };

      const custom = yield* serverSettings.updateSettings({
        providerInstances,
        defaultModelSelection: {
          instanceId: claude,
          model: "z-ai/glm-5.3-flash",
          options: [{ id: "thinking", value: false }],
        },
      });
      assert.deepEqual(custom.textGenerationModelSelection, {
        instanceId: claude,
        model: "z-ai/glm-5.3-flash",
        options: [{ id: "thinking", value: false }],
      });

      const builtIn = yield* serverSettings.updateSettings({
        defaultModelSelection: { instanceId: claude, model: "claude-fable-5-1" },
      });
      assert.equal(builtIn.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "preserves the source control writer selection when its provider instance is disabled",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const instanceId = ProviderInstanceId.make("codex_writer");
        const sourceControlWriterModelSelection = {
          instanceId,
          model: "gpt-5.4-mini",
        };

        yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
          sourceControlWriterModelSelection,
        });

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: false,
              config: {},
            },
          },
        });

        assert.deepEqual(next.sourceControlWriterModelSelection, sourceControlWriterModelSelection);
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(next, undefined, null),
          next.textGenerationModelSelection,
        );
        assert.deepEqual(
          (yield* serverSettings.getSettings).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.deepEqual(
          JSON.parse(raw).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const restored = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
        });
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(restored, undefined, null),
          sourceControlWriterModelSelection,
        );
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("moves customized legacy provider settings into default instances on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          addProjectBaseDirectory: "~/Development",
          providers: {
            codex: { binaryPath: "/opt/guard/bin/codex" },
            claudeAgent: { enabled: false },
            cursor: { enabled: false },
            grok: { enabled: false },
            opencode: { enabled: false },
          },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances, {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { binaryPath: "/opt/guard/bin/codex" },
        },
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
          config: {},
        },
      });

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.equal(persisted.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(persisted.providerInstances.codex, {
        driver: "codex",
        config: { binaryPath: "/opt/guard/bin/codex" },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("does not resurrect a deleted default from legacy provider settings", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { codex: { binaryPath: "/legacy/codex" } },
          deletedDefaultProviderInstances: ["codex"],
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.isUndefined(settings.providerInstances[ProviderInstanceId.make("codex")]);
      assert.deepEqual(settings.deletedDefaultProviderInstances, [
        ProviderInstanceId.make("codex"),
      ]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps an explicit default instance over the legacy blob for its driver", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { codex: { binaryPath: "/legacy/codex" } },
          providerInstances: {
            codex: { driver: "codex", enabled: true, config: { binaryPath: "/explicit/codex" } },
          },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex")], {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        config: { binaryPath: "/explicit/codex" },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps legacy custom models when the default instance has only an enabled flag", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { claudeAgent: { customModels: ["kimi-code-cn/model-a"] } },
          providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("claudeAgent")]?.config, {
        customModels: ["kimi-code-cn/model-a"],
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("enables previously used optional providers while migrating legacy settings", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { opencode: { serverUrl: "http://127.0.0.1:4096" }, cursor: {} },
          providerInstances: {
            cursor_work: { driver: "cursor", config: {} },
            opencode_unused: { driver: "opencode", config: {} },
          },
        }),
      );
      yield* recordProviderUsage("opencode");
      yield* recordProviderUsage("grok", null);
      yield* recordProviderUsage("cursor", "cursor_work");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("opencode")], {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        config: { serverUrl: "http://127.0.0.1:4096" },
      });

      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("grok")]?.enabled);
      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("cursor_work")]?.enabled);

      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("cursor")]?.enabled);
      const unused = settings.providerInstances[ProviderInstanceId.make("opencode_unused")];
      assert.isDefined(unused);
      assert.isFalse(resolveProviderInstanceEnabled(unused));
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps previously used Codex and Claude defaults unless they were deleted", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({ deletedDefaultProviderInstances: ["claudeAgent"] }),
      );
      yield* recordProviderUsage("codex", null);
      yield* recordProviderUsage("claudeAgent");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex")], {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
      });
      assert.isUndefined(settings.providerInstances[ProviderInstanceId.make("claudeAgent")]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("does not configure unused Codex and Claude defaults", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* recordProviderUsage("cursor");

      const settings = yield* serverSettings.getSettings;

      assert.isUndefined(settings.providerInstances[ProviderInstanceId.make("codex")]);
      assert.isUndefined(settings.providerInstances[ProviderInstanceId.make("claudeAgent")]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps explicit legacy disables even when provider history shows use", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({ providers: { grok: { enabled: false, binaryPath: "/opt/grok" } } }),
      );
      yield* recordProviderUsage("grok");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("grok")], {
        driver: ProviderDriverKind.make("grok"),
        enabled: false,
        config: { binaryPath: "/opt/grok" },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("migrates legacy providers from an invalid file without rewriting it", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const raw =
        '{"addProjectBaseDirectory":42,"continueThreadsAfterServerUpdate":"false","providers":{"codex":{"binaryPath":"/x"}}}';
      yield* fileSystem.writeFileString(serverConfig.settingsPath, raw);

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex")], {
        driver: ProviderDriverKind.make("codex"),
        config: { binaryPath: "/x" },
      });

      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.equal(settings.defaultRuntimeMode, "approval-required");
      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), raw);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps a default-off provider's new instance disabled and sparse on disk", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("cursorCli")]: {
            driver: ProviderDriverKind.make("cursorCli"),
            config: {},
          },
        },
      });

      const cli = next.providerInstances[ProviderInstanceId.make("cursorCli")];
      assert.isDefined(cli);
      assert.isFalse(resolveProviderInstanceEnabled(cli));
      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.isUndefined(persisted.providerInstances.cursorCli.enabled);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("restores saved Cursor SDK instances while keeping legacy Grok ACP read-only", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const sql = yield* SqlClient.SqlClient;
      const cursor = ProviderInstanceId.make("sdk_work");
      const grok = ProviderInstanceId.make("grok");
      const grokNew = ProviderInstanceId.make("grok_new");
      const cli = ProviderInstanceId.make("cursorCli");
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          providerInstances: {
            [cursor]: {
              driver: "cursor",
              enabled: true,
              displayName: "Historic SDK",
              environment: [{ name: "CURSOR_API_KEY", sensitive: true, value: "synthetic-sdk" }],
            },
            [grok]: {
              driver: "grok",
              enabled: true,
              config: { binaryPath: "/old-grok" },
            },
            [cli]: { driver: "cursorCli", enabled: true },
          },
        }),
      );
      yield* recordProviderUsage("cursor", cursor);
      yield* recordProviderUsage("grok", grok);
      const initial = yield* service.getSettings;
      assert.isTrue(resolveProviderInstanceEnabled(initial.providerInstances[cursor]!));
      assert.isFalse(resolveProviderInstanceEnabled(initial.providerInstances[grok]!));
      assert.isTrue(resolveProviderInstanceEnabled(initial.providerInstances[cli]!));
      const oldClientPatch = yield* service.updateSettings({
        providerInstances: {
          [cursor]: { ...initial.providerInstances[cursor]!, displayName: "Work Cursor" },
          [cli]: initial.providerInstances[cli]!,
        },
      });
      assert.deepEqual(oldClientPatch.providerInstances[cursor], {
        ...initial.providerInstances[cursor]!,
        displayName: "Work Cursor",
        environment: [
          { name: "CURSOR_API_KEY", sensitive: true, value: "synthetic-sdk", valueRedacted: true },
        ],
      });
      assert.notInclude(
        JSON.stringify(ServerSettingsModule.redactServerSettingsForClient(oldClientPatch)),
        "synthetic-sdk",
      );
      assert.deepEqual(oldClientPatch.providerInstances[grok], initial.providerInstances[grok]);
      const terminal = yield* resolveProviderInstanceTerminalEnvironment({
        serverSettings: service,
        path: yield* Path.Path,
        rawProviderInstanceId: grok,
        env: {},
      }).pipe(Effect.flip);
      assert.equal(terminal._tag, "TerminalProviderInstanceNotFoundError");
      const newLegacy = yield* service
        .updateProviderInstance({
          operation: "create",
          instanceId: grokNew,
          instance: { driver: ProviderDriverKind.make("grok"), enabled: true },
        })
        .pipe(Effect.flip);
      assert.equal(newLegacy.operation, "retired-provider-instance");
      const rebound = yield* service
        .updateProviderInstance({
          operation: "upsert",
          instanceId: grok,
          instance: { driver: ProviderDriverKind.make("cursorCli"), enabled: true },
        })
        .pipe(Effect.flip);
      assert.equal(rebound.operation, "retired-provider-instance");
      const legacyFromPatch = yield* service
        .updateSettings({
          providerInstances: {
            [grokNew]: { driver: ProviderDriverKind.make("grok"), enabled: true },
          },
        })
        .pipe(Effect.flip);
      assert.equal(legacyFromPatch.operation, "retired-provider-instance");
      const rows = yield* sql<{ readonly provider: string }>`
        SELECT provider_name AS provider FROM projection_thread_sessions ORDER BY provider_name
      `;
      assert.deepEqual(
        rows.map((row) => row.provider),
        ["cursor", "grok"],
      );
      assert.notInclude(yield* fs.readFileString(config.settingsPath), "synthetic-sdk");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "renames the existing Cursor CLI default once without changing its identity or config",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const cli = ProviderInstanceId.make("custom_cli_instance");
        const custom = ProviderInstanceId.make("team_agent");
        const binaryConfig = { binaryPath: "/configured/cursor-agent" };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [cli]: {
                driver: "cursorCli",
                displayName: "Cursor CLI",
                enabled: true,
                config: binaryConfig,
              },
              [custom]: { driver: "cursorCli", displayName: "Team agent", config: binaryConfig },
            },
          }),
        );
        const migrated = yield* service.getSettings;
        assert.deepEqual(migrated.providerInstances[cli], {
          driver: ProviderDriverKind.make("cursorCli"),
          displayName: "Grok Build",
          enabled: true,
          config: binaryConfig,
        });
        assert.equal(migrated.providerInstances[custom]?.displayName, "Team agent");
        const rewritten = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: cli,
          instance: { ...migrated.providerInstances[cli]!, displayName: "Cursor CLI" },
        });
        assert.equal(rewritten.providerInstances[cli]?.displayName, "Cursor CLI");
        const restarted = yield* Effect.gen(function* () {
          return yield* (yield* ServerSettingsModule.ServerSettingsService).getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
          ),
        );
        assert.equal(restarted.providerInstances[cli]?.displayName, "Cursor CLI");
        assert.equal(restarted.providerInstances[custom]?.displayName, "Team agent");
        assert.isTrue(restarted.cursorCliDisplayNameMigrated);
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("folds a legacy in-config enabled flag into the envelope on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"grok":{"driver":"grok","enabled":true,"config":{"enabled":false}},"codex_work":{"driver":"codex","config":{"enabled":true,"homePath":"~/.codex"}},"cursor":{"driver":"cursor","config":{"enabled":"nope"}}}}',
      );

      const settings = yield* serverSettings.getSettings;

      const grokId = ProviderInstanceId.make("grok");
      const codexWorkId = ProviderInstanceId.make("codex_work");
      assert.deepEqual(settings.providerInstances[grokId], {
        driver: ProviderDriverKind.make("grok"),
        enabled: false,
        config: {},
      });

      assert.deepEqual(settings.providerInstances[codexWorkId], {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        config: { homePath: "~/.codex" },
      });

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("cursor")], {
        driver: ProviderDriverKind.make("cursor"),
        config: { enabled: "nope" },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("does not keep a top-level instance binaryPath on disk while ignoring it", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"codex":{"driver":"codex","enabled":true,"binaryPath":"/opt/codex/bin/codex"}}}',
      );

      const settings = yield* serverSettings.getSettings;
      const codex = settings.providerInstances[ProviderInstanceId.make("codex")];
      const honored =
        (codex?.config as { readonly binaryPath?: unknown } | undefined)?.binaryPath ===
        "/opt/codex/bin/codex";
      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      const keptOnDisk = persisted.providerInstances?.codex?.binaryPath !== undefined;

      assert.isTrue(honored || !keptOnDisk);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("reads settings secrets once per settings change", () => {
    let reads = 0;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        get: (name: string) =>
          Effect.suspend(() => {
            reads++;
            return store.get(name);
          }),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-settings-secret-cache-test-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_cached");
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const save = (value: string) =>
        service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value, sensitive: true }],
              config: {},
            },
          },
        });
      const token = service.getSettings.pipe(
        Effect.map((settings) => settings.providerInstances[instanceId]?.environment?.[0]?.value),
      );
      yield* save("sk-first");
      reads = 0;
      assert.equal(yield* token, "sk-first");
      assert.equal(yield* token, "sk-first");
      assert.equal(reads, 0);
      yield* save("sk-second");
      assert.equal(yield* token, "sk-second");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("keeps the inline value on disk when secret migration fails", () => {
    const cause = new ServerSecretStore.SecretStorePersistError({
      resource: "provider environment secret",
      cause: new Error("Secret storage unavailable"),
    });
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        set: () => Effect.fail(cause),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "t3code-inline-secret-failure-test-",
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const original =
        '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true}],"config":{}}}}';
      yield* fs.writeFileString(config.settingsPath, original);
      const error = yield* Effect.flip(
        service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true }],
              config: {},
            },
          },
        }),
      );
      assert.equal(error.operation, "write-secret");
      assert.strictEqual(error.cause, cause);
      assert.equal(yield* fs.readFileString(config.settingsPath), original);
      const settings = yield* service.getSettings;
      assert.equal(
        settings.providerInstances[instanceId]?.environment?.[0]?.value,
        "inline-test-token",
      );
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect.each(
    [
      {
        label: "preserves an inline secret on a redacted settings save",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "inline-test-token",
      },
      {
        label: "preserves the effective last inline secret when names are duplicated",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "last-inline-test-token",
        duplicate: true,
      },
      {
        label: "replaces an inline secret with an explicit value",
        variable: { name: "API_TOKEN", value: "replacement-test-token", sensitive: true },
        expected: "replacement-test-token",
      },
      {
        label: "clears an inline secret with an explicit empty value",
        variable: { name: "API_TOKEN", value: "", sensitive: true },
        expected: "",
      },
    ].map((testCase) => [testCase.label, testCase] as const),
  )("%s", ([, { variable, expected, duplicate }]) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        duplicate
          ? '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true},{"name":"API_TOKEN","value":"last-inline-test-token","sensitive":true}],"config":{}}}}'
          : '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true}],"config":{}}}}',
      );
      const initial = yield* serverSettings.getSettings;
      assert.equal(
        initial.providerInstances[instanceId]?.environment?.[0]?.value,
        "inline-test-token",
      );

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Renamed provider",
            environment: duplicate ? [variable, variable] : [variable],
            config: {},
          },
        },
      });
      assert.equal(next.providerInstances[instanceId]?.environment?.[0]?.value, expected);
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "inline-test-token");
      assert.notInclude(raw, "replacement-test-token");

      const reloaded = yield* Effect.gen(function* () {
        const fresh = yield* ServerSettingsModule.ServerSettingsService;
        return yield* fresh.getSettings;
      }).pipe(
        Effect.provide(
          Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
        ),
      );
      assert.equal(reloaded.providerInstances[instanceId]?.environment?.[0]?.value, expected);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each([true, false])(
    "preserves duplicate secret operation order (sensitive last: %s)",
    (sensitiveLast) =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_duplicate");
        const secret = { name: "API_TOKEN", value: "secret-last", sensitive: true };
        const plain = { name: "API_TOKEN", value: "plain-last", sensitive: false };
        const next = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: sensitiveLast ? [plain, secret] : [secret, plain],
              config: {},
            },
          },
        });
        assert.equal(
          next.providerInstances[instanceId]?.environment?.at(-1)?.value,
          sensitiveLast ? "secret-last" : "plain-last",
        );
        assert.equal(
          next.providerInstances[instanceId]?.environment?.find((v) => v.sensitive)?.value,
          sensitiveLast ? "secret-last" : "",
        );
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each([true, false])(
    "retains a redacted secret beside a duplicate plain row (sensitive last: %s)",
    (sensitiveLast) =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_duplicate_redacted");
        const saved = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value: "retained-token", sensitive: true }],
              config: {},
            },
          },
        });
        const secret =
          ServerSettingsModule.redactServerSettingsForClient(saved).providerInstances[instanceId]!
            .environment![0]!;
        const plain = { name: "API_TOKEN", value: "plain-token", sensitive: false };
        const next = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              ...saved.providerInstances[instanceId]!,
              environment: sensitiveLast ? [plain, secret] : [secret, plain],
            },
          },
        });
        assert.equal(
          next.providerInstances[instanceId]?.environment?.find((row) => row.sensitive)?.value,
          "retained-token",
        );
        const client = ServerSettingsModule.redactServerSettingsForClient(next);
        assert.notInclude(JSON.stringify(client), "retained-token");
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("lets a later explicit empty duplicate clear a redacted secret", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const instanceId = ProviderInstanceId.make("codex_duplicate_clear");
      const saved = yield* service.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
            environment: [{ name: "API_TOKEN", value: "clear-me", sensitive: true }],
          },
        },
      });
      const instance =
        ServerSettingsModule.redactServerSettingsForClient(saved).providerInstances[instanceId]!;
      const updated = yield* service.updateSettings({
        providerInstances: {
          [instanceId]: {
            ...instance,
            environment: [
              instance.environment![0]!,
              { name: "API_TOKEN", value: "", sensitive: true },
            ],
          },
        },
      });
      assert.isFalse(
        updated.providerInstances[instanceId]!.environment!.some((row) => row.value === "clear-me"),
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("enables prompt suggestions by default and persists explicit changes", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      assert.isTrue((yield* service.getSettings).promptSuggestionsEnabled);
      const optOut = yield* decodeServerSettingsPatch({ promptSuggestionsEnabled: false });
      assert.isFalse((yield* service.updateSettings(optOut)).promptSuggestionsEnabled);
      const optIn = yield* decodeServerSettingsPatch({ promptSuggestionsEnabled: true });
      assert.deepEqual(optIn, { promptSuggestionsEnabled: true });
      assert.isTrue((yield* service.updateSettings(optIn)).promptSuggestionsEnabled);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("moves saved provider credentials to the secret store when settings load", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          providerInstances: {
            codexGateway: {
              driver: "codex",
              config: { baseUrl: "https://codex.test/v1", apiKey: "codex-gateway-secret" },
            },
            claudeGateway: {
              driver: "claudeAgent",
              config: { baseUrl: "https://claude.test", apiKey: "claude-gateway-secret" },
            },
            antigravity: { driver: "antigravity", config: { apiKey: "legacy-api-key" } },
            opencode: {
              driver: "opencode",
              config: { serverUrl: "http://127.0.0.1:4096", serverPassword: "legacy-password" },
            },
          },
        }),
      );
      const saved = yield* service.getSettings;
      const opencode = ProviderInstanceId.make("opencode");
      assert.propertyVal(
        saved.providerInstances[ProviderInstanceId.make("antigravity")]?.config,
        "apiKey",
        "legacy-api-key",
      );
      assert.propertyVal(
        saved.providerInstances[opencode]?.config,
        "serverPassword",
        "legacy-password",
      );
      const client = ServerSettingsModule.redactServerSettingsForClient(saved);
      assert.propertyVal(
        saved.providerInstances[ProviderInstanceId.make("codexGateway")]?.config,
        "apiKey",
        "codex-gateway-secret",
      );
      assert.propertyVal(
        saved.providerInstances[ProviderInstanceId.make("claudeGateway")]?.config,
        "apiKey",
        "claude-gateway-secret",
      );
      for (const value of [
        "legacy-api-key",
        "legacy-password",
        "codex-gateway-secret",
        "claude-gateway-secret",
      ]) {
        assert.notInclude(yield* fs.readFileString(config.settingsPath), value);
        assert.notInclude(JSON.stringify(client), value);
      }
      const clientConfig = client.providerInstances[opencode]?.config as Record<string, unknown>;
      const edited = yield* service.updateProviderInstance({
        operation: "upsert",
        instanceId: opencode,
        instance: {
          ...client.providerInstances[opencode]!,
          config: { ...clientConfig, binaryPath: "/opt/opencode" },
        },
      });
      assert.deepInclude(edited.providerInstances[opencode]?.config, {
        binaryPath: "/opt/opencode",
        serverPassword: "legacy-password",
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "keeps source control host secrets in the secret store and tells clients only that one is set",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;

        const saved = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { email: "me@example.com", accessToken: "bb-access" },
            github: { tokens: { "github.com": "ghp_dotcom", "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.deepEqual(saved.sourceControlHosts.bitbucket, {
          email: "me@example.com",
          accessToken: "bb-access",
        });
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        for (const secret of ["bb-access", "ghp_dotcom", "ghp_ghe"]) assert.notInclude(raw, secret);
        assert.include(raw, "me@example.com");

        const forClient =
          ServerSettingsModule.redactServerSettingsForClient(saved).sourceControlHosts;
        assert.equal(forClient.bitbucket?.email, "me@example.com");
        assert.notInclude(String(forClient.bitbucket?.accessToken), "bb-access");
        assert.isAbove(String(forClient.bitbucket?.accessToken).length, 0);

        yield* serverSettings.updateSettings({ sourceControlHosts: forClient });
        yield* serverSettings.updateSettings({
          sourceControlHosts: { bitbucket: { email: "other@example.com" } },
        });
        const kept = (yield* serverSettings.getSettings).sourceControlHosts;
        assert.deepEqual(kept.bitbucket, { email: "other@example.com", accessToken: "bb-access" });
        assert.deepEqual(kept.github?.tokens, {
          "github.com": "ghp_dotcom",
          "ghe.acme.test": "ghp_ghe",
        });

        const cleared = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: "" },
            github: {
              tokens: {
                "github.com": "",
                "ghe.acme.test": (forClient.github!.tokens as Record<string, string>)[
                  "ghe.acme.test"
                ],
              },
            },
          },
        });
        assert.equal(cleared.sourceControlHosts.bitbucket?.accessToken, "");
        const stored = (kind: string, field: string, serverHost: string | null) =>
          secrets.get(sourceControlHostSecretName({ kind, field, serverHost }));
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isNone(yield* stored("github", "tokens", "github.com")));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));

        const reference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Bitbucket/token",
        };
        yield* serverSettings.updateSettings({
          sourceControlHosts: { bitbucket: { accessToken: "bb-access" } },
        });
        assert.isTrue(Option.isSome(yield* stored("bitbucket", "accessToken", null)));
        const referenced = yield* serverSettings.updateSettings({
          sourceControlHosts: { bitbucket: { accessToken: reference } },
        });
        assert.deepEqual(referenced.sourceControlHosts.bitbucket?.accessToken, reference);
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.deepEqual(
          ServerSettingsModule.redactServerSettingsForClient(referenced).sourceControlHosts
            .bitbucket?.accessToken,
          reference,
        );
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps the retired keys for another load when a token cannot be copied", () => {
    const cause = new ServerSecretStore.SecretStoreReadError({
      resource: "bitbucket-access-token",
      cause: PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "readFile",
        pathOrDescriptor: "bitbucket-access-token",
        description: "Secret backend unavailable.",
      }),
    });
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerFailingSecretStore(cause)),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "t3code-server-settings-legacy-failure-test-",
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const legacy = JSON.stringify({
        bitbucket: { email: "me@example.com", accessToken: "\u2022\u2022\u2022\u2022\u2022\u2022" },
      });
      yield* fileSystem.writeFileString(serverConfig.settingsPath, legacy);

      yield* Effect.exit(serverSettings.getSettings);

      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), legacy);
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("moves the retired bitbucket and github keys and their secrets on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const marker = "\u2022\u2022\u2022\u2022\u2022\u2022";
      yield* secrets.set("bitbucket-access-token", new TextEncoder().encode("bb-saved"));
      yield* secrets.set(
        `github-token-${Buffer.from("github.com", "utf8").toString("base64url")}`,
        new TextEncoder().encode("ghp_saved"),
      );
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          bitbucket: { email: "me@example.com", accessToken: marker },
          github: {
            hosts: { "github.com": { account: "work" } },
            tokens: { "github.com": marker },
          },
        }),
      );

      const loaded = (yield* serverSettings.getSettings).sourceControlHosts;

      assert.deepEqual(loaded.bitbucket, { email: "me@example.com", accessToken: "bb-saved" });
      assert.deepEqual(loaded.github?.tokens, { "github.com": "ghp_saved" });
      assert.deepEqual(loaded.github?.hosts, { "github.com": { account: "work" } });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, '"bitbucket":{"email"');
      assert.include(raw, "sourceControlHosts");
      assert.isTrue(Option.isNone(yield* secrets.get("bitbucket-access-token")));
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "moves a hand-edited source control token into the secret store when settings load",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        yield* fileSystem.writeFileString(
          serverConfig.settingsPath,
          '{"sourceControlHosts":{"bitbucket":{"accessToken":"hand-edited-token"}}}',
        );

        const loaded = yield* serverSettings.getSettings;

        assert.equal(loaded.sourceControlHosts.bitbucket?.accessToken, "hand-edited-token");
        assert.notInclude(
          yield* fileSystem.readFileString(serverConfig.settingsPath),
          "hand-edited-token",
        );
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("materializes provider secrets for terminal environment resolution", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const instanceId = ProviderInstanceId.make("codex_terminal");

      yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "OPENROUTER_API_KEY", value: "sk-terminal-secret", sensitive: true },
            ],
            config: { homePath: "~/.codex-terminal" },
          },
        },
      });

      const environment = yield* resolveProviderInstanceTerminalEnvironment({
        serverSettings,
        path,
        rawProviderInstanceId: instanceId,
        env: undefined,
      });
      const persisted = yield* fileSystem.readFileString(serverConfig.settingsPath);

      assert.equal(environment.env.OPENROUTER_API_KEY, "sk-terminal-secret");
      assert.match(environment.env.CODEX_HOME ?? "", /[\\/][.]codex-terminal$/);
      assert.notInclude(persisted, "sk-terminal-secret");
      assert.include(persisted, '"valueRedacted": true');
    }).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("rolls back provider secret changes when the settings file commit fails", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      let failRename = false;
      let settingsPathToFail: string | undefined;
      let readDuringWrite: Effect.Effect<void> = Effect.void;
      const writeFailure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "rename",
        description: "Forced settings write failure.",
      });
      const failingFileSystem = FileSystem.FileSystem.of({
        ...fileSystem,
        rename: (fromPath, toPath) =>
          failRename && toPath === settingsPathToFail
            ? readDuringWrite.pipe(Effect.andThen(Effect.fail(writeFailure)))
            : fileSystem.rename(fromPath, toPath),
      });
      const instanceId = ProviderInstanceId.make("antigravity_write_failure");
      const layerSettings = layerServerSettings().pipe(
        Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
      );

      yield* Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        settingsPathToFail = (yield* ServerConfig.ServerConfig).settingsPath;
        yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [{ name: "OPENROUTER_API_KEY", value: "sk-kept", sensitive: true }],
            config: { apiKey: "config-kept" },
          },
        });

        failRename = true;
        readDuringWrite = Effect.ignore(serverSettings.getSettings);
        const failedUpdate = yield* serverSettings
          .updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: {
              driver: ProviderDriverKind.make("antigravity"),
              environment: [{ name: "OPENROUTER_API_KEY", value: "sk-new", sensitive: true }],
              config: { apiKey: "config-new" },
            },
          })
          .pipe(Effect.result);
        assert.equal(failedUpdate._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );

        const failed = yield* serverSettings
          .updateProviderInstance({ operation: "remove", instanceId })
          .pipe(Effect.result);
        assert.equal(failed._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );
      }).pipe(Effect.provide(layerSettings));
    }),
  );

  it.effect.each(["response materialization", "partially committed write"] as const)(
    "rolls back provider secret changes after %s fails",
    (failure) => {
      const textDecoder = new TextDecoder();
      const secrets = new Map<string, Uint8Array>();
      let rejectNewSecret = false;
      const layerSecretStore = Layer.succeed(
        ServerSecretStore.ServerSecretStore,
        ServerSecretStore.ServerSecretStore.of({
          get: (name) =>
            Effect.suspend(() => {
              const value = secrets.get(name);
              if (
                failure === "response materialization" &&
                rejectNewSecret &&
                value !== undefined &&
                textDecoder.decode(value) === "sk-new"
              ) {
                return Effect.fail(
                  new ServerSecretStore.SecretStoreReadError({
                    resource: `secret ${name}`,
                    cause: "Forced response materialization failure.",
                  }),
                );
              }
              return Effect.succeed(
                value === undefined ? Option.none() : Option.some(Uint8Array.from(value)),
              );
            }),
          set: (name, value) =>
            Effect.suspend(() => {
              secrets.set(name, Uint8Array.from(value));
              return failure === "partially committed write" &&
                rejectNewSecret &&
                textDecoder.decode(value) === "sk-new"
                ? Effect.fail(
                    new ServerSecretStore.SecretStorePersistError({
                      resource: `secret ${name}`,
                      cause: "chmod failed after rename",
                    }),
                  )
                : Effect.void;
            }),
          create: (name, value) =>
            Effect.sync(() => {
              secrets.set(name, Uint8Array.from(value));
            }),
          getOrCreateRandom: (name, bytes) =>
            Effect.sync(() => {
              const value = secrets.get(name) ?? new Uint8Array(bytes);
              secrets.set(name, value);
              return Uint8Array.from(value);
            }),
          remove: (name) =>
            Effect.sync(() => {
              secrets.delete(name);
            }),
        }),
      );
      const layerSettings = ServerSettingsModule.layer.pipe(
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provide(layerSecretStore),
        Layer.provideMerge(
          Layer.fresh(
            ServerConfig.layerTest(process.cwd(), {
              prefix: "t3code-server-settings-materialization-failure-test-",
            }),
          ),
        ),
      );
      const instanceId = ProviderInstanceId.make("codex_materialization_failure");

      return Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("antigravity"),
              environment: [{ name: "OPENROUTER_API_KEY", value: "sk-kept", sensitive: true }],
              config: { apiKey: "config-kept" },
            },
          },
        });

        rejectNewSecret = true;
        const failedUpdate = yield* serverSettings
          .updateSettings({
            providerInstances: {
              [instanceId]: {
                driver: ProviderDriverKind.make("antigravity"),
                environment: [{ name: "OPENROUTER_API_KEY", value: "sk-new", sensitive: true }],
                config: { apiKey: "config-new" },
              },
            },
          })
          .pipe(Effect.result);

        assert.equal(failedUpdate._tag, "Failure");
        rejectNewSecret = false;
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );
      }).pipe(Effect.provide(layerSettings));
    },
  );

  it.effect("folds legacy project overrides into projectSettingsOverrides once", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const legacyProject = ProjectId.make("project-legacy");
      const scriptedProject = ProjectId.make("project-scripted");
      const script: ProjectScript = {
        id: "check",
        name: "Check",
        command: "npm test",
        icon: "play",
        runOnWorktreeCreate: false,
      };
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
      const encodeModelSelection = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));

      const modelJson = yield* encodeModelSelection(model);
      const encodeProjectScripts = Schema.encodeEffect(
        Schema.fromJsonString(Schema.Array(ProjectScript)),
      );

      const scriptsJson = yield* encodeProjectScripts([script]);
      for (const [projectId, modelColumn, envMode, autoPull, scripts] of [
        [legacyProject, modelJson, "worktree", 1, scriptsJson],
        [scriptedProject, null, null, 0, scriptsJson],
      ] as const) {
        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, default_model_selection_json,
            default_thread_env_mode, auto_pull, scripts_json, created_at, updated_at
          )
          VALUES (
            ${projectId}, ${"Project"}, ${`/tmp/${projectId}`}, ${modelColumn},
            ${envMode}, ${autoPull}, ${scripts},
            ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
          )
        `;
      }
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        `{"projectAgentBrowserAccessOverrides":{"${legacyProject}":false},"projectAutoPullOverrides":{"${scriptedProject}":true},"projectScriptOverrides":{"${legacyProject}":null}}`,
      );

      const settings = yield* serverSettings.getSettings;
      assert.isTrue(settings.projectSettingsFolded);
      assert.deepEqual<ServerSettings["projectSettingsOverrides"]>(
        settings.projectSettingsOverrides,
        {
          [legacyProject]: {
            enableAgentBrowserAccess: false,
            defaultModelSelection: model,
            defaultThreadEnvMode: "worktree",
            defaultAutoPull: true,
          },
          [scriptedProject]: { defaultAutoPull: true, defaultProjectScripts: [script] },
        },
      );

      assert.deepEqual<ServerSettings["projectAutoPullOverrides"]>(
        settings.projectAutoPullOverrides,
        {
          [legacyProject]: true,
          [scriptedProject]: true,
        },
      );
      assert.deepEqual<ServerSettings["projectScriptOverrides"]>(settings.projectScriptOverrides, {
        [scriptedProject]: [script],
      });

      yield* serverSettings.updateSettings({
        projectSettingsOverrides: { [legacyProject]: null },
      });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      const persisted = yield* decodeServerSettings(JSON.parse(raw));
      assert.isTrue(persisted.projectSettingsFolded);
      assert.isUndefined(persisted.projectSettingsOverrides[legacyProject]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("deletes ignored catalog models from disk and repairs their agent bindings", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const id = ModelServiceId.make("retired-ignore");
      const omoId = ProviderInstanceId.make("affected-omo");
      const codexId = ProviderInstanceId.make("affected-codex");
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          projectSettingsFolded: true,
          modelServices: {
            [id]: {
              name: "Legacy models",
              baseUrl: "https://models.test/v1",
              protocol: "openai-chat",
              models: [
                { id: "old", ignored: true },
                { id: "kept", ignored: false },
                { id: "manual", source: "manual" },
              ],
            },
          },
          providerInstances: {
            [omoId]: {
              driver: "omo",
              modelService: { serviceId: id, modelIds: ["old", "kept"], defaultModel: "old" },
              config: { agentModels: { oracle: "cox/old", librarian: "cox/kept" } },
            },
            [codexId]: {
              driver: "codex",
              enabled: true,
              modelService: { modelIds: [], sources: [{ serviceId: id, modelIds: ["old"] }] },
            },
          },
        }),
      );

      const migrated = yield* settings.getSettings;

      assert.deepEqual(
        migrated.modelServices[id]?.models.map((model) => model.id),
        ["kept", "manual"],
      );
      const omo = migrated.providerInstances[omoId];
      assert.deepEqual(omo?.modelService?.sources, [{ serviceId: id, modelIds: ["kept"] }]);
      assert.isUndefined(omo?.modelService?.defaultModelRef);
      assert.deepEqual(omo?.config, { agentModels: { librarian: "cox/kept" } });
      assert.isFalse(migrated.providerInstances[codexId]?.enabled);
      assert.isUndefined(migrated.providerInstances[codexId]?.modelService);
      const raw = yield* fs.readFileString(settingsPath);
      assert.notInclude(raw, '"ignored"');
      const reloaded = yield* Effect.gen(function* () {
        const fresh = yield* ServerSettingsModule.ServerSettingsService;
        return yield* fresh.getSettings;
      }).pipe(
        Effect.provide(
          Layer.fresh(ServerSettingsModule.layer).pipe(Layer.provide(ServerSecretStore.layer)),
        ),
      );
      assert.deepEqual(reloaded.modelServices, migrated.modelServices);
      assert.deepEqual(reloaded.providerInstances, migrated.providerInstances);
      assert.equal(yield* fs.readFileString(settingsPath), raw);
      yield* settings.updateSettings({ defaultAutoPull: true });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("leaves an unreadable settings.json untouched instead of folding over it", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, auto_pull, scripts_json, created_at, updated_at
        )
        VALUES (
          ${"project-broken"}, ${"Project"}, ${"/tmp/project-broken"}, ${1}, ${"[]"},
          ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
        )
      `;
      const broken = '{"defaultAutoPull": tru';
      yield* fileSystem.writeFileString(serverConfig.settingsPath, broken);

      const settings = yield* serverSettings.getSettings;
      assert.isFalse(settings.projectSettingsFolded);
      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.isNull(settings.sidebarAutoSettleAfterDays);
      assert.isFalse(settings.sidebarAutoSettleOnMerge);
      assert.deepEqual(settings.projectSettingsOverrides, {});

      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), broken);
    }).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("a kept secret is dropped when the address it is sent to changes", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const openCode = ProviderInstanceId.make("opencode");
      const hub = UsageLimitSourceId.make("hub");
      const router = ModelServiceId.make("openrouter");
      const reference = {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/Hub/key",
      };
      const patch = (input: {
        readonly serverUrl: string;
        readonly hubUrl: string;
        readonly baseUrl: string;
        readonly secret: SettingsSecretValue;
      }) => ({
        providerInstances: {
          [openCode]: {
            driver: ProviderDriverKind.make("opencode"),
            config: { serverUrl: input.serverUrl, serverPassword: input.secret },
          },
        },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy" as const,
            url: input.hubUrl,
            managementKey: typeof input.secret === "string" ? input.secret : "",
            enabled: true,
          },
        },
        modelServices: {
          [router]: decodeModelService({
            name: "Router",
            baseUrl: input.baseUrl,
            apiKey: typeof input.secret === "string" ? input.secret : "",
            protocols: ["openai-chat"],
          }),
        },
      });
      const save = Effect.fnUntraced(function* (input: Parameters<typeof patch>[0]) {
        const current = (yield* service.getSettings).modelServices[router];
        const changes = patch(input);
        return yield* service.updateSettings({
          ...changes,
          modelServices: {
            [router]: { ...changes.modelServices[router]!, revision: current?.revision ?? 0 },
          },
        });
      });
      const saved = {
        serverUrl: "http://127.0.0.1:4096",
        hubUrl: "https://hub.test",
        baseUrl: "https://router.test/v1",
      };
      const elsewhere = {
        serverUrl: "http://elsewhere.test:4096",
        hubUrl: "https://elsewhere.test",
        baseUrl: "https://elsewhere.test/v1",
      };
      const secrets = (settings: ServerSettings) => [
        (settings.providerInstances[openCode]?.config as { serverPassword?: unknown } | undefined)
          ?.serverPassword,
        settings.usageLimitSources[hub]?.managementKey,
        settings.modelServices[router]?.apiKey,
      ];
      const kept = (secret: SettingsSecretValue) => [secret, secret, secret];
      yield* decodeServerSettingsPatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));

      yield* save({ ...saved, secret: "saved-fixture" });
      assert.deepEqual(
        secrets(yield* save({ ...saved, secret: SECRET_REDACTED })),
        kept("saved-fixture"),
      );
      assert.deepEqual(secrets(yield* save({ ...elsewhere, secret: SECRET_REDACTED })), kept(""));
      assert.deepEqual(
        secrets(yield* save({ ...saved, secret: "typed-fixture" })),
        kept("typed-fixture"),
      );

      yield* save({ ...saved, secret: reference });
      assert.deepEqual(secrets(yield* save({ ...elsewhere, secret: reference })), kept(""));

      const sameAddress = [
        {
          serverUrl: "http://127.0.0.1:4096/",
          hubUrl: "https://hub.test//",
          baseUrl: "https://router.test/v1/",
        },
        {
          serverUrl: "HTTP://127.0.0.1:4096",
          hubUrl: "https://HUB.test:443",
          baseUrl: "https://Router.test/v1//",
        },
      ];
      const otherAddress = [
        {
          serverUrl: "http://127.0.0.1:4097",
          hubUrl: "https://hub.test:8443",
          baseUrl: "https://router.test:8443/v1",
        },
        {
          serverUrl: "https://127.0.0.1:4096",
          hubUrl: "http://hub.test",
          baseUrl: "http://router.test/v1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/api",
          hubUrl: "https://hub.test/api/",
          baseUrl: "https://router.test/V1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/?team=a",
          hubUrl: "https://hub.test?team=a",
          baseUrl: "https://router.test/v1/v1/",
        },
      ];
      for (const [addresses, expected] of [
        [sameAddress, kept("saved-fixture")],
        [otherAddress, kept("")],
      ] as const) {
        for (const address of addresses) {
          yield* save({ ...saved, secret: "saved-fixture" });
          assert.deepEqual(
            secrets(yield* save({ ...address, secret: SECRET_REDACTED })),
            expected,
            JSON.stringify(address),
          );
        }
      }
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );
  it.effect(
    "keeps MCP server secrets in the secret store for the environment and each project",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const projectId = ProjectId.make("project-mcp");
        const stdio = (token: string) => ({
          enabled: true,
          transport: {
            type: "stdio" as const,
            command: "npx",
            args: ["-y", "@supabase/mcp-server-supabase"],
            env: [
              { name: "SUPABASE_ACCESS_TOKEN", value: token, sensitive: true },
              { name: "READ_ONLY", value: "true", sensitive: false },
            ],
          },
        });

        const saved = yield* serverSettings.updateSettings({
          mcpServers: { supabase: stdio("env-token") },
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { supabase: stdio("project-token") } },
          },
        });
        // The server reads real values.
        const envVars = (settings: typeof saved, scope: "env" | "project") => {
          const server =
            scope === "env"
              ? settings.mcpServers.supabase
              : settings.projectSettingsOverrides[projectId]?.mcpServers?.supabase;
          return server?.transport?.type === "stdio" ? server.transport.env : [];
        };
        assert.equal(envVars(saved, "env")[0]?.value, "env-token");
        assert.equal(envVars(saved, "project")[0]?.value, "project-token");

        // Neither the file nor a client sees them; plain values stay readable.
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.notInclude(raw, "env-token");
        assert.notInclude(raw, "project-token");
        const forClient = ServerSettingsModule.redactServerSettingsForClient(saved);
        assert.deepEqual(envVars(forClient, "env"), [
          { name: "SUPABASE_ACCESS_TOKEN", value: "", sensitive: true, valueRedacted: true },
          { name: "READ_ONLY", value: "true", sensitive: false },
        ]);
        assert.equal(envVars(forClient, "project")[0]?.value, "");

        // Echoing the redacted server back (an edit that changed only args) keeps its secret.
        const echoed = forClient.mcpServers.supabase!;
        yield* serverSettings.updateSettings({
          mcpServers: {
            supabase: {
              ...echoed,
              transport: { ...echoed.transport, args: ["--read-only"] } as never,
            },
          },
        });
        assert.equal(envVars(yield* serverSettings.getSettings, "env")[0]?.value, "env-token");

        // Removing the environment server drops its secret, not the project's.
        const removed = yield* serverSettings.updateSettings({ mcpServers: { supabase: null } });
        assert.isUndefined(removed.mcpServers.supabase);
        assert.equal(envVars(removed, "project")[0]?.value, "project-token");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps an MCP server's OAuth client secret in the secret store", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const gmail = (clientSecret: {
        value: string;
        sensitive: boolean;
        valueRedacted?: boolean;
      }) => ({
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://gmailmcp.googleapis.com/mcp/v1",
          headers: [],
          oauth: { clientId: "client-id", clientSecret },
        },
      });
      const secretOf = (settings: { mcpServers: Record<string, unknown> }) =>
        (settings.mcpServers.gmail as ReturnType<typeof gmail>).transport.oauth.clientSecret;

      const saved = yield* serverSettings.updateSettings({
        mcpServers: { gmail: gmail({ value: "oauth-secret", sensitive: true }) },
      });
      assert.equal(secretOf(saved).value, "oauth-secret");
      assert.notInclude(
        yield* fileSystem.readFileString(serverConfig.settingsPath),
        "oauth-secret",
      );
      const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, true);
      assert.deepEqual(secretOf(forClient), { value: "", sensitive: true, valueRedacted: true });

      // Sending the redacted server back keeps the secret.
      yield* serverSettings.updateSettings({ mcpServers: { gmail: gmail(secretOf(forClient)) } });
      assert.equal(secretOf(yield* serverSettings.getSettings).value, "oauth-secret");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves an MCP secret when its server or variable is renamed", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [{ name: "SUPABASE_TOKEN", value: "token", sensitive: true }],
            },
          },
        },
      });

      // The client renames both and sends the secret back redacted.
      const renamed = yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: null,
          db: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [
                {
                  name: "SUPABASE_ACCESS_TOKEN",
                  value: "",
                  sensitive: true,
                  valueRedacted: true,
                  storedAs: { server: "supabase", variable: "SUPABASE_TOKEN" },
                },
              ],
            },
          },
        },
      });

      const db = renamed.mcpServers.db?.transport;
      assert.equal(db?.type === "stdio" ? db.env[0]?.value : undefined, "token");
      // Only the new name holds it, and storedAs is not saved.
      const secretName = (server: string, variable: string) =>
        `mcp-env-${Buffer.from(server).toString("base64url")}-env-${Buffer.from(variable).toString("base64url")}`;
      assert.isTrue(Option.isNone(yield* secrets.get(secretName("supabase", "SUPABASE_TOKEN"))));
      assert.isTrue(Option.isSome(yield* secrets.get(secretName("db", "SUPABASE_ACCESS_TOKEN"))));
      const forClient = ServerSettingsModule.redactServerSettingsForClient(renamed);
      const echoed = forClient.mcpServers.db?.transport;
      assert.notProperty(echoed?.type === "stdio" ? echoed.env[0] : {}, "storedAs");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("sets one MCP server in a project's overrides and keeps the rest of the entry", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const project = ProjectId.make("project-app");
      const linear = {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
        },
      };
      yield* serverSettings.updateSettings({
        projectSettingsOverrides: {
          [project]: { defaultAutoPull: false, mcpServers: { linear } },
        },
      });

      const saved = yield* serverSettings.updateProjectMcpServer(project, "docs", {
        enabled: false,
      });

      assert.deepStrictEqual(saved.projectSettingsOverrides[project], {
        defaultAutoPull: false,
        mcpServers: {
          // The stored secret is kept.
          linear: {
            ...linear,
            transport: {
              ...linear.transport,
              headers: [{ ...linear.transport.headers[0]!, valueRedacted: true }],
            },
          },
          docs: { enabled: false },
        },
      });

      // A client edits one server with its secret redacted; the secret and the other servers stay.
      const edited = {
        enabled: true,
        transport: {
          ...linear.transport,
          url: "https://mcp.linear.app/v2",
          headers: [
            { name: "Authorization", value: "", sensitive: true, valueRedacted: true as const },
          ],
        },
      };
      const { projectSettingsOverrides } = yield* serverSettings.updateSettings({
        setProjectMcpServer: { projectId: project, name: "linear", server: edited },
      });
      const after = projectSettingsOverrides[project]?.mcpServers;
      assert.deepStrictEqual(after?.docs, { enabled: false });
      const transport = after?.linear?.transport;
      assert.isTrue(transport?.type === "http" && transport.url === edited.transport.url);
      assert.strictEqual(
        transport?.type === "http" ? transport.headers[0]?.value : undefined,
        "Bearer lin-secret",
      );

      const removal = { removeProjectMcpServer: { projectId: project, name: "linear" } };
      yield* serverSettings.updateProjectMcpServer(project, "docs", null);
      const removed = yield* serverSettings.updateSettings(removal);
      assert.deepStrictEqual(removed.projectSettingsOverrides[project], {
        defaultAutoPull: false,
        mcpServers: {},
      });
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps both MCP secrets when two variables swap names", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const server = (
        env: ReadonlyArray<{
          name: string;
          value: string;
          sensitive: boolean;
          valueRedacted?: boolean;
          storedAs?: { server: string; variable: string };
        }>,
      ) => ({
        enabled: true,
        transport: { type: "stdio" as const, command: "npx", args: [], env },
      });
      yield* serverSettings.updateSettings({
        mcpServers: {
          db: server([
            { name: "A", value: "value-a", sensitive: true },
            { name: "B", value: "value-b", sensitive: true },
          ]),
        },
      });

      const swapped = yield* serverSettings.updateSettings({
        mcpServers: {
          db: server([
            {
              name: "A",
              value: "",
              sensitive: true,
              valueRedacted: true,
              storedAs: { server: "db", variable: "B" },
            },
            {
              name: "B",
              value: "",
              sensitive: true,
              valueRedacted: true,
              storedAs: { server: "db", variable: "A" },
            },
          ]),
        },
      });

      const env = swapped.mcpServers.db?.transport;
      assert.deepEqual(
        env?.type === "stdio" ? env.env.map((variable) => [variable.name, variable.value]) : [],
        [
          ["A", "value-b"],
          ["B", "value-a"],
        ],
      );
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "reads MCP servers pasted into settings.json as written, showing their secrets redacted",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        // The shape servers' docs and other agents' configs use.
        const file = JSON.stringify({
          defaultRuntimeMode: "full-access",
          mcpServers: {
            linear: {
              url: "https://mcp.linear.app/mcp",
              headers: { Authorization: "Bearer hand-edited" },
            },
            gmail: {
              serverUrl: "https://gmailmcp.googleapis.com/mcp/v1",
              oauth: { clientId: "client-id", clientSecret: "hand-edited-secret" },
            },
            docs: {
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: { DOCS_TOKEN: "${DOCS_TOKEN}" },
              disabled: true,
            },
          },
          projectSettingsOverrides: {
            "project-a": { mcpServers: { tracker: { command: "tracker-mcp" } } },
          },
        });
        yield* fileSystem.writeFileString(serverConfig.settingsPath, file);

        const settings = yield* serverSettings.getSettings;

        // The rest of the file still counts.
        assert.equal(settings.defaultRuntimeMode, "full-access");
        assert.deepEqual(settings.mcpServers, {
          linear: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.linear.app/mcp",
              headers: [{ name: "Authorization", value: "Bearer hand-edited", sensitive: true }],
            },
          },
          gmail: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://gmailmcp.googleapis.com/mcp/v1",
              headers: [],
              oauth: {
                clientId: "client-id",
                clientSecret: { value: "hand-edited-secret", sensitive: true },
              },
            },
          },
          docs: {
            enabled: false,
            transport: {
              type: "stdio",
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: [{ name: "DOCS_TOKEN", value: "${DOCS_TOKEN}", sensitive: false }],
            },
          },
        });
        // A project's server is added, not read as a switch for one it lacks.
        assert.deepEqual(
          settings.projectSettingsOverrides[ProjectId.make("project-a")]?.mcpServers?.tracker,
          {
            enabled: true,
            transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
          },
        );
        // Even a key typed into the file is left where it is.
        assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), file);

        // A client sees the header and client secret redacted; saving that view keeps their values.
        const forClient = ServerSettingsModule.redactServerSettingsForClient(settings, true);
        const headers = (server: (typeof settings.mcpServers)[string] | undefined) =>
          server?.transport.type === "http" ? server.transport.headers : [];
        const clientSecret = (server: (typeof settings.mcpServers)[string] | undefined) =>
          server?.transport.type === "http" ? server.transport.oauth?.clientSecret : undefined;
        assert.deepEqual(headers(forClient.mcpServers.linear), [
          { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
        ]);
        assert.deepEqual(clientSecret(forClient.mcpServers.gmail), {
          value: "",
          sensitive: true,
          valueRedacted: true,
        });
        yield* serverSettings.updateSettings({
          mcpServers: { linear: forClient.mcpServers.linear!, gmail: forClient.mcpServers.gmail! },
        });
        const saved = yield* serverSettings.getSettings;
        assert.equal(headers(saved.mcpServers.linear)[0]?.value, "Bearer hand-edited");
        assert.equal(clientSecret(saved.mcpServers.gmail)?.value, "hand-edited-secret");
        const savedFile = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.notInclude(savedFile, "Bearer hand-edited");
        assert.notInclude(savedFile, "hand-edited-secret");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("shows a hand-renamed MCP server's secret as missing in settings.json", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      // Its secret was stored under the old name, `tracker`.
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          mcpServers: {
            "tracker-2": {
              transport: {
                type: "stdio",
                command: "tracker-mcp",
                env: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
              },
            },
          },
        }),
      );

      yield* serverSettings.getSettings;

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.deepEqual(persisted.mcpServers["tracker-2"].transport.env, [
        { name: "TOKEN", value: "", sensitive: true },
      ]);
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("drops a replaced MCP server's secret when the renamed one has none stored", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const server = (variable: {
        name: string;
        value: string;
        sensitive: boolean;
        valueRedacted?: boolean;
        storedAs?: { server: string; variable: string };
      }) => ({
        enabled: true,
        transport: { type: "stdio" as const, command: "npx", args: [], env: [variable] },
      });
      yield* serverSettings.updateSettings({
        mcpServers: {
          db: server({ name: "TOKEN", value: "db-token", sensitive: true }),
          staging: server({ name: "TOKEN", value: "staging-token", sensitive: true }),
        },
      });
      const encode = (value: string) => Buffer.from(value).toString("base64url");
      yield* secrets.remove(`mcp-env-${encode("staging")}-env-${encode("TOKEN")}`);

      // staging is renamed to db, replacing it.
      const saved = yield* serverSettings.updateSettings({
        mcpServers: {
          staging: null,
          db: server({
            name: "TOKEN",
            value: "",
            sensitive: true,
            valueRedacted: true,
            storedAs: { server: "staging", variable: "TOKEN" },
          }),
        },
      });

      const db = saved.mcpServers.db?.transport;
      assert.equal(db?.type === "stdio" ? db.env[0]?.value : undefined, "");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );
  it.effect("keeps a typed MCP value when the secret store can't take it", () => {
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(
        Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: () => Effect.succeedNone,
            set: (name) =>
              Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: name,
                  cause: "unavailable",
                }),
              ),
            create: () => Effect.void,
            getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
            remove: () => Effect.void,
          }),
        ),
      ),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "cox-server-settings-mcp-typed-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      // A new token typed over a stored one, keeping its redacted marker.
      const env = [{ name: "TOKEN", value: "typed-token", sensitive: true, valueRedacted: true }];
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          mcpServers: { tracker: { transport: { type: "stdio", command: "tracker-mcp", env } } },
        }),
      );

      const tracker = (yield* serverSettings.getSettings).mcpServers.tracker?.transport;

      assert.equal(tracker?.type === "stdio" ? tracker.env[0]?.value : undefined, "typed-token");
      assert.include(yield* fileSystem.readFileString(serverConfig.settingsPath), "typed-token");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("a project's stored startup choice overrides the startup list and stays on disk", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const projectId = ProjectId.make("project-startup");
      const files = {
        enabled: true,
        transport: { type: "stdio" as const, command: "files-mcp", args: [], env: [] },
      };
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          eagerMcpServers: ["files"],
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { files: { ...files, eager: false } } },
          },
        }),
      );
      const settings = yield* service.getSettings;
      assert.isFalse(mcpServerStartsEagerly(settings, projectId, "files"));

      // A client changing another project setting sends back the whole entry as it reads it.
      yield* service.updateSettings({
        projectSettingsOverrides: {
          [projectId]: {
            ...settings.projectSettingsOverrides[projectId],
            defaultAutoPull: true,
          },
        },
      });
      yield* service.updateProjectMcpServer(projectId, "files", { ...files, enabled: false });
      const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
      assert.deepInclude(stored.projectSettingsOverrides[projectId].mcpServers.files, {
        enabled: false,
        eager: false,
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "skips invalid provider instance keys on load and preserves their raw entries across migrations and saves",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const longId = "claude_exadev_previous_45791_9344bace_e469_46fe_83aa_c88ed88d4a8d";
        const badPrefId = "bad.pref.key";
        const badGenId = "bad.generator.key";
        const projectId = ProjectId.make("project-skipped-provider");
        const rawLongInstance = {
          driver: "claudeAgent",
          displayName: "Long Claude",
          config: { customFlag: 1 },
        };
        const rawLongProjectOverride = { enabled: false };
        const rawBadPref = { hiddenModels: ["m2"], modelOrder: [] };
        const rawBadGen = {
          kind: "openaiCompatible",
          displayName: "Bad",
          baseUrl: "https://example.com/v1",
          apiKey: "",
          models: [],
        };
        type RawSettingsJson = {
          defaultAutoPull?: boolean;
          providerInstances?: Record<string, unknown>;
          providerModelPreferences?: Record<string, unknown>;
          textGenerators?: Record<string, unknown>;
          projectSettingsOverrides?: Record<
            string,
            { providerInstances?: Record<string, unknown> }
          >;
        };

        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify(
            {
              compactIdleThreads: "beforeCacheExpires",
              projectAutoPullOverrides: { [projectId]: true },
              cloudSpeechCredentials: { openai: "sk-inline-secret-test" },
              providers: {},
              providerInstances: {
                claude_work: { driver: "claudeAgent", displayName: "Work Claude" },
                [longId]: rawLongInstance,
              },
              providerModelPreferences: {
                claude_work: { hiddenModels: ["m1"], modelOrder: [] },
                [badPrefId]: rawBadPref,
              },
              textGenerators: {
                [badGenId]: rawBadGen,
              },
              projectSettingsOverrides: {
                [projectId]: {
                  providerInstances: {
                    claude_work: { enabled: true },
                    [longId]: rawLongProjectOverride,
                  },
                },
              },
            },
            null,
            2,
          ),
        );

        const loaded = yield* service.getSettings;
        assert.equal(loaded.idleCompaction, "beforeCacheExpires");
        assert.equal(
          loaded.providerInstances[ProviderInstanceId.make("claude_work")]?.displayName,
          "Work Claude",
        );
        assert.deepEqual(
          loaded.providerModelPreferences?.[ProviderInstanceId.make("claude_work")],
          {
            hiddenModels: ["m1"],
            modelOrder: [],
          },
        );
        assert.isTrue(loaded.projectSettingsFolded);
        assert.isTrue(loaded.projectSettingsOverrides[projectId]?.defaultAutoPull);

        const afterMigration = JSON.parse(
          yield* fs.readFileString(config.settingsPath),
        ) as RawSettingsJson;
        assert.deepEqual(afterMigration.providerInstances?.[longId], rawLongInstance);
        assert.deepEqual(afterMigration.providerModelPreferences?.[badPrefId], rawBadPref);
        assert.deepEqual(afterMigration.textGenerators?.[badGenId], rawBadGen);
        assert.deepEqual(
          afterMigration.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
          rawLongProjectOverride,
        );

        yield* service.updateSettings({ defaultAutoPull: true });
        const afterSave = JSON.parse(
          yield* fs.readFileString(config.settingsPath),
        ) as RawSettingsJson;
        assert.isTrue(afterSave.defaultAutoPull);
        assert.deepEqual(afterSave.providerInstances?.[longId], rawLongInstance);
        assert.deepEqual(afterSave.providerModelPreferences?.[badPrefId], rawBadPref);
        assert.deepEqual(afterSave.textGenerators?.[badGenId], rawBadGen);
        assert.deepEqual(
          afterSave.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
          rawLongProjectOverride,
        );

        const report = yield* ServerSettingsModule.readServerSettingsFileReport;
        assert.isTrue(Option.isSome(report));
        if (Option.isSome(report)) {
          assert.equal(report.value._tag, "SkippedProviderInstances");
          if (report.value._tag === "SkippedProviderInstances") {
            assert.deepEqual(report.value.skippedProviderInstanceIds, [
              longId,
              badPrefId,
              badGenId,
            ]);
          }
        }

        delete afterSave.providerInstances?.[longId];
        delete afterSave.providerModelPreferences?.[badPrefId];
        delete afterSave.textGenerators?.[badGenId];
        delete afterSave.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId];
        yield* fs.writeFileString(config.settingsPath, JSON.stringify(afterSave, null, 2));

        yield* service.updateSettings({ defaultAutoPull: false });
        const afterManualRepair = JSON.parse(
          yield* fs.readFileString(config.settingsPath),
        ) as RawSettingsJson;
        assert.isUndefined(afterManualRepair.providerInstances?.[longId]);
        assert.isUndefined(afterManualRepair.providerModelPreferences?.[badPrefId]);
        assert.isUndefined(afterManualRepair.textGenerators?.[badGenId]);
        assert.isUndefined(
          afterManualRepair.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
        );
      }).pipe(Effect.provide(layerServerSettings())),
  );
});
