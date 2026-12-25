import {
  ModelServiceError,
  type ModelServiceConfig,
  type ModelServiceId,
  type ModelServiceModel,
  type ModelServicePluginManifest,
  type ModelServiceProtocol,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { PluginHost } from "./plugins.ts";

export interface PrepareInput {
  readonly serviceId: ModelServiceId;
  readonly service: ModelServiceConfig;
  readonly modelId: string;
  readonly protocol: ModelServiceProtocol;
  readonly attempt: number;
  readonly previous?: PreparedRoute;
}

export interface PreparedRoute {
  baseUrl: string;
  headers: Record<string, string>;
}

type CacheScope = "service" | "model" | "request";
type AuthHeaderMode = "default" | "bearer" | "x-api-key";
type HeaderEntry = { readonly name: string; readonly value: string };
type HeaderMap = Map<string, HeaderEntry>;
type HeaderValidation =
  | { readonly ok: true; readonly headers: HeaderMap }
  | { readonly ok: false; readonly error: ModelServiceError };

interface InternalRoute {
  readonly route: PreparedRoute;
  readonly scope: CacheScope;
  readonly refreshAt: number | null;
  readonly baseKey: string;
  readonly modelKey: string;
}

interface Inflight {
  readonly deferred: Deferred.Deferred<InternalRoute, ModelServiceError>;
  readonly previous?: PreparedRoute;
  readonly baseKey: string;
  readonly modelKey: string;
}

const AUTH_HEADER_NAMES: ReadonlyArray<string> = ["authorization", "x-api-key", "x-goog-api-key"];
const FORBIDDEN_HEADERS: Readonly<Record<string, true>> = {
  connection: true,
  "content-length": true,
  expect: true,
  host: true,
  "keep-alive": true,
  "proxy-authorization": true,
  "proxy-connection": true,
  te: true,
  trailer: true,
  "transfer-encoding": true,
  upgrade: true,
};
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const INVALID_HEADER_VALUE_PATTERN = /[\u0000-\u0008\u000A-\u001F\u007F]/;
const INVALID_URL_CHARACTER_PATTERN = /[\u0000-\u0020\u007F]/;
const MAX_PREPARE_REFRESH_MARGIN_MS = 30_000;
const MAX_SUPERSEDED_CHAIN = 32;
const modelBaseUrls = new WeakMap<readonly ModelServiceModel[], Map<string, string | undefined>>();

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const failure = (detail: string, status?: 400 | 422 | 501 | 502 | 503) =>
  Effect.fail(new ModelServiceError({ detail, ...(status === undefined ? {} : { status }) }));

const protocolDefaultHeaders = (protocol: ModelServiceProtocol): Record<string, string> =>
  protocol === "anthropic-messages" ? { "anthropic-version": "2023-06-01" } : {};

const authHeaderName = (
  service: Pick<ModelServiceConfig, "authHeaderMode">,
  protocol: ModelServiceProtocol,
): string => {
  const mode: AuthHeaderMode = service.authHeaderMode ?? "default";
  if (mode === "bearer") return "authorization";
  if (mode === "x-api-key") return "x-api-key";
  return protocol === "anthropic-messages"
    ? "x-api-key"
    : protocol === "gemini"
      ? "x-goog-api-key"
      : "authorization";
};

const authHeaderRecord = (
  service: Pick<ModelServiceConfig, "authHeaderMode">,
  protocol: ModelServiceProtocol,
  token: string,
): Record<string, string> => {
  const name = authHeaderName(service, protocol);
  return { [name]: name === "authorization" ? `Bearer ${token}` : token };
};

const mergeHeaderLayers = (
  layers: ReadonlyArray<Readonly<Record<string, string>>>,
): Record<string, string> => {
  const merged = new Map<string, HeaderEntry>();
  for (const layer of layers)
    for (const [name, value] of Object.entries(layer))
      merged.set(name.toLowerCase(), { name, value });
  return Object.fromEntries(
    [...merged.values()].map(({ name, value }): [string, string] => [name, value]),
  );
};

export function modelServiceHeaders(
  service: ModelServiceConfig,
  protocol: ModelServiceProtocol,
): Record<string, string> {
  return mergeHeaderLayers([
    protocolDefaultHeaders(protocol),
    service.headers ?? {},
    typeof service.apiKey === "string" && service.apiKey.length > 0
      ? authHeaderRecord(service, protocol, service.apiKey)
      : {},
  ]);
}

const validateHeaderLayer = (
  headers: Readonly<Record<string, unknown>>,
  detail: string,
): HeaderValidation => {
  const normalized: HeaderMap = new Map();
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME_PATTERN.test(name))
      return { ok: false, error: new ModelServiceError({ detail }) };
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS[lower] === true)
      return { ok: false, error: new ModelServiceError({ detail }) };
    if (typeof value !== "string" || INVALID_HEADER_VALUE_PATTERN.test(value))
      return { ok: false, error: new ModelServiceError({ detail }) };
    const existing = normalized.get(lower);
    if (existing !== undefined) {
      if (existing.value !== value || existing.name !== name)
        return { ok: false, error: new ModelServiceError({ detail }) };
      continue;
    }
    normalized.set(lower, { name, value });
  }
  return { ok: true, headers: normalized };
};

