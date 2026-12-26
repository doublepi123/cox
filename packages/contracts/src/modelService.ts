import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ModelCapabilities } from "./model.ts";
import { ModelTokenPrice } from "./modelTokenPrice.ts";
export { ModelTokenPrice } from "./modelTokenPrice.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

import {
  ModelServiceId,
  ModelServicePriority,
  ModelServiceSchedulingPolicy,
  ModelServiceStickyTtlMs,
} from "./modelServiceBinding.ts";
export {
  ModelServiceId,
  ModelServiceBinding,
  ModelServiceModelRef,
  ModelServiceSource,
  ModelServiceSchedulingPolicy,
  ModelServicePriority,
  ModelServiceStickyTtlMs,
} from "./modelServiceBinding.ts";

export const ModelServiceProtocol = Schema.Literals([
  "openai-responses",
  "openai-chat",
  "anthropic-messages",
  "gemini",
]);
export type ModelServiceProtocol = typeof ModelServiceProtocol.Type;

export const ModelServiceEncryptedReasoningReplay = Schema.Literals(["preserve", "omit"]);
export type ModelServiceEncryptedReasoningReplay = typeof ModelServiceEncryptedReasoningReplay.Type;

const validModelServiceUrl = (value: string): boolean | string => {
  try {
    const url = new URL(value);
    return (
      (["https:", "http:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash) ||
      "Use an HTTP(S) base URL without credentials, query or fragment."
    );
  } catch {
    return "Use an HTTP(S) base URL without credentials, query or fragment.";
  }
};

export const ModelServiceBaseUrl = TrimmedNonEmptyString.check(
  Schema.makeFilter(validModelServiceUrl),
);

const ModelServiceConfigBaseUrl = TrimmedString.check(
  Schema.makeFilter((value) => value === "" || validModelServiceUrl(value)),
);

export const ModelServiceModel = Schema.Struct({
  id: TrimmedNonEmptyString,
  available: Schema.optionalKey(Schema.Boolean),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  baseUrl: Schema.optionalKey(ModelServiceBaseUrl),
  protocols: Schema.optionalKey(Schema.Array(ModelServiceProtocol)),
  capabilities: Schema.NullOr(ModelCapabilities).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  supportsTools: Schema.optionalKey(Schema.Boolean),
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  inputModalities: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  outputModalities: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  supportsReasoning: Schema.optionalKey(Schema.Boolean),
  price: Schema.optionalKey(ModelTokenPrice),
  modelsDevPrice: Schema.optionalKey(ModelTokenPrice),
  encryptedReasoningReplay: Schema.optionalKey(ModelServiceEncryptedReasoningReplay),
  source: Schema.optionalKey(Schema.Literals(["discovered", "manual"])),
});
export type ModelServiceModel = typeof ModelServiceModel.Type;

const boundedInteger = (minimum: number, maximum: number, fallback: number) =>
  Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(minimum),
    Schema.isLessThanOrEqualTo(maximum),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(fallback)));

export const ModelServiceRecovery = Schema.Struct({
  retryEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  retryOn429: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  retryNonTransientErrors: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  retryToolRequests: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  hedgeEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  hedgeDelayMs: boundedInteger(100, 600_000, 30_000),
  reasoningHedgeDelayMs: boundedInteger(100, 600_000, 60_000),
  maxAttempts: boundedInteger(1, 100, 12),
  budgetMs: boundedInteger(100, 1_800_000, 600_000),
  responseHeadersTimeoutMs: boundedInteger(100, 1_800_000, 300_000),
  maxConcurrent: boundedInteger(1, 10, 5),
});
export type ModelServiceRecovery = typeof ModelServiceRecovery.Type;
export const DEFAULT_MODEL_SERVICE_RECOVERY = Schema.decodeSync(ModelServiceRecovery)({});

const MODEL_SERVICE_PLUGIN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const ModelServicePluginId = Schema.String.check(Schema.isPattern(MODEL_SERVICE_PLUGIN_ID_PATTERN));
const ModelServiceAuthHeaderMode = Schema.Literals(["default", "bearer", "x-api-key"]);

