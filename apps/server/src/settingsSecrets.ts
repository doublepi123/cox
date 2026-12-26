import { textDigest } from "@t3tools/shared/textDigest";
import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  type ServerSettings,
  type ProviderInstanceId,
  type ModelServiceId,
  type UsageLimitSourceId,
  SettingsSecretValue,
  type ProviderInstanceEnvironment,
  UsageLimitSourceConfig,
  ModelServiceConfig,
  ModelServiceStaticChannel,
  isSecretReference,
  secretSettingsFields,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { dshClient } from "@t3tools/provider-dsh/client";
import { grokClient } from "@t3tools/provider-grok/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";
import { omoClient } from "@t3tools/provider-omo/client";
import { ompClient } from "@t3tools/provider-omp/client";
import {
  readSecretFieldValues,
  SOURCE_CONTROL_HOST_SECRET_FIELDS,
  sourceControlHostSecretName,
  writeSecretFieldValues,
} from "./sourceControl/sourceControlHostSecrets.ts";

export const SECRET_REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

const providerSecretFields = new Map([
  ["codex", secretSettingsFields(CodexSettings)],
  ["claudeAgent", secretSettingsFields(ClaudeSettings)],
  ["antigravity", secretSettingsFields(AntigravitySettings)],
  ...[
    cursorClient,
    dshClient,
    grokClient,
    museClient,
    openCodeClient,
    piClient,
    omoClient,
    ompClient,
    acpRegistryClient,
  ].map(
    (definition) =>
      [definition.driverKind, secretSettingsFields(definition.settingsSchema)] as const,
  ),
]);
const usageLimitSecretFields = secretSettingsFields(UsageLimitSourceConfig);
const modelServiceSecretFields = secretSettingsFields(ModelServiceConfig).filter(
  (field) => field !== "driver",
);
const channelSecretFields = secretSettingsFields(ModelServiceStaticChannel);
const channelSecretName = (serviceId: string, channelId: string, field: string) =>
  `model-channel-${Buffer.from(textDigest(JSON.stringify([serviceId, channelId, field]))).toString("hex")}`;
const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const decodeSecretValue = Schema.decodeUnknownSync(SettingsSecretValue);
type ModelServiceDriver = NonNullable<ModelServiceConfig["driver"]>;
type ModelServiceDriverSecrets = ModelServiceDriver["secrets"];
const modelServiceSecretName = (id: string, field: string, key: string | null) =>
  `model-service-${encode(id)}-${encode(field)}${key === null ? "" : `-${encode(key)}`}`;
const modelServiceDriverSecretName = (id: string, kind: string, key: string) =>
  `model-service-${encode(id)}-${encode("driver")}-${encode(kind)}-${encode(key)}`;
const retainsSavedSecret = (secret: unknown, saved: unknown) =>
  secret === SECRET_REDACTED ||
  (isSecretReference(secret) &&
    isSecretReference(saved) &&
    secret.provider === saved.provider &&
    secret.reference === saved.reference);
export interface SettingsSecret {
  readonly secretName: string;
  readonly kind: "field" | "environment";
  readonly value: string;
  readonly redacted: boolean;
  readonly sensitive: boolean;
  readonly providerInstanceId?: string;
  readonly environmentVariable?: string;
}

type SecretValue = Pick<SettingsSecret, "value" | "redacted">;

export function mapSettingsSecrets(
  settings: ServerSettings,
  map: (secret: SettingsSecret) => SecretValue,
): ServerSettings {
  const mapFields = (
    fields: Readonly<Record<string, unknown>>,
    secretFields: ReadonlyArray<string>,
    name: (field: string, serverHost: string | null) => string,
  ) => {
    const next = { ...fields };
    for (const field of secretFields) {
      if (!(field in next) || isSecretReference(next[field])) continue;
      next[field] = writeSecretFieldValues(
        next[field],
        readSecretFieldValues(next[field]).map(([serverHost, value]) => {
          const result = map({
            secretName: name(field, serverHost),
            kind: "field",
            value,
            redacted: value === SECRET_REDACTED,
            sensitive: true,
          });
          return [serverHost, result.redacted ? SECRET_REDACTED : result.value] as const;
        }),
      );
    }
    return next;
  };

  return mapSecretFieldGroups(
    settings,
    mapFields,
    (instanceId, environment) =>
      environment.map((variable) => {
        const { valueRedacted: _omit, ...rest } = variable;
        // A secret reference is not itself secret; storage sees the value cleared.
        const reference = typeof variable.value === "string" ? undefined : variable.value;
        const result = map({
          secretName: `provider-env-${encode(instanceId)}-${encode(variable.name)}`,
          kind: "environment",
          value: typeof variable.value === "string" ? variable.value : "",
          redacted: reference === undefined && variable.valueRedacted === true,
          sensitive: variable.sensitive,
          providerInstanceId: instanceId,
          environmentVariable: variable.name,
        });
        if (reference !== undefined) return { ...rest, value: reference };
        return {
          ...rest,
          value: result.value,
          ...(result.redacted ? { valueRedacted: true } : {}),
        };
      }),
    (id, service) => mapModelServiceDriverSecrets(id, service, map),
  );
}

