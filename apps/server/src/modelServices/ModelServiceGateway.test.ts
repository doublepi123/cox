import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import type { SDKAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "@effect/vitest";
import * as NodeModule from "node:module";
import {
  ModelServiceConfig,
  ModelServiceError,
  DEFAULT_MODEL_SERVICE_RECOVERY,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  RunId,
  NodeId,
  type ProviderInstanceConfigMap,
  type ModelServiceBinding,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { parse as parseYaml } from "yaml";
import { parse as parseToml } from "smol-toml";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as NetAddress from "effect/net/NetAddress";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import { TestClock } from "effect/testing";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { make } from "./ModelServiceGateway.ts";
import { ModelServicePlugins, type PluginHost } from "./plugins.ts";
import type { PrepareInput, PreparedRoute } from "./pluginRouting.ts";
import { updateOmpConfigFile } from "./ompConfig.ts";
import { resolveClaudeModelServiceCatalog } from "../provider/ClaudeModelCatalog.ts";
import { makeClaudeQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { buildCodexTurnStartParams } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { createModelSelection } from "@t3tools/shared/model";
import { modelServiceRuntimeId, modelServiceTargets } from "@t3tools/shared/modelServices";
import { ClaudeSettings } from "@t3tools/contracts";
import type { ProviderAdapterV2Event } from "@t3tools/provider-core/server/ProviderAdapter";
import { OmoSettings } from "@t3tools/provider-omo/settings";
import { initialOmoSnapshot, OmoDriver } from "@t3tools/provider-omo/server";
import { OmpSettings } from "@t3tools/provider-omp/settings";
import { buildInitialOmpProviderSnapshot, OmpDriver } from "@t3tools/provider-omp/server";

const requireProtocolBridge = Effect.fn("ModelGateway.test.requireProtocolBridge")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = `cox-protocol-bridge-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`;
  const file = yield* path.fromFileUrl(
    new URL("../../../../native/protocol-bridge/dist/" + name, import.meta.url),
  );
  const info = yield* fs.stat(file).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") {
    return yield* Effect.die(
      new Error(
        `The protocol converter is not built (${file}). Run \`node scripts/build-protocol-bridge.ts\` before running model gateway conversion tests.`,
      ),
    );
  }
});

const serviceId = ModelServiceId.make("shared-test");
const instanceId = ProviderInstanceId.make("bound-test");
const decodeService = Schema.decodeSync(ModelServiceConfig);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);
const decodeOmoSettings = Schema.decodeUnknownSync(OmoSettings);
const decodeOmpSettings = Schema.decodeUnknownSync(OmpSettings);
const requireCjs = NodeModule.createRequire(import.meta.url);
const {
  default: Anthropic,
}: {
  default: new (options: {
    baseURL: string;
    apiKey: string;
    authToken: null;
    maxRetries: number;
    fetch: typeof globalThis.fetch;
  }) => {
    beta: {
      messages: {
        create: (
          body: {
            model: string;
            max_tokens: number;
            messages: { role: "user"; content: string }[];
          },
          options?: { query?: { beta: string } },
        ) => Promise<SDKAssistantMessage["message"]>;
      };
    };
  };
} = NodeModule.createRequire(requireCjs.resolve("@anthropic-ai/claude-agent-sdk"))(
  "@anthropic-ai/sdk",
);
const service = decodeService({
  name: "Shared test",
  baseUrl: "https://upstream.test/v1",
  apiKey: "private-upstream-key",
  headers: { "x-extra": "private-header" },
  protocols: ["openai-chat"],
  models: [
    {
      id: "Vendor/Exact",
      name: "Exact",
      capabilities: { contextWindow: 64000 },
      maxOutputTokens: 4000,
      supportsTools: true,
    },
    { id: "hidden", capabilities: null },
  ],
});
const layer = Layer.mergeAll(
  ServerSettingsService.layerTest({ modelServices: { [serviceId]: service } }),
  ServerConfig.layerTest(process.cwd(), { prefix: "cox-model-gateway-test-" }),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
const record = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
const ompRoleService = (name: string, models: ReadonlyArray<string>) =>
  decodeService({
    name,
    baseUrl: "https://upstream.test/v1",
    apiKey: "private-upstream-key",
    protocols: ["openai-chat"],
    models: models.map((id) => ({ id, capabilities: null })),
  });
const ompBinding = (
  sources: readonly [ModelServiceId, ...ModelServiceId[]],
  defaultRef?: { readonly serviceId: ModelServiceId; readonly modelId: string },
): ModelServiceBinding => {
  const [firstSource, ...restSources] = sources;
  return {
    modelIds: [],
    sources: [
      { serviceId: firstSource, modelIds: [] },
      ...restSources.map((serviceId) => ({ serviceId, modelIds: [] })),
    ],
    ...(defaultRef ? { defaultModelRef: defaultRef } : {}),
  };
};
const recoveryInput = (id: string) => ({
  threadId: ThreadId.make("recovery-thread"),
  runId: RunId.make(`recovery-run-${id}`),
  rootNodeId: NodeId.make(`recovery-node-${id}`),
  providerThread: {
    id: ProviderThreadId.make("recovery-provider-thread"),
    driver: ProviderDriverKind.make("claudeAgent"),
  },
});
const recoveryTurn = (id: string): ProviderAdapterV2Event => ({
  type: "provider_turn.updated",
  driver: ProviderDriverKind.make("claudeAgent"),
  providerTurn: {
    id: ProviderTurnId.make(`recovery-turn-${id}`),
    providerThreadId: recoveryInput(id).providerThread.id,
    nodeId: recoveryInput(id).rootNodeId,
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal: 1,
    status: "running",
    startedAt: DateTime.makeUnsafe(0),
    completedAt: null,
  },
});
const recoveryTerminal = (
  id: string,
): Extract<ProviderAdapterV2Event, { type: "turn.terminal"; failure: null }> => ({
  type: "turn.terminal",
  driver: ProviderDriverKind.make("claudeAgent"),
  providerThreadId: recoveryInput(id).providerThread.id,
  providerTurnId: ProviderTurnId.make(`recovery-turn-${id}`),
  runOrdinal: 1,
  status: "completed",
  failure: null,
  threadDisposition: "reusable",
});

const encryptedReasoningInput = {
  model: "Vendor/Exact",
  input: [
    { role: "user", content: "keep this prompt" },
    {
      type: "reasoning",
      id: "rs_private",
      encrypted_content: "opaque-private-ciphertext",
      summary: [],
    },
    {
      type: "reasoning",
      id: "rs_summary",
      encrypted_content: "second-private-ciphertext",
      summary: [{ type: "summary_text", text: "keep this summary" }],
    },
    {
      type: "function_call",
      id: "fc_keep",
      call_id: "call_keep",
      name: "Read",
      arguments: '{"path":"file.txt"}',
    },
    { type: "function_call_output", call_id: "call_keep", output: "keep this result" },
  ],
  tools: [
    {
      type: "function",
      name: "Read",
      parameters: { type: "object", properties: {} },
      strict: false,
    },
  ],
};
const invalidEncryptedError = {
  code: "invalid_encrypted_content",
  type: "invalid_request_error",
  message:
    "The encrypted content for item rs_private could not be verified. Reason: Encrypted content could not be decrypted or parsed. opaque-private-ciphertext private-upstream-key private-header",
};
const responsesAnswer = {
  status: "completed",
  output: [
    {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "recovered safely" }],
    },
  ],
};
const sentBody = (request: import("effect/http/HttpClientRequest").HttpClientRequest) => {
  if (request.body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
  return JSON.parse(new TextDecoder().decode(request.body.body));
};
const sseFrame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const usageAttempts = Effect.fn("ModelGateway.test.usageAttempts")(function* (
  instanceId: ProviderInstanceId,
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = `${(yield* ServerConfig.ServerConfig).baseDir}/model-services/usage`;
  const files = yield* fs.readDirectory(dir);
  const attempts = [];
  for (const file of files) {
    const text = yield* fs.readFileString(`${dir}/${file}`);
    for (const line of text.trim().split("\n")) {
      const entry = record(JSON.parse(line));
      if (entry.instanceId === instanceId) attempts.push(entry);
    }
  }
  return attempts;
});
const chatStreamFrame = (delta: unknown, finish_reason: string | null = null) =>
  sseFrame({ id: "chat-integrity", choices: [{ index: 0, delta, finish_reason }] });
const withGatewayDiagnostics = <A, E, R>(
  test: (messages: Record<string, unknown>[]) => Effect.Effect<A, E, R>,
) => {
  const messages: Record<string, unknown>[] = [];
  const logger = Logger.make(({ message }) => {
    if (Array.isArray(message))
      for (const entry of message)
        if (entry !== null && typeof entry === "object") messages.push(record(entry));
  });
  return test(messages).pipe(
    Effect.scoped,
    Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
  );
};

const harness = Effect.fn("ModelGateway.test.harness")(function* (
  options: {
    readonly driver?: string;
    readonly protocol?: NonNullable<ModelServiceConfig["protocol"]>;
    readonly protocols?: ModelServiceConfig["protocols"];
    readonly modelId?: string;
    readonly modelProtocols?: ModelServiceConfig["protocols"];
    readonly modelCapabilities?: ModelServiceConfig["models"][number]["capabilities"];
    readonly maxOutputTokens?: number | null;
    readonly recovery?: Partial<ModelServiceConfig["recovery"]>;
    readonly encryptedReasoningReplay?: ModelServiceConfig["encryptedReasoningReplay"];
    readonly modelReplay?: ModelServiceConfig["encryptedReasoningReplay"];
    readonly headersDelayMs?: number | ((attempt: number) => number);
    readonly respond?: (
      request: import("effect/http/HttpClientRequest").HttpClientRequest,
    ) => Response;
    readonly services?: ServerSettings["modelServices"];
    readonly binding?: ModelServiceBinding;
    readonly config?: Record<string, unknown>;
    readonly instanceId?: ProviderInstanceId;
    readonly service?: ModelServiceConfig;
    readonly plugins?: PluginHost;
  } = {},
) {
  const calls: import("effect/http/HttpClientRequest").HttpClientRequest[] = [];
  const settings = yield* ServerSettingsService.pipe(
    Effect.provide(
      ServerSettingsService.layerTest({
        modelServices: {
          [serviceId]: options.service ?? {
            ...service,
            protocols: options.protocols ?? [options.protocol ?? "openai-chat"],
            ...(options.encryptedReasoningReplay
              ? { encryptedReasoningReplay: options.encryptedReasoningReplay }
              : {}),
            models: service.models.map((model) => {
              if (model.id !== "Vendor/Exact") return model;
              const { maxOutputTokens: defaultBudget, ...rest } = model;
              return {
                ...rest,
                id: options.modelId ?? model.id,
                ...(options.modelProtocols ? { protocols: options.modelProtocols } : {}),
                ...(options.modelCapabilities ? { capabilities: options.modelCapabilities } : {}),
                ...(options.modelReplay ? { encryptedReasoningReplay: options.modelReplay } : {}),
                ...(options.maxOutputTokens === null
                  ? {}
                  : { maxOutputTokens: options.maxOutputTokens ?? defaultBudget }),
              };
            }),
            recovery: {
              ...DEFAULT_MODEL_SERVICE_RECOVERY,
              retryEnabled: false,
              hedgeEnabled: false,
              ...options.recovery,
            },
          },
          ...options.services,
        },
      }),
    ),
  );
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      calls.push(request);
      const headersDelayMs =
        typeof options.headersDelayMs === "function"
          ? options.headersDelayMs(calls.length)
          : options.headersDelayMs;
      if (headersDelayMs) yield* Effect.sleep(headersDelayMs);
      return HttpClientResponse.fromWeb(
        request,
        options.respond?.(request) ??
          Response.json({
            id: "chat-test",
            model: "Vendor/Exact",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "answer" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          }),
      );
    }),
  );
  const makeGateway = (
    options.plugins ? make.pipe(Effect.provideService(ModelServicePlugins, options.plugins)) : make
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(ServerSettingsService, settings),
  );
  let gateway = yield* makeGateway;
  const driver = ProviderDriverKind.make(options.driver ?? "codex");
  const harnessInstanceId = options.instanceId ?? instanceId;
  const instances: ProviderInstanceConfigMap = {
    [harnessInstanceId]: {
      driver,
      enabled: true,
      modelService: options.binding ?? {
        serviceId,
        modelIds: [options.modelId ?? "Vendor/Exact"],
        defaultModel: options.modelId ?? "Vendor/Exact",
      },
      config: { launchArgs: "", retained: true, ...options.config },
    },
  };
  const materialized = yield* gateway.materialize(yield* settings.getSettings, instances);
  const config = record(materialized[harnessInstanceId]!.config);
  let token =
    typeof config.apiKey === "string" && config.apiKey
      ? config.apiKey
      : materialized[harnessInstanceId]!.environment?.find(
          (item) => item.name === "COX_MODEL_SERVICE_KEY",
        )?.value;
  const invoke = Effect.fn("ModelGateway.test.invoke")(function* (
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    remoteAddress?: string,
  ) {
    let request = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1/api/model-gateway" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(typeof token === "string" ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    if (remoteAddress !== undefined)
      request = request.modify({ remoteAddress: Option.some(remoteAddress) });
    const response = yield* gateway.handle.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
    );
    const text = yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
    return { status: response.status, headers: response.headers, text };
  }, Effect.scoped);
  const restart = Effect.fn("ModelGateway.test.restart")(function* () {
    gateway = yield* makeGateway;
    const current = yield* gateway.materialize(yield* settings.getSettings, instances);
    const fresh = record(current[harnessInstanceId]!.config);
    token =
      typeof fresh.apiKey === "string" && fresh.apiKey
        ? fresh.apiKey
        : current[harnessInstanceId]!.environment?.find(
            (item) => item.name === "COX_MODEL_SERVICE_KEY",
          )?.value;
    return current;
  });
  const context = yield* Effect.context<never>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    expect(new URL(request.url).origin).toBe("http://127.0.0.1:0");
    return Effect.runPromiseWith(context)(
      Effect.gen(function* () {
        const response = yield* gateway.handle.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
        );
        const body = yield* Effect.promise(() => HttpServerResponse.toWeb(response).arrayBuffer());
        return new Response(body, { status: response.status, headers: response.headers });
      }).pipe(Effect.scoped),
    );
  };
  return {
    gateway,
    instances,
    materialized,
    config,
    token,
    calls,
    invoke,
    settings,
    restart,
    fetch,
    instanceId: harnessInstanceId,
  };
});

const dynamicService = (
  recovery: Partial<ModelServiceConfig["recovery"]> = {},
): ModelServiceConfig =>
  decodeService({
    name: "Dynamic test",
    baseUrl: "",
    driver: { kind: "fixture", config: {}, secrets: {} },
    models: [
      {
        id: "Vendor/Exact",
        name: "Exact",
        protocols: ["openai-chat"],
        capabilities: null,
        supportsTools: true,
      },
    ],
    recovery: {
      ...DEFAULT_MODEL_SERVICE_RECOVERY,
      retryEnabled: false,
      hedgeEnabled: false,
      maxAttempts: 1,
      budgetMs: 5000,
      ...recovery,
    },
  });

const pluginHost = (
  prepare: (input: PrepareInput) => Effect.Effect<PreparedRoute, ModelServiceError>,
): PluginHost => ({
  manage: () => Effect.fail(new ModelServiceError({ detail: "Unsupported.", status: 400 })),
  discover: () => Effect.succeed([]),
  usage: () => Effect.succeed(null),
  prepare,
});

it("rejects a model-service warning that is present with an undefined value", () => {
  for (const decode of [decodeOmoSettings, decodeOmpSettings]) {
    expect(() => decode({ modelServiceWarning: undefined })).toThrow(/modelServiceWarning/);
    expect(decode({}).modelServiceWarning).toBeUndefined();
    expect(
      decode({ modelServiceWarning: "Advertise the replacement model." }).modelServiceWarning,
    ).toBe("Advertise the replacement model.");
  }
});

const routingChat = { model: "gpt-5", messages: [{ role: "user", content: "hi" }] };
const routingPath = "/v1/chat/completions";
const routingError = (status: number, code = "server_error") =>
  Response.json(
    { error: { code, message: code } },
    { status, headers: status === 429 ? { "retry-after": "60" } : {} },
  );
const routingAnswer = (source: string) =>
  Response.json({
    id: `chat-${source}`,
    model: "gpt-5",
    choices: [{ index: 0, message: { role: "assistant", content: source }, finish_reason: "stop" }],
  });
const routingHarness = Effect.fn("ModelGateway.test.routingHarness")(function* (
  scenario: string,
  upstreams: { A: () => Response; B: () => Response },
  options: {
    reverse?: boolean;
    legacy?: boolean;
    responses?: boolean;
    failoverEnabled?: boolean;
    allowPaidFallback?: boolean;
    maxAttempts?: number;
    stallPrimary?: boolean;
    imageSupport?: boolean;
  } = {},
) {
  const a = ModelServiceId.make("routing-a");
  const b = ModelServiceId.make("routing-b");
  const legacy = ompBinding(options.reverse ? [b, a] : [a, b]);
  const binding = options.legacy
    ? legacy
    : {
        ...legacy,
        routingMode: "model" as const,
        ...(options.failoverEnabled === undefined
          ? {}
          : { failoverEnabled: options.failoverEnabled }),
        ...(options.allowPaidFallback === undefined
          ? {}
          : { allowPaidFallback: options.allowPaidFallback }),
      };
  const fixture = (name: "A" | "B") =>
    decodeService({
      name,
      baseUrl: `https://${name.toLowerCase()}.test/v1`,
      apiKey: `fixture-key-${name}`,
      headers: { [`x-only-${name.toLowerCase()}`]: `fixture-header-${name}` },
      protocols: [options.responses ? "openai-responses" : "openai-chat"],
      models: [
        {
          id: "gpt-5",
          capabilities:
            name === "B" && options.imageSupport === false ? { supportsImages: false } : null,
        },
      ],
      recovery: {
        ...DEFAULT_MODEL_SERVICE_RECOVERY,
        retryEnabled: false,
        hedgeEnabled: false,
        maxAttempts: options.maxAttempts ?? 12,
        budgetMs: options.stallPrimary ? 1000 : 600_000,
      },
    });
  const attempts: { source: string; status: number; isolated: boolean }[] = [];
  const h = yield* harness({
    driver: "omo",
    binding,
    services: { [a]: fixture("A"), [b]: fixture("B") },
    headersDelayMs: (attempt) => (options.stallPrimary && attempt === 1 ? 5000 : 0),
    respond(request) {
      const source = new URL(request.url).hostname === "a.test" ? "A" : "B";
      const response = upstreams[source]();
      const isolated =
        request.url ===
          `https://${source.toLowerCase()}.test${options.responses ? "/v1/responses" : routingPath}` &&
        request.headers.authorization === `Bearer fixture-key-${source}` &&
        request.headers[`x-only-${source.toLowerCase()}`] === `fixture-header-${source}` &&
        request.headers[source === "A" ? "x-only-b" : "x-only-a"] === undefined &&
        sentBody(request).model === "gpt-5";
      attempts.push({ source, status: response.status, isolated });
      return response;
    },
  });
  const invoke = Effect.fn("ModelGateway.test.routingInvoke")(function* (
    path: string,
    body?: unknown,
  ) {
    const start = attempts.length;
    const result = yield* h.invoke(path, body);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("fixture-key-");
    expect(serialized).not.toContain("fixture-header-");
    expect(serialized).not.toContain(h.token);
    if (process.env.COX_TEST_ROUTING_EVIDENCE === "1")
      process.stdout.write(
        JSON.stringify({ scenario, path, body, attempts: attempts.slice(start), ...result }) + "\n",
      );
    expect(attempts.every((attempt) => attempt.isolated)).toBe(true);
    return result;
  });
  return {
    invoke,
    chat: () => invoke(routingPath, routingChat),
    order: () => attempts.map((attempt) => attempt.source),
    pinned: modelServiceRuntimeId(legacy, { serviceId: a, modelId: "gpt-5" }),
  };
});