export const ModelServiceDriver = Schema.Struct({
  kind: TrimmedNonEmptyString,
  config: Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  secrets: Schema.Record(Schema.String, SettingsSecretValue).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type ModelServiceDriver = typeof ModelServiceDriver.Type;

const MODEL_SERVICE_CHANNEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const ModelServiceChannelId = TrimmedNonEmptyString.check(
  Schema.isPattern(MODEL_SERVICE_CHANNEL_ID_PATTERN),
);
export type ModelServiceChannelId = typeof ModelServiceChannelId.Type;

export const ModelServiceStaticChannel = Schema.Struct({
  id: ModelServiceChannelId,
  name: TrimmedNonEmptyString,
  apiKey: TrimmedNonEmptyString.pipe(Schema.annotateKey({ settingsSecret: true })),
  group: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ModelServiceStaticChannel = typeof ModelServiceStaticChannel.Type;

export const ModelServiceStaticChannels = Schema.NonEmptyArray(ModelServiceStaticChannel).check(
  Schema.makeFilter(
    (channels) =>
      new Set(channels.map((channel) => channel.id)).size === channels.length ||
      "Channel IDs must be unique.",
  ),
);
export type ModelServiceStaticChannels = typeof ModelServiceStaticChannels.Type;

export const ModelServiceChannelOverride = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  priority: Schema.optionalKey(ModelServicePriority),
});
export type ModelServiceChannelOverride = typeof ModelServiceChannelOverride.Type;

const ModelServiceFields = Schema.Struct({
  name: TrimmedNonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
    Schema.withDecodingDefault(Effect.succeed(0)),
  ),
  baseUrl: ModelServiceConfigBaseUrl.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  apiKey: Schema.optionalKey(TrimmedString).pipe(Schema.annotateKey({ settingsSecret: true })),
  headers: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  authHeaderMode: Schema.optionalKey(ModelServiceAuthHeaderMode),
  driver: Schema.optionalKey(ModelServiceDriver),
  protocol: Schema.optionalKey(ModelServiceProtocol),
  protocols: Schema.optionalKey(Schema.NonEmptyArray(ModelServiceProtocol)),
  modelsPath: Schema.optionalKey(TrimmedString),
  models: Schema.Array(ModelServiceModel).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  discoveredAt: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  encryptedReasoningReplay: Schema.optionalKey(ModelServiceEncryptedReasoningReplay),
  recovery: ModelServiceRecovery.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_MODEL_SERVICE_RECOVERY)),
  ),
  schedulingPolicy: Schema.optionalKey(ModelServiceSchedulingPolicy),
  stickyTtlMs: Schema.optionalKey(ModelServiceStickyTtlMs),
  quotaThreshold: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
  ),
  channelOverrides: Schema.optionalKey(
    Schema.Record(ModelServiceChannelId, ModelServiceChannelOverride),
  ),
  staticChannels: Schema.optionalKey(ModelServiceStaticChannels),
});
const retiredCredential = Schema.String.check(Schema.makeFilter((key) => key === "authCommand"));
export const ModelServiceConfig = ModelServiceFields.rebuild(
  Schema.StructWithRest(ModelServiceFields, [Schema.Record(retiredCredential, Schema.Never)]).ast,
).check(
  Schema.makeFilter((service) => {
    const hasDriver = service.driver !== undefined;
    const hasProtocol = service.protocol !== undefined;
    const hasProtocols = service.protocols !== undefined;
    const hasStaticChannels = service.staticChannels !== undefined;
    return (
      (service.baseUrl !== "" || hasDriver) &&
      (hasDriver ? !(hasProtocol && hasProtocols) : hasProtocol !== hasProtocols) &&
      (!hasDriver || !hasStaticChannels)
    );
  }),
);
export type ModelServiceConfig = typeof ModelServiceConfig.Type;

