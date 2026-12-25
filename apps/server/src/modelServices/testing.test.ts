import { describe, expect, it } from "@effect/vitest";
import { ModelServiceConfig, ModelServiceId, type ModelServiceProtocol } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { ServerSettingsService } from "../serverSettings.ts";
import type { PrepareInput } from "./pluginRouting.ts";
import { ModelServicePlugins } from "./plugins.ts";
import { testModelService } from "./testing.ts";

const id = ModelServiceId.make("test-models");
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
const decodeConfig = Schema.decodeSync(ModelServiceConfig);
const config = (
  protocols: readonly [ModelServiceProtocol, ...ModelServiceProtocol[]] = ["openai-chat"],
) =>
  decodeConfig({
    name: "Test",
    baseUrl: "https://model.test",
    apiKey: "private-key",
    protocols,
    models: [{ id: "test", capabilities: null }],
  });

describe("explicit model tests", () => {
  it.effect.each([
    ["openai-chat", "/v1/chat/completions", { choices: [{ message: { content: "OK" } }] }],
    ["openai-responses", "/v1/responses", { output: [], status: "completed" }],
    ["anthropic-messages", "/v1/messages", { type: "message", content: [{ text: "OK" }] }],
    [
      "gemini",
      "/v1beta/models/test:generateContent",
      { candidates: [{ content: { parts: [{ text: "OK" }] } }] },
    ],
  ] as const)(
    "tests %s through its protocol without creating agent sessions",
    ([protocol, path, body]) =>
      Effect.gen(function* () {
        let calls = 0;
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            calls++;
            expect(new URL(request.url).pathname).toBe(path);
            expect(request.method).toBe("POST");
            return HttpClientResponse.fromWeb(request, Response.json(body));
          }),
        );
        const result = yield* testModelService({
          serviceId: id,
          revision: 0,
          modelId: "test",
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect(result).toMatchObject({
          ok: true,
          modelId: "test",
          revision: 0,
          protocol,
          message: null,
        });
        expect(calls).toBe(1);
        expect(
          (yield* (yield* ServerSettingsService).getSettings).modelServices[id]!.models,
        ).toHaveLength(1);
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({ modelServices: { [id]: config([protocol]) } }),
        ),
      ),
  );

  it.effect("tries the next declared protocol and does not replay a successful test", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          calls.push(request.url);
          return HttpClientResponse.fromWeb(
            request,
            request.url.endsWith("/responses")
              ? Response.json({ error: "unsupported" }, { status: 404 })
              : Response.json({ choices: [{}] }),
          );
        }),
      );
      const result = yield* testModelService({ serviceId: id, revision: 0, modelId: "test" }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      expect(result).toMatchObject({ ok: true, protocol: "openai-chat" });
      expect(calls).toHaveLength(2);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: config(["openai-responses", "openai-chat", "anthropic-messages"]),
          },
        }),
      ),
    ),
  );

  it.effect.each([
    Response.json({ error: "private-key" }, { status: 403 }),
    new Response("not-json"),
    Response.json({ error: { message: "private-key" } }),
  ])("does not leak upstream bodies or accept malformed success responses", (response) =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, response.clone())),
      );
      const result = yield* testModelService({ serviceId: id, revision: 0, modelId: "test" }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      expect(result.ok).toBe(false);
      expect(result.message).not.toContain("private-key");
    }).pipe(Effect.provide(ServerSettingsService.layerTest({ modelServices: { [id]: config() } }))),
  );

  it.effect("rejects stale configurations before sending requests", () =>
    Effect.gen(function* () {
      let calls = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          calls++;
          return HttpClientResponse.fromWeb(request, Response.json({ choices: [{}] }));
        }),
      );
      const error = yield* Effect.flip(
        testModelService({ serviceId: id, revision: 4, modelId: "test" }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );
      expect(error.detail).toContain("changed");
      expect(calls).toBe(0);
    }).pipe(Effect.provide(ServerSettingsService.layerTest({ modelServices: { [id]: config() } }))),
  );

  it.effect(
    "tests GPT via Responses, Kimi via Chat, and other models via Anthropic first on multi-protocol services",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            calls.push(new URL(request.url).pathname);
            if (request.url.endsWith("/responses")) {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({ output: [], status: "completed" }),
              );
            }
            if (request.url.endsWith("/messages")) {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({ type: "message", content: [{ text: "OK" }] }),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ choices: [{ message: { content: "OK" } }] }),
            );
          }),
        );
        const gptResult = yield* testModelService({
          serviceId: id,
          revision: 0,
          modelId: "gpt-6.1-terra",
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        const kimiResult = yield* testModelService({
          serviceId: id,
          revision: 0,
          modelId: "kimi-k3.1-pro",
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        const otherResult = yield* testModelService({
          serviceId: id,
          revision: 0,
          modelId: "deepseek-flash",
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect(gptResult).toMatchObject({ ok: true, protocol: "openai-responses" });
        expect(kimiResult).toMatchObject({ ok: true, protocol: "openai-chat" });
        expect(otherResult).toMatchObject({ ok: true, protocol: "anthropic-messages" });
        expect(calls).toEqual(["/v1/responses", "/v1/chat/completions", "/v1/messages"]);
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            modelServices: {
              [id]: decodeConfig({
                name: "MultiTest",
                baseUrl: "https://model.test",
                apiKey: "private-key",
                protocols: ["openai-chat", "openai-responses", "anthropic-messages"],
                models: [
                  { id: "gpt-6.1-terra", capabilities: null },
                  { id: "kimi-k3.1-pro", capabilities: null },
                  { id: "deepseek-flash", capabilities: null },
                ],
              }),
            },
          }),
        ),
      ),
  );

  it.effect("prepares plugin routes for driver connectivity tests and replays one 401", () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const prepareInputs: PrepareInput[] = [];
      const routes: Array<{ readonly baseUrl: string; readonly headers: Record<string, string> }> =
        [];
      const http = HttpClient.make((request, _url, _signal, fiber) =>
        Effect.sync(() => {
          requests.push(request.url);
          expect(request.headers.authorization).toBe(
            requests.length === 1 ? "Bearer stale" : "Bearer fresh",
          );
          expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
            "manual",
          );
          return HttpClientResponse.fromWeb(
            request,
            requests.length === 1
              ? Response.json({ error: "expired" }, { status: 401 })
              : Response.json({ choices: [{ message: { content: "OK" } }] }),
          );
        }),
      );
      const result = yield* testModelService({
        serviceId: id,
        revision: 0,
        modelId: "test",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          ModelServicePlugins,
          pluginHost({
            prepare: (input) =>
              Effect.sync(() => {
                prepareInputs.push(input);
                const route = {
                  baseUrl: "https://plugin.test/v1",
                  headers: {
                    authorization: input.previous ? "Bearer fresh" : "Bearer stale",
                  },
                };
                routes.push(route);
                return route;
              }),
          }),
        ),
      );
      expect(result).toMatchObject({
        ok: true,
        modelId: "test",
        revision: 0,
        protocol: "openai-chat",
        message: null,
      });
      expect(requests).toEqual([
        "https://plugin.test/v1/chat/completions",
        "https://plugin.test/v1/chat/completions",
      ]);
      expect(prepareInputs).toHaveLength(2);
      expect(prepareInputs[0]).toMatchObject({
        serviceId: id,
        modelId: "test",
        protocol: "openai-chat",
        attempt: 1,
      });
      expect(prepareInputs[1]).toMatchObject({
        serviceId: id,
        modelId: "test",
        protocol: "openai-chat",
        attempt: 2,
      });
      expect(prepareInputs[1]?.previous).toBe(routes[0]);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: decodeConfig({
              name: "Driver test",
              baseUrl: "https://model.test",
              protocol: "openai-chat",
              driver: { kind: "test-driver", config: {}, secrets: {} },
              models: [{ id: "test", capabilities: null }],
            }),
          },
        }),
      ),
    ),
  );

  it.effect("prepares plugin routes for connectivity tests", () =>
    Effect.gen(function* () {
      const prepareInputs: PrepareInput[] = [];
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ choices: [{ message: { content: "OK" } }] }),
          ),
        ),
      );
      const result = yield* testModelService({
        serviceId: id,
        revision: 0,
        modelId: "test",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          ModelServicePlugins,
          pluginHost({
            prepare: (input) =>
              Effect.sync(() => {
                prepareInputs.push(input);
                return {
                  baseUrl: "https://auth-route.test/v1",
                  headers: { authorization: "Bearer plugin-token" },
                };
              }),
          }),
        ),
      );
      expect(result).toMatchObject({ ok: true, protocol: "openai-chat" });
      expect(prepareInputs).toHaveLength(1);
      expect(prepareInputs[0]).toMatchObject({
        serviceId: id,
        modelId: "test",
        protocol: "openai-chat",
        attempt: 1,
      });
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: decodeConfig({
              name: "Plugin route test",
              baseUrl: "https://model.test/v1",
              protocols: ["openai-chat"],
              driver: { kind: "plugin:test" },
              models: [{ id: "test", capabilities: null }],
            }),
          },
        }),
      ),
    ),
  );

  it.effect("replays a dynamic 401 at most once and stops trying other protocols", () =>
    Effect.gen(function* () {
      let requests = 0;
      let prepares = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests++;
          return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
        }),
      );
      const result = yield* testModelService({
        serviceId: id,
        revision: 0,
        modelId: "test",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(
          ModelServicePlugins,
          pluginHost({
            prepare: () =>
              Effect.sync(() => {
                prepares++;
                return {
                  baseUrl: "https://plugin.test/v1",
                  headers: { authorization: `Bearer token-${prepares}` },
                };
              }),
          }),
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        protocol: "openai-chat",
        message: "Model test failed (HTTP 401).",
      });
      expect(requests).toBe(2);
      expect(prepares).toBe(2);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: decodeConfig({
              name: "Replay test",
              baseUrl: "https://model.test/v1",
              protocols: ["openai-chat", "openai-responses"],
              driver: { kind: "plugin:test" },
              models: [{ id: "test", capabilities: null }],
            }),
          },
        }),
      ),
    ),
  );

  it.effect("keeps static connectivity tests single-attempt on a 401 with redirects guarded", () =>
    Effect.gen(function* () {
      let requests = 0;
      const http = HttpClient.make((request, _url, _signal, fiber) =>
        Effect.sync(() => {
          requests++;
          expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
            "manual",
          );
          return HttpClientResponse.fromWeb(request, Response.json({}, { status: 401 }));
        }),
      );
      const result = yield* testModelService({
        serviceId: id,
        revision: 0,
        modelId: "test",
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect(result).toMatchObject({
        ok: false,
        protocol: "openai-chat",
        message: "Model test failed (HTTP 401).",
      });
      expect(requests).toBe(1);
    }).pipe(Effect.provide(ServerSettingsService.layerTest({ modelServices: { [id]: config() } }))),
  );

  it.effect("fails closed when a dynamic connectivity test has no plugin host", () =>
    Effect.gen(function* () {
      let requests = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests++;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ choices: [{ message: { content: "OK" } }] }),
          );
        }),
      );
      const error = yield* Effect.flip(
        testModelService({ serviceId: id, revision: 0, modelId: "test" }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );
      expect(error.detail.length).toBeGreaterThan(0);
      expect(requests).toBe(0);
    }).pipe(
      Effect.provide(
        ServerSettingsService.layerTest({
          modelServices: {
            [id]: decodeConfig({
              name: "Driver test",
              baseUrl: "https://model.test",
              protocol: "openai-chat",
              driver: { kind: "test-driver", config: {}, secrets: {} },
              models: [{ id: "test", capabilities: null }],
            }),
          },
        }),
      ),
    ),
  );
});