const mergeHeaderMaps = (base: HeaderMap, overlay: HeaderMap): HeaderMap => {
  const merged = new Map(base);
  for (const [lower, entry] of overlay) merged.set(lower, entry);
  return merged;
};

const headerRecord = (headers: HeaderMap): Record<string, string> =>
  Object.fromEntries(
    [...headers.values()].map(({ name, value }): [string, string] => [name, value]),
  );

const stripAuthHeaders = (headers: HeaderMap): HeaderMap => {
  const stripped = new Map(headers);
  for (const name of AUTH_HEADER_NAMES) stripped.delete(name);
  return stripped;
};

const staticHeaderMap = (
  service: Pick<ModelServiceConfig, "headers" | "apiKey" | "authHeaderMode">,
  protocol: ModelServiceProtocol,
): Effect.Effect<HeaderMap, ModelServiceError> =>
  Effect.gen(function* () {
    const layers: ReadonlyArray<Readonly<Record<string, unknown>>> = [
      protocolDefaultHeaders(protocol),
      service.headers ?? {},
      typeof service.apiKey === "string" && service.apiKey.length > 0
        ? authHeaderRecord(service, protocol, service.apiKey)
        : {},
    ];
    const merged: HeaderMap = new Map();
    for (const layer of layers) {
      const validated = validateHeaderLayer(layer, "The model service returned an invalid header.");
      if (!validated.ok) return yield* validated.error;
      for (const [lower, entry] of validated.headers) merged.set(lower, entry);
    }
    return merged;
  });

const isLoopbackHostname = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  if (!host.startsWith("127.")) return false;
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

const pluginUrlAllowed = (manifest: ModelServicePluginManifest, value: string): boolean => {
  if (INVALID_URL_CHARACTER_PATTERN.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "http:") {
    if (!isLoopbackHostname(url.hostname)) return false;
  } else if (url.protocol !== "https:") {
    return false;
  }
  const allowedHosts = manifest.permissions?.allowedHosts ?? [];
  const host = url.host.toLowerCase();
  return allowedHosts.some((allowed) => allowed.toLowerCase() === host);
};

export function assertPluginUrl(
  manifest: ModelServicePluginManifest,
  url: string,
): Effect.Effect<void, ModelServiceError> {
  return pluginUrlAllowed(manifest, url) ? Effect.void : failure("The plugin URL is not allowed.");
}

const staticBaseUrlError = (value: unknown): ModelServiceError | undefined => {
  if (typeof value !== "string" || value.length === 0 || INVALID_URL_CHARACTER_PATTERN.test(value))
    return new ModelServiceError({ detail: "The model service base URL is invalid." });
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return new ModelServiceError({ detail: "The model service base URL is invalid." });
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return new ModelServiceError({ detail: "The model service base URL is invalid." });
  return undefined;
};