export const ModelServicePluginOption = Schema.Struct({
  value: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  badge: Schema.optionalKey(Schema.String),
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type ModelServicePluginOption = typeof ModelServicePluginOption.Type;

export const ModelServicePluginField = Schema.Struct({
  type: Schema.Literals(["string", "boolean", "integer", "number", "array"]),
  widget: Schema.optionalKey(Schema.Literals(["multi-select", "ordered-list"])),
  optionsSource: Schema.optionalKey(Schema.Literal("dynamic")),
  section: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  placeholder: Schema.optionalKey(Schema.String),
  secret: Schema.optionalKey(Schema.Boolean),
  visibleWhen: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean, Schema.Number])),
  ),
  order: Schema.optionalKey(Schema.Number),
  enum: Schema.optionalKey(Schema.Array(Schema.String)),
  enumOptions: Schema.optionalKey(Schema.Array(ModelServicePluginOption)),
  dependsOn: Schema.optionalKey(Schema.Array(Schema.String)),
  default: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Boolean, Schema.Number, Schema.Array(Schema.String)]),
  ),
});
export type ModelServicePluginField = typeof ModelServicePluginField.Type;

const ModelServicePluginPermissions = Schema.Struct({
  allowedHosts: Schema.Array(Schema.String),
  allowedEnv: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});

const ModelServicePluginConfigSchema = Schema.Struct({
  type: Schema.Literal("object"),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  properties: Schema.Record(Schema.String, ModelServicePluginField),
});

const ModelServiceConnectionFieldMode = Schema.Literals(["hidden", "optional", "required"]);
export const ModelServiceConnectionFields = Schema.Struct({
  baseUrl: Schema.optionalKey(ModelServiceConnectionFieldMode),
  modelsPath: Schema.optionalKey(ModelServiceConnectionFieldMode),
  protocols: Schema.optionalKey(ModelServiceConnectionFieldMode),
  headers: Schema.optionalKey(ModelServiceConnectionFieldMode),
});
export type ModelServiceConnectionFields = typeof ModelServiceConnectionFields.Type;

export const ModelServicePluginChannelQuota = Schema.Struct({
  usedPercent: Schema.optionalKey(Schema.Number),
  exhausted: Schema.optionalKey(Schema.Boolean),
  detail: Schema.optionalKey(Schema.String),
  resetsAt: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  overageAllowed: Schema.optionalKey(Schema.Boolean),
  poolId: Schema.optionalKey(Schema.String),
});
export type ModelServicePluginChannelQuota = typeof ModelServicePluginChannelQuota.Type;

export const ModelServicePluginChannel = Schema.Struct({
  id: ModelServiceChannelId,
  name: Schema.String,
  group: Schema.optionalKey(Schema.String),
  models: Schema.Array(ModelServiceModel),
  baseUrl: Schema.optionalKey(ModelServiceBaseUrl),
  defaultEnabled: Schema.optionalKey(Schema.Boolean),
  defaultPriority: Schema.optionalKey(Schema.Number),
  quota: Schema.optionalKey(ModelServicePluginChannelQuota),
  cooldownUntil: Schema.optionalKey(Schema.Number),
});
export type ModelServicePluginChannel = typeof ModelServicePluginChannel.Type;

const modelServicePluginInfoFields = {
  id: ModelServicePluginId,
  name: Schema.String,
  permissions: ModelServicePluginPermissions,
  capabilities: Schema.Array(Schema.String),
  configSchema: Schema.optionalKey(ModelServicePluginConfigSchema),
  connectionFields: Schema.optionalKey(ModelServiceConnectionFields),
};

export const ModelServicePluginInfo = Schema.Struct(modelServicePluginInfoFields);
export type ModelServicePluginInfo = typeof ModelServicePluginInfo.Type;

export const ModelServicePluginManifest = Schema.Struct({
  id: modelServicePluginInfoFields.id,
  name: modelServicePluginInfoFields.name,
  command: Schema.String,
  args: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  permissions: modelServicePluginInfoFields.permissions,
  capabilities: modelServicePluginInfoFields.capabilities,
  configSchema: modelServicePluginInfoFields.configSchema,
  connectionFields: modelServicePluginInfoFields.connectionFields,
});
export type ModelServicePluginManifest = typeof ModelServicePluginManifest.Type;

export const ModelServicePluginInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("list"),
  }),
  Schema.Struct({
    action: Schema.Literal("config.options"),
    serviceId: ModelServiceId,
    field: TrimmedNonEmptyString,
    dependencies: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Array(Schema.String)]),
      ),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("channels.discover"),
    serviceId: ModelServiceId,
  }),
  Schema.Struct({
    action: Schema.Literals(["auth.status", "auth.loginBegin", "auth.loginComplete"]),
    serviceId: ModelServiceId,
    code: Schema.optionalKey(Schema.String),
  }),
]);
export type ModelServicePluginInput = typeof ModelServicePluginInput.Type;

