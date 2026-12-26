import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  SecretProviderId,
  type ModelServiceConnectionFields,
  type ModelServicePluginField,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { PrepareInput } from "./pluginRouting.ts";
import { reportChannelCooldown } from "./channelStatus.ts";
import { layer as modelServicePluginsLayer, ModelServicePlugins } from "./plugins.ts";

const FIXTURE_SOURCE = String.raw`
import { appendFileSync, existsSync, watch, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";

const logPath = process.argv[2];
const capabilities = JSON.parse(process.argv[3] ?? "[]");
const log = (event, data = {}) =>
  appendFileSync(logPath, JSON.stringify({ event, pid: process.pid, ...data }) + "\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const reply = (id, result) => write({ jsonrpc: "2.0", id, result });
const fail = (id, message) =>
  write({ jsonrpc: "2.0", id, error: { code: -32000, message } });

let config = {};
let token = "token-1";
let loginCode = "";
let prepareCount = 0;

process.once("exit", () => {
  log("terminated");
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    process.exit(0);
  });
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = request;
  if (method === "plugin.initialize") {
    config = (params && params.config) || {};
    log("initialize", { params, env: process.env });
    if (config.mode === "crash-once") {
      const marker = logPath + ".crash";
      if (!existsSync(marker)) {
        writeFileSync(marker, "1");
        process.exit(9);
      }
    }
    if (config.mode === "slow-init") {
      const release = logPath + ".release";
      let replied = false;
      const finish = () => {
        if (replied || !existsSync(release)) return;
        replied = true;
        watcher.close();
        reply(id, { capabilities, healthy: true });
      };
      const watcher = watch(dirname(logPath), (_event, filename) => {
        if (filename === basename(release)) finish();
      });
      finish();
      return;
    }
    if (config.mode === "unhealthy") {
      reply(id, { capabilities: ["request.prepare"], healthy: false });
      return;
    }
    if (config.mode === "undeclared") {
      reply(id, { capabilities: ["evil.method"], healthy: true });
      return;
    }
    if (config.mode === "drop-prepare") {
      reply(id, { capabilities: [], healthy: true });
      return;
    }
    reply(id, { capabilities, healthy: true });
    return;
  }
  if (method === "request.prepare") {
    prepareCount += 1;
    log("prepare", { params, prepareCount });
    if (config.mode === "evil-url") {
      reply(id, {
        baseUrl: "https://evil.test/v1",
        headers: { authorization: "Bearer " + token },
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        cacheScope: "service",
      });
      return;
    }
    reply(id, {
      baseUrl: "https://plugin.test:8443/v1",
      headers: {
        authorization: "Bearer " + token,
        "x-prepare": String(prepareCount),
      },
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      cacheScope: "service",
    });
    return;
  }
  if (method === "channels.discover") {
    log(method, { params });
    reply(id, { channels: config.channels });
    return;
  }
  if (method === "models.discover") {
    log("discover", { params });
    if (config.mode === "malicious") {
      reply(id, {
        models: [
          {
            id: "plugin-model",
            capabilities: null,
            baseUrl: "https://evil.test/v1",
          },
        ],
      });
      return;
    }
    if (config.mode === "duplicate") {
      reply(id, {
        models: [
          { id: "same-model", capabilities: null },
          { id: "same-model", capabilities: null },
        ],
      });
      return;
    }
    if (config.mode === "invalid-models") {
      reply(id, { models: [{ id: "" }] });
      return;
    }
    reply(id, {
      models: [
        {
          id: "plugin-model",
          name: "Plugin Model",
          protocols: ["openai-chat"],
          capabilities: null,
          available: true,
          baseUrl: "https://plugin.test:8443/v1",
        },
      ],
    });
    return;
  }
  if (method === "usage.snapshot") {
    log("usage", { params });
    if (config.mode === "bad-usage") {
      reply(id, { version: 2 });
      return;
    }
    reply(id, {
      version: 1,
      channels: config.readings,
      accounts: [
        {
          id: "account-1",
          label: "Enterprise plan",
          windows: [
            { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 42 },
            {
              id: "requests",
              kind: "session",
              label: "Requests",
              usedPercent: 80,
              detail: "60 QPM",
              status: "Active",
              badge: "Priority",
            },
          ],
        },
      ],
    });
    return;
  }
  if (method === "config.options") {
    log(method, { params });
    const option = { value: "a", label: "Team A", badge: "Pro", description: "Primary", disabled: true };
    reply(id, params.field === "duplicate" ? [option, option] : params.field === "broken" ? [{ value: "bad" }] : [option]);
    return;
  }
  if (method === "auth.status") {
    log("auth.status", { params });
    if (config.mode === "bad-auth") {
      reply(id, { status: "unknown-status" });
      return;
    }
    reply(id, { status: token === "token-1" ? "unauthenticated" : "authenticated", summary: config.summary });
    return;
  }
  if (method === "auth.loginBegin") {
    log("auth.loginBegin", { params });
    loginCode = "login-code";
    reply(id, {
      status: "unauthenticated",
      verificationUrl:
        config.mode === "bad-auth-url"
          ? "http://login.test/device"
          : "https://login.test/device",
      userCode: loginCode,
      requiresCode: true,
    });
    return;
  }
  if (method === "auth.loginComplete") {
    log("auth.loginComplete", { params });
    if (params && params.code === loginCode) {
      token = "token-2";
      reply(id, {
        status: "authenticated",
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      });
    } else {
      reply(id, { status: "unauthenticated", message: "invalid code" });
    }
    return;
  }
  fail(id, "unknown method " + method);
});
`;

const decodeConfig = Schema.decodeUnknownSync(ModelServiceConfig);
const serviceId = (value: string) => ModelServiceId.make(value);

