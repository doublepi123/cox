import {
  ModelServiceError,
  OmoReasoningLevel,
  type ModelServiceBinding,
  type ModelServiceConfig,
  type ModelServiceProtocol,
  type ModelServiceSource,
  type ProviderInstanceConfigMap,
  type ProviderInstanceId,
  ProviderSessionId,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
  type UsageChannelFailure,
} from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  isModelServiceTargetCompatible,
  MODEL_SERVICE_AGENT_DRIVERS,
  modelServiceAgentProtocol,
  modelServiceAgentCapabilities,
  modelServiceDefaultRuntimeId,
  modelServiceLogicalId,
  modelServiceModelSlug,
  modelServiceProtocols,
  modelServiceReasoningDescriptor,
  modelServiceRouteCandidates,
  modelServiceSourceLabels,
  modelServiceSources,
  modelServiceTargetName,
  modelServiceTargets,
  resolveModelServiceSelectionTarget,
  resolveModelServiceTarget,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";
import { resolveOmpAutoRoles } from "@t3tools/shared/ompAutoRoles";
import { updateOmpConfigFile } from "./ompConfig.ts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Pull from "effect/Pull";
import * as Settings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import { modelServiceEndpoint } from "./discovery.ts";
import { ModelServicePlugins } from "./plugins.ts";
import { prepareRoute, type PreparedRoute } from "./pluginRouting.ts";
import { openProtocolBridge } from "./ProtocolBridge.ts";
import {
  modelServiceCandidateProtocols,
  modelServiceUpstreamProtocol,
} from "./upstreamProtocol.ts";
import { makeModelServiceStreamMonitor, ModelServiceStreamError } from "./streamIntegrity.ts";
import { chatResponseOutput } from "./responseOutput.ts";
import {
  limitAnthropicRequestOutput,
  modelServiceRequestBody,
  modelServiceRequestOutputBudget,
  normalizedGeminiRequest,
  withoutEncryptedReasoning,
  withoutForcedToolThinking,
  withoutForcedToolChoice,
} from "./requestCompatibility.ts";
import {
  anthropicRecoveryHint,
  parseUpstreamError,
  upstreamErrorDetails,
  upstreamContextOverflow,
} from "./upstreamError.ts";
import {
  modelServiceHasReasoning,
  modelServiceStreamEvent,
  modelServiceResponseIsValid,
} from "./responseProgress.ts";
import {
  ModelServiceRequestFailure,
  ModelServiceRequestCancelled,
  recoverModelServiceRequest,
  retryAfterMilliseconds,
  isRetryableModelServiceError,
  type ModelServiceRecoveryLoad,
  type RecoveryProgress,
} from "./recovery.ts";
import { makeRecoveryTracker } from "./recoveryTracker.ts";
import { compatibleRoutes, hasUpstreamTools } from "./routeEligibility.ts";
import { makeRouteHealth, routeFailure } from "./routeHealth.ts";
import {
  channelCredentials,
  channelLabel,
  channelRouteId,
  expandChannels,
} from "./channelRoutes.ts";
import { makeChannelScheduler } from "./channelScheduler.ts";
import { makeRouteUsage } from "./routeUsage.ts";
import { ChildProcessSpawner } from "effect/process";
import * as NetAddress from "effect/net/NetAddress";
import { isLoopbackAddress, timingSafeEqualUtf8 } from "../auth/utils.ts";
import { modelServiceRequestRouting } from "./requestRouting.ts";
import { makeModelServiceResponseStream, withResponseModel } from "./anthropicResponseModel.ts";
import { parse as parseTomlText, stringify as stringifyTomlValue } from "smol-toml";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServer,
  HttpServerResponse,
} from "effect/http";
import type { GatewayGenerate, GatewayGeneration, GatewayReply } from "./agentGeneration.ts";
import { optionalFieldsIn, unsupportedOptionalFields } from "./generationCompatibility.ts";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as ByteSize from "effect/ByteSize";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const API_NAMES: Record<ModelServiceProtocol, string> = {
  "openai-chat": "openai-completions",
  "openai-responses": "openai-responses",
  "anthropic-messages": "anthropic-messages",
  gemini: "google-generative-ai",
};
const SDK_PACKAGES: Record<ModelServiceProtocol, string> = {
  "openai-chat": "@ai-sdk/openai-compatible",
  "openai-responses": "@ai-sdk/openai",
  "anthropic-messages": "@ai-sdk/anthropic",
  gemini: "@ai-sdk/google",
};
const FORCED_TOOL_CHOICE_REJECTING_MODEL_ID =
  /^claude-(?:(?:fable|mythos)(?:-|$)|(?:opus|sonnet)-5[.-]5(?:[.-]|$))/i;
const ADAPTIVE_THINKING_MODEL_ID =
  /^claude-(?:(?:opus|sonnet)-4[.-][6-9]|(?:opus|sonnet|haiku|fable|mythos)-[5-9])(?:[.-]|$)/i;
const ADAPTIVE_THINKING_DISPLAY_MODEL_ID =
  /^claude-(?:opus-4[.-][7-9]|(?:opus|sonnet|haiku|fable|mythos)-[5-9])(?:[.-]|$)/i;
const PREFIX = "/api/model-gateway";
const CLAUDE_RESPONSE_HEADERS_DEADLINE_MS = 300_000;
const CLIENT_DEADLINE_MARGIN_MS = 10_000;
const MAX_RESTRICTED_RESPONSE_BYTES = 256 * 1024;
const isModelServiceError = Schema.is(ModelServiceError);
const isOmoReasoningLevel = Schema.is(OmoReasoningLevel);
const decodeRestrictedJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const parseRestrictedJson = (
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  const parsed = decodeRestrictedJson(text);
  return Option.isSome(parsed)
    ? { ok: true as const, value: parsed.value }
    : { ok: false as const };
};
const isLoopbackHostname = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  if (!host.startsWith("127.")) return false;
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};
const isAllowedUpstreamUrl = (value: string): boolean => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isLoopbackHostname(url.hostname);
};
const sameModelServiceRoute = (
  current: ModelServiceConfig,
  selected: ModelServiceConfig,
): boolean =>
  current.enabled === true &&
  current.baseUrl === selected.baseUrl &&
  current.apiKey === selected.apiKey &&
  Equal.equals(current.staticChannels, selected.staticChannels) &&
  Equal.equals(current.channelOverrides, selected.channelOverrides) &&
  Equal.equals(current.headers, selected.headers) &&
  Equal.equals(modelServiceProtocols(current), modelServiceProtocols(selected)) &&
  Equal.equals(current.driver, selected.driver) &&
  current.authHeaderMode === selected.authHeaderMode;
const readRejectedBody = <E>(stream: Stream.Stream<Uint8Array, E>) => {
  let errorBytes = 0;
  return stream.pipe(
    Stream.takeUntil(
      (chunk) => {
        errorBytes += chunk.length;
        return errorBytes > 16384;
      },
      { excludeLast: true },
    ),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (body, chunk) => body + chunk,
    ),
    Effect.timeout("5 seconds"),
    Effect.match({
      onFailure: () => ({ kind: "unreadable", value: undefined }),
      onSuccess: (text) => {
        if (errorBytes > 16384) return { kind: "too_large", value: undefined };
        if (!text.trim()) return { kind: "empty", value: undefined };
        const parsed = parseRestrictedJson(text);
        return parsed.ok
          ? { kind: "json", value: parsed.value }
          : { kind: "non_json", value: text };
      },
    }),
  );
};
const readRestrictedText = Effect.fn("readRestrictedText")(function* <E>(
  stream: Stream.Stream<Uint8Array, E>,
) {
  let total = 0;
  let exceeded = false;
  const chunks: Uint8Array[] = [];
  yield* stream.pipe(
    Stream.takeUntil(
      (chunk) => {
        total += chunk.byteLength;
        if (total > MAX_RESTRICTED_RESPONSE_BYTES) {
          exceeded = true;
          return true;
        }
        chunks.push(chunk);
        return false;
      },
      { excludeLast: true },
    ),
    Stream.runDrain,
  );
  if (exceeded) return { exceeded: true as const, text: "" };
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    exceeded: false as const,
    text: new TextDecoder("utf-8").decode(merged),
  };
});
const extractRoleModelSlug = (entry: unknown): string | undefined =>
  typeof entry === "string"
    ? entry
    : typeof record(entry).model === "string"
      ? String(record(entry).model)
      : undefined;
const ZERO_TOKEN_STOP_CODE = "cox_model_service_zero_token_stop";
const ZERO_TOKEN_STOP_MESSAGE =
  "The model service completed without generating any content, reasoning or tool calls and reported zero output tokens. Check the service's history reasoning replay compatibility before trying again.";
const incomingProtocol = (pathname: string): ModelServiceProtocol | undefined =>
  pathname === PREFIX + "/v1/responses"
    ? "openai-responses"
    : pathname === PREFIX + "/v1/chat/completions"
      ? "openai-chat"
      : pathname === PREFIX + "/v1/messages" || pathname === PREFIX + "/v1/messages/count_tokens"
        ? "anthropic-messages"
        : /^\/api\/model-gateway\/v1beta\/models\/.+:(?:streamGenerateContent|generateContent)$/.test(
              pathname,
            )
          ? "gemini"
          : undefined;
const gatewayErrorResponse = (
  incoming: ModelServiceProtocol | undefined,
  status: number,
  error: Readonly<Record<string, unknown>>,
) => {
  const type =
    status === 400 || status === 422
      ? "invalid_request_error"
      : status === 401
        ? "authentication_error"
        : status === 403
          ? "permission_error"
          : status === 404
            ? "not_found_error"
            : status === 413
              ? "request_too_large"
              : status === 429
                ? "rate_limit_error"
                : status === 529
                  ? "overloaded_error"
                  : "api_error";
  const googleStatus =
    status === 400 || status === 413 || status === 422
      ? "INVALID_ARGUMENT"
      : status === 401
        ? "UNAUTHENTICATED"
        : status === 403
          ? "PERMISSION_DENIED"
          : status === 404
            ? "NOT_FOUND"
            : status === 429
              ? "RESOURCE_EXHAUSTED"
              : status === 499
                ? "CANCELLED"
                : status === 503 || status === 529
                  ? "UNAVAILABLE"
                  : status === 504
                    ? "DEADLINE_EXCEEDED"
                    : "INTERNAL";
  return HttpServerResponse.jsonUnsafe(
    incoming === "anthropic-messages"
      ? { type: "error", error: { ...error, type } }
      : incoming === "gemini"
        ? {
            error: {
              ...error,
              ...(error.code ? { diagnosticCode: error.code } : {}),
              code: status,
              status: googleStatus,
            },
          }
        : { error: { type, ...error } },
    { status, headers: { "x-should-retry": "false" } },
  );
};
const recoveryFailureResponse = (
  incoming: ModelServiceProtocol | undefined,
  error: ModelServiceRequestFailure,
) =>
  gatewayErrorResponse(incoming, error.status, {
    message: error.detail,
    code: error.code ?? "cox_model_service_recovery_exhausted",
    source: error.source,
    requestId: error.requestId,
    terminationReason: error.terminationReason,
    budgetMs: error.budgetMs,
    elapsedMs: error.elapsedMs,
    attempts: error.attempts,
    lastAttemptFailure: error.lastAttemptFailure,
  });

interface RuntimeBinding {
  readonly persisted: boolean;
  readonly token: string;
  readonly routeProtocols: string;
  readonly binding: ModelServiceBinding;
  readonly driver: string;
  readonly instanceId: ProviderInstanceId;
}

function bindingIsCurrent(current: ServerSettings, runtime: RuntimeBinding): boolean {
  const instance = current.providerInstances[runtime.instanceId];
  if (!instance) return !runtime.persisted;
  return (
    instance.enabled !== false &&
    record(instance.config).enabled !== false &&
    instance.driver === runtime.driver &&
    Equal.equals(instance.modelService, runtime.binding)
  );
}

const isProviderSessionId = Schema.is(ProviderSessionId);

function modelGatewayOrigin(
  address: NetAddress.SocketAddress | undefined,
  fallbackHost: string | undefined,
  fallbackPort: number,
): string {
  if (address !== undefined && NetAddress.isInetAddress(address)) {
    const host = NetAddress.isLoopback(address.address)
      ? NetAddress.formatUrlHostString(NetAddress.formatIp(address.address))
      : "127.0.0.1";
    return `http://${host}:${address.port}`;
  }
  return `http://${fallbackHost === "::1" ? "[::1]" : "127.0.0.1"}:${fallbackPort}`;
}

export class ModelServiceGateway extends Context.Service<
  ModelServiceGateway,
  {
    readonly lifecycle?: ReturnType<typeof makeRecoveryTracker>;
    readonly generate?: GatewayGenerate;
    readonly materialize: (
      settings: ServerSettings,
      instances: ProviderInstanceConfigMap,
    ) => Effect.Effect<ProviderInstanceConfigMap, ModelServiceError>;
    readonly handle: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest | import("effect/Scope").Scope
    >;
  }
>()("cox/modelServices/ModelServiceGateway") {}

