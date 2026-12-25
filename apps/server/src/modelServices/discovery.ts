import {
  ModelServiceError,
  ModelServiceId,
  type ModelServiceConfig,
  type ModelServiceDiscoveryInput,
  type ModelServiceDiscoveryResult,
  type ModelServiceModel,
  type ModelServiceProtocol,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as Option from "effect/Option";
import { parseGatewayModel } from "../provider/GatewayModels.ts";
import * as Settings from "../serverSettings.ts";
import {
  modelServiceDisplayName,
  preferredModelServiceProtocols,
} from "@t3tools/shared/modelServices";
import { enrichModelFromModelsDev, fetchModelsDevCatalog } from "./modelsDev.ts";
import { prepareRoute, type PreparedRoute } from "./pluginRouting.ts";
import { ModelServicePlugins } from "./plugins.ts";
import { modelServiceFingerprint } from "./validation.ts";
export { modelServiceHeaders } from "./pluginRouting.ts";
const isModelServiceError = Schema.is(ModelServiceError);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function modelServiceEndpoint(
  service: Pick<ModelServiceConfig, "baseUrl">,
  protocol: ModelServiceProtocol,
  endpoint: string,
): URL {
  const url = new URL(service.baseUrl);
  url.search = "";
  url.hash = "";
  const version =
    url.pathname === "/"
      ? protocol === "gemini"
        ? "/v1beta"
        : "/v1"
      : protocol === "anthropic-messages" && !/\/v\d+[a-z0-9]*\/*$/i.test(url.pathname)
        ? "/v1"
        : "";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${version}/${endpoint.replace(/^\/+/, "")}`;
  return url;
}

export function parseModelServiceModel(
  value: unknown,
  defaults: ReadonlyArray<ModelServiceProtocol>,
): ModelServiceModel | null {
  const raw = record(value);
  const id = typeof raw.id === "string" ? raw.id : typeof raw.name === "string" ? raw.name : "";
  if (!id.trim()) return null;
  if (
    Array.isArray(raw.supportedGenerationMethods) &&
    !raw.supportedGenerationMethods.includes("generateContent")
  )
    return null;
  const inputModalities =
    raw.input_modalities ??
    record(raw.modalities).input ??
    record(raw.architecture).input_modalities;
  const outputModalities =
    raw.output_modalities ??
    record(raw.modalities).output ??
    record(raw.architecture).output_modalities;
  const modalities = (value: unknown): ReadonlyArray<string> | undefined =>
    Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim())
      ? value
      : undefined;
  const model = parseGatewayModel(
    {
      ...raw,
      id,
      display_name: raw.display_name ?? raw.displayName,
      context_length: raw.context_length ?? raw.inputTokenLimit ?? record(raw.limit).context,
      input_modalities: modalities(inputModalities),
    },
    ProviderDriverKind.make("codex"),
  );
  if (!model) return null;
  const protocols =
    new Set(defaults).size > 1
      ? preferredModelServiceProtocols(model.slug).filter((protocol) => defaults.includes(protocol))
      : undefined;
  const parameters = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : undefined;
  const tools =
    raw.supports_tools ??
    record(raw.capabilities).tools ??
    raw.tool_call ??
    parameters?.includes("tools");
  const output =
    raw.max_output_tokens ??
    raw.outputTokenLimit ??
    record(raw.limit).output ??
    record(raw.top_provider).max_completion_tokens;
  const reasoning =
    raw.supports_reasoning ??
    raw.reasoning ??
    raw.thinking ??
    (parameters?.includes("reasoning") ? true : undefined);
  return {
    id: model.slug,
    name: model.name === model.slug ? modelServiceDisplayName(model.slug) : model.name,
    capabilities: model.capabilities,
    ...(protocols ? { protocols } : {}),
    source: "discovered",
    available: true,
    ...(modalities(inputModalities) ? { inputModalities: modalities(inputModalities)! } : {}),
    ...(modalities(outputModalities) ? { outputModalities: modalities(outputModalities)! } : {}),
    ...(typeof reasoning === "boolean" ? { supportsReasoning: reasoning } : {}),
    ...(typeof tools === "boolean" ? { supportsTools: tools } : {}),
    ...(typeof output === "number" && Number.isSafeInteger(output) && output > 0
      ? { maxOutputTokens: output }
      : {}),
  };
}

export const fetchModelServiceModels = Effect.fn("fetchModelServiceModels")(
  function* (service: ModelServiceConfig, serviceId?: ModelServiceId) {
    const http = yield* HttpClient.HttpClient;
    const host = Option.getOrUndefined(yield* Effect.serviceOption(ModelServicePlugins));
    const dynamic = service.driver !== undefined || service.authCommand !== undefined;
    if (dynamic && serviceId === undefined)
      return yield* new ModelServiceError({ detail: "The model service plugin is unavailable." });
    const protocols =
      service.protocol !== undefined ? [service.protocol] : (service.protocols ?? []);
    const protocol = protocols[0];
    if (!protocol)
      return yield* new ModelServiceError({
        detail: "This model service has no configured protocol.",
      });
    const metadataServiceId = serviceId ?? ModelServiceId.make("model-list");
    const prepare = (attempt: number, previous?: PreparedRoute) =>
      prepareRoute(host, {
        serviceId: metadataServiceId,
        service,
        modelId: "",
        protocol,
        attempt,
        ...(previous === undefined ? {} : { previous }),
      });
    type Cursor = { readonly name: string; readonly value: string };
    const modelsUrl = Effect.fn("modelsUrl")(function* (baseUrl: string, cursor?: Cursor) {
      const base = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
      if (
        !base ||
        !["http:", "https:"].includes(base.protocol) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
      )
        return yield* new ModelServiceError({
          detail: "The model service returned an invalid base URL.",
        });
      const resolvedBase = baseUrl.replace(/\/+$/, "") + "/";
      if (service.modelsPath && !URL.canParse(service.modelsPath, resolvedBase))
        return yield* new ModelServiceError({
          detail: "The model-list URL must use the model service's origin.",
        });
      const url = service.modelsPath
        ? new URL(service.modelsPath, resolvedBase)
        : modelServiceEndpoint({ baseUrl }, protocol, "models");
      if (
        url.origin !== base.origin ||
        url.username ||
        url.password ||
        !["http:", "https:"].includes(url.protocol)
      )
        return yield* new ModelServiceError({
          detail: "The model-list URL must use the model service's origin.",
        });
      if (cursor) url.searchParams.set(cursor.name, cursor.value);
      return url;
    });
    const send = Effect.fn("send")(function* (prepared: PreparedRoute, activeCursor?: Cursor) {
      const url = yield* modelsUrl(prepared.baseUrl, activeCursor);
      const request = HttpClientRequest.get(url.href).pipe(
        HttpClientRequest.setHeaders(prepared.headers),
      );
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const response = yield* HttpClient.withScope(http).execute(request);
          if (response.status !== 200) return { ok: false as const, status: response.status };
          return {
            ok: true as const,
            status: response.status,
            body: record(
              yield* response.json.pipe(
                Effect.provideService(
                  HttpIncomingMessage.MaxBodySize,
                  ByteSize.bytes(8 * 1024 * 1024),
                ),
              ),
            ),
          };
        }),
      );
    });
    const found = new Map<string, ModelServiceModel>();
    const cursors = new Set<string>();
    let route = yield* prepare(1);
    let attempt = 1;
    let refreshed = false;
    let cursor: Cursor | undefined;
    for (let page = 0; page < 100; page++) {
      let response = yield* send(route, cursor);
      if (response.status === 401 && dynamic && !refreshed) {
        refreshed = true;
        attempt += 1;
        route = yield* prepare(attempt, route);
        response = yield* send(route, cursor);
      }
      if (!response.ok)
        return yield* new ModelServiceError({
          detail: `Model discovery failed (HTTP ${response.status}).`,
        });
      const body = response.body;
      const entries = body.data ?? body.models;
      if (!Array.isArray(entries))
        return yield* new ModelServiceError({ detail: "The service did not return a model list." });
      for (const value of entries) {
        const model = parseModelServiceModel(value, protocols);
        if (model) found.set(model.id, model);
      }
      const nextToken = typeof body.nextPageToken === "string" ? body.nextPageToken : undefined;
      const nextCursor =
        nextToken ??
        (body.has_more === true && typeof body.last_id === "string" ? body.last_id : undefined);
      if (!nextCursor) {
        if (body.has_more === true)
          return yield* new ModelServiceError({
            detail: "The service returned incomplete model pagination.",
          });
        return [...found.values()];
      }
      if (cursors.has(nextCursor))
        return yield* new ModelServiceError({ detail: "The service repeated a model-list page." });
      cursors.add(nextCursor);
      cursor = {
        name:
          nextToken !== undefined
            ? "pageToken"
            : protocol === "anthropic-messages"
              ? "after_id"
              : "after",
        value: nextCursor,
      };
    }
    return yield* new ModelServiceError({
      detail: "The model list exceeded the pagination limit.",
    });
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.timeout("30 seconds"),
  Effect.mapError((error) =>
    isModelServiceError(error)
      ? error
      : new ModelServiceError({
          detail: "Could not fetch models. Check the URL, API key and model-list path.",
        }),
  ),
);

export const discoverModelService = Effect.fn("discoverModelService")(
  function* (input: ModelServiceDiscoveryInput) {
    const settings = yield* Settings.ServerSettingsService;
    const service = (yield* settings.getSettings).modelServices[input.serviceId];
    if (!service?.enabled)
      return yield* new ModelServiceError({ detail: "This model service is missing or disabled." });
    const host = Option.getOrUndefined(yield* Effect.serviceOption(ModelServicePlugins));
    let discovered: ReadonlyArray<ModelServiceModel>;
    if (input.metadataOnly) discovered = service.models;
    else if (service.driver !== undefined) {
      if (!host)
        return yield* new ModelServiceError({ detail: "The model service plugin is unavailable." });
      discovered = (yield* host.discover(input.serviceId, service)).map((model) => ({
        ...model,
        capabilities: model.capabilities ?? null,
        source: model.source ?? "discovered",
        available: model.available ?? true,
      }));
    } else discovered = yield* fetchModelServiceModels(service, input.serviceId);
    const models = new Map(discovered.map((model) => [model.id, model]));
    for (const model of service.models) {
      const advertised = models.has(model.id);
      if (model.source === "manual") {
        if (!input.preview || advertised) models.set(model.id, model);
      } else if (!advertised) {
        if (!input.preview) models.set(model.id, { ...model, available: false });
      } else
        models.set(model.id, {
          ...models.get(model.id)!,
          ...(model.price ? { price: model.price } : {}),
          ...(model.modelsDevPrice ? { modelsDevPrice: model.modelsDevPrice } : {}),
          ...(model.encryptedReasoningReplay !== undefined
            ? { encryptedReasoningReplay: model.encryptedReasoningReplay }
            : {}),
        });
    }
    const catalog = input.preview
      ? null
      : yield* input.metadataOnly
          ? fetchModelsDevCatalog
          : fetchModelsDevCatalog.pipe(Effect.orElseSucceed(() => null));
    const current = (yield* settings.getSettings).modelServices[input.serviceId];
    if (!Equal.equals(current, service))
      return yield* new ModelServiceError({
        detail: "The model service changed during discovery. Retry with its current settings.",
      });
    const metadataIds = input.metadataModelIds && new Set(input.metadataModelIds);
    const result: ModelServiceDiscoveryResult = {
      models: [...models.values()].map((model) => {
        const baseUrl = model.baseUrl ?? service.baseUrl;
        return catalog && (!metadataIds || metadataIds.has(model.id))
          ? enrichModelFromModelsDev(model, catalog, baseUrl)
          : model;
      }),
      discoveredAt: DateTime.formatIso(yield* DateTime.now),
      revision: service.revision,
      fingerprint: yield* modelServiceFingerprint(service),
    };
    if (!input.preview)
      yield* settings.updateSettings({
        modelServices: {
          [input.serviceId]: {
            ...service,
            models: result.models,
            discoveredAt: result.discoveredAt,
          },
        },
      });
    return result;
  },
  Effect.mapError((error) =>
    isModelServiceError(error)
      ? error
      : new ModelServiceError({
          detail: "Could not save the model catalog. The previous catalog has been retained.",
        }),
  ),
);