type SecretFieldsMapper = (
  fields: Readonly<Record<string, unknown>>,
  secretFields: ReadonlyArray<string>,
  name: (field: string, serverHost: string | null) => string,
) => Readonly<Record<string, unknown>>;

function mapSecretFieldGroups(
  settings: ServerSettings,
  mapFields: SecretFieldsMapper,
  mapEnvironment: (
    instanceId: string,
    environment: ProviderInstanceEnvironment,
  ) => ProviderInstanceEnvironment = (_instanceId, environment) => environment,
  mapModelService: (id: string, service: ModelServiceConfig) => ModelServiceConfig = (
    _id,
    service,
  ) => service,
): ServerSettings {
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => {
      const config = instance.config;
      return [
        instanceId,
        {
          ...instance,
          ...(config !== null && typeof config === "object" && !Array.isArray(config)
            ? {
                config: mapFields(
                  config as Record<string, unknown>,
                  providerSecretFields.get(instance.driver) ?? [],
                  (field, serverHost) =>
                    `provider-config-${encode(instanceId)}-${encode(instance.driver)}-${encode(field)}` +
                    (serverHost === null ? "" : `-${encode(serverHost)}`),
                ),
              }
            : {}),
          ...(instance.environment
            ? { environment: mapEnvironment(instanceId, instance.environment) }
            : {}),
        },
      ];
    }),
  );

  const sourceControlHosts = Object.fromEntries(
    Object.entries(settings.sourceControlHosts).map(([kind, fields]) => [
      kind,
      mapFields(fields, SOURCE_CONTROL_HOST_SECRET_FIELDS.get(kind) ?? [], (field, serverHost) =>
        sourceControlHostSecretName({ kind, field, serverHost }),
      ),
    ]),
  ) as ServerSettings["sourceControlHosts"];

  const usageLimitSources = Object.fromEntries(
    Object.entries(settings.usageLimitSources).map(([id, source]) => [
      id,
      mapFields(
        source,
        usageLimitSecretFields,
        (field, serverHost) =>
          `usage-limit-source-${encode(id)}` +
          (field === "managementKey" && serverHost === null
            ? ""
            : `-${encode(field)}${serverHost === null ? "" : `-${encode(serverHost)}`}`),
      ),
    ]),
  ) as ServerSettings["usageLimitSources"];

  return {
    ...settings,
    notifications: {
      ...settings.notifications,
      webhooks: settings.notifications.webhooks.map((channel) => ({
        ...channel,
        secret: decodeSecretValue(
          mapFields(channel, ["secret"], () => `notifications.webhook.${encode(channel.id)}.secret`)
            .secret,
        ),
      })),
    },
    modelServices: Object.fromEntries(
      Object.entries(settings.modelServices).map(([id, service]) => {
        const mapped = mapModelService(
          id,
          mapFields(service, modelServiceSecretFields, (field, header) =>
            modelServiceSecretName(id, field, header),
          ) as ModelServiceConfig,
        );
        if (!service.staticChannels) return [id, mapped];
        const staticChannels = service.staticChannels.map((channel) =>
          mapFields(channel, channelSecretFields, (field) =>
            channelSecretName(id, channel.id, field),
          ),
        );
        return [id, { ...mapped, staticChannels }];
      }),
    ) as ServerSettings["modelServices"],
    providerInstances,
    sourceControlHosts,
    usageLimitSources,
  };
}