export const make = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const crypto = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const bindings = new Map<ProviderInstanceId, RuntimeBinding>();
  const sessionOwners = new Map<string, ProviderInstanceId>();
  const responseStateRoutes = new Map<string, string | null>();
  const loads = new Map<string, ModelServiceRecoveryLoad>();
  const acquireRoute = makeRouteHealth();
  const scheduler = makeChannelScheduler();
  const startUsage = yield* makeRouteUsage(config.baseDir);
  const lifecycle = makeRecoveryTracker();
  const plugins = Option.getOrUndefined(yield* Effect.serviceOption(ModelServicePlugins));
  const server = yield* Effect.serviceOption(HttpServer.HttpServer);
  const origin = modelGatewayOrigin(
    Option.isSome(server) ? server.value.address : undefined,
    config.host,
    config.port,
  );
  const baseUrl = origin.replace(/\/+$/, "") + PREFIX;
  const writeRuntimeText = Effect.fn("ModelServiceGateway.writeRuntimeFile")(function* (
    file: string,
    text: string,
  ) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const previous = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    if (text === previous) return;
    const id = yield* crypto.uuidV4();
    const temporary = `${file}.${id}.tmp`;
    yield* Effect.gen(function* () {
      yield* fs.writeFileString(temporary, text, { mode: 0o600 });
      yield* fs.rename(temporary, file);
    }).pipe(Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
  });
  const write = Effect.fn("ModelServiceGateway.writeRuntimeJsonFile")(function* (
    file: string,
    value: unknown,
  ) {
    yield* writeRuntimeText(file, yield* encode(value));
  });
  const writeYaml = Effect.fn("ModelServiceGateway.writeRuntimeYamlFile")(function* (
    file: string,
    value: unknown,
  ) {
    const { stringify: stringifyYamlValue } = yield* Effect.promise(() => import("yaml"));
    yield* writeRuntimeText(file, stringifyYamlValue(value));
  });
  const materialize = Effect.fn("ModelServiceGateway.materialize")(
    function* (current: ServerSettings, instances: ProviderInstanceConfigMap) {
      const next = { ...instances };
      for (const id of bindings.keys()) if (!instances[id]?.modelService) bindings.delete(id);
      for (const [rawId, instance] of Object.entries(instances)) {
        const binding = instance.modelService;
        if (!binding) continue;
        const id = rawId as ProviderInstanceId;
        if (instance.enabled === false || record(instance.config).enabled === false) {
          bindings.delete(id);
          continue;
        }
        yield* Effect.gen(function* () {
          const sources = modelServiceSources(binding);
          if (
            sources.some((source) => !Object.hasOwn(current.modelServices, source.serviceId)) ||
            !(MODEL_SERVICE_AGENT_DRIVERS as ReadonlyArray<string>).includes(instance.driver)
          ) {
            bindings.delete(id);
            next[id] = {
              ...instance,
              enabled: false,
              config: {
                ...record(instance.config),
                enabled: false,
                modelServiceWarning: "The agent's model service is missing or unsupported.",
              },
            };
            return;
          }
          const showSource = sources.length > 1;
          const targets = modelServiceTargets(current.modelServices, binding);
          const models = targets.filter(isModelServiceTargetCompatible).map((target) => ({
            ...target.model,
            id: target.id,
            name: modelServiceTargetName(target, showSource && binding.routingMode !== "model"),
            serviceId: target.ref.serviceId,
            service: target.service,
            upstreamModel: target.model,
          }));
          const activeModels = models.filter((model) => model.available !== false);
          const unavailableRoles =
            instance.driver === "omo"
              ? [
                  record(instance.config).agentModels,
                  record(instance.config).categoryModels,
                  record(instance.config).agentFallbacks,
                  record(instance.config).categoryFallbacks,
                ].flatMap((roleModels, index) =>
                  Object.entries(record(roleModels)).flatMap(([role, selection]) => {
                    const slugs = Array.isArray(selection) ? selection : [selection];
                    return slugs.flatMap((entry) => {
                      const slug = extractRoleModelSlug(entry);
                      return slug !== "" &&
                        (slug === undefined ||
                          !activeModels.some((model) => `cox/${model.id}` === slug))
                        ? [
                            `${index % 2 === 0 ? "agent" : "category"} ${role} (${slug ?? String(entry)})`,
                          ]
                        : [];
                    });
                  }),
                )
              : [];
          if (activeModels.length === 0) {
            bindings.delete(id);
            next[id] = {
              ...instance,
              enabled: false,
              config: {
                ...record(instance.config),
                enabled: false,
                modelServiceWarning: "No advertised models remain for this model service binding.",
              },
            };
            return;
          }
          const defaultId = modelServiceDefaultRuntimeId(binding);
          const selectedModel =
            activeModels.find((model) => model.id === defaultId) ?? activeModels[0]!;
          const selected = selectedModel.id;
          const service = selectedModel.service;
          const selectedReasoningDescriptor = modelServiceReasoningDescriptor(
            instance.driver,
            selectedModel.capabilities,
          );
          const effectiveDefaultReasoning =
            binding.defaultReasoning &&
            selectedReasoningDescriptor?.options.some(
              (option) => option.id === binding.defaultReasoning,
            )
              ? binding.defaultReasoning
              : undefined;
          const warnings = [
            ...(unavailableRoles.length > 0
              ? [
                  `These OMO role models are no longer advertised: ${unavailableRoles.join(", ")}. Cox preserved the selection so it can be repaired in settings.`,
                ]
              : []),
            ...(showSource && defaultId && !activeModels.some((model) => model.id === defaultId)
              ? [
                  "The agent's configured default model is unavailable. Select an available model or update the default in settings.",
                ]
              : []),
            ...(binding.defaultReasoning &&
            effectiveDefaultReasoning === undefined &&
            selectedModel.capabilities !== null
              ? [
                  `The agent's configured default thinking strength (${binding.defaultReasoning}) is not supported by ${selectedModel.name ?? selected} and was ignored. Choose a supported strength in settings.`,
                ]
              : []),
          ];
          const warning = warnings.join(" ") || undefined;
          const timeoutMs =
            activeModels.reduce(
              (longest, model) => Math.max(longest, model.service.recovery.budgetMs),
              0,
            ) + 30_000;
          const prior = bindings.get(id);
          const routeProtocols =
            (binding.routingMode ?? "legacy") +
            ":" +
            sources
              .map(({ serviceId }) =>
                [
                  serviceId,
                  ...(binding.sources
                    ? modelServiceProtocols(current.modelServices[serviceId]!)
                    : []),
                ].join(":"),
              )
              .toSorted()
              .join(",");
          const token =
            prior?.routeProtocols === routeProtocols ? prior.token : yield* crypto.uuidV4();
          const native = record(instance.config);
          const protocol = modelServiceAgentProtocol(instance.driver, service);
          const multiProtocol =
            new Set(activeModels.flatMap((model) => modelServiceProtocols(model.service))).size > 1;
          const directory = path.join(config.baseDir, "model-services", "runtime", id);
          const runtimeModels = activeModels.map((model) => ({
            slug: modelServiceModelSlug(instance.driver, model.id),
            name: model.name ?? model.id,
            ...(model.capabilities
              ? {
                  capabilities: modelServiceAgentCapabilities(
                    instance.driver,
                    model.capabilities,
                    model.id === selected ? effectiveDefaultReasoning : undefined,
                  ),
                }
              : {}),
          }));
          const environment = [...(instance.environment ?? [])].filter(
            (variable) =>
              variable.name !== "COX_MODEL_SERVICE_KEY" &&
              variable.name !== "COX_MODEL_SERVICE_TIERS" &&
              variable.name !== "COX_MODEL_SERVICE_WARNING" &&
              !(
                instance.driver === "claudeAgent" &&
                variable.name === "CLAUDE_CODE_MAX_OUTPUT_TOKENS"
              ) &&
              !(instance.driver === "omo" && variable.name === "COX_OMO_GATEWAY_TIMEOUT_MS") &&
              !(
                instance.driver === "antigravity" && /^AGY_(?:LLM_)?GATEWAY_/.test(variable.name)
              ) &&
              !(
                instance.driver === "cursorCli" &&
                /^(?:GROK_HOME|GROK_AUTH_PATH|XAI_API_KEY|GROK_CODE_XAI_API_KEY|GROK_DEFAULT_MODEL|GROK_(?:MODELS|XAI_API|CLI_CHAT_PROXY)_[A-Z_]+)$/i.test(
                  variable.name,
                )
              ) &&
              !(
                instance.driver === "fx" &&
                /^FX_(?:HOME|PROVIDER|MODEL|AUTO_UPGRADE)$/i.test(variable.name)
              ),
          );
          environment.push({ name: "COX_MODEL_SERVICE_KEY", value: token, sensitive: true });
          if (warning)
            environment.push({
              name: "COX_MODEL_SERVICE_WARNING",
              value: warning,
              sensitive: false,
            });
          if (instance.driver === "claudeAgent") {
            const maxOutputTokens = showSource ? undefined : selectedModel.maxOutputTokens;
            if (maxOutputTokens)
              environment.push({
                name: "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
                value: String(maxOutputTokens),
                sensitive: false,
              });
            environment.push({ name: "CLAUDE_CODE_MAX_RETRIES", value: "0", sensitive: false });
            environment.push({
              name: "API_TIMEOUT_MS",
              value: String(timeoutMs),
              sensitive: false,
            });
          }
          const additions: Record<string, unknown> = { customModels: runtimeModels };
          if (instance.driver === "antigravity") {
            const gatewayModels = [
              selectedModel,
              ...activeModels.filter((model) => model !== selectedModel),
            ].filter(
              (model) =>
                !model.id.includes(",") &&
                modelServiceUpstreamProtocol(model.service, model.upstreamModel, protocol) !==
                  undefined,
            );
            const gatewayIds = gatewayModels.map((model) => model.id);
            environment.push(
              { name: "AGY_LLM_GATEWAY_URL", value: baseUrl, sensitive: false },
              { name: "AGY_LLM_GATEWAY_API_KEY", value: token, sensitive: true },
              { name: "AGY_LLM_GATEWAY_MODELS", value: gatewayIds.join(","), sensitive: false },
            );
            additions.customModels = gatewayIds.flatMap((id) =>
              runtimeModels.filter((model) => model.slug === id),
            );
            additions.modelServiceManaged = true;
          }
          const agentProtocol = (
            model: (typeof activeModels)[number],
            supported: ReadonlyArray<ModelServiceProtocol>,
          ) =>
            modelServiceCandidateProtocols(model.service, model.upstreamModel).find((candidate) =>
              supported.includes(candidate),
            ) ?? "openai-chat";
          if (instance.driver === "cursorCli") {
            const grokHome = path.join(directory, "grok");
            const configPath = path.join(grokHome, "config.toml");
            const existingText = (yield* fs.exists(configPath))
              ? yield* fs.readFileString(configPath)
              : "";
            const existing = record(
              yield* Effect.try({
                try: () => parseTomlText(existingText) as unknown,
                catch: () =>
                  new ModelServiceError({
                    detail: "Could not parse the existing Grok Build config.toml.",
                  }),
              }),
            );
            const backends = {
              "openai-responses": "responses",
              "anthropic-messages": "messages",
              "openai-chat": "chat_completions",
            } as const;
            yield* writeRuntimeText(
              configPath,
              stringifyTomlValue({
                ...existing,
                models: { ...record(existing.models), default: selected },
                model: Object.fromEntries(
                  activeModels.map((model) => [
                    model.id,
                    {
                      model: model.id,
                      name: model.name ?? model.id,
                      base_url: baseUrl + "/v1",
                      env_key: "COX_MODEL_SERVICE_KEY",
                      api_backend:
                        backends[
                          agentProtocol(model, [
                            "openai-responses",
                            "anthropic-messages",
                            "openai-chat",
                          ]) as keyof typeof backends
                        ],
                      ...(model.capabilities?.contextWindow
                        ? { context_window: model.capabilities.contextWindow }
                        : {}),
                      ...(model.maxOutputTokens
                        ? { max_completion_tokens: model.maxOutputTokens }
                        : {}),
                    },
                  ]),
                ),
              }),
            );
            environment.push(
              { name: "GROK_HOME", value: grokHome, sensitive: false },
              { name: "XAI_API_KEY", value: token, sensitive: true },
            );
            additions.modelServiceManaged = true;
          }
          if (instance.driver === "fx") {
            const fxHome = path.join(directory, "fx");
            const settingsPath = path.join(fxHome, "settings.json");
            const existing = record(
              yield* decode(
                (yield* fs.exists(settingsPath)) ? yield* fs.readFileString(settingsPath) : "{}",
              ),
            );
            const connectionProtocol = {
              "openai-responses": "openai-responses",
              "anthropic-messages": "anthropic-messages",
              "openai-chat": "openai-chat-completions",
            } as const;
            yield* write(settingsPath, {
              ...existing,
              provider: "cox",
              auto_upgrade: false,
              providers: {
                ...record(existing.providers),
                cox: {
                  protocol:
                    connectionProtocol[
                      agentProtocol(selectedModel, [
                        "openai-responses",
                        "anthropic-messages",
                        "openai-chat",
                      ]) as keyof typeof connectionProtocol
                    ],
                  base_url: baseUrl + "/v1",
                  auth: { type: "bearer", env: "COX_MODEL_SERVICE_KEY" },
                  model_metadata: Object.fromEntries(
                    activeModels.map((model) => {
                      const contextWindow = model.capabilities?.contextWindow;
                      return [
                        model.id,
                        {
                          supports_tool_use: true,
                          ...(model.capabilities?.supportsImages ? { supports_vision: true } : {}),
                          ...(contextWindow ? { context_window: contextWindow } : {}),
                          ...(model.maxOutputTokens &&
                          (!contextWindow || model.maxOutputTokens < contextWindow)
                            ? { max_output_tokens: model.maxOutputTokens }
                            : {}),
                        },
                      ];
                    }),
                  ),
                },
              },
              models: { ...record(existing.models), cox: selected },
            });
            environment.push(
              { name: "FX_HOME", value: fxHome, sensitive: false },
              { name: "FX_AUTO_UPGRADE", value: "0", sensitive: false },
            );
          }
          if (instance.driver === "codex" || instance.driver === "claudeAgent") {
            additions.baseUrl = baseUrl + "/v1";
            additions.apiKey = token;
          }
          if (instance.driver === "codex") {
            const catalog = path.join(directory, "codex-models.json");
            yield* write(catalog, {
              models: models.map((model, index) => {
                const descriptors = modelServiceAgentCapabilities(
                  "codex",
                  model.capabilities,
                  model.id === selected ? effectiveDefaultReasoning : undefined,
                )?.optionDescriptors;
                const reasoning = descriptors?.find(
                  (descriptor) => descriptor.id === "reasoningEffort",
                );
                const speed = descriptors?.find((descriptor) => descriptor.id === "serviceTier");
                const tiers =
                  speed?.type === "select"
                    ? speed.options.filter((option) => option.id !== "default")
                    : [];
                const levels = reasoning?.type === "select" ? reasoning.options : [];
                return {
                  slug: model.id,
                  display_name: model.name ?? model.id,
                  description: model.name ?? model.id,
                  default_reasoning_level:
                    levels.find((option) => option.isDefault)?.id ?? levels[0]?.id ?? null,
                  supported_reasoning_levels: levels.map((option) => ({
                    effort: option.id,
                    description: option.label,
                  })),
                  ...(tiers.length
                    ? {
                        service_tiers: tiers.map((tier) => ({
                          id: tier.id,
                          name: tier.label,
                          description: tier.description ?? "",
                        })),
                        default_service_tier:
                          speed?.type === "select"
                            ? (speed.currentValue ??
                              speed.options.find((option) => option.isDefault)?.id ??
                              null)
                            : null,
                      }
                    : {}),
                  shell_type: "shell_command",
                  visibility: model.available === false ? "hide" : "list",
                  supported_in_api: true,
                  priority: index,
                  availability_nux: null,
                  upgrade: null,
                  model_messages: null,
                  base_instructions:
                    "You are a coding agent. Follow the user's instructions and use the available tools to complete the task.",
                  include_skills_usage_instructions: true,
                  include_plugin_usage_instructions: true,
                  include_apps_usage_instructions: false,
                  supports_reasoning_summary_parameter: false,
                  default_reasoning_summary: "none",
                  support_verbosity: false,
                  default_verbosity: null,
                  apply_patch_tool_type: null,
                  web_search_tool_type: "text",
                  truncation_policy: { mode: "tokens", limit: 10000 },
                  ...(model.capabilities?.contextWindow
                    ? {
                        context_window: model.capabilities.contextWindow,
                        max_context_window: model.capabilities.contextWindow,
                      }
                    : {}),
                  effective_context_window_percent: 95,
                  experimental_supported_tools: [],
                  input_modalities: model.capabilities?.supportsImages
                    ? ["text", "image"]
                    : ["text"],
                  supports_search_tool: false,
                  supports_experimental_context: false,
                };
              }),
            });
            const catalogArgument = yield* encode(`model_catalog_json=${yield* encode(catalog)}`);
            const modelArgument = yield* encode(`model=${yield* encode(selected)}`);
            additions.launchArgs = `${typeof native.launchArgs === "string" ? native.launchArgs : ""} -c ${catalogArgument} -c ${modelArgument}`;
          }
          if (instance.driver === "claudeAgent") {
            for (const name of [
              "ANTHROPIC_MODEL",
              "ANTHROPIC_DEFAULT_SONNET_MODEL",
              "ANTHROPIC_DEFAULT_OPUS_MODEL",
              "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            ])
              environment.push({ name, value: selected, sensitive: false });
          }
          if (instance.driver === "pi" || instance.driver === "omo") {
            const agentDir = path.join(directory, instance.driver);
            const gatewayTierOptions = new Map(
              runtimeModels.flatMap((model) => {
                const descriptor = model.capabilities?.optionDescriptors?.find(
                  (option) => option.id === "serviceTier",
                );
                return descriptor?.type === "select"
                  ? [
                      [
                        model.slug,
                        descriptor.options.filter((tier) => tier.id !== "default"),
                      ] as const,
                    ]
                  : [];
              }),
            );
            if (gatewayTierOptions.size > 0) {
              environment.push({
                name: "COX_MODEL_SERVICE_TIERS",
                value: yield* encode(
                  Object.fromEntries(
                    Array.from(gatewayTierOptions, ([slug, tiers]) => [
                      slug,
                      tiers.map((tier) => tier.id),
                    ]),
                  ),
                ),
                sensitive: false,
              });
            }
            {
              const settingsPath = path.join(agentDir, "settings.json");
              const runtimeSettingsText = (yield* fs.exists(settingsPath))
                ? yield* fs.readFileString(settingsPath)
                : "{}";
              const existing = record(yield* decode(runtimeSettingsText));
              const canonicalDefaultModel =
                typeof existing.defaultModel === "string" &&
                (existing.defaultProvider === undefined || existing.defaultProvider === "cox")
                  ? resolveModelServiceTarget(targets, existing.defaultModel)?.id
                  : undefined;
              const { maxRetries, ...retry } = record(existing.retry);
              if (instance.driver === "omo")
                environment.push({
                  name: "COX_OMO_GATEWAY_TIMEOUT_MS",
                  value: String(timeoutMs),
                  sensitive: false,
                });
              yield* write(settingsPath, {
                ...existing,
                ...(canonicalDefaultModel !== undefined &&
                canonicalDefaultModel !== existing.defaultModel
                  ? { defaultModel: canonicalDefaultModel }
                  : {}),
                ...(instance.driver === "omo"
                  ? { todo: { ...record(existing.todo), firstTurnPlan: "off" } }
                  : {}),
                httpIdleTimeoutMs: timeoutMs,
                retry: {
                  ...retry,
                  ...(maxRetries === undefined || maxRetries === 0 ? {} : { maxRetries }),
                  enabled: true,
                  ...(instance.driver === "omo"
                    ? {
                        modelFallback: [
                          record(native).agentFallbacks,
                          record(native).categoryFallbacks,
                        ].some((roles) =>
                          Object.values(record(roles)).some(
                            (entries) =>
                              Array.isArray(entries) &&
                              entries.some((entry) => {
                                const slug = extractRoleModelSlug(entry);
                                return (
                                  slug !== undefined &&
                                  activeModels.some((model) => `cox/${model.id}` === slug)
                                );
                              }),
                          ),
                        ),
                      }
                    : {}),
                  provider: {
                    ...record(retry.provider),
                    ...(instance.driver === "pi"
                      ? { maxRetries: 0 }
                      : { streamStartTimeoutMs: timeoutMs, keepAliveTimeoutMs: timeoutMs }),
                    timeoutMs,
                  },
                },
              });
            }
            yield* write(path.join(agentDir, "models.json"), {
              providers: {
                cox: {
                  baseUrl:
                    protocol === "anthropic-messages"
                      ? baseUrl
                      : baseUrl + (protocol === "gemini" ? "/v1beta" : "/v1"),
                  api: API_NAMES[protocol],
                  apiKey: "$COX_MODEL_SERVICE_KEY",
                  ...(protocol === "openai-responses" && !multiProtocol
                    ? { compat: { supportsStrictMode: true } }
                    : {}),
                  models: activeModels.flatMap((model) => {
                    const resolvedProtocol = modelServiceUpstreamProtocol(
                      model.service,
                      model.upstreamModel,
                    );
                    if (!resolvedProtocol) return [];
                    const nativeProtocol = multiProtocol ? resolvedProtocol : protocol;
                    const thinking = modelServiceAgentCapabilities(
                      instance.driver,
                      model.capabilities,
                    )?.optionDescriptors?.find((option) => option.id === "thinking");
                    const tiers = gatewayTierOptions.get("cox/" + model.id);
                    const levels = thinking?.type === "select" ? thinking.options : [];
                    return [
                      {
                        id: model.id,
                        name: model.name ?? model.id,
                        ...(tiers?.length
                          ? {
                              serviceTiers: tiers.map(({ id, label, description }) => ({
                                id,
                                name: label,
                                ...(description ? { description } : {}),
                              })),
                            }
                          : {}),
                        ...(multiProtocol
                          ? {
                              api: API_NAMES[nativeProtocol],
                              baseUrl:
                                nativeProtocol === "anthropic-messages"
                                  ? baseUrl
                                  : baseUrl + (nativeProtocol === "gemini" ? "/v1beta" : "/v1"),
                            }
                          : {}),
                        ...(levels.length
                          ? {
                              reasoning: true,
                              ...(model.id === selected &&
                              effectiveDefaultReasoning &&
                              effectiveDefaultReasoning !== "off"
                                ? { defaultThinkingLevel: effectiveDefaultReasoning }
                                : {}),
                              thinkingLevelMap: Object.fromEntries(
                                ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(
                                  (level) => [
                                    level,
                                    levels.some((option) => option.id === level)
                                      ? level === "off"
                                        ? "none"
                                        : level
                                      : null,
                                  ],
                                ),
                              ),
                            }
                          : {}),
                        ...(model.capabilities?.contextWindow
                          ? { contextWindow: model.capabilities.contextWindow }
                          : {}),
                        ...(model.maxOutputTokens ? { maxTokens: model.maxOutputTokens } : {}),
                        ...(model.capabilities?.supportsImages ? { input: ["text", "image"] } : {}),
                        ...(nativeProtocol === "openai-responses" && multiProtocol
                          ? { compat: { supportsStrictMode: true } }
                          : nativeProtocol !== "gemini" &&
                              FORCED_TOOL_CHOICE_REJECTING_MODEL_ID.test(
                                model.upstreamModel.id.split("/").at(-1)!,
                              )
                            ? { compat: { supportsForcedToolChoice: false } }
                            : {}),
                      },
                    ];
                  }),
                },
              },
            });
            Object.assign(additions, {
              agentDir,
              sessionDir: path.join(agentDir, "sessions"),
              provider: "cox",
              model: selected,
              apiKey: "",
              ...(instance.driver === "omo"
                ? {
                    modelServiceManaged: true,
                    ...(effectiveDefaultReasoning && isOmoReasoningLevel(effectiveDefaultReasoning)
                      ? { defaultReasoning: effectiveDefaultReasoning }
                      : {}),
                    modelServiceUpstreamIds: Object.fromEntries(
                      activeModels.map((model) => ["cox/" + model.id, model.upstreamModel.id]),
                    ),
                  }
                : {}),
            });
          }
          if (instance.driver === "omp") {
            const agentDir = path.join(directory, "omp");
            const configPath = path.join(agentDir, "config.yml");
            const timeoutSeconds = Math.ceil(timeoutMs / 1000);
            const emittedModels = activeModels.flatMap((model) => {
              const resolvedProtocol = modelServiceUpstreamProtocol(
                model.service,
                model.upstreamModel,
              );
              return resolvedProtocol === undefined ? [] : [{ model, resolvedProtocol }];
            });
            yield* writeYaml(path.join(agentDir, "models.yml"), {
              providers: {
                cox: {
                  baseUrl:
                    protocol === "anthropic-messages"
                      ? baseUrl
                      : baseUrl + (protocol === "gemini" ? "/v1beta" : "/v1"),
                  api: API_NAMES[protocol],
                  apiKey: "COX_MODEL_SERVICE_KEY",
                  ...(protocol === "openai-responses" && !multiProtocol
                    ? { compat: { supportsStrictMode: true } }
                    : {}),
                  models: emittedModels.map(({ model, resolvedProtocol }) => {
                    const nativeProtocol = multiProtocol ? resolvedProtocol : protocol;
                    const thinking = modelServiceAgentCapabilities("omp", model.capabilities)
                      ?.optionDescriptors?.[0];
                    const levels = thinking?.type === "select" ? thinking.options : [];
                    const efforts = levels.flatMap((option) =>
                      option.id === "off" ? [] : [option.id],
                    );
                    const upstreamId = model.upstreamModel.id.split("/").at(-1)!;
                    const adaptive =
                      nativeProtocol === "anthropic-messages" &&
                      ADAPTIVE_THINKING_MODEL_ID.test(upstreamId);
                    return {
                      id: model.id,
                      name: model.name ?? model.id,
                      ...(multiProtocol
                        ? {
                            api: API_NAMES[nativeProtocol],
                            baseUrl:
                              nativeProtocol === "anthropic-messages"
                                ? baseUrl
                                : baseUrl + (nativeProtocol === "gemini" ? "/v1beta" : "/v1"),
                          }
                        : {}),
                      ...(adaptive
                        ? {
                            reasoning: true,
                            thinking: {
                              mode: "anthropic-adaptive",
                              efforts: efforts.length ? efforts : ["low", "medium", "high"],
                              ...(ADAPTIVE_THINKING_DISPLAY_MODEL_ID.test(upstreamId)
                                ? { supportsDisplay: true }
                                : {}),
                            },
                          }
                        : efforts.length
                          ? { reasoning: true, thinking: { mode: "effort", efforts } }
                          : {}),
                      ...(model.capabilities?.contextWindow
                        ? { contextWindow: model.capabilities.contextWindow }
                        : {}),
                      ...(model.maxOutputTokens ? { maxTokens: model.maxOutputTokens } : {}),
                      ...(model.capabilities?.supportsImages ? { input: ["text", "image"] } : {}),
                      ...(nativeProtocol === "openai-responses" && multiProtocol
                        ? { compat: { supportsStrictMode: true } }
                        : nativeProtocol !== "gemini" &&
                            FORCED_TOOL_CHOICE_REJECTING_MODEL_ID.test(
                              model.upstreamModel.id.split("/").at(-1)!,
                            )
                          ? { compat: { supportsForcedToolChoice: false } }
                          : {}),
                    };
                  }),
                },
              },
            });
            const sourceLabels = modelServiceSourceLabels(current.modelServices);
            const autoCatalog = emittedModels.map(({ model }) => ({
              slug: `cox/${model.id}`,
              provider: "cox",
              modelId: model.upstreamModel.id,
              kind: "chat" as const,
              serviceId: model.serviceId,
              serviceName: sourceLabels.get(model.serviceId) ?? model.service.name,
            }));
            const autoPicks = resolveOmpAutoRoles(autoCatalog, {
              preferredServiceId: selectedModel.serviceId,
              roleModels: Object.fromEntries(
                Object.entries(record(native.roleModels)).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
              ),
              autoRoleModels: native.autoRoleModels !== false,
            });
            const desiredRoles = Object.fromEntries(
              Object.entries(autoPicks).map(([role, pick]) => [role, pick.selector]),
            );
            const readOmpConfig = Effect.fn("ModelServiceGateway.readOmpConfig")(
              function* (file: string) {
                const exists = yield* fs.exists(file);
                if (!exists) return undefined;
                const text = yield* fs.readFileString(file).pipe(
                  Effect.catchIf(
                    (error) => error.reason._tag === "NotFound",
                    () => Effect.void,
                  ),
                );
                return typeof text === "string" ? text : undefined;
              },
              Effect.mapError(
                (error) =>
                  new ModelServiceError({
                    detail: "Could not read the existing omp config.yml.",
                    cause: error,
                  }),
              ),
            );
            const stageOmpConfig = Effect.fn("ModelServiceGateway.stageOmpConfig")(
              function* (file: string, text: string) {
                yield* fs.makeDirectory(path.dirname(file), { recursive: true });
                const id = yield* crypto.uuidV4();
                const temporary = `${file}.${id}.tmp`;
                return yield* fs.writeFileString(temporary, text, { mode: 0o600 }).pipe(
                  Effect.as(temporary),
                  Effect.tapError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
                );
              },
              Effect.mapError(
                (error) =>
                  new ModelServiceError({
                    detail: "Could not update the existing omp config.yml.",
                    cause: error,
                  }),
              ),
            );
            yield* updateOmpConfigFile({
              configPath,
              reconcile: { desiredRoles, timeoutSeconds },
              ops: {
                read: readOmpConfig,
                stage: stageOmpConfig,
                remove: (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
                commit: (temporary, target) =>
                  fs.rename(temporary, target).pipe(
                    Effect.mapError(
                      (error) =>
                        new ModelServiceError({
                          detail: "Could not update the existing omp config.yml.",
                          cause: error,
                        }),
                    ),
                    Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
                  ),
              },
            });
            Object.assign(additions, {
              agentDir,
              sessionDir: path.join(agentDir, "sessions"),
              provider: "cox",
              model: selected,
              apiKey: "",
            });
          }
          if (instance.driver === "dsh") {
            const patchPath = path.join(directory, "dsh", "cox-models.yml");
            yield* writeYaml(patchPath, [
              {
                id: "llm-pi-ai",
                name: "@deepseek-ai/dsh-llm-pi-ai",
                config: {
                  providers: {
                    cox: {
                      displayName: showSource ? "Cox" : service.name,
                      api: API_NAMES[protocol],
                      baseURL:
                        protocol === "anthropic-messages"
                          ? baseUrl
                          : baseUrl + (protocol === "gemini" ? "/v1beta" : "/v1"),
                      apiKeyEnv: "COX_MODEL_SERVICE_KEY",
                      models: activeModels.flatMap((model) => {
                        if (
                          !modelServiceUpstreamProtocol(
                            model.service,
                            model.upstreamModel,
                            protocol,
                          )
                        )
                          return [];
                        const thinking = modelServiceAgentCapabilities(
                          "dsh",
                          model.capabilities,
                        )?.optionDescriptors?.find((option) => option.id === "reasoning_effort");
                        const efforts = thinking?.type === "select" ? thinking.options : [];
                        return [
                          {
                            id: model.id,
                            name: model.name ?? model.id,
                            ...(model.capabilities?.contextWindow
                              ? { contextWindow: model.capabilities.contextWindow }
                              : {}),
                            ...(model.maxOutputTokens ? { maxTokens: model.maxOutputTokens } : {}),
                            ...(model.capabilities?.supportsImages
                              ? { input: ["text", "image"] }
                              : {}),
                            ...(efforts.length
                              ? {
                                  reasoningEfforts: Object.fromEntries(
                                    efforts.map((option) => [
                                      option.id,
                                      option.id === "off" ? null : option.id,
                                    ]),
                                  ),
                                }
                              : {}),
                          },
                        ];
                      }),
                    },
                  },
                },
              },
              {
                id: "agent-default-model",
                name: "@deepseek-ai/dsh-agent-default-model",
                config: { provider: "cox", model: selected },
              },
            ]);
            Object.assign(additions, { modelServicePatch: patchPath });
          }
          if (instance.driver === "opencode") {
            const opencode = {
              provider: {
                cox: {
                  name: showSource ? "Cox" : service.name,
                  npm: SDK_PACKAGES[protocol],
                  options: {
                    baseURL:
                      baseUrl + (!multiProtocol && protocol === "gemini" ? "/v1beta" : "/v1"),
                    apiKey: token,
                  },
                  models: Object.fromEntries(
                    activeModels.flatMap((model) => {
                      const resolvedProtocol = modelServiceUpstreamProtocol(
                        model.service,
                        model.upstreamModel,
                      );
                      if (!resolvedProtocol) return [];
                      const nativeProtocol = multiProtocol ? resolvedProtocol : protocol;
                      return [
                        [
                          model.id,
                          {
                            name: model.name ?? model.id,
                            ...(multiProtocol
                              ? {
                                  provider: {
                                    npm: SDK_PACKAGES[nativeProtocol],
                                    ...(nativeProtocol === "gemini"
                                      ? { options: { baseURL: baseUrl + "/v1beta" } }
                                      : {}),
                                  },
                                }
                              : {}),
                            ...(model.capabilities?.contextWindow
                              ? {
                                  limit: {
                                    context: model.capabilities.contextWindow,
                                    output:
                                      model.maxOutputTokens ??
                                      Math.min(model.capabilities.contextWindow, 32_000),
                                  },
                                }
                              : {}),
                          },
                        ],
                      ];
                    }),
                  ),
                },
              },
              enabled_providers: ["cox"],
              model: `cox/${selected}`,
              small_model: `cox/${selected}`,
            };
            environment.push({
              name: "OPENCODE_CONFIG_CONTENT",
              value: yield* encode(opencode),
              sensitive: true,
            });
            additions.serverUrl = "";
          }
          const withoutWarning = { ...native };
          delete withoutWarning.modelServiceWarning;
          if (instance.driver === "omo") delete withoutWarning.defaultReasoning;
          next[id] = {
            ...instance,
            environment,
            config: {
              ...withoutWarning,
              ...additions,
              ...(warning ? { modelServiceWarning: warning } : {}),
            },
          };
          bindings.set(id, {
            persisted: Object.hasOwn(current.providerInstances, id),
            token,
            routeProtocols,
            binding,
            driver: instance.driver,
            instanceId: id,
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              bindings.delete(id);
              next[id] = {
                ...instance,
                enabled: false,
                config: {
                  ...record(instance.config),
                  enabled: false,
                  modelServiceWarning: isModelServiceError(error)
                    ? error.detail
                    : "Could not prepare this agent's model service configuration.",
                },
              };
            }),
          ),
        );
      }
      return next;
    },
    Effect.mapError((error) =>
      isModelServiceError(error)
        ? error
        : new ModelServiceError({
            detail: "Could not prepare the agent's model service configuration.",
          }),
    ),
  );

  type ForwardTracking = {
    readonly context:
      | {
          readonly threadId?: string;
          readonly runId?: string;
          readonly providerTurnId?: string | undefined;
        }
      | undefined;
    readonly cancelled: Effect.Effect<boolean>;
    readonly progress: (progress: RecoveryProgress) => Effect.Effect<void>;
  };
  type ForwardInternal = {
    readonly restricted: true;
    readonly incoming: ModelServiceProtocol;
    readonly body: Readonly<Record<string, unknown>>;
    readonly target: ModelServiceTarget;
    readonly requestId: string;
    readonly tracking: ForwardTracking;
    readonly enabled: Effect.Effect<boolean>;
  };
  type ForwardInput =
    | ForwardInternal
    | { readonly restricted: false; readonly request: HttpServerRequest.HttpServerRequest };
  type ForwardResult =
    | { readonly kind: "gateway"; readonly response: HttpServerResponse.HttpServerResponse }
    | { readonly kind: "reply"; readonly reply: GatewayReply };
  const gatewayResult = (response: HttpServerResponse.HttpServerResponse): ForwardResult => ({
    kind: "gateway",
    response,
  });
  const replyResult = (reply: GatewayReply): ForwardResult => ({ kind: "reply", reply });
  const forward = Effect.fn("ModelServiceGateway.forward")(function* (input: ForwardInput) {
    const restricted = input.restricted;
    let incoming: ModelServiceProtocol | undefined;
    let body: Readonly<Record<string, unknown>> = {};
    let countTokens = false;
    let stream = false;
    let target: ModelServiceTarget | undefined;
    let candidates: ReadonlyArray<ModelServiceTarget> = [];
    let requestId = "";
    let tracking!: ForwardTracking;
    let runtime: RuntimeBinding | undefined;
    let sessionId: string | undefined;
    let sources: ReadonlyArray<ModelServiceSource> = [];
    let requestHeaders: HttpServerRequest.HttpServerRequest["headers"] | undefined;
    let enabled = Effect.succeed(false);
    if (input.restricted) {
      incoming = input.incoming;
      body = input.body;
      target = input.target;
      requestId = input.requestId;
      tracking = input.tracking;
      enabled = input.enabled;
    } else {
      const request = input.request;
      const remote = Option.getOrUndefined(request.remoteAddress);
      if (remote !== undefined && remote.length > 0 && !isLoopbackAddress(remote))
        return gatewayResult(
          gatewayErrorResponse(
            incomingProtocol(new URL(request.url, "http://127.0.0.1").pathname),
            401,
            {
              message: "Model gateway authentication required.",
            },
          ),
        );
      const url = new URL(request.url, "http://127.0.0.1");
      countTokens = url.pathname === PREFIX + "/v1/messages/count_tokens";
      incoming = incomingProtocol(url.pathname);
      const token =
        request.headers.authorization?.replace(/^Bearer /i, "") ??
        request.headers["x-api-key"] ??
        request.headers["x-goog-api-key"];
      const separator = token?.indexOf(".") ?? -1;
      const secret =
        token === undefined ? undefined : separator === -1 ? token : token.slice(0, separator);
      const sessionSuffix =
        token === undefined || separator === -1 ? undefined : token.slice(separator + 1);
      if (secret !== undefined)
        for (const entry of bindings.values())
          if (timingSafeEqualUtf8(entry.token, secret)) runtime = entry;
      if (!runtime || request.headers.origin)
        return gatewayResult(
          gatewayErrorResponse(incoming, 401, {
            message: "Model gateway authentication required.",
          }),
        );
      if (sessionSuffix !== undefined) {
        if (!isProviderSessionId(sessionSuffix))
          return gatewayResult(
            gatewayErrorResponse(incoming, 401, {
              message: "Model gateway authentication required.",
            }),
          );
        const owner = sessionOwners.get(sessionSuffix);
        if (owner !== undefined && owner !== runtime.instanceId)
          return gatewayResult(
            gatewayErrorResponse(incoming, 401, {
              message: "Model gateway authentication required.",
            }),
          );
        sessionOwners.set(sessionSuffix, runtime.instanceId);
      }
      const currentSettings = yield* settings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new ModelServiceError({
              status: 502,
              detail: "The model service request could not be completed.",
              cause,
            }),
        ),
      );
      if (!bindingIsCurrent(currentSettings, runtime))
        return gatewayResult(
          gatewayErrorResponse(incoming, 401, { message: "The model service binding changed." }),
        );
      const services = currentSettings.modelServices;
      sessionId = sessionSuffix;
      sources = modelServiceSources(runtime.binding);
      if (!sources.some((source) => services[source.serviceId]?.enabled))
        return gatewayResult(
          gatewayErrorResponse(incoming, 503, {
            message: "This model service is unavailable.",
          }),
        );
      if (request.method === "GET" && url.pathname === PREFIX + "/v1/models")
        return gatewayResult(
          HttpServerResponse.jsonUnsafe({
            object: "list",
            data: modelServiceTargets(services, runtime.binding)
              .filter(
                (target) =>
                  target.model.available !== false && isModelServiceTargetCompatible(target),
              )
              .map((target) => ({
                id: target.id,
                object: "model",
                display_name: modelServiceTargetName(
                  target,
                  sources.length > 1 && runtime?.binding.routingMode !== "model",
                ),
                context_window: target.model.capabilities?.contextWindow,
                supports_images: target.model.capabilities?.supportsImages,
              })),
            has_more: false,
          }),
        );
      if (!incoming || request.method !== "POST")
        return gatewayResult(
          gatewayErrorResponse(incoming, 404, { message: "Model gateway route not found." }),
        );
      if (Number(request.headers["content-length"]) > 16 * 1024 * 1024)
        return gatewayResult(
          gatewayErrorResponse(incoming, 413, {
            message: "Model service request body is too large.",
            code: "request_too_large",
          }),
        );
      const requestedBody = record(
        yield* request.json.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(16 * 1024 * 1024)),
          Effect.mapError(
            (cause) =>
              new ModelServiceError({
                detail: "Invalid model service request body.",
                status: 400,
                cause,
              }),
          ),
        ),
      );
      requestId = yield* crypto.uuidV4();
      tracking = lifecycle.request(
        sessionId ? ProviderSessionId.make(sessionId) : undefined,
        requestId,
      );
      let googleId: string | undefined;
      if (incoming === "gemini") {
        googleId = yield* Effect.try({
          try: () =>
            decodeURIComponent(
              url.pathname
                .slice((PREFIX + "/v1beta/models/").length)
                .replace(/:(?:streamGenerateContent|generateContent)$/, ""),
            ),
          catch: () => new ModelServiceError({ status: 400, detail: "Invalid model path." }),
        });
      }
      const requested =
        googleId ?? (typeof requestedBody.model === "string" ? requestedBody.model : "");
      const binding = runtime.binding;
      candidates = modelServiceRouteCandidates(services, binding, requested);
      if (!candidates.length && incoming === "gemini")
        candidates = modelServiceRouteCandidates(
          services,
          binding,
          requested.startsWith("models/") ? requested.slice(7) : `models/${requested}`,
        );
      if (!candidates.length)
        return gatewayResult(
          gatewayErrorResponse(incoming, 403, {
            message: "This model is not allowed by the agent binding.",
          }),
        );
      const linked =
        incoming === "openai-responses"
          ? ([
              ["response", requestedBody.previous_response_id],
              [
                "conversation",
                typeof requestedBody.conversation === "string"
                  ? requestedBody.conversation
                  : record(requestedBody.conversation).id,
              ],
            ] as const)
          : [];
      const state = linked.find(([, id]) => typeof id === "string" && id);
      if (
        !state &&
        binding.failoverEnabled === false &&
        (!binding.schedulingPolicy || binding.schedulingPolicy === "ordered")
      )
        candidates = candidates.slice(0, 1);
      const expanded = yield* expandChannels(candidates, plugins);
      const eligible =
        expanded.length > 1 || expanded[0]?.channel
          ? compatibleRoutes(expanded, incoming, requestedBody)
          : expanded;
      if (expanded.length && !eligible.length)
        return gatewayResult(
          gatewayErrorResponse(incoming, expanded.some(isModelServiceTargetAvailable) ? 422 : 503, {
            message: "No available channel supports this model request.",
          }),
        );
      candidates = scheduler.order({
        candidates: eligible,
        binding,
        instanceId: runtime.instanceId,
        ...(sessionId ? { sessionId } : {}),
        modelId: eligible[0]?.id ?? requested,
        now: yield* Clock.currentTimeMillis,
      });
      if (!candidates.length)
        return gatewayResult(
          gatewayErrorResponse(incoming, 503, {
            message: "No enabled channel has available quota for this model.",
            code: "no_available_channels",
          }),
        );
      if (state && (sources.length > 1 || candidates[0]?.channel)) {
        const route = responseStateRoutes.get(
          `${runtime.token}:${sessionId?.length ?? 0}:${sessionId ?? ""}:${state[0]}:${state[1]}`,
        );
        const pinned = candidates.find((entry) => channelRouteId(entry) === route);
        if (!pinned)
          return gatewayResult(
            gatewayErrorResponse(incoming, 422, {
              code: "model_service_state_source_mismatch",
              message:
                "The response or conversation ID is not known for the selected model service. Send the conversation history without that ID.",
            }),
          );
        candidates = [pinned];
      }
      if (
        binding.failoverEnabled === false ||
        countTokens ||
        state ||
        ["background", "conversation", "previous_response_id"].some((key) =>
          Object.hasOwn(requestedBody, key),
        ) ||
        hasUpstreamTools(requestedBody)
      )
        candidates = candidates.slice(0, 1);
      target = candidates[0];
      if (!target || target.model.supportsTools === false)
        return gatewayResult(
          gatewayErrorResponse(incoming, 403, {
            message: "This model is not allowed by the agent binding.",
          }),
        );
      const { service, model: selected } = target;
      if (!service.enabled)
        return gatewayResult(
          gatewayErrorResponse(incoming, 503, {
            message: "This model service is unavailable.",
          }),
        );
      if (selected.available === false)
        return gatewayResult(
          gatewayErrorResponse(incoming, 503, {
            message:
              "This model is no longer advertised by the model service. Refresh its catalog or select another model.",
          }),
        );
      body =
        runtime.driver === "claudeAgent" &&
        binding.routingMode !== "model" &&
        sources.length > 1 &&
        incoming === "anthropic-messages" &&
        !countTokens
          ? limitAnthropicRequestOutput(requestedBody, selected.maxOutputTokens)
          : incoming === "gemini"
            ? normalizedGeminiRequest(requestedBody)
            : requestedBody;
      requestHeaders = request.headers;
      stream =
        body.stream === true ||
        (incoming === "gemini" && url.pathname.endsWith(":streamGenerateContent"));
    }
    if (!incoming || target === undefined)
      return gatewayResult(
        gatewayErrorResponse(incoming, 404, { message: "Model gateway route not found." }),
      );
    if (
      restricted &&
      ["background", "previous_response_id", "conversation"].some((key) => Object.hasOwn(body, key))
    )
      return yield* new ModelServiceError({
        status: 422,
        detail: "Stateful requests are not supported for restricted generation.",
      });
    if (restricted) {
      const available = yield* expandChannels([target], plugins);
      const selected = scheduler.order({
        candidates: available,
        binding: { serviceId: target.ref.serviceId, modelIds: [target.ref.modelId] },
        instanceId: "restricted",
        modelId: target.id,
        now: yield* Clock.currentTimeMillis,
      })[0];
      if (!selected)
        return yield* new ModelServiceError({
          status: 503,
          detail: "No available channel for restricted generation.",
        });
      target = selected;
    }
    const routes = candidates.length > 1 ? candidates : [target];
    const usageWrites: Effect.Effect<void>[] = [];
    yield* Effect.addFinalizer(() => Effect.all(usageWrites, { discard: true }));
    const firstPolicy = target.service.recovery;
    const startedAt = yield* Clock.currentTimeMillis;
    const deadline = startedAt + firstPolicy.budgetMs;
    let attempts = 0;
    const failures: string[] = [];
    let previous: { name: string; status: number; serviceId: string } | undefined;
    let lastError: ModelServiceRequestFailure | undefined;
    for (const [index, candidate] of routes.entries()) {
      const serviceId = candidate.ref.serviceId;
      if (
        lastError &&
        routeFailure(lastError) === "credential" &&
        previous?.serviceId !== serviceId
      )
        break;
      const credentialPool =
        candidate.channel !== undefined &&
        (routes[index - 1]?.ref.serviceId === serviceId ||
          routes[index + 1]?.ref.serviceId === serviceId);
      const now = yield* Clock.currentTimeMillis;
      const multi = routes.length > 1 || (!restricted && Boolean(candidate.channel));
      if (multi && (now >= deadline || attempts >= firstPolicy.maxAttempts)) break;
      const managed = multi || Boolean(candidate.channel);
      const lease = managed ? acquireRoute(candidate, now) : undefined;
      const name = channelLabel(candidate);
      if (managed && !lease) {
        scheduler.forget(candidate);
        failures.push(`${name}: cooling down`);
        continue;
      }
      const channel = previous && {
        from: previous.name,
        to: name,
        status: previous.status,
      };
      const result = yield* forwardTarget({
        usageWrites,
        restricted,
        incoming,
        body,
        target: candidate,
        runtime,
        requestId,
        sessionId,
        countTokens,
        stream,
        sources,
        requestHeaders,
        enabled,
        tracking,
        multi,
        credentialPool,
        channel,
        attempts,
        startedAt,
        deadline,
        firstPolicy,
        remaining: routes.length - index,
      }).pipe(
        Effect.tap((value) =>
          Effect.gen(function* () {
            if (value.kind !== "gateway" || value.response.status >= 400) return;
            lease?.success();
            if (
              runtime &&
              !countTokens &&
              (runtime.binding.schedulingPolicy === "sticky" ||
                candidate.service.schedulingPolicy === "sticky")
            ) {
              scheduler.pin({
                instanceId: runtime.instanceId,
                sessionId,
                modelId: candidate.id,
                target: candidate,
                now: yield* Clock.currentTimeMillis,
              });
            }
          }),
        ),
        Effect.catchTag("ModelServiceRequestFailure", (error) =>
          Effect.gen(function* () {
            const failure = routeFailure(error);
            if (
              failure &&
              (failure !== "quota" || candidate.channel) &&
              (failure !== "credential" ||
                (credentialPool && error.terminationReason === "channel_failed"))
            )
              lease?.fail(failure, yield* Clock.currentTimeMillis, error.retryAfterMs);
            return error;
          }),
        ),
        Effect.ensuring(Effect.sync(() => lease?.release())),
      );
      if (!(result instanceof ModelServiceRequestFailure)) return result;
      lastError = result;
      attempts += result.attempts ?? 1;
      failures.push(`${name}: HTTP ${result.status}`);
      previous = { name, status: result.status, serviceId };
      if (result.terminationReason !== "channel_failed") break;
      scheduler.forget(candidate);
    }
    if (restricted)
      return yield* new ModelServiceError({
        status: 503,
        detail: "This model service is cooling down.",
      });
    yield* tracking.progress({
      phase: "failed",
      attempt: attempts,
      maxAttempts: firstPolicy.maxAttempts,
      delayMs: 0,
    });
    return gatewayResult(
      recoveryFailureResponse(
        incoming,
        new ModelServiceRequestFailure({
          ...lastError,
          status: lastError?.status ?? 503,
          retryable: false,
          attempts,
          elapsedMs: (yield* Clock.currentTimeMillis) - startedAt,
          detail: `${lastError?.detail ?? "No available model service."} ${failures.join("; ")}`,
        }),
      ),
    );
  });
  const forwardTarget = Effect.fn("ModelServiceGateway.forwardTarget")(function* ({
    usageWrites,
    restricted,
    incoming,
    body,
    target,
    runtime,
    requestId,
    sessionId,
    countTokens,
    stream,
    sources,
    requestHeaders,
    enabled: initialEnabled,
    tracking,
    multi,
    credentialPool,
    channel,
    attempts,
    startedAt,
    deadline,
    firstPolicy,
    remaining,
  }: {
    readonly usageWrites: Effect.Effect<void>[];
    readonly restricted: boolean;
    readonly incoming: ModelServiceProtocol;
    readonly body: Readonly<Record<string, unknown>>;
    readonly target: ModelServiceTarget;
    readonly runtime: RuntimeBinding | undefined;
    readonly requestId: string;
    readonly sessionId: string | undefined;
    readonly countTokens: boolean;
    readonly stream: boolean;
    readonly sources: ReadonlyArray<ModelServiceSource>;
    readonly requestHeaders: HttpServerRequest.HttpServerRequest["headers"] | undefined;
    readonly enabled: Effect.Effect<boolean>;
    readonly tracking: ForwardTracking;
    readonly multi: boolean;
    readonly credentialPool: boolean;
    readonly channel: RecoveryProgress["channel"];
    readonly attempts: number;
    readonly startedAt: number;
    readonly deadline: number;
    readonly firstPolicy: ModelServiceConfig["recovery"];
    readonly remaining: number;
  }) {
    let enabled = initialEnabled;
    const {
      service,
      model: selected,
      ref: { serviceId },
    } = target;
    const downstreamModel =
      target.id !== selected.id &&
      (runtime?.binding.routingMode === "model" ||
        (incoming === "anthropic-messages" && runtime?.driver === "claudeAgent"))
        ? target.id
        : undefined;
    if (runtime) {
      const currentRuntime = runtime;
      enabled = settings.getSettings.pipe(
        Effect.map((current) => {
          const entry = bindings.get(currentRuntime.instanceId);
          const currentService = current.modelServices[serviceId];
          return (
            currentService !== undefined &&
            sameModelServiceRoute(currentService, service) &&
            entry?.token === currentRuntime.token &&
            Equal.equals(entry.binding, currentRuntime.binding) &&
            bindingIsCurrent(current, currentRuntime) &&
            currentService.revision === service.revision &&
            currentService.models.some(
              (model) =>
                model.id === selected.id &&
                model.available !== false &&
                model.supportsTools !== false,
            ) &&
            modelServiceSources(entry.binding).some(
              (source) =>
                source.serviceId === serviceId &&
                (source.modelIds.length === 0 || source.modelIds.includes(selected.id)),
            )
          );
        }),
        Effect.orElseSucceed(() => false),
      );
    }
    const routing = modelServiceRequestRouting({
      incoming,
      body,
      countTokens,
      candidates: modelServiceCandidateProtocols(service, selected, incoming),
    });
    if (routing.error) {
      if (restricted)
        return yield* new ModelServiceError({
          status: routing.error.status === 501 ? 501 : 422,
          detail: routing.error.message,
        });
      return gatewayResult(gatewayErrorResponse(incoming, routing.error.status, routing.error));
    }
    const stateRoute = channelRouteId(target);
    const trackState = sources.length > 1 || Boolean(target.channel);
    const stateKey = (kind: string, id: string) =>
      `${runtime?.token ?? ""}:${sessionId?.length ?? 0}:${sessionId ?? ""}:${kind}:${id}`;
    if (runtime && trackState && incoming === "openai-responses") {
      const linkedState = [
        ["response", body.previous_response_id],
        [
          "conversation",
          typeof body.conversation === "string" ? body.conversation : record(body.conversation).id,
        ],
      ] as const;
      if (
        linkedState.some(
          ([kind, id]) =>
            typeof id === "string" &&
            id &&
            responseStateRoutes.get(stateKey(kind, id)) !== stateRoute,
        )
      )
        return gatewayResult(
          gatewayErrorResponse(incoming, 422, {
            code: "model_service_state_source_mismatch",
            message:
              "The response or conversation ID is not known for the selected model service. Send the conversation history without that ID.",
          }),
        );
    }
    const rememberState = (response: unknown) => {
      if (!runtime || !trackState || incoming !== "openai-responses") return;
      const value = record(response);
      for (const [kind, id] of [
        ["response", value.id],
        [
          "conversation",
          typeof value.conversation === "string"
            ? value.conversation
            : record(value.conversation).id,
        ],
      ] as const) {
        if (typeof id !== "string" || !id || id.length > 512) continue;
        const key = stateKey(kind, id);
        const prior = responseStateRoutes.get(key);
        responseStateRoutes.delete(key);
        responseStateRoutes.set(
          key,
          prior === undefined || prior === stateRoute ? stateRoute : null,
        );
      }
      while (responseStateRoutes.size > 4096) {
        responseStateRoutes.delete(responseStateRoutes.keys().next().value!);
      }
    };
    const candidateProtocols = routing.protocols;
    let protocolIndex = 0;
    const initialProtocol = candidateProtocols[0];
    if (!initialProtocol) {
      if (restricted)
        return yield* new ModelServiceError({
          status: 422,
          detail: "No compatible upstream protocol is configured for this model.",
        });
      return gatewayResult(
        gatewayErrorResponse(incoming, 422, {
          message: "No compatible upstream protocol is configured for this model.",
        }),
      );
    }
    let currentProtocol: ModelServiceProtocol = initialProtocol;
    const loadKey =
      multi || target.channel ? `${stateRoute.length}:${stateRoute}:${selected.id}` : serviceId;
    const load = loads.get(loadKey) ?? {
      inFlight: 0,
      hedges: 0,
      cooldownUntil: 0,
    };
    loads.set(loadKey, load);
    const routeHost = service.driver !== undefined ? plugins : undefined;
    const credentials = channelCredentials(target);
    const channelInfo = target.channel
      ? { channelId: target.channel.id, channelName: target.channel.name }
      : {};
    const dynamicRoute = routeHost !== undefined;
    const routeSecrets = new Set<string>();
    const rememberRoute = (route: PreparedRoute | undefined) => {
      if (!route || (!dynamicRoute && !target.channel)) return;
      for (const value of Object.values(route.headers)) {
        if (typeof value !== "string") continue;
        const trimmed = value.trim();
        if (!trimmed) continue;
        routeSecrets.add(value);
        routeSecrets.add(trimmed);
        const scheme = /^([A-Za-z][A-Za-z0-9_-]*)\s+(.+)$/.exec(trimmed);
        if (scheme?.[2]) {
          const token = scheme[2].trim();
          if (token) routeSecrets.add(token);
        }
      }
    };
    const secretValues = (): ReadonlyArray<string> => [
      service.apiKey ?? "",
      ...(service.staticChannels ?? []).map((entry) => entry.apiKey),
      ...Object.values(service.headers),
      ...(runtime ? [runtime.token] : []),
      ...routeSecrets,
    ];
    const redactRouteText = (value: string): string => {
      if (routeSecrets.size === 0) return value;
      let redacted = value;
      for (const secret of [...routeSecrets].sort((left, right) => right.length - left.length)) {
        if (!secret) continue;
        redacted = redacted.split(secret).join("[redacted]");
      }
      return redacted;
    };
    const redactRouteValue = (value: unknown): unknown => {
      if (routeSecrets.size === 0) return value;
      if (typeof value === "string") return redactRouteText(value);
      if (Array.isArray(value)) return value.map(redactRouteValue);
      if (value !== null && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value as Readonly<Record<string, unknown>>).map(([key, entry]) => [
            key,
            redactRouteValue(entry),
          ]),
        );
      return value;
    };
    const diagnostic = (event: Readonly<Record<string, unknown>>) =>
      Effect.logInfo(
        "Model gateway recovery",
        redactRouteValue({
          requestId,
          ...(runtime ? { sessionId } : {}),
          ...tracking.context,
          ...channelInfo,
          serviceId,
          incoming,
          protocol: currentProtocol,
          ...event,
        }) as Readonly<Record<string, unknown>>,
      );
    let routeReplayClaimed = false;
    const refreshRoute = Effect.fn("refreshRoute")(function* (
      previous: PreparedRoute,
      attemptId: number,
      protocol: ModelServiceProtocol,
    ) {
      const route = yield* prepareRoute(routeHost, {
        ...credentials,
        serviceId,
        service,
        modelId: selected.id,
        protocol,
        attempt: attemptId,
        previous,
      }).pipe(
        Effect.mapError(
          (error) =>
            new ModelServiceError({
              detail: redactRouteText(error.detail),
              ...(error.status === undefined ? {} : { status: error.status }),
              ...(error.cause === undefined ? {} : { cause: error.cause }),
            }),
        ),
      );
      rememberRoute(route);
      return route;
    });
    let hasEncryptedReasoning = false;
    const replayPolicy =
      selected.encryptedReasoningReplay ?? service.encryptedReasoningReplay ?? "preserve";
    let omitEncryptedReasoning = replayPolicy === "omit";
    let disableForcedToolThinking = false;
    let canRepairForcedToolThinking = false;
    let relaxForcedToolChoice = false;
    let canRepairForcedToolChoice = false;
    let serializeToolCalls = false;
    const rejectedFailure = (
      status: number,
      value: unknown,
      fallbackCode: string,
      message: string,
      headers: Readonly<Record<string, string | undefined>>,
    ) => {
      const error = parseUpstreamError(value);
      const overflow = upstreamContextOverflow(error);
      const hint =
        status === 400 && incoming === "anthropic-messages" && currentProtocol === incoming
          ? anthropicRecoveryHint(error.message ?? record(value).error ?? value)
          : undefined;
      const details = upstreamErrorDetails(
        error,
        headers["x-request-id"] ?? headers["request-id"],
        secretValues(),
      );
      return new ModelServiceRequestFailure({
        detail: redactRouteText(
          overflow
            ? incoming === "anthropic-messages"
              ? overflow.tokens !== undefined && overflow.limit !== undefined
                ? `prompt is too long: ${overflow.tokens} tokens > ${overflow.limit} maximum`
                : "prompt is too long"
              : incoming === "gemini"
                ? "The input token count exceeds the maximum number of tokens allowed."
                : "The request exceeds the model's maximum context length."
            : message + details.detail + (hint ? ` ${hint}` : ""),
        ),
        status: overflow ? 400 : status,
        retryable:
          !overflow &&
          details.code !== "invalid_encrypted_content" &&
          isRetryableModelServiceError(status, {
            ...error,
            ...(details.code ? { code: details.code } : {}),
          }),
        code: overflow ? "context_length_exceeded" : (details.code ?? fallbackCode),
        source: "upstream",
        requestId: details.requestId,
      });
    };
    const initialBridge =
      currentProtocol === incoming
        ? undefined
        : yield* openProtocolBridge({
            from: incoming,
            to: currentProtocol,
            model: selected.id,
            stream,
            body,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
    const closedAttempts = new Map<number, "cancelled" | "interrupted">();
    const attempt = Effect.fn("ModelServiceGateway.attempt")(
      function* (attemptId: number) {
        const protocol = currentProtocol;
        const stripEncryptedReasoning = omitEncryptedReasoning;
        const stripForcedToolThinking = disableForcedToolThinking;
        const useAutoToolChoice = relaxForcedToolChoice;
        const started = yield* Clock.currentTimeMillis;
        yield* Effect.annotateCurrentSpan({ requestId, attempt: attemptId, incoming, protocol });
        const bridge =
          attemptId === 1 && protocolIndex === 0
            ? initialBridge
            : protocol === incoming
              ? undefined
              : yield* openProtocolBridge({
                  from: incoming,
                  to: protocol,
                  model: selected.id,
                  stream,
                  body,
                }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                  Effect.provideService(Path.Path, path),
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                );
        if (
          bridge?.replay &&
          (bridge.replay.opaqueItemsOmitted > 0 || bridge.replay.unavailableFieldsOmitted > 0)
        )
          yield* diagnostic({
            event: "request_compatibility",
            attempt: attemptId,
            action: "omitted_unavailable_reasoning_replay",
            ...bridge.replay,
          });
        const endpoint =
          protocol === "openai-responses"
            ? "responses"
            : protocol === "openai-chat"
              ? "chat/completions"
              : protocol === "anthropic-messages"
                ? countTokens
                  ? "messages/count_tokens"
                  : "messages"
                : `models/${encodeURIComponent(selected.id.replace(/^models\//, ""))}:${stream ? "streamGenerateContent" : "generateContent"}`;
        let route = yield* prepareRoute(routeHost, {
          ...credentials,
          serviceId,
          service,
          modelId: selected.id,
          protocol,
          attempt: attemptId,
        });
        rememberRoute(route);
        const budget = countTokens
          ? { body }
          : modelServiceRequestOutputBudget(
              protocol,
              selected.id,
              bridge ? record(bridge.body) : body,
              selected.maxOutputTokens,
              bridge ? { protocol: incoming, body } : undefined,
            );
        if (budget.error)
          return yield* new ModelServiceError({ detail: budget.error, status: 400 });
        if (budget.field)
          yield* diagnostic({
            event: "request_compatibility",
            attempt: attemptId,
            action: "output_budget_defaulted",
            model: selected.id,
            field: budget.field,
            value: selected.maxOutputTokens,
            source: "model_metadata",
          });
        const upstreamBody =
          protocol !== "gemini" && budget.body.model !== selected.id
            ? { ...budget.body, model: selected.id }
            : budget.body;
        let requestBody = modelServiceRequestBody(protocol, selected.id, upstreamBody);
        const checkToolBatch = guardToolBatch && protocol === "openai-responses";
        if (checkToolBatch && serializeToolCalls)
          requestBody = { ...requestBody, parallel_tool_calls: false };
        if (protocol === "openai-chat") {
          const automatic = withoutForcedToolChoice(requestBody);
          canRepairForcedToolChoice ||= automatic !== requestBody;
          if (useAutoToolChoice) requestBody = automatic;
        }
        if (protocol === "openai-chat" || protocol === "anthropic-messages") {
          const forced = record(requestBody.tool_choice).type;
          const repaired =
            protocol === "anthropic-messages"
              ? record(requestBody.thinking).type === "enabled" &&
                (forced === "any" || forced === "tool")
                ? Object.fromEntries(
                    Object.entries(requestBody).filter(([key]) => key !== "thinking"),
                  )
                : requestBody
              : withoutForcedToolThinking(requestBody);
          canRepairForcedToolThinking ||= repaired !== requestBody;
          if (stripForcedToolThinking) {
            requestBody = repaired;
            yield* diagnostic({
              event: "request_compatibility",
              attempt: attemptId,
              action: "disabled_thinking_for_forced_tool",
              reason: "incompatible_tool_choice_thinking",
            });
          }
        }
        if (protocol === "openai-responses") {
          const cleaned = withoutEncryptedReasoning(requestBody);
          hasEncryptedReasoning ||= cleaned !== requestBody;
          if (stripEncryptedReasoning) {
            if (cleaned !== requestBody)
              yield* diagnostic({
                event: "request_compatibility",
                attempt: attemptId,
                action: "removed_encrypted_reasoning",
                reason: replayPolicy === "omit" ? "configured_omit" : "invalid_encrypted_content",
              });
            requestBody = cleaned;
          }
        }
        const serializedBody = yield* encode(requestBody);
        const usage =
          runtime && !countTokens
            ? startUsage({
                ...channelInfo,
                requestId,
                attempt: attempts + attemptId,
                instanceId: runtime.instanceId,
                driver: runtime.driver,
                serviceId,
                serviceName: service.name,
                logicalModelId: modelServiceLogicalId(runtime.binding, target.ref),
                model: selected,
                protocol,
                failover: Boolean(channel),
              })
            : undefined;
        let completed = false;
        let pendingFailure: UsageChannelFailure = "gatewayError";
        let usageFailure: UsageChannelFailure | undefined;
        if (usage)
          yield* Effect.addFinalizer((exit) =>
            Effect.gen(function* () {
              const closed = closedAttempts.get(attemptId);
              if (closed === "cancelled" || (yield* tracking.cancelled)) usageFailure = "cancelled";
              else if (
                closed === "interrupted" ||
                (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause))
              )
                usageFailure ??= "interrupted";
              yield* usage.finish(completed, usageWrites, usageFailure ?? pendingFailure);
            }),
          );
        const response = yield* Effect.gen(function* () {
          if (!(yield* enabled) || (yield* tracking.cancelled))
            return yield* new ModelServiceRequestFailure({
              status: 503,
              source: "gateway",
              code: "model_service_unavailable",
              detail: "This model service is unavailable.",
              retryable: false,
            });
          while (true) {
            const upstreamUrl = yield* Effect.try({
              try: () => {
                const url = modelServiceEndpoint({ baseUrl: route.baseUrl }, protocol, endpoint);
                if (protocol === "gemini" && stream) url.searchParams.set("alt", "sse");
                return url;
              },
              catch: () =>
                new ModelServiceError({
                  status: 503,
                  detail: "This model service is unavailable.",
                }),
            });
            if (restricted && !isAllowedUpstreamUrl(upstreamUrl.href))
              return yield* new ModelServiceError({
                status: 503,
                detail: "This model service is unavailable.",
              });
            const headers = { ...route.headers };
            if (protocol === "anthropic-messages" && requestHeaders?.["anthropic-beta"])
              headers["anthropic-beta"] = [
                ...new Set(
                  [headers["anthropic-beta"], requestHeaders?.["anthropic-beta"]].flatMap(
                    (value) =>
                      value
                        ?.split(",")
                        .map((beta) => beta.trim())
                        .filter(Boolean) ?? [],
                  ),
                ),
              ].join(",");
            const outgoing = HttpClientRequest.bodyText(
              HttpClientRequest.post(upstreamUrl.href).pipe(HttpClientRequest.setHeaders(headers)),
              serializedBody,
              "application/json",
            );
            const headersStarted = yield* Clock.currentTimeMillis;
            const requestScope = yield* Scope.fork(yield* Effect.scope);
            pendingFailure = "upstreamError";
            const candidate = yield* HttpClient.withScope(http)
              .execute(outgoing)
              .pipe(
                Effect.provideService(Scope.Scope, requestScope),
                Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
                Effect.timeoutOrElse({
                  duration: service.recovery.responseHeadersTimeoutMs,
                  orElse: () =>
                    Effect.fail(
                      new ModelServiceRequestFailure({
                        detail: `The model service did not return response headers within ${service.recovery.responseHeadersTimeoutMs} ms.`,
                        status: 504,
                        retryable: true,
                        code: "upstream_response_headers_timeout",
                        source: "gateway",
                        timeoutMs: service.recovery.responseHeadersTimeoutMs,
                      }),
                    ),
                }),
              );
            yield* diagnostic({
              event: "response_headers",
              attempt: attemptId,
              status: candidate.status,
              elapsedMs: (yield* Clock.currentTimeMillis) - headersStarted,
            });
            if (candidate.status !== 401 || !dynamicRoute || credentialPool || routeReplayClaimed)
              return candidate;
            routeReplayClaimed = true;
            pendingFailure = "gatewayError";
            yield* Scope.close(requestScope, Exit.void);
            if (!(yield* enabled))
              return yield* new ModelServiceError({
                status: 503,
                detail: "This model service is unavailable.",
              });
            route = yield* refreshRoute(route, attemptId, protocol);
            if (!(yield* enabled))
              return yield* new ModelServiceError({
                status: 503,
                detail: "This model service is unavailable.",
              });
          }
        });
        if (response.status < 200 || response.status >= 300) {
          const status = response.status >= 400 && response.status < 600 ? response.status : 502;
          const reject = Effect.fn("rejectResponse")(function* (errorValue: unknown) {
            const failure = rejectedFailure(
              status,
              errorValue,
              "upstream_http_error",
              `The upstream model service returned HTTP ${response.status}.`,
              response.headers,
            );
            return yield* new ModelServiceRequestFailure({
              ...failure,
              retryAfterMs: retryAfterMilliseconds(
                response.headers["retry-after"],
                yield* Clock.currentTimeMillis,
              ),
            });
          });
          if (restricted) {
            const raw = yield* readRestrictedText(response.stream);
            const sent = optionalFieldsIn(body);
            const parsed = raw.exceeded ? ({ ok: false } as const) : parseRestrictedJson(raw.text);
            const unsupported =
              (response.status === 400 || response.status === 422) &&
              sent.length > 0 &&
              !raw.exceeded
                ? unsupportedOptionalFields(raw.text, sent)
                : [];
            if (unsupported.length > 0)
              return replyResult({
                status: response.status,
                body: parsed.ok ? parsed.value : undefined,
                unsupported,
              });
            if (
              raw.exceeded &&
              (response.status === 400 || response.status === 422) &&
              sent.length > 0
            )
              return replyResult({
                status: response.status,
                body: undefined,
                code: "response_limit",
              });
            if (response.status < 400)
              return replyResult({
                status: response.status,
                body: parsed.ok ? parsed.value : undefined,
              });
            const errorValue = raw.exceeded ? {} : parsed.ok ? parsed.value : raw.text;
            return yield* reject(errorValue);
          }
          const rejectedBody = yield* readRejectedBody(response.stream);
          usage?.observe(rejectedBody.value);
          yield* diagnostic({
            event: "upstream_rejection",
            attempt: attemptId,
            status,
            bodyKind: rejectedBody.kind,
          });
          return yield* reject(rejectedBody.value);
        }
        if (restricted) {
          const raw = yield* readRestrictedText(response.stream);
          if (raw.exceeded)
            return replyResult({
              status: response.status,
              body: undefined,
              code: "response_limit",
            });
          const parsed = parseRestrictedJson(raw.text);
          if (!parsed.ok)
            return replyResult({
              status: response.status,
              body: undefined,
              code: "json_parse_error",
            });
          const result = parsed.value;
          const resultRecord = record(result);
          if (
            resultRecord.error ||
            (protocol === "openai-responses" &&
              (resultRecord.status === "failed" || resultRecord.status === "cancelled"))
          )
            return replyResult({
              status: response.status,
              body: result,
              code: "upstream_error",
            });
          yield* diagnostic({
            event: "response_body_complete",
            attempt: attemptId,
            elapsedMs: (yield* Clock.currentTimeMillis) - started,
          });
          const responseBody = bridge ? yield* bridge.response(result) : result;
          return replyResult({ status: response.status, body: responseBody });
        }
        if (stream) {
          const upstream = makeModelServiceStreamMonitor(protocol);
          const preview = makeModelServiceStreamMonitor(protocol);
          const downstream = makeModelServiceStreamMonitor(incoming);
          const convertedMonitor = bridge ? makeModelServiceStreamMonitor(incoming) : undefined;
          let selectedResponse = false;
          let upstreamEof = false;
          let bridgeFrames = 0;
          let bridgeFinishAttempted = false;
          let convertedFinalized = false;
          let downstreamEnded = false;
          let rememberedResponse = false;
          let downstreamBytes = 0;
          let errorEmitted = false;
          let upstreamErrorCode: string | undefined;
          let outcome = "not_consumed";
          let failureStage: "upstream" | "bridge" | "downstream" | undefined;
          let downstreamExit = "not_started";
          let zeroTokenStopDetected = false;
          const integrityError = (error: unknown) =>
            error instanceof ModelServiceStreamError
              ? error
              : new ModelServiceStreamError({
                  reason: "invalid_stream_event",
                  detail: "The model service sent an invalid stream event.",
                });
          const upstreamRequestId = upstreamErrorDetails(
            {},
            response.headers["x-request-id"] ?? response.headers["request-id"],
            secretValues(),
          ).requestId;
          yield* Effect.addFinalizer((exit) =>
            Effect.gen(function* () {
              if (outcome === "not_consumed" && (yield* tracking.cancelled))
                outcome = "request_cancelled";
              if (outcome === "not_consumed" && !(yield* enabled)) outcome = "service_disabled";
              if (
                outcome === "not_consumed" &&
                Exit.isFailure(exit) &&
                Cause.hasInterrupts(exit.cause)
              )
                outcome = selectedResponse ? "downstream_interrupted" : "attempt_interrupted";
              if (selectedResponse && outcome === "not_consumed") outcome = "downstream_stopped";
              if (outcome === "not_consumed") outcome = "attempt_stopped_before_selection";
              const upstreamState = selectedResponse ? upstream.snapshot() : preview.snapshot();
              const downstreamState = downstream.snapshot();
              const { terminal } = downstreamState;
              if (outcome === "request_cancelled") usageFailure = "cancelled";
              else if (terminal === "incomplete") {
                const reasons = upstreamState.finishReasons.length
                  ? upstreamState.finishReasons
                  : downstreamState.finishReasons;
                usageFailure = reasons.some((reason) =>
                  ["length", "max_tokens", "max_output_tokens", "MAX_TOKENS"].includes(reason),
                )
                  ? "outputLimit"
                  : "incomplete";
              } else if (terminal === "failed" || terminal === "error")
                usageFailure = "upstreamError";
              else if (
                outcome === "downstream_interrupted" ||
                outcome === "downstream_stopped" ||
                outcome === "downstream_failed"
              )
                usageFailure =
                  terminal === "completed" ? "interruptedAfterCompletion" : "interrupted";
              else if (outcome === "attempt_interrupted") usageFailure = "interrupted";
              else if (failureStage || outcome === "service_disabled")
                usageFailure =
                  failureStage === "upstream" && outcome !== "preview_limit"
                    ? "upstreamError"
                    : "gatewayError";
              yield* diagnostic({
                event: "stream_terminal",
                attempt: attemptId,
                selectedResponse,
                outcome,
                failureStage,
                upstreamRequestId,
                upstreamEof,
                upstream: upstreamState,
                converted: bridge !== undefined,
                bridgeFrames,
                bridgeFinishAttempted,
                convertedFinalized,
                bridge: convertedMonitor?.snapshot(),
                bridgeState: bridge?.snapshot(),
                downstream: downstreamState,
                downstreamBytes,
                downstreamEnded,
                errorEmitted,
                downstreamExit,
                zeroTokenStopDetected,
                delivery: "network_receipt_unconfirmed",
              });
            }),
          );
          const checked = <A, E, R>(
            stage: NonNullable<typeof failureStage>,
            effect: Effect.Effect<A, E, R>,
          ) =>
            effect.pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  failureStage = stage;
                  outcome =
                    error instanceof ModelServiceStreamError ? error.reason : `${stage}_error`;
                }),
              ),
            );
          const rawPull = yield* Stream.toPull(response.stream);
          const pending: Uint8Array[] = [];
          let buffered = 0;
          let progress = false;
          while (
            !progress ||
            (checkToolBatch && buffered < 256 * 1024 && preview.snapshot().terminal === "none")
          ) {
            const chunks = yield* rawPull.pipe(
              Pull.catchDone(() =>
                Effect.gen(function* () {
                  upstreamEof = true;
                  outcome = "ended_before_output";
                  yield* checked(
                    "upstream",
                    Effect.try({ try: () => preview.finish(), catch: integrityError }),
                  );
                  return yield* new ModelServiceRequestFailure({
                    detail: "The model service stream ended before producing a usable response.",
                    status: 502,
                    retryable: true,
                    code: "upstream_stream_ended_before_output",
                    source: "upstream",
                  });
                }),
              ),
              Effect.tapError(() =>
                Effect.sync(() => {
                  failureStage = "upstream";
                  if (outcome === "not_consumed") outcome = "upstream_transport_error";
                }),
              ),
            );
            for (const chunk of chunks) {
              pending.push(chunk);
              buffered += chunk.length;
              if (buffered > 1024 * 1024) {
                outcome = "preview_limit";
                failureStage = "upstream";
                return yield* new ModelServiceRequestFailure({
                  detail:
                    "The model service sent too much data before producing a usable response.",
                  status: 502,
                  retryable: false,
                  code: "gateway_preview_limit",
                  source: "gateway",
                });
              }
              const frames = yield* checked(
                "upstream",
                Effect.try({ try: () => preview.push(chunk), catch: integrityError }),
              ).pipe(
                Effect.mapError((error) =>
                  checkToolBatch && error.invalidTool
                    ? new ModelServiceRequestFailure({
                        status: 502,
                        detail: error.detail,
                        code: "invalid_response_tool_call",
                        source: "upstream",
                        retryable: false,
                      })
                    : error,
                ),
              );
              for (const frame of frames) {
                const event = modelServiceStreamEvent(protocol, frame);
                if (event.error) {
                  outcome = "upstream_error";
                  failureStage = "upstream";
                  const error = parseUpstreamError(event.error);
                  const details = upstreamErrorDetails(error);
                  const status = Number(error.status ?? error.code);
                  const retryable = isRetryableModelServiceError(
                    status >= 400 && status < 600 ? status : 502,
                    { ...error, ...(details.code ? { code: details.code } : {}) },
                  );
                  return yield* rejectedFailure(
                    details.code === "invalid_encrypted_content"
                      ? 400
                      : status >= 400 && status < 600
                        ? status
                        : retryable
                          ? 502
                          : 400,
                    error,
                    "upstream_stream_error",
                    "The model service returned a stream error before producing a usable response.",
                    response.headers,
                  );
                }
                progress ||= event.progress;
              }
            }
          }
          usage?.ready();
          yield* diagnostic({
            event: "first_usable_output",
            attempt: attemptId,
            elapsedMs: (yield* Clock.currentTimeMillis) - started,
          });
          selectedResponse = true;
          const source = Stream.concat(
            Stream.fromIterable(pending),
            Stream.fromPull(Effect.succeed(rawPull)),
          ).pipe(
            Stream.onError((cause) =>
              Effect.sync(() => {
                if (failureStage === undefined && !Cause.hasInterrupts(cause)) {
                  failureStage = "upstream";
                  outcome = "upstream_transport_error";
                }
              }),
            ),
          );
          const checkedSource = source.pipe(
            Stream.mapEffect((chunk) =>
              checked(
                "upstream",
                Effect.try({
                  try: () => {
                    const frames = upstream.push(chunk);
                    for (const frame of frames) {
                      usage?.observeFrame(frame);
                      const error = modelServiceStreamEvent(protocol, frame).error;
                      if (error)
                        upstreamErrorCode = upstreamErrorDetails(parseUpstreamError(error)).code;
                    }
                    return { chunk, frames };
                  },
                  catch: integrityError,
                }),
              ).pipe(
                Effect.flatMap((result) => {
                  if (!upstream.isZeroTokenStop()) return Effect.succeed(result);
                  zeroTokenStopDetected = true;
                  outcome = "zero_token_stop";
                  failureStage = "upstream";
                  return Effect.fail(
                    new ModelServiceError({ detail: ZERO_TOKEN_STOP_MESSAGE, status: 502 }),
                  );
                }),
              ),
            ),
          );
          const converted = bridge
            ? checkedSource.pipe(
                Stream.flatMap(({ frames }) => Stream.fromIterable(frames)),
                Stream.mapEffect((frame) => {
                  bridgeFrames++;
                  return checked("bridge", bridge.chunk(frame));
                }),
                Stream.flatMap(Stream.fromIterable),
                Stream.mapEffect((chunk) =>
                  checked(
                    "bridge",
                    Effect.try({
                      try: () => {
                        convertedMonitor?.push(chunk);
                        return chunk;
                      },
                      catch: integrityError,
                    }),
                  ),
                ),
              )
            : checkedSource.pipe(Stream.map(({ chunk }) => chunk));
          const responseStream = makeModelServiceResponseStream(incoming, downstreamModel);
          const finalized = Stream.concat(
            converted,
            Stream.unwrap(
              Effect.gen(function* () {
                upstreamEof = true;
                yield* checked(
                  "upstream",
                  Effect.try({ try: () => upstream.finish(), catch: integrityError }),
                );
                bridgeFinishAttempted = bridge !== undefined;
                const tail = bridge ? yield* checked("bridge", bridge.finish()) : [];
                if (convertedMonitor) {
                  yield* checked(
                    "bridge",
                    Effect.try({
                      try: () => {
                        for (const chunk of tail) convertedMonitor.push(chunk);
                        convertedMonitor.finish();
                      },
                      catch: integrityError,
                    }),
                  );
                  convertedFinalized = true;
                }
                return Stream.fromIterable(tail);
              }),
            ),
          ).pipe(
            Stream.mapEffect((chunk) =>
              checked(
                "downstream",
                Effect.try({
                  try: () => {
                    const bytes = responseStream.push(chunk);
                    downstream.push(bytes);
                    if (!rememberedResponse && protocol === "openai-responses" && !bridge) {
                      const response = downstream.responseState();
                      if (response) {
                        rememberState(response);
                        rememberedResponse = true;
                      }
                    }
                    downstreamBytes += bytes.length;
                    return bytes;
                  },
                  catch: integrityError,
                }),
              ),
            ),
            Stream.filter((chunk) => chunk.length > 0),
            Stream.concat(
              Stream.fromEffect(
                checked(
                  "downstream",
                  Effect.try({
                    try: () => {
                      responseStream.finish();
                      downstream.finish();
                      downstreamEnded = true;
                      const terminal = downstream.snapshot().terminal;
                      outcome = terminal === "completed" ? "completed" : terminal;
                      completed = outcome === "completed" && !failureStage;
                    },
                    catch: integrityError,
                  }),
                ),
              ).pipe(Stream.drain),
            ),
          );
          const streamError = (code: string, message: string) =>
            new TextEncoder().encode(
              `event: error\ndata: ${JSON.stringify(
                incoming === "gemini"
                  ? {
                      error: {
                        code: code === "cox_model_service_request_cancelled" ? 499 : 502,
                        status:
                          code === "cox_model_service_request_cancelled" ? "CANCELLED" : "INTERNAL",
                        message,
                      },
                    }
                  : incoming === "openai-responses"
                    ? { type: "error", code, message, param: null }
                    : {
                        type: "error",
                        error: {
                          type:
                            code === "cox_model_service_request_cancelled"
                              ? "request_cancelled"
                              : "stream_error",
                          code,
                          message,
                        },
                      },
              )}\n\n`,
            );
          const bytes = finalized.pipe(
            Stream.interruptWhen(
              Effect.gen(function* () {
                while (true) {
                  if (yield* tracking.cancelled) {
                    outcome = "request_cancelled";
                    return yield* new ModelServiceRequestCancelled({
                      detail: "The model service request was cancelled.",
                    });
                  }
                  if (!(yield* enabled)) {
                    outcome = "service_disabled";
                    return yield* new ModelServiceError({
                      detail: "This model service is unavailable.",
                      status: 503,
                    });
                  }
                  yield* Effect.sleep(250);
                }
              }),
            ),
            Stream.onError((cause) =>
              Effect.sync(() => {
                if (Cause.hasInterrupts(cause)) outcome = "downstream_interrupted";
                else if (outcome === "not_consumed") outcome = "stream_error";
              }),
            ),
            Stream.catch((error) => {
              if (
                downstream.snapshot().terminal === "error" ||
                downstream.snapshot().terminal === "failed"
              )
                return Stream.empty;
              errorEmitted = true;
              const cancelled = error instanceof ModelServiceRequestCancelled;
              const unavailable = outcome === "service_disabled";
              return Stream.succeed(
                streamError(
                  cancelled
                    ? "cox_model_service_request_cancelled"
                    : upstreamErrorCode
                      ? upstreamErrorCode
                      : zeroTokenStopDetected
                        ? ZERO_TOKEN_STOP_CODE
                        : unavailable
                          ? "cox_model_service_unavailable"
                          : error instanceof ModelServiceStreamError || isModelServiceError(error)
                            ? "cox_model_service_incomplete_stream"
                            : "cox_model_service_stream_interrupted",
                  redactRouteText(
                    cancelled
                      ? error.detail
                      : upstreamErrorCode
                        ? `The model service returned a stream error (${upstreamErrorCode}).`
                        : zeroTokenStopDetected
                          ? ZERO_TOKEN_STOP_MESSAGE
                          : unavailable
                            ? "This model service is unavailable."
                            : error instanceof ModelServiceStreamError
                              ? error.detail
                              : "Connection lost: the model service stream was interrupted before protocol completion.",
                  ),
                ),
              );
            }),
            Stream.onExit((exit) =>
              Effect.sync(() => {
                downstreamExit = Exit.isFailure(exit)
                  ? Cause.hasInterrupts(exit.cause)
                    ? "interrupted"
                    : "failed"
                  : downstreamEnded
                    ? "exhausted"
                    : "stopped";
                if (Exit.isFailure(exit) && failureStage === undefined) {
                  failureStage = "downstream";
                  outcome = `downstream_${downstreamExit}`;
                }
              }),
            ),
          );
          return gatewayResult(
            HttpServerResponse.stream(bytes, {
              contentType: "text/event-stream",
              headers: { "cache-control": "no-cache" },
            }),
          );
        }
        const result = yield* response.json.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(32 * 1024 * 1024)),
          Effect.mapError((error) =>
            error.reason.cause instanceof SyntaxError
              ? new ModelServiceRequestFailure({
                  detail: "The model service returned an invalid JSON response.",
                  status: 502,
                  retryable: false,
                  code: "upstream_invalid_response",
                  source: "upstream",
                })
              : error,
          ),
        );
        usage?.observe(result);
        const error = parseUpstreamError(result);
        const details = upstreamErrorDetails(error);
        if (
          record(result).error ||
          (details.code && !modelServiceResponseIsValid(protocol, result))
        ) {
          const status = Number(error.status ?? error.code);
          return yield* rejectedFailure(
            details.code === "invalid_encrypted_content"
              ? 400
              : status >= 400 && status < 600
                ? status
                : 502,
            error,
            "upstream_response_error",
            "The model service returned an error in a successful HTTP response.",
            response.headers,
          );
        }
        if (!countTokens && !modelServiceResponseIsValid(protocol, result))
          return yield* new ModelServiceRequestFailure({
            detail: "The model service returned an empty or invalid response.",
            status: 502,
            retryable: true,
            code: "upstream_invalid_response",
            source: "upstream",
          });
        yield* diagnostic({
          event: "response_body_complete",
          attempt: attemptId,
          elapsedMs: (yield* Clock.currentTimeMillis) - started,
        });
        if (protocol === "openai-chat" && !countTokens) {
          const output = chatResponseOutput(result);
          yield* diagnostic({ event: "response_output", attempt: attemptId, output });
          if (output.zeroTokenStop)
            return yield* new ModelServiceRequestFailure({
              detail: ZERO_TOKEN_STOP_MESSAGE,
              code: ZERO_TOKEN_STOP_CODE,
              status: 502,
              retryable: false,
              source: "gateway",
            });
        }
        if (protocol === "openai-responses" && !bridge) rememberState(result);
        pendingFailure = "gatewayError";
        const responseBody = bridge ? yield* bridge.response(result) : result;
        usage?.ready();
        completed = true;
        return gatewayResult(
          HttpServerResponse.jsonUnsafe(
            downstreamModel
              ? withResponseModel(responseBody, downstreamModel, incoming)
              : responseBody,
          ),
        );
      },
      Effect.mapError((error) =>
        error instanceof ModelServiceRequestFailure
          ? error
          : error instanceof ModelServiceStreamError
            ? new ModelServiceRequestFailure({
                detail: redactRouteText(error.detail),
                status: 502,
                retryable: true,
                code: "upstream_incomplete_stream",
                source: "upstream",
              })
            : new ModelServiceRequestFailure({
                detail: isModelServiceError(error)
                  ? redactRouteText(error.detail)
                  : "The model service connection failed or timed out.",
                status: isModelServiceError(error) ? (error.status ?? 502) : 502,
                retryable: !isModelServiceError(error),
                code: isModelServiceError(error)
                  ? "gateway_protocol_error"
                  : "upstream_transport_error",
                source: "gateway",
              }),
      ),
      Effect.catchTag("ModelServiceRequestFailure", (error) =>
        error.code === "context_length_exceeded" ||
        (error.code === "upstream_invalid_response" && !error.retryable)
          ? Effect.succeed(
              restricted
                ? replyResult({ status: error.status, body: undefined })
                : gatewayResult(recoveryFailureResponse(incoming, error)),
            )
          : Effect.fail(error),
      ),
    );
    const stateful =
      countTokens ||
      routing.statefulResponses ||
      Boolean(body.background || body.previous_response_id || body.conversation);
    const convertedTools = record(initialBridge?.body ?? body).tools;
    const upstreamTools = hasUpstreamTools({ tools: convertedTools });
    const guardToolBatch =
      stream &&
      incoming === "openai-responses" &&
      initialProtocol === incoming &&
      /(?:^|\/)kimi-k3\.1-pro$/i.test(selected.id) &&
      !stateful &&
      (body.store === undefined || body.store === false) &&
      body.tool_choice !== "none" &&
      service.recovery.retryEnabled &&
      service.recovery.maxAttempts > 1 &&
      !upstreamTools &&
      Array.isArray(body.tools) &&
      body.tools.some((tool) => record(tool).type === "function");
    const advertisedTimeout = Number(requestHeaders?.["x-stainless-timeout"]) * 1000;
    const clientTimeoutMs = Math.min(
      Number.isFinite(advertisedTimeout) && advertisedTimeout > 0 ? advertisedTimeout : Infinity,
      runtime?.driver === "claudeAgent" ? CLAUDE_RESPONSE_HEADERS_DEADLINE_MS : Infinity,
    );
    const clientBudgetMs = Math.floor(
      clientTimeoutMs - Math.min(CLIENT_DEADLINE_MARGIN_MS, clientTimeoutMs / 10),
    );
    const basePolicy = restricted
      ? {
          ...service.recovery,
          retryEnabled:
            service.recovery.retryEnabled &&
            !stateful &&
            (!upstreamTools || service.recovery.retryToolRequests),
          hedgeEnabled: false,
        }
      : {
          ...service.recovery,
          budgetMs: Math.max(1, Math.min(service.recovery.budgetMs, clientBudgetMs)),
          retryEnabled:
            service.recovery.retryEnabled &&
            !stateful &&
            (!upstreamTools || service.recovery.retryToolRequests),
          hedgeEnabled:
            service.recovery.hedgeEnabled && !stateful && !upstreamTools && !guardToolBatch,
        };
    const remainingMs =
      Math.min(deadline, startedAt + clientBudgetMs) - (yield* Clock.currentTimeMillis);
    const policy = multi
      ? {
          ...basePolicy,
          budgetMs: Math.max(1, Math.min(basePolicy.budgetMs, Math.floor(remainingMs / remaining))),
          maxAttempts: Math.min(firstPolicy.maxAttempts - attempts, basePolicy.maxAttempts),
          hedgeEnabled: false,
          retryNonTransientErrors: false,
          retryOn429: false,
        }
      : basePolicy;
    if (multi && remainingMs <= 0)
      return yield* new ModelServiceRequestFailure({
        status: 504,
        detail: "The model service recovery budget was exhausted.",
        retryable: false,
        attempts: 0,
      });
    const reasoning = modelServiceHasReasoning(body, selected.supportsReasoning);
    if (!restricted)
      yield* diagnostic({
        event: "policy",
        configured: service.recovery,
        effective: policy,
        ...(Number.isFinite(clientTimeoutMs) ? { clientTimeoutMs } : {}),
        budgetLimitedBy:
          policy.budgetMs < service.recovery.budgetMs ? "client_timeout" : "configured",
        reasoning,
        hedgeDelayMs: reasoning ? policy.reasoningHedgeDelayMs : policy.hedgeDelayMs,
        hedgeDisabledReason: !service.recovery.hedgeEnabled
          ? "configured_off"
          : stateful
            ? "stateful_request"
            : upstreamTools
              ? "upstream_tools"
              : guardToolBatch
                ? "tool_batch_validation"
                : undefined,
        retryDisabledReason: !service.recovery.retryEnabled
          ? "configured_off"
          : stateful
            ? "stateful_request"
            : upstreamTools && !service.recovery.retryToolRequests
              ? "upstream_tools"
              : undefined,
      });
    return yield* recoverModelServiceRequest({
      policy,
      reasoning,
      load,
      enabled,
      cancelled: tracking.cancelled,
      attempt,
      repair: Effect.fn("ModelServiceGateway.repair")(function* (
        error: ModelServiceRequestFailure,
      ) {
        if (error.code === "invalid_response_tool_call") {
          if (!guardToolBatch || currentProtocol !== "openai-responses" || serializeToolCalls)
            return false;
          serializeToolCalls = true;
          yield* diagnostic({
            event: "request_repaired",
            reason: error.code,
            repair: "disable_parallel_tool_calls",
          });
          return true;
        }
        if (error.code === "unsupported_forced_tool_choice") {
          if (
            currentProtocol !== "openai-chat" ||
            !canRepairForcedToolChoice ||
            relaxForcedToolChoice
          )
            return false;
          relaxForcedToolChoice = true;
          yield* diagnostic({
            event: "request_repaired",
            reason: error.code,
            repair: "automatic_tool_choice",
          });
          return true;
        }
        if (error.code === "incompatible_tool_choice_thinking") {
          if (
            (currentProtocol !== "openai-chat" && currentProtocol !== "anthropic-messages") ||
            !canRepairForcedToolThinking ||
            disableForcedToolThinking
          )
            return false;
          disableForcedToolThinking = true;
          yield* diagnostic({
            event: "request_repaired",
            reason: error.code,
            repair: "disabled_thinking_for_forced_tool",
          });
          return true;
        }
        if (
          currentProtocol !== "openai-responses" ||
          !hasEncryptedReasoning ||
          omitEncryptedReasoning
        )
          return false;
        omitEncryptedReasoning = true;
        yield* diagnostic({
          event: "request_repaired",
          reason: "invalid_encrypted_content",
          repair: "removed_encrypted_reasoning",
        });
        return true;
      }),
      fallbackProtocol: Effect.fn("ModelServiceGateway.fallbackProtocol")(function* (
        error: ModelServiceRequestFailure,
      ) {
        if (
          countTokens ||
          stateful ||
          protocolIndex + 1 >= candidateProtocols.length ||
          error.source !== "upstream" ||
          [401, 402, 403, 408, 409, 413, 425, 429, 499].includes(error.status) ||
          [
            "authentication_error",
            "permission_error",
            "invalid_api_key",
            "rate_limit_error",
            "insufficient_quota",
            "insufficient_user_quota",
            "billing_hard_limit_reached",
            "context_length_exceeded",
            "string_above_max_length",
            "invalid_encrypted_content",
            "content_filter",
            "content_policy_violation",
            "cyber_policy",
            "safety_violation",
            "max_output_tokens",
            "model_not_found",
          ].includes(error.code ?? "") ||
          !(
            error.code === "unsupported_protocol" ||
            error.status === 404 ||
            error.status === 405 ||
            error.status === 501
          )
        ) {
          return false;
        }
        const fromProtocol = currentProtocol;
        protocolIndex += 1;
        currentProtocol = candidateProtocols[protocolIndex]!;
        hasEncryptedReasoning = false;
        omitEncryptedReasoning = replayPolicy === "omit";
        disableForcedToolThinking = false;
        canRepairForcedToolThinking = false;
        relaxForcedToolChoice = false;
        canRepairForcedToolChoice = false;
        yield* diagnostic({
          event: "request_repaired",
          reason: error.code ?? `http_${error.status}`,
          repair: "fallback_upstream_protocol",
          fromProtocol,
          toProtocol: currentProtocol,
        });
        return true;
      }),
      ...(multi && !stateful && !upstreamTools
        ? {
            nextChannel: (error: ModelServiceRequestFailure) => {
              const kind = routeFailure(error);
              if (kind === "credential") return credentialPool;
              return (
                kind !== undefined &&
                (kind !== "quota" || runtime?.binding.allowPaidFallback === true)
              );
            },
          }
        : {}),
      progress: (progress) => {
        if (!multi) return tracking.progress(progress);
        return tracking.progress({
          ...progress,
          attempt: attempts + progress.attempt,
          maxAttempts: firstPolicy.maxAttempts,
          ...(channel
            ? {
                channel,
                phase:
                  progress.phase === "waiting"
                    ? ("retrying" as const)
                    : progress.phase === "responded"
                      ? ("recovered" as const)
                      : progress.phase,
              }
            : {}),
        });
      },
      diagnostic: (event) => {
        if (event.event === "attempt_closed" && event.attempt !== undefined) {
          if (event.reason === "client_disconnected")
            closedAttempts.set(event.attempt, "interrupted");
          else if (
            ["winner_selected", "request_repaired", "protocol_fallback"].includes(
              event.reason ?? "",
            )
          )
            closedAttempts.set(event.attempt, "cancelled");
        }
        return diagnostic({ ...event });
      },
    }).pipe(
      Effect.catchTags({
        ModelServiceRequestCancelled: (error) =>
          restricted
            ? Effect.fail(new ModelServiceError({ status: 502, detail: error.detail }))
            : Effect.succeed(
                gatewayResult(
                  gatewayErrorResponse(incoming, 499, {
                    type: "request_cancelled",
                    message: error.detail,
                    code: "cox_model_service_request_cancelled",
                  }),
                ),
              ),
        ModelServiceRequestFailure: (
          error,
        ): Effect.Effect<ForwardResult, ModelServiceError | ModelServiceRequestFailure> =>
          multi
            ? Effect.fail(error)
            : restricted
              ? error.source === "upstream" && error.status >= 400 && error.status < 600
                ? Effect.succeed(replyResult({ status: error.status, body: undefined }))
                : Effect.fail(
                    new ModelServiceError({
                      status:
                        error.status === 400 ||
                        error.status === 422 ||
                        error.status === 501 ||
                        error.status === 503
                          ? error.status
                          : 502,
                      detail:
                        error.code === "gateway_protocol_error"
                          ? error.detail
                          : error.status === 503
                            ? "This model service is unavailable."
                            : "The model service request could not be completed.",
                    }),
                  )
              : Effect.succeed(gatewayResult(recoveryFailureResponse(incoming, error))),
      }),
    );
  });
  const handle = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const result = yield* forward({ restricted: false, request }).pipe(
      Effect.catchTag("ModelServiceError", (error) =>
        Effect.succeed(
          gatewayResult(
            gatewayErrorResponse(
              incomingProtocol(new URL(request.url, "http://127.0.0.1").pathname),
              error.status ?? 502,
              { message: error.detail },
            ),
          ),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.succeed(
              gatewayResult(
                gatewayErrorResponse(
                  incomingProtocol(new URL(request.url, "http://127.0.0.1").pathname),
                  502,
                  {
                    message: "The model service request could not be completed.",
                  },
                ),
              ),
            ),
      ),
    );
    return result.kind === "gateway"
      ? result.response
      : yield* Effect.die("Restricted generation result reached the public model gateway route.");
  });
  const generate: GatewayGenerate = Effect.fn("ModelServiceGateway.generate")(function* (
    input: GatewayGeneration,
  ) {
    const incoming = input.protocol;
    const requestId = yield* crypto.uuidV4();
    const tracking = lifecycle.request(undefined, requestId);
    yield* Effect.annotateCurrentSpan({ requestId, serviceId: input.serviceId, incoming });
    if (input.body.stream === true)
      return yield* new ModelServiceError({
        status: 400,
        detail: "Streaming is not supported for restricted generation.",
      });
    const validate = settings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ModelServiceError({
            status: 503,
            detail: "This model service is unavailable.",
            cause,
          }),
      ),
      Effect.flatMap((current) => {
        const instance = Object.hasOwn(current.providerInstances, input.selection.instanceId)
          ? current.providerInstances[input.selection.instanceId]
          : undefined;
        if (
          !instance?.modelService ||
          !resolveProjectProviderInstanceEnabled(
            current,
            input.projectId ?? null,
            input.selection.instanceId,
          )
        )
          return Effect.fail(
            new ModelServiceError({
              status: 503,
              detail: "This model service is unavailable.",
            }),
          );
        const target = resolveModelServiceSelectionTarget(current, input.selection);
        if (
          !target ||
          !isModelServiceTargetAvailable(target) ||
          target.ref.serviceId !== input.serviceId ||
          target.ref.modelId !== input.modelId ||
          target.service.revision !== input.serviceRevision ||
          (target.service.driver === undefined
            ? !isAllowedUpstreamUrl(target.service.baseUrl)
            : target.service.baseUrl !== "" && !isAllowedUpstreamUrl(target.service.baseUrl)) ||
          (input.endpoint !== undefined && target.service.baseUrl !== input.endpoint)
        )
          return Effect.fail(
            new ModelServiceError({
              status: 503,
              detail: "This model service is unavailable.",
            }),
          );
        return Effect.succeed(target);
      }),
    );
    const target = yield* validate;
    const enabled = validate.pipe(
      Effect.map((currentTarget) => sameModelServiceRoute(currentTarget.service, target.service)),
      Effect.orElseSucceed(() => false),
    );
    const result = yield* Effect.scoped(
      forward({
        restricted: true,
        incoming,
        body: input.body,
        target,
        requestId,
        tracking,
        enabled,
      }),
    );
    if (result.kind === "gateway")
      return yield* new ModelServiceError({
        status: 502,
        detail: "The model service request could not be completed.",
      });
    return result.reply;
  });
  return { materialize, handle, lifecycle, generate };
});

export const layer = Layer.effect(ModelServiceGateway)(make);
export const layerRoutes = HttpRouter.add(
  "*",
  "/api/model-gateway/*",
  Effect.flatMap(ModelServiceGateway, (gateway) => gateway.handle),
);
