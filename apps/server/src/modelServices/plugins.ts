import {
  HttpQuotaResponse,
  ModelServiceError,
  ModelServiceModel,
  ModelServicePluginAuth,
  ModelServicePluginManifest,
  ModelServicePluginOption,
  isSecretReference,
  type ModelServiceConfig,
  type ModelServiceDriver,
  type ModelServiceId,
  type ModelServicePluginChannel,
  type ModelServicePluginInfo,
  type ModelServicePluginInput,
  type ModelServicePluginResult,
  type SecretReference,
  type ServerSettings,
} from "@t3tools/contracts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";
import packageJson from "../../package.json" with { type: "json" };
import {
  assertPluginUrl,
  makePrepare,
  prepareRoute,
  type PrepareInput,
  type PreparedRoute,
} from "./pluginRouting.ts";
import { openPlugin } from "./pluginProcess.ts";
import { channelModels, makePluginChannels } from "./pluginChannels.ts";
import { channelCooldown } from "./channelStatus.ts";

const HOST_VERSION = packageJson.version;
const PLUGIN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CAPABILITY_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const PLUGIN_DRIVER_PREFIX = "plugin:";
const isModelServiceError = Schema.is(ModelServiceError);

type FailureStatus = 400 | 422 | 501 | 502 | 503;
const failure = (detail: string, status?: FailureStatus) =>
  Effect.fail(new ModelServiceError({ detail, ...(status === undefined ? {} : { status }) }));

const pluginIdFromDriver = (
  kind: ModelServiceDriver["kind"],
): Effect.Effect<string, ModelServiceError> =>
  kind.startsWith(PLUGIN_DRIVER_PREFIX)
    ? Effect.succeed(kind.slice(PLUGIN_DRIVER_PREFIX.length))
    : failure("This model service does not use an installed plugin driver.", 422);