function mapModelServiceDriverSecrets(
  id: string,
  service: ModelServiceConfig,
  map: (secret: SettingsSecret) => SecretValue,
): ModelServiceConfig {
  const driver = service.driver;
  if (!driver || !Predicate.isObject(driver.secrets)) return service;
  let changed = false;
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(driver.secrets)) {
    if (isSecretReference(value) || typeof value !== "string") {
      secrets[key] = value;
      continue;
    }
    const result = map({
      secretName: modelServiceDriverSecretName(id, driver.kind, key),
      kind: "field",
      value,
      redacted: value === SECRET_REDACTED,
      sensitive: true,
    });
    const next = result.redacted ? SECRET_REDACTED : result.value;
    if (next !== value) changed = true;
    secrets[key] = next;
  }
  return changed
    ? { ...service, driver: { ...driver, secrets: secrets as ModelServiceDriverSecrets } }
    : service;
}

function mapModelServiceDriverSecretValues(
  id: string,
  service: ModelServiceConfig,
  map: (value: SettingsSecretValue, secretName: string) => SettingsSecretValue,
): ModelServiceConfig {
  const driver = service.driver;
  if (!driver || !Predicate.isObject(driver.secrets)) return service;
  let changed = false;
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(driver.secrets)) {
    const mapped =
      typeof value === "string" || isSecretReference(value)
        ? map(value, modelServiceDriverSecretName(id, driver.kind, key))
        : value;
    if (mapped !== value) changed = true;
    secrets[key] = mapped;
  }
  return changed
    ? { ...service, driver: { ...driver, secrets: secrets as ModelServiceDriverSecrets } }
    : service;
}

export function mapSettingsSecretValues(
  settings: ServerSettings,
  map: (value: SettingsSecretValue, secretName: string) => SettingsSecretValue,
): ServerSettings {
  const mapValue = (value: unknown, secretName: string) =>
    typeof value === "string" || isSecretReference(value) ? map(value, secretName) : value;
  return mapSecretFieldGroups(
    settings,
    (fields, secretFields, name) => {
      const next = { ...fields };
      for (const field of secretFields) {
        if (!(field in next)) continue;
        const value = next[field];
        next[field] =
          value !== null &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          !isSecretReference(value)
            ? Object.fromEntries(
                Object.entries(value).map(([serverHost, entry]) => [
                  serverHost,
                  mapValue(entry, name(field, serverHost.trim().toLowerCase())),
                ]),
              )
            : mapValue(value, name(field, null));
      }
      return next;
    },
    undefined,
    (id, service) => mapModelServiceDriverSecretValues(id, service, map),
  );
}

export function withoutRemovedSecretProviderReferences(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const removed = new Set(
    Object.keys(current.secretProviders).filter((id) => !Object.hasOwn(next.secretProviders, id)),
  );
  if (removed.size === 0) return next;
  const isRemoved = (value: unknown) => isSecretReference(value) && removed.has(value.provider);
  const fields = mapSettingsSecretValues(next, (value) => (isRemoved(value) ? "" : value));
  return {
    ...fields,
    providerInstances: Object.fromEntries(
      Object.entries(fields.providerInstances).map(([instanceId, instance]) => [
        instanceId,
        instance.environment?.some((variable) => isRemoved(variable.value))
          ? {
              ...instance,
              environment: instance.environment.filter((variable) => !isRemoved(variable.value)),
            }
          : instance,
      ]),
    ),
  };
}

/** A URL in the form two spellings of one address share: `URL` normalization, no trailing slash on the path. */
const destination = (url: unknown) => {
  if (typeof url !== "string" || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.href;
};

export function invalidStaticChannelMask(
  previous: ModelServiceConfig | undefined,
  service: ModelServiceConfig,
): boolean {
  const retained = service.staticChannels?.filter((channel) => channel.apiKey === SECRET_REDACTED);
  if (!retained?.length) return false;
  if (
    !previous?.staticChannels ||
    destination(previous.baseUrl) !== destination(service.baseUrl) ||
    (previous.modelsPath ?? "") !== (service.modelsPath ?? "")
  )
    return true;
  const ids = new Set(previous.staticChannels.map((channel) => channel.id));
  if (retained.some((channel) => !ids.has(channel.id))) return true;
  const destinations = new Set([
    destination(previous.baseUrl),
    ...previous.models.map((model) => destination(model.baseUrl ?? previous.baseUrl)),
  ]);
  return service.models.some(
    (model) => !destinations.has(destination(model.baseUrl ?? service.baseUrl)),
  );
}

/** Per provider driver, the config field holding a secret and the one naming where it is sent. */
const providerSecretDestinations = new Map<string, readonly [secret: string, url: string]>([
  [openCodeClient.driverKind, ["serverPassword", "serverUrl"]],
]);

function savedHeader(headers: Readonly<Record<PropertyKey, unknown>>, key: string): unknown {
  if (Object.hasOwn(headers, key)) return headers[key];
  const lower = key.trim().toLowerCase();
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().toLowerCase() === lower) return value;
  }
  return undefined;
}

