import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_MODEL_SERVICE_RECOVERY,
  ModelServiceConfig,
  ModelServiceError,
  ModelServiceId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelServiceProtocol,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { GatewayGeneration } from "./agentGeneration.ts";
import { make } from "./ModelServiceGateway.ts";

const serviceId = ModelServiceId.make("agent-test");
const instanceId = ProviderInstanceId.make("agent-test-instance");
const modelId = "Vendor/Exact";
const decodeService = Schema.decodeSync(ModelServiceConfig);

const chatAnswer = {
  id: "chat-answer",
  model: modelId,
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "ok" },
      finish_reason: "stop",
    },
  ],
};

const responsesAnswer = {
  id: "responses-answer",
  object: "response",
  status: "completed",
  model: modelId,
  output: [
    {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "ok" }],
    },
  ],
};

function service(
  protocols: readonly [ModelServiceProtocol, ...ReadonlyArray<ModelServiceProtocol>],
  overrides: Partial<Parameters<typeof decodeService>[0]> = {},
) {
  return decodeService({
    name: "Agent test",
    baseUrl: "https://upstream.test/v1",
    apiKey: "private-key",
    protocols: [...protocols],
    models: [{ id: modelId, capabilities: null }],
    recovery: {
      ...DEFAULT_MODEL_SERVICE_RECOVERY,
      retryEnabled: false,
      hedgeEnabled: false,
      maxAttempts: 2,
      budgetMs: 5000,
    },
    ...overrides,
  });
}

function generationOf(
  config: ReturnType<typeof service>,
  protocol: ModelServiceProtocol,
  body: Readonly<Record<string, unknown>>,
  serviceRevision = config.revision,
  pins: { readonly projectId?: ProjectId; readonly endpoint?: string } = {},
): GatewayGeneration {
  return {
    selection: { instanceId, model: modelId },
    serviceId,
    modelId,
    serviceRevision,
    protocol,
    body,
    ...(pins.projectId !== undefined ? { projectId: pins.projectId } : {}),
    ...(pins.endpoint !== undefined ? { endpoint: pins.endpoint } : {}),
  };
}

function gatewayWith(
  config: ReturnType<typeof service>,
  options: {
    readonly respond?: (round: number) => Response;
    readonly instanceEnabled?: boolean;
    readonly projectId?: ProjectId;
    readonly overrideEnabled?: boolean;
  } = {},
) {
  return Effect.gen(function* () {
    const projectId = options.projectId;
    const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
    const http = HttpClient.make((request) => {
      calls.push({
        url: request.url,
        body:
          request.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(request.body.body))
            : undefined,
      });
      return Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          options.respond?.(calls.length) ?? Response.json(chatAnswer),
        ),
      );
    });
    const settings = yield* ServerSettingsService.pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: { [serviceId]: config },
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: options.instanceEnabled ?? true,
              modelService: { serviceId, modelIds: [modelId], defaultModel: modelId },
            },
          },
          ...(projectId !== undefined
            ? {
                projectSettingsOverrides: {
                  [projectId]: {
                    providerInstances: {
                      [instanceId]: { enabled: options.overrideEnabled ?? true },
                    },
                  },
                },
              }
            : {}),
        }),
      ),
    );
    const gateway = yield* make.pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(ServerSettingsService, settings),
    );
    return { gateway, calls };
  });
}

const baseLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "cox-agent-generation-test-",
}).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.layer(baseLayer)("restricted agent generation", (it) => {
  it.effect("validates the current enabled binding and exact revision", () =>
    Effect.gen(function* () {
      const config = service(["openai-chat"]);
      const body = { model: modelId, messages: [{ role: "user", content: "hi" }], stream: false };
      const scenarios = [
        {
          config,
          instanceEnabled: true,
          revision: config.revision + 1,
        },
        {
          config: service(["openai-chat"], { revision: 3 }),
          instanceEnabled: true,
          revision: 2,
        },
        {
          config: service(["openai-chat"], { enabled: false }),
          instanceEnabled: true,
          revision: config.revision,
        },
        {
          config,
          instanceEnabled: false,
          revision: config.revision,
        },
      ];
      for (const scenario of scenarios) {
        const { gateway, calls } = yield* gatewayWith(scenario.config, {
          instanceEnabled: scenario.instanceEnabled,
        });
        const error = yield* gateway
          .generate(generationOf(scenario.config, "openai-chat", body, scenario.revision))
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(ModelServiceError);
        expect(error.status).toBe(503);
        expect(calls).toHaveLength(0);
      }
    }),
  );

  it.effect("routes stateful responses and rejects streaming without sending requests", () =>
    Effect.gen(function* () {
      const config = service(["openai-chat"]);
      const { gateway, calls } = yield* gatewayWith(config);
      const statefulError = yield* gateway
        .generate(
          generationOf(config, "openai-chat", {
            model: modelId,
            messages: [{ role: "user", content: "hi" }],
            previous_response_id: "resp_1",
            stream: false,
          }),
        )
        .pipe(Effect.flip);
      expect(statefulError).toBeInstanceOf(ModelServiceError);
      expect(statefulError.status).toBe(422);
      const streamingError = yield* gateway
        .generate(
          generationOf(config, "openai-chat", {
            model: modelId,
            messages: [{ role: "user", content: "hi" }],
            stream: true,
          }),
        )
        .pipe(Effect.flip);
      expect(streamingError).toBeInstanceOf(ModelServiceError);
      expect(streamingError.status).toBe(400);
      expect(calls).toHaveLength(0);
    }),
  );

  it.effect("retries a retryable upstream failure without hedging", () =>
    Effect.gen(function* () {
      const config = service(["openai-chat"], {
        recovery: {
          ...DEFAULT_MODEL_SERVICE_RECOVERY,
          retryEnabled: true,
          hedgeEnabled: true,
          hedgeDelayMs: 100,
          maxAttempts: 4,
          budgetMs: 5000,
        },
      });
      const { gateway, calls } = yield* gatewayWith(config, {
        respond: (round) =>
          round === 1
            ? Response.json({ error: { message: "temporarily busy" } }, { status: 503 })
            : Response.json(chatAnswer),
      });
      const pending = yield* gateway
        .generate(
          generationOf(config, "openai-chat", {
            model: modelId,
            messages: [{ role: "user", content: "hi" }],
            stream: false,
          }),
        )
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      const reply = yield* Fiber.join(pending);
      expect(calls).toHaveLength(2);
      expect(calls.every((call) => call.url.endsWith("/chat/completions"))).toBe(true);
      expect(reply.status).toBe(200);
      expect(reply.code).toBeUndefined();
      expect(reply.body).toEqual(chatAnswer);
    }),
  );

  it.effect("falls back to another compatible protocol and bridges the exchange", () =>
    Effect.gen(function* () {
      const config = service(["openai-responses", "openai-chat"]);
      const { gateway, calls } = yield* gatewayWith(config, {
        respond: (round) =>
          round === 1
            ? Response.json({ error: { message: "not found" } }, { status: 404 })
            : Response.json(responsesAnswer),
      });
      const reply = yield* gateway.generate(
        generationOf(config, "openai-chat", {
          model: modelId,
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 32,
          stream: false,
        }),
      );
      expect(calls).toHaveLength(2);
      expect(calls[0]!.url.endsWith("/chat/completions")).toBe(true);
      expect(calls[1]!.url.endsWith("/responses")).toBe(true);
      expect(reply.status).toBe(200);
      expect(JSON.stringify(reply.body)).toContain("ok");
    }),
  );

  it.effect("reports compatibility, malformed, limited and incomplete responses", () =>
    Effect.gen(function* () {
      const config = service(["openai-responses"]);
      const compatibility = yield* gatewayWith(config, {
        respond: () =>
          Response.json(
            {
              error: {
                message: "Unsupported parameter: reasoning is not supported with this model.",
                param: "reasoning",
              },
            },
            { status: 400 },
          ),
      });
      const rejected = yield* compatibility.gateway.generate(
        generationOf(config, "openai-responses", {
          model: modelId,
          input: "hi",
          text: { format: { type: "json_object" } },
          reasoning: { effort: "low" },
          stream: false,
        }),
      );
      expect(compatibility.calls).toHaveLength(1);
      expect(rejected.status).toBe(400);
      expect(rejected.unsupported).toEqual(["reasoning"]);
      const malformed = yield* gatewayWith(config, {
        respond: () => new Response("{", { status: 200 }),
      }).pipe(
        Effect.flatMap(({ gateway }) =>
          gateway.generate(
            generationOf(config, "openai-responses", {
              model: modelId,
              input: "hi",
              stream: false,
            }),
          ),
        ),
      );
      expect(malformed.code).toBe("json_parse_error");
      const upstreamError = yield* gatewayWith(config, {
        respond: () => Response.json({ error: { message: "upstream failed" } }),
      }).pipe(
        Effect.flatMap(({ gateway }) =>
          gateway.generate(
            generationOf(config, "openai-responses", {
              model: modelId,
              input: "hi",
              stream: false,
            }),
          ),
        ),
      );
      expect(upstreamError.code).toBe("upstream_error");
      const limited = yield* gatewayWith(config, {
        respond: () => Response.json({ value: "a".repeat(256 * 1024 + 10) }),
      }).pipe(
        Effect.flatMap(({ gateway }) =>
          gateway.generate(
            generationOf(config, "openai-responses", {
              model: modelId,
              input: "hi",
              stream: false,
            }),
          ),
        ),
      );
      expect(limited.code).toBe("response_limit");
      const incomplete = yield* gatewayWith(config, {
        respond: () =>
          Response.json({
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
            output: [],
          }),
      }).pipe(
        Effect.flatMap(({ gateway }) =>
          gateway.generate(
            generationOf(config, "openai-responses", {
              model: modelId,
              input: "hi",
              stream: false,
            }),
          ),
        ),
      );
      expect(incomplete.status).toBe(200);
      expect(incomplete.code).toBeUndefined();
      expect(incomplete.body).toEqual({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
      });
    }),
  );

  it.effect("honors project instance overrides and endpoint pins", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("agent-project");
      const config = service(["openai-chat"]);
      const body = { model: modelId, messages: [{ role: "user", content: "hi" }], stream: false };
      const allowed = yield* gatewayWith(config, {
        instanceEnabled: false,
        projectId,
        overrideEnabled: true,
      });
      const reply = yield* allowed.gateway.generate(
        generationOf(config, "openai-chat", body, config.revision, {
          projectId,
          endpoint: config.baseUrl,
        }),
      );
      expect(reply.status).toBe(200);
      expect(allowed.calls).toHaveLength(1);
      const denied = yield* gatewayWith(config, {
        instanceEnabled: true,
        projectId,
        overrideEnabled: false,
      });
      const deniedError = yield* denied.gateway
        .generate(generationOf(config, "openai-chat", body, config.revision, { projectId }))
        .pipe(Effect.flip);
      expect(deniedError).toBeInstanceOf(ModelServiceError);
      expect(deniedError.status).toBe(503);
      expect(denied.calls).toHaveLength(0);
      const mismatched = yield* gatewayWith(config, {
        instanceEnabled: true,
        projectId,
        overrideEnabled: true,
      });
      const mismatchError = yield* mismatched.gateway
        .generate(
          generationOf(config, "openai-chat", body, config.revision, {
            projectId,
            endpoint: "https://other.test/v1",
          }),
        )
        .pipe(Effect.flip);
      expect(mismatchError).toBeInstanceOf(ModelServiceError);
      expect(mismatchError.status).toBe(503);
      expect(mismatched.calls).toHaveLength(0);
    }),
  );
});