const sanitizeModelServiceError = (error: ModelServiceError): ModelServiceError =>
  new ModelServiceError({
    detail: error.detail,
    ...(error.status === undefined ? {} : { status: error.status }),
  });

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const isInside = (path: Path.Path, root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const validateAllowedHost = (entry: string): boolean => {
  if (entry.length === 0 || entry.trim() !== entry || /[\s/?#@\\*]/.test(entry)) return false;
  let url: URL;
  try {
    url = new URL(`https://${entry}`);
  } catch {
    return false;
  }
  return (
    url.host.toLowerCase() === entry.toLowerCase() &&
    url.hostname.length > 0 &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === ""
  );
};

const validateConfigSchema = (
  schema: NonNullable<ModelServicePluginManifest["configSchema"]>,
): string | undefined => {
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  const dependents = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  for (const name of required) {
    if (!Object.hasOwn(properties, name))
      return `The plugin manifest requires an unknown config field "${name}".`;
  }
  for (const [name, field] of Object.entries(properties)) {
    if (name.length === 0) return "The plugin manifest contains an empty config field name.";
    const dynamic = field.optionsSource === "dynamic";
    const dependencies = field.dependsOn ?? [];
    if ((!dynamic && dependencies.length) || new Set(dependencies).size !== dependencies.length)
      return `The plugin config field "${name}" has invalid dependencies.`;
    remaining.set(name, dependencies.length);
    for (const key of dependencies) {
      if (!Object.hasOwn(properties, key) || properties[key]?.secret)
        return `The plugin config field "${name}" requires a declared non-secret dependency.`;
      const list = dependents.get(key) ?? [];
      list.push(name);
      dependents.set(key, list);
    }
    if (field.enumOptions) {
      const values = new Set(field.enumOptions.map((option) => option.value));
      if (
        dynamic ||
        field.secret ||
        (field.type !== "array" && field.type !== "string") ||
        !values.size ||
        values.size !== field.enumOptions.length ||
        (field.enum &&
          (field.enum.length !== values.size || field.enum.some((v) => !values.has(v))))
      )
        return `The plugin config field "${name}" has invalid enum options.`;
    }
    if (
      dynamic &&
      (field.secret || field.enum || (field.type !== "array" && field.type !== "string"))
    )
      return `The plugin config field "${name}" cannot load dynamic options.`;
    if (dynamic && required.includes(name) && field.default === undefined)
      return `The required dynamic field "${name}" needs a default for initial setup.`;
    if (field.type === "array" && (field.secret || (!dynamic && !field.enum && !field.enumOptions)))
      return `The plugin array "${name}" requires non-secret options.`;
    if (field.widget && field.type !== "array")
      return `The plugin config field "${name}" requires an array.`;
    if (
      field.enum &&
      ((field.type !== "string" && field.type !== "array") ||
        field.enum.some((value) => !value.trim()) ||
        new Set(field.enum).size !== field.enum.length)
    )
      return `The plugin config field "${name}" has an invalid enum.`;
    if (field.default !== undefined) {
      const problem = fieldValueProblem(field, field.default);
      if (problem) return `The plugin config field "${name}" default ${problem}.`;
    }
    if (field.order !== undefined && !Number.isFinite(field.order))
      return `The plugin config field "${name}" has an invalid order.`;
    if (field.visibleWhen !== undefined) {
      for (const value of Object.values(field.visibleWhen)) {
        if (
          typeof value !== "string" &&
          typeof value !== "boolean" &&
          (typeof value !== "number" || !Number.isFinite(value))
        )
          return `The plugin config field "${name}" has an invalid visibility condition.`;
      }
    }
  }
  const ready = [...remaining.keys()].filter((key) => remaining.get(key) === 0);
  for (const key of ready) {
    for (const next of dependents.get(key) ?? []) {
      const count = remaining.get(next)! - 1;
      remaining.set(next, count);
      if (count === 0) ready.push(next);
    }
  }
  if (ready.length !== remaining.size) return "The plugin field dependencies contain a cycle.";
  return undefined;
};

const validateManifest = (manifest: ModelServicePluginManifest): string | undefined => {
  if (!PLUGIN_ID_PATTERN.test(manifest.id)) return "The plugin id is invalid.";
  if (manifest.name.length === 0) return "The plugin name is empty.";
  if (
    manifest.command.length === 0 ||
    manifest.command.includes("\0") ||
    manifest.command.trim() !== manifest.command
  )
    return "The plugin command is invalid.";
  if (manifest.args.some((arg) => arg.includes("\0"))) return "The plugin arguments are invalid.";
  for (const name of manifest.permissions.allowedEnv) {
    if (!ENV_NAME_PATTERN.test(name))
      return `The plugin allowlist contains an invalid environment variable "${name}".`;
  }
  if (new Set(manifest.permissions.allowedEnv).size !== manifest.permissions.allowedEnv.length)
    return "The plugin environment allowlist contains duplicates.";
  for (const host of manifest.permissions.allowedHosts) {
    if (!validateAllowedHost(host))
      return `The plugin allowlist contains an invalid host "${host}".`;
  }
  if (
    new Set(manifest.permissions.allowedHosts.map((host) => host.toLowerCase())).size !==
    manifest.permissions.allowedHosts.length
  )
    return "The plugin host allowlist contains duplicates.";
  for (const capability of manifest.capabilities) {
    if (!CAPABILITY_PATTERN.test(capability)) return "The plugin declares an invalid capability.";
  }
  if (new Set(manifest.capabilities).size !== manifest.capabilities.length)
    return "The plugin declares duplicate capabilities.";
  if (manifest.capabilities.includes("auth.command"))
    return "The plugin declares a retired capability.";
  if (manifest.configSchema !== undefined) {
    if (
      !manifest.capabilities.includes("config.options") &&
      Object.values(manifest.configSchema.properties).some(
        (field) => field.optionsSource === "dynamic",
      )
    )
      return "Dynamic plugin fields require the config.options capability.";
    const problem = validateConfigSchema(manifest.configSchema);
    if (problem !== undefined) return problem;
  }
  return undefined;
};

const manifestInfo = (manifest: ModelServicePluginManifest): ModelServicePluginInfo => ({
  id: manifest.id,
  name: manifest.name,
  permissions: manifest.permissions,
  capabilities: manifest.capabilities,
  ...(manifest.configSchema === undefined ? {} : { configSchema: manifest.configSchema }),
  ...(manifest.connectionFields === undefined
    ? {}
    : { connectionFields: manifest.connectionFields }),
});

const decodeInitializeResult = Schema.decodeUnknownEffect(
  Schema.Struct({
    capabilities: Schema.Array(Schema.String),
    healthy: Schema.Boolean,
  }),
);

const decodePluginAuth = Schema.decodeUnknownEffect(ModelServicePluginAuth);
const decodeOptions = Schema.decodeUnknownEffect(Schema.Array(ModelServicePluginOption));
const decodeDiscoverResult = Schema.decodeUnknownEffect(
  Schema.Struct({ models: Schema.Array(ModelServiceModel) }),
);
const decodeManifest = Schema.decodeUnknownEffect(ModelServicePluginManifest);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const fieldValueProblem = (
  field: NonNullable<ModelServicePluginManifest["configSchema"]>["properties"][string],
  value: unknown,
): string | undefined => {
  const allowed = field.enumOptions
    ? field.enumOptions.filter((option) => !option.disabled).map((option) => option.value)
    : field.enum;
  switch (field.type) {
    case "array":
      if (
        !Array.isArray(value) ||
        value.some(
          (item) =>
            typeof item !== "string" || !item.trim() || (allowed && !allowed.includes(item)),
        ) ||
        new Set(value).size !== value.length
      )
        return "must be a list of unique option values";
      return undefined;
    case "string":
      if (typeof value !== "string") return "must be a string";
      if (allowed !== undefined && !allowed.includes(value))
        return `must be one of ${allowed.join(", ")}`;
      return undefined;
    case "boolean":
      return typeof value === "boolean" ? undefined : "must be a boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
        ? undefined
        : "must be an integer";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? undefined : "must be a number";
    default:
      return undefined;
  }
};

interface LoadedManifest {
  readonly manifest: ModelServicePluginManifest;
  readonly directory: string;
  readonly fingerprint: string;
}

interface DriverInput {
  readonly config: Readonly<Record<string, unknown>>;
  readonly secrets: Readonly<Record<string, string>>;
}

interface Session {
  readonly pluginId: string;
  readonly manifest: ModelServicePluginManifest;
  readonly capabilities: ReadonlySet<string>;
  readonly call: (
    method: string,
    params: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, ModelServiceError>;
  readonly isAlive: () => boolean;
  readonly close: () => Effect.Effect<void>;
  readonly prepare: (input: PrepareInput) => Effect.Effect<PreparedRoute, ModelServiceError>;
  readonly catalog: ReturnType<typeof makePluginChannels>;
  readonly invalidate: () => void;
}

interface SessionEntry {
  readonly signature: string;
  readonly rawKey: string;
  readonly pluginId: string;
  readonly session: Session;
}

export class ModelServicePlugins extends Context.Service<
  ModelServicePlugins,
  {
    readonly manage: (
      input: ModelServicePluginInput,
    ) => Effect.Effect<ModelServicePluginResult, ModelServiceError>;
    readonly discover: (
      id: ModelServiceId,
      service: ModelServiceConfig,
    ) => Effect.Effect<ReadonlyArray<ModelServiceModel>, ModelServiceError>;
    readonly channels?: (
      id: ModelServiceId,
      service: ModelServiceConfig,
      refresh?: boolean,
    ) => Effect.Effect<ReadonlyArray<ModelServicePluginChannel> | undefined, ModelServiceError>;
    readonly usage: (
      id: ModelServiceId,
      service: ModelServiceConfig,
    ) => Effect.Effect<typeof HttpQuotaResponse.Type | null, ModelServiceError>;
    readonly prepare: (input: PrepareInput) => Effect.Effect<PreparedRoute, ModelServiceError>;
  }
>()("cox/modelServices/plugins/ModelServicePlugins") {}

export type PluginHost = ModelServicePlugins["Service"];

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const settings = yield* Settings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;

  const pluginsRoot = () => path.resolve(serverConfig.baseDir, "desktop", "plugins");
  const pluginDirectory = (id: string) => path.resolve(pluginsRoot(), id);

  const resolveCommand = Effect.fn("resolveCommand")(function* (
    manifest: ModelServicePluginManifest,
    directory: string,
  ) {
    const command = manifest.command;
    if (command.length === 0 || command.includes("\0") || command.trim() !== command)
      return yield* failure(`The plugin "${manifest.id}" has an invalid command.`);
    const absolute = path.isAbsolute(command);
    const candidate = absolute ? path.normalize(command) : path.resolve(directory, command);
    if (!absolute && !isInside(path, directory, candidate))
      return yield* failure(`The plugin "${manifest.id}" command escapes its directory.`);
    const info = yield* fs.lstat(candidate).pipe(Effect.option);
    if (Option.isNone(info))
      return yield* failure(`The plugin "${manifest.id}" command is missing or unreadable.`);
    if (!absolute) {
      if (info.value.type === "SymbolicLink")
        return yield* failure(`The plugin "${manifest.id}" command cannot be a symbolic link.`);
      if (info.value.type !== "File")
        return yield* failure(`The plugin "${manifest.id}" command is not a file.`);
      const real = yield* fs
        .realPath(candidate)
        .pipe(
          Effect.catch(() =>
            failure(`The plugin "${manifest.id}" command is missing or unreadable.`),
          ),
        );
      if (!isInside(path, directory, real))
        return yield* failure(`The plugin "${manifest.id}" command escapes its directory.`);
      return real;
    }
    if (info.value.type === "Directory")
      return yield* failure(`The plugin "${manifest.id}" command is not a file.`);
    const stat = yield* fs
      .stat(candidate)
      .pipe(
        Effect.catch(() =>
          failure(`The plugin "${manifest.id}" command is missing or unreadable.`),
        ),
      );
    if (stat.type !== "File")
      return yield* failure(`The plugin "${manifest.id}" command is not a file.`);
    return candidate;
  });

  const loadManifest = (id: string): Effect.Effect<LoadedManifest, ModelServiceError> =>
    Effect.gen(function* () {
      if (!PLUGIN_ID_PATTERN.test(id))
        return yield* failure(`The plugin id "${id}" is invalid.`, 422);
      const root = pluginsRoot();
      const directory = pluginDirectory(id);
      const rootExists = yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false));
      if (!rootExists) return yield* failure(`The plugin "${id}" is not installed.`, 503);
      const rootInfo = yield* fs
        .lstat(root)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is not installed.`, 503)));
      if (rootInfo.type === "SymbolicLink")
        return yield* failure(`The plugin "${id}" root cannot be a symbolic link.`, 422);
      if (rootInfo.type !== "Directory")
        return yield* failure(`The plugin "${id}" is not installed.`, 503);
      const rootReal = yield* fs
        .realPath(root)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is not installed.`, 503)));
      const directoryInfo = yield* fs
        .lstat(directory)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is not installed.`, 503)));
      if (directoryInfo.type === "SymbolicLink")
        return yield* failure(`The plugin "${id}" directory cannot be a symbolic link.`, 422);
      if (directoryInfo.type !== "Directory")
        return yield* failure(`The plugin "${id}" is not installed.`, 503);
      const directoryReal = yield* fs
        .realPath(directory)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is not installed.`, 503)));
      if (!isInside(path, rootReal, directoryReal))
        return yield* failure(`The plugin "${id}" directory escapes the plugin root.`, 422);
      const manifestPath = path.join(directoryReal, "manifest.json");
      const manifestInfo = yield* fs
        .lstat(manifestPath)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is missing its manifest.`, 422)));
      if (manifestInfo.type === "SymbolicLink")
        return yield* failure(`The plugin "${id}" manifest cannot be a symbolic link.`, 422);
      if (manifestInfo.type !== "File")
        return yield* failure(`The plugin "${id}" manifest is not a file.`, 422);
      const manifestReal = yield* fs
        .realPath(manifestPath)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" is missing its manifest.`, 422)));
      if (!isInside(path, directoryReal, manifestReal))
        return yield* failure(`The plugin "${id}" manifest escapes its directory.`, 422);
      if (Number(manifestInfo.size) > MAX_MANIFEST_BYTES)
        return yield* failure(`The plugin "${id}" manifest is too large.`, 422);
      const text = yield* fs
        .readFileString(manifestReal)
        .pipe(Effect.catch(() => failure(`The plugin "${id}" manifest could not be read.`, 422)));
      const decoded = yield* decodeJson(text.replace(/^\uFEFF/, "")).pipe(
        Effect.catch(() => failure(`The plugin "${id}" manifest is not valid JSON.`, 422)),
      );
      const manifest = yield* decodeManifest(decoded).pipe(
        Effect.catch(() => failure(`The plugin "${id}" manifest is invalid.`, 422)),
      );
      if (manifest.id !== id)
        return yield* failure(`The plugin "${id}" manifest id does not match its directory.`, 422);
      const problem = validateManifest(manifest);
      if (problem !== undefined) return yield* failure(problem, 422);
      const command = yield* resolveCommand(manifest, directoryReal);
      const resolved: ModelServicePluginManifest = { ...manifest, command };
      return { manifest: resolved, directory: directoryReal, fingerprint: canonicalJson(resolved) };
    });

  const sessions = new Map<ModelServiceId, SessionEntry>();
  const locks = new Map<ModelServiceId, Semaphore.Semaphore>();

  const lockFor = Effect.fn("lockFor")(function* (id: ModelServiceId) {
    const existing = locks.get(id);
    if (existing !== undefined) return existing;
    const created = yield* Semaphore.make(1);
    const raced = locks.get(id);
    if (raced !== undefined) return raced;
    locks.set(id, created);
    return created;
  });

  const withServiceLock = <A, E>(
    id: ModelServiceId,
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, E> => lockFor(id).pipe(Effect.flatMap((lock) => lock.withPermits(1)(effect)));

  const closeSession = (session: Session) => session.close().pipe(Effect.ignore);

  const evictEntry = (id: ModelServiceId, entry: SessionEntry) =>
    withServiceLock(
      id,
      Effect.gen(function* () {
        if (sessions.get(id) === entry) sessions.delete(id);
        yield* closeSession(entry.session);
      }),
    );

  const closePluginSessions = Effect.fn("closePluginSessions")(function* (pluginId: string) {
    const entries = [...sessions.entries()].filter(([, entry]) => entry.pluginId === pluginId);
    for (const [id, entry] of entries) {
      yield* withServiceLock(
        id,
        Effect.gen(function* () {
          if (sessions.get(id) === entry) sessions.delete(id);
          yield* closeSession(entry.session);
        }),
      );
    }
  });

  const requireManifest = (pluginId: string) =>
    loadManifest(pluginId).pipe(Effect.tapError(() => closePluginSessions(pluginId)));

  const rawServiceKey = (service: ModelServiceConfig) =>
    canonicalJson({
      revision: service.revision,
      enabled: service.enabled !== false,
      baseUrl: service.baseUrl,
      authHeaderMode: service.authHeaderMode,
      apiKey: service.apiKey,
      headers: service.headers,
      protocol: service.protocol,
      protocols: service.protocols,
      channelOverrides: service.channelOverrides,
      modelsPath: service.modelsPath,
      driver:
        service.driver === undefined
          ? undefined
          : {
              kind: service.driver.kind,
              config: service.driver.config,
              secrets: service.driver.secrets,
            },
    });

  const resolveDriverInput = (
    manifest: ModelServicePluginManifest,
    driver: ModelServiceDriver,
  ): Effect.Effect<DriverInput, ModelServiceError> =>
    Effect.gen(function* () {
      const schema = manifest.configSchema;
      if (schema === undefined) {
        const secretEntries: Array<[string, unknown]> = Object.entries(driver.secrets ?? {});
        const resolved: Record<string, string> = {};
        const pending: Array<{
          readonly key: string;
          readonly reference: SecretReference;
          readonly index: number;
        }> = [];
        const references: Array<SecretReference> = [];
        for (const [key, value] of secretEntries) {
          if (typeof value === "string") {
            resolved[key] = value;
          } else if (isSecretReference(value)) {
            pending.push({ key, reference: value, index: references.length });
            references.push(value);
          } else {
            return yield* failure(
              `The plugin secret "${key}" must be a string or secret reference.`,
              422,
            );
          }
        }
        if (references.length > 0) {
          const read = yield* resolver.read(references);
          for (const entry of pending) {
            const value = read[entry.index];
            if (value === undefined)
              return yield* failure(`The plugin secret "${entry.key}" could not be read.`, 422);
            resolved[entry.key] = value;
          }
        }
        return { config: driver.config ?? {}, secrets: resolved };
      }
      const properties = schema.properties ?? {};
      const required = new Set(schema.required ?? []);
      const config: Record<string, unknown> = {};
      const resolved: Record<string, string> = {};
      const pending: Array<{
        readonly key: string;
        readonly reference: SecretReference;
        readonly index: number;
      }> = [];
      const references: Array<SecretReference> = [];
      for (const [key, value] of Object.entries(driver.config ?? {})) {
        const field = Object.hasOwn(properties, key) ? properties[key] : undefined;
        if (field === undefined)
          return yield* failure(`The plugin config contains an unknown field "${key}".`, 422);
        if (field.secret === true)
          return yield* failure(
            `The plugin secret "${key}" must be stored as a secret, not config.`,
            422,
          );
        if (value === undefined) continue;
        const problem = fieldValueProblem(field, value);
        if (problem !== undefined)
          return yield* failure(`The plugin config field "${key}" ${problem}.`, 422);
        config[key] = value;
      }
      for (const [key, value] of Object.entries(driver.secrets ?? {})) {
        const field = Object.hasOwn(properties, key) ? properties[key] : undefined;
        if (field === undefined)
          return yield* failure(`The plugin secret contains an unknown field "${key}".`, 422);
        if (field.secret !== true)
          return yield* failure(
            `The plugin config field "${key}" must be stored in config, not secrets.`,
            422,
          );
        if (typeof value === "string") {
          resolved[key] = value;
        } else if (isSecretReference(value)) {
          pending.push({ key, reference: value, index: references.length });
          references.push(value);
        } else {
          return yield* failure(
            `The plugin secret "${key}" must be a string or secret reference.`,
            422,
          );
        }
      }
      for (const key of required) {
        const field = properties[key];
        if (field === undefined) continue;
        const present =
          field.secret === true
            ? Object.hasOwn(resolved, key) || pending.some((p) => p.key === key)
            : Object.hasOwn(config, key);
        if (!present)
          return yield* failure(`The plugin config is missing required field "${key}".`, 422);
      }
      if (references.length > 0) {
        const read = yield* resolver.read(references);
        for (const entry of pending) {
          const value = read[entry.index];
          if (value === undefined)
            return yield* failure(`The plugin secret "${entry.key}" could not be read.`, 422);
          resolved[entry.key] = value;
        }
      }
      return { config, secrets: resolved };
    });

  const openSession = (
    serviceId: ModelServiceId,
    pluginId: string,
    manifest: LoadedManifest["manifest"],
    directory: string,
    input: DriverInput,
  ): Effect.Effect<Session, ModelServiceError> =>
    Effect.gen(function* () {
      if (!manifest.capabilities.includes("request.prepare"))
        return yield* failure(
          `The plugin "${manifest.id}" does not declare the request.prepare capability.`,
          501,
        );
      const scope = yield* Scope.make("sequential");
      const close = () => Scope.close(scope, Exit.void).pipe(Effect.ignore);
      const opened = yield* openPlugin(manifest, directory).pipe(
        Scope.provide(scope),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError(sanitizeModelServiceError),
        Effect.catchCause((cause) => close().pipe(Effect.andThen(Effect.failCause(cause)))),
      );
      return yield* Effect.gen(function* () {
        const raw = yield* opened
          .call("plugin.initialize", {
            hostVersion: HOST_VERSION,
            serviceId,
            config: input.config,
            secrets: input.secrets,
          })
          .pipe(Effect.mapError(sanitizeModelServiceError));
        const decoded = yield* decodeInitializeResult(raw).pipe(
          Effect.catch(() =>
            failure(`The plugin "${manifest.id}" returned an invalid initialization result.`, 502),
          ),
        );
        if (!decoded.healthy)
          return yield* failure(`The plugin "${manifest.id}" is not healthy.`, 503);
        const allowed = new Set(manifest.capabilities);
        const capabilities = new Set<string>();
        for (const capability of decoded.capabilities) {
          if (!allowed.has(capability))
            return yield* failure(
              `The plugin "${manifest.id}" advertised an undeclared capability.`,
              502,
            );
          capabilities.add(capability);
        }
        if (!capabilities.has("request.prepare"))
          return yield* failure(
            `The plugin "${manifest.id}" did not initialize the request.prepare capability.`,
            501,
          );
        const call = (method: string, params: Readonly<Record<string, unknown>>) =>
          opened
            .call(method, params)
            .pipe(
              Effect.mapError((error) =>
                isModelServiceError(error)
                  ? sanitizeModelServiceError(error)
                  : new ModelServiceError({ detail: "The model service plugin request failed." }),
              ),
            );
        let prepare = makePrepare(manifest, (params) => call("request.prepare", params));
        const newCatalog = () => makePluginChannels(manifest, () => call("channels.discover", {}));
        let catalog = newCatalog();
        const session: Session = {
          pluginId,
          manifest,
          capabilities,
          call,
          isAlive: opened.isAlive,
          close,
          prepare: (preparedInput) => prepare(preparedInput),
          get catalog() {
            return catalog;
          },
          invalidate: () => {
            catalog = newCatalog();
            prepare = makePrepare(manifest, (params) => call("request.prepare", params));
          },
        };
        return session;
      }).pipe(Effect.catchCause((cause) => close().pipe(Effect.andThen(Effect.failCause(cause)))));
    });

  const sessionFor = (
    serviceId: ModelServiceId,
    service: ModelServiceConfig,
    manifest: LoadedManifest["manifest"],
    fingerprint: string,
    directory: string,
    input: DriverInput,
  ): Effect.Effect<Session, ModelServiceError> =>
    Effect.gen(function* () {
      if (service.enabled === false)
        return yield* failure("This model service is missing or disabled.", 400);
      if (!manifest.capabilities.includes("request.prepare"))
        return yield* failure(
          `The plugin "${manifest.id}" does not declare the request.prepare capability.`,
          501,
        );
      const rawKey = rawServiceKey(service);
      const signature = canonicalJson({
        rawKey,
        manifest: fingerprint,
        config: input.config,
        secrets: input.secrets,
      });
      const cached = sessions.get(serviceId);
      if (cached !== undefined && cached.signature === signature && cached.session.isAlive())
        return cached.session;
      return yield* withServiceLock(
        serviceId,
        Effect.gen(function* () {
          const current = sessions.get(serviceId);
          if (current !== undefined && current.signature === signature && current.session.isAlive())
            return current.session;
          if (current !== undefined) {
            sessions.delete(serviceId);
            yield* closeSession(current.session);
          }
          const session = yield* openSession(serviceId, manifest.id, manifest, directory, input);
          sessions.set(serviceId, {
            signature,
            rawKey,
            pluginId: manifest.id,
            session,
          });
          return session;
        }),
      );
    });

  const callSession = <A>(
    serviceId: ModelServiceId,
    service: ModelServiceConfig,
    manifest: LoadedManifest["manifest"],
    fingerprint: string,
    directory: string,
    input: DriverInput,
    capability: string,
    run: (session: Session) => Effect.Effect<A, ModelServiceError>,
    retryOnCrash: boolean,
  ): Effect.Effect<A, ModelServiceError> =>
    Effect.gen(function* () {
      const invoke = (session: Session) =>
        session.capabilities.has(capability)
          ? run(session)
          : failure(
              `The plugin "${manifest.id}" does not support the ${capability} capability.`,
              501,
            );
      const session = yield* sessionFor(
        serviceId,
        service,
        manifest,
        fingerprint,
        directory,
        input,
      );
      return yield* invoke(session).pipe(
        Effect.catch((error) => {
          if (session.isAlive()) return Effect.fail(error);
          return Effect.gen(function* () {
            const entry = sessions.get(serviceId);
            if (entry?.session === session) yield* evictEntry(serviceId, entry);
            else yield* closeSession(session);
            if (!retryOnCrash) return yield* error;
            const fresh = yield* sessionFor(
              serviceId,
              service,
              manifest,
              fingerprint,
              directory,
              input,
            );
            return yield* invoke(fresh).pipe(
              Effect.tapError(() =>
                fresh.isAlive()
                  ? Effect.void
                  : Effect.gen(function* () {
                      const freshEntry = sessions.get(serviceId);
                      if (freshEntry?.session === fresh) yield* evictEntry(serviceId, freshEntry);
                      else yield* closeSession(fresh);
                    }),
              ),
            );
          });
        }),
      );
    });

  const reconcileService = (serviceId: ModelServiceId, current: ModelServiceConfig | undefined) =>
    withServiceLock(
      serviceId,
      Effect.gen(function* () {
        const entry = sessions.get(serviceId);
        if (entry !== undefined) {
          const stale =
            current === undefined ||
            current.enabled === false ||
            rawServiceKey(current) !== entry.rawKey;
          if (stale) {
            sessions.delete(serviceId);
            yield* closeSession(entry.session);
          }
        }
      }),
    );

  const reconcile = Effect.fn("reconcile")(function* (next: ServerSettings) {
    const activeIds = Array.from(sessions.keys());
    for (const id of activeIds) {
      yield* reconcileService(id, next.modelServices[id]);
    }
  });

  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      for (const [id, entry] of sessions) {
        sessions.delete(id);
        yield* closeSession(entry.session);
      }
    }),
  );

  const watcherReady = yield* Deferred.make<void>();
  yield* Effect.gen(function* () {
    const stream = yield* settings.subscribeChanges;
    yield* Deferred.succeed(watcherReady, undefined);
    yield* Stream.runForEach(stream, (next) =>
      reconcile(next).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to reconcile model service plugins", { cause }),
        ),
      ),
    );
  }).pipe(Scope.provide(watcherScope), Effect.forkIn(watcherScope), Effect.asVoid);
  yield* Deferred.await(watcherReady);

  const manageList = Effect.fn("manageList")(function* () {
    const root = pluginsRoot();
    const exists = yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [] as ReadonlyArray<ModelServicePluginInfo>;
    const rootInfo = yield* fs.lstat(root).pipe(Effect.option);
    if (
      Option.isNone(rootInfo) ||
      rootInfo.value.type === "SymbolicLink" ||
      rootInfo.value.type !== "Directory"
    )
      return [] as ReadonlyArray<ModelServicePluginInfo>;
    const names = yield* fs
      .readDirectory(root)
      .pipe(
        Effect.catch(() => failure("Could not read the installed model service plugins.", 503)),
      );
    const infos: Array<ModelServicePluginInfo> = [];
    for (const name of [...names].sort()) {
      if (!PLUGIN_ID_PATTERN.test(name)) continue;
      const loaded = yield* loadManifest(name).pipe(
        Effect.tapError(() => closePluginSessions(name)),
        Effect.match({ onFailure: () => undefined, onSuccess: (value) => value }),
      );
      if (loaded !== undefined) infos.push(manifestInfo(loaded.manifest));
    }
    return infos;
  });

  const loadChannels = Effect.fn("loadChannels")(function* (
    id: ModelServiceId,
    service: ModelServiceConfig,
    loaded: LoadedManifest,
    refresh: boolean,
  ) {
    if (!service.driver) return yield* failure("This model service has no plugin driver.", 422);
    const driverInput = yield* resolveDriverInput(loaded.manifest, service.driver);
    return yield* callSession(
      id,
      service,
      loaded.manifest,
      loaded.fingerprint,
      loaded.directory,
      driverInput,
      "channels.discover",
      (session) => session.catalog.load(refresh),
      true,
    );
  });

  const channels = Effect.fn("channels")(function* (
    id: ModelServiceId,
    service: ModelServiceConfig,
    refresh = false,
  ): Effect.fn.Return<readonly ModelServicePluginChannel[] | undefined, ModelServiceError> {
    if (!service.enabled) return yield* failure("This model service is missing or disabled.", 400);
    if (service.staticChannels)
      return service.staticChannels.map(({ id, name, group }) => ({
        id,
        name,
        ...(group === undefined ? {} : { group }),
        models: service.models,
      }));
    if (!service.driver) return yield* failure("This model service has no channels.", 422);
    const loaded = yield* requireManifest(yield* pluginIdFromDriver(service.driver.kind));
    if (!loaded.manifest.capabilities.includes("channels.discover")) return undefined;
    return yield* loadChannels(id, service, loaded, refresh);
  });

  const manageService = Effect.fn("manageService")(function* (
    input: Exclude<ModelServicePluginInput, { action: "list" }>,
  ) {
    const serviceId = input.serviceId;
    const current = (yield* settings.getSettings.pipe(
      Effect.catch(() => failure("Could not read the model service settings.", 422)),
    )).modelServices[serviceId];
    if (current === undefined || current.enabled === false) {
      yield* reconcileService(serviceId, undefined);
      return yield* failure("This model service is missing or disabled.", 400);
    }
    if (input.action === "channels.discover") {
      const result = yield* channels(serviceId, current, true);
      if (!result) return yield* failure("The plugin does not support channels.discover.", 501);
      const now = yield* Clock.currentTimeMillis;
      return {
        channels: result.map((channel) => {
          const until = channelCooldown(serviceId, current.revision, channel.id);
          return until !== undefined && until > now
            ? { ...channel, cooldownUntil: until }
            : channel;
        }),
      } satisfies ModelServicePluginResult;
    }
    if (current.driver === undefined)
      return yield* failure("This model service does not use an installed plugin driver.", 422);
    const pluginId = yield* pluginIdFromDriver(current.driver.kind);
    const loaded = yield* requireManifest(pluginId);
    const capability = input.action;
    if (!loaded.manifest.capabilities.includes(capability))
      return yield* failure(
        `The plugin "${pluginId}" does not support the ${capability} capability.`,
        501,
      );
    const params: Record<string, unknown> = {};
    if (input.action === "config.options") {
      const properties = loaded.manifest.configSchema?.properties;
      if (
        !properties ||
        !Object.hasOwn(properties, input.field) ||
        properties[input.field]?.optionsSource !== "dynamic"
      )
        return yield* failure("The plugin field does not declare dynamic options.", 422);
      params.field = input.field;
      if (input.dependencies !== undefined) {
        const declared = properties[input.field]?.dependsOn ?? [];
        for (const [key, value] of Object.entries(input.dependencies)) {
          const field = Object.hasOwn(properties, key) ? properties[key] : undefined;
          if (!declared.includes(key) || !field || field.secret || fieldValueProblem(field, value))
            return yield* failure("The plugin option dependencies are invalid.", 422);
        }
        params.dependencies = input.dependencies;
      }
    } else if (input.action === "auth.loginComplete" && input.code !== undefined) {
      params.code = input.code;
    }
    const driverInput = yield* resolveDriverInput(loaded.manifest, current.driver);
    const raw = yield* callSession(
      serviceId,
      current,
      loaded.manifest,
      loaded.fingerprint,
      loaded.directory,
      driverInput,
      capability,
      (session) => {
        const result = session.call(capability, params);
        return input.action === "auth.loginBegin" || input.action === "auth.loginComplete"
          ? result.pipe(Effect.ensuring(Effect.sync(session.invalidate)))
          : result;
      },
      input.action === "auth.status" || input.action === "config.options",
    );
    if (input.action === "config.options") {
      const options = yield* decodeOptions(raw).pipe(
        Effect.catch(() => failure(`The plugin "${pluginId}" returned invalid options.`, 502)),
      );
      if (new Set(options.map((option) => option.value)).size !== options.length)
        return yield* failure(`The plugin "${pluginId}" returned duplicate options.`, 502);
      return { options } satisfies ModelServicePluginResult;
    }
    const auth = yield* decodePluginAuth(raw).pipe(
      Effect.catch(() =>
        failure(`The plugin "${pluginId}" returned an invalid authentication result.`, 502),
      ),
    );
    const { availableChannels, totalChannels } = auth.summary ?? {};
    if (
      [availableChannels, totalChannels].some(
        (value) => value !== undefined && (!Number.isSafeInteger(value) || value < 0),
      ) ||
      (availableChannels !== undefined &&
        totalChannels !== undefined &&
        availableChannels > totalChannels)
    )
      return yield* failure(
        `The plugin "${pluginId}" returned an invalid authentication summary.`,
        502,
      );
    if (auth.verificationUrl !== undefined) {
      const verificationUrl = auth.verificationUrl;
      const parsed = yield* Effect.try({
        try: () => new URL(verificationUrl),
        catch: () =>
          new ModelServiceError({
            status: 502,
            detail: `The plugin "${pluginId}" returned an invalid authentication URL.`,
          }),
      });
      if (parsed.protocol !== "https:" || parsed.username || parsed.password)
        return yield* failure(
          `The plugin "${pluginId}" returned an invalid authentication URL.`,
          502,
        );
    }
    return { auth } satisfies ModelServicePluginResult;
  });

  const manage: ModelServicePlugins["Service"]["manage"] = (input) =>
    input.action === "list"
      ? manageList().pipe(Effect.map((plugins) => ({ plugins })))
      : manageService(input);

  const discover: ModelServicePlugins["Service"]["discover"] = Effect.fn("discover")(function* (
    id: ModelServiceId,
    service: ModelServiceConfig,
  ) {
    if (service.enabled === false)
      return yield* failure("This model service is missing or disabled.", 400);
    if (service.driver === undefined)
      return yield* failure("This model service does not use a plugin driver.", 422);
    const pluginId = yield* pluginIdFromDriver(service.driver.kind);
    const loaded = yield* requireManifest(pluginId);
    if (loaded.manifest.capabilities.includes("channels.discover"))
      return channelModels(yield* loadChannels(id, service, loaded, true));
    if (!loaded.manifest.capabilities.includes("models.discover"))
      return yield* failure(
        `The plugin "${pluginId}" does not declare the models.discover capability.`,
        501,
      );
    if (!loaded.manifest.capabilities.includes("request.prepare"))
      return yield* failure(
        `The plugin "${pluginId}" does not declare the request.prepare capability.`,
        501,
      );
    const driverInput = yield* resolveDriverInput(loaded.manifest, service.driver);
    const raw = yield* callSession(
      id,
      service,
      loaded.manifest,
      loaded.fingerprint,
      loaded.directory,
      driverInput,
      "models.discover",
      (session) => session.call("models.discover", {}),
      true,
    );
    const decoded = yield* decodeDiscoverResult(raw).pipe(
      Effect.catch(() => failure(`The plugin "${pluginId}" returned an invalid model list.`, 502)),
    );
    const ids = new Set<string>();
    for (const model of decoded.models) {
      if (ids.has(model.id))
        return yield* failure(
          `The plugin "${pluginId}" returned duplicate model id "${model.id}".`,
          502,
        );
      ids.add(model.id);
      if (model.baseUrl !== undefined) yield* assertPluginUrl(loaded.manifest, model.baseUrl);
    }
    return decoded.models;
  });

  const usage: ModelServicePlugins["Service"]["usage"] = Effect.fn("usage")(function* (
    id: ModelServiceId,
    service: ModelServiceConfig,
  ) {
    if (service.enabled === false) return null;
    if (service.driver === undefined) return null;
    const pluginId = yield* pluginIdFromDriver(service.driver.kind);
    const loaded = yield* requireManifest(pluginId);
    if (!loaded.manifest.capabilities.includes("usage.snapshot")) return null;
    if (!loaded.manifest.capabilities.includes("request.prepare"))
      return yield* failure(
        `The plugin "${pluginId}" does not declare the request.prepare capability.`,
        501,
      );
    const driverInput = yield* resolveDriverInput(loaded.manifest, service.driver);
    return yield* callSession(
      id,
      service,
      loaded.manifest,
      loaded.fingerprint,
      loaded.directory,
      driverInput,
      "usage.snapshot",
      (session) =>
        session.call("usage.snapshot", {}).pipe(Effect.flatMap(session.catalog.recordUsage)),
      true,
    );
  });

  const prepare: ModelServicePlugins["Service"]["prepare"] = Effect.fn("prepare")(function* (
    input: PrepareInput,
  ) {
    const service = input.service;
    if (service.enabled === false)
      return yield* failure("This model service is missing or disabled.", 400);
    const driver = service.driver;
    if (driver === undefined) return yield* prepareRoute(undefined, input);
    const pluginId = yield* pluginIdFromDriver(driver.kind);
    const loaded = yield* requireManifest(pluginId);
    if (!loaded.manifest.capabilities.includes("request.prepare"))
      return yield* failure(
        `The plugin "${pluginId}" does not declare the request.prepare capability.`,
        501,
      );
    const driverInput = yield* resolveDriverInput(loaded.manifest, driver);
    return yield* callSession(
      input.serviceId,
      service,
      loaded.manifest,
      loaded.fingerprint,
      loaded.directory,
      driverInput,
      "request.prepare",
      (session) =>
        Effect.gen(function* () {
          if (input.channelApiKey !== undefined)
            return yield* failure("Plugin requests cannot use a static channel key.", 422);
          if (!session.manifest.capabilities.includes("channels.discover")) {
            if (input.channelId !== undefined || input.channelBaseUrl !== undefined)
              return yield* failure("The plugin does not support channels.discover.", 501);
            return yield* session.prepare(input);
          }
          if (!session.capabilities.has("channels.discover"))
            return yield* failure("The plugin did not initialize channels.discover.", 501);
          const catalog = session.catalog;
          const candidates = yield* catalog.load(false);
          const channel = candidates.find(
            (item) =>
              (input.channelId === undefined || input.channelId === item.id) &&
              (service.channelOverrides?.[item.id]?.enabled ?? item.defaultEnabled ?? true) &&
              item.models.some(
                (model) =>
                  model.id === input.modelId &&
                  model.available !== false &&
                  (!model.protocols || model.protocols.includes(input.protocol)),
              ),
          );
          if (
            !channel ||
            session.catalog !== catalog ||
            (input.channelBaseUrl !== undefined && input.channelBaseUrl !== channel.baseUrl)
          )
            return yield* failure("The selected plugin channel is unavailable.", 503);
          const baseUrl =
            channel.models.find((model) => model.id === input.modelId)?.baseUrl ?? channel.baseUrl;
          return yield* session.prepare({
            ...input,
            channelId: channel.id,
            ...(baseUrl === undefined ? {} : { channelBaseUrl: baseUrl }),
          });
        }),
      false,
    );
  });

  return { manage, discover, channels, usage, prepare } satisfies ModelServicePlugins["Service"];
});

export const layer = Layer.effect(ModelServicePlugins, make);