const fallbackBaseUrl = (input: PrepareInput): string => {
  const models = input.service.models;
  if (models === undefined || models.length === 0) return input.service.baseUrl;
  let index = modelBaseUrls.get(models);
  if (index === undefined) {
    index = new Map();
    for (const model of models) if (!index.has(model.id)) index.set(model.id, model.baseUrl);
    modelBaseUrls.set(models, index);
  }
  return index.get(input.modelId) ?? input.service.baseUrl;
};

const prepareKeys = (
  input: PrepareInput,
): { readonly baseKey: string; readonly modelKey: string } => {
  const service = input.service;
  const headers = service.headers ?? {};
  const driver =
    service.driver === undefined
      ? null
      : [service.driver.kind, service.driver.config, service.driver.secrets];
  const baseKey = JSON.stringify([
    input.serviceId,
    input.protocol,
    fallbackBaseUrl(input),
    service.revision,
    service.baseUrl,
    service.authHeaderMode ?? "default",
    service.apiKey ?? null,
    service.authCommand ?? null,
    driver,
    JSON.stringify(
      Object.keys(headers)
        .sort()
        .map((key) => [key, headers[key]]),
    ),
  ]);
  return { baseKey, modelKey: `${baseKey}\u0000${input.modelId}` };
};

const refreshAtFor = (expiresAt: number, completedAt: number): number => {
  const ttlMs = expiresAt - completedAt;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return completedAt;
  return expiresAt - Math.min(MAX_PREPARE_REFRESH_MARGIN_MS, ttlMs * 0.1);
};

const internalRoute = (
  route: PreparedRoute,
  scope: CacheScope,
  refreshAt: number | null,
  keys: { readonly baseKey: string; readonly modelKey: string },
): InternalRoute => ({ route, scope, refreshAt, ...keys });

const parsePluginResult = (
  manifest: ModelServicePluginManifest,
  input: PrepareInput,
  raw: unknown,
  completedAt: number,
): Effect.Effect<InternalRoute, ModelServiceError> =>
  Effect.gen(function* () {
    if (!record(raw)) return yield* failure("The plugin returned an invalid preparation result.");
    const responseBaseUrl = raw.baseUrl;
    if (responseBaseUrl !== undefined && typeof responseBaseUrl !== "string")
      return yield* failure("The plugin returned an invalid base URL.");
    const overrideRaw = raw.overrideAuthHeaders;
    if (overrideRaw !== undefined && typeof overrideRaw !== "boolean")
      return yield* failure("The plugin returned an invalid preparation result.");
    const expiresRaw = raw.expiresAt;
    if (expiresRaw !== undefined && typeof expiresRaw !== "string")
      return yield* failure("The plugin returned an invalid expiration.");
    const scopeRaw = raw.cacheScope;
    let scope: CacheScope = "model";
    if (scopeRaw !== undefined) {
      if (scopeRaw !== "service" && scopeRaw !== "model" && scopeRaw !== "request")
        return yield* failure("The plugin returned an invalid cache scope.");
      scope = scopeRaw;
    }
    let refreshAt: number | null = null;
    if (expiresRaw !== undefined) {
      const expiresAt = Date.parse(expiresRaw);
      if (!Number.isFinite(expiresAt))
        return yield* failure("The plugin returned an invalid expiration.");
      refreshAt = refreshAtFor(expiresAt, completedAt);
    }
    let pluginHeaders: HeaderMap | undefined;
    if (raw.headers !== undefined) {
      if (!record(raw.headers)) return yield* failure("The plugin returned an invalid header.");
      const headers: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(raw.headers)) {
        if (typeof value !== "string")
          return yield* failure("The plugin returned an invalid header.");
        headers[name] = value;
      }
      const validated = validateHeaderLayer(headers, "The plugin returned an invalid header.");
      if (!validated.ok) return yield* validated.error;
      pluginHeaders = validated.headers;
    }
    const baseUrl = responseBaseUrl ?? fallbackBaseUrl(input);
    yield* assertPluginUrl(manifest, baseUrl);
    const staticHeaders = yield* staticHeaderMap(input.service, input.protocol);
    const baseHeaders = overrideRaw === true ? stripAuthHeaders(staticHeaders) : staticHeaders;
    const headers =
      pluginHeaders === undefined ? baseHeaders : mergeHeaderMaps(baseHeaders, pluginHeaders);
    return internalRoute(
      { baseUrl, headers: headerRecord(headers) },
      scope,
      refreshAt,
      prepareKeys(input),
    );
  });

