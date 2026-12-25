import { describe, expect, it } from "@effect/vitest";
import { ModelServiceConfig, ModelServiceId, type ModelServiceModel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Context from "effect/Context";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  boundModelServiceModels,
  isModelServiceTargetAvailable,
  modelServiceAgentProtocol,
  modelServiceTargets,
  modelServiceUpstreamProtocol,
} from "@t3tools/shared/modelServices";
import {
  discoverModelService,
  fetchModelServiceModels,
  modelServiceEndpoint,
  modelServiceHeaders,
  parseModelServiceModel,
} from "./discovery.ts";
import { ModelServicePlugins } from "./plugins.ts";

const decode = Schema.decodeSync(ModelServiceConfig);
const id = ModelServiceId.make("models-test");
function pluginHost(
  overrides: Partial<ModelServicePlugins["Service"]>,
): ModelServicePlugins["Service"] {
  return {
    manage: () => Effect.die("Unused plugin host method."),
    discover: () => Effect.die("Unused plugin host method."),
    usage: () => Effect.die("Unused plugin host method."),
    prepare: () => Effect.die("Unused plugin host method."),
    ...overrides,
  } as ModelServicePlugins["Service"];
}
const config = (patch: Partial<ModelServiceConfig> = {}): ModelServiceConfig =>
  decode({
    name: "Test service",
    baseUrl: "https://models.test/v1",
    apiKey: "private-test-key",
    protocols: ["openai-chat"],
    ...patch,
  });