function clearRetainedHeaders<T>(headers: T, saved: unknown): T {
  if (!Predicate.isObject(headers)) return headers;
  const previous: Readonly<Record<PropertyKey, unknown>> = Predicate.isObject(saved) ? saved : {};
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (retainsSavedSecret(value, savedHeader(previous, key))) {
      next[key] = "";
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return (changed ? next : headers) as T;
}

function clearRetainedDriverSecrets<T>(driver: T, saved: unknown): T {
  if (!Predicate.isObject(driver) || !Predicate.isObject(driver.secrets)) return driver;
  const previous: Readonly<Record<PropertyKey, unknown>> =
    Predicate.isObject(saved) && Predicate.isObject(saved.secrets) ? saved.secrets : {};
  let changed = false;
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(driver.secrets)) {
    if (retainsSavedSecret(value, previous[key])) {
      secrets[key] = "";
      changed = true;
    } else {
      secrets[key] = value;
    }
  }
  return (changed ? { ...driver, secrets } : driver) as T;
}

/**
 * `next` with a kept secret cleared when the address it is sent to changed: a saved secret goes
 * only to the address it was saved for. A newly entered secret stays.
 */
export function withoutRedirectedSecrets(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const rebound = <T extends object>(
    entry: T,
    previous: object | null | undefined,
    secret: string,
    url: string,
  ): T => {
    if (previous === null || previous === undefined) return entry;
    const fields = entry as Readonly<Record<string, unknown>>;
    const saved = previous as Readonly<Record<string, unknown>>;
    return destination(saved[url]) !== destination(fields[url]) &&
      retainsSavedSecret(fields[secret], saved[secret])
      ? { ...entry, [secret]: "" }
      : entry;
  };
  return {
    ...next,
    providerInstances: Object.fromEntries(
      Object.entries(next.providerInstances).map(([instanceId, instance]) => {
        const fields = providerSecretDestinations.get(instance.driver);
        const previous = current.providerInstances[instanceId as ProviderInstanceId];
        return [
          instanceId,
          fields !== undefined &&
          previous?.driver === instance.driver &&
          Predicate.isObject(instance.config) &&
          Predicate.isObject(previous.config)
            ? { ...instance, config: rebound(instance.config, previous.config, ...fields) }
            : instance,
        ];
      }),
    ) as ServerSettings["providerInstances"],
    usageLimitSources: Object.fromEntries(
      Object.entries(next.usageLimitSources).map(([id, source]) => [
        id,
        rebound(
          source,
          current.usageLimitSources[id as UsageLimitSourceId],
          "managementKey",
          "url",
        ),
      ]),
    ) as ServerSettings["usageLimitSources"],
    modelServices: Object.fromEntries(
      Object.entries(next.modelServices).map(([id, service]) => {
        const previous = current.modelServices[id as ModelServiceId];
        if (previous === undefined) return [id, service];
        let updated = service;
        if (
          destination(previous.baseUrl) !== destination(service.baseUrl) &&
          retainsSavedSecret(service.apiKey, previous.apiKey)
        ) {
          updated = { ...updated, apiKey: "" };
        }
        if (destination(previous.baseUrl) !== destination(service.baseUrl)) {
          const headers = clearRetainedHeaders(updated.headers, previous.headers);
          if (headers !== updated.headers) updated = { ...updated, headers };
        }
        if (previous.driver?.kind !== service.driver?.kind) {
          if (retainsSavedSecret(updated.apiKey, previous.apiKey)) {
            updated = { ...updated, apiKey: "" };
          }
          const headers = clearRetainedHeaders(updated.headers, previous.headers);
          if (headers !== updated.headers) updated = { ...updated, headers };
          const driver = clearRetainedDriverSecrets(updated.driver, previous.driver);
          if (driver !== undefined && driver !== updated.driver) {
            updated = { ...updated, driver };
          }
        }
        return [id, updated];
      }),
    ) as ServerSettings["modelServices"],
  };
}