const parseAuthCommandResult = (
  manifest: ModelServicePluginManifest,
  input: PrepareInput,
  raw: unknown,
  completedAt: number,
): Effect.Effect<InternalRoute, ModelServiceError> =>
  Effect.gen(function* () {
    if (!record(raw))
      return yield* failure("The authentication command returned an invalid result.");
    const token = raw.token;
    if (typeof token !== "string" || token.length === 0)
      return yield* failure("The authentication command did not return a token.");
    const ttlSeconds = raw.ttlSeconds;
    if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
      return yield* failure("The authentication command returned an invalid lifetime.");
    const ttlMs = ttlSeconds * 1000;
    const expiresAt = completedAt + ttlMs;
    if (!Number.isFinite(ttlMs) || !Number.isFinite(expiresAt))
      return yield* failure("The authentication command returned an invalid lifetime.");
    const baseUrl = fallbackBaseUrl(input);
    yield* assertPluginUrl(manifest, baseUrl);
    const staticHeaders = yield* staticHeaderMap(input.service, input.protocol);
    const auth = validateHeaderLayer(
      authHeaderRecord(input.service, input.protocol, token),
      "The authentication command returned an invalid token.",
    );
    if (!auth.ok) return yield* auth.error;
    const headers = mergeHeaderMaps(stripAuthHeaders(staticHeaders), auth.headers);
    return internalRoute(
      { baseUrl, headers: headerRecord(headers) },
      "model",
      refreshAtFor(expiresAt, completedAt),
      prepareKeys(input),
    );
  });

const prepareStaticRoute = (input: PrepareInput): Effect.Effect<PreparedRoute, ModelServiceError> =>
  Effect.gen(function* () {
    if (input.service.driver !== undefined || input.service.authCommand !== undefined)
      return yield* failure("The model service plugin is unavailable.", 503);
    const baseUrl = fallbackBaseUrl(input);
    const baseError = staticBaseUrlError(baseUrl);
    if (baseError !== undefined) return yield* baseError;
    const headers = yield* staticHeaderMap(input.service, input.protocol);
    return { baseUrl, headers: headerRecord(headers) };
  });

export function prepareRoute(
  host: PluginHost | undefined,
  input: PrepareInput,
): Effect.Effect<PreparedRoute, ModelServiceError> {
  return host === undefined ? prepareStaticRoute(input) : host.prepare(input);
}

const readCache = (
  cache: Map<string, InternalRoute>,
  key: string,
  now: number,
): InternalRoute | undefined => {
  const entry = cache.get(key);
  if (entry === undefined) return undefined;
  if (entry.refreshAt === null || now >= entry.refreshAt) {
    cache.delete(key);
    return undefined;
  }
  return entry;
};

const followSuperseded = (
  superseded: WeakMap<PreparedRoute, InternalRoute>,
  previous: PreparedRoute,
  now: number,
): InternalRoute | undefined => {
  let current = previous;
  let replacement: InternalRoute | undefined;
  for (let index = 0; index < MAX_SUPERSEDED_CHAIN; index++) {
    const next = superseded.get(current);
    if (next === undefined || next.route === current) break;
    replacement = next;
    current = next.route;
  }
  if (replacement === undefined) return undefined;
  if (replacement.refreshAt !== null && now >= replacement.refreshAt) {
    superseded.delete(previous);
    return undefined;
  }
  return replacement;
};

const canWaiterUse = (
  entry: Inflight,
  result: InternalRoute,
  input: PrepareInput,
  keys: { readonly baseKey: string; readonly modelKey: string },
): boolean => {
  if (result.scope === "service") return true;
  if (result.modelKey !== keys.modelKey) return false;
  if (result.scope === "model") return true;
  return (
    entry.previous !== undefined &&
    input.previous !== undefined &&
    entry.previous === input.previous
  );
};