describe("model service discovery", () => {
  it.effect.each([false, true])(
    "preserves replay policy overrides across repeated discovery (metadataOnly=%s)",
    (metadataOnly) =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url === "https://models.dev/api.json"
                  ? {
                      fixture: {
                        models: { override: { id: "override", limit: { context: 64000 } } },
                      },
                    }
                  : {
                      data: [
                        { id: "override", encryptedReasoningReplay: "omit" },
                        { id: "new", encryptedReasoningReplay: "omit" },
                      ],
                    },
              ),
            ),
          ),
        );
        for (let refresh = 0; refresh < 2; refresh++) {
          const result = yield* discoverModelService({ serviceId: id, metadataOnly }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          );
          expect(
            result.models.find((model) => model.id === "override")?.encryptedReasoningReplay,
          ).toBe("preserve");
          expect(
            result.models.find((model) => model.id === "missing")?.encryptedReasoningReplay,
          ).toBe("omit");
          expect(
            result.models.find((model) => model.id === "manual")?.encryptedReasoningReplay,
          ).toBe("omit");
          if (!metadataOnly)
            expect(
              result.models.find((model) => model.id === "new")?.encryptedReasoningReplay,
            ).toBeUndefined();
          expect((yield* settings.getSettings).modelServices[id]?.encryptedReasoningReplay).toBe(
            "omit",
          );
        }
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: config({
                encryptedReasoningReplay: "omit",
                models: [
                  {
                    id: "override",
                    capabilities: null,
                    source: "discovered",
                    encryptedReasoningReplay: "preserve",
                  },
                  {
                    id: "missing",
                    capabilities: null,
                    source: "discovered",
                    encryptedReasoningReplay: "omit",
                  },
                  {
                    id: "manual",
                    capabilities: null,
                    source: "manual",
                    encryptedReasoningReplay: "omit",
                  },
                ],
              }),
            },
          }),
        ),
      ),
  );

  it.effect(
    "retains explicit reasoning replay options when the upstream advertises them again",
    () =>
      Effect.gen(function* () {
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url === "https://models.dev/api.json" ? {} : { data: [{ id: "override" }] },
              ),
            ),
          ),
        );
        const result = yield* discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(result.models.find((model) => model.id === "override")).toMatchObject({
          encryptedReasoningReplay: "omit",
          available: true,
        });
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: config({
                models: [
                  {
                    id: "override",
                    encryptedReasoningReplay: "omit",
                    source: "discovered",
                    capabilities: null,
                  },
                ],
              }),
            },
          }),
        ),
      ),
  );
  it.effect("previews advertised models without changing the saved catalog", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const before = (yield* settings.getSettings).modelServices[id];
      let metadataRequests = 0;
      const http = HttpClient.make((request) => {
        if (request.url === "https://models.dev/api.json") metadataRequests++;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              request.url === "https://models.dev/api.json"
                ? {}
                : { data: [{ id: "override" }, { id: "new" }] },
            ),
          ),
        );
      });
      const result = yield* discoverModelService({ serviceId: id, preview: true }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      expect(result.revision).toBe(7);
      expect(result.models.map((model) => model.id)).toEqual(["override", "new"]);
      expect(result.models[0]).toMatchObject({ id: "override", available: true });
      expect(metadataRequests).toBe(0);
      expect((yield* settings.getSettings).modelServices[id]).toEqual(before);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: config({
              revision: 7,
              models: [
                {
                  id: "override",
                  source: "discovered",
                  capabilities: null,
                },
                { id: "missing", source: "discovered", capabilities: null },
                { id: "manual", source: "manual", capabilities: null },
              ],
            }),
          },
        }),
      ),
    ),
  );

  it.effect.each([
    { metadataOnly: false, cleared: false },
    { metadataOnly: true, cleared: false },
    { metadataOnly: false, cleared: true },
    { metadataOnly: true, cleared: true },
  ])(
    "preserves manual reasoning across repeated refreshes with metadataOnly=$metadataOnly and cleared=$cleared",
    ({ metadataOnly, cleared }) => {
      const optionDescriptors = cleared
        ? []
        : [
            {
              id: "reasoningEffort",
              label: "My reasoning levels",
              type: "select" as const,
              currentValue: "ultra",
              options: [
                { id: "high", label: "High" },
                { id: "max", label: "Maximum", description: "Custom maximum" },
                { id: "ultra", label: "Ultra", isDefault: true },
              ],
            },
          ];
      return Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        let upstreamRequests = 0;
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            const metadata = request.url === "https://models.dev/api.json";
            if (!metadata) upstreamRequests++;
            return HttpClientResponse.fromWeb(
              request,
              Response.json(
                metadata
                  ? {
                      openai: {
                        models: {
                          "gpt-test": {
                            id: "gpt-test",
                            limit: { context: 128000 },
                            reasoning_options: [{ type: "effort", values: ["low", "high"] }],
                          },
                        },
                      },
                    }
                  : {
                      data: [
                        { id: "gpt-test", supported_reasoning_efforts: ["medium", "high"] },
                        { id: "new-model" },
                      ],
                    },
              ),
            );
          }),
        );
        for (let refresh = 0; refresh < 2; refresh++) {
          const result = yield* discoverModelService({ serviceId: id, metadataOnly }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          );
          const model = result.models.find((model) => model.id === "gpt-test");
          expect(model?.source).toBe("manual");
          expect(model?.capabilities?.optionDescriptors).toEqual(optionDescriptors);
          expect(model?.capabilities?.contextWindow).toBe(128000);
          const saved = (yield* settings.getSettings).modelServices[id]!;
          expect(saved.models.find((model) => model.id === "gpt-test")).toEqual(model);
          expect(saved.revision).toBe(refresh + 1);
          if (!metadataOnly)
            expect(result.models.some((model) => model.id === "new-model")).toBe(true);
        }
        expect(upstreamRequests).toBe(metadataOnly ? 0 : 2);
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: config({
                models: [{ id: "gpt-test", source: "manual", capabilities: { optionDescriptors } }],
              }),
            },
          }),
        ),
      );
    },
  );

  it.effect("enriches manually added models without calling the upstream model-list endpoint", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          expect(request.url).toBe("https://models.dev/api.json");
          expect(request.headers.authorization).toBeUndefined();
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              openai: {
                models: {
                  "gpt-test": {
                    id: "gpt-test",
                    name: "GPT Test",
                    limit: { context: 128000 },
                    tool_call: true,
                  },
                },
              },
            }),
          );
        }),
      );
      const result = yield* discoverModelService({ serviceId: id, metadataOnly: true }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      expect(result.models[0]).toMatchObject({
        id: "gpt-test",
        name: "GPT Test",
        source: "manual",
        capabilities: { contextWindow: 128000 },
        supportsTools: true,
      });
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: config({ models: [{ id: "gpt-test", source: "manual", capabilities: null }] }),
          },
        }),
      ),
    ),
  );
  it.effect("persists catalog metadata only for the selected models", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const before = (yield* settings.getSettings).modelServices[id]!;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          expect(request.url).toBe("https://models.dev/api.json");
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              openai: {
                models: {
                  "gpt-picked": {
                    id: "gpt-picked",
                    name: "Picked",
                    limit: { context: 128000 },
                    cost: { input: 2, output: 8 },
                  },
                  "gpt-existing": {
                    id: "gpt-existing",
                    name: "Changed",
                    limit: { context: 64000 },
                  },
                },
              },
            }),
          );
        }),
      );
      yield* discoverModelService({
        serviceId: id,
        metadataOnly: true,
        metadataModelIds: ["gpt-picked"],
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
      const after = (yield* settings.getSettings).modelServices[id]!;
      expect(after.models[0]).toMatchObject({
        id: "gpt-picked",
        capabilities: { contextWindow: 128000 },
        price: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 4 },
        modelsDevPrice: { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
      });
      expect(after.models[1]).toEqual(before.models[1]);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: config({
              models: [
                {
                  id: "gpt-picked",
                  capabilities: null,
                  price: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 4 },
                },
                { id: "gpt-existing", name: "Original", capabilities: null },
              ],
            }),
          },
        }),
      ),
    ),
  );

  it.effect("keeps upstream discovery usable when models.dev is unavailable", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            request.url.startsWith("https://models.dev/")
              ? Response.json({}, { status: 503 })
              : Response.json({ data: [{ id: "gpt-5" }] }),
          ),
        ),
      );
      const result = yield* discoverModelService({ serviceId: id }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      expect(result.models[0]).toMatchObject({ id: "gpt-5", name: "GPT-5", capabilities: null });
    }).pipe(Effect.provide(ServerSettingsService.layerTest({ modelServices: { [id]: config() } }))),
  );
  it("falls back to model ids when optional display names are null", () => {
    const openAI = parseModelServiceModel({ id: "gpt-4o", name: null }, ["openai-chat"]);
    expect(openAI).toMatchObject({ id: "gpt-4o", name: "GPT-4o" });
    const anthropic = parseModelServiceModel({ id: "claude-sonnet", display_name: null }, [
      "anthropic-messages",
    ]);
    expect(anthropic?.id).toBe("claude-sonnet");
    expect(typeof anthropic?.name).toBe("string");
  });
  it("preserves exact model IDs and explicit capabilities while ignoring declared protocols", () => {
    const found = parseModelServiceModel(
      {
        id: "Vendor/Model-X",
        supported_endpoint_types: ["openai-response", "anthropic"],
        context_length: 64000,
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
        supports_reasoning: false,
        supports_tools: true,
        max_output_tokens: 8192,
      },
      ["openai-chat"],
    );
    expect(found).toMatchObject({
      id: "Vendor/Model-X",
      capabilities: { contextWindow: 64000, supportsImages: true },
      supportsTools: true,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      supportsReasoning: false,
      maxOutputTokens: 8192,
    });
    expect(found).not.toHaveProperty("protocols");
    expect(parseModelServiceModel({ id: "unknown" }, ["openai-chat"])).toMatchObject({
      capabilities: null,
    });
    for (const declared of [["unknown"], [], ["openai"], ["chat-completions"], ["anthropic"]]) {
      expect(
        parseModelServiceModel({ id: "deepseek-v4.1-flash", supported_endpoint_types: declared }, [
          "openai-responses",
        ]),
      ).not.toHaveProperty("protocols");
    }
    const threeProtocols = ["openai-chat", "openai-responses", "anthropic-messages"] as const;
    expect(
      parseModelServiceModel(
        { id: "gpt-6.1-sol", supported_endpoint_types: ["openai"] },
        threeProtocols,
      )?.protocols,
    ).toEqual(["openai-responses", "openai-chat", "anthropic-messages"]);
    expect(
      parseModelServiceModel(
        { id: "deepseek-flash", supported_endpoint_types: ["openai"] },
        threeProtocols,
      )?.protocols,
    ).toEqual(["anthropic-messages", "openai-chat", "openai-responses"]);
    expect(
      parseModelServiceModel({ id: "kimi-k3.1-pro", protocols: ["unknown"] }, threeProtocols)
        ?.protocols,
    ).toEqual(["openai-chat", "anthropic-messages", "openai-responses"]);
  });
  it.effect(
    "routes discovered models through the configured protocol whatever the upstream declares",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url.startsWith("https://models.dev/")
                  ? {}
                  : {
                      data: [
                        {
                          id: "gpt-6.2-sol",
                          object: "model",
                          supported_endpoint_types: ["openai"],
                        },
                        {
                          id: "chat-only",
                          supported_endpoint_types: ["chat-completions"],
                        },
                        {
                          id: "deepseek-v4.1-flash",
                          supported_endpoint_types: ["unknown-endpoint"],
                        },
                      ],
                    },
              ),
            ),
          ),
        );
        const result = yield* discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        const saved = (yield* settings.getSettings).modelServices[id]!;
        const model = (modelId: string) => saved.models.find((entry) => entry.id === modelId)!;
        expect(result.models.find((entry) => entry.id === "gpt-6.2-sol")).toMatchObject({
          available: true,
        });
        for (const entry of saved.models) expect(entry).not.toHaveProperty("protocols");
        const binding = { serviceId: id, modelIds: [] as string[] };
        const available = modelServiceTargets({ [id]: saved }, binding)
          .filter(isModelServiceTargetAvailable)
          .map((target) => target.model.id);
        expect(available).toEqual(boundModelServiceModels(saved, binding).map((entry) => entry.id));
        expect(available).toEqual(["gpt-6.2-sol", "chat-only", "deepseek-v4.1-flash"]);
        for (const driver of ["codex", "omo"] as const) {
          expect(modelServiceUpstreamProtocol(saved, model("gpt-6.2-sol"))).toBe(
            modelServiceAgentProtocol(driver, saved),
          );
        }
        for (const modelId of available)
          expect(modelServiceUpstreamProtocol(saved, model(modelId))).toBe("openai-responses");
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: decode({
                name: "Responses",
                baseUrl: "https://models.test/v1",
                apiKey: "private-test-key",
                protocol: "openai-responses",
                models: [
                  {
                    id: "gpt-6.2-sol",
                    protocols: ["openai-chat"],
                    supportsTools: true,
                    available: true,
                    source: "discovered",
                    capabilities: null,
                  },
                ],
              }),
            },
          }),
        ),
      ),
  );
  it("uses the protocol's standard version only for an unversioned origin", () => {
    expect(
      modelServiceEndpoint({ baseUrl: "https://models.test" }, "anthropic-messages", "models").href,
    ).toBe("https://models.test/v1/models");
    expect(
      modelServiceEndpoint({ baseUrl: "https://models.test/proxy/v1" }, "openai-chat", "models")
        .href,
    ).toBe("https://models.test/proxy/v1/models");
    expect(modelServiceEndpoint({ baseUrl: "https://models.test" }, "gemini", "models").href).toBe(
      "https://models.test/v1beta/models",
    );
  });
  it.each(["?", "#", "?#"])("keeps the model endpoint in the path after %s", (suffix) => {
    const baseUrl = "https://models.test/proxy/" + suffix;
    expect(modelServiceEndpoint({ baseUrl }, "openai-chat", "chat/completions").href).toBe(
      "https://models.test/proxy/chat/completions",
    );
    expect(modelServiceEndpoint({ baseUrl }, "anthropic-messages", "messages").href).toBe(
      "https://models.test/proxy/v1/messages",
    );
  });
  it("adds the Anthropic version segment to unversioned vendor base paths", () => {
    const anthropic = (baseUrl: string) =>
      modelServiceEndpoint({ baseUrl }, "anthropic-messages", "messages").href;
    expect(anthropic("https://api.deepseek.com/anthropic")).toBe(
      "https://api.deepseek.com/anthropic/v1/messages",
    );
    expect(anthropic("https://open.bigmodel.cn/api/anthropic/")).toBe(
      "https://open.bigmodel.cn/api/anthropic/v1/messages",
    );
    expect(anthropic("https://models.test/anthropic/v1")).toBe(
      "https://models.test/anthropic/v1/messages",
    );
    expect(anthropic("https://models.test/proxy/v2")).toBe("https://models.test/proxy/v2/messages");
    expect(
      modelServiceEndpoint({ baseUrl: "https://models.test/proxy" }, "openai-chat", "models").href,
    ).toBe("https://models.test/proxy/models");
  });
  it("lets a configured Anthropic version override the default", () => {
    expect(
      modelServiceHeaders(
        config({
          protocols: ["anthropic-messages"],
          headers: { "anthropic-version": "2099-01-01" },
        }),
        "anthropic-messages",
      )["anthropic-version"],
    ).toBe("2099-01-01");
    expect(
      modelServiceHeaders(config({ protocols: ["anthropic-messages"] }), "anthropic-messages")[
        "anthropic-version"
      ],
    ).toBe("2023-06-01");
  });
  it("drops non-generative Gemini models and reads declared Gemini and OpenRouter capabilities", () => {
    expect(
      parseModelServiceModel(
        { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
        ["gemini"],
      ),
    ).toBeNull();
    expect(
      parseModelServiceModel(
        { name: "models/imagen-4.0-generate-001", supportedGenerationMethods: ["predict"] },
        ["gemini"],
      ),
    ).toBeNull();
    expect(
      parseModelServiceModel(
        {
          name: "models/gemini-2.5-pro",
          supportedGenerationMethods: ["generateContent", "countTokens"],
          thinking: true,
        },
        ["gemini"],
      ),
    ).toMatchObject({ id: "models/gemini-2.5-pro", supportsReasoning: true });
    expect(
      parseModelServiceModel(
        {
          id: "openai/gpt-5",
          context_length: 400000,
          top_provider: { max_completion_tokens: 128000 },
          supported_parameters: ["tools", "reasoning", "max_tokens"],
        },
        ["openai-chat"],
      ),
    ).toMatchObject({ maxOutputTokens: 128000, supportsTools: true, supportsReasoning: true });
    expect(
      parseModelServiceModel({ id: "no-tools", supported_parameters: ["max_tokens"] }, [
        "openai-chat",
      ]),
    ).toMatchObject({ supportsTools: false });
  });
  it.effect("paginates Anthropic metadata with the right headers and refuses redirects", () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const http = HttpClient.make((request, _url, _signal, fiber) =>
        Effect.sync(() => {
          requests.push(request.url);
          expect(request.method).toBe("GET");
          expect(request.headers["x-api-key"]).toBe("private-test-key");
          expect(request.headers["anthropic-version"]).toBe("2023-06-01");
          const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit);
          expect(init?.redirect).toBe("manual");
          return HttpClientResponse.fromWeb(
            request,
            Response.json(
              requests.length === 1
                ? { data: [{ id: "first" }], has_more: true, last_id: "first" }
                : { data: [{ id: "Second" }], has_more: false },
            ),
          );
        }),
      );
      const models = yield* fetchModelServiceModels(
        config({ protocols: ["anthropic-messages"] }),
      ).pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect(models.map((model) => model.id)).toEqual(["first", "Second"]);
      expect(requests[1]).toBe("https://models.test/v1/models?after_id=first");
    }),
  );
  it.effect("discovers Gemini metadata without guessing image or tool support", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          expect(request.headers["x-goog-api-key"]).toBe("private-test-key");
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              models: [
                {
                  name: "models/Gemini-X",
                  displayName: "Gemini X",
                  inputTokenLimit: 32000,
                  outputTokenLimit: 4000,
                },
              ],
            }),
          );
        }),
      );
      const models = yield* fetchModelServiceModels(
        config({ baseUrl: "https://models.test/v1beta", protocols: ["gemini"] }),
      ).pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect(models[0]).toMatchObject({
        id: "models/Gemini-X",
        name: "Gemini X",
        capabilities: { contextWindow: 32000 },
        maxOutputTokens: 4000,
      });
      expect(models[0]?.supportsTools).toBeUndefined();
      expect(models[0]?.capabilities?.supportsImages).toBeUndefined();
    }),
  );
  it.effect("rejects a cross-origin model-list path before exposing credentials", () =>
    Effect.gen(function* () {
      let called = false;
      const http = HttpClient.make(() =>
        Effect.sync(() => {
          called = true;
        }).pipe(Effect.andThen(Effect.die("Unexpected request"))),
      );
      const failure = yield* Effect.flip(
        fetchModelServiceModels(config({ modelsPath: "https://other.test/models" })).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );
      expect(called).toBe(false);
      expect(failure.detail).toContain("origin");
      expect(failure.detail).not.toContain("private-test-key");
    }),
  );
  it.effect("rejects repeated cursors and does not install a partial catalog", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ data: [{ id: "partial" }], has_more: true, last_id: "same" }),
          ),
        ),
      );
      const failure = yield* Effect.flip(
        fetchModelServiceModels(config()).pipe(Effect.provideService(HttpClient.HttpClient, http)),
      );
      expect(failure.detail).toContain("repeated");
    }),
  );
  it.effect("does not mark retained models missing when a later discovery page fails", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const before = (yield* settings.getSettings).modelServices[id]!;
      let pages = 0;
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            ++pages === 1
              ? Response.json({
                  data: [{ id: "first-page" }],
                  has_more: true,
                  last_id: "first-page",
                })
              : Response.json({}, { status: 503 }),
          ),
        ),
      );
      const failure = yield* discoverModelService({ serviceId: id }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flip,
      );
      expect(failure.detail).toContain("HTTP 503");
      expect((yield* settings.getSettings).modelServices[id]).toEqual(before);
      expect(pages).toBe(2);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: config({
              models: [{ id: "keep", source: "discovered", available: true, capabilities: null }],
            }),
          },
        }),
      ),
    ),
  );
  it.effect(
    "retains manual entries and marks removed models unavailable after a successful refresh",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ data: [{ id: "new" }] })),
          ),
        );
        const result = yield* discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(result.models.map((model) => model.id)).toEqual(["new", "manual", "removed"]);
        expect(result.models.find((model) => model.id === "removed")).toMatchObject({
          available: false,
          source: "discovered",
        });
        expect(result.models.find((model) => model.id === "manual")).toMatchObject({
          source: "manual",
        });
        const saved = (yield* settings.getSettings).modelServices[id];
        expect(saved?.revision).toBe(1);
        expect(saved?.apiKey).toBe("private-test-key");
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: config({
                models: [
                  { id: "manual", capabilities: null, source: "manual" },
                  { id: "removed", capabilities: null, source: "discovered" },
                ],
              }),
            },
          }),
        ),
      ),
  );
  it.effect(
    "marks an empty successful upstream catalog as missing and restores entries if they return",
    () =>
      Effect.gen(function* () {
        let returned = false;
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url === "https://models.dev/api.json"
                  ? {}
                  : { data: returned ? [{ id: "removed" }] : [] },
              ),
            ),
          ),
        );
        const first = yield* discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(first.models.find((model) => model.id === "removed")).toMatchObject({
          available: false,
        });
        expect(first.models.find((model) => model.id === "manual")).toMatchObject({
          source: "manual",
        });
        returned = true;
        const next = yield* discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(next.models.find((model) => model.id === "removed")).toMatchObject({
          available: true,
        });
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: config({
                models: [
                  { id: "removed", source: "discovered", capabilities: null },
                  { id: "manual", source: "manual", capabilities: null },
                ],
              }),
            },
          }),
        ),
      ),
  );
  it.effect("keeps the previous catalog on failure and rejects a concurrent connection edit", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const before = (yield* settings.getSettings).modelServices[id]!;
      const failed = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ error: "private-test-key" }, { status: 401 }),
          ),
        ),
      );
      const error = yield* Effect.flip(
        discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, failed),
        ),
      );
      expect(error.detail).not.toContain("private-test-key");
      expect((yield* settings.getSettings).modelServices[id]?.models).toEqual(before.models);
      const changed = HttpClient.make((request) =>
        request.url.startsWith("https://models.dev/")
          ? Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}, { status: 503 })))
          : settings
              .updateSettings({
                modelServices: { [id]: { ...before, apiKey: "rotated-test-key" } },
              })
              .pipe(
                Effect.orDie,
                Effect.as(
                  HttpClientResponse.fromWeb(
                    request,
                    Response.json({ data: [{ id: "replacement" }] }),
                  ),
                ),
              ),
      );
      const conflict = yield* Effect.flip(
        discoverModelService({ serviceId: id }).pipe(
          Effect.provideService(HttpClient.HttpClient, changed),
        ),
      );
      expect(conflict.detail).toContain("changed");
      expect((yield* settings.getSettings).modelServices[id]?.apiKey).toBe("rotated-test-key");
      expect((yield* settings.getSettings).modelServices[id]?.models).toEqual(before.models);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: { [id]: config({ models: [{ id: "old", capabilities: null }] }) },
        }),
      ),
    ),
  );
  it("applies static authentication header modes", () => {
    const bearer = modelServiceHeaders(
      config({ protocols: ["anthropic-messages"], authHeaderMode: "bearer" }),
      "anthropic-messages",
    );
    expect(bearer).toMatchObject({
      "anthropic-version": "2023-06-01",
      authorization: "Bearer private-test-key",
    });
    expect(bearer["x-api-key"]).toBeUndefined();
    const xApiKey = modelServiceHeaders(
      config({ protocols: ["openai-chat"], authHeaderMode: "x-api-key" }),
      "openai-chat",
    );
    expect(xApiKey).toMatchObject({ "x-api-key": "private-test-key" });
    expect(xApiKey.authorization).toBeUndefined();
  });
  it.effect(
    "discovers through an installed plugin and preserves advertised routing metadata across import",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const advertised: ReadonlyArray<ModelServiceModel> = [
          {
            id: "gpt-plugin",
            name: "GPT Plugin",
            capabilities: null,
            protocols: ["openai-responses", "openai-chat"],
            baseUrl: "https://plugin-model.test/v1",
          },
          {
            id: "claude-plugin",
            capabilities: null,
            protocols: ["anthropic-messages"],
            baseUrl: "https://plugin-anthropic.test/v1",
          },
        ];
        let discoveryCalls = 0;
        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url.startsWith("https://models.dev/")
                  ? { fixture: { models: { "plugin-model": { id: "plugin-model" } } } }
                  : { data: [] },
              ),
            ),
          ),
        );
        const preview = yield* discoverModelService({ serviceId: id, preview: true }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(
            ModelServicePlugins,
            pluginHost({
              discover: (serviceId, service) =>
                Effect.sync(() => {
                  discoveryCalls++;
                  expect(serviceId).toBe(id);
                  expect(service.driver?.kind).toBe("test-plugin");
                  return advertised.map((model) => ({ ...model }));
                }),
            }),
          ),
        );
        expect(discoveryCalls).toBe(1);
        expect(preview.models.map((model) => model.id)).toEqual(["gpt-plugin", "claude-plugin"]);
        expect(preview.models[0]).toMatchObject({
          id: "gpt-plugin",
          protocols: ["openai-responses", "openai-chat"],
          baseUrl: "https://plugin-model.test/v1",
          source: "discovered",
          available: true,
        });
        yield* settings.updateSettings({
          modelServiceImport: {
            serviceId: id,
            fingerprint: preview.fingerprint,
            models: [...preview.models],
            discoveredAt: preview.discoveredAt,
          },
        });
        const imported = (yield* settings.getSettings).modelServices[id]!;
        expect(imported.models.find((model) => model.id === "gpt-plugin")).toMatchObject({
          protocols: ["openai-responses", "openai-chat"],
          baseUrl: "https://plugin-model.test/v1",
        });
        const metadataOnly = yield* discoverModelService({
          serviceId: id,
          metadataOnly: true,
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect(metadataOnly.models.find((model) => model.id === "gpt-plugin")).toMatchObject({
          protocols: ["openai-responses", "openai-chat"],
          baseUrl: "https://plugin-model.test/v1",
        });
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: decode({
                name: "Plugin service",
                driver: { kind: "test-plugin", config: {}, secrets: {} },
              }),
            },
          }),
        ),
      ),
  );
  it.effect("fails closed when a driver service has no plugin host", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(discoverModelService({ serviceId: id }));
      expect(error.detail).toContain("plugin");
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unreachable HTTP request.")),
      ),
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: decode({
              name: "Plugin service",
              driver: { kind: "test-plugin", config: {}, secrets: {} },
            }),
          },
        }),
      ),
    ),
  );
  it.effect("routes paged discovery through authCommand and refreshes once after a 401", () =>
    Effect.gen(function* () {
      const requests: Array<{ readonly url: string; readonly authorization: string | undefined }> =
        [];
      const prepareInputs: Array<{
        readonly attempt: number;
        readonly modelId: string;
        readonly previous: unknown;
        readonly serviceId: unknown;
      }> = [];
      const routes: Array<{ readonly baseUrl: string; readonly headers: Record<string, string> }> =
        [];
      const http = HttpClient.make((request, _url, _signal, fiber) =>
        Effect.sync(() => {
          requests.push({ url: request.url, authorization: request.headers.authorization });
          expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
            "manual",
          );
          if (requests.length === 1)
            return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
          if (requests.length === 2)
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ data: [{ id: "first" }], has_more: true, last_id: "first" }),
            );
          return HttpClientResponse.fromWeb(request, Response.json({ data: [{ id: "second" }] }));
        }),
      );
      const authServiceId = ModelServiceId.make("auth-service");
      const models = yield* fetchModelServiceModels(
        decode({
          name: "Auth service",
          baseUrl: "https://models.test/v1",
          protocols: ["openai-chat"],
          authCommand: "cli-auth",
        }),
        authServiceId,
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          ModelServicePlugins,
          pluginHost({
            prepare: (input) =>
              Effect.sync(() => {
                prepareInputs.push({
                  attempt: input.attempt,
                  modelId: input.modelId,
                  previous: input.previous,
                  serviceId: input.serviceId,
                });
                const route = {
                  baseUrl: "https://models.test/v1",
                  headers: {
                    authorization: input.previous ? "Bearer refreshed" : "Bearer initial",
                  },
                };
                routes.push(route);
                return route;
              }),
          }),
        ),
      );
      expect(models.map((model) => model.id)).toEqual(["first", "second"]);
      expect(requests.map((request) => request.url)).toEqual([
        "https://models.test/v1/models",
        "https://models.test/v1/models",
        "https://models.test/v1/models?after=first",
      ]);
      expect(requests.map((request) => request.authorization)).toEqual([
        "Bearer initial",
        "Bearer refreshed",
        "Bearer refreshed",
      ]);
      expect(prepareInputs).toHaveLength(2);
      expect(prepareInputs[0]).toMatchObject({
        attempt: 1,
        modelId: "",
        serviceId: authServiceId,
      });
      expect(prepareInputs[1]).toMatchObject({
        attempt: 2,
        modelId: "",
        serviceId: authServiceId,
      });
      expect(prepareInputs[1]?.previous).toBe(routes[0]);
    }),
  );
  it.effect("does not refresh again when a later discovery page returns 401", () =>
    Effect.gen(function* () {
      const requests: Array<{ readonly url: string; readonly authorization: string | undefined }> =
        [];
      let prepares = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push({ url: request.url, authorization: request.headers.authorization });
          if (requests.length === 1)
            return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
          if (requests.length === 2)
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ data: [{ id: "first" }], has_more: true, last_id: "first" }),
            );
          return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
        }),
      );
      const error = yield* Effect.flip(
        fetchModelServiceModels(
          decode({
            name: "Auth service",
            baseUrl: "https://models.test/v1",
            protocols: ["openai-chat"],
            authCommand: "cli-auth",
          }),
          ModelServiceId.make("auth-service"),
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(
            ModelServicePlugins,
            pluginHost({
              prepare: () =>
                Effect.sync(() => {
                  prepares++;
                  return {
                    baseUrl: "https://models.test/v1",
                    headers: { authorization: `Bearer token-${prepares}` },
                  };
                }),
            }),
          ),
        ),
      );
      expect(error.detail).toContain("HTTP 401");
      expect(prepares).toBe(2);
      expect(requests.map((request) => request.url)).toEqual([
        "https://models.test/v1/models",
        "https://models.test/v1/models",
        "https://models.test/v1/models?after=first",
      ]);
      expect(requests.map((request) => request.authorization)).toEqual([
        "Bearer token-1",
        "Bearer token-2",
        "Bearer token-2",
      ]);
    }),
  );
  it.effect("forces at most one auth refresh for repeated 401 discovery responses", () =>
    Effect.gen(function* () {
      let requests = 0;
      let prepares = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests++;
          return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
        }),
      );
      const error = yield* Effect.flip(
        fetchModelServiceModels(
          decode({
            name: "Auth service",
            baseUrl: "https://models.test/v1",
            protocols: ["openai-chat"],
            authCommand: "cli-auth",
          }),
          id,
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(
            ModelServicePlugins,
            pluginHost({
              prepare: () =>
                Effect.sync(() => {
                  prepares++;
                  return {
                    baseUrl: "https://models.test/v1",
                    headers: { authorization: `Bearer token-${prepares}` },
                  };
                }),
            }),
          ),
        ),
      );
      expect(error.detail).toContain("HTTP 401");
      expect(requests).toBe(2);
      expect(prepares).toBe(2);
    }),
  );
  it.effect("releases a rejected scoped response before refreshing", () =>
    Effect.gen(function* () {
      const signals: Array<AbortSignal | undefined> = [];
      const http = HttpClient.make((request, _url, signal) =>
        Effect.sync(() => {
          signals.push(signal);
          if (signals.length === 2) expect(signals[0]?.aborted).toBe(true);
          return HttpClientResponse.fromWeb(
            request,
            signals.length === 1
              ? Response.json({}, { status: 401 })
              : Response.json({ data: [{ id: "first" }] }),
          );
        }),
      );
      const models = yield* fetchModelServiceModels(
        decode({
          name: "Auth service",
          baseUrl: "https://models.test/v1",
          protocols: ["openai-chat"],
          authCommand: "cli-auth",
        }),
        ModelServiceId.make("auth-service"),
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          ModelServicePlugins,
          pluginHost({
            prepare: () =>
              Effect.succeed({
                baseUrl: "https://models.test/v1",
                headers: { authorization: "Bearer token" },
              }),
          }),
        ),
      );
      expect(models.map((model) => model.id)).toEqual(["first"]);
      expect(signals[0]?.aborted).toBe(true);
    }),
  );
  it.effect("keeps static discovery single-attempt on a 401", () =>
    Effect.gen(function* () {
      let requests = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests++;
          return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
        }),
      );
      const error = yield* Effect.flip(
        fetchModelServiceModels(config()).pipe(Effect.provideService(HttpClient.HttpClient, http)),
      );
      expect(error.detail).toContain("HTTP 401");
      expect(requests).toBe(1);
    }),
  );
});