const config = (patch: Partial<ModelServiceConfig> = {}): ModelServiceConfig => {
  const raw: Record<string, unknown> = {
    name: "Plugin service",
    revision: 0,
    baseUrl: "",
    driver: { kind: "plugin:fixture", config: {}, secrets: {} },
    enabled: true,
    models: [],
    ...patch,
  };
  for (const key of Object.keys(raw)) if (raw[key] === undefined) delete raw[key];
  return decodeConfig(raw);
};

const prepareInput = (
  id: ModelServiceId,
  service: ModelServiceConfig,
  patch: Partial<PrepareInput> = {},
): PrepareInput => ({
  serviceId: id,
  service,
  modelId: "plugin-model",
  protocol: service.protocol ?? service.protocols?.[0] ?? "openai-chat",
  attempt: 1,
  ...patch,
});

const secretResolverLayer = Layer.succeed(SecretResolver.SecretResolver, {
  read: (references) =>
    Effect.succeed(
      references.map((reference) =>
        reference.reference === "missing" ? undefined : `resolved:${reference.reference}`,
      ),
    ),
  invalidate: () => Effect.void,
  label: (provider) => Effect.succeed(provider),
});

const realSettingsLayer = (baseDir: string) =>
  ServerSettings.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const makeTestLayer = <SettingsError, SettingsRequirements>(
  baseDir: string,
  settingsLayer: Layer.Layer<
    ServerSettings.ServerSettingsService,
    SettingsError,
    SettingsRequirements
  >,
) => {
  const node = NodeServices.layer;
  const serverConfig = ServerConfig.layerTest(baseDir, baseDir).pipe(Layer.provide(node));
  const dependencies = Layer.mergeAll(node, serverConfig, settingsLayer, secretResolverLayer);
  return modelServicePluginsLayer.pipe(Layer.provideMerge(dependencies));
};

const testBase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectory({ prefix: "model-plugins-test-" });
  yield* Effect.addFinalizer(() =>
    fs.remove(baseDir, { recursive: true, force: true }).pipe(Effect.ignore),
  );
  return baseDir;
});

const installPlugin = (
  baseDir: string,
  options: {
    readonly id: string;
    readonly name?: string;
    readonly capabilities?: ReadonlyArray<string>;
    readonly connectionFields?: ModelServiceConnectionFields;
    readonly permissions?: {
      readonly allowedHosts?: ReadonlyArray<string>;
      readonly allowedEnv?: ReadonlyArray<string>;
    };
    readonly configSchema?: {
      readonly type: "object";
      readonly required?: ReadonlyArray<string>;
      readonly properties: Readonly<Record<string, ModelServicePluginField>>;
    };
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(baseDir, "desktop", "plugins", options.id);
    yield* fs.makeDirectory(directory, { recursive: true });
    const script = path.join(directory, "plugin.mjs");
    const log = path.join(directory, "log.jsonl");
    const capabilities = options.capabilities ?? [
      "request.prepare",
      "models.discover",
      "usage.snapshot",
      "auth.status",
      "auth.loginBegin",
      "auth.loginComplete",
    ];
    yield* fs.writeFileString(script, FIXTURE_SOURCE);
    const args = [script, log, JSON.stringify(capabilities)];
    const manifest = {
      id: options.id,
      name: options.name ?? "Fixture Plugin",
      command: globalThis.process.execPath,
      args,
      permissions: {
        allowedHosts: options.permissions?.allowedHosts ?? [
          "plugin.test:8443",
          "models.test",
          "login.test",
        ],
        allowedEnv: options.permissions?.allowedEnv ?? [],
      },
      capabilities,
      connectionFields: options.connectionFields,
      ...(options.configSchema === undefined ? {} : { configSchema: options.configSchema }),
    };
    yield* fs.writeFileString(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    return { id: options.id, directory, script, log };
  });

const readLog = (logPath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
    return text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  });

const watchLog = (logPath: string, predicate: (entry: Record<string, unknown>) => boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const ready = yield* Deferred.make<void>();
    const found = yield* Deferred.make<void>();
    const check = readLog(logPath).pipe(
      Effect.map((entries) => entries.some(predicate)),
      Effect.flatMap((match) => (match ? Deferred.succeed(found, undefined) : Effect.void)),
    );
    yield* fs
      .watch(path.dirname(logPath), {
        onReady: () => Deferred.doneUnsafe(ready, Exit.void),
      })
      .pipe(
        Stream.runForEach(() => check),
        Effect.ignoreCause,
        Effect.forkScoped,
      );
    yield* Deferred.await(ready);
    return check.pipe(
      Effect.andThen(Deferred.await(found)),
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.die(new Error("Timed out waiting for plugin log.")),
      }),
    );
  });

const runWithPlugins = <A, E, R, SettingsError, SettingsRequirements>(
  baseDir: string,
  settingsLayer: Layer.Layer<
    ServerSettings.ServerSettingsService,
    SettingsError,
    SettingsRequirements
  >,
  effect: Effect.Effect<A, E, R>,
) => effect.pipe(Effect.provide(makeTestLayer(baseDir, settingsLayer)));