export function makePrepare(
  manifest: ModelServicePluginManifest,
  invoke: (params: Readonly<Record<string, unknown>>) => Effect.Effect<unknown, ModelServiceError>,
): (input: PrepareInput) => Effect.Effect<PreparedRoute, ModelServiceError> {
  const serviceCache = new Map<string, InternalRoute>();
  const modelCache = new Map<string, InternalRoute>();
  const inflight = new Map<string, Inflight>();
  const superseded = new WeakMap<PreparedRoute, InternalRoute>();
  const capabilities = manifest.capabilities ?? [];
  const supportsPrepare = capabilities.includes("request.prepare");
  const usesAuthCommand = !supportsPrepare && capabilities.includes("auth.command");

  return (input) =>
    Effect.gen(function* () {
      if (!supportsPrepare && !usesAuthCommand)
        return yield* failure("The plugin does not support request preparation.", 501);
      while (true) {
        const now = yield* Clock.currentTimeMillis;
        const keys = prepareKeys(input);
        const serviceEntry = readCache(serviceCache, keys.baseKey, now);
        const modelEntry = readCache(modelCache, keys.modelKey, now);
        const candidates = [serviceEntry, modelEntry].filter(
          (entry): entry is InternalRoute => entry !== undefined,
        );
        const newer = candidates.find((entry) => entry.route !== input.previous);
        if (newer !== undefined) return newer.route;
        if (input.previous !== undefined) {
          const replacement = followSuperseded(superseded, input.previous, now);
          if (replacement !== undefined) return replacement.route;
        }
        if (serviceEntry !== undefined && serviceEntry.route === input.previous) {
          serviceCache.delete(keys.baseKey);
          for (const [key, cached] of modelCache)
            if (cached.baseKey === keys.baseKey) modelCache.delete(key);
        }
        if (modelEntry !== undefined && modelEntry.route === input.previous)
          modelCache.delete(keys.modelKey);
        const existing = inflight.get(keys.baseKey);
        if (existing !== undefined) {
          const result = yield* Deferred.await(existing.deferred);
          if (canWaiterUse(existing, result, input, keys)) return result.route;
          continue;
        }
        const deferred = yield* Deferred.make<InternalRoute, ModelServiceError>();
        const raced = inflight.get(keys.baseKey);
        if (raced !== undefined) {
          const result = yield* Deferred.await(raced.deferred);
          if (canWaiterUse(raced, result, input, keys)) return result.route;
          continue;
        }
        const entry: Inflight = {
          deferred,
          ...(input.previous === undefined ? {} : { previous: input.previous }),
          baseKey: keys.baseKey,
          modelKey: keys.modelKey,
        };
        inflight.set(keys.baseKey, entry);
        const params: Record<string, unknown> = {
          modelId: input.modelId,
          protocol: input.protocol,
          attempt: input.attempt,
        };
        if (input.previous !== undefined) params.previousError = { status: 401 };
        const compute = Effect.gen(function* () {
          const raw = yield* Effect.suspend(() => invoke(params));
          const completedAt = yield* Clock.currentTimeMillis;
          return supportsPrepare
            ? yield* parsePluginResult(manifest, input, raw, completedAt)
            : yield* parseAuthCommandResult(manifest, input, raw, completedAt);
        });
        const internal = yield* compute.pipe(
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              const completedNow = yield* Clock.currentTimeMillis;
              if (inflight.get(keys.baseKey) === entry) inflight.delete(keys.baseKey);
              if (Exit.isSuccess(exit)) {
                const result = exit.value;
                const reusable = result.refreshAt === null || completedNow < result.refreshAt;
                if (reusable && result.refreshAt !== null) {
                  if (result.scope === "service") {
                    serviceCache.set(keys.baseKey, result);
                    for (const [key, cached] of modelCache)
                      if (cached.baseKey === keys.baseKey) modelCache.delete(key);
                  } else if (result.scope === "model") {
                    modelCache.set(keys.modelKey, result);
                  }
                }
                if (reusable && entry.previous !== undefined && result.route !== entry.previous)
                  superseded.set(entry.previous, result);
              }
              Deferred.doneUnsafe(entry.deferred, exit);
            }),
          ),
        );
        return internal.route;
      }
    });
}
