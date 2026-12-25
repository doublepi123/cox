import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  SecretProviderId,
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
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { PrepareInput } from "./pluginRouting.ts";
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
      accounts: [
        {
          id: "account-1",
          label: "Enterprise plan",
          windows: [
            { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 42 },
          ],
        },
      ],
    });
    return;
  }
  if (method === "auth.status") {
    log("auth.status", { params });
    if (config.mode === "bad-auth") {
      reply(id, { status: "unknown-status" });
      return;
    }
    reply(id, { status: token === "token-1" ? "unauthenticated" : "authenticated" });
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

const AUTH_COMMAND_SOURCE = String.raw`
import { appendFileSync } from "node:fs";

const logPath = process.argv[2];
const mode = process.argv[3] ?? "ok";
appendFileSync(logPath, JSON.stringify({ event: "authCommand", pid: process.pid }) + "\n");
if (mode === "empty") {
  process.stdout.write(JSON.stringify({ token: "", ttlSeconds: 120 }) + "\n");
} else if (mode === "short-ttl") {
  process.stdout.write(JSON.stringify({ token: "cli-token", ttlSeconds: 0 }) + "\n");
} else if (mode === "bad-json") {
  process.stdout.write("not json\n");
} else {
  process.stdout.write(JSON.stringify({ token: "cli-token", ttlSeconds: 120 }) + "\n");
}
`;

const decodeConfig = Schema.decodeUnknownSync(ModelServiceConfig);
const serviceId = (value: string) => ModelServiceId.make(value);

const authCommandConfig = (patch: Partial<ModelServiceConfig> = {}): ModelServiceConfig =>
  decodeConfig({
    name: "CLI auth service",
    revision: 0,
    baseUrl: "https://models.test/v1",
    protocols: ["openai-chat"],
    authCommand: "cli-auth",
    enabled: true,
    models: [],
    ...patch,
  });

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
    readonly permissions?: {
      readonly allowedHosts?: ReadonlyArray<string>;
      readonly allowedEnv?: ReadonlyArray<string>;
    };
    readonly configSchema?: {
      readonly type: "object";
      readonly required?: ReadonlyArray<string>;
      readonly properties: Readonly<Record<string, ModelServicePluginField>>;
    };
    readonly source?: string;
    readonly args?: ReadonlyArray<string>;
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
    yield* fs.writeFileString(script, options.source ?? FIXTURE_SOURCE);
    const args = options.args ?? [script, log, JSON.stringify(capabilities)];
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
                windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 42 }],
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

  it.live("runs authCommand one-shots, caches routes, and validates results and hosts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const baseDir = yield* testBase;
        const auth = yield* installPlugin(baseDir, {
          id: "cli-auth",
          capabilities: ["auth.command"],
          source: AUTH_COMMAND_SOURCE,
          args: [],
          permissions: { allowedHosts: ["models.test"], allowedEnv: [] },
        });
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const authScript = path.join(auth.directory, "plugin.mjs");
        const authManifestPath = path.join(auth.directory, "manifest.json");
        yield* fs.writeFileString(
          authManifestPath,
          JSON.stringify({
            id: "cli-auth",
            name: "CLI auth",
            command: globalThis.process.execPath,
            args: [authScript, auth.log],
            permissions: { allowedHosts: ["models.test"], allowedEnv: [] },
            capabilities: ["auth.command"],
          }),
        );
        const badAuth = yield* installPlugin(baseDir, {
          id: "bad-cli",
          capabilities: ["auth.command"],
          source: AUTH_COMMAND_SOURCE,
          args: [path.join(baseDir, "desktop", "plugins", "bad-cli", "plugin.mjs"), ""],
          permissions: { allowedHosts: ["models.test"], allowedEnv: [] },
        });
        yield* fs.writeFileString(
          path.join(badAuth.directory, "manifest.json"),
          JSON.stringify({
            id: "bad-cli",
            name: "Bad CLI",
            command: globalThis.process.execPath,
            args: [path.join(badAuth.directory, "plugin.mjs"), badAuth.log, "empty"],
            permissions: { allowedHosts: ["models.test"], allowedEnv: [] },
            capabilities: ["auth.command"],
          }),
        );
        yield* runWithPlugins(
          baseDir,
          ServerSettings.ServerSettingsService.layerTest({}),
          Effect.gen(function* () {
            const plugins = yield* ModelServicePlugins;
            const id = serviceId("cli-service");
            const service = authCommandConfig({
              authCommand: "cli-auth",
              models: [{ id: "plugin-model", capabilities: null }],
            });
            const input = prepareInput(id, service);
            const first = yield* plugins.prepare(input);
            expect(first).toEqual({
              baseUrl: "https://models.test/v1",
              headers: { authorization: "Bearer cli-token" },
            });
            const cached = yield* plugins.prepare(input);
            expect(cached).toBe(first);
            expect(
              (yield* readLog(auth.log)).filter((entry) => entry.event === "authCommand"),
            ).toHaveLength(1);
            const refreshed = yield* plugins.prepare({ ...input, previous: first });
            expect(refreshed).not.toBe(first);
            expect(refreshed.headers.authorization).toBe("Bearer cli-token");
            expect(
              (yield* readLog(auth.log)).filter((entry) => entry.event === "authCommand"),
            ).toHaveLength(2);

            const badService = authCommandConfig({
              authCommand: "bad-cli",
              models: [{ id: "plugin-model", capabilities: null }],
            });
            const badError = yield* plugins
              .prepare(prepareInput(serviceId("bad-cli-service"), badService))
              .pipe(Effect.flip);
            expect(badError.detail).toContain("token");

            const disallowed = authCommandConfig({
              baseUrl: "https://evil.test/v1",
              authCommand: "cli-auth",
            });
            const disallowedError = yield* plugins
              .prepare(prepareInput(serviceId("disallowed"), disallowed))
              .pipe(Effect.flip);
            expect(disallowedError.detail).toContain("not allowed");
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