export const ModelServicePluginAuthSummary = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  site: Schema.optionalKey(Schema.String),
  availableChannels: Schema.optionalKey(Schema.Number),
  totalChannels: Schema.optionalKey(Schema.Number),
});
export type ModelServicePluginAuthSummary = typeof ModelServicePluginAuthSummary.Type;

export const ModelServicePluginAuth = Schema.Struct({
  status: Schema.Literals(["authenticated", "expired", "unauthenticated", "pending"]),
  requiresCode: Schema.optionalKey(Schema.Boolean),
  expiresAt: Schema.optionalKey(Schema.String),
  verificationUrl: Schema.optionalKey(Schema.String),
  userCode: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(ModelServicePluginAuthSummary),
});
export type ModelServicePluginAuth = typeof ModelServicePluginAuth.Type;

export const ModelServicePluginResult = Schema.Struct({
  options: Schema.optionalKey(Schema.Array(ModelServicePluginOption)),
  plugins: Schema.optionalKey(Schema.Array(ModelServicePluginInfo)),
  channels: Schema.optionalKey(Schema.Array(ModelServicePluginChannel)),
  auth: Schema.optionalKey(ModelServicePluginAuth),
});
export type ModelServicePluginResult = typeof ModelServicePluginResult.Type;

export const ModelServiceDiscoveryInput = Schema.Struct({
  serviceId: ModelServiceId,
  metadataOnly: Schema.optionalKey(Schema.Boolean),
  metadataModelIds: Schema.optionalKey(Schema.NonEmptyArray(TrimmedNonEmptyString)),
  preview: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter((input) =>
    input.metadataOnly === true ? input.preview !== true : input.metadataModelIds === undefined,
  ),
);
export type ModelServiceDiscoveryInput = typeof ModelServiceDiscoveryInput.Type;
export const ModelServiceDiscoveryResult = Schema.Struct({
  models: Schema.Array(ModelServiceModel),
  discoveredAt: Schema.String,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  fingerprint: TrimmedNonEmptyString,
});
export type ModelServiceDiscoveryResult = typeof ModelServiceDiscoveryResult.Type;

export const ModelServiceImportInput = Schema.Struct({
  serviceId: ModelServiceId,
  fingerprint: TrimmedNonEmptyString,
  models: Schema.Array(ModelServiceModel),
  discoveredAt: Schema.String,
});
export type ModelServiceImportInput = typeof ModelServiceImportInput.Type;

export const ModelServiceTestInput = Schema.Struct({
  serviceId: ModelServiceId,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  modelId: TrimmedNonEmptyString,
});
export type ModelServiceTestInput = typeof ModelServiceTestInput.Type;
export const ModelServiceTestResult = Schema.Struct({
  modelId: TrimmedNonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ok: Schema.Boolean,
  protocol: Schema.NullOr(ModelServiceProtocol),
  durationMs: Schema.Number,
  message: Schema.NullOr(Schema.String),
});
export type ModelServiceTestResult = typeof ModelServiceTestResult.Type;

export const OmoRoleName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  Schema.makeFilter((name) => !["__proto__", "prototype", "constructor"].includes(name)),
);
const isOmoRoleName = Schema.is(OmoRoleName);
export const OMO_REASONING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export const OmoReasoningLevel = Schema.Literals(OMO_REASONING_LEVELS);
export type OmoReasoningLevel = typeof OmoReasoningLevel.Type;
export const OmoRoleReasoning = Schema.Record(
  Schema.String,
  Schema.Union([Schema.Literal(""), OmoReasoningLevel]),
).check(Schema.makeFilter((roles) => Object.keys(roles).every(isOmoRoleName)));
export class ModelServiceError extends Schema.TaggedError<ModelServiceError>()(
  "ModelServiceError",
  {
    detail: Schema.String,
    status: Schema.optionalKey(Schema.Literals([400, 422, 501, 502, 503])),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