it.layer(layer)("model routing", (it) => {
  it.effect.each([
    { status: 504, code: "permission_error", messages: false },
    { status: 504, code: "permission_error", messages: true },
    { status: 401, code: "invalid_api_key", messages: false },
    { status: 403, code: "permission_error", messages: true },
    { status: 401, code: "unknown", messages: true },
    { status: 403, code: "unknown", messages: false },
    { status: 400, code: "authentication_error", messages: false },
    { status: 400, code: "invalid_api_key", messages: true },
    { status: 400, code: "permission_error", messages: true },
  ])(
    "fails over a sticky credential pool on $status $code (messages=$messages)",
    ({ status, code, messages }) =>
      Effect.gen(function* () {
        const models = [{ id: "gpt-5", capabilities: null }];
        const path = messages ? "/v1/messages" : "/v1/responses";
        const body = messages
          ? { ...routingChat, max_tokens: 128 }
          : { model: "gpt-5", input: "hi" };
        const h = yield* harness({
          driver: "omo",
          binding: { routingMode: "model", modelIds: [], sources: [{ serviceId, modelIds: [] }] },
          service: decodeService({
            name: "Enterprise",
            driver: { kind: "plugin:accounts" },
            protocols: [messages ? "anthropic-messages" : "openai-responses"],
            schedulingPolicy: "sticky",
            channelOverrides: { agent: { priority: 10 }, application: { priority: 20 } },
            models,
            recovery: {
              ...service.recovery,
              retryEnabled: true,
              retryNonTransientErrors: true,
              maxAttempts: 2,
            },
          }),
          plugins: {
            ...pluginHost(({ channelId }) =>
              Effect.succeed({
                baseUrl: "https://accounts.test",
                headers: { authorization: `Bearer fixture-${channelId}` },
              }),
            ),
            channels: () =>
              Effect.succeed(["application", "agent"].map((id) => ({ id, name: id, models }))),
          },
          respond(request) {
            if (request.headers.authorization === "Bearer fixture-agent") {
              const error = { type: code, message: "agent_authorization_unavailable" };
              return Response.json(
                messages ? { type: "error", error } : { error: { code, ...error } },
                { status },
              );
            }
            return Response.json(
              messages
                ? {
                    id: "msg_backup",
                    type: "message",
                    role: "assistant",
                    content: [{ type: "text", text: "recovered safely" }],
                    stop_reason: "end_turn",
                  }
                : { id: "resp_backup", ...responsesAnswer },
            );
          },
        });
        const endpoint = `/api/model-gateway${path}` as const;
        const routes = HttpRouter.add("POST", endpoint, h.gateway.handle);
        const services = yield* Layer.build(
          HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const outgoing = yield* HttpClientRequest.bodyJson(
          HttpClientRequest.post(endpoint).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${h.token}`),
          ),
          body,
        );
        const response = yield* Context.get(services, HttpClient.HttpClient).execute(outgoing);
        const text = yield* response.text;
        if (process.env.COX_TEST_ROUTING_EVIDENCE === "1")
          process.stdout.write(
            JSON.stringify({
              endpoint,
              body,
              status,
              code,
              response: response.status,
              headers: response.headers,
              text,
            }) + "\n",
          );
        expect(response.status, text).toBe(200);
        expect(text).toContain("recovered safely");
        expect((yield* h.invoke(path, body)).status).toBe(200);
        expect(h.calls.map((call) => call.headers.authorization)).toEqual([
          "Bearer fixture-agent",
          "Bearer fixture-application",
          "Bearer fixture-application",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { status: 403, code: "permission_error", fallback: true },
    { status: 403, code: "content_policy_violation", fallback: false },
    { status: 403, code: "insufficient_quota", fallback: false },
    { status: 499, code: "permission_error", fallback: false },
  ])(
    "preserves the last upstream error for a static credential pool on $status $code",
    ({ status, code, fallback }) =>
      Effect.gen(function* () {
        const other = ModelServiceId.make("unrelated-service");
        const models = [{ id: "gpt-5", capabilities: null }];
        const h = yield* harness({
          driver: "omo",
          binding: { ...ompBinding([serviceId, other]), routingMode: "model" },
          services: { [other]: { ...service, models } },
          service: decodeService({
            ...service,
            models,
            staticChannels: [
              { id: "A", name: "A", apiKey: "fixture-primary" },
              { id: "B", name: "B", apiKey: "fixture-secondary" },
            ],
          }),
          respond: (request) =>
            request.headers.authorization === "Bearer fixture-primary"
              ? routingError(status, code)
              : routingError(401, "invalid_api_key"),
        });
        const result = yield* h.invoke(routingPath, routingChat);
        expect(result.status).toBe(fallback ? 401 : status);
        expect(JSON.parse(result.text).error).toMatchObject({
          source: "upstream",
          code: fallback ? "invalid_api_key" : code,
          attempts: fallback ? 2 : 1,
        });
        expect(h.calls).toHaveLength(fallback ? 2 : 1);
        expect(result.text).not.toContain("fixture-");
      }).pipe(Effect.scoped),
  );

  it.effect("an unavailable backup catalog cannot block a healthy primary", () =>
    Effect.gen(function* () {
      const backup = ModelServiceId.make("unavailable-backup");
      const models = [{ id: "gpt-5", capabilities: null }];
      const h = yield* harness({
        driver: "omo",
        binding: { ...ompBinding([serviceId, backup]), routingMode: "model" },
        services: {
          [serviceId]: { ...service, models },
          [backup]: {
            ...service,
            models,
            driver: { kind: "plugin:offline", config: {}, secrets: {} },
          },
        },
        plugins: {
          ...pluginHost(() => Effect.die("Offline backup must not be used")),
          channels: () => Effect.fail(new ModelServiceError({ status: 503, detail: "offline" })),
        },
        respond: () => routingAnswer("primary"),
      });
      const response = yield* h.invoke(routingPath, routingChat);
      expect(response.status).toBe(200);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]?.url).toBe("https://upstream.test/v1/chat/completions");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "binds plugin response state to the actual channel across recovery and revocation",
    () =>
      Effect.gen(function* () {
        const prepared: (string | undefined)[] = [];
        const models = [{ id: "gpt-5", capabilities: null }];
        let available = ["A", "B"];
        const h = yield* harness({
          driver: "omo",
          binding: { routingMode: "model", modelIds: [], sources: [{ serviceId, modelIds: [] }] },
          service: decodeService({
            name: "Enterprise",
            driver: { kind: "plugin:accounts" },
            protocols: ["openai-responses"],
            models,
            recovery: { ...service.recovery, retryEnabled: false, hedgeEnabled: false },
          }),
          plugins: {
            ...pluginHost((input) => {
              prepared.push(input.channelId);
              return Effect.succeed({
                baseUrl: "https://accounts.test",
                headers: { authorization: `Bearer ${input.channelId}` },
              });
            }),
            channels: () => Effect.succeed(available.map((id) => ({ id, name: id, models }))),
          },
          respond: (request) =>
            request.headers.authorization === "Bearer A"
              ? routingError(503)
              : Response.json({ id: "resp_b", ...responsesAnswer }),
        });
        const input = { model: "gpt-5", input: "hi" };
        expect((yield* h.invoke("/v1/responses", input)).status).toBe(200);
        yield* TestClock.adjust("20 seconds");
        const next = { ...input, previous_response_id: "resp_b" };
        expect((yield* h.invoke("/v1/responses", next)).status).toBe(200);
        available = ["A"];
        expect((yield* h.invoke("/v1/responses", next)).status).toBe(422);
        expect(prepared).toEqual(["A", "B", "B"]);
      }).pipe(Effect.scoped),
  );

  it.effect("selects only the enabled channel with a compatible catalog and available quota", () =>
    Effect.gen(function* () {
      const prepared: (string | undefined)[] = [];
      const models = [{ id: "gpt-5", capabilities: null }];
      const h = yield* harness({
        driver: "omo",
        binding: {
          routingMode: "model",
          allowPaidFallback: true,
          modelIds: [],
          sources: [{ serviceId, modelIds: [] }],
        },
        service: decodeService({
          name: "Enterprise",
          driver: { kind: "plugin:accounts" },
          protocols: ["openai-chat"],
          models,
          channelOverrides: { disabled: { enabled: false } },
          quotaThreshold: 95,
        }),
        plugins: {
          ...pluginHost((input) => {
            prepared.push(input.channelId);
            return Effect.succeed({ baseUrl: "https://accounts.test", headers: {} });
          }),
          channels: () =>
            Effect.succeed([
              { id: "disabled", name: "Disabled", models },
              { id: "other", name: "Other", models: [] },
              { id: "limited", name: "Limited", models, quota: { usedPercent: 98 } },
              { id: "ready", name: "Ready", models },
            ]),
        },
        respond: () => routingAnswer("ready"),
      });
      expect((yield* h.invoke(routingPath, routingChat)).status).toBe(200);
      expect(prepared).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );

  it.effect("records single-key legacy attempts without counting catalog or denied requests", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("legacy-usage");
      const h = yield* harness({ instanceId, driver: "omo" });
      const body = { model: "Vendor/Exact", messages: [{ role: "user", content: "hi" }] };
      expect((yield* h.invoke("/v1/models")).status).toBe(200);
      expect((yield* h.invoke(routingPath, { ...body, model: "hidden" })).status).toBe(403);
      expect((yield* h.invoke(routingPath, body)).status).toBe(200);
      const attempts = yield* usageAttempts(instanceId);
      expect(attempts[0]).not.toHaveProperty("failure");
      expect(attempts).toEqual([
        expect.objectContaining({
          serviceId,
          model: "Vendor/Exact",
          success: true,
          failover: false,
          totals: expect.objectContaining({ uncachedInputTokens: 5, outputTokens: 2 }),
        }),
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "rotates equal-tier static credentials before the backup and never uses the old key",
    () =>
      Effect.gen(function* () {
        const keys: string[] = [];
        const h = yield* harness({
          driver: "omo",
          binding: { routingMode: "model", modelIds: [], sources: [{ serviceId, modelIds: [] }] },
          service: decodeService({
            ...service,
            models: [{ id: "gpt-5", capabilities: null }],
            staticChannels: [
              { id: "A", name: "A", apiKey: "key-A" },
              { id: "B", name: "B", apiKey: "key-B" },
              { id: "C", name: "C", apiKey: "key-C" },
            ],
            schedulingPolicy: "round-robin",
            channelOverrides: { A: { priority: 10 }, B: { priority: 10 }, C: { priority: 20 } },
            recovery: { ...service.recovery, retryEnabled: false, hedgeEnabled: false },
          }),
          respond(request) {
            const key = request.headers.authorization ?? "";
            keys.push(key);
            return keys.length < 3
              ? routingAnswer("ok")
              : key === "Bearer key-C"
                ? routingAnswer("backup")
                : routingError(503);
          },
        });
        for (let index = 0; index < 3; index++)
          expect((yield* h.invoke(routingPath, routingChat)).status).toBe(200);
        expect(keys).toEqual([
          "Bearer key-A",
          "Bearer key-B",
          "Bearer key-A",
          "Bearer key-B",
          "Bearer key-C",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.each(
    (
      [
        ["omo", "cox/gpt-5"],
        ["pi", "cox/gpt-5"],
        ["omp", "cox/gpt-5"],
        ["opencode", "cox/gpt-5"],
        ["dsh", "cox/gpt-5"],
        ["codex", "gpt-5"],
        ["claudeAgent", "gpt-5"],
        ["antigravity", "gpt-5"],
        ["cursorCli", "gpt-5"],
        ["fx", "gpt-5"],
      ] as const
    ).map(([driver, slug]) => ({ driver, slug })),
  )("materializes one logical model in $driver", ({ driver, slug }) =>
    Effect.gen(function* () {
      const a = ModelServiceId.make("first");
      const b = ModelServiceId.make("second");
      const fixture: ModelServiceConfig = {
        ...service,
        protocols: driver === "antigravity" ? ["gemini"] : ["openai-chat"],
        models: [{ id: "gpt-5", capabilities: null }],
      };
      const h = yield* harness({
        driver,
        binding: { ...ompBinding([a, b]), routingMode: "model" },
        services: { [a]: fixture, [b]: fixture },
      });
      expect(h.materialized[h.instanceId]?.enabled).toBe(true);
      expect(h.config.customModels).toEqual([expect.objectContaining({ slug })]);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the physical ID with the backup but returns the logical alias to the agent", () =>
    Effect.gen(function* () {
      const a = ModelServiceId.make("first");
      const b = ModelServiceId.make("backup");
      const h = yield* harness({
        driver: "omo",
        binding: {
          routingMode: "model",
          modelIds: [],
          sources: [
            { serviceId: a, modelIds: [] },
            { serviceId: b, modelIds: [], modelAliases: { "vendor/gpt-5": "gpt-5" } },
          ],
        },
        services: {
          [a]: { ...service, models: [{ id: "gpt-5", capabilities: null }] },
          [b]: { ...service, models: [{ id: "vendor/gpt-5", capabilities: null }] },
        },
        respond: (request) =>
          sentBody(request).model === "gpt-5"
            ? routingError(503)
            : Response.json({
                model: sentBody(request).model,
                choices: [{ message: { role: "assistant", content: "ok" } }],
              }),
      });
      const response = yield* h.invoke(routingPath, routingChat);
      expect(h.calls.map((request) => sentBody(request).model)).toEqual(["gpt-5", "vendor/gpt-5"]);
      expect(JSON.parse(response.text).model).toBe("gpt-5");
    }).pipe(Effect.scoped),
  );

  it.effect("reserves time for the backup when the primary stalls", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "stall",
        { A: () => routingAnswer("A"), B: () => routingAnswer("B") },
        { stallPrimary: true },
      );
      const fiber = yield* h.chat().pipe(Effect.forkChild);
      yield* TestClock.adjust("600 millis");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(h.order()).toEqual(["B"]);
    }).pipe(Effect.scoped),
  );

  it.effect("shares a single attempt limit across channels", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "limit",
        { A: () => routingError(503), B: () => routingAnswer("B") },
        { maxAttempts: 1 },
      );
      expect((yield* h.chat()).status).toBe(503);
      expect(h.order()).toEqual(["A"]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not send images to a text-only backup", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "image",
        { A: () => routingError(503), B: () => routingAnswer("B") },
        { imageSupport: false },
      );
      const result = yield* h.invoke(routingPath, {
        model: "gpt-5",
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "https://example.test/img" } }],
          },
        ],
      });
      expect(result.status).toBe(503);
      expect(h.order()).toEqual(["A"]);
    }).pipe(Effect.scoped),
  );

  it.effect("routes a continuation to the backup that issued its state ID", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "linked-backup",
        {
          A: () => routingError(503),
          B: () => Response.json({ id: "resp_B", ...responsesAnswer }),
        },
        { responses: true },
      );
      const body = { model: "gpt-5", input: "hi" };
      expect((yield* h.invoke("/v1/responses", body)).status).toBe(200);
      yield* TestClock.adjust("20 seconds");
      expect(
        (yield* h.invoke("/v1/responses", { ...body, previous_response_id: "resp_B" })).status,
      ).toBe(200);
      expect(h.order()).toEqual(["A", "B", "B"]);
    }).pipe(Effect.scoped),
  );

  it.effect("lists duplicate upstream models once under their raw ID", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness("catalog", {
        A: () => routingAnswer("A"),
        B: () => routingAnswer("B"),
      });
      const result = yield* h.invoke("/v1/models");
      expect(result.status).toBe(200);
      expect(JSON.parse(result.text).data).toEqual([expect.objectContaining({ id: "gpt-5" })]);
      expect(h.order()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])("fails over in source order (reverse=%s)", (reverse) =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        reverse ? "B-A" : "A-B",
        {
          A: () => (reverse ? routingAnswer("A") : routingError(503)),
          B: () => (reverse ? routingError(503) : routingAnswer("B")),
        },
        { reverse },
      );
      const result = yield* h.chat();
      expect(result.status).toBe(200);
      expect(JSON.parse(result.text).choices[0].message.content).toBe(reverse ? "A" : "B");
      expect(h.order()).toEqual(reverse ? ["B", "A"] : ["A", "B"]);
    }).pipe(Effect.scoped),
  );

  it.effect("skips the rate-limited source until Retry-After expires", () =>
    Effect.gen(function* () {
      let limited = true;
      const h = yield* routingHarness("cooldown", {
        A: () => (limited ? routingError(429, "rate_limit_error") : routingAnswer("A")),
        B: () => routingAnswer("B"),
      });
      expect((yield* h.chat()).status).toBe(200);
      limited = false;
      expect((yield* h.chat()).status).toBe(200);
      expect(h.order()).toEqual(["A", "B", "B"]);
      yield* TestClock.adjust("61 seconds");
      expect((yield* h.chat()).status).toBe(200);
      expect(h.order()).toEqual(["A", "B", "B", "A"]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { status: 400, code: "invalid_request_error" },
    { status: 401, code: "authentication_error" },
    { status: 403, code: "permission_error" },
    { status: 429, code: "insufficient_quota" },
    { status: 503, code: "server_error" },
  ])("stops at A for $code or disabled failover", ({ status, code }) =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        code,
        { A: () => routingError(status, code), B: () => routingAnswer("B") },
        status === 503 ? { failoverEnabled: false } : {},
      );
      expect((yield* h.chat()).status).toBe(status);
      expect(h.order()).toEqual(["A"]);
    }).pipe(Effect.scoped),
  );

  it.effect("allows paid fallback on exhausted quota only by opt-in", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "paid",
        { A: () => routingError(429, "insufficient_quota"), B: () => routingAnswer("B") },
        { allowPaidFallback: true },
      );
      expect((yield* h.chat()).status).toBe(200);
      expect(h.order()).toEqual(["A", "B"]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not replay an issued Responses ID on another service", () =>
    Effect.gen(function* () {
      let fail = false;
      const h = yield* routingHarness(
        "stateful",
        {
          A: () => (fail ? routingError(503) : Response.json({ id: "resp_A", ...responsesAnswer })),
          B: () => Response.json({ id: "resp_B", ...responsesAnswer }),
        },
        { responses: true },
      );
      const body = { model: "gpt-5", input: "hi" };
      expect((yield* h.invoke("/v1/responses", body)).status).toBe(200);
      fail = true;
      const result = yield* h.invoke("/v1/responses", { ...body, previous_response_id: "resp_A" });
      expect(result.status).toBe(503);
      expect(h.order()).toEqual(["A", "A"]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not replay a transient stream failure after visible output", () =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      let finish!: () => void;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(chatStreamFrame({ content: "already delivered" })));
          finish = () => {
            controller.enqueue(
              encoder.encode(sseFrame({ error: { status: 503, code: "server_error" } })),
            );
            controller.close();
          };
        },
      });
      const h = yield* routingHarness("stream", {
        A: () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
        B: () => routingAnswer("B"),
      });
      const fiber = yield* h
        .invoke(routingPath, { ...routingChat, stream: true })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      finish();
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text).toContain("already delivered");
      expect(result.text).toContain("error");
      expect(h.order()).toEqual(["A"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps legacy service-qualified selections pinned", () =>
    Effect.gen(function* () {
      const h = yield* routingHarness(
        "legacy",
        { A: () => routingError(503), B: () => routingAnswer("B") },
        { legacy: true },
      );
      expect(h.pinned).not.toBe("gpt-5");
      const result = yield* h.invoke(routingPath, { ...routingChat, model: h.pinned });
      expect(result.status).toBe(503);
      expect(h.order()).toEqual(["A"]);
    }).pipe(Effect.scoped),
  );
});

it.layer(layer)("model service gateway", (it) => {
  it.effect(
    "routes same-named models in one OMO instance to their own credentials and native APIs",
    () =>
      Effect.gen(function* () {
        const secondary = ModelServiceId.make("messages-test");
        const modelId = "Vendor/Exact";
        const binding = {
          modelIds: [],
          sources: [
            { serviceId, modelIds: [modelId] },
            { serviceId: secondary, modelIds: [modelId] },
          ],
          defaultModelRef: { serviceId: secondary, modelId },
        } satisfies ModelServiceBinding;
        const primaryId = modelServiceRuntimeId(binding, { serviceId, modelId });
        const secondaryId = modelServiceRuntimeId(binding, { serviceId: secondary, modelId });
        const h = yield* harness({
          driver: "omo",
          binding,
          services: {
            [secondary]: decodeService({
              name: "Messages",
              baseUrl: "https://secondary.test",
              apiKey: "secondary-fixture",
              protocol: "anthropic-messages",
              models: [{ id: modelId }],
            }),
          },
          respond: (request) =>
            request.url.endsWith("/messages")
              ? Response.json({
                  id: "msg_fixture",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "text", text: "secondary answer" }],
                  stop_reason: "end_turn",
                })
              : Response.json({
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "primary answer" },
                      finish_reason: "stop",
                    },
                  ],
                }),
        });
        const fs = yield* FileSystem.FileSystem;
        const native = JSON.parse(
          yield* fs.readFileString(String(h.config.agentDir) + "/models.json"),
        );
        expect(h.config.model).toBe(secondaryId);
        expect(h.config.modelServiceUpstreamIds).toEqual({
          [`cox/${primaryId}`]: modelId,
          [`cox/${secondaryId}`]: modelId,
        });
        expect(native.providers.cox.models).toEqual([
          expect.objectContaining({ id: primaryId, api: "openai-completions" }),
          expect.objectContaining({ id: secondaryId, api: "anthropic-messages" }),
        ]);
        const messages = [{ role: "user", content: "hello" }];
        expect(
          (yield* h.invoke("/v1/chat/completions", { model: primaryId, messages })).status,
        ).toBe(200);
        expect(
          (yield* h.invoke("/v1/messages", { model: secondaryId, messages, max_tokens: 16 }))
            .status,
        ).toBe(200);
        expect(
          (yield* h.invoke("/v1/messages", { model: modelId, messages, max_tokens: 16 })).status,
        ).toBe(403);
        expect(h.calls.map((request) => request.url)).toEqual([
          "https://upstream.test/v1/chat/completions",
          "https://secondary.test/v1/messages",
        ]);
        expect(h.calls[0]?.headers.authorization).toBe("Bearer private-upstream-key");
        expect(h.calls[1]?.headers["x-api-key"]).toBe("secondary-fixture");
        for (const request of h.calls) {
          if (request.body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
          expect(JSON.parse(new TextDecoder().decode(request.body.body)).model).toBe(modelId);
        }
        const settings = yield* h.settings.getSettings;
        const alternate = settings.modelServices[secondary]!;
        yield* h.settings.updateSettings({
          modelServices: { [secondary]: { ...alternate, enabled: false } },
        });
        expect((yield* h.invoke("/v1/messages", { model: secondaryId, messages })).status).toBe(
          503,
        );
        expect(
          (yield* h.invoke("/v1/chat/completions", { model: primaryId, messages })).status,
        ).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "passes Codex web search through native Responses for a multi-protocol DeepSeek model",
    () =>
      Effect.gen(function* () {
        const model = "deepseek-v4.1-flash";
        const tools = [{ type: "web_search", external_web_access: true }];
        const h = yield* harness({
          driver: "codex",
          modelId: model,
          protocols: ["anthropic-messages", "openai-responses"],
          modelProtocols: ["anthropic-messages", "openai-responses"],
          respond: (request) =>
            request.url.endsWith("/responses")
              ? Response.json(responsesAnswer)
              : Response.json(
                  { error: { message: "body.tools.1.input_schema: Field required" } },
                  { status: 400 },
                ),
        });
        const result = yield* h.invoke("/v1/responses", { model, input: "hi", tools });
        expect(h.calls.map((call) => call.url)).toEqual(["https://upstream.test/v1/responses"]);
        expect(sentBody(h.calls[0]!)).toMatchObject({ model, tools });
        expect(result.status).toBe(200);
        expect(JSON.parse(result.text)).toEqual(responsesAnswer);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps Responses state on the provider that issued it", () =>
    Effect.gen(function* () {
      const secondary = ModelServiceId.make("responses-test");
      const modelId = "Vendor/Exact";
      const binding = {
        modelIds: [],
        sources: [
          { serviceId, modelIds: [] },
          { serviceId: secondary, modelIds: [] },
        ],
      } satisfies ModelServiceBinding;
      const primaryId = modelServiceRuntimeId(binding, { serviceId, modelId });
      const secondaryId = modelServiceRuntimeId(binding, { serviceId: secondary, modelId });
      const h = yield* harness({
        protocol: "openai-responses",
        binding,
        services: {
          [secondary]: decodeService({
            name: "Backup Responses",
            baseUrl: "https://secondary.test",
            protocol: "openai-responses",
            models: [{ id: modelId }],
          }),
        },
        respond: () =>
          Response.json({
            id: "resp_primary_fixture",
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "hello" }],
              },
            ],
          }),
      });
      const input = { input: "test" };
      const previous = { ...input, previous_response_id: "resp_primary_fixture" };
      expect((yield* h.invoke("/v1/responses", { ...input, model: primaryId })).status).toBe(200);
      expect((yield* h.invoke("/v1/responses", { ...previous, model: secondaryId })).status).toBe(
        422,
      );
      expect(h.calls).toHaveLength(1);
      expect((yield* h.invoke("/v1/responses", { ...previous, model: primaryId })).status).toBe(
        200,
      );
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "passes native tool streams through and converts only mismatched clients (convert=%s)",
    (convert) =>
      withGatewayDiagnostics((logs) =>
        Effect.gen(function* () {
          if (convert) yield* requireProtocolBridge();
          for (const gpt of [false, true]) {
            const modelId = gpt ? "gpt-6.1-terra" : "claude-fable";
            const tool = {
              type: "function_call",
              id: "fc_test",
              call_id: "call_test",
              name: "read_file",
              arguments: '{"path":"a.txt"}',
              status: "completed",
            };
            const response = {
              id: "resp_test",
              status: "completed",
              model: modelId,
              output: [tool],
              usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 },
            };
            const frames = gpt
              ? [
                  {
                    type: "response.created",
                    response: { ...response, status: "in_progress", output: [] },
                  },
                  {
                    type: "response.output_item.added",
                    output_index: 0,
                    item: { ...tool, arguments: "", status: "in_progress" },
                  },
                  {
                    type: "response.function_call_arguments.delta",
                    item_id: tool.id,
                    output_index: 0,
                    delta: tool.arguments,
                  },
                  {
                    type: "response.function_call_arguments.done",
                    item_id: tool.id,
                    output_index: 0,
                    arguments: tool.arguments,
                  },
                  { type: "response.output_item.done", output_index: 0, item: tool },
                  { type: "response.completed", response },
                ]
              : [
                  {
                    type: "message_start",
                    message: {
                      id: "msg_test",
                      type: "message",
                      role: "assistant",
                      model: modelId,
                      content: [],
                      usage: { input_tokens: 2, output_tokens: 0 },
                    },
                  },
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: {
                      type: "tool_use",
                      id: "call_test",
                      name: "read_file",
                      input: {},
                    },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "input_json_delta", partial_json: tool.arguments },
                  },
                  { type: "content_block_stop", index: 0 },
                  {
                    type: "message_delta",
                    delta: { stop_reason: "tool_use", stop_sequence: null },
                    usage: { output_tokens: 2 },
                  },
                  { type: "message_stop" },
                ];
            const text = frames.map((frame) => `event: ${frame.type}\n${sseFrame(frame)}`).join("");
            const h = yield* harness({
              driver: "omo",
              modelId,
              protocols: ["gemini", "openai-chat", "openai-responses", "anthropic-messages"],
              ...(convert
                ? { modelProtocols: ["openai-responses", "anthropic-messages"] as const }
                : {}),
              respond: () =>
                new Response(text, { headers: { "content-type": "text/event-stream" } }),
            });
            const result = yield* h.invoke(
              convert ? "/v1/chat/completions" : gpt ? "/v1/responses" : "/v1/messages",
              {
                model: modelId,
                stream: true,
                ...(gpt && !convert
                  ? { input: "read a.txt" }
                  : { messages: [{ role: "user", content: "read a.txt" }] }),
              },
            );
            expect(result.status).toBe(200);
            expect(result.text).toContain("read_file");
            expect(result.text).toContain("call_test");
            expect(result.text).not.toContain("cox_model_service_incomplete_stream");
            if (!convert) expect(result.text).toBe(text);
            else expect(result.text).toContain("[DONE]");
            expect(h.calls).toHaveLength(1);
            expect(h.calls[0]!.url).toBe(
              `https://upstream.test/v1/${gpt ? "responses" : "messages"}`,
            );
          }
          const terminals = logs.filter((entry) => entry.event === "stream_terminal");
          expect(terminals).toHaveLength(2);
          for (const terminal of terminals) expect(terminal.converted).toBe(convert);
        }),
      ),
  );

  it.effect.each(["pi", "omo", "opencode"])(
    "materializes mixed native protocols without conversion for %s",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          modelId: "openai/gpt-6.1-terra",
          protocols: ["openai-chat", "openai-responses", "anthropic-messages", "gemini"],
          respond: () => Response.json(responsesAnswer),
        });
        const current = yield* h.settings.getSettings;
        const baseService = current.modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...baseService,
              models: [
                ...baseService.models,
                { id: "kimi-k3.1-pro", capabilities: null },
                { id: "gpt-6.1-sol", capabilities: null, protocols: ["openai-chat"] },
                { id: "gpt-empty", capabilities: null, protocols: [] },
              ],
            },
          },
        });
        const instances = {
          [instanceId]: { ...h.instances[instanceId]!, modelService: { serviceId, modelIds: [] } },
        };
        for (const phase of ["initial", "restart"]) {
          if (phase === "restart") yield* h.restart();
          const materialized = yield* h.gateway.materialize(
            yield* h.settings.getSettings,
            instances,
          );
          const config = record(materialized[instanceId]!.config);
          if (driver === "opencode") {
            const generated = JSON.parse(
              String(
                materialized[instanceId]!.environment!.find(
                  (entry) => entry.name === "OPENCODE_CONFIG_CONTENT",
                )!.value,
              ),
            );
            expect(generated.provider.cox.models["openai/gpt-6.1-terra"]).toMatchObject({
              provider: { npm: "@ai-sdk/openai" },
            });
            expect(generated.provider.cox.models["kimi-k3.1-pro"]).toMatchObject({
              provider: { npm: "@ai-sdk/openai-compatible" },
            });
            expect(generated.provider.cox.models["gpt-6.1-sol"]).toMatchObject({
              provider: { npm: "@ai-sdk/openai-compatible" },
            });
            expect(generated.provider.cox.models["gpt-empty"]).toBeUndefined();
            expect(generated.provider.cox.options.baseURL).toBe(
              "http://127.0.0.1:0/api/model-gateway/v1",
            );
            expect(generated.provider.cox.models.hidden.provider.npm).toBe("@ai-sdk/anthropic");
          } else {
            const fs = yield* FileSystem.FileSystem;
            const generated = JSON.parse(
              yield* fs.readFileString(String(config.agentDir) + "/models.json"),
            );
            expect(generated.providers.cox.models).toMatchObject([
              {
                id: "openai/gpt-6.1-terra",
                api: "openai-responses",
                baseUrl: "http://127.0.0.1:0/api/model-gateway/v1",
                compat: { supportsStrictMode: true },
              },
              {
                id: "hidden",
                api: "anthropic-messages",
                baseUrl: "http://127.0.0.1:0/api/model-gateway",
              },
              {
                id: "kimi-k3.1-pro",
                api: "openai-completions",
                baseUrl: "http://127.0.0.1:0/api/model-gateway/v1",
              },
              {
                id: "gpt-6.1-sol",
                api: "openai-completions",
                baseUrl: "http://127.0.0.1:0/api/model-gateway/v1",
              },
            ]);
            expect(generated.providers.cox.models[1].compat).toBeUndefined();
            expect(generated.providers.cox.models[2].compat).toBeUndefined();
            expect(generated.providers.cox.models[3].compat).toBeUndefined();
          }
        }
        const response = yield* h.invoke("/v1/responses", {
          model: "openai/gpt-6.1-terra",
          input: "hello",
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text)).toEqual(responsesAnswer);
        expect(h.calls[0]!.url).toBe("https://upstream.test/v1/responses");
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { modelId: "gpt-6.1-terra", endpoint: "/responses", response: responsesAnswer },
    {
      modelId: "kimi-k3.1-pro",
      endpoint: "/chat/completions",
      response: {
        id: "chat_test",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "recovered safely" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
      },
    },
    {
      modelId: "gemini-3.8-flash",
      endpoint: "/messages",
      response: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "recovered safely" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 2, output_tokens: 2 },
      },
    },
  ])(
    "routes and converts Chat to the model-selected $endpoint",
    ({ modelId, endpoint, response }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          modelId,
          protocols: ["openai-chat", "anthropic-messages", "openai-responses"],
          ...(endpoint === "/chat/completions"
            ? {}
            : { modelProtocols: ["anthropic-messages", "openai-responses"] as const }),
          respond: () => Response.json(response),
        });
        const result = yield* h.invoke("/v1/chat/completions", {
          model: modelId,
          messages: [{ role: "user", content: "hello" }],
        });
        expect(result.status).toBe(200);
        expect(JSON.parse(result.text).choices[0].message.content).toBe("recovered safely");
        expect(h.calls).toHaveLength(1);
        expect(h.calls[0]!.url).toBe("https://upstream.test/v1" + endpoint);
        expect(sentBody(h.calls[0]!).model).toBe(modelId);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "falls back within allowed multi-protocol intersections and converts Responses to Chat",
    () =>
      Effect.gen(function* () {
        const stallStarted = yield* Deferred.make<void>();
        const stallCancelled = yield* Deferred.make<void>();
        let mode: "text" | "stream-tool" | "stall" = "text";
        const h = yield* harness({
          modelId: "gpt-6.1-sol",
          protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
          modelProtocols: ["openai-chat"],
          respond: () => {
            if (mode === "stall") {
              return new Response(
                new ReadableStream<Uint8Array>({
                  start() {
                    Deferred.doneUnsafe(stallStarted, Effect.void);
                  },
                  cancel() {
                    Deferred.doneUnsafe(stallCancelled, Effect.void);
                  },
                }),
                { headers: { "content-type": "text/event-stream" } },
              );
            }
            if (mode === "stream-tool") {
              const payload =
                chatStreamFrame({
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_sol_42",
                      type: "function",
                      function: { name: "lookup_file", arguments: '{"path":"src/a.ts"}' },
                    },
                  ],
                }) +
                chatStreamFrame({}, "tool_calls") +
                sseFrame({
                  id: "chat-integrity",
                  choices: [],
                  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
                }) +
                "data: [DONE]\n\n";
              return new Response(payload, { headers: { "content-type": "text/event-stream" } });
            }
            return Response.json({
              id: "chat_sol",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "routed via chat" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
            });
          },
        });
        const catalog = yield* h.invoke("/v1/models");
        expect(catalog.status).toBe(200);
        expect(JSON.parse(catalog.text).data.map((entry: { id: string }) => entry.id)).toEqual([
          "gpt-6.1-sol",
        ]);
        const chatResult = yield* h.invoke("/v1/chat/completions", {
          model: "gpt-6.1-sol",
          messages: [{ role: "user", content: "ping" }],
        });
        expect(chatResult.status).toBe(200);
        expect(JSON.parse(chatResult.text).choices[0].message.content).toBe("routed via chat");
        const converted = yield* h.invoke("/v1/responses", {
          model: "gpt-6.1-sol",
          input: [{ role: "user", content: "ping via responses" }],
        });
        expect(converted.status).toBe(200);
        expect(JSON.parse(converted.text)).toMatchObject({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "routed via chat" }],
            },
          ],
          usage: { input_tokens: 9, output_tokens: 4, total_tokens: 13 },
        });
        expect(h.calls).toHaveLength(2);
        expect(h.calls.map((call) => call.url)).toEqual([
          "https://upstream.test/v1/chat/completions",
          "https://upstream.test/v1/chat/completions",
        ]);
        expect(sentBody(h.calls[1]!).model).toBe("gpt-6.1-sol");

        mode = "stream-tool";
        const streamed = yield* h.invoke("/v1/responses", {
          model: "gpt-6.1-sol",
          stream: true,
          tools: [
            {
              type: "function",
              name: "lookup_file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            },
          ],
          input: [{ role: "user", content: "inspect src/a.ts" }],
        });
        expect(streamed.status).toBe(200);
        const completedLine = streamed.text
          .split("\n")
          .find(
            (line) => line.startsWith("data: ") && line.includes('"type":"response.completed"'),
          );
        expect(completedLine).toBeDefined();
        const completedEvent = JSON.parse(completedLine!.slice(6));
        expect(completedEvent.response).toMatchObject({
          status: "completed",
          usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
          output: [
            {
              type: "function_call",
              call_id: "call_sol_42",
              name: "lookup_file",
              arguments: '{"path":"src/a.ts"}',
            },
          ],
        });

        const forbidden = yield* h.invoke("/v1/responses", {
          model: "hidden",
          input: [{ role: "user", content: "unauthorized model" }],
        });
        expect(forbidden.status).toBe(403);
        expect(h.calls).toHaveLength(3);

        mode = "stall";
        const session = ProviderSessionId.make("sol-cancel-session");
        yield* h.gateway.lifecycle.begin(session, recoveryInput("sol"), () => Effect.void);
        yield* h.gateway.lifecycle.observe(session, recoveryTurn("sol"));
        const inflight = yield* h
          .invoke(
            "/v1/responses",
            {
              model: "gpt-6.1-sol",
              stream: true,
              input: [{ role: "user", content: "cancel me" }],
            },
            { authorization: `Bearer ${h.token}.${session}` },
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(stallStarted);
        yield* h.gateway.lifecycle.cancel(session);
        yield* TestClock.adjust("1 second");
        const cancelledResponse = yield* Fiber.join(inflight);
        expect(cancelledResponse.status).toBe(499);
        expect(JSON.parse(cancelledResponse.text)).toMatchObject({
          error: { type: "request_cancelled", code: "cox_model_service_request_cancelled" },
        });
        yield* Deferred.await(stallCancelled);
        expect(yield* Deferred.isDone(stallCancelled)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect("respects model protocol restrictions and rejects cross-protocol token counting", () =>
    Effect.gen(function* () {
      const restricted = yield* harness({
        modelId: "kimi-k2.8-code",
        protocols: ["openai-chat", "anthropic-messages"],
        modelProtocols: ["anthropic-messages"],
        respond: () =>
          Response.json({
            id: "msg_kimi",
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "kimi via anthropic" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 3, output_tokens: 2 },
          }),
      });
      const routed = yield* restricted.invoke("/v1/messages", {
        model: "kimi-k2.8-code",
        max_tokens: 32,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(routed.status).toBe(200);
      expect(restricted.calls).toHaveLength(1);
      expect(restricted.calls[0]!.url).toBe("https://upstream.test/v1/messages");

      const current = (yield* restricted.settings.getSettings).modelServices[serviceId]!;
      yield* restricted.settings.updateSettings({
        modelServices: {
          [serviceId]: {
            ...current,
            models: current.models.map((model) =>
              model.id === "kimi-k2.8-code" ? { ...model, protocols: ["gemini"] } : model,
            ),
          },
        },
      });
      expect(
        (yield* restricted.invoke("/v1/messages", {
          model: "kimi-k2.8-code",
          messages: [{ role: "user", content: "hi" }],
        })).status,
      ).toBe(422);
      const latest = (yield* restricted.settings.getSettings).modelServices[serviceId]!;
      yield* restricted.settings.updateSettings({
        modelServices: {
          [serviceId]: {
            ...latest,
            models: latest.models.map((model) =>
              model.id === "kimi-k2.8-code" ? { ...model, protocols: [] } : model,
            ),
          },
        },
      });
      expect(
        (yield* restricted.invoke("/v1/messages", {
          model: "kimi-k2.8-code",
          messages: [{ role: "user", content: "hi" }],
        })).status,
      ).toBe(422);
      expect(restricted.calls).toHaveLength(1);
      const kimi = yield* harness({
        modelId: "kimi-k3.1-pro",
        protocols: ["openai-chat", "anthropic-messages"],
        respond: () => Response.json({ input_tokens: 11 }),
      });
      expect(
        (yield* kimi.invoke("/v1/messages/count_tokens", {
          model: "kimi-k3.1-pro",
          messages: [],
        })).status,
      ).toBe(200);
      expect(kimi.calls.map((call) => new URL(call.url).pathname)).toEqual([
        "/v1/messages/count_tokens",
      ]);
      const gpt = yield* harness({
        modelId: "gpt-6.1-terra",
        protocols: ["openai-responses", "anthropic-messages"],
        respond: () => Response.json({ input_tokens: 13 }),
      });
      expect(
        (yield* gpt.invoke("/v1/messages/count_tokens", {
          model: "gpt-6.1-terra",
          messages: [],
        })).status,
      ).toBe(200);
      expect(gpt.calls.map((call) => new URL(call.url).pathname)).toEqual([
        "/v1/messages/count_tokens",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["codex", "claudeAgent", "omo", "pi", "opencode"])(
    "selects an offered model for %s after its default is delisted",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver });
        const current = yield* h.settings.getSettings;
        const changed = {
          ...current,
          modelServices: {
            [serviceId]: {
              ...current.modelServices[serviceId]!,
              models: [{ ...service.models[0]!, available: false }, service.models[1]!],
            },
          },
        };
        const instances = {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: [], defaultModel: "Vendor/Exact" },
          },
        };
        const result = yield* h.gateway.materialize(changed, instances);
        const instance = result[instanceId]!;
        const config = record(instance.config);
        if (driver === "codex") expect(config.launchArgs).toContain('model=\\"hidden\\"');
        if (driver === "pi" || driver === "omo") expect(config.model).toBe("hidden");
        if (driver === "claudeAgent") {
          for (const name of [
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
          ])
            expect(instance.environment?.find((entry) => entry.name === name)?.value).toBe(
              "hidden",
            );
        }
        if (driver === "opencode") {
          const content = instance.environment?.find(
            (entry) => entry.name === "OPENCODE_CONFIG_CONTENT",
          )?.value;
          expect(JSON.parse(String(content))).toMatchObject({
            model: "cox/hidden",
            small_model: "cox/hidden",
          });
        }
        const disabled = yield* h.gateway.materialize(
          {
            ...changed,
            modelServices: {
              [serviceId]: {
                ...changed.modelServices[serviceId]!,
                models: changed.modelServices[serviceId]!.models.map((model) => ({
                  ...model,
                  available: false,
                })),
              },
            },
          },
          instances,
        );
        expect(disabled[instanceId]?.enabled).toBe(false);
        expect((yield* h.invoke("/v1/models")).status).toBe(401);
      }).pipe(Effect.scoped),
  );

  it.effect("restores managed Pi retry and aligns HTTP timeouts while preserving settings", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "pi", recovery: { budgetMs: 600_000 } });
      const fs = yield* FileSystem.FileSystem;
      const file = `${h.config.agentDir}/settings.json`;
      expect(yield* fs.exists(file)).toBe(true);
      const initial = JSON.parse(yield* fs.readFileString(file));
      expect(initial).toMatchObject({
        httpIdleTimeoutMs: 630_000,
        retry: { enabled: true, provider: { maxRetries: 0, timeoutMs: 630_000 } },
      });
      expect(initial.retry).not.toHaveProperty("maxRetries");
      yield* fs.writeFileString(
        file,
        JSON.stringify({
          retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 1 } },
        }),
      );
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      const migrated = JSON.parse(yield* fs.readFileString(file));
      expect(migrated.retry).toMatchObject({ enabled: true });
      expect(migrated.retry).not.toHaveProperty("maxRetries");
      yield* fs.writeFileString(
        file,
        JSON.stringify({
          theme: "fixture",
          todo: { firstTurnPlan: "force" },
          retry: {
            enabled: false,
            maxRetries: 7,
            baseDelayMs: 123,
            provider: { timeoutMs: 100, maxRetryDelayMs: 789 },
          },
        }),
      );
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      expect(JSON.parse(yield* fs.readFileString(file))).toMatchObject({
        theme: "fixture",
        todo: { firstTurnPlan: "force" },
        httpIdleTimeoutMs: 630_000,
        retry: {
          enabled: true,
          maxRetries: 7,
          baseDelayMs: 123,
          provider: { maxRetries: 0, timeoutMs: 630_000, maxRetryDelayMs: 789 },
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("routes DeepSeek Harness through a cox model route patch without the key", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "dsh",
        protocol: "anthropic-messages",
        modelCapabilities: {
          contextWindow: 64000,
          supportsImages: true,
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "none", label: "None" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
          ],
        },
      });
      const fs = yield* FileSystem.FileSystem;
      const patchPath = String(h.config.modelServicePatch);
      expect(patchPath.endsWith("/dsh/cox-models.yml")).toBe(true);
      const text = yield* fs.readFileString(patchPath);
      expect(text).not.toContain("private-upstream-key");
      const key = h.materialized[instanceId]!.environment?.find(
        (entry) => entry.name === "COX_MODEL_SERVICE_KEY",
      )?.value;
      expect(key).toBeTruthy();
      expect(text).not.toContain(String(key));
      const rows = parseYaml(text) as Array<Record<string, unknown>>;
      expect(rows.map((row) => row.id)).toEqual(["llm-pi-ai", "agent-default-model"]);
      const route = record(record(record(rows[0]!.config).providers).cox);
      expect(route).toMatchObject({
        api: "anthropic-messages",
        apiKeyEnv: "COX_MODEL_SERVICE_KEY",
        models: [
          {
            id: "Vendor/Exact",
            name: "Exact",
            contextWindow: 64000,
            maxTokens: 4000,
            input: ["text", "image"],
            reasoningEfforts: { off: null, high: "high" },
          },
        ],
      });
      expect(String(route.baseURL).endsWith("/api/model-gateway")).toBe(true);
      expect(rows[1]!.config).toEqual({ provider: "cox", model: "Vendor/Exact" });
      expect(h.config.customModels).toEqual([
        expect.objectContaining({ slug: "cox/Vendor/Exact", name: "Exact" }),
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("preserves OpenCode context limits without a known output cap", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "opencode", maxOutputTokens: null });
      const content = h.materialized[instanceId]!.environment?.find(
        (entry) => entry.name === "OPENCODE_CONFIG_CONTENT",
      )?.value;
      expect(JSON.parse(String(content)).provider.cox.models["Vendor/Exact"].limit).toEqual({
        context: 64000,
        output: 32000,
      });
    }).pipe(Effect.scoped),
  );

  it.effect.each([4000, null])(
    "sets Claude output budget only for a known cap of %s",
    (maxOutputTokens) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "claudeAgent", maxOutputTokens });
        expect(
          h.materialized[instanceId]!.environment?.find(
            (entry) => entry.name === "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
          )?.value,
        ).toBe(maxOutputTokens === null ? undefined : "4000");
      }).pipe(Effect.scoped),
  );

  it.effect.each(["agentModels", "categoryModels"])(
    "isolates a delisted OMO %s selection from other bindings",
    (field) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo" });
        const current = yield* h.settings.getSettings;
        const changed = {
          ...current,
          modelServices: {
            [serviceId]: {
              ...current.modelServices[serviceId]!,
              models: [{ ...service.models[0]!, available: false }, service.models[1]!],
            },
          },
        };
        const otherId = ProviderInstanceId.make("other-binding");
        const original = h.instances[instanceId]!;
        const result = yield* h.gateway.materialize(changed, {
          [instanceId]: {
            ...original,
            modelService: {
              serviceId,
              modelIds: ["Vendor/Exact", "hidden"],
              defaultModel: "Vendor/Exact",
            },
            config: { [field]: { oracle: "cox/Vendor/Exact" } },
          },
          [otherId]: {
            ...original,
            driver: ProviderDriverKind.make("codex"),
            modelService: { serviceId, modelIds: ["hidden"], defaultModel: "hidden" },
          },
        });
        expect(result[instanceId]?.enabled).toBe(true);
        expect(record(result[instanceId]?.config).enabled).not.toBe(false);
        expect(record(result[instanceId]?.config).modelServiceWarning).toContain(
          "no longer advertised",
        );
        expect(
          record(result[instanceId]?.config).agentModels ??
            record(result[instanceId]?.config).categoryModels,
        ).toEqual({ oracle: "cox/Vendor/Exact" });
        expect(result[otherId]?.enabled).toBe(true);
        expect(record(result[otherId]?.config).launchArgs).toContain("hidden");
        expect((yield* h.invoke("/v1/models", undefined, {}, "127.0.0.1")).status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["0.0.0.0", "http://127.0.0.1:3773/api/model-gateway"],
    ["::", "http://127.0.0.1:3773/api/model-gateway"],
    ["192.168.1.10", "http://127.0.0.1:3773/api/model-gateway"],
    ["127.0.0.1", "http://127.0.0.1:3773/api/model-gateway"],
    ["::1", "http://[::1]:3773/api/model-gateway"],
  ] as const)("hands agents a loopback gateway origin when listening on %s", ([host, expected]) =>
    Effect.gen(function* () {
      const http = HttpClient.make(() => Effect.die("unused"));
      const gateway = yield* make.pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          HttpServer.HttpServer,
          HttpServer.HttpServer.of({
            address: NetAddress.inetAddressFromIpStringUnsafe(host, 3773),
            serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
          }),
        ),
      );
      const settings = yield* ServerSettingsService;
      const materialized = yield* gateway.materialize(yield* settings.getSettings, {
        [instanceId]: {
          driver: ProviderDriverKind.make("omo"),
          enabled: true,
          modelService: {
            serviceId,
            modelIds: ["Vendor/Exact"],
            defaultModel: "Vendor/Exact",
          },
          config: {},
        },
      });
      const models = JSON.parse(
        yield* (yield* FileSystem.FileSystem).readFileString(
          `${String(record(materialized[instanceId]!.config).agentDir)}/models.json`,
        ),
      ) as { providers: { cox: { baseUrl: string } } };
      expect(models.providers.cox.baseUrl).toBe(expected + "/v1");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects non-loopback gateway clients", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      expect((yield* h.invoke("/v1/models", undefined, {}, "192.168.1.20")).status).toBe(401);
      expect((yield* h.invoke("/v1/models", undefined, {}, "127.0.0.1")).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("binds a session suffix to the issuing instance", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const session = ProviderSessionId.make("gateway-session-a");
      expect(
        (yield* h.invoke("/v1/models", undefined, {
          authorization: `Bearer ${h.token}.${session}`,
        })).status,
      ).toBe(200);
      expect(
        (yield* h.invoke("/v1/models", undefined, { authorization: `Bearer ${h.token}.` })).status,
      ).toBe(401);
      const otherId = ProviderInstanceId.make("other-binding");
      const other = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        ...h.instances,
        [otherId]: {
          ...h.instances[instanceId]!,
          driver: ProviderDriverKind.make("codex"),
          modelService: { serviceId, modelIds: ["hidden"], defaultModel: "hidden" },
        },
      });
      const otherToken = other[otherId]!.environment?.find(
        (item) => item.name === "COX_MODEL_SERVICE_KEY",
      )?.value;
      expect(typeof otherToken).toBe("string");
      expect(
        (yield* h.invoke("/v1/models", undefined, {
          authorization: `Bearer ${otherToken}.${session}`,
        })).status,
      ).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("returns 400 for a malformed Gemini model path", () =>
    Effect.gen(function* () {
      const h = yield* harness({ protocol: "gemini" });
      expect(
        (yield* h.invoke("/v1beta/models/Vendor%ZZExact:generateContent", { contents: [] })).status,
      ).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.effect("writes Grok Build's custom models into a private GROK_HOME", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "cursorCli", protocol: "anthropic-messages" });
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: {
          ...h.instances[instanceId]!,
          modelService: { serviceId, modelIds: ["Vendor/Exact", "hidden"], defaultModel: "hidden" },
          environment: [
            { name: "GROK_HOME", value: "/home/user/.grok", sensitive: false },
            { name: "XAI_API_KEY", value: "real-xai-key", sensitive: true },
            { name: "GROK_MODELS_BASE_URL", value: "https://elsewhere.test/v1", sensitive: false },
            { name: "KEEP_ME", value: "1", sensitive: false },
          ],
        },
      });
      const environment = Object.fromEntries(
        (result[instanceId]!.environment ?? []).map((entry) => [entry.name, entry.value]),
      );
      expect(environment.XAI_API_KEY).toBe(environment.COX_MODEL_SERVICE_KEY);
      expect(environment.GROK_MODELS_BASE_URL).toBeUndefined();
      expect(
        (result[instanceId]!.environment ?? []).filter((entry) =>
          ["GROK_HOME", "XAI_API_KEY"].includes(entry.name),
        ),
      ).toHaveLength(2);
      expect(environment.KEEP_ME).toBe("1");
      expect(String(environment.GROK_HOME)).not.toBe("/home/user/.grok");
      expect(record(result[instanceId]!.config).modelServiceManaged).toBe(true);
      const config = parseToml(
        yield* (yield* FileSystem.FileSystem).readFileString(
          `${environment.GROK_HOME}/config.toml`,
        ),
      ) as {
        models: { default: string };
        model: Record<string, Record<string, unknown>>;
      };
      expect(config.models.default).toBe("hidden");
      expect(Object.keys(config.model).toSorted()).toEqual(["Vendor/Exact", "hidden"]);
      expect(config.model["Vendor/Exact"]).toEqual({
        model: "Vendor/Exact",
        name: "Exact",
        base_url: "http://127.0.0.1:0/api/model-gateway/v1",
        env_key: "COX_MODEL_SERVICE_KEY",
        api_backend: "messages",
        context_window: 64000,
        max_completion_tokens: 4000,
      });
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["openai-responses", "openai-responses"],
    ["anthropic-messages", "anthropic-messages"],
    ["gemini", "openai-chat-completions"],
  ] as const)("connects fx to a %s service through a private FX_HOME", ([protocol, expected]) =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "fx", protocol });
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: {
          ...h.instances[instanceId]!,
          environment: [{ name: "FX_HOME", value: "/home/user/.fx", sensitive: false }],
        },
      });
      const environment = Object.fromEntries(
        (result[instanceId]!.environment ?? []).map((entry) => [entry.name, entry.value]),
      );
      expect(String(environment.FX_HOME)).not.toBe("/home/user/.fx");
      expect(
        (result[instanceId]!.environment ?? []).filter((entry) => entry.name === "FX_HOME"),
      ).toHaveLength(1);
      const settings = JSON.parse(
        yield* (yield* FileSystem.FileSystem).readFileString(
          `${environment.FX_HOME}/settings.json`,
        ),
      );
      expect(settings.provider).toBe("cox");
      expect(settings.models).toEqual({ cox: "Vendor/Exact" });
      expect(settings.providers.cox).toEqual({
        protocol: expected,
        base_url: "http://127.0.0.1:0/api/model-gateway/v1",
        auth: { type: "bearer", env: "COX_MODEL_SERVICE_KEY" },
        model_metadata: {
          "Vendor/Exact": {
            supports_tool_use: true,
            context_window: 64000,
            max_output_tokens: 4000,
          },
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("hands Antigravity the gateway through its own variables", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "antigravity" });
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: {
          ...h.instances[instanceId]!,
          modelService: { serviceId, modelIds: ["Vendor/Exact", "hidden"], defaultModel: "hidden" },
          environment: [
            { name: "AGY_GATEWAY_URL", value: "https://elsewhere.test", sensitive: false },
            { name: "AGY_LLM_GATEWAY_MODELS", value: "stale", sensitive: false },
            { name: "KEEP_ME", value: "1", sensitive: false },
          ],
        },
      });
      const environment = Object.fromEntries(
        (result[instanceId]!.environment ?? []).map((entry) => [entry.name, entry.value]),
      );
      expect(environment.AGY_LLM_GATEWAY_URL).toBe("http://127.0.0.1:0/api/model-gateway");
      expect(environment.AGY_LLM_GATEWAY_API_KEY).toBe(environment.COX_MODEL_SERVICE_KEY);
      expect(environment.AGY_LLM_GATEWAY_MODELS).toBe("hidden,Vendor/Exact");
      expect(environment.AGY_GATEWAY_URL).toBeUndefined();
      expect(environment.KEEP_ME).toBe("1");
      const config = record(result[instanceId]!.config);
      expect(config.modelServiceManaged).toBe(true);
      expect(
        (config.customModels as ReadonlyArray<{ slug: string }>).map((model) => model.slug),
      ).toEqual(["hidden", "Vendor/Exact"]);
    }).pipe(Effect.scoped),
  );

  it.effect("converts Antigravity tool results into an Anthropic user turn", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "antigravity",
        protocol: "anthropic-messages",
        respond: () =>
          Response.json({
            id: "message-tool",
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
          }),
      });
      const response = yield* h.invoke("/v1beta/models/Vendor%2FExact:generateContent", {
        sessionId: "4912692884808200559",
        contents: [
          { role: "user", parts: [{ text: "read the file" }] },
          {
            role: "model",
            parts: [{ functionCall: { name: "view_file", args: { AbsolutePath: "/tmp/a" } } }],
          },
          {
            role: "model",
            parts: [{ functionResponse: { name: "view_file", response: { output: "hello" } } }],
          },
        ],
        tools: [
          {
            functionDeclarations: [
              {
                name: "view_file",
                parameters: {
                  type: "object",
                  properties: { AbsolutePath: { type: "string" } },
                },
              },
            ],
          },
        ],
      });
      expect(response.status).toBe(200);
      const sent = sentBody(h.calls[0]!);
      expect(sent.sessionId).toBeUndefined();
      expect(
        sent.messages.map((message: { role: string; content: ReadonlyArray<{ type: string }> }) => [
          message.role,
          message.content.map((part) => part.type),
        ]),
      ).toEqual([
        ["user", ["text"]],
        ["assistant", ["tool_use"]],
        ["user", ["tool_result"]],
      ]);
      expect(sent.messages[2].content[0].tool_use_id).toBe(sent.messages[1].content[0].id);
    }).pipe(Effect.scoped),
  );

  it.effect("forwards Antigravity tool results to a Gemini upstream as a user turn", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "antigravity",
        protocol: "gemini",
        respond: () =>
          Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] }),
      });
      const functionCall = {
        role: "model",
        parts: [{ functionCall: { name: "view_file", args: {} }, thoughtSignature: "c2ln" }],
      };
      const response = yield* h.invoke("/v1beta/models/Vendor%2FExact:generateContent", {
        sessionId: "4912692884808200559",
        contents: [
          { role: "user", parts: [{ text: "read the file" }] },
          functionCall,
          {
            role: "model",
            parts: [{ functionResponse: { name: "view_file", response: { output: "hi" } } }],
          },
        ],
      });
      expect(response.status).toBe(200);
      const sent = sentBody(h.calls[0]!);
      expect(sent.sessionId).toBeUndefined();
      expect(sent.contents[1]).toEqual(functionCall);
      expect(sent.contents[2].role).toBe("user");
    }).pipe(Effect.scoped),
  );

  it.effect("isolates a corrupt omp config.yml from other bindings", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "codex" });
      const ompId = ProviderInstanceId.make("omp-corrupt");
      const otherId = ProviderInstanceId.make("other-binding");
      const ompInstance = {
        driver: ProviderDriverKind.make("omp"),
        enabled: true,
        modelService: {
          serviceId,
          modelIds: ["Vendor/Exact"],
          defaultModel: "Vendor/Exact",
        },
        config: {},
      };
      const first = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [ompId]: ompInstance,
        [otherId]: h.instances[instanceId]!,
      });
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        `${String(record(first[ompId]!.config).agentDir)}/config.yml`,
        ":\n  - not: yaml: [",
      );
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [ompId]: ompInstance,
        [otherId]: h.instances[instanceId]!,
      });
      expect(result[ompId]?.enabled).toBe(false);
      expect(record(result[ompId]?.config).modelServiceWarning).toContain("omp config.yml");
      expect(result[otherId]?.enabled).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect.each([100, 600_000, 1_800_000])(
    "disables first-turn planning, restores OMO retry without model fallback, and aligns timeouts for a %s ms recovery budget",
    (budgetMs) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo", recovery: { budgetMs } });
        const fs = yield* FileSystem.FileSystem;
        const file = `${h.config.agentDir}/settings.json`;
        const timeoutMs = budgetMs + 30_000;
        const expected = {
          todo: { firstTurnPlan: "off" },
          httpIdleTimeoutMs: timeoutMs,
          retry: {
            enabled: true,
            modelFallback: false,
            provider: { timeoutMs, streamStartTimeoutMs: timeoutMs, keepAliveTimeoutMs: timeoutMs },
          },
        };
        expect(JSON.parse(yield* fs.readFileString(file))).toMatchObject(expected);
        expect(h.materialized[instanceId]?.environment).toContainEqual({
          name: "COX_OMO_GATEWAY_TIMEOUT_MS",
          value: String(timeoutMs),
          sensitive: false,
        });
        yield* fs.writeFileString(
          file,
          JSON.stringify({
            ...expected,
            theme: "fixture",
            todo: { firstTurnPlan: "force", turnEndBackstop: false },
            retry: { ...expected.retry, enabled: false, modelFallback: true, maxRetries: 7 },
          }),
        );
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: { ...current, recovery: { ...current.recovery, budgetMs: 900_000 } },
          },
        });
        const updated = yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        expect(JSON.parse(yield* fs.readFileString(file))).toMatchObject({
          theme: "fixture",
          todo: { firstTurnPlan: "off", turnEndBackstop: false },
          httpIdleTimeoutMs: 930_000,
          retry: {
            enabled: true,
            modelFallback: false,
            maxRetries: 7,
            provider: {
              timeoutMs: 930_000,
              streamStartTimeoutMs: 930_000,
              keepAliveTimeoutMs: 930_000,
            },
          },
        });
        expect(updated[instanceId]?.environment).toContainEqual({
          name: "COX_OMO_GATEWAY_TIMEOUT_MS",
          value: "930000",
          sensitive: false,
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([100, 600_000, 1_800_000])(
    "restores managed omp retry and aligns stream timeouts to the %s ms recovery budget",
    (budgetMs) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omp", recovery: { budgetMs } });
        const fs = yield* FileSystem.FileSystem;
        const file = `${h.config.agentDir}/config.yml`;
        const timeoutSeconds = Math.ceil((budgetMs + 30_000) / 1000);
        expect(parseYaml(yield* fs.readFileString(file))).toMatchObject({
          providers: {
            streamFirstEventTimeoutSeconds: timeoutSeconds,
            streamIdleTimeoutSeconds: timeoutSeconds,
          },
          retry: { enabled: true },
        });
        yield* fs.writeFileString(file, "retry:\n  enabled: false\n  maxRetries: 0\n");
        yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        const migrated = parseYaml(yield* fs.readFileString(file)) as {
          readonly retry: Record<string, unknown>;
        };
        expect(migrated.retry).toEqual({ enabled: true });
        yield* fs.writeFileString(
          file,
          "theme: fixture\nproviders:\n  streamIdleTimeoutSeconds: 12\n  webSearchTimeoutSeconds: 42\nretry:\n  enabled: false\n  maxRetries: 7\n  baseDelayMs: 123\n",
        );
        yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        expect(parseYaml(yield* fs.readFileString(file))).toMatchObject({
          theme: "fixture",
          providers: {
            streamFirstEventTimeoutSeconds: timeoutSeconds,
            streamIdleTimeoutSeconds: timeoutSeconds,
            webSearchTimeoutSeconds: 42,
          },
          retry: { enabled: true, maxRetries: 7, baseDelayMs: 123 },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "writes omp models.yml with env-resolved credentials, native thinking levels, and per-model protocols",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "omp",
          protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
          modelProtocols: ["openai-chat"],
          modelCapabilities: {
            contextWindow: 64000,
            supportsImages: true,
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "none", label: "Off" },
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                  { id: "unsupported", label: "Unsupported" },
                ],
              },
            ],
          },
        });
        const fs = yield* FileSystem.FileSystem;
        const generated = parseYaml(
          yield* fs.readFileString(String(h.config.agentDir) + "/models.yml"),
        ) as {
          providers: { cox: { apiKey: string; models: Record<string, unknown>[] } };
        };
        expect(generated.providers.cox.apiKey).toBe("COX_MODEL_SERVICE_KEY");
        expect(generated.providers.cox.models).toMatchObject([
          {
            id: "Vendor/Exact",
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:0/api/model-gateway/v1",
            reasoning: true,
            thinking: { mode: "effort", efforts: ["low", "high"] },
            contextWindow: 64000,
            maxTokens: 4000,
            input: ["text", "image"],
          },
        ]);
        const instance = h.materialized[instanceId]!;
        expect(record(instance.config)).toMatchObject({
          agentDir: h.config.agentDir,
          sessionDir: `${h.config.agentDir}/sessions`,
          provider: "cox",
          model: "Vendor/Exact",
          apiKey: "",
        });
        expect(record(instance.config).customModels).toMatchObject([
          { slug: "cox/Vendor/Exact", name: "Exact" },
        ]);
        expect(instance.environment).toContainEqual({
          name: "COX_MODEL_SERVICE_KEY",
          value: expect.any(String),
          sensitive: true,
        });
        const response = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "hello" }],
        });
        expect(response.status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect("writes OMP auto role picks for unset smol and slow without role references", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const binding = ompBinding([serviceId], { serviceId, modelId: fable });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-auto-picks"),
        services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const config = parseYaml(
        yield* fs.readFileString(String(h.config.agentDir) + "/config.yml"),
      ) as {
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      const haikuSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: haiku })}`;
      const fableSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`;
      expect(config.modelRoles).toEqual({ smol: haikuSlug, slow: fableSlug });
      expect(config.coxModelServiceAutoRoles).toEqual({ smol: haikuSlug, slow: fableSlug });
    }).pipe(Effect.scoped),
  );

  it.effect("skips OMP auto roles set in Cox and writes only a concrete judge pick", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const judge = "jev-1.14.0";
      const binding = ompBinding([serviceId], { serviceId, modelId: haiku });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-user-role"),
        config: { roleModels: { smol: "cox/user-choice" } },
        services: { [serviceId]: ompRoleService("Shared test", [haiku, fable, judge]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const config = parseYaml(
        yield* fs.readFileString(String(h.config.agentDir) + "/config.yml"),
      ) as {
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      const fableSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`;
      const judgeSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: judge })}`;
      expect(config.modelRoles).toEqual({ slow: fableSlug, judge: judgeSlug });
      expect(config.coxModelServiceAutoRoles).toEqual({ slow: fableSlug, judge: judgeSlug });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "removes only unchanged Cox-owned OMP auto roles when automatic roles are disabled",
    () =>
      Effect.gen(function* () {
        const haiku = "claude-haiku-4-5";
        const fable = "claude-fable-5-2";
        const binding = ompBinding([serviceId], { serviceId, modelId: fable });
        const h = yield* harness({
          driver: "omp",
          instanceId: ProviderInstanceId.make("omp-disable-clean"),
          services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
          binding,
        });
        const fs = yield* FileSystem.FileSystem;
        const configPath = String(h.config.agentDir) + "/config.yml";
        const initial = parseYaml(yield* fs.readFileString(configPath)) as Record<string, unknown>;
        yield* fs.writeFileString(
          configPath,
          JSON.stringify({
            ...initial,
            theme: "fixture",
            modelRoles: { ...record(initial.modelRoles), plan: "cox/plan" },
          }),
        );
        const disabledInstances = {
          ...h.instances,
          [h.instanceId]: {
            ...h.instances[h.instanceId]!,
            config: {
              ...record(h.instances[h.instanceId]!.config),
              autoRoleModels: false,
            },
          },
        };
        const result = yield* h.gateway.materialize(
          yield* h.settings.getSettings,
          disabledInstances,
        );
        expect(result[h.instanceId]?.enabled).toBe(true);
        const updated = parseYaml(yield* fs.readFileString(configPath)) as Record<string, unknown>;
        expect(updated.theme).toBe("fixture");
        expect(updated.modelRoles).toEqual({ plan: "cox/plan" });
        expect(Object.hasOwn(updated, "coxModelServiceAutoRoles")).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect("relinquishes a user-edited OMP auto role and leaves fresh picks for absent keys", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const binding = ompBinding([serviceId], { serviceId, modelId: fable });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-relinquish"),
        services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const configPath = String(h.config.agentDir) + "/config.yml";
      const initial = parseYaml(yield* fs.readFileString(configPath)) as Record<string, unknown>;
      const fableSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`;
      const editedSlug = "cox/user-edited";
      yield* fs.writeFileString(
        configPath,
        JSON.stringify({
          ...initial,
          modelRoles: { ...record(initial.modelRoles), smol: editedSlug },
        }),
      );
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      const reconciled = parseYaml(yield* fs.readFileString(configPath)) as {
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      expect(reconciled.modelRoles).toEqual({ smol: editedSlug, slow: fableSlug });
      expect(reconciled.coxModelServiceAutoRoles).toEqual({ slow: fableSlug });
      const disabledInstances = {
        ...h.instances,
        [h.instanceId]: {
          ...h.instances[h.instanceId]!,
          config: {
            ...record(h.instances[h.instanceId]!.config),
            autoRoleModels: false,
          },
        },
      };
      yield* h.gateway.materialize(yield* h.settings.getSettings, disabledInstances);
      const disabled = parseYaml(yield* fs.readFileString(configPath)) as Record<string, unknown>;
      expect(disabled.modelRoles).toEqual({ smol: editedSlug });
      expect(Object.hasOwn(disabled, "coxModelServiceAutoRoles")).toBe(false);
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      const restored = parseYaml(yield* fs.readFileString(configPath)) as {
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      expect(restored.modelRoles).toEqual({ slow: fableSlug, smol: editedSlug });
      expect(restored.coxModelServiceAutoRoles).toEqual({ slow: fableSlug });
    }).pipe(Effect.scoped),
  );

  it.effect("replaces or removes OMP auto roles when bound models disappear", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const opus = "claude-opus-4-8";
      const binding = ompBinding([serviceId]);
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-disappeared"),
        services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const configPath = String(h.config.agentDir) + "/config.yml";
      const initial = parseYaml(yield* fs.readFileString(configPath)) as {
        modelRoles?: Record<string, string>;
      };
      expect(initial.modelRoles).toEqual({
        smol: `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: haiku })}`,
        slow: `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`,
      });
      const currentService = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: {
          [serviceId]: { ...currentService, models: [{ id: opus, capabilities: null }] },
        },
      });
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      expect(result[h.instanceId]?.enabled).toBe(true);
      const updated = parseYaml(yield* fs.readFileString(configPath)) as {
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      const opusSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: opus })}`;
      expect(updated.modelRoles).toEqual({ slow: opusSlug });
      expect(updated.coxModelServiceAutoRoles).toEqual({ slow: opusSlug });
    }).pipe(Effect.scoped),
  );

  it.effect("prefers the selected service for duplicate downstream upstream ids", () =>
    Effect.gen(function* () {
      const primary = ModelServiceId.make("primary-omp");
      const secondary = ModelServiceId.make("secondary-omp");
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const binding = ompBinding([secondary, primary], { serviceId: primary, modelId: haiku });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-duplicate-preferred"),
        services: {
          [primary]: ompRoleService("Primary", [haiku, fable]),
          [secondary]: ompRoleService("Secondary", [haiku, fable]),
        },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const config = parseYaml(
        yield* fs.readFileString(String(h.config.agentDir) + "/config.yml"),
      ) as { modelRoles?: Record<string, string> };
      expect(config.modelRoles).toEqual({
        smol: `cox/${modelServiceRuntimeId(binding, { serviceId: primary, modelId: haiku })}`,
        slow: `cox/${modelServiceRuntimeId(binding, { serviceId: primary, modelId: fable })}`,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("falls back to binding order for duplicate upstream ids", () =>
    Effect.gen(function* () {
      const primary = ModelServiceId.make("primary-omp");
      const secondary = ModelServiceId.make("secondary-omp");
      const selected = ModelServiceId.make("selected-omp");
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const binding = ompBinding([secondary, primary, selected], {
        serviceId: selected,
        modelId: "Vendor/Exact",
      });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-duplicate-order"),
        services: {
          [primary]: ompRoleService("Primary", [haiku, fable]),
          [secondary]: ompRoleService("Secondary", [haiku, fable]),
          [selected]: ompRoleService("Selected", ["Vendor/Exact"]),
        },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const config = parseYaml(
        yield* fs.readFileString(String(h.config.agentDir) + "/config.yml"),
      ) as { modelRoles?: Record<string, string> };
      expect(config.modelRoles).toEqual({
        smol: `cox/${modelServiceRuntimeId(binding, { serviceId: secondary, modelId: haiku })}`,
        slow: `cox/${modelServiceRuntimeId(binding, { serviceId: secondary, modelId: fable })}`,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("writes OMP models.yml before config.yml role references", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const binding = ompBinding([serviceId], { serviceId, modelId: haiku });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-write-order"),
        services: { [serviceId]: ompRoleService("Shared test", [haiku]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const agentDir = String(h.config.agentDir);
      yield* fs.remove(agentDir + "/config.yml");
      yield* fs.remove(agentDir + "/models.yml");
      yield* fs.makeDirectory(agentDir + "/models.yml");
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      expect(result[h.instanceId]?.enabled).toBe(false);
      expect(yield* fs.exists(agentDir + "/config.yml")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves OMP config comments and unrelated keys while updating managed settings",
    () =>
      Effect.gen(function* () {
        const haiku = "claude-haiku-4-5";
        const fable = "claude-fable-5-2";
        const binding = ompBinding([serviceId], { serviceId, modelId: fable });
        const h = yield* harness({
          driver: "omp",
          instanceId: ProviderInstanceId.make("omp-preserve-yaml"),
          services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
          binding,
        });
        const fs = yield* FileSystem.FileSystem;
        const configPath = String(h.config.agentDir) + "/config.yml";
        const fixture = [
          "# top comment",
          "theme: fixture # keep theme",
          "modelRoles:",
          "  # user role comment",
          "  plan: cox/plan # keep user role",
          "providers:",
          "  webSearchTimeoutSeconds: 42 # provider setting",
          "  streamIdleTimeoutSeconds: 12",
          "retry:",
          "  enabled: false # retry comment",
          "  maxRetries: 7",
          "  baseDelayMs: 123",
          "unrelated:",
          "  nested: true # keep nested",
          "",
        ].join("\n");
        yield* fs.writeFileString(configPath, fixture);
        yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        const text = yield* fs.readFileString(configPath);
        expect(text).toContain("# top comment");
        expect(text).toContain("# keep theme");
        expect(text).toContain("# user role comment");
        expect(text).toContain("# provider setting");
        expect(text).toContain("# retry comment");
        expect(text).toContain("# keep nested");
        expect(text.indexOf("theme:")).toBeLessThan(text.indexOf("modelRoles:"));
        expect(text.indexOf("modelRoles:")).toBeLessThan(text.indexOf("providers:"));
        expect(text.indexOf("providers:")).toBeLessThan(text.indexOf("retry:"));
        expect(text.indexOf("retry:")).toBeLessThan(text.indexOf("unrelated:"));
        expect(text.indexOf("unrelated:")).toBeLessThan(text.indexOf("coxModelServiceAutoRoles:"));
        expect(text.indexOf("plan:")).toBeLessThan(text.indexOf("smol:"));
        const parsed = parseYaml(text) as {
          theme: string;
          modelRoles: Record<string, string>;
          providers: Record<string, unknown>;
          retry: Record<string, unknown>;
          unrelated: { nested: boolean };
        };
        const haikuSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: haiku })}`;
        const fableSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`;
        expect(parsed.theme).toBe("fixture");
        expect(parsed.unrelated).toEqual({ nested: true });
        expect(parsed.modelRoles).toEqual({
          plan: "cox/plan",
          smol: haikuSlug,
          slow: fableSlug,
        });
        expect(parsed.providers).toMatchObject({
          webSearchTimeoutSeconds: 42,
          streamIdleTimeoutSeconds: parsed.providers.streamFirstEventTimeoutSeconds,
        });
        expect(parsed.retry).toMatchObject({ enabled: true, maxRetries: 7, baseDelayMs: 123 });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { slug: "root", fixture: "- modelRoles\n", expected: "root" },
    { slug: "model-roles", fixture: "modelRoles: not-a-mapping\n", expected: "modelRoles" },
    { slug: "providers", fixture: "providers: []\n", expected: "providers" },
    { slug: "retry", fixture: "retry: true\n", expected: "retry" },
    {
      slug: "ownership",
      fixture: "coxModelServiceAutoRoles: not-a-mapping\n",
      expected: "coxModelServiceAutoRoles",
    },
  ])(
    "leaves OMP config.yml untouched when $slug has an unexpected shape",
    ({ slug, fixture, expected }) =>
      Effect.gen(function* () {
        const haiku = "claude-haiku-4-5";
        const binding = ompBinding([serviceId], { serviceId, modelId: haiku });
        const h = yield* harness({
          driver: "omp",
          instanceId: ProviderInstanceId.make(`omp-bad-shape-${slug}`),
          services: { [serviceId]: ompRoleService("Shared test", [haiku]) },
          binding,
        });
        const fs = yield* FileSystem.FileSystem;
        const configPath = String(h.config.agentDir) + "/config.yml";
        yield* fs.writeFileString(configPath, fixture);
        const result = yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        expect(yield* fs.readFileString(configPath)).toBe(fixture);
        expect(result[h.instanceId]?.enabled).toBe(false);
        expect(record(result[h.instanceId]?.config).modelServiceWarning).toContain(
          "omp config.yml",
        );
        expect(record(result[h.instanceId]?.config).modelServiceWarning).toContain(expected);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves a concurrent OMP config.yml modification instead of overwriting a stale snapshot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "omp-config-cas-" });
        const configPath = path.join(directory, "config.yml");
        yield* fs.writeFileString(
          configPath,
          "theme: fixture\nmodelRoles:\n  smol: cox/old\ncoxModelServiceAutoRoles:\n  smol: cox/old\n",
        );
        let injected = false;
        let readCount = 0;
        let tempIndex = 0;
        yield* updateOmpConfigFile({
          configPath,
          reconcile: { desiredRoles: { smol: "cox/new" }, timeoutSeconds: 30 },
          ops: {
            read: Effect.fn("test.readOmpConfig")(function* (file: string) {
              readCount += 1;
              const exists = yield* fs.exists(file);
              if (!exists) return undefined;
              const text = yield* fs.readFileString(file);
              if (!injected) {
                injected = true;
                yield* fs.writeFileString(file, `${text}unrelated: preserved\n`);
              }
              return text;
            }, Effect.orDie),
            stage: Effect.fn("test.stageOmpConfig")(function* (file: string, text: string) {
              tempIndex += 1;
              const temporary = `${file}.${tempIndex}.tmp`;
              yield* fs.writeFileString(temporary, text, { mode: 0o600 });
              return temporary;
            }, Effect.orDie),
            remove: (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
            commit: (temporary, target) => fs.rename(temporary, target).pipe(Effect.orDie),
          },
        });
        expect(injected).toBe(true);
        expect(readCount).toBeGreaterThanOrEqual(3);
        const parsed = parseYaml(yield* fs.readFileString(configPath)) as {
          theme?: string;
          unrelated?: string;
          modelRoles?: Record<string, string>;
          coxModelServiceAutoRoles?: Record<string, string>;
        };
        expect(parsed.theme).toBe("fixture");
        expect(parsed.unrelated).toBe("preserved");
        expect(parsed.modelRoles).toEqual({ smol: "cox/new" });
        expect(parsed.coxModelServiceAutoRoles).toEqual({ smol: "cox/new" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "uses updated non-transient retry settings on the next request without restarting",
    () =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          const h = yield* harness({
            driver: "omo",
            recovery: { retryEnabled: true, retryNonTransientErrors: false, maxAttempts: 2 },
            respond: () => Response.json({ error: { code: "not_acceptable" } }, { status: 406 }),
          });
          const body = { model: "Vendor/Exact", messages: [] };
          expect((yield* h.invoke("/v1/chat/completions", body)).status).toBe(406);
          expect(h.calls).toHaveLength(1);
          const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
          yield* h.settings.updateSettings({
            modelServices: {
              [serviceId]: {
                ...current,
                recovery: { ...current.recovery, retryNonTransientErrors: true },
              },
            },
          });
          const next = yield* h.invoke("/v1/chat/completions", body).pipe(Effect.forkChild);
          yield* TestClock.adjust("2 seconds");
          expect((yield* Fiber.join(next)).status).toBe(406);
          expect(h.calls).toHaveLength(3);
          expect(
            messages
              .filter((message) => message.event === "policy")
              .map((message) => record(message.effective).retryNonTransientErrors),
          ).toEqual([false, true]);
        }),
      ),
  );
  it.effect.each([false, true])(
    "recovers unsupported forced tool choice while preserving thinking and tools (stream: %s)",
    (stream) =>
      Effect.gen(function* () {
        for (const choice of ["required", { type: "function", function: { name: "task" } }]) {
          let calls = 0;
          const h = yield* harness({
            driver: "omo",
            recovery: { retryEnabled: true, maxAttempts: 5 },
            respond: () =>
              ++calls % 2 === 1
                ? Response.json(
                    {
                      error: {
                        type: "invalid_request_error",
                        message:
                          "claude-opus-5-5 does not support forced tool_choice; use auto or none",
                      },
                    },
                    { status: 400 },
                  )
                : stream
                  ? new Response(
                      chatStreamFrame({ role: "assistant", content: "recovered" }) +
                        chatStreamFrame({}, "stop") +
                        "data: [DONE]\n\n",
                      { headers: { "content-type": "text/event-stream" } },
                    )
                  : Response.json({
                      choices: [
                        {
                          index: 0,
                          message: { role: "assistant", content: "recovered" },
                          finish_reason: "stop",
                        },
                      ],
                    }),
          });
          const body = {
            model: "Vendor/Exact",
            stream,
            tool_choice: choice,
            reasoning_effort: "high",
            messages: [{ role: "user", content: "do the task" }],
            tools: [
              {
                type: "function",
                function: { name: "task", parameters: { type: "object", properties: {} } },
              },
            ],
          };
          for (const offset of [0, 2]) {
            const response = yield* h.invoke("/v1/chat/completions", body);
            expect(response.status).toBe(200);
            expect(response.text).toContain("recovered");
            expect(sentBody(h.calls[offset]!)).toMatchObject(body);
            expect(sentBody(h.calls[offset + 1]!)).toMatchObject({ ...body, tool_choice: "auto" });
          }
          expect(h.calls).toHaveLength(4);
          expect(body.tool_choice).toEqual(choice);
        }
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { retryEnabled: false, maxAttempts: 5, choice: "required", attempts: 1 },
    { retryEnabled: true, maxAttempts: 1, choice: "required", attempts: 1 },
    { retryEnabled: true, maxAttempts: 5, choice: "auto", attempts: 1 },
    { retryEnabled: true, maxAttempts: 5, choice: "none", attempts: 1 },
    { retryEnabled: true, maxAttempts: 5, choice: "required", attempts: 2 },
  ])("bounds unsupported tool-choice repair and respects retry policy: %j", (test) =>
    Effect.gen(function* () {
      const h = yield* harness({
        recovery: {
          retryEnabled: test.retryEnabled,
          retryNonTransientErrors: false,
          maxAttempts: test.maxAttempts,
        },
        respond: () =>
          Response.json(
            {
              error: {
                type: "invalid_request_error",
                message: "claude-opus-5-5 does not support forced tool_choice; use auto or none",
              },
            },
            { status: 400 },
          ),
      });
      const response = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
        tool_choice: test.choice,
      });
      expect(response.status).toBe(400);
      expect(response.text).toContain("unsupported_forced_tool_choice");
      expect(h.calls).toHaveLength(test.attempts);
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "repairs the proven forced-tool/thinking conflict once before delivery (stream: %s)",
    (stream) =>
      Effect.gen(function* () {
        let calls = 0;
        const h = yield* harness({
          driver: "omo",
          recovery: { retryEnabled: true, maxAttempts: 5 },
          respond: () => {
            calls++;
            if (calls % 2 === 1)
              return Response.json(
                {
                  error: {
                    type: "invalid_request_error",
                    message: "tool_choice 'specified' is incompatible with thinking enabled",
                  },
                },
                { status: 400 },
              );
            return stream
              ? new Response(
                  chatStreamFrame({ role: "assistant", content: "done" }) +
                    chatStreamFrame({}, "stop") +
                    "data: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                )
              : Response.json({
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "done" },
                      finish_reason: "stop",
                    },
                  ],
                });
          },
        });
        const body = {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "ping" }],
          tools: [
            {
              type: "function",
              function: { name: "todo", parameters: { type: "object", properties: {} } },
            },
          ],
          tool_choice: { type: "function", function: { name: "todo" } },
          reasoning_effort: "max",
          stream,
        };
        for (const offset of [0, 2]) {
          const response = yield* h.invoke("/v1/chat/completions", body);
          expect(response.status).toBe(200);
          expect(response.text).toContain("done");
          expect(sentBody(h.calls[offset]!)).toMatchObject({
            reasoning_effort: "max",
            tool_choice: body.tool_choice,
          });
          expect(sentBody(h.calls[offset + 1]!)).toMatchObject({
            reasoning_effort: "none",
            tool_choice: body.tool_choice,
            tools: body.tools,
            messages: body.messages,
          });
        }
        expect(h.calls).toHaveLength(4);
        expect(body.reasoning_effort).toBe("max");
      }).pipe(Effect.scoped),
  );

  it.effect.each(["pi", "omo"] as const)(
    "routes %s Anthropic SDK requests without a duplicate /v1 after regeneration and restart",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          protocol: "anthropic-messages",
          respond: () =>
            Response.json({
              id: "msg-local-test",
              type: "message",
              role: "assistant",
              model: "Vendor/Exact",
              content: [{ type: "text", text: "local gateway answer" }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 5, output_tokens: 2 },
            }),
        });
        const fs = yield* FileSystem.FileSystem;
        const file = String(h.config.agentDir) + "/models.json";
        const requests: Request[] = [];
        let materialized = h.materialized;
        const body = {
          model: "Vendor/Exact",
          max_tokens: 128,
          messages: [{ role: "user" as const, content: "hello" }],
        };
        for (const phase of ["generated", "regenerated", "restarted"]) {
          if (phase !== "generated") {
            const stale = record(JSON.parse(yield* fs.readFileString(file)));
            record(record(stale.providers).cox).baseUrl = "http://127.0.0.1:0/api/model-gateway/v1";
            yield* fs.writeFileString(file, JSON.stringify(stale));
            materialized =
              phase === "restarted"
                ? yield* h.restart()
                : yield* h.gateway.materialize(yield* h.settings.getSettings, materialized);
          }
          const generated = record(JSON.parse(yield* fs.readFileString(file)));
          const provider = record(record(generated.providers).cox);
          const key = materialized[instanceId]!.environment?.find(
            (entry) => entry.name === "COX_MODEL_SERVICE_KEY",
          )?.value;
          if (typeof key !== "string") throw new Error("Expected a local gateway key");
          const client = new Anthropic({
            baseURL: String(provider.baseUrl),
            apiKey: key,
            authToken: null,
            maxRetries: 0,
            fetch: (input, init) => {
              const request = new Request(input, init);
              requests.push(request);
              return h.fetch(request);
            },
          });
          expect(provider.baseUrl).toBe("http://127.0.0.1:0/api/model-gateway");
          expect(provider.api).toBe("anthropic-messages");
          expect(provider.apiKey).toBe("$COX_MODEL_SERVICE_KEY");
          for (const query of [undefined, { beta: "true" }]) {
            const response = yield* Effect.promise(() =>
              client.beta.messages.create(body, query ? { query } : undefined),
            );
            expect(response.content).toEqual([{ type: "text", text: "local gateway answer" }]);
            const request = requests.at(-1)!;
            expect(new URL(request.url).pathname).toBe("/api/model-gateway/v1/messages");
            if (query) expect(new URL(request.url).searchParams.get("beta")).toBe("true");
            expect(
              request.headers.get("x-api-key") ??
                request.headers.get("authorization")?.replace(/^Bearer /i, ""),
            ).toBe(key);
            expect(h.calls.at(-1)?.url).toBe("https://upstream.test/v1/messages");
            expect(sentBody(h.calls.at(-1)!)).toMatchObject(body);
          }
        }
        expect(requests).toHaveLength(6);
        expect(h.calls).toHaveLength(6);
        expect((yield* h.invoke("/v1/v1/messages", body)).status).toBe(404);
        expect(h.calls).toHaveLength(6);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { previous_response_id: "prior-response" },
    { conversation: "prior-conversation" },
    { background: true },
    { background: false },
  ])("uses only an allowed native Responses route for state-bearing input (%j)", (state) =>
    Effect.gen(function* () {
      const h = yield* harness({
        modelId: "claude-stateful",
        protocols: ["anthropic-messages", "openai-responses"],
        recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 3 },
        respond: () => Response.json({ status: "completed", output: [] }),
      });
      const result = yield* h.invoke("/v1/responses", {
        model: "claude-stateful",
        input: "next",
        ...state,
      });
      expect(result.status).toBe(200);
      expect(h.calls.map((call) => new URL(call.url).pathname)).toEqual(["/v1/responses"]);
      expect(sentBody(h.calls[0]!)).toMatchObject(state);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { protocols: ["anthropic-messages"], modelProtocols: ["anthropic-messages"] },
    {
      protocols: ["anthropic-messages", "openai-responses"],
      modelProtocols: ["anthropic-messages"],
    },
    {
      protocols: ["anthropic-messages", "openai-chat"],
      modelProtocols: ["anthropic-messages", "openai-responses"],
    },
  ] satisfies ReadonlyArray<{
    protocols: ModelServiceConfig["protocols"];
    modelProtocols: ModelServiceConfig["protocols"];
  }>)(
    "refuses a state-bearing Responses request outside its native protocol intersection (%j)",
    (configuration) =>
      Effect.gen(function* () {
        const h = yield* harness({ ...configuration, modelId: "claude-stateful" });
        const result = yield* h.invoke("/v1/responses", {
          model: "claude-stateful",
          input: "next",
          conversation: "private-prior-conversation",
        });
        expect(result.status).toBe(422);
        expect(result.text).toContain("native Responses");
        expect(result.text).not.toContain("private-prior-conversation");
        expect(h.calls).toHaveLength(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "counts Anthropic tokens on the allowed native route despite GPT family preference",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          modelId: "gpt-6.1-sol",
          protocols: ["openai-responses", "anthropic-messages"],
          respond: () => Response.json({ input_tokens: 23 }),
        });
        const result = yield* h.invoke("/v1/messages/count_tokens", {
          model: "gpt-6.1-sol",
          messages: [{ role: "user", content: "hello" }],
        });
        expect(result.status).toBe(200);
        expect(JSON.parse(result.text)).toEqual({ input_tokens: 23 });
        expect(h.calls.map((call) => new URL(call.url).pathname)).toEqual([
          "/v1/messages/count_tokens",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("does not bypass model protocol restrictions for Anthropic token counting", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocols: ["openai-responses", "anthropic-messages"],
        modelProtocols: ["openai-responses"],
      });
      const result = yield* h.invoke("/v1/messages/count_tokens", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(501);
      expect(result.text).toContain("native Anthropic");
      expect(h.calls).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect.each(
    (["pi", "omo"] as const).flatMap((driver) => [
      {
        driver,
        protocol: "openai-responses" as const,
        api: "openai-responses",
        suffix: "/v1",
        endpoint: "/responses",
        body: { input: "hello" },
        response: responsesAnswer,
      },
      {
        driver,
        protocol: "openai-chat" as const,
        api: "openai-completions",
        suffix: "/v1",
        endpoint: "/chat/completions",
        body: { messages: [{ role: "user", content: "hello" }] },
        response: {
          choices: [{ message: { role: "assistant", content: "answer" }, finish_reason: "stop" }],
        },
      },
      {
        driver,
        protocol: "anthropic-messages" as const,
        api: "anthropic-messages",
        suffix: "",
        endpoint: "/v1/messages",
        body: { messages: [{ role: "user", content: "hello" }], max_tokens: 128 },
        response: {
          type: "message",
          content: [{ type: "text", text: "answer" }],
          stop_reason: "end_turn",
        },
      },
      {
        driver,
        protocol: "gemini" as const,
        api: "google-generative-ai",
        suffix: "/v1beta",
        endpoint: "/models/Vendor%2FExact:generateContent",
        body: { contents: [{ role: "user", parts: [{ text: "hello" }] }] },
        response: { candidates: [{ content: { role: "model", parts: [{ text: "answer" }] } }] },
      },
    ]),
  )(
    "generates the native $driver endpoint and strict-field support for $protocol",
    ({ driver, protocol, api, suffix, endpoint, body, response }) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver, protocol, respond: () => Response.json(response) });
        const fs = yield* FileSystem.FileSystem;
        const file = String(h.config.agentDir) + "/models.json";
        let materialized = h.materialized;
        for (const phase of ["generated", "regenerated", "restarted"]) {
          if (phase === "regenerated")
            materialized = yield* h.gateway.materialize(
              yield* h.settings.getSettings,
              materialized,
            );
          if (phase === "restarted") materialized = yield* h.restart();
          const generated = JSON.parse(yield* fs.readFileString(file));
          const provider = generated.providers.cox;
          expect(provider.baseUrl).toBe("http://127.0.0.1:0/api/model-gateway" + suffix);
          expect(provider.api).toBe(api);
          expect(provider.apiKey).toBe("$COX_MODEL_SERVICE_KEY");
          expect(provider.models[0]).toMatchObject({
            id: "Vendor/Exact",
            name: "Exact",
            contextWindow: 64000,
            maxTokens: 4000,
          });
          if (protocol === "openai-responses") {
            expect(provider.compat).toEqual({ supportsStrictMode: true });
          } else {
            expect(Object.hasOwn(provider, "compat")).toBe(false);
          }
          const key = materialized[instanceId]!.environment?.find(
            (entry) => entry.name === "COX_MODEL_SERVICE_KEY",
          )?.value;
          if (typeof key !== "string") throw new Error("Expected a local gateway key");
          const result = yield* Effect.promise(() =>
            h.fetch(String(provider.baseUrl) + endpoint, {
              method: "POST",
              headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
              body: JSON.stringify({ model: "Vendor/Exact", ...body }),
            }),
          );
          expect(result.status).toBe(200);
          expect(h.calls.at(-1)?.url).toBe(
            "https://upstream.test/v1" +
              (protocol === "anthropic-messages" ? "/messages" : endpoint),
          );
        }
        expect(h.calls).toHaveLength(3);
        expect(record(h.instances[instanceId]!.config)).toEqual({ launchArgs: "", retained: true });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { retryEnabled: false, maxAttempts: 5, tool_choice: "required" },
    { retryEnabled: true, maxAttempts: 1, tool_choice: "required" },
    { retryEnabled: true, maxAttempts: 5, tool_choice: "auto" },
  ])(
    "does not bypass retry limits or change automatic tool choice for thinking conflicts: %j",
    (test) =>
      Effect.gen(function* () {
        const h = yield* harness({
          recovery: {
            retryEnabled: test.retryEnabled,
            retryNonTransientErrors: false,
            maxAttempts: test.maxAttempts,
          },
          respond: () =>
            Response.json(
              {
                error: {
                  type: "invalid_request_error",
                  message: "tool_choice 'specified' is incompatible with thinking enabled",
                },
              },
              { status: 400 },
            ),
        });
        const response = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
          reasoning_effort: "max",
          tool_choice: test.tool_choice,
        });
        expect(response.status).toBe(400);
        expect(h.calls).toHaveLength(1);
        expect(sentBody(h.calls[0]!)).toMatchObject({
          reasoning_effort: "max",
          tool_choice: test.tool_choice,
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    "tool_choice 'specified' is incompatible with thinking enabled",
    "claude-opus-5-5 does not support forced tool_choice; use auto or none",
  ])("does not replay a tool-choice conflict after streamed text was delivered: %s", (message) =>
    Effect.gen(function* () {
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const h = yield* harness({
        recovery: { retryEnabled: true },
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(output) {
                controller = output;
                output.enqueue(
                  new TextEncoder().encode(
                    chatStreamFrame({ role: "assistant", content: "already delivered" }),
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
          reasoning_effort: "max",
          tool_choice: "required",
          stream: true,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      controller!.enqueue(
        new TextEncoder().encode(
          sseFrame({
            error: {
              type: "invalid_request_error",
              message,
            },
          }),
        ),
      );
      controller!.close();
      const response = yield* Fiber.join(fiber);
      expect(response.text).toContain("already delivered");
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "omits opaque reasoning replay without changing visible history, tools or the effort",
    () =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          const h = yield* harness();
          const reasoning = [
            {
              type: "reasoning",
              summary: [],
              content: null,
              encrypted_content: "opaque-private-ciphertext",
            },
            {
              type: "reasoning",
              summary: [],
              content: [{ type: "reasoning_text", text: "visible reasoning" }],
            },
          ];
          const original = {
            model: "Vendor/Exact",
            reasoning: { effort: "max" },
            input: [
              ...reasoning,
              {
                type: "function_call",
                call_id: "call_diag",
                name: "read_file",
                arguments: '{"path":"file.txt"}',
              },
              { type: "function_call_output", call_id: "call_diag", output: "keep exact result" },
              { role: "user", content: "hi" },
            ],
            tools: [{ type: "function", name: "read_file", parameters: { type: "object" } }],
          };
          const snapshot = structuredClone(original);
          const answer = yield* h.invoke("/v1/responses", original);
          expect(answer.status).toBe(200);
          const outgoing = sentBody(h.calls[0]!);
          expect(outgoing.reasoning_effort).toBe("max");
          expect(outgoing.messages).toEqual([
            {
              role: "assistant",
              reasoning_content: "visible reasoning",
              tool_calls: [
                {
                  id: "call_diag",
                  type: "function",
                  function: { name: "read_file", arguments: '{"path":"file.txt"}' },
                },
              ],
            },
            { role: "tool", tool_call_id: "call_diag", content: "keep exact result" },
            { role: "user", content: "hi" },
          ]);
          expect(JSON.stringify(outgoing)).not.toContain("opaque-private-ciphertext");
          expect(JSON.stringify(outgoing)).not.toContain("[reasoning unavailable]");
          expect(original).toEqual(snapshot);
          expect(h.calls).toHaveLength(1);
          expect(messages).toContainEqual(
            expect.objectContaining({
              event: "request_compatibility",
              action: "omitted_unavailable_reasoning_replay",
              opaqueItemsOmitted: 1,
            }),
          );
          const logs = JSON.stringify(messages);
          for (const value of [
            "opaque-private-ciphertext",
            "visible reasoning",
            "keep exact result",
            "file.txt",
          ])
            expect(logs).not.toContain(value);
        }),
      ),
  );

  it.effect(
    "preserves opaque reasoning on native Responses without applying Chat replay cleanup",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          maxOutputTokens: null,
          respond: () => Response.json(responsesAnswer),
        });
        const original = {
          model: "Vendor/Exact",
          input: [
            { type: "reasoning", summary: [], encrypted_content: "opaque-private-ciphertext" },
            { role: "user", content: "hi" },
          ],
        };
        expect((yield* h.invoke("/v1/responses", original)).status).toBe(200);
        expect(sentBody(h.calls[0]!)).toEqual(original);
      }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "reports a completed zero-token Chat result without silent success or automatic replay (stream=%s)",
    (stream) =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          const h = yield* harness({
            recovery: {
              retryEnabled: true,
              retryNonTransientErrors: true,
              hedgeEnabled: true,
              maxAttempts: 10,
            },
            respond: () =>
              stream
                ? new Response(
                    chatStreamFrame({ role: "assistant", content: "" }) +
                      chatStreamFrame({}, "stop") +
                      sseFrame({
                        choices: [],
                        usage: {
                          prompt_tokens: 301284,
                          completion_tokens: 0,
                          total_tokens: 301284,
                        },
                      }) +
                      "data: [DONE]\n\n",
                    { headers: { "content-type": "text/event-stream" } },
                  )
                : Response.json({
                    choices: [
                      {
                        index: 0,
                        message: { role: "assistant", content: null },
                        finish_reason: "stop",
                      },
                    ],
                    usage: { prompt_tokens: 301284, completion_tokens: 0, total_tokens: 301284 },
                  }),
          });
          const result = yield* h.invoke("/v1/responses", {
            model: "Vendor/Exact",
            input: "private prompt",
            stream,
          });
          expect(result.status).toBe(stream ? 200 : 502);
          expect(result.text).toContain("cox_model_service_zero_token_stop");
          expect(result.text).toContain("reported zero output tokens");
          expect(result.text).not.toContain('"type":"response.completed"');
          expect(result.text).not.toContain('"type":"response.incomplete"');
          expect(result.headers["x-should-retry"]).toBe(stream ? undefined : "false");
          expect(h.calls).toHaveLength(1);
          if (stream)
            expect(messages).toContainEqual(
              expect.objectContaining({
                event: "stream_terminal",
                outcome: "zero_token_stop",
                zeroTokenStopDetected: true,
                errorEmitted: true,
                upstream: expect.objectContaining({
                  terminal: "completed",
                  doneMarker: true,
                  output: expect.objectContaining({
                    outputTokens: 0,
                    textCharacters: 0,
                    toolCallFragments: 0,
                  }),
                }),
              }),
            );
          else
            expect(messages).toContainEqual(
              expect.objectContaining({
                event: "response_output",
                output: expect.objectContaining({ zeroTokenStop: true, outputTokens: 0 }),
              }),
            );
          const logs = JSON.stringify(messages);
          for (const secret of ["private prompt", "private-upstream-key", "private-header"])
            expect(logs).not.toContain(secret);
        }),
      ),
  );

  it.effect(
    "reports a zero-token stop after streamed headers without sending a completed Responses terminal",
    () =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
          const created = yield* Deferred.make<void>();
          const h = yield* harness({
            recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 10 },
            respond: () =>
              new Response(
                new ReadableStream<Uint8Array>({
                  start(output) {
                    controller = output;
                    output.enqueue(new TextEncoder().encode(chatStreamFrame({}, "stop")));
                  },
                }),
                { headers: { "content-type": "text/event-stream" } },
              ),
          });
          const request = HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/api/model-gateway/v1/responses", {
              method: "POST",
              headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" },
              body: JSON.stringify({ model: "Vendor/Exact", input: "hi", stream: true }),
            }),
          );
          const response = yield* h.gateway.handle.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          );
          if (response.body._tag !== "Stream") throw new Error("Expected streaming response");
          let text = "";
          const reading = yield* response.body.stream.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) => {
              text += chunk;
              return text.includes("response.created")
                ? Deferred.succeed(created, undefined)
                : Effect.void;
            }),
            Effect.orDie,
            Effect.forkChild,
          );
          yield* Deferred.await(created);
          controller!.enqueue(
            new TextEncoder().encode(sseFrame({ choices: [], usage: { completion_tokens: 0 } })),
          );
          controller!.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller!.close();
          yield* Fiber.join(reading);
          expect(text).toContain("response.created");
          expect(text).toContain("cox_model_service_zero_token_stop");
          expect(text).not.toContain("event: response.completed");
          expect(h.calls).toHaveLength(1);
        }).pipe(
          Effect.scoped,
          Effect.tap(() =>
            Effect.sync(() => {
              expect(messages).toContainEqual(
                expect.objectContaining({ event: "stream_terminal", outcome: "zero_token_stop" }),
              );
            }),
          ),
        ),
      ),
  );

  it.effect.each([
    { name: "usage unknown", delta: {}, reason: "stop", usage: {} },
    {
      name: "generation known positive",
      delta: {},
      reason: "stop",
      usage: { completion_tokens: 3 },
    },
    {
      name: "reasoning only",
      delta: { reasoning_content: "thinking" },
      reason: "stop",
      usage: { completion_tokens: 0 },
    },
    { name: "length", delta: {}, reason: "length", usage: { completion_tokens: 0 } },
    { name: "filter", delta: {}, reason: "content_filter", usage: { completion_tokens: 0 } },
    {
      name: "tool-only",
      delta: {
        tool_calls: [
          {
            index: 0,
            id: "call_a",
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
        ],
      },
      reason: "tool_calls",
      usage: { completion_tokens: 0 },
    },
  ])("retains legitimate converted $name completion semantics", (scenario) =>
    Effect.gen(function* () {
      const h = yield* harness({
        respond: () =>
          new Response(
            chatStreamFrame(scenario.delta) +
              chatStreamFrame({}, scenario.reason) +
              sseFrame({ choices: [], usage: scenario.usage }) +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const result = yield* h.invoke("/v1/responses", {
        model: "Vendor/Exact",
        stream: true,
        input: "hi",
      });
      expect(result.text).not.toContain("cox_model_service_zero_token_stop");
      expect(result.text).toContain(
        ["length", "content_filter"].includes(scenario.reason)
          ? "event: response.incomplete"
          : "event: response.completed",
      );
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "preserves a native Chat refusal instead of classifying it as a zero-token stop (stream=%s)",
    (stream) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-chat",
          respond: () =>
            stream
              ? new Response(
                  chatStreamFrame({ refusal: "Cannot comply" }) +
                    chatStreamFrame({}, "stop") +
                    sseFrame({ choices: [], usage: { completion_tokens: 0 } }) +
                    "data: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                )
              : Response.json({
                  choices: [
                    { message: { content: null, refusal: "Cannot comply" }, finish_reason: "stop" },
                  ],
                  usage: { completion_tokens: 0 },
                }),
        });
        const result = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
          stream,
        });
        expect(result.status).toBe(200);
        expect(result.text).toContain("Cannot comply");
        expect(result.text).not.toContain("cox_model_service_zero_token_stop");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "does not replay a native Chat zero-token stop (stream=%s)",
    (stream) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-chat",
          recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 10 },
          respond: () =>
            stream
              ? new Response(
                  chatStreamFrame({}, "stop") +
                    sseFrame({ choices: [], usage: { completion_tokens: 0 } }) +
                    "data: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                )
              : Response.json({
                  choices: [{ message: { content: null }, finish_reason: "stop" }],
                  usage: { completion_tokens: 0 },
                }),
        });
        const result = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
          stream,
        });
        expect(result.status).toBe(stream ? 200 : 502);
        expect(result.text).toContain("cox_model_service_zero_token_stop");
        if (stream) expect(result.text).not.toContain("data: [DONE]");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["", "data: [DONE]", 'data: {"choices":\n\n'])(
    "keeps incomplete zero-output streams distinct from a complete zero-token stop (%j)",
    (tail) =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          const h = yield* harness({
            respond: () =>
              new Response(
                chatStreamFrame({}, "stop") +
                  sseFrame({ choices: [], usage: { completion_tokens: 0 } }) +
                  tail,
                { headers: { "content-type": "text/event-stream" } },
              ),
          });
          const result = yield* h.invoke("/v1/responses", {
            model: "Vendor/Exact",
            input: "hi",
            stream: true,
          });
          expect(result.text).not.toContain("cox_model_service_zero_token_stop");
          expect(result.text).not.toContain("event: response.completed");
          expect(result.text).toMatch(/incomplete|invalid JSON|terminal event/);
          expect(h.calls).toHaveLength(1);
          expect(messages).not.toContainEqual(
            expect.objectContaining({ zeroTokenStopDetected: true }),
          );
        }),
      ),
  );

  it.effect.each([
    {
      name: "text",
      delta: { content: "safe answer" },
      reason: "stop",
      status: "completed",
      items: 1,
    },
    {
      name: "reasoning only",
      delta: { reasoning_content: "safe reasoning" },
      reason: "stop",
      status: "completed",
      items: 1,
    },
    { name: "empty stop", delta: {}, reason: "stop", status: "completed", items: 0 },
    { name: "empty tool finish", delta: {}, reason: "tool_calls", status: "completed", items: 0 },
    {
      name: "text length",
      delta: { content: "partial" },
      reason: "length",
      status: "incomplete",
      items: 1,
    },
    {
      name: "reasoning filtered",
      delta: { reasoning_content: "partial" },
      reason: "content_filter",
      status: "incomplete",
      items: 1,
    },
    { name: "empty length", delta: {}, reason: "length", status: "incomplete", items: 0 },
  ])("strictly completes converted $name after DONE with usage-only tail", (scenario) =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        const h = yield* harness({
          respond: () =>
            new Response(
              chatStreamFrame(scenario.delta) +
                chatStreamFrame({}, scenario.reason) +
                sseFrame({
                  choices: [],
                  usage: {
                    prompt_tokens: 11,
                    completion_tokens: 5,
                    total_tokens: 16,
                    prompt_tokens_details: { cached_tokens: 7 },
                    completion_tokens_details: { reasoning_tokens: 3 },
                  },
                }) +
                "data: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "test",
          stream: true,
        });
        expect(result.status).toBe(200);
        expect(result.text.match(/event: response\.(?:completed|incomplete)/g)).toHaveLength(1);
        const events = result.text
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice(6)));
        const terminal = events.find((event) => event.type === `response.${scenario.status}`);
        expect(terminal.response.status).toBe(scenario.status);
        expect(terminal.response.output).toHaveLength(scenario.items);
        expect(terminal.response.usage).toMatchObject({
          input_tokens: 11,
          output_tokens: 5,
          total_tokens: 16,
          input_tokens_details: { cached_tokens: 7 },
          output_tokens_details: { reasoning_tokens: 3 },
        });
        expect(result.text).not.toContain("cox_model_service_incomplete_stream");
        expect(h.calls).toHaveLength(1);
        expect(messages).toContainEqual(
          expect.objectContaining({ event: "terminal", reason: "response_ready" }),
        );
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            selectedResponse: true,
            upstreamEof: true,
            outcome: scenario.status,
            convertedFinalized: true,
            bridgeFinishAttempted: true,
            bridge: expect.objectContaining({ terminal: scenario.status, terminalEvents: 1 }),
            bridgeState: {
              doneReceived: true,
              doneAccepted: true,
              terminal: true,
              finalized: true,
              failed: false,
            },
            upstream: expect.objectContaining({ doneMarker: true, tailLength: 0 }),
            downstream: expect.objectContaining({ terminal: scenario.status, terminalEvents: 1 }),
            downstreamEnded: true,
            errorEmitted: false,
            downstreamExit: "exhausted",
            delivery: "network_receipt_unconfirmed",
          }),
        );
      }),
    ),
  );

  it.effect.each([
    { tail: "", reason: "missing_terminal_event" },
    { tail: "data: [DONE]", reason: "incomplete_sse_frame" },
    { tail: "data: [DONE]\r\n", reason: "incomplete_sse_frame" },
    { tail: 'data: {"choices":', reason: "incomplete_sse_frame" },
  ])("diagnoses post-output EOF without replay ($reason, $tail)", (scenario) =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        const h = yield* harness({
          recovery: { retryEnabled: true, hedgeEnabled: true, maxAttempts: 10 },
          respond: () =>
            new Response(
              chatStreamFrame({ content: "private-response-body" }) +
                chatStreamFrame({}, "stop") +
                scenario.tail,
              {
                headers: {
                  "content-type": "text/event-stream",
                  "x-request-id": "req_safe_fixture",
                },
              },
            ),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "private-prompt",
          stream: true,
        });
        expect(result.status).toBe(200);
        expect(result.text).toContain("private-response-body");
        expect(result.text).toContain("cox_model_service_incomplete_stream");
        expect(result.text).not.toContain("response.completed");
        expect(h.calls).toHaveLength(1);
        expect(messages).toContainEqual(
          expect.objectContaining({ event: "terminal", reason: "response_ready" }),
        );
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            selectedResponse: true,
            upstreamEof: true,
            outcome: scenario.reason,
            failureStage: "upstream",
            upstreamRequestId: "req_safe_fixture",
            errorEmitted: true,
            upstream: expect.objectContaining({
              doneMarker: false,
              tailLength: scenario.tail.length,
            }),
            bridge: expect.objectContaining({ terminal: "none" }),
            downstreamEnded: false,
          }),
        );
        expect(JSON.stringify(messages)).not.toMatch(
          /private-response-body|private-prompt|private-upstream-key|private-header/,
        );
      }),
    ),
  );

  it.effect("diagnoses bridge refusal independently from upstream completion metadata", () =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const instanceId = ProviderInstanceId.make("usage-bridge-error");
        const h = yield* harness({
          instanceId,
          recovery: { retryEnabled: true, hedgeEnabled: true, maxAttempts: 10 },
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  controller = output;
                  output.enqueue(new TextEncoder().encode(chatStreamFrame({ content: "initial" })));
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const result = yield* Effect.gen(function* () {
          const response = yield* h.gateway.handle.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/api/model-gateway/v1/responses", {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${h.token}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    model: "Vendor/Exact",
                    stream: true,
                    input: "test",
                    tools: [{ type: "function", name: "Read", parameters: { type: "object" } }],
                  }),
                }),
              ),
            ),
          );
          controller!.enqueue(
            new TextEncoder().encode(
              chatStreamFrame(
                { function_call: { name: "Read", arguments: '{"secret-path":"fixture"}' } },
                "function_call",
              ) + "data: [DONE]\n\n",
            ),
          );
          controller!.close();
          return {
            text: yield* Effect.promise(() => HttpServerResponse.toWeb(response).text()),
          };
        }).pipe(Effect.scoped);
        expect(result.text).toContain("response.output_item.added");
        expect(result.text).not.toContain("event: response.completed");
        expect(result.text).toContain("cox_model_service_incomplete_stream");
        expect(h.calls).toHaveLength(1);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            outcome: "bridge_error",
            failureStage: "bridge",
            upstream: expect.objectContaining({ doneMarker: true }),
            bridgeFrames: 2,
            bridge: expect.objectContaining({ terminal: "none" }),
            bridgeState: {
              doneReceived: false,
              doneAccepted: false,
              terminal: false,
              finalized: false,
              failed: true,
            },
            errorEmitted: true,
          }),
        );
        expect(JSON.stringify(messages)).not.toMatch(/secret-path|call_fixture/);
        expect(yield* usageAttempts(instanceId)).toMatchObject([
          { success: false, failure: "gatewayError" },
        ]);
      }),
    ),
  );

  it.effect("reports upstream transport failure after usable output without replay", () =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const instanceId = ProviderInstanceId.make("usage-upstream-error");
        const h = yield* harness({
          instanceId,
          driver: "pi",
          recovery: { retryEnabled: true, hedgeEnabled: true, maxAttempts: 10 },
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  controller = output;
                  output.enqueue(new TextEncoder().encode(chatStreamFrame({ content: "first" })));
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [], stream: true })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        controller!.error(new Error("private-transport-error"));
        const result = yield* Fiber.join(fiber);
        expect(result.text).toContain("first");
        expect(result.text).toContain("cox_model_service_stream_interrupted");
        expect(result.text).toContain("Connection lost");
        expect(result.text).not.toContain("private-transport-error");
        expect(yield* usageAttempts(instanceId)).toMatchObject([
          { success: false, failure: "upstreamError" },
        ]);
        expect(h.calls).toHaveLength(1);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            upstreamEof: false,
            failureStage: "upstream",
            outcome: "upstream_transport_error",
            errorEmitted: true,
            downstreamEnded: false,
          }),
        );
      }),
    ),
  );

  it.effect.each([
    { tail: 'data: {"choices":\n\n', reason: "invalid_json" },
    { tail: "data: [DONE]\n\n", reason: "missing_terminal_event" },
    {
      tail:
        chatStreamFrame(
          {
            tool_calls: [
              {
                index: 0,
                id: "call_a",
                function: { name: "read", arguments: '{"private-argument":' },
              },
            ],
          },
          "tool_calls",
        ) + "data: [DONE]\n\n",
      reason: "invalid_stream_event",
    },
    {
      tail: chatStreamFrame({}, "stop") + "data: [DONE]\n\ndata: [DONE]\n\n",
      reason: "duplicate_terminal_event",
    },
    {
      tail: chatStreamFrame({}, "stop") + "data: [DONE]\n\n" + chatStreamFrame({ content: "late" }),
      reason: "event_after_terminal",
    },
  ])("diagnoses malformed post-output streams without replay ($reason)", (scenario) =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const h = yield* harness({
          driver: "pi",
          recovery: { retryEnabled: true, hedgeEnabled: true, maxAttempts: 10 },
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  controller = output;
                  output.enqueue(new TextEncoder().encode(chatStreamFrame({ content: "initial" })));
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [], stream: true })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        controller!.enqueue(new TextEncoder().encode(scenario.tail));
        controller!.close();
        const result = yield* Fiber.join(fiber);
        expect(result.text).toContain("initial");
        expect(result.text).toContain("cox_model_service_incomplete_stream");
        expect(result.text).not.toContain("private-argument");
        expect(result.text).not.toContain("data: [DONE]");
        expect(h.calls).toHaveLength(1);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            outcome: scenario.reason,
            failureStage: "upstream",
            errorEmitted: true,
            downstreamEnded: false,
          }),
        );
      }),
    ),
  );

  it.effect.each([
    { scenario: "empty identity", attempts: 2 },
    { scenario: "invalid arguments", attempts: 2 },
    { scenario: "empty call id", attempts: 2 },
    { scenario: "valid", attempts: 1 },
    { scenario: "already streaming", attempts: 1 },
    { scenario: "linked response", attempts: 1 },
    { scenario: "no tools", attempts: 1 },
    { scenario: "twice invalid", attempts: 2 },
    { scenario: "retry disabled", attempts: 1 },
    { scenario: "server tools", attempts: 1 },
    { scenario: "stored response", attempts: 1 },
    { scenario: "other model", attempts: 1 },
  ])("isolates malformed Kimi tool batches before delivery: $scenario", ({ scenario, attempts }) =>
    Effect.gen(function* () {
      const model = scenario === "other model" ? "Vendor/Exact" : "kimi-k3.1-pro";
      let count = 0;
      const h = yield* harness({
        protocol: "openai-responses",
        modelId: model,
        recovery: { retryEnabled: scenario !== "retry disabled", maxAttempts: 5 },
        respond: () => {
          const retry = ++count > 1;
          const valid = scenario === "valid" || (retry && scenario !== "twice invalid");
          const item = {
            type: "function_call",
            name: valid || ["invalid arguments", "empty call id"].includes(scenario) ? "read" : "",
            call_id: valid || scenario === "invalid arguments" ? "call_read" : "",
            arguments: !valid && scenario === "invalid arguments" ? "{" : "{}",
          };
          const text =
            scenario === "already streaming" ? "a".repeat(256 * 1024) : valid ? "ok" : "discard";
          const message = { type: "message", content: [{ type: "output_text", text }] };
          const chunks = [
            sseFrame({
              type: "response.output_text.delta",
              output_index: 0,
              content_index: 0,
              delta: text,
            }),
            sseFrame({ type: "response.output_item.done", output_index: 0, item: message }),
            sseFrame({ type: "response.output_item.added", output_index: 1, item }),
            sseFrame({ type: "response.output_item.done", output_index: 1, item }),
            sseFrame({
              type: "response.completed",
              response: { status: "completed", output: [message, item] },
            }),
          ];
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
      const result = yield* h.invoke("/v1/responses", {
        model,
        stream: true,
        store: scenario === "stored response",
        ...(scenario === "linked response" ? { previous_response_id: "resp_fixture" } : {}),
        input: "test",
        tools: [
          ...(scenario === "no tools" ? [] : [{ type: "function", name: "read" }]),
          ...(scenario === "server tools" ? [{ type: "web_search" }] : []),
        ],
      });
      expect(h.calls).toHaveLength(attempts);
      if (scenario === "valid") {
        expect(result.text).toContain("response.completed");
        return;
      }
      if (attempts === 1) {
        expect(result.text).toContain("cox_model_service_incomplete_stream");
        return;
      }
      expect(h.calls.map(sentBody)[1]).toMatchObject({ parallel_tool_calls: false });
      expect(result.text).not.toContain("discard");
      if (scenario === "twice invalid") {
        expect(result.status).toBe(502);
        expect(result.text).toContain("invalid_response_tool_call");
        expect(result.text).toContain("output[1]: invalid name");
      } else {
        expect(result.status).toBe(200);
        expect(result.text).toContain("response.completed");
        expect(result.text).not.toContain("event: error");
      }
    }),
  );

  it.effect.each(["valid", "invalid", "truncated"])(
    "forwards only complete Responses frames across a split terminal event (%s)",
    (scenario) =>
      Effect.gen(function* () {
        const item = { type: "function_call", name: "read", call_id: "a", arguments: "{}" };
        const initial =
          sseFrame({ type: "response.output_item.added", output_index: 0, item }) +
          sseFrame({ type: "response.output_item.done", output_index: 0, item });
        const output = scenario === "invalid" ? [{ ...item, arguments: "{" }] : [item];
        const terminal = `event: response.completed\r\ndata: ${JSON.stringify({
          type: "response.completed",
          response: { status: "completed", output, id: "响应" },
        })}\r\n\r\n`;
        const encoder = new TextEncoder();
        const bytes = encoder.encode(terminal);
        const split = encoder.encode(terminal.slice(0, terminal.indexOf("响应"))).length + 1;
        const h = yield* harness({
          protocol: "openai-responses",
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(encoder.encode(initial));
                  controller.enqueue(bytes.subarray(0, split));
                  if (scenario !== "truncated") controller.enqueue(bytes.subarray(split));
                  controller.close();
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "test",
          stream: true,
        });
        expect(result.status).toBe(200);
        if (scenario === "valid") {
          expect(result.text).toBe(initial + terminal);
        } else {
          const prefix = initial + "event: error\ndata: ";
          expect(result.text.startsWith(prefix)).toBe(true);
          expect(JSON.parse(result.text.slice(prefix.length))).toMatchObject({
            type: "error",
            code: "cox_model_service_incomplete_stream",
          });
        }
      }),
  );

  it.effect(
    "does not turn native Responses incomplete into a gateway rejection or a successful completion",
    () =>
      withGatewayDiagnostics((messages) =>
        Effect.gen(function* () {
          const instanceId = ProviderInstanceId.make("usage-incomplete");
          const h = yield* harness({
            instanceId,
            protocol: "openai-responses",
            recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 10 },
            respond: () =>
              new Response(
                sseFrame({
                  type: "response.incomplete",
                  response: {
                    status: "incomplete",
                    output: [],
                    incomplete_details: { reason: "max_output_tokens" },
                  },
                }),
                { headers: { "content-type": "text/event-stream" } },
              ),
          });
          const result = yield* h.invoke("/v1/responses", {
            model: "Vendor/Exact",
            input: "test",
            stream: true,
          });
          expect(result.status).toBe(200);
          expect(result.text).toContain("response.incomplete");
          expect(result.text).not.toContain("response.completed");
          expect(yield* usageAttempts(instanceId)).toMatchObject([
            { success: false, failure: "outputLimit" },
          ]);
          expect(h.calls).toHaveLength(1);
          expect(messages).toContainEqual(
            expect.objectContaining({
              event: "stream_terminal",
              outcome: "incomplete",
              downstreamEnded: true,
              errorEmitted: false,
            }),
          );
        }),
      ),
  );

  it.effect.each([
    "cancel",
    "disable",
    "consumer_stop",
    "stop_after_completed",
    "stop_after_incomplete",
    "stop_after_limit",
    "consumer_interrupt",
    "consumer_failure",
  ] as const)("keeps $0 distinct from protocol EOF and never replays output", (action) =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        let cancelled = false;
        const instanceId = ProviderInstanceId.make(`usage-${action.replaceAll("_", "-")}`);
        const finishReason =
          action === "stop_after_completed"
            ? "stop"
            : action === "stop_after_incomplete"
              ? "content_filter"
              : action === "stop_after_limit"
                ? "length"
                : null;
        const terminal = finishReason ? chatStreamFrame({}, finishReason) + "data: [DONE]\n\n" : "";
        const h = yield* harness({
          instanceId,
          driver: "pi",
          recovery: { retryEnabled: true, hedgeEnabled: true, maxAttempts: 10 },
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  output.enqueue(
                    new TextEncoder().encode(
                      chatStreamFrame({ content: "initial output" }) + terminal,
                    ),
                  );
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const session = ProviderSessionId.make("integrity-stop-session");
        yield* h.gateway.lifecycle.begin(
          session,
          recoveryInput("integrity-stop"),
          () => Effect.void,
        );
        yield* h.gateway.lifecycle.observe(session, recoveryTurn("integrity-stop"));
        yield* Effect.gen(function* () {
          const request = HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/api/model-gateway/v1/chat/completions", {
              method: "POST",
              headers: {
                authorization: `Bearer ${h.token}.${session}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ model: "Vendor/Exact", messages: [], stream: true }),
            }),
          );
          const response = yield* h.gateway.handle.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          );
          if (response.body._tag !== "Stream") throw new Error("Expected stream");
          if (action === "consumer_failure") {
            const failed = yield* response.body.stream.pipe(
              Stream.runForEach(() => Effect.fail("private-consumer-failure")),
              Effect.exit,
            );
            expect(failed._tag).toBe("Failure");
          } else if (action === "consumer_stop" || terminal) {
            const first = yield* response.body.stream.pipe(
              Stream.take(1),
              Stream.runCollect,
              Effect.orDie,
            );
            expect(new TextDecoder().decode(first[0])).toContain("initial output");
          } else {
            const reading = yield* response.body.stream.pipe(
              Stream.decodeText(),
              Stream.mkString,
              Effect.orDie,
              Effect.forkChild,
            );
            yield* TestClock.adjust("1 second");
            if (action === "consumer_interrupt") yield* Fiber.interrupt(reading);
            else {
              if (action === "cancel") yield* h.gateway.lifecycle.cancel(session);
              else {
                const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
                yield* h.settings.updateSettings({
                  modelServices: { [serviceId]: { ...current, enabled: false } },
                });
              }
              yield* TestClock.adjust("1 second");
              const text = yield* Fiber.join(reading);
              expect(text).toContain(
                action === "cancel"
                  ? "cox_model_service_request_cancelled"
                  : "cox_model_service_unavailable",
              );
              expect(text).not.toContain("data: [DONE]");
            }
          }
        }).pipe(Effect.scoped);
        expect(cancelled).toBe(true);
        expect(h.calls).toHaveLength(1);
        const failures = {
          cancel: "cancelled",
          disable: "gatewayError",
          consumer_stop: "interrupted",
          stop_after_completed: "interruptedAfterCompletion",
          stop_after_incomplete: "incomplete",
          stop_after_limit: "outputLimit",
          consumer_interrupt: "interrupted",
          consumer_failure: "interrupted",
        };
        expect(yield* usageAttempts(instanceId)).toMatchObject([
          { success: false, failure: failures[action] },
        ]);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            upstreamEof: false,
            downstreamEnded: false,
            outcome:
              action === "cancel"
                ? "request_cancelled"
                : action === "disable"
                  ? "service_disabled"
                  : action === "consumer_interrupt"
                    ? "downstream_interrupted"
                    : action === "consumer_failure"
                      ? "downstream_failed"
                      : "downstream_stopped",
            delivery: "network_receipt_unconfirmed",
          }),
        );
      }),
    ),
  );

  it.effect.each(["\n", "\r\n"])("converts byte-split Chat terminal frames with %j", (newline) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make(`usage-complete-${newline.length}`);
      const text = (
        chatStreamFrame({ content: "你好" }) +
        chatStreamFrame({}, "stop") +
        sseFrame({
          choices: [],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }) +
        "data: [DONE]\n\n"
      ).replaceAll("\n", newline);
      const h = yield* harness({
        instanceId,
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(output) {
                for (const byte of new TextEncoder().encode(text))
                  output.enqueue(Uint8Array.of(byte));
                output.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const result = yield* h.invoke("/v1/responses", {
        model: "Vendor/Exact",
        input: "test",
        stream: true,
      });
      expect(result.text).toContain("你好");
      expect(result.text.match(/event: response.completed/g)).toHaveLength(1);
      const attempts = yield* usageAttempts(instanceId);
      expect(attempts).toMatchObject([{ success: true }]);
      expect(attempts[0]).not.toHaveProperty("failure");
      expect(result.text).not.toContain("cox_model_service_incomplete_stream");
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("reports incomplete pre-output SSE without interpreting EOF as completion", () =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        const h = yield* harness({
          respond: () =>
            new Response('data: {"private-key":', {
              headers: { "content-type": "text/event-stream" },
            }),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "test",
          stream: true,
        });
        expect(result.status).toBe(502);
        expect(result.text).toContain("upstream_incomplete_stream");
        expect(result.text).not.toContain("private-key");
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "stream_terminal",
            selectedResponse: false,
            upstreamEof: true,
            failureStage: "upstream",
            outcome: "incomplete_sse_frame",
            upstream: expect.objectContaining({ dataFrames: 0, tailLength: 21 }),
          }),
        );
        expect(messages).not.toContainEqual(
          expect.objectContaining({ event: "terminal", reason: "response_ready" }),
        );
      }),
    ),
  );

  it.effect.each(["codex", "pi", "claudeAgent"])(
    "omits Responses ciphertext on every first attempt across new requests and gateway restarts for %s",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          protocol: "openai-responses",
          encryptedReasoningReplay: "omit",
          respond: () => Response.json(responsesAnswer),
        });
        const original = structuredClone(encryptedReasoningInput);
        for (let request = 0; request < 3; request++) {
          if (request === 2) yield* h.restart();
          expect((yield* h.invoke("/v1/responses", encryptedReasoningInput)).status).toBe(200);
        }
        expect(h.calls).toHaveLength(3);
        for (const request of h.calls)
          expect(sentBody(request)).toEqual({
            ...encryptedReasoningInput,
            max_output_tokens: 4000,
            input: [
              encryptedReasoningInput.input[0],
              {
                type: "reasoning",
                id: "rs_summary",
                summary: [{ type: "summary_text", text: "keep this summary" }],
              },
              ...encryptedReasoningInput.input.slice(3),
            ],
          });
        expect(encryptedReasoningInput).toEqual(original);
        expect(
          (yield* h.settings.getSettings).modelServices[serviceId]?.encryptedReasoningReplay,
        ).toBe("omit");
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { service: "omit", model: "preserve", omitted: false },
    { service: "preserve", model: "omit", omitted: true },
    { service: "omit", model: undefined, omitted: true },
    { service: undefined, model: undefined, omitted: false },
  ] as const)("applies model replay overrides only to the configured model (%j)", (policy) =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "openai-responses",
        encryptedReasoningReplay: policy.service,
        modelReplay: policy.model,
        respond: () => Response.json(responsesAnswer),
      });
      yield* h.invoke("/v1/responses", encryptedReasoningInput);
      const first = JSON.stringify(sentBody(h.calls[0]!));
      expect(first.includes('"encrypted_content"')).toBe(!policy.omitted);
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: {
          [serviceId]: {
            ...current,
            models: current.models.map((model) => ({
              ...model,
              encryptedReasoningReplay: "preserve",
            })),
          },
        },
      });
      yield* h.invoke("/v1/responses", encryptedReasoningInput);
      expect(sentBody(h.calls[1]!)).toEqual({
        ...encryptedReasoningInput,
        max_output_tokens: 4000,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("does not apply a model override to another model bound to the same service", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "openai-responses",
        modelReplay: "omit",
        respond: () => Response.json(responsesAnswer),
      });
      yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: { ...h.instances[instanceId]!, modelService: { serviceId, modelIds: [] } },
      });
      yield* h.invoke("/v1/responses", { ...encryptedReasoningInput, model: "hidden" });
      expect(sentBody(h.calls[0]!)).toEqual({ ...encryptedReasoningInput, model: "hidden" });
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["preserve", "omit"] as const)(
    "handles Claude thinking signatures after the real Anthropic-to-Responses bridge with replay=%s",
    (policy) =>
      Effect.gen(function* () {
        const signatureBytes = Buffer.alloc(73);
        signatureBytes[0] = 128;
        const signature = signatureBytes.toString("base64url");
        const body = {
          model: "Vendor/Exact",
          max_tokens: 100,
          messages: [
            { role: "user", content: "visible prompt" },
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "thinking with signature", signature },
                { type: "text", text: "visible answer" },
                { type: "tool_use", id: "call_keep", name: "Read", input: { path: "file.txt" } },
              ],
            },
            {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: "call_keep", content: "visible result" },
              ],
            },
          ],
          tools: [{ name: "Read", input_schema: { type: "object", properties: {} } }],
        };
        const original = structuredClone(body);
        const h = yield* harness({
          driver: "claudeAgent",
          protocol: "openai-responses",
          encryptedReasoningReplay: policy,
          respond: () =>
            Response.json({
              ...responsesAnswer,
              id: "resp_fixture",
              object: "response",
              model: "Vendor/Exact",
            }),
        });
        for (let request = 0; request < 2; request++) {
          if (request) yield* h.restart();
          const response = yield* h.invoke("/v1/messages", body);
          expect(response.status).toBe(200);
          expect(response.text).toContain("recovered safely");
        }
        expect(h.calls).toHaveLength(2);
        for (const request of h.calls) {
          const wire = sentBody(request);
          const text = JSON.stringify(wire);
          expect(text.includes('"encrypted_content"')).toBe(policy === "preserve");
          if (policy === "preserve") expect(text).toContain(signature);
          else expect(text).not.toContain(signature);
          for (const retained of ["visible prompt", "visible answer", "visible result"])
            expect(text).toContain(retained);
          expect(wire.input).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                type: "function_call",
                call_id: "call_keep",
                name: "Read",
                arguments: '{"path":"file.txt"}',
              }),
              expect.objectContaining({
                type: "function_call_output",
                call_id: "call_keep",
                output: "visible result",
              }),
            ]),
          );
        }
        expect(body).toEqual(original);
      }).pipe(Effect.scoped),
  );

  it.effect("does not rewrite other protocols when the replay policy is omit", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "pi",
        protocol: "openai-chat",
        maxOutputTokens: null,
        encryptedReasoningReplay: "omit",
      });
      const body = {
        ...encryptedReasoningInput,
        messages: [
          {
            role: "assistant",
            content: "visible",
            reasoning_content: "keep other protocol reasoning",
          },
        ],
      };
      expect((yield* h.invoke("/v1/chat/completions", body)).status).toBe(200);
      expect(sentBody(h.calls[0]!)).toEqual(body);
    }).pipe(Effect.scoped),
  );

  it.effect("stops after one repair for the observed embedded error even with forced retries", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "openai-responses",
        maxOutputTokens: null,
        recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
        respond: () =>
          Response.json(
            {
              error: {
                code: "-4003",
                type: "invalid_request_error",
                message:
                  "code: invalid_encrypted_content; message: The encrypted content could not be verified. Reason: Encrypted content could not be decrypted or parsed.",
              },
            },
            { status: 400 },
          ),
      });
      const response = yield* h.invoke("/v1/responses", encryptedReasoningInput);
      expect(h.calls).toHaveLength(2);
      expect(sentBody(h.calls[0]!)).toEqual(encryptedReasoningInput);
      expect(JSON.stringify(sentBody(h.calls[1]!))).not.toContain('"encrypted_content"');
      expect(JSON.parse(response.text).error).toMatchObject({
        code: "invalid_encrypted_content",
        attempts: 2,
        terminationReason: "non_retryable_error",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("cancels old encrypted hedges and sends only one repaired body", () =>
    Effect.gen(function* () {
      let responses = 0;
      const instanceId = ProviderInstanceId.make("usage-repaired-hedge");
      const h = yield* harness({
        instanceId,
        driver: "pi",
        protocol: "openai-responses",
        headersDelayMs: (attempt) => (attempt === 2 ? 10000 : 150),
        maxOutputTokens: null,
        recovery: {
          retryEnabled: true,
          retryNonTransientErrors: true,
          hedgeEnabled: true,
          hedgeDelayMs: 100,
          maxConcurrent: 2,
          maxAttempts: 100,
        },
        respond: () =>
          ++responses === 1
            ? Response.json(
                {
                  error: {
                    code: "-4003",
                    type: "invalid_request_error",
                    message:
                      "code: invalid_encrypted_content; message: The encrypted content could not be verified. Reason: Encrypted content could not be decrypted or parsed.",
                  },
                },
                { status: 400 },
              )
            : Response.json(responsesAnswer),
      });
      const fiber = yield* h
        .invoke("/v1/responses", encryptedReasoningInput)
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(fiber)).status).toBe(200);
      expect(h.calls).toHaveLength(3);
      expect(sentBody(h.calls[0]!)).toEqual(encryptedReasoningInput);
      expect(sentBody(h.calls[1]!)).toEqual(encryptedReasoningInput);
      expect(JSON.stringify(sentBody(h.calls[2]!))).not.toContain('"encrypted_content"');
      expect(responses).toBe(2);
      const attempts = yield* usageAttempts(instanceId);
      expect(attempts).toHaveLength(3);
      expect(attempts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ attempt: 1, success: false, failure: "upstreamError" }),
          expect.objectContaining({ attempt: 2, success: false, failure: "cancelled" }),
          expect.objectContaining({ attempt: 3, success: true }),
        ]),
      );
      expect(JSON.stringify(attempts)).not.toContain("opaque-private-ciphertext");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "records safe compatibility and failure diagnostics without treating HTTP 200 as a completed user turn",
    () => {
      const messages: Record<string, unknown>[] = [];
      const logger = Logger.make(({ message }) => {
        if (Array.isArray(message))
          for (const entry of message)
            if (entry !== null && typeof entry === "object") messages.push(record(entry));
      });
      return Effect.gen(function* () {
        const upstreamRequestId = "4171489b-838f-4e4c-9366-18cf20dadc55";
        const h = yield* harness({
          protocol: "openai-responses",
          encryptedReasoningReplay: "omit",
          recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
          respond: () =>
            Response.json(
              {
                error: {
                  code: "-4003",
                  type: "invalid_request_error",
                  message:
                    "code: invalid_encrypted_content; message: The encrypted content could not be verified. Reason: Encrypted content could not be decrypted or parsed.",
                },
              },
              { status: 400, headers: { "x-request-id": upstreamRequestId } },
            ),
        });
        yield* h.invoke("/v1/responses", encryptedReasoningInput);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "request_compatibility",
            action: "removed_encrypted_reasoning",
            reason: "configured_omit",
            attempt: 1,
          }),
        );
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "attempt_failed",
            code: "invalid_encrypted_content",
            upstreamRequestId,
          }),
        );
        const text = JSON.stringify(messages);
        for (const secret of [
          "opaque-private-ciphertext",
          "second-private-ciphertext",
          "keep this prompt",
          "private-upstream-key",
          "private-header",
          "rs_private",
        ])
          expect(text).not.toContain(secret);
        expect(messages).not.toContainEqual(
          expect.objectContaining({ event: "terminal", reason: "response_ready" }),
        );
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );

  it.effect(
    "retains bounded failure handling if an omit-configured request is still rejected",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          encryptedReasoningReplay: "omit",
          recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
          respond: () =>
            Response.json(
              {
                error: {
                  code: "-4003",
                  type: "invalid_request_error",
                  message:
                    "code: invalid_encrypted_content; message: The encrypted content could not be verified. Reason: Encrypted content could not be decrypted or parsed.",
                },
              },
              { status: 400 },
            ),
        });
        const response = yield* h.invoke("/v1/responses", encryptedReasoningInput);
        expect(response.status).toBe(400);
        expect(h.calls).toHaveLength(1);
        expect(JSON.parse(response.text).error).toMatchObject({
          code: "invalid_encrypted_content",
          attempts: 1,
          terminationReason: "non_retryable_error",
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    "http",
    "wrapped-http",
    "encoded-error",
    "json",
    "wrapped-json",
    "sse-flat",
    "sse-failed",
    "embedded-http",
    "embedded-json",
    "embedded-sse",
  ] as const)(
    "repairs encrypted Responses reasoning only after an explicit pre-output rejection (%s)",
    (format) =>
      Effect.gen(function* () {
        let calls = 0;
        const stream = format.startsWith("sse") || format === "embedded-sse";
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-responses",
          recovery: { retryEnabled: true, retryNonTransientErrors: false, maxAttempts: 100 },
          respond: () => {
            if (++calls === 1) {
              if (format.startsWith("embedded")) {
                const error = {
                  code: "-4003",
                  type: "invalid_request_error",
                  message:
                    "code: invalid_encrypted_content; message: The encrypted content could not be verified. Reason: Encrypted content could not be decrypted or parsed.",
                };
                return format === "embedded-sse"
                  ? new Response(`data: ${JSON.stringify({ type: "error", error })}\n\n`, {
                      headers: { "content-type": "text/event-stream" },
                    })
                  : Response.json({ error }, { status: format === "embedded-http" ? 400 : 200 });
              }
              if (format === "http")
                return Response.json({ error: invalidEncryptedError }, { status: 400 });
              if (format === "wrapped-http")
                return Response.json(
                  { message: JSON.stringify({ error: invalidEncryptedError }) },
                  { status: 400 },
                );
              if (format === "encoded-error")
                return Response.json(
                  { error: { message: JSON.stringify({ error: invalidEncryptedError }) } },
                  { status: 400 },
                );
              if (format === "json") return Response.json({ error: invalidEncryptedError });
              if (format === "wrapped-json")
                return Response.json({ message: JSON.stringify({ error: invalidEncryptedError }) });
              const event =
                format === "sse-flat"
                  ? { ...invalidEncryptedError, type: "error" }
                  : { type: "response.failed", response: { error: invalidEncryptedError } };
              return new Response(`data: ${JSON.stringify(event)}\n\n`, {
                headers: { "content-type": "text/event-stream" },
              });
            }
            return stream
              ? new Response(sseFrame({ type: "response.completed", response: responsesAnswer }), {
                  headers: { "content-type": "text/event-stream" },
                })
              : Response.json(responsesAnswer);
          },
        });
        const result = yield* h.invoke("/v1/responses", { ...encryptedReasoningInput, stream });
        expect(result.status).toBe(200);
        expect(result.text).toContain("recovered safely");
        expect(result.text).not.toContain("opaque-private-ciphertext");
        expect(result.text).not.toContain("invalid_encrypted_content");
        expect(h.calls).toHaveLength(2);
        expect(sentBody(h.calls[0]!)).toEqual({
          ...encryptedReasoningInput,
          max_output_tokens: 4000,
          stream,
        });
        expect(sentBody(h.calls[1]!)).toEqual({
          ...encryptedReasoningInput,
          max_output_tokens: 4000,
          stream,
          input: [
            encryptedReasoningInput.input[0],
            {
              type: "reasoning",
              id: "rs_summary",
              summary: [{ type: "summary_text", text: "keep this summary" }],
            },
            ...encryptedReasoningInput.input.slice(3),
          ],
        });
        expect(encryptedReasoningInput.input[1]).toHaveProperty(
          "encrypted_content",
          "opaque-private-ciphertext",
        );
      }).pipe(Effect.scoped),
  );

  it.effect("limits encrypted-history cleanup to the failed request rather than future turns", () =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        driver: "pi",
        protocol: "openai-responses",
        maxOutputTokens: null,
        recovery: { retryEnabled: true },
        respond: () =>
          ++calls === 1
            ? Response.json({ error: invalidEncryptedError }, { status: 400 })
            : Response.json(responsesAnswer),
      });
      expect((yield* h.invoke("/v1/responses", encryptedReasoningInput)).status).toBe(200);
      expect((yield* h.invoke("/v1/responses", encryptedReasoningInput)).status).toBe(200);
      expect(h.calls).toHaveLength(3);
      expect(sentBody(h.calls[0]!)).toEqual(encryptedReasoningInput);
      expect(sentBody(h.calls[1]!)).not.toEqual(encryptedReasoningInput);
      expect(sentBody(h.calls[2]!)).toEqual(encryptedReasoningInput);
    }).pipe(Effect.scoped),
  );

  it.effect("does not sanitize other upstream protocols on an encrypted-content error", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "pi",
        protocol: "openai-chat",
        maxOutputTokens: null,
        recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
        respond: () => Response.json({ error: invalidEncryptedError }, { status: 400 }),
      });
      const body = { ...encryptedReasoningInput, messages: [] };
      expect((yield* h.invoke("/v1/chat/completions", body)).status).toBe(400);
      expect(h.calls).toHaveLength(1);
      expect(sentBody(h.calls[0]!)).toEqual(body);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "bounds encrypted-content recovery to one repaired attempt and preserves safe upstream diagnostics",
    () =>
      Effect.gen(function* () {
        const id = "4171489b-838f-4e4c-9366-18cf20dadc55";
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-responses",
          recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
          respond: () =>
            Response.json(
              { message: JSON.stringify({ error: invalidEncryptedError }) },
              { status: 400, headers: { "x-request-id": id } },
            ),
        });
        const result = yield* h.invoke("/v1/responses", encryptedReasoningInput);
        expect(h.calls).toHaveLength(2);
        expect(result.status).toBe(400);
        expect(result.headers["x-should-retry"]).toBe("false");
        expect(JSON.parse(result.text)).toMatchObject({
          error: {
            code: "invalid_encrypted_content",
            requestId: id,
            attempts: 2,
            terminationReason: "non_retryable_error",
            lastAttemptFailure: { code: "invalid_encrypted_content", requestId: id },
          },
        });
        expect(result.text).toContain("could not be verified, decrypted or parsed");
        for (const privateText of [
          "private-upstream-key",
          "private-header",
          "opaque-private-ciphertext",
          "rs_private",
        ])
          expect(result.text).not.toContain(privateText);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { retryEnabled: false, maxAttempts: 100, extra: {} },
    { retryEnabled: true, maxAttempts: 1, extra: {} },
    { retryEnabled: true, maxAttempts: 100, extra: { previous_response_id: "resp_stateful" } },
    { retryEnabled: true, maxAttempts: 100, extra: { conversation: "conv_stateful" } },
    { retryEnabled: true, maxAttempts: 100, extra: { background: true } },
    { retryEnabled: true, maxAttempts: 100, extra: { tools: [{ type: "web_search" }] } },
    {
      retryEnabled: true,
      maxAttempts: 100,
      extra: { input: [{ role: "user", content: "no ciphertext" }] },
    },
  ])(
    "does not replay encrypted errors when the request cannot safely be repaired (%j)",
    (scenario) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-responses",
          maxOutputTokens: null,
          recovery: {
            retryEnabled: scenario.retryEnabled,
            maxAttempts: scenario.maxAttempts,
            retryNonTransientErrors: true,
            retryToolRequests: false,
          },
          respond: () => Response.json({ error: invalidEncryptedError }, { status: 400 }),
        });
        const body = { ...encryptedReasoningInput, ...scenario.extra };
        const result = yield* h.invoke("/v1/responses", body);
        expect(result.status).toBe(400);
        expect(h.calls).toHaveLength(1);
        expect(sentBody(h.calls[0]!)).toEqual(body);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["success", "transient", "different-400"] as const)(
    "keeps original encrypted history unless the exact error is returned (%s)",
    (kind) =>
      Effect.gen(function* () {
        let calls = 0;
        const h = yield* harness({
          driver: "pi",
          protocol: "openai-responses",
          maxOutputTokens: null,
          recovery: { retryEnabled: true, retryNonTransientErrors: false },
          respond: () =>
            ++calls === 1 && kind !== "success"
              ? Response.json(
                  {
                    error:
                      kind === "transient"
                        ? { code: "server_error" }
                        : {
                            code: "invalid_request_error",
                            message: "invalid_encrypted_content appeared in user input",
                          },
                  },
                  { status: kind === "transient" ? 503 : 400 },
                )
              : Response.json(responsesAnswer),
        });
        const fiber = yield* h
          .invoke("/v1/responses", encryptedReasoningInput)
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const result = yield* Fiber.join(fiber);
        expect(result.status).toBe(kind === "different-400" ? 400 : 200);
        expect(h.calls).toHaveLength(kind === "transient" ? 2 : 1);
        for (const request of h.calls) expect(sentBody(request)).toEqual(encryptedReasoningInput);
      }).pipe(Effect.scoped),
  );

  it.effect("does not sanitize or replay encrypted-content stream errors after output starts", () =>
    Effect.gen(function* () {
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const h = yield* harness({
        driver: "pi",
        protocol: "openai-responses",
        maxOutputTokens: null,
        recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 100 },
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(output) {
                controller = output;
                output.enqueue(
                  new TextEncoder().encode(
                    'data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"already delivered"}\n\n',
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/responses", { ...encryptedReasoningInput, stream: true })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      controller!.enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({ ...invalidEncryptedError, type: "error" })}\n\n`,
        ),
      );
      controller!.close();
      const result = yield* Fiber.join(fiber);
      expect(result.text).toContain("already delivered");
      expect(h.calls).toHaveLength(1);
      expect(sentBody(h.calls[0]!)).toEqual({ ...encryptedReasoningInput, stream: true });
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { nextTurn: false, stream: false },
    { nextTurn: true, stream: false },
    { nextTurn: false, stream: true },
    { nextTurn: true, stream: true },
  ])(
    "keeps sibling background requests alive across parent completion and the next turn (%j)",
    ({ nextTurn, stream }) =>
      Effect.gen(function* () {
        const firstReady = yield* Deferred.make<void>();
        const ready = yield* Deferred.make<void>();
        const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
        const cancelled: number[] = [];
        const h = yield* harness({
          driver: "claudeAgent",
          protocol: "openai-responses",
          respond: () => {
            const id = controllers.length;
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controllers.push(controller);
                  if (controllers.length === 1) Deferred.doneUnsafe(firstReady, Effect.void);
                  if (controllers.length === 2) Deferred.doneUnsafe(ready, Effect.void);
                },
                cancel() {
                  cancelled.push(id);
                },
              }),
              { headers: { "content-type": stream ? "text/event-stream" : "application/json" } },
            );
          },
        });
        const session = ProviderSessionId.make("background-session");
        yield* h.gateway.lifecycle.begin(session, recoveryInput("a"), () => Effect.void);
        yield* h.gateway.lifecycle.observe(session, recoveryTurn("a"));
        const headers = { authorization: `Bearer ${h.token}.${session}` };
        const invoke = (content: string) =>
          h.invoke(
            "/v1/messages",
            {
              model: "Vendor/Exact",
              stream,
              max_tokens: 100,
              messages: [{ role: "user", content }],
            },
            headers,
          );
        const first = yield* invoke("first child").pipe(Effect.forkChild);
        yield* Deferred.await(firstReady);
        const second = yield* invoke("second child").pipe(Effect.forkChild);
        yield* Deferred.await(ready);
        yield* h.gateway.lifecycle.observe(session, recoveryTerminal("a"));
        if (nextTurn) {
          yield* h.gateway.lifecycle.begin(session, recoveryInput("b"), () => Effect.void);
          yield* h.gateway.lifecycle.observe(session, recoveryTurn("b"));
          yield* h.gateway.lifecycle.observe(session, recoveryTerminal("a"));
        }
        yield* TestClock.adjust("1 second");
        expect(cancelled).toEqual([]);
        const finish = (id: number) => {
          const response = {
            id: `response-${id}`,
            object: "response",
            status: "completed",
            model: "Vendor/Exact",
            output: [
              {
                id: `message-${id}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: `child ${id} succeeded`, annotations: [] }],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          };
          const item = response.output[0]!;
          const text = stream
            ? [
                {
                  type: "response.created",
                  response: { id: response.id, model: response.model, created_at: 1 },
                },
                {
                  type: "response.output_item.added",
                  output_index: 0,
                  item: { ...item, content: [] },
                },
                {
                  type: "response.content_part.added",
                  item_id: item.id,
                  output_index: 0,
                  content_index: 0,
                  part: { type: "output_text", text: "" },
                },
                {
                  type: "response.output_text.delta",
                  item_id: item.id,
                  output_index: 0,
                  content_index: 0,
                  delta: item.content[0]!.text,
                },
                {
                  type: "response.output_text.done",
                  item_id: item.id,
                  output_index: 0,
                  content_index: 0,
                  text: item.content[0]!.text,
                },
                {
                  type: "response.content_part.done",
                  item_id: item.id,
                  output_index: 0,
                  content_index: 0,
                  part: item.content[0],
                },
                { type: "response.output_item.done", output_index: 0, item },
                { type: "response.completed", response },
              ]
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .join("")
            : JSON.stringify(response);
          controllers[id]!.enqueue(new TextEncoder().encode(text));
          controllers[id]!.close();
        };
        finish(0);
        expect(yield* Fiber.join(first)).toMatchObject({
          status: 200,
          text: expect.stringContaining("child 0 succeeded"),
        });
        yield* h.gateway.lifecycle.observe(session, {
          ...recoveryTerminal("a"),
          providerTurnId: ProviderTurnId.make("completed-child-turn"),
        });
        yield* TestClock.adjust("1 second");
        expect(cancelled).toEqual([]);
        finish(1);
        expect(yield* Fiber.join(second)).toMatchObject({
          status: 200,
          text: expect.stringContaining("child 1 succeeded"),
        });
        expect(h.calls).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect("cancels one child request without cancelling another child sharing the session", () =>
    Effect.gen(function* () {
      const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
      const cancelled: number[] = [];
      const h = yield* harness({
        respond: () => {
          const id = controllers.length;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controllers.push(controller);
              },
              cancel() {
                cancelled.push(id);
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
      const session = ProviderSessionId.make("child-stop-session");
      yield* h.gateway.lifecycle.begin(session, recoveryInput("a"), () => Effect.void);
      yield* h.gateway.lifecycle.observe(session, recoveryTurn("a"));
      const headers = { authorization: `Bearer ${h.token}.${session}` };
      const invoke = (id: number) =>
        h.invoke(
          "/v1/chat/completions",
          {
            model: "Vendor/Exact",
            stream: true,
            messages: [{ role: "user", content: `child ${id}` }],
          },
          headers,
        );
      const first = yield* invoke(0).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      const second = yield* invoke(1).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* h.gateway.lifecycle.observe(session, recoveryTerminal("a"));
      yield* Fiber.interrupt(first);
      yield* TestClock.adjust("1 second");
      expect(cancelled).toEqual([0]);
      controllers[1]!.enqueue(
        new TextEncoder().encode(
          chatStreamFrame({ content: "sibling survived" }, "stop") + "data: [DONE]\n\n",
        ),
      );
      controllers[1]!.close();
      const response = yield* Fiber.join(second);
      expect(response.status).toBe(200);
      expect(response.text).toContain("sibling survived");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    {
      protocol: "openai-chat",
      path: "/v1/chat/completions",
      chunk: { choices: [{ delta: { content: "before stop" } }] },
    },
    {
      protocol: "openai-responses",
      path: "/v1/responses",
      chunk: {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        delta: "before stop",
      },
    },
    {
      protocol: "anthropic-messages",
      path: "/v1/messages",
      chunk: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "before stop" },
      },
    },
    {
      protocol: "gemini",
      path: "/v1beta/models/Vendor%2FExact:streamGenerateContent",
      chunk: { candidates: [{ content: { parts: [{ text: "before stop" }] } }] },
    },
  ] as const)(
    "reports cancellation after output as a protocol error instead of an empty response (%j)",
    (scenario) =>
      Effect.gen(function* () {
        let cancelled = false;
        const h = yield* harness({
          protocol: scenario.protocol,
          respond: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  if (scenario.protocol === "anthropic-messages")
                    controller.enqueue(
                      new TextEncoder().encode(
                        sseFrame({
                          type: "message_start",
                          message: { type: "message", role: "assistant", content: [] },
                        }) +
                          sseFrame({
                            type: "content_block_start",
                            index: 0,
                            content_block: { type: "text", text: "" },
                          }),
                      ),
                    );
                  controller.enqueue(
                    new TextEncoder().encode(`data: ${JSON.stringify(scenario.chunk)}\n\n`),
                  );
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const session = ProviderSessionId.make("stream-stop-session");
        yield* h.gateway.lifecycle.begin(session, recoveryInput("a"), () => Effect.void);
        yield* h.gateway.lifecycle.observe(session, recoveryTurn("a"));
        yield* Effect.gen(function* () {
          const request = HttpServerRequest.fromWeb(
            new Request(`http://127.0.0.1/api/model-gateway${scenario.path}`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${h.token}.${session}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ model: "Vendor/Exact", stream: true }),
            }),
          );
          const response = yield* h.gateway.handle.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          );
          expect(response.status).toBe(200);
          if (response.body._tag !== "Stream") throw new Error("Expected streaming response");
          const reading = yield* response.body.stream.pipe(
            Stream.decodeText(),
            Stream.mkString,
            Effect.orDie,
            Effect.forkChild,
          );
          yield* TestClock.adjust("1 second");
          yield* h.gateway.lifecycle.observe(session, recoveryTerminal("a"));
          yield* h.gateway.lifecycle.cancel(session);
          yield* TestClock.adjust("1 second");
          const text = yield* Fiber.join(reading);
          expect(text).toContain("before stop");
          expect(text).toContain("The model service request was cancelled.");
          expect(text).toContain(
            scenario.protocol === "gemini"
              ? '"status":"CANCELLED"'
              : "cox_model_service_request_cancelled",
          );
        }).pipe(Effect.scoped);
        expect(cancelled).toBe(true);
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["cancel", "close"] as const)(
    "explicitly cancels old and new background requests with a non-retryable error (%s)",
    (action) =>
      Effect.gen(function* () {
        const cancelled: number[] = [];
        let calls = 0;
        const h = yield* harness({
          recovery: { retryEnabled: true, hedgeEnabled: true },
          respond: () => {
            const id = ++calls;
            return new Response(
              new ReadableStream({
                cancel() {
                  cancelled.push(id);
                },
              }),
              {
                headers: { "content-type": "text/event-stream" },
              },
            );
          },
        });
        const session = ProviderSessionId.make("cancel-session");
        const headers = { authorization: `Bearer ${h.token}.${session}` };
        yield* h.gateway.lifecycle.begin(session, recoveryInput("a"), () => Effect.void);
        yield* h.gateway.lifecycle.observe(session, recoveryTurn("a"));
        const first = yield* h
          .invoke(
            "/v1/chat/completions",
            { model: "Vendor/Exact", stream: true, messages: ["old"] },
            headers,
          )
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* h.gateway.lifecycle.observe(session, recoveryTerminal("a"));
        yield* h.gateway.lifecycle.begin(session, recoveryInput("b"), () => Effect.void);
        const second = yield* h
          .invoke(
            "/v1/chat/completions",
            { model: "Vendor/Exact", stream: true, messages: ["new"] },
            headers,
          )
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* h.gateway.lifecycle[action](session);
        yield* TestClock.adjust("1 second");
        for (const fiber of [first, second]) {
          const response = yield* Fiber.join(fiber);
          expect(response.status).toBe(499);
          expect(response.headers["x-should-retry"]).toBe("false");
          expect(JSON.parse(response.text)).toMatchObject({
            error: { type: "request_cancelled", code: "cox_model_service_request_cancelled" },
          });
        }
        expect(cancelled.toSorted()).toEqual([1, 2]);
        expect(h.calls).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect.each(
    [400, 401, 403, 404, 422, 501].flatMap((status) =>
      [false, true].map((enabled) => ({ status, enabled })),
    ),
  )("configures retries for non-transient upstream errors (%j)", ({ status, enabled }) =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        recovery: { retryEnabled: true, retryNonTransientErrors: enabled },
        respond: () =>
          ++calls === 1
            ? Response.json({ error: { code: "invalid_request_error" } }, { status })
            : Response.json({ choices: [{ message: { content: "recovered" } }] }),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(enabled ? 200 : status);
      expect(h.calls).toHaveLength(enabled ? 2 : 1);
      if (enabled) expect(result.text).toContain("recovered");
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "respects explicit retryToolRequests overrides for upstream-tool HTTP 400 retries (%s)",
    (retryToolRequests) =>
      Effect.gen(function* () {
        let calls = 0;
        const h = yield* harness({
          protocol: "openai-responses",
          recovery: { retryEnabled: true, retryNonTransientErrors: true, retryToolRequests },
          respond: () =>
            ++calls === 1
              ? Response.json({ error: { code: "invalid_request_error" } }, { status: 400 })
              : Response.json({
                  status: "completed",
                  output: [{ type: "message", content: [{ type: "output_text", text: "found" }] }],
                }),
        });
        const fiber = yield* h
          .invoke("/v1/responses", {
            model: "Vendor/Exact",
            input: "search",
            tools: [{ type: "web_search" }],
          })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        expect((yield* Fiber.join(fiber)).status).toBe(retryToolRequests ? 200 : 400);
        expect(h.calls).toHaveLength(retryToolRequests ? 2 : 1);
      }).pipe(Effect.scoped),
  );

  it.effect("retries upstream tool requests by default after transient failures", () =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        protocol: "openai-responses",
        recovery: { retryEnabled: true, maxAttempts: 5 },
        respond: () =>
          ++calls === 1
            ? Response.json({ error: { code: "server_error" } }, { status: 503 })
            : Response.json({
                status: "completed",
                output: [{ type: "message", content: [{ type: "output_text", text: "found" }] }],
              }),
      });
      const fiber = yield* h
        .invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "search",
          tools: [{ type: "web_search" }],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text).toContain("found");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("retries upstream non-transient errors by default without upstream tools", () =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        recovery: { retryEnabled: true, maxAttempts: 5 },
        respond: () =>
          ++calls === 1
            ? Response.json({ error: { code: "invalid_request_error" } }, { status: 400 })
            : Response.json({ choices: [{ message: { content: "recovered" } }] }),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text).toContain("recovered");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("does not replay non-transient stream errors after output starts", () =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const h = yield* harness({
        recovery: { retryEnabled: true, retryNonTransientErrors: true },
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(output) {
                controller = output;
                output.enqueue(
                  encoder.encode(
                    'data: {"choices":[{"delta":{"content":"already delivered"}}]}\n\n',
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
          stream: true,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      controller!.enqueue(
        encoder.encode('data: {"error":{"status":400,"code":"invalid_request_error"}}\n\n'),
      );
      controller!.close();
      const result = yield* Fiber.join(fiber);
      expect(result.text).toContain("already delivered");
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])("makes quota 429 retries configurable (%s)", (retryOn429) =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        recovery: { retryEnabled: true, retryOn429 },
        respond: () =>
          ++calls === 1
            ? Response.json(
                { error: { code: "insufficient_quota" } },
                { status: 429, headers: { "retry-after": "3600" } },
              )
            : Response.json({ choices: [{ message: { content: "quota recovered" } }] }),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(retryOn429 ? 200 : 429);
      expect(h.calls).toHaveLength(retryOn429 ? 2 : 1);
      if (retryOn429) expect(result.text).toContain("quota recovered");
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "recognizes quota 429 errors inside successful HTTP responses (stream=%s)",
    (stream) =>
      Effect.gen(function* () {
        let calls = 0;
        const h = yield* harness({
          recovery: { retryEnabled: true, retryOn429: true },
          respond: () => {
            calls++;
            if (!stream)
              return Response.json(
                calls === 1
                  ? { error: { status: 429, code: "insufficient_quota" } }
                  : { choices: [{ message: { content: "quota recovered" } }] },
              );
            return new Response(
              calls === 1
                ? 'data: {"error":{"status":429,"code":"insufficient_quota"}}\n\n'
                : chatStreamFrame({ content: "quota recovered" }, "stop") + "data: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [], stream })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const result = yield* Fiber.join(fiber);
        expect(result.status).toBe(200);
        expect(result.text).toContain("quota recovered");
        expect(result.text).not.toContain("insufficient_quota");
        expect(h.calls).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { retryToolRequests: false, retryOn429: false, status: 503, attempts: 1 },
    { retryToolRequests: true, retryOn429: false, status: 503, attempts: 2 },
    { retryToolRequests: true, retryOn429: false, status: 429, attempts: 1 },
    { retryToolRequests: false, retryOn429: true, status: 429, attempts: 1 },
    { retryToolRequests: true, retryOn429: true, status: 429, attempts: 2 },
    { retryToolRequests: true, retryOn429: true, status: 401, attempts: 1 },
  ])("configures recovery for upstream web search requests (%j)", (scenario) =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        protocol: "openai-responses",
        recovery: {
          retryEnabled: true,
          retryNonTransientErrors: false,
          retryOn429: scenario.retryOn429,
          retryToolRequests: scenario.retryToolRequests,
        },
        respond: () =>
          ++calls === 1
            ? Response.json(
                {
                  error: {
                    code: scenario.status === 429 ? "insufficient_quota" : "upstream_error",
                  },
                },
                { status: scenario.status },
              )
            : Response.json({
                status: "completed",
                output: [{ type: "message", content: [{ type: "output_text", text: "found" }] }],
              }),
      });
      const fiber = yield* h
        .invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "search",
          tools: [{ type: "web_search" }],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(scenario.attempts === 2 ? 200 : scenario.status);
      expect(h.calls).toHaveLength(scenario.attempts);
      if (scenario.attempts === 2) expect(result.text).toContain("found");
    }).pipe(Effect.scoped),
  );

  it.effect("retries failed web search streams without forwarding failed tool events", () =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        protocol: "openai-responses",
        recovery: { retryEnabled: true, retryToolRequests: true },
        respond: () =>
          new Response(
            ++calls === 1
              ? 'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"web_search_call","id":"failed-search"}}\n\ndata: {"type":"response.failed","response":{"error":{"code":"server_error"}}}\n\n'
              : sseFrame({
                  type: "response.completed",
                  response: {
                    status: "completed",
                    output: [
                      {
                        type: "message",
                        role: "assistant",
                        content: [{ type: "output_text", text: "found" }],
                      },
                    ],
                  },
                }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/responses", {
          model: "Vendor/Exact",
          stream: true,
          input: "search",
          tools: [{ type: "web_search" }],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text).toContain("found");
      expect(result.text).not.toContain("failed-search");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps tool requests sequential and cancels stalled requests at the budget", () =>
    Effect.gen(function* () {
      let cancelled = false;
      const h = yield* harness({
        protocol: "openai-responses",
        recovery: {
          retryEnabled: true,
          retryToolRequests: true,
          hedgeEnabled: true,
          hedgeDelayMs: 100,
          budgetMs: 2000,
        },
        respond: () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled = true;
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/responses", {
          model: "Vendor/Exact",
          stream: true,
          input: "search",
          tools: [{ type: "web_search" }],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      expect(h.calls).toHaveLength(1);
      yield* TestClock.adjust("2 seconds");
      expect((yield* Fiber.join(fiber)).status).toBe(504);
      expect(h.calls).toHaveLength(1);
      expect(cancelled).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect.each(
    [
      { background: true },
      { previous_response_id: "prior-response" },
      { conversation: "prior-conversation" },
    ].flatMap((state) => [400, 429].map((status) => ({ state, status }))),
  )(
    "preserves stateful request limits when retry overrides are enabled (%j)",
    ({ state, status }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          recovery: {
            retryEnabled: true,
            retryOn429: true,
            retryNonTransientErrors: true,
            retryToolRequests: true,
          },
          respond: () => Response.json({ error: { code: "invalid_request_error" } }, { status }),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "search",
          tools: [{ type: "web_search" }],
          ...state,
        });
        expect(result.status).toBe(status);
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([400, 429, 503])(
    "gives repeated requests independent recovery budgets for HTTP %s",
    (status) =>
      Effect.gen(function* () {
        const test = yield* harness({
          recovery: {
            retryEnabled: true,
            retryNonTransientErrors: true,
            retryOn429: true,
            maxAttempts: 2,
          },
          respond: () =>
            Response.json(
              { error: { code: status === 429 ? "insufficient_quota" : "invalid_request_error" } },
              { status },
            ),
        });
        const session = ProviderSessionId.make("tracked-session");
        yield* test.gateway.lifecycle.begin(session, recoveryInput("tracked"), () => Effect.void);
        const body = { model: "Vendor/Exact", messages: [] };
        const headers = { authorization: `Bearer ${test.token}.${session}` };
        for (const attempts of [2, 4]) {
          const fiber = yield* test
            .invoke("/v1/chat/completions", body, headers)
            .pipe(Effect.forkChild);
          yield* TestClock.adjust("2 seconds");
          const response = yield* Fiber.join(fiber);
          expect(response.status).toBe(status);
          expect(JSON.parse(response.text)).toMatchObject({
            error: { attempts: 2, terminationReason: "recovery_attempts_exhausted" },
          });
          expect(test.calls).toHaveLength(attempts);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "recovers an identical Pi request after twenty failures with a fresh request ID",
    () => {
      const messages: Record<string, unknown>[] = [];
      const logger = Logger.make(({ message }) => {
        if (Array.isArray(message))
          for (const entry of message)
            if (typeof entry === "object" && entry !== null) messages.push(record(entry));
      });
      return Effect.gen(function* () {
        let calls = 0;
        const test = yield* harness({
          driver: "pi",
          protocol: "openai-responses",
          recovery: {
            retryEnabled: true,
            retryNonTransientErrors: true,
            retryOn429: true,
            retryToolRequests: true,
            maxAttempts: 20,
            maxConcurrent: 5,
          },
          respond: () =>
            ++calls <= 23
              ? Response.json({ error: { code: "invalid_request_error" } }, { status: 400 })
              : Response.json({
                  status: "completed",
                  output: [
                    {
                      type: "message",
                      content: [{ type: "output_text", text: "recovered identical payload" }],
                    },
                  ],
                }),
        });
        const session = ProviderSessionId.make("pi-retry-session");
        const input = recoveryInput("pi-retry");
        yield* test.gateway.lifecycle.begin(
          session,
          {
            ...input,
            providerThread: { ...input.providerThread, driver: ProviderDriverKind.make("pi") },
          },
          () => Effect.void,
        );
        const body = {
          model: "Vendor/Exact",
          input: "same synthetic request",
          tools: [{ type: "web_search" }],
        };
        const headers = { authorization: `Bearer ${test.token}.${session}` };
        const first = yield* test.invoke("/v1/responses", body, headers).pipe(Effect.forkChild);
        yield* TestClock.adjust("2 minutes");
        const failure = yield* Fiber.join(first);
        expect(failure.status).toBe(400);
        expect(JSON.parse(failure.text)).toMatchObject({
          error: { attempts: 20, terminationReason: "recovery_attempts_exhausted" },
        });
        expect(test.calls).toHaveLength(20);
        const second = yield* test.invoke("/v1/responses", body, headers).pipe(Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        expect(yield* Fiber.join(second)).toMatchObject({
          status: 200,
          text: expect.stringContaining("recovered identical payload"),
        });
        expect(test.calls).toHaveLength(24);
        const policies = messages.filter((message) => message.event === "policy");
        expect(policies).toHaveLength(2);
        const requestIds = policies.map((message) => message.requestId);
        expect(new Set(requestIds).size).toBe(2);
        for (const requestId of requestIds) {
          expect(requestId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
          const attempts = messages.filter(
            (message) => message.event === "attempt_started" && message.requestId === requestId,
          );
          expect(attempts[0]?.attempt).toBe(1);
          expect(policies.find((message) => message.requestId === requestId)?.runId).toBe(
            input.runId,
          );
        }
        expect(JSON.stringify(messages)).not.toContain("cached_failure");
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );

  it.effect.each([400, 422])(
    "does not cache non-retryable HTTP %s failures between requests",
    (status) =>
      Effect.gen(function* () {
        const test = yield* harness({
          recovery: { retryEnabled: true, retryNonTransientErrors: false },
          respond: () => Response.json({ error: { code: "invalid_request_error" } }, { status }),
        });
        const session = ProviderSessionId.make("invalid-session");
        yield* test.gateway.lifecycle.begin(session, recoveryInput("invalid"), () => Effect.void);
        const body = { model: "Vendor/Exact", messages: [] };
        const headers = { authorization: `Bearer ${test.token}.${session}` };
        for (const attempts of [1, 2]) {
          expect((yield* test.invoke("/v1/chat/completions", body, headers)).status).toBe(status);
          expect(test.calls).toHaveLength(attempts);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "renews recovery budgets across native reconnects and preserves each failure cause",
    () =>
      Effect.gen(function* () {
        const test = yield* harness({
          recovery: {
            retryEnabled: true,
            hedgeEnabled: true,
            hedgeDelayMs: 100,
            budgetMs: 1000,
            responseHeadersTimeoutMs: 300,
          },
          headersDelayMs: 10000,
        });
        const session = ProviderSessionId.make("budget-session");
        yield* test.gateway.lifecycle.begin(session, recoveryInput("budget"), () => Effect.void);
        const body = { model: "Vendor/Exact", messages: [] };
        const headers = { authorization: `Bearer ${test.token}.${session}` };
        const fiber = yield* test
          .invoke("/v1/chat/completions", body, headers)
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const first = yield* Fiber.join(fiber);
        expect(first.status).toBe(504);
        expect(JSON.parse(first.text)).toMatchObject({
          error: {
            code: "recovery_budget_exhausted",
            source: "gateway",
            budgetMs: 1000,
            lastAttemptFailure: {
              code: "upstream_response_headers_timeout",
              timeoutMs: 300,
              source: "gateway",
            },
          },
        });
        const count = test.calls.length;
        const second = yield* test
          .invoke("/v1/chat/completions", body, headers)
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const repeated = yield* Fiber.join(second);
        expect(repeated.status).toBe(504);
        expect(JSON.parse(repeated.text)).toMatchObject({
          error: {
            code: "recovery_budget_exhausted",
            source: "gateway",
            budgetMs: 1000,
            lastAttemptFailure: {
              code: "upstream_response_headers_timeout",
              timeoutMs: 300,
              source: "gateway",
            },
          },
        });
        expect(repeated.headers["x-should-retry"]).toBe("false");
        expect(test.calls.length).toBeGreaterThan(count);
      }).pipe(Effect.scoped),
  );

  it.effect("records client disconnection before response headers as interrupted", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("usage-before-headers");
      const h = yield* harness({ instanceId, headersDelayMs: 10000 });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      expect(h.calls).toHaveLength(1);
      yield* Fiber.interrupt(fiber);
      expect(yield* usageAttempts(instanceId)).toMatchObject([
        { success: false, failure: "interrupted" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("allows response headers beyond the old 120 second limit when configured", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        recovery: { responseHeadersTimeoutMs: 150000, budgetMs: 180000 },
        headersDelayMs: 130000,
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("131 seconds");
      expect((yield* Fiber.join(fiber)).status).toBe(200);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the remaining budget when the configured headers timeout is longer", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        recovery: { responseHeadersTimeoutMs: 10000, budgetMs: 1000 },
        headersDelayMs: 5000,
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(504);
      expect(JSON.parse(result.text)).toMatchObject({
        error: { code: "recovery_budget_exhausted", elapsedMs: 1000, attempts: 1 },
      });
      expect(JSON.parse(result.text).error).not.toHaveProperty("lastAttemptFailure");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { driver: "claudeAgent", headers: {}, budgetMs: 290_000 },
    { driver: "codex", headers: { "x-stainless-timeout": "120" }, budgetMs: 110_000 },
    { driver: "claudeAgent", headers: { "x-stainless-timeout": "630" }, budgetMs: 290_000 },
  ])(
    "ends recovery before the $driver client deadline with the last upstream error",
    ({ driver, headers, budgetMs }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          recovery: {
            retryEnabled: true,
            retryNonTransientErrors: true,
            hedgeEnabled: false,
            maxAttempts: 100,
            budgetMs: 600_000,
            responseHeadersTimeoutMs: 300_000,
          },
          headersDelayMs: 35_000,
          respond: () =>
            Response.json(
              { error: { code: "server_error", message: "synthetic" } },
              { status: 500 },
            ),
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] }, headers)
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("10 minutes");
        const result = yield* Fiber.join(fiber);
        expect(result.status).toBe(504);
        const error = JSON.parse(result.text).error;
        expect(error).toMatchObject({
          code: "recovery_budget_exhausted",
          budgetMs,
          lastAttemptFailure: { code: "server_error", source: "upstream", status: 500 },
        });
        expect(error.elapsedMs).toBeLessThanOrEqual(budgetMs);
        expect(error.message).toContain(`Last attempt: ${error.lastAttemptFailure.detail}`);
        expect(h.calls.length).toBeGreaterThan(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "logs effective policy, header timing and terminal causes without request secrets",
    () => {
      const messages: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(message);
      });
      return Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          recovery: { retryEnabled: true, hedgeEnabled: true },
          respond: () =>
            Response.json(
              { error: { message: "private-upstream-key", code: "server_error" } },
              { status: 502 },
            ),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "private-business-document",
          previous_response_id: "private-conversation",
          tools: [{ type: "web_search" }],
        });
        expect(result.status).toBe(502);
        const logs = JSON.stringify(messages);
        expect(logs).toContain('"hedgeDisabledReason":"stateful_request"');
        expect(logs).toContain('"retryDisabledReason":"stateful_request"');
        expect(logs).toContain('"event":"response_headers"');
        expect(logs).toContain('"reason":"retry_disabled"');
        expect(logs).toContain('"source":"upstream"');
        for (const secret of [
          "private-upstream-key",
          "private-header",
          "private-business-document",
          "private-conversation",
          h.token,
        ])
          expect(logs).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );

  it.effect("recovers transient HTTP failures without leaking rejected bodies", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const h = yield* harness({
        recovery: { retryEnabled: true },
        respond: () =>
          ++attempts === 1
            ? Response.json({ error: { message: "private-upstream-key" } }, { status: 503 })
            : Response.json({ choices: [{ message: { content: "recovered" } }] }),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text).toContain("recovered");
      expect(result.text).not.toContain("private-upstream-key");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("races effective output rather than HTTP headers or SSE heartbeats", () =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      let calls = 0;
      let cancelled = false;
      const h = yield* harness({
        recovery: { hedgeEnabled: true, hedgeDelayMs: 100 },
        respond: () => {
          calls++;
          return calls === 1
            ? new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(
                      encoder.encode(
                        ': ping\n\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
                      ),
                    );
                  },
                  cancel() {
                    cancelled = true;
                  },
                }),
                { headers: { "content-type": "text/event-stream" } },
              )
            : new Response(
                chatStreamFrame(
                  {
                    tool_calls: [
                      { index: 0, id: "winner-tool", function: { name: "shell", arguments: "{}" } },
                    ],
                  },
                  "tool_calls",
                ) + "data: [DONE]\n\n",
                { headers: { "content-type": "text/event-stream" } },
              );
        },
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", stream: true, messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(result.text.match(/winner-tool/g)).toHaveLength(1);
      expect(result.text).not.toContain("ping");
      expect(result.text).not.toContain('"role":"assistant"');
      expect(calls).toBe(2);
      expect(cancelled).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("recovers errors embedded in a 200 SSE stream before forwarding any events", () =>
    Effect.gen(function* () {
      let calls = 0;
      const h = yield* harness({
        recovery: { retryEnabled: true },
        respond: () =>
          new Response(
            ++calls === 1
              ? 'data: {"type":"error","error":{"type":"overloaded_error","message":"private-upstream-key"}}\n\n'
              : chatStreamFrame({ content: "recovered stream" }, "stop") + "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", stream: true, messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.text).toContain("recovered stream");
      expect(result.text).not.toContain("private-upstream-key");
      expect(calls).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("does not start backups once reasoning has been committed", () =>
    Effect.gen(function* () {
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const encoder = new TextEncoder();
      const h = yield* harness({
        recovery: { hedgeEnabled: true, hedgeDelayMs: 100, budgetMs: 200 },
        respond: () =>
          new Response(
            new ReadableStream({
              start(next) {
                controller = next;
                next.enqueue(
                  encoder.encode(
                    'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n',
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const response = yield* h.gateway.handle.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/api/model-gateway/v1/chat/completions", {
              method: "POST",
              headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" },
              body: JSON.stringify({ model: "Vendor/Exact", stream: true, messages: [] }),
            }),
          ),
        ),
      );
      yield* TestClock.adjust("1 second");
      expect(h.calls).toHaveLength(1);
      controller!.enqueue(
        encoder.encode(chatStreamFrame({ content: "answer" }, "stop") + "data: [DONE]\n\n"),
      );
      controller!.close();
      expect(yield* Effect.promise(() => HttpServerResponse.toWeb(response).text())).toContain(
        "answer",
      );
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("provides scoped local credentials and filters the model list", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      expect(h.token).toBeTypeOf("string");
      expect(h.token).not.toBe("private-upstream-key");
      expect(h.config.baseUrl).toContain("/api/model-gateway/v1");
      expect(JSON.stringify(h.materialized)).not.toContain("private-upstream-key");
      expect(JSON.stringify(h.materialized)).not.toContain("private-header");
      const response = yield* h.invoke("/v1/models");
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text).data.map((model: { id: string }) => model.id)).toEqual([
        "Vendor/Exact",
      ]);
      expect(h.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("disables native Claude web search for materialized model-service instances", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "claudeAgent" });
      const instance = h.materialized[instanceId]!;
      const settings = decodeClaudeSettings(instance.config);
      const options = makeClaudeQueryOptions({
        modelSelection: { instanceId, model: "Vendor/Exact" },
        modelCatalog: resolveClaudeModelServiceCatalog(settings.customModels, "Vendor/Exact"),
        nativeThreadId: "service-no-web-search",
        resume: false,
        cwd: null,
        settings,
        environment: Object.fromEntries(
          (instance.environment ?? []).flatMap(({ name, value }) =>
            typeof value === "string" ? [[name, value]] : [],
          ),
        ),
      });
      expect(options.disallowedTools).toEqual(["WebSearch"]);
      expect(h.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])(
    "supplements max-only Codex catalogs and keeps explicit Ultra metadata (declared: %s)",
    (declared) =>
      Effect.gen(function* () {
        const h = yield* harness();
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        const declaredOptions = [
          { id: "high", label: "High" },
          { id: "max", label: "Max", ...(!declared ? { isDefault: true } : {}) },
          ...(declared ? [{ id: "ultra", label: "Ultra", isDefault: true }] : []),
        ];
        const options = declared
          ? declaredOptions
          : [
              ...declaredOptions,
              { id: "ultra", label: "Ultra", description: "Enable Codex Ultra mode" },
            ];
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              models: [
                {
                  ...current.models[0]!,
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Reasoning",
                        type: "select",
                        options: declaredOptions,
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
        const materialized = yield* h.gateway.materialize(
          yield* h.settings.getSettings,
          h.instances,
        );
        expect(record(materialized[instanceId]!.config).customModels).toMatchObject([
          { capabilities: { optionDescriptors: [{ id: "reasoningEffort", options }] } },
        ]);
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const catalog = JSON.parse(
          yield* fs.readFileString(
            `${config.baseDir}/model-services/runtime/${instanceId}/codex-models.json`,
          ),
        );
        expect(catalog.models[0]).toMatchObject({
          slug: "Vendor/Exact",
          default_reasoning_level: declared ? "ultra" : "max",
          supported_reasoning_levels: [
            { effort: "high", description: "High" },
            { effort: "max", description: "Max" },
            { effort: "ultra", description: "Ultra" },
          ],
        });
        expect(h.calls).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects browser origins, wrong credentials, and models outside the binding before calling upstream",
    () =>
      Effect.gen(function* () {
        const h = yield* harness();
        expect(
          (yield* h.invoke("/v1/models", undefined, { authorization: "Bearer wrong" })).status,
        ).toBe(401);
        expect(
          (yield* h.invoke("/v1/models", undefined, { origin: "http://127.0.0.1" })).status,
        ).toBe(401);
        expect((yield* h.invoke("/v1/responses", { model: "hidden", input: "hello" })).status).toBe(
          403,
        );
        expect(h.calls).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps ultra from Claude's bound catalog through Messages-to-Chat protocol conversion",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "claudeAgent" });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              models: [
                {
                  ...current.models[0]!,
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Reasoning",
                        type: "select",
                        options: [
                          { id: "high", label: "High" },
                          { id: "ultra", label: "Ultra", isDefault: true },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
        const materialized = yield* h.gateway.materialize(
          yield* h.settings.getSettings,
          h.instances,
        );
        const settings = decodeClaudeSettings(materialized[instanceId]!.config);
        const catalog = resolveClaudeModelServiceCatalog(settings.customModels, "Vendor/Exact");
        expect(catalog.models[0]?.model.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: "effort",
          options: [{ id: "high" }, { id: "ultra", isDefault: true }],
        });
        const options = makeClaudeQueryOptions({
          modelSelection: {
            instanceId,
            model: "Vendor/Exact",
            options: [{ id: "effort", value: "ultra" }],
          },
          modelCatalog: catalog,
          nativeThreadId: "service-gateway-test",
          resume: false,
          cwd: null,
          environment: {},
        });
        expect(options.effort).toBeUndefined();
        const response = yield* h.invoke("/v1/messages", {
          model: options.model,
          max_tokens: 100,
          messages: [{ role: "user", content: "hello" }],
          thinking: { type: "adaptive" },
          ...JSON.parse(options.env!.CLAUDE_CODE_EXTRA_BODY!),
        });
        expect(response.status).toBe(200);
        expect(h.calls).toHaveLength(1);
        const body = h.calls[0]!.body;
        if (body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        expect(JSON.parse(new TextDecoder().decode(body.body))).toMatchObject({
          model: "Vendor/Exact",
          reasoning_effort: "ultra",
        });
      }).pipe(Effect.scoped),
  );

  it.effect("fills only a missing output budget from the selected model on every retry", () =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        let attempts = 0;
        const h = yield* harness({
          maxOutputTokens: 128000,
          recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 2 },
          respond: (request): Response => {
            const body = sentBody(request);
            expect(body).toMatchObject({
              max_tokens: 128000,
              reasoning_effort: "max",
              messages: [{ role: "user", content: "hello" }],
            });
            expect(body.max_completion_tokens).toBeUndefined();
            return ++attempts === 1
              ? Response.json({ error: { message: "temporary" } }, { status: 500 })
              : Response.json({
                  id: "chat-budget",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "answer" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1 },
                });
          },
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", {
            model: "Vendor/Exact",
            messages: [{ role: "user", content: "hello" }],
            reasoning_effort: "max",
          })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const response = yield* Fiber.join(fiber);
        expect(response.status).toBe(200);
        expect(h.calls).toHaveLength(2);
        expect(messages).toContainEqual(
          expect.objectContaining({
            event: "request_compatibility",
            action: "output_budget_defaulted",
            model: "Vendor/Exact",
            field: "max_tokens",
            value: 128000,
            source: "model_metadata",
          }),
        );
      }),
    ),
  );

  it.effect.each([
    { field: "max_tokens", value: 1024 },
    { field: "max_completion_tokens", value: 8192 },
    { field: "max_tokens", value: null },
  ])("keeps the agent's explicit Chat budget %j", ({ field, value }) =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "pi", maxOutputTokens: 128000 });
      const response = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [{ role: "user", content: "hello" }],
        [field]: value,
      });
      expect(response.status).toBe(200);
      expect(sentBody(h.calls[0]!)[field]).toBe(value);
    }).pipe(Effect.scoped),
  );

  it.effect.each([undefined, 1024, 8192, 256000])(
    "keeps the original Responses budget through Chat conversion (%s)",
    (value) =>
      Effect.gen(function* () {
        const h = yield* harness({ maxOutputTokens: 128000 });
        const response = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "hello",
          ...(value === undefined ? {} : { max_output_tokens: value }),
        });
        expect(response.status).toBe(200);
        expect(sentBody(h.calls[0]!).max_tokens).toBe(value ?? 128000);
        expect(sentBody(h.calls[0]!).max_completion_tokens).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect.each([null, 0, -1, "8192"])(
    "does not replace invalid explicit Responses budgets during conversion (%s)",
    (value) =>
      Effect.gen(function* () {
        const h = yield* harness({ maxOutputTokens: 128000 });
        const response = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "hello",
          max_output_tokens: value,
        });
        expect(response.status).toBe(400);
        expect(h.calls).toHaveLength(0);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["max_tokens", "max_completion_tokens"])(
    "keeps explicit Chat %s through Responses conversion",
    (field) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          maxOutputTokens: 128000,
          respond: () => Response.json(responsesAnswer),
        });
        const response = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "hello" }],
          [field]: 8192,
        });
        expect(response.status).toBe(200);
        expect(sentBody(h.calls[0]!).max_output_tokens).toBe(8192);
      }).pipe(Effect.scoped),
  );

  it.effect("supports a configured six-minute wait with the metadata budget", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "openai-responses",
        maxOutputTokens: 128000,
        recovery: { responseHeadersTimeoutMs: 420000, budgetMs: 600000 },
        headersDelayMs: 385000,
        respond: () => Response.json(responsesAnswer),
      });
      const fiber = yield* h
        .invoke("/v1/responses", { model: "Vendor/Exact", input: "hello" })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("386 seconds");
      const response = yield* Fiber.join(fiber);
      expect(response.status).toBe(200);
      expect(sentBody(h.calls[0]!).max_output_tokens).toBe(128000);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    {
      protocol: "openai-responses" as const,
      path: "/v1/responses",
      body: { input: "hello" },
    },
    {
      protocol: "openai-chat" as const,
      path: "/v1/chat/completions",
      body: { messages: [{ role: "user", content: "hello" }] },
    },
    {
      protocol: "anthropic-messages" as const,
      path: "/v1/messages",
      body: {
        messages: [{ role: "user", content: "hello" }],
        thinking: { type: "enabled", budget_tokens: 16000 },
      },
    },
    {
      protocol: "gemini" as const,
      path: "/v1beta/models/Vendor%2FExact:generateContent",
      body: {
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
        generationConfig: { temperature: 0.2 },
      },
    },
  ])(
    "adds the selected model budget to a native $protocol upstream request",
    ({ protocol, path, body }) =>
      Effect.gen(function* () {
        const responseBody =
          protocol === "openai-responses"
            ? responsesAnswer
            : protocol === "anthropic-messages"
              ? {
                  id: "message-budget",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "text", text: "answer" }],
                  stop_reason: "end_turn",
                }
              : protocol === "gemini"
                ? { candidates: [{ content: { role: "model", parts: [{ text: "answer" }] } }] }
                : undefined;
        const h = yield* harness({
          protocol,
          maxOutputTokens: 128000,
          ...(responseBody ? { respond: () => Response.json(responseBody) } : {}),
        });
        const response = yield* h.invoke(path, { ...body, model: "Vendor/Exact" });
        expect(response.status).toBe(200);
        const sent = sentBody(h.calls[0]!);
        expect(
          protocol === "openai-responses"
            ? sent.max_output_tokens
            : protocol === "openai-chat"
              ? sent.max_tokens
              : protocol === "anthropic-messages"
                ? sent.max_tokens
                : sent.generationConfig.maxOutputTokens,
        ).toBe(128000);
        if (protocol === "anthropic-messages")
          expect(sent.thinking).toEqual({ type: "enabled", budget_tokens: 16000 });
        if (protocol === "gemini") expect(sent.generationConfig.temperature).toBe(0.2);
      }).pipe(Effect.scoped),
  );

  it.effect("does not add a model budget to token counting or unknown metadata", () =>
    Effect.gen(function* () {
      const h = yield* harness({ protocol: "anthropic-messages" });
      const response = yield* h.invoke("/v1/messages/count_tokens", {
        model: "Vendor/Exact",
        messages: [{ role: "user", content: "hello" }],
      });
      expect(sentBody(h.calls[0]!).max_tokens).toBeUndefined();
      const unknown = yield* harness({ driver: "pi", maxOutputTokens: null });
      expect(
        (yield* unknown.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [],
        })).status,
      ).toBe(200);
      expect(sentBody(unknown.calls[0]!).max_tokens).toBeUndefined();
      expect(response.status).not.toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the actual requested model's metadata, not the binding default", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "openai-responses",
        respond: () => Response.json(responsesAnswer),
      });
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: {
          [serviceId]: {
            ...current,
            models: current.models.map((model) => ({
              ...model,
              maxOutputTokens: model.id === "Vendor/Exact" ? 16384 : 128000,
            })),
          },
        },
      });
      yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: {
          ...h.instances[instanceId]!,
          modelService: { serviceId, modelIds: [], defaultModel: "hidden" },
        },
      });
      const response = yield* h.invoke("/v1/responses", {
        model: "Vendor/Exact",
        input: "hello",
      });
      expect(response.status).toBe(200);
      expect(sentBody(h.calls[0]!).max_output_tokens).toBe(16384);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["anthropic-messages", "gemini"] as const)(
    "normalizes Responses budgets after conversion to %s without changing independent settings",
    (protocol) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol,
          maxOutputTokens: 128000,
          respond: () =>
            Response.json(
              protocol === "gemini"
                ? {
                    candidates: [
                      {
                        content: { role: "model", parts: [{ text: "answer" }] },
                        finishReason: "STOP",
                      },
                    ],
                  }
                : {
                    id: "budget-message",
                    type: "message",
                    role: "assistant",
                    content: [{ type: "text", text: "answer" }],
                    stop_reason: "end_turn",
                    usage: { input_tokens: 1, output_tokens: 1 },
                  },
            ),
        });
        for (const value of [undefined, 1024]) {
          const response = yield* h.invoke("/v1/responses", {
            model: "Vendor/Exact",
            input: "hello",
            ...(value === undefined ? {} : { max_output_tokens: value }),
          });
          expect(response.status).toBe(200);
          const sent = sentBody(h.calls.at(-1)!);
          expect(
            protocol === "gemini" ? sent.generationConfig.maxOutputTokens : sent.max_tokens,
          ).toBe(value ?? 128000);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "forwards native requests without changing tools, exact IDs, or extra request fields",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "pi", maxOutputTokens: null });
        const body = {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "hello" }],
          tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
          temperature: 0.2,
        };
        const response = yield* h.invoke("/v1/chat/completions", body);
        expect(response.status).toBe(200);
        expect(h.calls[0]?.url).toBe("https://upstream.test/v1/chat/completions");
        expect(h.calls[0]?.headers.authorization).toBe("Bearer private-upstream-key");
        expect(h.calls[0]?.headers["x-extra"]).toBe("private-header");
        const sent = h.calls[0]!.body;
        expect(sent._tag).toBe("Uint8Array");
        if (sent._tag === "Uint8Array")
          expect(JSON.parse(new TextDecoder().decode(sent.body))).toEqual(body);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves ultra reasoning when converting a Codex request through the real SDK bridge",
    () =>
      Effect.gen(function* () {
        const h = yield* harness();
        const response = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: [{ role: "user", content: [{ type: "input_text", text: "hello" }] }],
          reasoning: { effort: "ultra" },
        });
        expect(response.status).toBe(200);
        const result = JSON.parse(response.text);
        expect(result.object).toBe("response");
        expect(response.text).toContain("answer");
        expect(result.usage.input_tokens).toBe(5);
        expect(h.calls).toHaveLength(1);
        const body = h.calls[0]!.body;
        if (body._tag === "Uint8Array") {
          const text = new TextDecoder().decode(body.body);
          expect(JSON.parse(text)).toMatchObject({
            model: "Vendor/Exact",
            messages: [{ role: "user" }],
            reasoning_effort: "ultra",
          });
          expect(text).toContain("hello");
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "converts streaming text and completion events without buffering the whole response",
    () =>
      Effect.gen(function* () {
        const encoder = new TextEncoder();
        let cancelled = false;
        const h = yield* harness({
          driver: "claudeAgent",
          respond: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    encoder.encode(
                      'data: {"id":"s","model":"Vendor/Exact","choices":[{"index":0,"delta":{"content":"first"},"finish_reason":null}]}\n\n',
                    ),
                  );
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const request = HttpServerRequest.fromWeb(
          new Request("http://127.0.0.1/api/model-gateway/v1/messages", {
            method: "POST",
            headers: { "x-api-key": String(h.token), "content-type": "application/json" },
            body: JSON.stringify({
              model: "Vendor/Exact",
              stream: true,
              max_tokens: 100,
              messages: [{ role: "user", content: "hello" }],
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const response = yield* h.gateway.handle.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          );
          expect(response.status).toBe(200);
          expect(response.body._tag).toBe("Stream");
          if (response.body._tag === "Stream") {
            const first = yield* response.body.stream.pipe(
              Stream.take(1),
              Stream.runCollect,
              Effect.orDie,
            );
            expect(new TextDecoder().decode(first[0])).toContain("message_start");
          }
        }).pipe(Effect.scoped);
        expect(cancelled).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect("rotates upstream secrets in one place and immediately disables revoked services", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "pi" });
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: { [serviceId]: { ...current, apiKey: "rotated-upstream-key" } },
      });
      expect(
        (yield* h.invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })).status,
      ).toBe(200);
      expect(h.calls[0]?.headers.authorization).toBe("Bearer rotated-upstream-key");
      const refreshed = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: { [serviceId]: { ...refreshed, enabled: false } },
      });
      expect((yield* h.invoke("/v1/models")).status).toBe(503);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("redacts upstream errors and respects disabled request recovery", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "pi",
        respond: () => Response.json({ error: "private-upstream-key" }, { status: 429 }),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(429);
      expect(result.text).not.toContain("private-upstream-key");
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "returns safe rejected parameter metadata without echoing error text or private fields",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "claudeAgent",
          respond: () =>
            Response.json(
              {
                error: {
                  message: "private-upstream-key request content",
                  param: "max_tokens",
                  code: "unsupported_parameter",
                },
              },
              { status: 400 },
            ),
        });
        const result = yield* h.invoke("/v1/messages", {
          model: "Vendor/Exact",
          max_tokens: 100,
          messages: [{ role: "user", content: "test" }],
        });
        expect(result.status).toBe(400);
        expect(result.text).toContain("parameter: max_tokens");
        expect(result.text).toContain("code: unsupported_parameter");
        expect(result.text).not.toContain("private-upstream-key");
        expect(result.text).not.toContain("request content");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { param: "tools[0].private-key", code: "unsupported_value", root: "tools", safeCode: true },
    {
      param: "output_config.private-key",
      code: "private-key",
      root: "output_config",
      safeCode: false,
    },
    { param: "service_tier-private-key", code: "private-key", root: undefined, safeCode: false },
    { param: "private-key", code: "invalid_parameter", root: undefined, safeCode: true },
  ])("redacts upstream rejection metadata $param", ({ param, code, root, safeCode }) =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "pi",
        respond: () => Response.json({ error: { param, code } }, { status: 400 }),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(400);
      expect(result.text).not.toContain("private-key");
      expect(result.text.includes("parameter:")).toBe(root !== undefined);
      if (root !== undefined) expect(result.text).toContain(`parameter: ${root}`);
      expect(result.text.includes("code:")).toBe(safeCode);
      if (safeCode) expect(result.text).toContain(`code: ${code}`);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    {
      message:
        "messages.3.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.",
      expected:
        "Invalid `signature` in `thinking` block. The block is bound to a different conversation",
    },
    {
      message: "messages.1.content.0: Invalid `signature` in `thinking` block",
      expected: "Invalid signature in thinking block",
    },
    {
      message: "thinking.block_binding: Extra inputs are not permitted",
      expected: "thinking.block_binding",
    },
    {
      message: "Tool reference 'private-tool' not found in available tools",
      expected: "Tool reference '[redacted]' not found in available tools",
    },
  ])("preserves the native Anthropic recovery signal for $message", ({ message, expected }) =>
    withGatewayDiagnostics((logs) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "omo",
          protocol: "anthropic-messages",
          recovery: { retryEnabled: true, retryNonTransientErrors: false },
          respond: () =>
            Response.json(
              {
                error: {
                  message: JSON.stringify({ error: { message, type: "invalid_request_error" } }),
                },
              },
              { status: 400 },
            ),
        });
        const result = yield* h.invoke("/v1/messages", {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "private-prompt" }],
          stream: true,
        });
        expect(result.status).toBe(400);
        expect(JSON.parse(result.text).error).toMatchObject({
          type: "invalid_request_error",
          message: expect.stringContaining(expected),
          terminationReason: "non_retryable_error",
        });
        expect(result.text + JSON.stringify(logs)).not.toMatch(/private-|messages\.\d+\.content/);
        expect(h.calls).toHaveLength(1);
      }),
    ),
  );

  it.effect.each([
    { body: "   ", kind: "empty" },
    { body: "<html>private-prompt</html>", kind: "non_json" },
    { body: '{"error":{"message":"private-prompt"}}', kind: "json" },
    { body: "private-prompt".repeat(1300), kind: "too_large" },
    { body: "Invalid signature in thinking block", kind: "non_json" },
  ])("diagnoses a $kind HTTP rejection without logging the body", ({ body, kind }) =>
    withGatewayDiagnostics((logs) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "anthropic-messages",
          recovery: { retryEnabled: true, retryNonTransientErrors: false },
          respond: () => new Response(body, { status: 400 }),
        });
        const result = yield* h.invoke("/v1/messages", { model: "Vendor/Exact", messages: [] });
        expect(result.status).toBe(400);
        expect(logs).toContainEqual(
          expect.objectContaining({ event: "upstream_rejection", status: 400, bodyKind: kind }),
        );
        expect(result.text.includes("Invalid signature in thinking block")).toBe(
          body === "Invalid signature in thinking block",
        );
        expect(result.text + JSON.stringify(logs)).not.toContain("private-prompt");
        expect(h.calls).toHaveLength(1);
      }),
    ),
  );

  it.effect("does not turn a broken response stream into a replay instruction", () =>
    withGatewayDiagnostics((logs) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "anthropic-messages",
          respond: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error("private-prompt"));
                },
              }),
              { status: 400 },
            ),
        });
        const result = yield* h.invoke("/v1/messages", { model: "Vendor/Exact", messages: [] });
        expect(result.status).toBe(400);
        expect(logs).toContainEqual(
          expect.objectContaining({ event: "upstream_rejection", bodyKind: "unreadable" }),
        );
        expect(result.text + JSON.stringify(logs)).not.toContain("private-prompt");
      }),
    ),
  );

  it.effect("does not send Anthropic replay instructions to another protocol", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        respond: () =>
          Response.json(
            { error: { message: "Tool reference 'private-tool' not found in available tools" } },
            { status: 400 },
          ),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(400);
      expect(result.text).not.toMatch(/Tool reference|private-tool/);
    }).pipe(Effect.scoped),
  );

  it.effect("cancels oversized upstream error bodies without exposing their contents", () =>
    Effect.gen(function* () {
      let cancelled = false;
      const h = yield* harness({
        driver: "pi",
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    JSON.stringify({
                      error: { param: "service_tier", code: "unsupported_parameter" },
                      content: "private-key".repeat(2000),
                    }),
                  ),
                );
              },
              cancel() {
                cancelled = true;
              },
            }),
            { status: 400 },
          ),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(400);
      expect(result.text).not.toContain("private-key");
      expect(result.text).not.toContain("parameter:");
      expect(result.text).not.toContain("code:");
      expect(cancelled).toBe(true);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["codex", "claudeAgent", "pi", "omo"])(
    "preserves Fast routing and catalog metadata for %s",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          protocol: driver === "claudeAgent" ? "anthropic-messages" : "openai-responses",
          respond: () =>
            Response.json(
              driver === "claudeAgent"
                ? {
                    type: "message",
                    content: [{ type: "text", text: "answer" }],
                    stop_reason: "end_turn",
                  }
                : responsesAnswer,
            ),
        });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        const tiers = [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast", description: "Low latency" },
        ];
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              models: [
                {
                  ...current.models[0]!,
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "serviceTier",
                        label: "Service Tier",
                        type: "select",
                        currentValue: "default",
                        options: tiers,
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
        const bound = yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        expect(record(bound[instanceId]!.config).customModels).toMatchObject([
          {
            capabilities: {
              optionDescriptors: [
                { id: "serviceTier", options: tiers },
                ...(driver === "claudeAgent" ? [{ id: "ultracode", type: "boolean" }] : []),
              ],
            },
          },
        ]);
        if (driver === "codex") {
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          const catalog = JSON.parse(
            yield* fs.readFileString(
              `${config.baseDir}/model-services/runtime/${instanceId}/codex-models.json`,
            ),
          );
          expect(catalog.models[0]).toMatchObject({
            default_service_tier: "default",
            service_tiers: [{ id: "priority", name: "Fast", description: "Low latency" }],
          });
        }
        if (driver === "pi" || driver === "omo") {
          const fs = yield* FileSystem.FileSystem;
          const config = record(bound[instanceId]!.config);
          const catalog = JSON.parse(
            yield* fs.readFileString(String(config.agentDir) + "/models.json"),
          );
          expect(catalog.providers.cox.models[0].serviceTiers).toEqual([
            { id: "priority", name: "Fast", description: "Low latency" },
          ]);
        }
        const response = yield* h.invoke(
          driver === "claudeAgent" ? "/v1/messages" : "/v1/responses",
          {
            model: "Vendor/Exact",
            input: "hi",
            max_tokens: 100,
            messages: [{ role: "user", content: "hi" }],
            service_tier: "priority",
          },
        );
        expect(response.status).toBe(200);
        const body = h.calls[0]!.body;
        if (body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        expect(JSON.parse(new TextDecoder().decode(body.body))).toMatchObject({
          service_tier: "priority",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "maps Claude ultra to the GPT Chat wire maximum rejected in the recorded upstream failure",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "claudeAgent",
          respond: (request) => {
            const raw = request.body;
            if (raw._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
            const body = JSON.parse(new TextDecoder().decode(raw.body));
            return body.reasoning_effort === "ultra"
              ? Response.json(
                  {
                    error: {
                      message:
                        "Invalid value: 'ultra'. Supported values are: 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', and 'max'.",
                      type: "openai_error",
                      code: "unknown_error",
                      param: "",
                    },
                  },
                  { status: 400 },
                )
              : Response.json({
                  id: "chat-test",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "ok" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1 },
                });
          },
        });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: { ...current, models: [{ ...current.models[0]!, id: "gpt-6.1-sol" }] },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ["gpt-6.1-sol"] },
          },
        });
        const response = yield* h.invoke("/v1/messages", {
          model: "gpt-6.1-sol",
          max_tokens: 32000,
          output_config: { effort: "ultra" },
          thinking: { type: "adaptive" },
          messages: [{ role: "user", content: "hi" }],
        });
        expect(response.status).toBe(200);
        expect(h.calls).toHaveLength(1);
        const body = h.calls[0]!.body;
        if (body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        expect(JSON.parse(new TextDecoder().decode(body.body))).toMatchObject({
          model: "gpt-6.1-sol",
          reasoning_effort: "max",
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { toolCount: 13, stream: false },
    { toolCount: 90, stream: false },
    { toolCount: 13, stream: true },
    { toolCount: 90, stream: true },
  ])(
    "preserves recorded Claude tool payload sizes with ultra (tools: $toolCount, stream: $stream)",
    ({ toolCount, stream }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "claudeAgent",
          respond: (request) => {
            const raw = request.body;
            if (raw._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
            const body = JSON.parse(new TextDecoder().decode(raw.body));
            expect(body.reasoning_effort).toBe("max");
            expect(body.service_tier).toBe("priority");
            expect(body.max_completion_tokens).toBe(32000);
            expect(body.tools).toHaveLength(toolCount);
            expect(body.tools[0]).toEqual({
              type: "function",
              function: {
                name: "Read",
                description: "Read a test fixture",
                parameters: {
                  type: "object",
                  properties: { path: { type: "string" } },
                  required: ["path"],
                  additionalProperties: false,
                },
              },
            });
            expect(body.messages).toMatchObject([
              { role: "system" },
              { role: "user" },
              {
                role: "assistant",
                tool_calls: [{ id: "call_fixture", function: { name: "Read" } }],
              },
              { role: "tool", tool_call_id: "call_fixture", content: "fixture result" },
            ]);
            return stream
              ? new Response(
                  'data: {"id":"offline","model":"gpt-6.1-sol","choices":[{"index":0,"delta":{"role":"assistant","content":"verified"},"finish_reason":null}]}\n\n' +
                    'data: {"id":"offline","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n' +
                    "data: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                )
              : Response.json({
                  id: "offline",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "verified" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1 },
                });
          },
        });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: { ...current, models: [{ ...current.models[0]!, id: "gpt-6.1-sol" }] },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ["gpt-6.1-sol"] },
          },
        });
        const response = yield* h.invoke("/v1/messages", {
          model: "gpt-6.1-sol",
          max_tokens: 32000,
          output_config: { effort: "ultra" },
          thinking: { type: "adaptive", display: "summarized" },
          context_management: { edits: [{ type: "clear_thinking_20251015", keep: "all" }] },
          service_tier: "priority",
          stream,
          system: [{ type: "text", text: "Fixture instructions" }],
          tools: Array.from({ length: toolCount }, (_, index) => ({
            name: index === 0 ? "Read" : `FixtureTool_${index}`,
            description: "Read a test fixture",
            input_schema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
              additionalProperties: false,
            },
          })),
          messages: [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "call_fixture",
                  name: "Read",
                  input: { path: "fixture.txt" },
                },
              ],
            },
            {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: "call_fixture", content: "fixture result" },
              ],
            },
          ],
        });
        expect(response.status).toBe(200);
        expect(response.text).toContain("verified");
        expect(response.text).toContain(stream ? "message_stop" : "end_turn");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the recorded rejection reason when an upstream omits its parameter field",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "pi",
          respond: () =>
            Response.json(
              {
                error: {
                  message:
                    "Invalid value: 'ultra'. Supported values are: 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', and 'max'. (request id: private-upstream-id)",
                  type: "openai_error",
                  param: "",
                  code: "unknown_error",
                },
              },
              { status: 400 },
            ),
        });
        const result = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          reasoning_effort: "ultra",
          messages: [],
        });
        expect(result.status).toBe(400);
        expect(result.text).toContain("parameter: reasoning_effort");
        expect(result.text).toContain("unsupported effort; allowed maximum: max");
        expect(result.text).not.toContain("private-upstream-id");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["codex", "pi"])(
    "normalizes GPT ultra for %s independently of protocol conversion",
    (driver) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        const protocol = driver === "codex" ? "openai-responses" : "openai-chat";
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              protocol,
              models: [{ ...current.models[0]!, id: "gpt-6.1-sol" }],
            },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ["gpt-6.1-sol"] },
          },
        });
        yield* h.invoke(driver === "codex" ? "/v1/responses" : "/v1/chat/completions", {
          model: "gpt-6.1-sol",
          ...(driver === "codex"
            ? { reasoning: { effort: "ultra", summary: "detailed" }, input: "hello" }
            : { reasoning_effort: "ultra", messages: [{ role: "user", content: "hello" }] }),
        });
        const raw = h.calls[0]!.body;
        if (raw._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        expect(JSON.parse(new TextDecoder().decode(raw.body))).toMatchObject(
          driver === "codex"
            ? { reasoning: { effort: "max", summary: "detailed" } }
            : { reasoning_effort: "max" },
        );
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { driver: "codex", protocol: "openai-chat" as const },
    { driver: "codex", protocol: "openai-responses" as const },
    { driver: "claudeAgent", protocol: "openai-chat" as const },
    { driver: "claudeAgent", protocol: "openai-responses" as const },
  ])(
    "activates native Codex Ultra or Claude Ultracode and compiles the correct wire effort for $driver to $protocol",
    ({ driver, protocol }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver,
          respond: () =>
            protocol === "openai-responses"
              ? Response.json({
                  id: "response-ultra",
                  object: "response",
                  model: "gpt-6.1-sol",
                  status: "completed",
                  output: [
                    {
                      id: "message-ultra",
                      type: "message",
                      role: "assistant",
                      content: [{ type: "output_text", text: "Ultra verified", annotations: [] }],
                    },
                  ],
                  usage: { input_tokens: 1, output_tokens: 1 },
                })
              : Response.json({
                  id: "chat-ultra",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "Ultra verified" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1 },
                }),
        });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        const levelId = driver === "codex" ? "reasoningEffort" : "effort";
        const mode = driver === "codex" ? "ultra" : "ultracode";
        const selection = createModelSelection(instanceId, "gpt-6.1-sol", [
          { id: levelId, value: mode },
        ]);
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              protocol,
              models: [
                {
                  ...current.models[0]!,
                  id: selection.model,
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Reasoning",
                        type: "select",
                        options: [
                          { id: "xhigh", label: "Extra High" },
                          { id: "max", label: "Max" },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
        const bound = yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: [selection.model], defaultModel: selection.model },
          },
        });
        let body: Record<string, unknown>;
        if (driver === "codex") {
          const params = yield* buildCodexTurnStartParams({
            nativeThreadId: "native-ultra",
            codexInput: [{ type: "text", text: "Verify Ultra" }],
            runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
            modelSelection: selection,
          });
          expect(params.effort).toBe("ultra");
          body = {
            model: params.model,
            input: "Verify Ultra",
            reasoning: { effort: params.effort },
          };
        } else {
          const settings = decodeClaudeSettings(bound[instanceId]!.config);
          const catalog = resolveClaudeModelServiceCatalog(settings.customModels, selection.model);
          const options = makeClaudeQueryOptions({
            modelSelection: selection,
            modelCatalog: catalog,
            nativeThreadId: "native-ultra",
            resume: false,
            cwd: null,
            environment: {},
          });
          expect(options.effort).toBeUndefined();
          expect(options.settings).toMatchObject({ ultracode: true, enableWorkflows: true });
          const extraBody = JSON.parse(options.env!.CLAUDE_CODE_EXTRA_BODY!);
          expect(extraBody.output_config.effort).toBe("xhigh");
          body = {
            model: options.model,
            max_tokens: 32000,
            messages: [{ role: "user", content: "Verify Ultra" }],
            thinking: { type: "adaptive" },
            ...extraBody,
          };
        }
        const response = yield* h.invoke(
          driver === "codex" ? "/v1/responses" : "/v1/messages",
          body,
        );
        expect(response.status).toBe(200);
        expect(response.text).toContain("Ultra verified");
        expect(selection.options).toEqual([{ id: levelId, value: mode }]);
        expect(h.calls).toHaveLength(1);
        const raw = h.calls[0]!.body;
        if (raw._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        expect(JSON.parse(new TextDecoder().decode(raw.body))).toMatchObject(
          protocol === "openai-chat"
            ? { reasoning_effort: driver === "codex" ? "max" : "xhigh" }
            : { reasoning: { effort: driver === "codex" ? "max" : "xhigh" } },
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "uses a completion-token limit for Claude requests converted to a GPT reasoning model",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({
          driver: "claudeAgent",
          respond: (request) => {
            const raw = request.body;
            if (raw._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
            const body = JSON.parse(new TextDecoder().decode(raw.body));
            return body.max_tokens !== undefined
              ? Response.json(
                  { error: { param: "max_tokens", code: "unsupported_parameter" } },
                  { status: 400 },
                )
              : Response.json({
                  id: "test",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "ok" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1 },
                });
          },
        });
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: { ...current, models: [{ ...current.models[0]!, id: "gpt-6.1-sol" }] },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ["gpt-6.1-sol"] },
          },
        });
        const response = yield* h.invoke("/v1/messages", {
          model: "gpt-6.1-sol",
          max_tokens: 32000,
          thinking: { type: "adaptive" },
          output_config: { effort: "ultra" },
          messages: [{ role: "user", content: "hi" }],
        });
        expect(response.status).toBe(200);
        const body = h.calls[0]!.body;
        if (body._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
        const sent = JSON.parse(new TextDecoder().decode(body.body));
        expect(sent).toMatchObject({ max_completion_tokens: 32000, reasoning_effort: "max" });
        expect(sent.max_tokens).toBeUndefined();
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect("revokes local credentials when the bound instance is disabled", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: { ...h.instances[instanceId]!, enabled: false },
      });
      expect((yield* h.invoke("/v1/models")).status).toBe(401);
      expect(h.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("explains unsupported stateful conversion without sending an upstream request", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const response = yield* h.invoke("/v1/responses", {
        model: "Vendor/Exact",
        previous_response_id: "prior",
        input: "next",
      });
      expect(response.status).toBe(422);
      expect(response.text).toContain("native Responses");
      expect(h.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("forwards native token counting and refuses cross-protocol token estimates", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "claudeAgent" });
      const body = { model: "Vendor/Exact", messages: [{ role: "user", content: "hello" }] };
      expect((yield* h.invoke("/v1/messages/count_tokens", body)).status).toBe(501);
      expect(h.calls).toEqual([]);
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: { [serviceId]: { ...current, protocol: "anthropic-messages" } },
      });
      expect((yield* h.invoke("/v1/messages/count_tokens", body)).status).toBe(200);
      expect(h.calls[0]?.url).toBe("https://upstream.test/v1/messages/count_tokens");
    }).pipe(Effect.scoped),
  );

  it.effect("generates native agent model configuration and preserves independent settings", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "pi" });
      const fs = yield* FileSystem.FileSystem;
      const original = h.instances[instanceId]!;
      expect(record(original.config)).toEqual({ launchArgs: "", retained: true });
      expect(h.config.provider).toBe("cox");
      const models = JSON.parse(
        yield* fs.readFileString(String(h.config.agentDir) + "/models.json"),
      );
      expect(models.providers.cox.apiKey).toBe("$COX_MODEL_SERVICE_KEY");
      expect(models.providers.cox.models[0]).toMatchObject({
        id: "Vendor/Exact",
        contextWindow: 64000,
        maxTokens: 4000,
      });
      const independent = { ...original };
      delete independent.modelService;
      const entries = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: independent,
      });
      expect(entries[instanceId]).toEqual(independent);
      expect((yield* h.invoke("/v1/models")).status).toBe(401);
      const openCode = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: { ...original, driver: ProviderDriverKind.make("opencode") },
      });
      const config = JSON.parse(
        String(
          openCode[instanceId]!.environment!.find(
            (entry) => entry.name === "OPENCODE_CONFIG_CONTENT",
          )!.value,
        ),
      );
      expect(config.model).toBe("cox/Vendor/Exact");
      expect(config.provider.cox.models["Vendor/Exact"].limit).toEqual({
        context: 64000,
        output: 4000,
      });
      expect(JSON.stringify(config)).not.toContain("private-upstream-key");
    }).pipe(Effect.scoped),
  );

  it.effect("isolates OMO native configuration and preserves role settings and exact IDs", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "omo", protocol: "openai-responses" });
      const fs = yield* FileSystem.FileSystem;
      const original = h.instances[instanceId]!;
      const agentModels = { oracle: "cox/Vendor/Exact", custom_role: "" };
      const categoryModels = { deep: "cox/Vendor/Exact" };
      const instances = {
        [instanceId]: {
          ...original,
          config: {
            ...record(original.config),
            agentModels,
            categoryModels,
            agentFallbacks: { oracle: ["cox/Vendor/Exact"] },
            agentDir: "/independent/omo",
            sessionDir: "/independent/sessions",
            apiKey: "independent-secret",
          },
        },
      };
      const before = structuredClone(instances);
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, instances);
      const config = record(result[instanceId]!.config);
      expect(config).toMatchObject({
        provider: "cox",
        model: "Vendor/Exact",
        apiKey: "",
        modelServiceManaged: true,
        agentModels,
        categoryModels,
        customModels: [{ slug: "cox/Vendor/Exact" }],
      });
      expect(String(config.agentDir)).toContain("/model-services/runtime/bound-test/omo");
      expect(config.sessionDir).toBe(String(config.agentDir) + "/sessions");
      const models = JSON.parse(yield* fs.readFileString(String(config.agentDir) + "/models.json"));
      expect(models.providers.cox).toMatchObject({
        api: "openai-responses",
        apiKey: "$COX_MODEL_SERVICE_KEY",
        compat: { supportsStrictMode: true },
        models: [{ id: "Vendor/Exact", contextWindow: 64000, maxTokens: 4000 }],
      });
      const runtimeSettings = JSON.parse(
        yield* fs.readFileString(String(config.agentDir) + "/settings.json"),
      );
      expect(runtimeSettings.retry.modelFallback).toBe(true);
      expect(JSON.stringify(models)).not.toContain("private-upstream-key");
      expect(instances).toEqual(before);
      const { modelService: _binding, ...independent } = instances[instanceId]!;
      expect(
        (yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: independent,
        }))[instanceId],
      ).toEqual(independent);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["agentModels", "categoryModels"])(
    "keeps OMO enabled and warns for missing explicit %s without model fallback",
    (field) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo" });
        for (const slug of ["cox/missing", "Vendor/Exact", "cox/hidden"]) {
          const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
            [instanceId]: { ...h.instances[instanceId]!, config: { [field]: { oracle: slug } } },
          });
          expect(result[instanceId]?.enabled).toBe(true);
          expect(record(result[instanceId]?.config).enabled).not.toBe(false);
          expect(typeof record(result[instanceId]?.config).modelServiceWarning).toBe("string");
          expect(decodeOmoSettings(result[instanceId]?.config).modelServiceWarning).toContain(
            "no longer advertised",
          );
          expect(record(result[instanceId]?.config)[field]).toEqual({ oracle: slug });
        }
        expect(h.calls).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["agentFallbacks", "agent"],
    ["categoryFallbacks", "category"],
  ] as const)("preserves and warns about unavailable OMO %s models", ([field, roleType]) =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "omo" });
      const selection = { oracle: ["cox/Vendor/Exact", "cox/missing"] };
      const result = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceId]: { ...h.instances[instanceId]!, config: { [field]: selection } },
      });
      expect(record(result[instanceId]?.config)[field]).toEqual(selection);
      expect(record(result[instanceId]?.config).modelServiceWarning).toContain(
        `${roleType} oracle (cox/missing)`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("warns on stale OMO roles and inherits an available main default", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "omo" });
      const current = yield* h.settings.getSettings;
      const changed = {
        ...current,
        modelServices: {
          [serviceId]: {
            ...current.modelServices[serviceId]!,
            models: [{ ...service.models[0]!, available: false }, service.models[1]!],
          },
        },
      };
      const instance = { ...h.instances[instanceId]!, modelService: { serviceId, modelIds: [] } };
      const result = yield* h.gateway.materialize(changed, {
        [instanceId]: { ...instance, config: { agentModels: { oracle: "cox/Vendor/Exact" } } },
      });
      expect(result[instanceId]?.enabled).toBe(true);
      expect(decodeOmoSettings(result[instanceId]?.config).modelServiceWarning).toContain(
        "no longer advertised",
      );
      expect(record(result[instanceId]?.config).agentModels).toEqual({
        oracle: "cox/Vendor/Exact",
      });
      expect(record(result[instanceId]!.config).model).toBe("hidden");
      const mainResult = yield* h.gateway.materialize(changed, h.instances);
      expect(mainResult[instanceId]?.enabled).toBe(false);
      expect(record(mainResult[instanceId]?.config).modelServiceWarning).toContain(
        "No advertised models remain",
      );
      const inherited = yield* h.gateway.materialize(changed, { [instanceId]: instance });
      expect(record(inherited[instanceId]!.config).model).toBe("hidden");
      expect(Object.hasOwn(record(inherited[instanceId]!.config), "modelServiceWarning")).toBe(
        false,
      );
      expect(decodeOmoSettings(inherited[instanceId]!.config).modelServiceWarning).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a bound OMO provider enabled when a model-service warning is absent, present, or cleared",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo" });
        const fs = yield* FileSystem.FileSystem;
        const healthy = h.materialized[instanceId]!;
        const healthyConfig = record(healthy.config);
        expect(healthy.enabled).toBe(true);
        expect(Object.hasOwn(healthyConfig, "modelServiceWarning")).toBe(false);
        expect(healthy.environment?.some((item) => item.name === "COX_MODEL_SERVICE_WARNING")).toBe(
          false,
        );
        expect(OmoDriver.configSchema).toBe(OmoSettings);
        const decoded = decodeOmoSettings(healthy.config);
        expect(decoded.modelServiceWarning).toBeUndefined();
        expect(decoded.modelServiceManaged).toBe(true);
        expect(decoded.provider).toBe("cox");
        expect(decoded.model).toBe("Vendor/Exact");
        expect(decoded.customModels).toEqual([
          expect.objectContaining({ slug: "cox/Vendor/Exact", name: "Exact" }),
        ]);
        const snapshot = yield* initialOmoSnapshot({ ...decoded, enabled: true });
        expect(snapshot.enabled).toBe(true);
        expect(snapshot.models.map((model) => model.slug)).toEqual(["cox/Vendor/Exact"]);
        expect(snapshot.models[0]?.name).toBe("Exact");
        const catalog = JSON.parse(
          yield* fs.readFileString(String(decoded.agentDir) + "/models.json"),
        );
        expect(catalog.providers.cox.models.map((model: { id: string }) => model.id)).toEqual([
          "Vendor/Exact",
        ]);

        const warned = yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...healthy,
            config: { ...healthyConfig, agentModels: { oracle: "cox/missing" } },
          },
        });
        const warnedConfig = record(warned[instanceId]!.config);
        expect(warned[instanceId]?.enabled).toBe(true);
        expect(typeof warnedConfig.modelServiceWarning).toBe("string");
        const warnedSettings = decodeOmoSettings(warned[instanceId]!.config);
        expect(warnedSettings.modelServiceWarning).toContain("no longer advertised");
        const warnedSnapshot = yield* initialOmoSnapshot({ ...warnedSettings, enabled: true });
        expect(warnedSnapshot.enabled).toBe(true);
        expect(warnedSnapshot.models.map((model) => model.slug)).toEqual(["cox/Vendor/Exact"]);

        const recovered = yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...warned[instanceId]!,
            config: {
              ...warnedConfig,
              agentModels: { oracle: "cox/Vendor/Exact" },
            },
          },
        });
        const recoveredConfig = record(recovered[instanceId]!.config);
        expect(recovered[instanceId]?.enabled).toBe(true);
        expect(Object.hasOwn(recoveredConfig, "modelServiceWarning")).toBe(false);
        expect(
          recovered[instanceId]!.environment?.some(
            (item) => item.name === "COX_MODEL_SERVICE_WARNING",
          ),
        ).toBe(false);
        const recoveredSettings = decodeOmoSettings(recovered[instanceId]!.config);
        expect(recoveredSettings.modelServiceWarning).toBeUndefined();
        expect(recoveredSettings.agentModels).toEqual({ oracle: "cox/Vendor/Exact" });
        const recoveredSnapshot = yield* initialOmoSnapshot({
          ...recoveredSettings,
          enabled: true,
        });
        expect(recoveredSnapshot.enabled).toBe(true);
        expect(recoveredSnapshot.models.map((model) => model.slug)).toEqual(["cox/Vendor/Exact"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a bound Oh My Pi provider enabled after a stale model-service warning is removed",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omp" });
        const fs = yield* FileSystem.FileSystem;
        const stale = yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.materialized[instanceId]!,
            config: {
              ...record(h.materialized[instanceId]!.config),
              modelServiceWarning: "stale binding warning",
            },
          },
        });
        const config = record(stale[instanceId]!.config);
        expect(stale[instanceId]?.enabled).toBe(true);
        expect(Object.hasOwn(config, "modelServiceWarning")).toBe(false);
        expect(OmpDriver.configSchema).toBe(OmpSettings);
        const decoded = decodeOmpSettings(stale[instanceId]!.config);
        expect(decoded.modelServiceWarning).toBeUndefined();
        expect(decoded.provider).toBe("cox");
        expect(decoded.model).toBe("Vendor/Exact");
        expect(decoded.customModels).toEqual([
          expect.objectContaining({ slug: "cox/Vendor/Exact", name: "Exact" }),
        ]);
        const snapshot = yield* buildInitialOmpProviderSnapshot({ ...decoded, enabled: true });
        expect(snapshot.enabled).toBe(true);
        expect(snapshot.models.map((model) => model.slug)).toEqual(["cox/Vendor/Exact"]);
        expect(
          parseYaml(yield* fs.readFileString(String(decoded.agentDir) + "/models.yml")),
        ).toMatchObject({
          providers: { cox: { models: [{ id: "Vendor/Exact" }] } },
        });
      }).pipe(Effect.scoped),
  );

  it.effect("removes Pi Responses compatibility when the service switches protocols", () =>
    Effect.gen(function* () {
      const h = yield* harness({ driver: "pi", protocol: "openai-responses" });
      const fs = yield* FileSystem.FileSystem;
      const file = String(h.config.agentDir) + "/models.json";
      expect(JSON.parse(yield* fs.readFileString(file)).providers.cox.compat).toEqual({
        supportsStrictMode: true,
      });
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      yield* h.settings.updateSettings({
        modelServices: { [serviceId]: { ...current, protocol: "openai-chat" } },
      });
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      const generated = JSON.parse(yield* fs.readFileString(file));
      expect(generated.providers.cox.api).toBe("openai-completions");
      expect(Object.hasOwn(generated.providers.cox, "compat")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["openai-chat", "anthropic-messages", "gemini"] as const)(
    "disables forced tool choice only for rejecting Claude models over %s",
    (protocol) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo", protocol });
        const fs = yield* FileSystem.FileSystem;
        const ids = [
          "claude-opus-5-5",
          "Vendor/claude-sonnet-5.5",
          "claude-fable-5-2",
          "claude-mythos-5-1",
          "claude-opus-5",
          "claude-sonnet-5-55",
          "gpt-6-luna",
        ];
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: { ...current, models: ids.map((id) => ({ id, capabilities: null })) },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ids, defaultModel: "gpt-6-luna" },
          },
        });
        const generated = JSON.parse(
          yield* fs.readFileString(String(h.config.agentDir) + "/models.json"),
        );
        const compat = Object.fromEntries(
          generated.providers.cox.models.map((model: Record<string, unknown>) => [
            model.id,
            model.compat,
          ]),
        );
        const rejected = protocol === "gemini" ? undefined : { supportsForcedToolChoice: false };
        expect(compat).toEqual({
          "claude-opus-5-5": rejected,
          "Vendor/claude-sonnet-5.5": rejected,
          "claude-fable-5-2": rejected,
          "claude-mythos-5-1": rejected,
          "claude-opus-5": undefined,
          "claude-sonnet-5-55": undefined,
          "gpt-6-luna": undefined,
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each(["anthropic-messages", "openai-chat"] as const)(
    "writes OMP adaptive thinking only for adaptive Claude models over %s",
    (protocol) =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omp", protocol });
        const fs = yield* FileSystem.FileSystem;
        const ids = [
          "claude-opus-5-5",
          "Vendor/claude-sonnet-4.6",
          "claude-opus-4-7",
          "claude-haiku-5-5",
          "claude-opus-4-5",
          "claude-sonnet-4-5",
          "gpt-6-luna",
        ];
        const effort = {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          options: [
            { id: "low", label: "low" },
            { id: "max", label: "max" },
          ],
        };
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              models: ids.map((id) => ({
                id,
                capabilities: id === "claude-haiku-5-5" ? null : { optionDescriptors: [effort] },
              })),
            },
          },
        });
        yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            modelService: { serviceId, modelIds: ids, defaultModel: "gpt-6-luna" },
          },
        });
        const generated = parseYaml(
          yield* fs.readFileString(String(h.config.agentDir) + "/models.yml"),
        ) as { providers: { cox: { models: Record<string, unknown>[] } } };
        const thinking = Object.fromEntries(
          generated.providers.cox.models.map((model) => [model.id, model.thinking]),
        );
        const budget = { mode: "effort", efforts: ["low", "max"] };
        expect(thinking).toEqual(
          protocol === "anthropic-messages"
            ? {
                "claude-opus-5-5": {
                  mode: "anthropic-adaptive",
                  efforts: ["low", "max"],
                  supportsDisplay: true,
                },
                "Vendor/claude-sonnet-4.6": { mode: "anthropic-adaptive", efforts: ["low", "max"] },
                "claude-opus-4-7": {
                  mode: "anthropic-adaptive",
                  efforts: ["low", "max"],
                  supportsDisplay: true,
                },
                "claude-haiku-5-5": {
                  mode: "anthropic-adaptive",
                  efforts: ["low", "medium", "high"],
                  supportsDisplay: true,
                },
                "claude-opus-4-5": budget,
                "claude-sonnet-4-5": budget,
                "gpt-6-luna": budget,
              }
            : {
                "claude-opus-5-5": budget,
                "Vendor/claude-sonnet-4.6": budget,
                "claude-opus-4-7": budget,
                "claude-haiku-5-5": undefined,
                "claude-opus-4-5": budget,
                "claude-sonnet-4-5": budget,
                "gpt-6-luna": budget,
              },
        );
      }).pipe(Effect.scoped),
  );

  it.effect("preserves Pi Responses strict flags and optional tool arguments on the wire", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        driver: "pi",
        protocol: "openai-responses",
        maxOutputTokens: null,
        respond: () => Response.json({ id: "offline", status: "completed", output: [] }),
      });
      const parameters = {
        type: "object",
        properties: { environmentId: { type: "string" }, search: { type: "string" } },
        required: [],
        additionalProperties: false,
      };
      const body = {
        model: "Vendor/Exact",
        input: "Read the current environment without specifying optional arguments.",
        tools: [
          { type: "function", name: "cox_environment_read", parameters, strict: false },
          {
            type: "function",
            name: "strict_tool",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
              additionalProperties: false,
            },
            strict: true,
          },
        ],
      };
      expect((yield* h.invoke("/v1/responses", body)).status).toBe(200);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]?.url).toBe("https://upstream.test/v1/responses");
      const outgoing = h.calls[0]!.body;
      if (outgoing._tag !== "Uint8Array") throw new Error("Expected JSON bytes");
      expect(JSON.parse(new TextDecoder().decode(outgoing.body))).toEqual(body);
      expect(parameters.required).toEqual([]);
    }).pipe(Effect.scoped),
  );
  it.effect.each([
    {
      protocol: "anthropic-messages",
      path: "/v1/messages",
      message: "prompt is too long: 70000 tokens > 64000 maximum",
    },
    { protocol: "openai-responses", path: "/v1/responses", message: "maximum context length" },
    { protocol: "openai-chat", path: "/v1/chat/completions", message: "maximum context length" },
    {
      protocol: "gemini",
      path: "/v1beta/models/Vendor%2FExact:generateContent",
      message: "The input token count exceeds the maximum number of tokens allowed",
    },
  ] as const)(
    "returns client-recognized context overflow for $protocol",
    ({ protocol, path, message }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol,
          respond: () =>
            Response.json(
              {
                error: {
                  type: "invalid_request_error",
                  message: "prompt is too long: 70000 tokens > 64000 maximum",
                },
              },
              { status: 400 },
            ),
        });
        const result = yield* h.invoke(path, {
          model: "Vendor/Exact",
          messages: [],
          input: "hello",
        });
        expect(result.status).toBe(400);
        const error = record(JSON.parse(result.text)).error;
        expect(record(error).message).toContain(message);
        if (protocol.startsWith("openai"))
          expect(record(error).code).toBe("context_length_exceeded");
        if (protocol === "anthropic-messages") expect(JSON.parse(result.text).type).toBe("error");
        if (protocol === "gemini")
          expect(record(error)).toMatchObject({ code: 400, status: "INVALID_ARGUMENT" });
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );
  it.effect.each(["context_length_exceeded", "invalid_prompt", "content_policy_violation"])(
    "returns HTTP 400 for pre-output stream error %s",
    (code) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          respond: () =>
            new Response(sseFrame({ type: "error", code, message: "private-upstream-key" }), {
              headers: { "content-type": "text/event-stream" },
            }),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "hello",
          stream: true,
        });
        expect(result.status).toBe(400);
        expect(result.text).not.toContain("private-upstream-key");
      }).pipe(Effect.scoped),
  );
  it.effect.each([
    {
      first: { type: "error", code: "server_error", message: "synthetic" },
      second: {
        type: "response.failed",
        response: { status: "failed", error: { code: "server_error" } },
      },
    },
    {
      first: {
        type: "response.failed",
        response: { status: "failed", error: { code: "server_error" } },
      },
      second: { type: "error", code: "server_error", message: "synthetic" },
    },
  ])(
    "keeps the first upstream failure when one chunk repeats it ($first.type)",
    ({ first, second }) =>
      Effect.gen(function* () {
        const h = yield* harness({
          protocol: "openai-responses",
          respond: () =>
            new Response(sseFrame(first) + sseFrame(second), {
              headers: { "content-type": "text/event-stream" },
            }),
        });
        const result = yield* h.invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "hello",
          stream: true,
        });
        expect(result.status).toBe(502);
        expect(JSON.parse(result.text).error).toMatchObject({
          code: "server_error",
          source: "upstream",
        });
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );
  it.effect.each([
    { path: "/v1/messages", expected: { type: "authentication_error" }, top: "error" },
    {
      path: "/v1beta/models/Vendor%2FExact:generateContent",
      expected: { code: 401, status: "UNAUTHENTICATED" },
      top: undefined,
    },
  ])("uses incoming error envelope for unauthenticated $path", ({ path, expected, top }) =>
    Effect.gen(function* () {
      const h = yield* harness();
      const result = yield* h.invoke(path, {}, { authorization: "Bearer invalid" });
      expect(result.status).toBe(401);
      expect(JSON.parse(result.text)).toMatchObject({
        ...(top ? { type: top } : {}),
        error: expected,
      });
    }).pipe(Effect.scoped),
  );
  it.effect("classifies successful non-JSON upstream bodies without retrying", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        respond: () =>
          new Response("<html>private-upstream-key</html>", {
            headers: { "content-type": "text/html" },
          }),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [],
      });
      expect(result.status).toBe(502);
      expect(JSON.parse(result.text).error.code).toBe("upstream_invalid_response");
      expect(result.text).not.toContain("private-upstream-key");
    }).pipe(Effect.scoped),
  );
  it.effect("retries converted requests after hosted tools are removed", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const failed = yield* Deferred.make<void>();
      const h = yield* harness({
        recovery: { retryEnabled: true, maxAttempts: 2 },
        respond: () => {
          Deferred.doneUnsafe(failed, Effect.void);
          return ++attempts === 1
            ? Response.json({ error: { type: "server_error" } }, { status: 503 })
            : Response.json({
                choices: [
                  { message: { role: "assistant", content: "recovered" }, finish_reason: "stop" },
                ],
              });
        },
      });
      const fiber = yield* h
        .invoke("/v1/responses", {
          model: "Vendor/Exact",
          input: "hello",
          tools: [{ type: "web_search" }],
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(failed);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
  it.effect.each(["/v1/messages", "/v1/responses"])(
    "preserves one terminal upstream error for %s",
    (path) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const encoder = new TextEncoder();
        const h = yield* harness({
          protocol: "anthropic-messages",
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  controller = output;
                  Deferred.doneUnsafe(ready, Effect.void);
                  output.enqueue(
                    encoder.encode(
                      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_test","type":"message","role":"assistant","content":[],"model":"Vendor/Exact","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
                    ),
                  );
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const fiber = yield* h
          .invoke(path, { model: "Vendor/Exact", messages: [], input: "hello", stream: true })
          .pipe(Effect.forkChild);
        yield* Deferred.await(ready);
        yield* TestClock.adjust("1 second");
        if (!controller) throw new Error("Missing stream controller");
        controller.enqueue(
          encoder.encode(
            'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
          ),
        );
        yield* TestClock.adjust("1 second");
        if (path === "/v1/messages")
          controller.error(new Error("upstream disconnected after its error"));
        else controller.close();
        const result = yield* Fiber.join(fiber);
        expect(result.text.match(/event: error/g)).toHaveLength(1);
        expect(result.text).toContain("overloaded_error");
        expect(result.text).not.toContain("cox_model_service_incomplete_stream");
      }).pipe(Effect.scoped),
  );
  it.effect.each(["done", "trailing-data", "disconnect"])(
    "preserves a Chat tool-call error without replaying the request (%s)",
    (ending) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const encoder = new TextEncoder();
        const h = yield* harness({
          protocol: "openai-chat",
          recovery: { retryEnabled: true, retryToolRequests: true, maxAttempts: 3 },
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(output) {
                  controller = output;
                  Deferred.doneUnsafe(ready, Effect.void);
                  output.enqueue(
                    encoder.encode(
                      chatStreamFrame({
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_eval",
                            type: "function",
                            function: { name: "eval", arguments: '{"code":"1 + 1"}' },
                          },
                        ],
                      }),
                    ),
                  );
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        });
        const fiber = yield* h
          .invoke("/v1/chat/completions", {
            model: "Vendor/Exact",
            messages: [{ role: "user", content: "Evaluate an expression" }],
            stream: true,
            tools: [
              {
                type: "function",
                function: {
                  name: "eval",
                  parameters: { type: "object", properties: { code: { type: "string" } } },
                },
              },
            ],
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(ready);
        yield* TestClock.adjust("1 second");
        if (!controller) throw new Error("Missing stream controller");
        controller.enqueue(
          encoder.encode(sseFrame({ error: { message: "malformed_function_call" } })),
        );
        yield* TestClock.adjust("1 second");
        if (ending === "disconnect") controller.error(new Error("upstream disconnected"));
        else {
          controller.enqueue(
            encoder.encode(
              ending === "done"
                ? "data: [DONE]\n\n"
                : sseFrame({ choices: [], usage: { completion_tokens: 0 } }),
            ),
          );
          controller.close();
        }
        const result = yield* Fiber.join(fiber);
        expect(result.text).toContain("call_eval");
        expect(result.text.match(/malformed_function_call/g)).toHaveLength(1);
        expect(result.text).not.toContain("cox_model_service_incomplete_stream");
        expect(h.calls).toHaveLength(1);
      }).pipe(Effect.scoped),
  );
  it.effect("unions configured and incoming Anthropic betas", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "anthropic-messages",
        respond: (request) =>
          request.headers["anthropic-beta"] === "configured,shared,client"
            ? Response.json({
                type: "message",
                stop_reason: "end_turn",
                content: [{ type: "text", text: "ok" }],
              })
            : Response.json({}, { status: 400 }),
      });
      const current = (yield* h.settings.getSettings).modelServices[serviceId];
      if (!current) throw new Error("Missing service");
      yield* h.settings.updateSettings({
        modelServices: {
          [serviceId]: { ...current, headers: { "anthropic-beta": "configured,shared" } },
        },
      });
      const result = yield* h.invoke(
        "/v1/messages",
        { model: "Vendor/Exact", messages: [] },
        { "anthropic-beta": "shared,client" },
      );
      expect(result.status).toBe(200);
    }).pipe(Effect.scoped),
  );
  it.effect("repairs native Anthropic forced-tool thinking once", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "anthropic-messages",
        recovery: { retryEnabled: true, maxAttempts: 2 },
        respond: (request) =>
          sentBody(request).thinking
            ? Response.json(
                {
                  error: {
                    message: "tool_choice 'specified' is incompatible with thinking enabled",
                  },
                },
                { status: 400 },
              )
            : Response.json({
                type: "message",
                stop_reason: "end_turn",
                content: [{ type: "text", text: "repaired" }],
              }),
      });
      const fiber = yield* h
        .invoke("/v1/messages", {
          model: "Vendor/Exact",
          messages: [],
          thinking: { type: "enabled", budget_tokens: 1000 },
          tool_choice: { type: "any" },
          tools: [{ name: "exec", input_schema: { type: "object" } }],
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(200);
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
  it.effect("returns 413 over real HTTP for oversized request bodies", () =>
    Effect.gen(function* () {
      const h = yield* harness({ protocol: "anthropic-messages" });
      const routes = HttpRouter.add("POST", "/api/model-gateway/v1/messages", h.gateway.handle);
      const services = yield* Layer.build(
        HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const client = Context.get(services, HttpClient.HttpClient);
      const outgoing = yield* HttpClientRequest.bodyJson(
        HttpClientRequest.post("/api/model-gateway/v1/messages").pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${h.token}`),
        ),
        { model: "Vendor/Exact", messages: [], padding: "x".repeat(17 * 1024 * 1024) },
      );
      const response = yield* client.execute(outgoing);
      expect(response.status).toBe(413);
      expect(yield* response.json).toMatchObject({
        type: "error",
        error: { type: "request_too_large" },
      });
      expect(h.calls).toHaveLength(0);
    }).pipe(Effect.scoped),
  );
  it.effect.each([
    { status: 400, type: "invalid_request_error" },
    { status: 401, type: "authentication_error" },
    { status: 403, type: "permission_error" },
    { status: 404, type: "not_found_error" },
    { status: 413, type: "request_too_large" },
    { status: 429, type: "rate_limit_error" },
    { status: 529, type: "overloaded_error" },
    { status: 500, type: "api_error" },
  ])("preserves Anthropic HTTP error types for $status", ({ status, type }) =>
    Effect.gen(function* () {
      const h = yield* harness({
        protocol: "anthropic-messages",
        respond: () => Response.json({ error: { message: "private-upstream-key" } }, { status }),
      });
      const result = yield* h.invoke("/v1/messages", { model: "Vendor/Exact", messages: [] });
      expect(result.status).toBe(status);
      expect(JSON.parse(result.text)).toMatchObject({
        type: "error",
        error: { type, source: "upstream" },
      });
      expect(result.text).not.toContain("private-upstream-key");
    }).pipe(Effect.scoped),
  );
  it.effect("never retries context overflow when non-transient retries are enabled", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        recovery: { retryEnabled: true, retryNonTransientErrors: true, maxAttempts: 2 },
        respond: () =>
          Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 }),
      });
      const fiber = yield* h
        .invoke("/v1/chat/completions", { model: "Vendor/Exact", messages: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.status).toBe(400);
      expect(h.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "falls back pre-output from Responses/Anthropic to Chat on unsupported upstream endpoints without treating 401/403/429 as protocol errors",
    () =>
      Effect.gen(function* () {
        const gpt = yield* harness({
          modelId: "gpt-6.1-sol",
          protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
          respond: (request) =>
            request.url.endsWith("/v1/responses")
              ? Response.json(
                  { error: { message: "Invalid URL (POST /v1/responses)" } },
                  { status: 404 },
                )
              : Response.json({
                  id: "chat_fallback_ok",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "gpt fell back to chat" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 },
                }),
        });
        const gptResponse = yield* gpt.invoke("/v1/responses", {
          model: "gpt-6.1-sol",
          input: [{ role: "user", content: "hi" }],
        });
        expect(gptResponse.status).toBe(200);
        expect(JSON.parse(gptResponse.text)).toMatchObject({
          status: "completed",
          output: [{ content: [{ text: "gpt fell back to chat" }] }],
        });
        expect(gpt.calls.map((call) => call.url)).toEqual([
          "https://upstream.test/v1/responses",
          "https://upstream.test/v1/chat/completions",
        ]);

        const other = yield* harness({
          modelId: "deepseek-flash",
          protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
          respond: (request) =>
            request.url.endsWith("/v1/messages")
              ? Response.json(
                  { error: { message: "This channel does not support the /v1/messages endpoint" } },
                  { status: 400 },
                )
              : Response.json({
                  id: "deepseek_chat_ok",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "deepseek fell back to chat" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
                }),
        });
        const otherResponse = yield* other.invoke("/v1/messages", {
          model: "deepseek-flash",
          max_tokens: 64,
          messages: [{ role: "user", content: "hi" }],
        });
        expect(otherResponse.status).toBe(200);
        expect(JSON.parse(otherResponse.text)).toMatchObject({
          type: "message",
          content: [{ type: "text", text: "deepseek fell back to chat" }],
        });
        expect(other.calls.map((call) => call.url)).toEqual([
          "https://upstream.test/v1/messages",
          "https://upstream.test/v1/chat/completions",
        ]);

        for (const nonProtocolStatus of [400, 401, 403, 429] as const) {
          const guarded = yield* harness({
            modelId: "gpt-6.1-sol",
            protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
            respond: () =>
              Response.json(
                {
                  error: {
                    message:
                      nonProtocolStatus === 400 ? "invalid input" : "upstream auth or rate limit",
                  },
                },
                { status: nonProtocolStatus },
              ),
          });
          const rejected = yield* guarded.invoke("/v1/responses", {
            model: "gpt-6.1-sol",
            input: [{ role: "user", content: "hi" }],
          });
          expect(rejected.status).toBe(nonProtocolStatus);
          expect(guarded.calls).toHaveLength(1);
          expect(guarded.calls[0]!.url).toBe("https://upstream.test/v1/responses");
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "materializes defaultReasoning onto customModels, models.json, and OMO fallback settings",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ driver: "omo", protocol: "openai-responses" });
        const fs = yield* FileSystem.FileSystem;
        const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
        yield* h.settings.updateSettings({
          modelServices: {
            [serviceId]: {
              ...current,
              models: [
                {
                  id: "gpt-6.2-sol",
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Reasoning",
                        type: "select",
                        options: [
                          { id: "medium", label: "Medium" },
                          { id: "high", label: "High" },
                          { id: "xhigh", label: "Extra High" },
                        ],
                      },
                    ],
                  },
                },
                {
                  id: "claude-fable-5-2",
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Reasoning",
                        type: "select",
                        options: [
                          { id: "medium", label: "Medium" },
                          { id: "high", label: "High" },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
        const materialized = yield* h.gateway.materialize(yield* h.settings.getSettings, {
          [instanceId]: {
            ...h.instances[instanceId]!,
            config: {
              agentFallbacks: {
                explore: [{ model: "cox/claude-fable-5-2", reasoning: "medium" }],
              },
            },
            modelService: {
              serviceId,
              modelIds: [],
              defaultModel: "gpt-6.2-sol",
              defaultReasoning: "xhigh",
            },
          },
        });
        const omoConfig = materialized[instanceId]!.config as Record<string, unknown>;
        expect(omoConfig.defaultReasoning).toBe("xhigh");
        expect(omoConfig.modelServiceWarning).toBeUndefined();
        const customModels = omoConfig.customModels as Array<{
          slug: string;
          capabilities?: {
            optionDescriptors?: Array<{ currentValue?: string; options?: unknown }>;
          };
        }>;
        expect(customModels[0]?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          currentValue: "xhigh",
          options: [
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra High", isDefault: true },
          ],
        });
        const modelsJson = JSON.parse(
          yield* fs.readFileString(String(omoConfig.agentDir) + "/models.json"),
        );
        expect(modelsJson.providers.cox.models[0]).toMatchObject({
          id: "gpt-6.2-sol",
          defaultThinkingLevel: "xhigh",
        });
        expect(modelsJson.providers.cox.models[1]?.defaultThinkingLevel).toBeUndefined();
        const settingsJson = JSON.parse(
          yield* fs.readFileString(String(omoConfig.agentDir) + "/settings.json"),
        );
        expect(settingsJson.retry.modelFallback).toBe(true);
      }).pipe(Effect.scoped),
  );
  it.effect("resolves canonical, legacy hash and readable alias ids on OpenAI routes", () =>
    Effect.gen(function* () {
      const modelA = "Vendor/Exact";
      const modelB = "hidden";
      const alias = "legacy-readable";
      const binding: ModelServiceBinding = {
        modelIds: [],
        sources: [{ serviceId, modelIds: [modelA, modelB] }],
        defaultModelRef: { serviceId, modelId: modelA },
        legacyAliases: [{ id: alias, model: { serviceId, modelId: modelB } }],
      };
      const h = yield* harness({
        protocol: "openai-responses",
        binding,
        respond: () => Response.json(responsesAnswer),
      });
      const services = (yield* h.settings.getSettings).modelServices;
      const targets = modelServiceTargets(services, binding);
      const targetA = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelA,
      )!;
      const targetB = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelB,
      )!;
      const canonicalA = modelServiceRuntimeId(binding, { serviceId, modelId: modelA });
      const canonicalB = modelServiceRuntimeId(binding, { serviceId, modelId: modelB });
      const oldHashA = targetA.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const oldHashB = targetB.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      expect(canonicalA).toContain("~");
      expect(canonicalB).toBe(alias);
      expect(oldHashA).toBeTruthy();
      expect(oldHashB).toBeTruthy();
      for (const model of [canonicalA, oldHashA, alias, oldHashB]) {
        const response = yield* h.invoke("/v1/responses", { model, input: "hello" });
        expect(response.status).toBe(200);
      }
      expect(h.calls).toHaveLength(4);
      expect(h.calls.map((call) => sentBody(call).model)).toEqual([modelA, modelA, modelB, modelB]);
      const catalog = yield* h.invoke("/v1/models");
      expect(JSON.parse(catalog.text).data.map((entry: { id: string }) => entry.id)).toEqual([
        canonicalA,
        alias,
      ]);
      const unknown = yield* h.invoke("/v1/responses", {
        model: "does-not-exist",
        input: "hello",
      });
      expect(unknown.status).toBe(403);
      expect(h.calls).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.effect("resolves canonical, legacy hash and readable alias ids on Anthropic routes", () =>
    Effect.gen(function* () {
      const modelA = "Vendor/Exact";
      const modelB = "hidden";
      const alias = "legacy-readable";
      const binding: ModelServiceBinding = {
        modelIds: [],
        sources: [{ serviceId, modelIds: [modelA, modelB] }],
        defaultModelRef: { serviceId, modelId: modelA },
        legacyAliases: [{ id: alias, model: { serviceId, modelId: modelB } }],
      };
      const h = yield* harness({
        driver: "claudeAgent",
        protocol: "anthropic-messages",
        binding,
        respond: () =>
          Response.json({
            id: "msg_fixture",
            type: "message",
            role: "assistant",
            model: "upstream-model",
            content: [{ type: "text", text: "answer" }],
            stop_reason: "end_turn",
          }),
      });
      const services = (yield* h.settings.getSettings).modelServices;
      const targets = modelServiceTargets(services, binding);
      const targetA = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelA,
      )!;
      const targetB = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelB,
      )!;
      const canonicalA = modelServiceRuntimeId(binding, { serviceId, modelId: modelA });
      const canonicalB = modelServiceRuntimeId(binding, { serviceId, modelId: modelB });
      const oldHashA = targetA.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const oldHashB = targetB.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const models = [
        [canonicalA, canonicalA],
        [oldHashA, canonicalA],
        [alias, canonicalB],
        [oldHashB, canonicalB],
      ] as const;
      for (const [requested, expectedResponseModel] of models) {
        const response = yield* h.invoke("/v1/messages", {
          model: requested,
          max_tokens: 16,
          messages: [{ role: "user", content: "hello" }],
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text).model).toBe(expectedResponseModel);
      }
      expect(h.calls).toHaveLength(4);
      expect(h.calls.map((call) => sentBody(call).model)).toEqual([modelA, modelA, modelB, modelB]);
      const unknown = yield* h.invoke("/v1/messages", {
        model: "does-not-exist",
        max_tokens: 16,
        messages: [{ role: "user", content: "hello" }],
      });
      expect(unknown.status).toBe(403);
      expect(h.calls).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.effect("resolves canonical, legacy hash and readable alias ids on Gemini routes", () =>
    Effect.gen(function* () {
      const modelA = "Vendor/Exact";
      const modelB = "hidden";
      const alias = "legacy-readable";
      const binding: ModelServiceBinding = {
        modelIds: [],
        sources: [{ serviceId, modelIds: [modelA, modelB] }],
        defaultModelRef: { serviceId, modelId: modelA },
        legacyAliases: [{ id: alias, model: { serviceId, modelId: modelB } }],
      };
      const h = yield* harness({
        driver: "pi",
        protocol: "gemini",
        binding,
        respond: () =>
          Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] }),
      });
      const services = (yield* h.settings.getSettings).modelServices;
      const targets = modelServiceTargets(services, binding);
      const targetA = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelA,
      )!;
      const targetB = targets.find(
        (target) => target.ref.serviceId === serviceId && target.ref.modelId === modelB,
      )!;
      const canonicalA = modelServiceRuntimeId(binding, { serviceId, modelId: modelA });
      const canonicalB = modelServiceRuntimeId(binding, { serviceId, modelId: modelB });
      const oldHashA = targetA.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const oldHashB = targetB.legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const body = { contents: [{ role: "user", parts: [{ text: "hello" }] }] };
      for (const model of [canonicalA, oldHashA, canonicalB, oldHashB]) {
        const response = yield* h.invoke(
          `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          body,
        );
        expect(response.status).toBe(200);
      }
      expect(h.calls).toHaveLength(4);
      expect(
        h.calls.map((call) => new URL(call.url).pathname.split("/").at(-1)?.split(":")[0] ?? ""),
      ).toEqual([encodeURIComponent(modelA), encodeURIComponent(modelA), "hidden", "hidden"]);
      const unknown = yield* h.invoke(
        `/v1beta/models/${encodeURIComponent("does-not-exist")}:generateContent`,
        body,
      );
      expect(unknown.status).toBe(403);
      expect(h.calls).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "codex",
    "claudeAgent",
    "pi",
    "omo",
    "omp",
    "dsh",
    "opencode",
    "antigravity",
    "cursorCli",
    "fx",
  ])("emits canonical readable ids for the %s catalog", (driver) =>
    Effect.gen(function* () {
      const modelId = "Vendor/Exact";
      const instanceIdForDriver = ProviderInstanceId.make(`canonical-${driver}`);
      const binding: ModelServiceBinding = {
        modelIds: [],
        sources: [{ serviceId, modelIds: [modelId] }],
        defaultModelRef: { serviceId, modelId },
      };
      const h = yield* harness({
        driver,
        instanceId: instanceIdForDriver,
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const services = (yield* h.settings.getSettings).modelServices;
      const oldHash = modelServiceTargets(services, binding)[0]!.legacyIds.find((id) =>
        id.startsWith("cox-ms-"),
      )!;
      const migratedBinding: ModelServiceBinding = {
        ...binding,
        legacyAliases: [{ id: oldHash, model: { serviceId, modelId } }],
      };
      const canonical = modelServiceRuntimeId(migratedBinding, { serviceId, modelId });
      const migratedTarget = modelServiceTargets(services, migratedBinding)[0]!;
      expect(canonical).toBe(migratedTarget.id);
      expect(migratedTarget.legacyIds).toContain(oldHash);
      expect(canonical).not.toBe(oldHash);
      const materialized = yield* h.gateway.materialize(yield* h.settings.getSettings, {
        [instanceIdForDriver]: {
          ...h.instances[instanceIdForDriver]!,
          modelService: migratedBinding,
        },
      });
      const config = record(materialized[instanceIdForDriver]!.config);
      const environment = Object.fromEntries(
        (materialized[instanceIdForDriver]!.environment ?? []).map((entry) => [
          entry.name,
          entry.value,
        ]),
      );
      const customModelSlugs = (config.customModels as ReadonlyArray<{ slug: string }>).map(
        (model) => model.slug,
      );
      const coxSlug = `cox/${canonical}`;
      if (driver === "codex") {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const catalog = JSON.parse(
          yield* fs.readFileString(
            `${serverConfig.baseDir}/model-services/runtime/${instanceIdForDriver}/codex-models.json`,
          ),
        );
        expect(catalog.models.map((model: { slug: string }) => model.slug)).toEqual([canonical]);
        expect(String(config.launchArgs)).toContain(canonical);
        expect(String(config.launchArgs)).not.toContain(oldHash);
        expect(customModelSlugs).toEqual([canonical]);
      }
      if (driver === "claudeAgent") {
        for (const name of [
          "ANTHROPIC_MODEL",
          "ANTHROPIC_DEFAULT_SONNET_MODEL",
          "ANTHROPIC_DEFAULT_OPUS_MODEL",
          "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        ])
          expect(environment[name]).toBe(canonical);
        expect(customModelSlugs).toEqual([canonical]);
      }
      if (driver === "pi" || driver === "omo") {
        const catalog = JSON.parse(
          yield* fs.readFileString(String(config.agentDir) + "/models.json"),
        );
        expect(catalog.providers.cox.models.map((model: { id: string }) => model.id)).toEqual([
          canonical,
        ]);
        expect(config.model).toBe(canonical);
        expect(customModelSlugs).toEqual([coxSlug]);
        expect(JSON.stringify(catalog)).not.toContain(oldHash);
        if (driver === "omo") {
          expect(config.modelServiceUpstreamIds).toEqual({ [coxSlug]: modelId });
          expect(JSON.stringify(config.modelServiceUpstreamIds)).not.toContain(oldHash);
        }
      }
      if (driver === "omp") {
        const catalog = parseYaml(
          yield* fs.readFileString(String(config.agentDir) + "/models.yml"),
        ) as { providers: { cox: { models: Array<{ id: string }> } } };
        expect(catalog.providers.cox.models.map((model) => model.id)).toEqual([canonical]);
        expect(config.model).toBe(canonical);
        expect(customModelSlugs).toEqual([coxSlug]);
        expect(yield* fs.readFileString(String(config.agentDir) + "/models.yml")).not.toContain(
          oldHash,
        );
      }
      if (driver === "dsh") {
        const patchText = yield* fs.readFileString(String(config.modelServicePatch));
        const rows = parseYaml(patchText) as Array<Record<string, unknown>>;
        const route = record(record(record(rows[0]!.config).providers).cox);
        const models = route.models as ReadonlyArray<{ id: string }>;
        expect(models.map((model) => model.id)).toEqual([canonical]);
        expect(rows[1]!.config).toEqual({ provider: "cox", model: canonical });
        expect(customModelSlugs).toEqual([coxSlug]);
        expect(patchText).not.toContain(oldHash);
      }
      if (driver === "opencode") {
        const generated = JSON.parse(String(environment.OPENCODE_CONFIG_CONTENT));
        expect(Object.keys(generated.provider.cox.models)).toEqual([canonical]);
        expect(generated.model).toBe(coxSlug);
        expect(generated.small_model).toBe(coxSlug);
        expect(String(environment.OPENCODE_CONFIG_CONTENT)).not.toContain(oldHash);
      }
      if (driver === "antigravity") {
        expect(environment.AGY_LLM_GATEWAY_MODELS).toBe(canonical);
        expect(customModelSlugs).toEqual([canonical]);
      }
      if (driver === "cursorCli") {
        const generated = parseToml(
          yield* fs.readFileString(String(environment.GROK_HOME) + "/config.toml"),
        ) as { models: { default: string }; model: Record<string, unknown> };
        expect(generated.models.default).toBe(canonical);
        expect(Object.keys(generated.model)).toEqual([canonical]);
      }
      if (driver === "fx") {
        const generated = JSON.parse(
          yield* fs.readFileString(String(environment.FX_HOME) + "/settings.json"),
        );
        expect(generated.models).toEqual({ cox: canonical });
        expect(Object.keys(generated.providers.cox.model_metadata)).toEqual([canonical]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("replaces Cox-owned OMP auto roles using legacy hashes with canonical ids", () =>
    Effect.gen(function* () {
      const haiku = "claude-haiku-4-5";
      const fable = "claude-fable-5-2";
      const binding = ompBinding([serviceId], { serviceId, modelId: fable });
      const h = yield* harness({
        driver: "omp",
        instanceId: ProviderInstanceId.make("omp-auto-role-migration"),
        services: { [serviceId]: ompRoleService("Shared test", [haiku, fable]) },
        binding,
      });
      const fs = yield* FileSystem.FileSystem;
      const services = (yield* h.settings.getSettings).modelServices;
      const targets = modelServiceTargets(services, binding);
      const haikuHash = targets
        .find((target) => target.ref.modelId === haiku)!
        .legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const fableHash = targets
        .find((target) => target.ref.modelId === fable)!
        .legacyIds.find((id) => id.startsWith("cox-ms-"))!;
      const oldHaikuSlug = `cox/${haikuHash}`;
      const oldFableSlug = `cox/${fableHash}`;
      const configPath = String(h.config.agentDir) + "/config.yml";
      yield* fs.writeFileString(
        configPath,
        JSON.stringify({
          theme: "fixture",
          modelRoles: { smol: oldHaikuSlug, slow: oldFableSlug },
          coxModelServiceAutoRoles: { smol: oldHaikuSlug, slow: oldFableSlug },
        }),
      );
      yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
      const text = yield* fs.readFileString(configPath);
      const config = parseYaml(text) as {
        theme?: string;
        modelRoles?: Record<string, string>;
        coxModelServiceAutoRoles?: Record<string, string>;
      };
      const haikuSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: haiku })}`;
      const fableSlug = `cox/${modelServiceRuntimeId(binding, { serviceId, modelId: fable })}`;
      expect(config.theme).toBe("fixture");
      expect(config.modelRoles).toEqual({ smol: haikuSlug, slow: fableSlug });
      expect(config.coxModelServiceAutoRoles).toEqual({ smol: haikuSlug, slow: fableSlug });
      expect(text).not.toContain(oldHaikuSlug);
      expect(text).not.toContain(oldFableSlug);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["pi", "omo"])(
    "updates a stale Cox default model id in the %s runtime settings",
    (driver) =>
      Effect.gen(function* () {
        const modelId = "Vendor/Exact";
        const binding: ModelServiceBinding = {
          modelIds: [],
          sources: [{ serviceId, modelIds: [modelId] }],
          defaultModelRef: { serviceId, modelId },
        };
        const h = yield* harness({ driver, binding });
        const fs = yield* FileSystem.FileSystem;
        const settingsPath = String(h.config.agentDir) + "/settings.json";
        const services = (yield* h.settings.getSettings).modelServices;
        const oldHash = modelServiceTargets(services, binding)[0]!.legacyIds.find((id) =>
          id.startsWith("cox-ms-"),
        )!;
        const existing = JSON.parse(yield* fs.readFileString(settingsPath));
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            ...existing,
            theme: "fixture",
            defaultProvider: "cox",
            defaultModel: oldHash,
          }),
        );
        yield* h.gateway.materialize(yield* h.settings.getSettings, h.instances);
        const updated = JSON.parse(yield* fs.readFileString(settingsPath));
        expect(updated.theme).toBe("fixture");
        expect(updated.defaultProvider).toBe("cox");
        expect(updated.defaultModel).toBe(modelServiceRuntimeId(binding, { serviceId, modelId }));
        expect(updated.retry.enabled).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect("replays an identical buffered request once after a dynamic route 401", () =>
    Effect.gen(function* () {
      const routes: PreparedRoute[] = [
        {
          baseUrl: "https://route-one.test/v1",
          headers: {
            authorization: "Bearer dynamic-token-one",
            "x-dynamic": "dynamic-header-one",
          },
        },
        {
          baseUrl: "https://route-two.test/v1",
          headers: {
            authorization: "Bearer dynamic-token-two",
            "x-dynamic": "dynamic-header-two",
          },
        },
      ];
      const prepared: PrepareInput[] = [];
      const host = pluginHost((input) => {
        prepared.push(input);
        return Effect.succeed(routes[prepared.length - 1]!);
      });
      let upstreamCalls = 0;
      const h = yield* harness({
        service: dynamicService({ maxAttempts: 1, retryEnabled: true }),
        plugins: host,
        respond: (request) => {
          upstreamCalls += 1;
          if (upstreamCalls === 1)
            return Response.json(
              {
                error: {
                  message: "expired dynamic-token-one",
                  request_id: "req_dynamic-token-one",
                },
              },
              { status: 401 },
            );
          expect(request.url).toBe("https://route-two.test/v1/chat/completions");
          return Response.json({
            id: "chat-replay",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "replayed" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          });
        },
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [{ role: "user", content: "hello" }],
      });
      expect(result.status).toBe(200);
      expect(result.text).toContain("replayed");
      expect(h.calls).toHaveLength(2);
      expect(prepared).toHaveLength(2);
      expect(prepared[0]?.previous).toBeUndefined();
      expect(prepared[1]?.previous).toBe(routes[0]);
      expect(prepared[1]?.protocol).toBe("openai-chat");
      expect(prepared[1]?.attempt).toBe(1);
      expect(h.calls[0]!.url).toBe("https://route-one.test/v1/chat/completions");
      expect(h.calls[1]!.url).toBe("https://route-two.test/v1/chat/completions");
      expect(h.calls[0]!.headers.authorization).toBe("Bearer dynamic-token-one");
      expect(h.calls[1]!.headers.authorization).toBe("Bearer dynamic-token-two");
      const firstBody = h.calls[0]!.body;
      const secondBody = h.calls[1]!.body;
      if (firstBody._tag !== "Uint8Array" || secondBody._tag !== "Uint8Array")
        throw new Error("Expected JSON bytes");
      expect([...secondBody.body]).toEqual([...firstBody.body]);
    }).pipe(Effect.scoped),
  );

  it.effect("replays a dynamic route 401 without draining its rejected response body", () =>
    Effect.gen(function* () {
      let upstreamCalls = 0;
      const host = pluginHost((input) =>
        Effect.succeed(
          input.previous === undefined
            ? {
                baseUrl: "https://unread-route-one.test/v1",
                headers: { authorization: "Bearer unread-token-one" },
              }
            : {
                baseUrl: "https://unread-route-two.test/v1",
                headers: { authorization: "Bearer unread-token-two" },
              },
        ),
      );
      const h = yield* harness({
        service: dynamicService({ maxAttempts: 1, retryEnabled: true }),
        plugins: host,
        respond: () => {
          upstreamCalls += 1;
          if (upstreamCalls === 1)
            return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
              status: 401,
              headers: { "content-type": "application/json" },
            });
          return Response.json({
            id: "chat-unread-replay",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "replayed without draining" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          });
        },
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [{ role: "user", content: "hello" }],
      });
      expect(result.status).toBe(200);
      expect(result.text).toContain("replayed without draining");
      expect(h.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("bounds dynamic route refresh and redacts dynamic headers from errors and logs", () =>
    withGatewayDiagnostics((messages) =>
      Effect.gen(function* () {
        const tokens = [
          "req_dynamic-token-one",
          "req_dynamic-token-two",
          "req_dynamic-token-three",
        ];
        const prepared: PrepareInput[] = [];
        const host = pluginHost((input) => {
          prepared.push(input);
          const token = tokens[Math.min(prepared.length - 1, tokens.length - 1)]!;
          return Effect.succeed({
            baseUrl: `https://route-${prepared.length}.test/v1`,
            headers: {
              authorization: `Bearer ${token}`,
              "x-dynamic": `dynamic-header-${prepared.length}`,
            },
          });
        });
        let upstreamCalls = 0;
        const h = yield* harness({
          service: dynamicService({ maxAttempts: 1, retryEnabled: true, hedgeEnabled: true }),
          plugins: host,
          respond: () => {
            upstreamCalls += 1;
            const token = tokens[Math.min(upstreamCalls - 1, tokens.length - 1)]!;
            return Response.json(
              {
                error: {
                  message: `private ${token} dynamic-header-${upstreamCalls}`,
                  request_id: token,
                  code: "invalid_api_key",
                },
              },
              { status: 401 },
            );
          },
        });
        const result = yield* h.invoke("/v1/chat/completions", {
          model: "Vendor/Exact",
          messages: [{ role: "user", content: "hello" }],
        });
        expect(result.status).toBe(401);
        expect(h.calls).toHaveLength(2);
        expect(prepared).toHaveLength(2);
        expect(prepared[1]?.previous).toBeDefined();
        const serializedLogs = JSON.stringify(messages);
        for (const token of tokens.slice(0, 2)) {
          expect(result.text).not.toContain(token);
          expect(serializedLogs).not.toContain(token);
        }
        for (const header of ["dynamic-header-1", "dynamic-header-2"]) {
          expect(result.text).not.toContain(header);
          expect(serializedLogs).not.toContain(header);
        }
      }),
    ),
  );

  it.effect("prepares a dynamic streaming route once for the whole response", () =>
    Effect.gen(function* () {
      const prepared: PrepareInput[] = [];
      const host = pluginHost((input) => {
        prepared.push(input);
        return Effect.succeed({
          baseUrl: "https://stream-route.test/v1",
          headers: { authorization: "Bearer stream-token" },
        });
      });
      const frames = [
        chatStreamFrame({ role: "assistant", content: "one" }),
        chatStreamFrame({ content: " two" }),
        chatStreamFrame({ content: " three" }),
        chatStreamFrame({}, "stop"),
        "data: [DONE]\n\n",
      ];
      const encoder = new TextEncoder();
      const h = yield* harness({
        service: dynamicService(),
        plugins: host,
        respond: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                for (const frame of frames) controller.enqueue(encoder.encode(frame));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      });
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        stream: true,
        messages: [{ role: "user", content: "hello" }],
      });
      expect(result.status).toBe(200);
      expect(result.text).toContain("data: [DONE]");
      expect(h.calls).toHaveLength(1);
      expect(prepared).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses restricted dynamic routes outside allowed upstream URLs", () =>
    Effect.gen(function* () {
      const prepared: PrepareInput[] = [];
      const host = pluginHost((input) => {
        prepared.push(input);
        return Effect.succeed({
          baseUrl: "http://192.0.2.1/v1",
          headers: { authorization: "Bearer forbidden-route-token" },
        });
      });
      const h = yield* harness({ service: dynamicService(), plugins: host });
      const configured = h.instances[h.instanceId]!;
      yield* h.settings.updateSettings({
        providerInstances: { [h.instanceId]: configured },
      });
      const error = yield* h.gateway
        .generate({
          selection: {
            instanceId: h.instanceId,
            model: modelServiceRuntimeId(configured.modelService!, {
              serviceId,
              modelId: "Vendor/Exact",
            }),
          },
          serviceId,
          modelId: "Vendor/Exact",
          serviceRevision: 0,
          protocol: "openai-chat",
          body: {
            model: "Vendor/Exact",
            messages: [{ role: "user", content: "hello" }],
            stream: false,
          },
        })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelServiceError);
      expect(error.status).toBe(503);
      expect(h.calls).toHaveLength(0);
      expect(prepared).toHaveLength(1);
      expect(prepared[0]).toMatchObject({
        serviceId,
        modelId: "Vendor/Exact",
        protocol: "openai-chat",
        attempt: 1,
      });
      expect(prepared[0]?.previous).toBeUndefined();
      expect(prepared[0]?.service).toEqual(
        (yield* h.settings.getSettings).modelServices[serviceId],
      );
      expect(JSON.stringify(error)).not.toContain("forbidden-route-token");
    }).pipe(Effect.scoped),
  );

  it.effect("does not replay a dynamic 401 after the service is revoked", () =>
    Effect.gen(function* () {
      let upstreamCalls = 0;
      let revoke: Effect.Effect<void, never, never> | undefined;
      const host = pluginHost((input) =>
        Effect.gen(function* () {
          if (input.previous === undefined)
            return {
              baseUrl: "https://revoke-one.test/v1",
              headers: { authorization: "Bearer revoke-token-one" },
            };
          if (revoke !== undefined) yield* revoke;
          return {
            baseUrl: "https://revoke-two.test/v1",
            headers: { authorization: "Bearer revoke-token-two" },
          };
        }),
      );
      const h = yield* harness({
        service: dynamicService({ maxAttempts: 1, retryEnabled: true }),
        plugins: host,
        respond: () => {
          upstreamCalls += 1;
          return Response.json({ error: { code: "invalid_api_key" } }, { status: 401 });
        },
      });
      const current = (yield* h.settings.getSettings).modelServices[serviceId]!;
      revoke = h.settings
        .updateSettings({
          modelServices: { [serviceId]: { ...current, enabled: false } },
        })
        .pipe(Effect.asVoid, Effect.orDie);
      const result = yield* h.invoke("/v1/chat/completions", {
        model: "Vendor/Exact",
        messages: [{ role: "user", content: "hello" }],
      });
      expect(result.status).toBe(503);
      expect(upstreamCalls).toBe(1);
      expect(h.calls).toHaveLength(1);
      expect(result.text).not.toContain("revoke-token-one");
      expect(result.text).not.toContain("revoke-token-two");
    }).pipe(Effect.scoped),
  );
});