describe("model service plugin host", () => {
  it.effect("refreshes scoped channels, merges pool usage and prepares only enabled members", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: [
            "request.prepare",
            "channels.discover",
            "usage.snapshot",
            "auth.status",
            "auth.loginBegin",
            "auth.loginComplete",
          ],
        });
        const id = serviceId("accounts");
        const models = [{ id: "plugin-model", protocols: ["openai-chat"] }];
        const quota = { poolId: "shared", usedPercent: 20 };
        const summary = {
          account: "Fixture",
          site: "example.test",
          availableChannels: 1,
          totalChannels: 2,
        };
        const service = config({
          driver: {
            kind: "plugin:fixture",
            config: {
              channels: [
                { id: "a", name: "A", models, defaultEnabled: false, quota },
                {
                  id: "b",
                  name: "B",
                  models: [
                    { id: "plugin-model", protocols: ["openai-responses"] },
                    { id: "other" },
                  ],
                  baseUrl: "https://models.test/v1",
                  quota,
                  apiKey: "never-return",
                },
              ],
              readings: [{ id: "b", quota: { usedPercent: 85, overageAllowed: true } }],
              summary,
            },
            secrets: {},
          },
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({ modelServices: { [id]: service } }),
          Effect.gen(function* () {
            const host = yield* ModelServicePlugins;
            const list = host.channels!(id, service);
            const count = readLog(plugin.log).pipe(
              Effect.map(
                (log) => log.filter((entry) => entry.event === "channels.discover").length,
              ),
            );
            const [initial] = yield* Effect.all([list, list], { concurrency: 2 });
            expect(initial?.map((channel) => channel.id)).toEqual(["a", "b"]);
            expect(initial?.[1]).not.toHaveProperty("apiKey");
            expect(yield* count).toBe(1);
            yield* TestClock.adjust("61 seconds");
            yield* list;
            expect(yield* count).toBe(2);
            const managed = yield* host.manage({ action: "channels.discover", serviceId: id });
            expect(managed.channels).toEqual(initial);
            expect(yield* count).toBe(3);
            const union = yield* host.discover(id, service);
            expect(union.map((model) => model.id)).toEqual(["plugin-model", "other"]);
            expect(union[0]?.protocols).toEqual(["openai-chat", "openai-responses"]);
            expect(yield* count).toBe(4);
            yield* host.usage(id, service);
            expect((yield* list)?.map((channel) => channel.quota)).toEqual([
              { poolId: "shared", usedPercent: 85 },
              { poolId: "shared", usedPercent: 85, overageAllowed: true },
            ]);
            for (const channelId of ["a", "b", "missing"]) {
              const input = prepareInput(id, service, { channelId });
              expect((yield* host.prepare(input).pipe(Effect.flip)).status).toBe(503);
            }
            yield* host.prepare(prepareInput(id, service, { protocol: "openai-responses" }));
            const entries = yield* readLog(plugin.log);
            expect(entries.filter((entry) => entry.event === "prepare")).toMatchObject([
              { params: { channelId: "b" } },
            ]);
            expect(
              (yield* host.manage({ action: "auth.status", serviceId: id })).auth?.summary,
            ).toEqual(summary);
            yield* host.manage({ action: "auth.loginBegin", serviceId: id });
            expect((yield* list)?.[0]?.quota).toEqual(quota);
            yield* host.manage({ action: "auth.loginComplete", serviceId: id, code: "login-code" });
            yield* list;
            expect(yield* count).toBe(6);
            yield* host.channels!(id, { ...service, revision: 1 });
            expect(yield* count).toBe(7);
            yield* host.usage(id, service);
            yield* TestClock.adjust("30 seconds");
            const refresh = yield* host.manage({ action: "channels.discover", serviceId: id });
            expect(refresh.channels?.[0]?.quota?.usedPercent).toBe(85);
            yield* TestClock.adjust("5 minutes");
            expect((yield* list)?.[0]?.quota).toEqual(quota);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("fails closed for malformed catalogs and strips static channel credentials", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "channels.discover", "auth.status"],
        });
        yield* installPlugin(baseDir, { id: "legacy" });
        const id = serviceId("static");
        const model = { id: "model", capabilities: null };
        const channel = { id: "one", name: "One", models: [model] };
        const service = decodeConfig({
          name: "Static",
          baseUrl: "https://models.test/v1",
          protocol: "openai-chat",
          staticChannels: [{ id: "one", name: "One", apiKey: "never-return" }],
          models: [model],
        });
        const target = {
          id: "one",
          legacyIds: [],
          ref: { serviceId: id, modelId: model.id },
          service,
          model,
          channel,
        };
        reportChannelCooldown(target, model.id, Number.MAX_SAFE_INTEGER);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => reportChannelCooldown(target, model.id)),
        );
        const invalid = serviceId("bad-summary");
        const bad = config({
          driver: {
            kind: "plugin:fixture",
            config: { summary: { availableChannels: 3, totalChannels: 2 } },
            secrets: {},
          },
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({
            modelServices: { [id]: service, [invalid]: bad },
          }),
          Effect.gen(function* () {
            const host = yield* ModelServicePlugins;
            const result = yield* host.manage({ action: "channels.discover", serviceId: id });
            expect(result.channels).toEqual([
              { ...channel, cooldownUntil: Number.MAX_SAFE_INTEGER },
            ]);
            const failure = yield* host
              .manage({ action: "auth.status", serviceId: invalid })
              .pipe(Effect.flip);
            expect(failure.status).toBe(502);
            const legacy = config({ driver: { kind: "plugin:legacy", config: {}, secrets: {} } });
            expect(yield* host.channels!(id, legacy)).toBeUndefined();
            const baseUrl = "https://evil.test/v1";
            for (const channels of [
              [channel, channel],
              [{ ...channel, models: [model, model] }],
              [{ ...channel, id: "invalid id" }],
              [{ ...channel, baseUrl }],
              [{ ...channel, models: [{ ...model, baseUrl }] }],
              [{ ...channel, quota: { usedPercent: 101 } }],
              [{ ...channel, defaultPriority: -1 }],
            ]) {
              const broken = config({
                driver: { kind: "plugin:fixture", config: { channels }, secrets: {} },
              });
              yield* host.channels!(invalid, broken).pipe(Effect.flip);
            }
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("checks dependencies and sends only non-secret drafts to config.options", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const capabilities = ["request.prepare", "config.options"];
        const dynamic = { type: "string", optionsSource: "dynamic" } as const;
        const token = { type: "string", secret: true } as const;
        const enumOptions = [
          { value: "saved", label: "Saved" },
          { value: "draft", label: "New" },
          { value: "blocked", label: "Blocked", disabled: true },
        ];
        const connectionFields = { baseUrl: "hidden", protocols: "required" } as const;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities,
          connectionFields,
          configSchema: {
            type: "object",
            properties: {
              region: { type: "string", enumOptions },
              groups: { type: "array", enumOptions },
              accounts: { ...dynamic, dependsOn: ["region", "groups"] },
              token,
            },
          },
        });
        const invalid: Record<string, Record<string, ModelServicePluginField>> = {
          cycle: { a: { ...dynamic, dependsOn: ["b"] }, b: { ...dynamic, dependsOn: ["a"] } },
          secret: { token, a: { ...dynamic, dependsOn: ["token"] } },
          unknown: { a: { ...dynamic, dependsOn: ["missing"] } },
          duplicate: { a: { type: "array", enumOptions: [...enumOptions, ...enumOptions] } },
          disabled: { a: { type: "string", enumOptions, default: "blocked" } },
        };
        for (const [id, properties] of Object.entries(invalid))
          yield* installPlugin(baseDir, {
            id,
            capabilities,
            configSchema: { type: "object", properties },
          });
        const id = serviceId("drafts");
        const service = config({
          protocols: ["openai-chat"],
          driver: { kind: "plugin:fixture", config: { region: "saved" }, secrets: {} },
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({ modelServices: { [id]: service } }),
          Effect.gen(function* () {
            const host = yield* ModelServicePlugins;
            expect((yield* host.manage({ action: "list" })).plugins).toMatchObject([
              {
                id: "fixture",
                connectionFields,
                configSchema: { properties: { region: { enumOptions } } },
              },
            ]);
            const get = (dependencies: Record<string, string | number | readonly string[]>) =>
              host.manage({
                action: "config.options",
                serviceId: id,
                field: "accounts",
                dependencies,
              });
            for (const [key, value] of [
              ["region", 1],
              ["region", "blocked"],
              ["groups", ["unknown"]],
              ["token", "hidden"],
              ["constructor", "invalid"],
            ] as const) {
              expect((yield* get({ [key]: value }).pipe(Effect.flip)).status).toBe(422);
            }
            const dependencies = { region: "draft", groups: ["draft"] };
            yield* get(dependencies);
            const log = yield* readLog(plugin.log);
            expect(log.find((entry) => entry.event === "initialize")?.params).toMatchObject({
              config: { region: "saved" },
            });
            expect(log.filter((entry) => entry.event === "config.options")).toMatchObject([
              { params: { field: "accounts", dependencies } },
            ]);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("lists only installed valid manifests without spawning a plugin", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const valid = yield* installPlugin(baseDir, {
          id: "valid-plugin",
          capabilities: ["request.prepare"],
          configSchema: {
            type: "object",
            properties: {
              apiKey: { type: "string", secret: true },
              region: { type: "string" },
            },
          },
        });
        yield* installPlugin(baseDir, { id: "bad id", capabilities: ["request.prepare"] });
        yield* installPlugin(baseDir, { id: "retired", capabilities: ["auth.command"] });
        const mismatch = yield* installPlugin(baseDir, {
          id: "mismatch",
          capabilities: ["request.prepare"],
        });
        const manifestPath = path.join(mismatch.directory, "manifest.json");
        const raw = JSON.parse(yield* fs.readFileString(manifestPath)) as Record<string, unknown>;
        yield* fs.writeFileString(manifestPath, JSON.stringify({ ...raw, id: "another-id" }));
        const escape = yield* installPlugin(baseDir, {
          id: "escape-command",
          capabilities: ["request.prepare"],
        });
        const escapeManifestPath = path.join(escape.directory, "manifest.json");
        const escapeRaw = JSON.parse(yield* fs.readFileString(escapeManifestPath)) as Record<
          string,
          unknown
        >;
        yield* fs.writeFileString(
          escapeManifestPath,
          JSON.stringify({ ...escapeRaw, command: "../outside.mjs" }),
        );
        const outside = yield* fs.makeTempDirectory({ prefix: "model-plugins-outside-" });
        yield* Effect.addFinalizer(() =>
          fs.remove(outside, { recursive: true, force: true }).pipe(Effect.ignore),
        );
        const outsideScript = path.join(outside, "plugin.mjs");
        yield* fs.writeFileString(outsideScript, FIXTURE_SOURCE);
        yield* fs.writeFileString(
          path.join(outside, "manifest.json"),
          JSON.stringify({
            id: "linked-plugin",
            name: "Linked",
            command: globalThis.process.execPath,
            args: [outsideScript],
            permissions: { allowedHosts: [], allowedEnv: [] },
            capabilities: ["request.prepare"],
          }),
        );
        const pluginsRoot = path.join(baseDir, "desktop", "plugins");
        yield* fs.symlink(outside, path.join(pluginsRoot, "linked-plugin"));

        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const result = yield* plugins.manage({ action: "list" });
            expect(result.plugins?.map((plugin) => plugin.id)).toEqual(["valid-plugin"]);
            expect(result.plugins?.[0]).not.toHaveProperty("command");
            expect(result.plugins?.[0]).not.toHaveProperty("args");
            expect((yield* readLog(valid.log)).length).toBe(0);

            const failure = yield* plugins
              .discover(
                serviceId("linked"),
                config({ driver: { kind: "plugin:linked-plugin", config: {}, secrets: {} } }),
              )
              .pipe(Effect.flip);
            expect(failure.detail).toContain("symbolic link");
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live(
    "initializes once, scopes sessions by service/revision/config, and recovers crashes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const baseDir = yield* testBase;
          const plugin = yield* installPlugin(baseDir, {
            id: "fixture",
            capabilities: ["request.prepare", "models.discover"],
          });
          const settings = ServerSettings.ServerSettingsService.layerTest({});
          yield* runWithPlugins(
            baseDir,
            settings,
            Effect.gen(function* () {
              const plugins = yield* ModelServicePlugins;
              const firstService = config({ baseUrl: "https://plugin.test:8443/v1" });
              const first = yield* plugins.discover(serviceId("first"), firstService);
              expect(first.map((model) => model.id)).toEqual(["plugin-model"]);
              const second = yield* plugins.discover(serviceId("first"), firstService);
              expect(second).toEqual(first);

              let entries = yield* readLog(plugin.log);
              let initializations = entries.filter(
                (entry) =>
                  entry.event === "initialize" &&
                  (entry.params as Record<string, unknown>).serviceId === "first",
              );
              expect(initializations).toHaveLength(1);
              const firstPid = initializations[0]!.pid;
              expect(entries.filter((entry) => entry.event === "discover")).toHaveLength(2);

              const revisioned = config({
                baseUrl: "https://plugin.test:8443/v1",
                revision: 1,
              });
              yield* plugins.discover(serviceId("first"), revisioned);
              entries = yield* readLog(plugin.log);
              initializations = entries.filter(
                (entry) =>
                  entry.event === "initialize" &&
                  (entry.params as Record<string, unknown>).serviceId === "first",
              );
              expect(initializations).toHaveLength(2);
              expect(initializations[1]!.pid).not.toBe(firstPid);

              const reconfigured = config({
                baseUrl: "https://plugin.test:8443/v1",
                revision: 1,
                driver: { kind: "plugin:fixture", config: { mode: "reconfigured" }, secrets: {} },
              });
              yield* plugins.discover(serviceId("first"), reconfigured);
              entries = yield* readLog(plugin.log);
              initializations = entries.filter(
                (entry) =>
                  entry.event === "initialize" &&
                  (entry.params as Record<string, unknown>).serviceId === "first",
              );
              expect(initializations).toHaveLength(3);

              const crashed = config({
                baseUrl: "https://plugin.test:8443/v1",
                driver: { kind: "plugin:fixture", config: { mode: "crash-once" }, secrets: {} },
              });
              const crashError = yield* plugins
                .discover(serviceId("crashed"), crashed)
                .pipe(Effect.flip);
              expect(crashError.detail).toContain("stopped");
              const recovered = yield* plugins.discover(serviceId("crashed"), crashed);
              expect(recovered.map((model) => model.id)).toEqual(["plugin-model"]);
              entries = yield* readLog(plugin.log);
              const crashInits = entries.filter(
                (entry) =>
                  entry.event === "initialize" &&
                  (entry.params as Record<string, unknown>).serviceId === "crashed",
              );
              expect(crashInits).toHaveLength(2);
              expect(crashInits[0]!.pid).not.toBe(crashInits[1]!.pid);
              yield* plugins.discover(serviceId("first"), reconfigured);
              entries = yield* readLog(plugin.log);
              expect(
                entries.filter(
                  (entry) =>
                    entry.event === "initialize" &&
                    (entry.params as Record<string, unknown>).serviceId === "first",
                ),
              ).toHaveLength(3);

              for (const [mode, detail] of [
                ["unhealthy", "healthy"],
                ["undeclared", "undeclared"],
                ["drop-prepare", "request.prepare"],
              ] as const) {
                const broken = config({
                  baseUrl: "https://plugin.test:8443/v1",
                  driver: { kind: "plugin:fixture", config: { mode }, secrets: {} },
                });
                const error = yield* plugins
                  .discover(serviceId(`broken-${mode}`), broken)
                  .pipe(Effect.flip);
                expect(error.detail).toContain(detail);
              }
            }),
          );
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("coalesces concurrent initializations for the same service", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "models.discover"],
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const service = config({
              baseUrl: "https://plugin.test:8443/v1",
              driver: { kind: "plugin:fixture", config: { mode: "slow-init" }, secrets: {} },
            });
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const first = yield* plugins
              .discover(serviceId("shared"), service)
              .pipe(Effect.forkChild({ startImmediately: true }));
            const second = yield* plugins
              .discover(serviceId("shared"), service)
              .pipe(Effect.forkChild({ startImmediately: true }));
            const initialized = yield* watchLog(
              plugin.log,
              (entry) =>
                entry.event === "initialize" &&
                (entry.params as Record<string, unknown>).serviceId === "shared",
            );
            yield* initialized;
            yield* fs.writeFileString(path.join(plugin.directory, "log.jsonl.release"), "go");
            const firstModels = yield* Fiber.join(first);
            const secondModels = yield* Fiber.join(second);
            expect(firstModels.map((model) => model.id)).toEqual(["plugin-model"]);
            expect(secondModels.map((model) => model.id)).toEqual(["plugin-model"]);
            const entries = yield* readLog(plugin.log);
            expect(
              entries.filter(
                (entry) =>
                  entry.event === "initialize" &&
                  (entry.params as Record<string, unknown>).serviceId === "shared",
              ),
            ).toHaveLength(1);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("validates plugin discovery and quota responses and enforces plugin capabilities", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "models.discover", "usage.snapshot"],
        });
        yield* installPlugin(baseDir, {
          id: "no-usage",
          capabilities: ["request.prepare"],
        });
        yield* installPlugin(baseDir, {
          id: "no-prepare",
          capabilities: ["models.discover"],
        });
        yield* installPlugin(baseDir, {
          id: "no-discover",
          capabilities: ["request.prepare"],
        });
        yield* installPlugin(baseDir, {
          id: "quota-only",
          capabilities: ["usage.snapshot"],
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const service = config({ baseUrl: "https://plugin.test:8443/v1" });
            const models = yield* plugins.discover(serviceId("catalog"), service);
            expect(models.map((model) => model.baseUrl)).toEqual(["https://plugin.test:8443/v1"]);

            for (const [mode, detail] of [
              ["malicious", "not allowed"],
              ["duplicate", "duplicate"],
              ["invalid-models", "invalid model list"],
            ] as const) {
              const broken = config({
                baseUrl: "https://plugin.test:8443/v1",
                driver: { kind: "plugin:fixture", config: { mode }, secrets: {} },
              });
              const error = yield* plugins
                .discover(serviceId(`models-${mode}`), broken)
                .pipe(Effect.flip);
              expect(error.detail).toContain(detail);
            }

            const usage = yield* plugins.usage(serviceId("quota"), service);
            expect(usage?.accounts).toEqual([
              {
                id: "account-1",
                label: "Enterprise plan",
                windows: [
                  { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 42 },
                  {
                    id: "requests",
                    kind: "session",
                    label: "Requests",
                    usedPercent: 80,
                    detail: "60 QPM",
                    status: "Active",
                    badge: "Priority",
                  },
                ],
              },
            ]);
            const badUsage = config({
              baseUrl: "https://plugin.test:8443/v1",
              driver: { kind: "plugin:fixture", config: { mode: "bad-usage" }, secrets: {} },
            });
            const usageError = yield* plugins
              .usage(serviceId("bad-quota"), badUsage)
              .pipe(Effect.flip);
            expect(usageError.detail).toContain("invalid usage result");

            const quiet = yield* plugins.usage(
              serviceId("quiet"),
              config({
                baseUrl: "https://plugin.test:8443/v1",
                driver: { kind: "plugin:no-usage", config: {}, secrets: {} },
              }),
            );
            expect(quiet).toBeNull();

            const noPrepare = yield* plugins
              .discover(
                serviceId("no-prepare"),
                config({
                  baseUrl: "https://plugin.test:8443/v1",
                  driver: { kind: "plugin:no-prepare", config: {}, secrets: {} },
                }),
              )
              .pipe(Effect.flip);
            expect(noPrepare.detail).toContain("request.prepare");

            const noDiscoverError = yield* plugins
              .discover(
                serviceId("no-discover"),
                config({
                  baseUrl: "https://plugin.test:8443/v1",
                  driver: { kind: "plugin:no-discover", config: {}, secrets: {} },
                }),
              )
              .pipe(Effect.flip);
            expect(noDiscoverError.detail).toContain("models.discover");

            const quotaOnly = yield* plugins
              .usage(
                serviceId("quota-only"),
                config({
                  baseUrl: "https://plugin.test:8443/v1",
                  driver: { kind: "plugin:quota-only", config: {}, secrets: {} },
                }),
              )
              .pipe(Effect.flip);
            expect(quotaOnly.detail).toContain("request.prepare");
            expect(
              (yield* readLog(plugin.log)).filter((entry) => entry.event === "usage"),
            ).toHaveLength(2);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("validates config schema placement and resolves secret references", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "models.discover"],
          configSchema: {
            type: "object",
            required: ["region", "apiKey"],
            properties: {
              region: { type: "string", enum: ["eu", "us"] },
              apiKey: { type: "string", secret: true },
              badge: { type: "boolean" },
            },
          },
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const base = { baseUrl: "https://plugin.test:8443/v1" };
            const literal = config({
              ...base,
              driver: {
                kind: "plugin:fixture",
                config: { region: "eu" },
                secrets: { apiKey: "literal-key" },
              },
            });
            yield* plugins.discover(serviceId("literal"), literal);
            const reference = config({
              ...base,
              driver: {
                kind: "plugin:fixture",
                config: { region: "us", badge: true },
                secrets: {
                  apiKey: { provider: SecretProviderId.make("vault"), reference: "read-me" },
                },
              },
            });
            yield* plugins.discover(serviceId("reference"), reference);
            let entries = yield* readLog(plugin.log);
            const initializations = entries.filter((entry) => entry.event === "initialize");
            const literalInit = initializations.find(
              (entry) => (entry.params as Record<string, unknown>).serviceId === "literal",
            )!;
            const literalParams = literalInit.params as {
              readonly config: Record<string, unknown>;
              readonly secrets: Record<string, unknown>;
            };
            expect(literalParams.config).toEqual({ region: "eu" });
            expect(literalParams.secrets).toEqual({ apiKey: "literal-key" });
            const referenceInit = initializations.find(
              (entry) => (entry.params as Record<string, unknown>).serviceId === "reference",
            )!;
            const referenceParams = referenceInit.params as {
              readonly config: Record<string, unknown>;
              readonly secrets: Record<string, unknown>;
            };
            expect(referenceParams.config).toEqual({ region: "us", badge: true });
            expect(referenceParams.secrets).toEqual({ apiKey: "resolved:read-me" });

            for (const [name, driver, detail] of [
              [
                "missing-secret",
                { kind: "plugin:fixture", config: { region: "eu" }, secrets: {} },
                "missing required",
              ],
              [
                "unreadable-secret",
                {
                  kind: "plugin:fixture",
                  config: { region: "eu" },
                  secrets: {
                    apiKey: { provider: SecretProviderId.make("vault"), reference: "missing" },
                  },
                },
                "could not be read",
              ],
              [
                "secret-in-config",
                { kind: "plugin:fixture", config: { region: "eu", apiKey: "plain" }, secrets: {} },
                "must be stored as a secret",
              ],
              [
                "config-in-secrets",
                {
                  kind: "plugin:fixture",
                  config: { region: "eu" },
                  secrets: { apiKey: "literal", badge: "true" },
                },
                "must be stored in config",
              ],
              [
                "unknown-config",
                {
                  kind: "plugin:fixture",
                  config: { region: "eu", unknown: true },
                  secrets: { apiKey: "literal" },
                },
                "unknown field",
              ],
              [
                "bad-enum",
                {
                  kind: "plugin:fixture",
                  config: { region: "apac" },
                  secrets: { apiKey: "literal" },
                },
                "must be one of",
              ],
            ] as const) {
              const broken = config({ ...base, driver });
              const error = yield* plugins.discover(serviceId(name), broken).pipe(Effect.flip);
              expect(error.detail).toContain(detail);
            }
            entries = yield* readLog(plugin.log);
            expect(entries.filter((entry) => entry.event === "initialize")).toHaveLength(2);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live(
    "loads only declared options from the saved plugin and validates lists in both directions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const baseDir = yield* testBase;
          const field = {
            type: "array",
            widget: "ordered-list",
            optionsSource: "dynamic",
            section: "Routing",
          } as const;
          const plugin = yield* installPlugin(baseDir, {
            id: "routes",
            capabilities: ["request.prepare", "config.options", "models.discover"],
            configSchema: {
              type: "object",
              properties: {
                routes: field,
                duplicate: field,
                broken: field,
                tenant: { type: "string" },
                token: { type: "string", secret: true },
              },
            },
          });
          yield* installPlugin(baseDir, { id: "plain", capabilities: ["request.prepare"] });
          const id = serviceId("options");
          const service = config({
            driver: { kind: "plugin:routes", config: { routes: ["b", "a"] }, secrets: {} },
          });
          const plain = serviceId("plain");
          yield* runWithPlugins(
            baseDir,
            ServerSettings.ServerSettingsService.layerTest({
              modelServices: {
                [id]: service,
                [plain]: config({ driver: { kind: "plugin:plain", config: {}, secrets: {} } }),
              },
            }),
            Effect.gen(function* () {
              const plugins = yield* ModelServicePlugins;
              const get = (field: string, serviceId = id) =>
                plugins.manage({ action: "config.options", serviceId, field });
              expect((yield* get("routes")).options).toEqual([
                {
                  value: "a",
                  label: "Team A",
                  badge: "Pro",
                  description: "Primary",
                  disabled: true,
                },
              ]);
              for (const key of ["tenant", "missing", "token", "constructor"]) {
                expect((yield* get(key).pipe(Effect.flip)).status).toBe(422);
              }
              expect((yield* get("routes", plain).pipe(Effect.flip)).status).toBe(501);
              for (const key of ["duplicate", "broken"]) {
                expect((yield* get(key).pipe(Effect.flip)).status).toBe(502);
              }
              for (const routes of ["a,b", ["a", "a"], ["a", 5], [" "]]) {
                const bad = config({
                  driver: { kind: "plugin:routes", config: { routes }, secrets: {} },
                });
                expect((yield* plugins.discover(id, bad).pipe(Effect.flip)).status).toBe(422);
              }
              const entries = yield* readLog(plugin.log);
              expect(entries.find((e) => e.event === "initialize")?.params).toMatchObject({
                config: { routes: ["b", "a"] },
              });
              expect(
                entries.filter((e) => e.event === "config.options").map((e) => e.params),
              ).toEqual([{ field: "routes" }, { field: "duplicate" }, { field: "broken" }]);
            }),
          );
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("runs login, validates auth responses, and invalidates prepared routes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "auth-fixture",
          capabilities: ["request.prepare", "auth.status", "auth.loginBegin", "auth.loginComplete"],
          permissions: {
            allowedHosts: ["plugin.test:8443", "login.test"],
            allowedEnv: [],
          },
        });
        yield* installPlugin(baseDir, {
          id: "no-auth",
          capabilities: ["request.prepare"],
          permissions: { allowedHosts: ["plugin.test:8443"], allowedEnv: [] },
        });
        const id = serviceId("auth-service");
        const service = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:auth-fixture", config: {}, secrets: {} },
          models: [{ id: "plugin-model", capabilities: null }],
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({
            modelServices: { [id]: service },
          }),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const input = prepareInput(id, service);
            const first = yield* plugins.prepare(input);
            expect(first.headers.authorization).toBe("Bearer token-1");
            expect(yield* plugins.prepare(input)).toBe(first);

            const status = yield* plugins.manage({ action: "auth.status", serviceId: id });
            expect(status.auth?.status).toBe("unauthenticated");
            const begun = yield* plugins.manage({ action: "auth.loginBegin", serviceId: id });
            expect(begun.auth).toMatchObject({
              status: "unauthenticated",
              verificationUrl: "https://login.test/device",
              userCode: "login-code",
              requiresCode: true,
            });
            const wrong = yield* plugins.manage({
              action: "auth.loginComplete",
              serviceId: id,
              code: "wrong",
            });
            expect(wrong.auth?.status).toBe("unauthenticated");
            const completed = yield* plugins.manage({
              action: "auth.loginComplete",
              serviceId: id,
              code: "login-code",
            });
            expect(completed.auth?.status).toBe("authenticated");

            const afterLogin = yield* plugins.prepare(input);
            expect(afterLogin).not.toBe(first);
            expect(afterLogin.headers.authorization).toBe("Bearer token-2");
            const entries = yield* readLog(plugin.log);
            expect(entries.filter((entry) => entry.event === "initialize")).toHaveLength(1);
            expect(entries.filter((entry) => entry.event === "prepare")).toHaveLength(2);
          }),
        );

        const badId = serviceId("bad-auth-url");
        const badService = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:auth-fixture", config: { mode: "bad-auth-url" }, secrets: {} },
        });
        const badAuthId = serviceId("bad-auth-response");
        const badAuthService = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:auth-fixture", config: { mode: "bad-auth" }, secrets: {} },
        });
        const noAuthId = serviceId("no-auth");
        const noAuthService = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:no-auth", config: {}, secrets: {} },
        });
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({
            modelServices: { [badId]: badService, [badAuthId]: badAuthService },
          }),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const error = yield* plugins
              .manage({ action: "auth.loginBegin", serviceId: badId })
              .pipe(Effect.flip);
            expect(error.detail).toContain("invalid authentication URL");
            const authError = yield* plugins
              .manage({ action: "auth.status", serviceId: badAuthId })
              .pipe(Effect.flip);
            expect(authError.detail).toContain("invalid authentication result");
          }),
        );
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({
            modelServices: { [noAuthId]: noAuthService },
          }),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const error = yield* plugins
              .manage({ action: "auth.status", serviceId: noAuthId })
              .pipe(Effect.flip);
            expect(error.detail).toContain("auth.status");
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("isolates sessions per service and closes stale or removed sessions from settings", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "models.discover"],
          configSchema: {
            type: "object",
            properties: { mode: { type: "string" } },
          },
        });
        const firstId = serviceId("first-service");
        const secondId = serviceId("second-service");
        const first = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:fixture", config: { mode: "first" }, secrets: {} },
        });
        const second = config({
          baseUrl: "https://plugin.test:8443/v1",
          driver: { kind: "plugin:fixture", config: { mode: "second" }, secrets: {} },
        });
        yield* runWithPlugins(
          baseDir,
          realSettingsLayer(baseDir),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const settings = yield* ServerSettings.ServerSettingsService;
            const saved = yield* settings.updateSettings({
              modelServices: { [firstId]: first, [secondId]: second },
            });
            const savedFirst = saved.modelServices[firstId]!;
            const savedSecond = saved.modelServices[secondId]!;
            yield* plugins.discover(firstId, savedFirst);
            yield* plugins.discover(secondId, savedSecond);
            let entries = yield* readLog(plugin.log);
            let initializations = entries.filter((entry) => entry.event === "initialize");
            expect(initializations).toHaveLength(2);
            const firstPid = initializations.find(
              (entry) => (entry.params as Record<string, unknown>).serviceId === firstId,
            )!.pid;
            const secondPid = initializations.find(
              (entry) => (entry.params as Record<string, unknown>).serviceId === secondId,
            )!.pid;
            expect(firstPid).not.toBe(secondPid);

            yield* plugins.discover(firstId, savedFirst);
            entries = yield* readLog(plugin.log);
            expect(entries.filter((entry) => entry.event === "initialize")).toHaveLength(2);
            expect(entries.filter((entry) => entry.event === "discover")).toHaveLength(3);

            const firstTerminated = yield* watchLog(
              plugin.log,
              (entry) => entry.event === "terminated" && entry.pid === firstPid,
            );
            yield* settings.updateSettings({
              modelServices: { [firstId]: null },
            });
            yield* firstTerminated;

            yield* plugins.discover(secondId, savedSecond);
            entries = yield* readLog(plugin.log);
            expect(entries.filter((entry) => entry.event === "initialize")).toHaveLength(2);

            const secondTerminated = yield* watchLog(
              plugin.log,
              (entry) => entry.event === "terminated" && entry.pid === secondPid,
            );
            yield* settings.updateSettings({
              modelServices: { [secondId]: savedSecond },
            });
            yield* secondTerminated;
            const secondRevision = (yield* settings.getSettings).modelServices[secondId]!;
            yield* plugins.discover(secondId, secondRevision);
            entries = yield* readLog(plugin.log);
            initializations = entries.filter((entry) => entry.event === "initialize");
            expect(initializations).toHaveLength(3);
            expect(
              initializations.some(
                (entry) =>
                  (entry.params as Record<string, unknown>).serviceId === secondId &&
                  entry.pid !== secondPid,
              ),
            ).toBe(true);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live("runs only allowed environment variables through the plugin host", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const plugin = yield* installPlugin(baseDir, {
          id: "fixture",
          capabilities: ["request.prepare", "models.discover"],
          permissions: {
            allowedHosts: ["plugin.test:8443"],
            allowedEnv: ["PLUGIN_VISIBLE"],
          },
        });
        const previousVisible = globalThis.process.env.PLUGIN_VISIBLE;
        const previousHidden = globalThis.process.env.PLUGIN_HIDDEN;
        globalThis.process.env.PLUGIN_VISIBLE = "visible-value";
        globalThis.process.env.PLUGIN_HIDDEN = "hidden-value";
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (previousVisible === undefined) delete globalThis.process.env.PLUGIN_VISIBLE;
            else globalThis.process.env.PLUGIN_VISIBLE = previousVisible;
            if (previousHidden === undefined) delete globalThis.process.env.PLUGIN_HIDDEN;
            else globalThis.process.env.PLUGIN_HIDDEN = previousHidden;
          }),
        );
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            yield* plugins.discover(
              serviceId("env"),
              config({ baseUrl: "https://plugin.test:8443/v1" }),
            );
            const entries = yield* readLog(plugin.log);
            const initialize = entries.find((entry) => entry.event === "initialize");
            const env = initialize?.env as Record<string, string>;
            expect(env.PLUGIN_VISIBLE).toBe("visible-value");
            expect(env.PLUGIN_HIDDEN).toBeUndefined();
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
});
