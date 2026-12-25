import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceError,
  ModelServiceId,
  ModelServicePluginManifest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import type { PluginHost } from "./plugins.ts";
import {
  assertPluginUrl,
  makePrepare,
  modelServiceHeaders,
  prepareRoute,
  type PrepareInput,
  type PreparedRoute,
} from "./pluginRouting.ts";

const decodeConfig = Schema.decodeSync(ModelServiceConfig);
const decodeManifest = Schema.decodeSync(ModelServicePluginManifest);
const serviceId = ModelServiceId.make("service-test");
const isoAfter = (now: number, deltaMs: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(now + deltaMs));

const config = (patch: Partial<ModelServiceConfig> = {}): ModelServiceConfig =>
  decodeConfig({
    name: "Test service",
    baseUrl: "https://service.test/v1",
    apiKey: "private-test-key",
    protocols: ["openai-chat"],
    ...patch,
  });

const manifest = (patch: Partial<ModelServicePluginManifest> = {}): ModelServicePluginManifest =>
  decodeManifest({
    id: "plugin-test",
    name: "Plugin Test",
    command: "/usr/bin/plugin-test",
    args: [],
    permissions: {
      allowedHosts: ["plugin.test", "service.test", "model.test", "cli.test", "127.0.0.1:8080"],
      allowedEnv: [],
    },
    capabilities: ["request.prepare"],
    ...patch,
  });

const prepareInput = (
  service: ModelServiceConfig,
  patch: Partial<PrepareInput> = {},
): PrepareInput => ({
  serviceId,
  service,
  modelId: "model-a",
  protocol: service.protocol ?? service.protocols?.[0] ?? "openai-chat",
  attempt: 1,
  ...patch,
});

const prepared = (patch: Partial<PreparedRoute> = {}): PreparedRoute => ({
  baseUrl: "https://plugin.test/v1",
  headers: { authorization: "Bearer plugin-token" },
  ...patch,
});

describe("model service plugin URL policy", () => {
  it.effect("allows only exact allowlisted HTTPS and loopback HTTP URLs", () =>
    Effect.gen(function* () {
      const allowed = manifest({
        permissions: {
          allowedHosts: [
            "plugin.test",
            "plugin.test:8443",
            "127.0.0.1:8080",
            "localhost:7000",
            "[::1]:9000",
            "*.wild.test",
          ],
          allowedEnv: [],
        },
      });
      for (const url of [
        "https://plugin.test/v1",
        "https://plugin.test:443/v1?x=1#fragment",
        "https://plugin.test:8443/v1",
        "https://127.0.0.1:8080/v1",
        "http://127.0.0.1:8080/v1",
        "http://localhost:7000/v1",
        "http://[::1]:9000/v1",
      ])
        yield* assertPluginUrl(allowed, url);
      const rejected = [
        "https://plugin.test.evil.test/v1",
        "https://evil.test/plugin.test",
        "https://plugin.test@evil.test/v1",
        "https://user:pass@plugin.test/v1",
        "https://plugin.test./v1",
        "https://plugin.test:444/v1",
        "https://plugin.test:84430/v1",
        "https://sub.wild.test/v1",
        "http://plugin.test/v1",
        "http://plugin.test:8443/v1",
        "http://127.0.0.1.evil.test:8080/v1",
        "http://localhost.evil.test:7000/v1",
        "ftp://plugin.test/v1",
        "file:///etc/passwd",
        "not a url",
        "https://plugin.test/v1\n",
        "https://plugin.test/v1 ",
      ];
      for (const url of rejected) {
        const error = yield* assertPluginUrl(allowed, url).pipe(Effect.flip);
        expect(error.detail).toBe("The plugin URL is not allowed.");
        expect(error.detail).not.toContain(url);
      }
    }),
  );

  it.effect("does not trust wildcard, suffix or port-substituted host entries", () =>
    Effect.gen(function* () {
      const wildcard = manifest({
        permissions: { allowedHosts: ["*.wild.test"], allowedEnv: [] },
      });
      yield* assertPluginUrl(wildcard, "https://a.wild.test/v1").pipe(Effect.flip);
      const port = manifest({
        permissions: { allowedHosts: ["plugin.test:8443"], allowedEnv: [] },
      });
      yield* assertPluginUrl(port, "https://plugin.test:8443/v1");
      const error = yield* assertPluginUrl(port, "https://plugin.test/v1").pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelServiceError);
    }),
  );
});

describe("plugin routing headers", () => {
  it("preserves protocol defaults and applies static authentication modes", () => {
    expect(
      modelServiceHeaders(
        config({
          protocols: ["anthropic-messages"],
          headers: { "Anthropic-Version": "2099-01-01", "x-extra": "1" },
        }),
        "anthropic-messages",
      ),
    ).toEqual({
      "Anthropic-Version": "2099-01-01",
      "x-extra": "1",
      "x-api-key": "private-test-key",
    });
    expect(
      modelServiceHeaders(config({ protocols: ["gemini"], apiKey: "gemini-key" }), "gemini"),
    ).toEqual({ "x-goog-api-key": "gemini-key" });
    expect(
      modelServiceHeaders(
        config({ protocols: ["anthropic-messages"], authHeaderMode: "bearer" }),
        "anthropic-messages",
      ),
    ).toEqual({
      "anthropic-version": "2023-06-01",
      authorization: "Bearer private-test-key",
    });
    expect(
      modelServiceHeaders(
        config({ protocols: ["openai-chat"], authHeaderMode: "x-api-key" }),
        "openai-chat",
      ),
    ).toEqual({ "x-api-key": "private-test-key" });
  });

  it("deduplicates static headers case-insensitively with later layers winning", () => {
    const headers = modelServiceHeaders(
      config({
        protocols: ["openai-chat"],
        apiKey: "generated-key",
        headers: { Authorization: "Bearer static-key", "X-Only": "one" },
      }),
      "openai-chat",
    );
    expect(headers).toEqual({ authorization: "Bearer generated-key", "X-Only": "one" });
    expect(
      Object.keys(headers).filter((key) => key.toLowerCase() === "authorization"),
    ).toHaveLength(1);
  });

  it.effect("prepares static routes with per-model base URL fallback and validation", () =>
    Effect.gen(function* () {
      const service = config({
        baseUrl: "https://service.test/v1",
        apiKey: "static-key",
        models: [
          { id: "model-a", capabilities: null, baseUrl: "https://model.test/v1" },
          { id: "model-b", capabilities: null },
        ],
      });
      const fromModel = yield* prepareRoute(
        undefined,
        prepareInput(service, { modelId: "model-a" }),
      );
      expect(fromModel).toEqual({
        baseUrl: "https://model.test/v1",
        headers: { authorization: "Bearer static-key" },
      });
      const fromService = yield* prepareRoute(
        undefined,
        prepareInput(service, { modelId: "model-b" }),
      );
      expect(fromService.baseUrl).toBe("https://service.test/v1");
      const headerError = yield* prepareRoute(
        undefined,
        prepareInput(config({ headers: { "x-bad": "value\r\nX-Evil: 1" } }), {
          modelId: "model-a",
        }),
      ).pipe(Effect.flip);
      expect(headerError.detail).toContain("header");
      const forbiddenHeader = yield* prepareRoute(
        undefined,
        prepareInput(config({ headers: { Host: "evil.test" } }), { modelId: "model-a" }),
      ).pipe(Effect.flip);
      expect(forbiddenHeader.detail).toContain("header");
      const duplicateHeader = yield* prepareRoute(
        undefined,
        prepareInput(config({ headers: { "X-Test": "one", "x-test": "two" } }), {
          modelId: "model-a",
        }),
      ).pipe(Effect.flip);
      expect(duplicateHeader.detail).toContain("header");
      const dynamic = yield* prepareRoute(
        undefined,
        prepareInput(
          config({
            baseUrl: "",
            driver: { kind: "test-plugin", config: {}, secrets: {} },
            models: [],
          }),
          { modelId: "model-a" },
        ),
      ).pipe(Effect.flip);
      expect(dynamic.detail).toContain("plugin");
      const command = yield* prepareRoute(
        undefined,
        prepareInput(config({ authCommand: "cli-auth", models: [] }), { modelId: "model-a" }),
      ).pipe(Effect.flip);
      expect(command.detail).toContain("plugin");
      const badModelBase = yield* prepareRoute(
        undefined,
        prepareInput(
          {
            ...service,
            baseUrl: "https://service.test/v1",
            models: [{ id: "model-a", capabilities: null, baseUrl: "https://user@model.test/v1" }],
          },
          { modelId: "model-a" },
        ),
      ).pipe(Effect.flip);
      expect(badModelBase.detail).toContain("base URL");
    }),
  );

  it.effect("delegates routing to an available plugin host", () =>
    Effect.gen(function* () {
      const host = {
        prepare: (input: PrepareInput) =>
          Effect.succeed(
            prepared({
              baseUrl: `https://plugin.test/${input.modelId}/${input.protocol}`,
              headers: { "x-attempt": String(input.attempt) },
            }),
          ),
      } as unknown as PluginHost;
      const service = config({ models: [] });
      const route = yield* prepareRoute(
        host,
        prepareInput(service, { modelId: "model-x", protocol: "anthropic-messages", attempt: 3 }),
      );
      expect(route).toEqual({
        baseUrl: "https://plugin.test/model-x/anthropic-messages",
        headers: { "x-attempt": "3" },
      });
    }),
  );
});

describe("plugin prepare", () => {
  it.effect("merges plugin headers, preserves defaults and supports auth override", () =>
    Effect.gen(function* () {
      const service = config({
        protocols: ["anthropic-messages"],
        apiKey: "static-key",
        headers: {
          "x-static": "static",
          Authorization: "Bearer static-header",
        },
        models: [{ id: "model-a", capabilities: null, baseUrl: "https://model.test/v1" }],
      });
      const calls: Array<Readonly<Record<string, unknown>>> = [];
      const prepare = makePrepare(manifest(), (params) =>
        Effect.gen(function* () {
          calls.push(params);
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: {
              Authorization: "Bearer plugin-header",
              "X-Static": "plugin",
              "x-plugin": "extra",
            },
            overrideAuthHeaders: true,
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const route = yield* prepare(prepareInput(service));
      expect(route.baseUrl).toBe("https://model.test/v1");
      expect(route.headers).toEqual({
        "anthropic-version": "2023-06-01",
        "X-Static": "plugin",
        Authorization: "Bearer plugin-header",
        "x-plugin": "extra",
      });
      expect(
        Object.keys(route.headers).filter((key) => key.toLowerCase() === "authorization"),
      ).toHaveLength(1);
      expect(route.headers["x-api-key"]).toBeUndefined();
      expect(calls[0]).toEqual({ modelId: "model-a", protocol: "anthropic-messages", attempt: 1 });
      const value = yield* prepare(prepareInput(service));
      expect(value).toBe(route);
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("validates plugin headers and sanitizes failures", () =>
    Effect.gen(function* () {
      const service = config({ models: [] });
      const malformed = (result: unknown) =>
        makePrepare(manifest(), () => Effect.succeed(result))(prepareInput(service)).pipe(
          Effect.flip,
        );
      for (const headers of [
        { host: "evil.test" },
        { "Content-Length": "1" },
        { Connection: "close" },
        { "Transfer-Encoding": "chunked" },
        { Upgrade: "websocket" },
        { "Proxy-Authorization": "secret" },
        { "x-bad": "secret-value\r\nX-Evil: injected" },
        { "bad name": "value" },
        { "X-Test": "one", "x-test": "two" },
        { "x-number": 1 },
        ["x-array"],
      ])
        expect((yield* malformed({ headers })).detail).not.toContain("secret-value");
      for (const result of [
        null,
        { baseUrl: 1 },
        { overrideAuthHeaders: "yes" },
        { cacheScope: "global" },
        { expiresAt: "not-a-date" },
        { expiresAt: 12 },
        {
          headers: { authorization: "Bearer token-secret" },
          baseUrl: "https://evil.test/token-secret",
        },
      ])
        expect((yield* malformed(result)).detail).not.toContain("token-secret");
    }),
  );

  it.effect("checks the final plugin URL against the manifest allowlist", () =>
    Effect.gen(function* () {
      const service = config({
        baseUrl: "https://service.test/v1",
        models: [{ id: "model-a", capabilities: null, baseUrl: "https://model.test/v1" }],
      });
      const fallback = yield* makePrepare(manifest(), () => Effect.succeed({}))(
        prepareInput(service),
      );
      expect(fallback.baseUrl).toBe("https://model.test/v1");
      const disallowedFallback = yield* makePrepare(
        manifest({ permissions: { allowedHosts: ["plugin.test"], allowedEnv: [] } }),
        () => Effect.succeed({}),
      )(prepareInput(service)).pipe(Effect.flip);
      expect(disallowedFallback.detail).toBe("The plugin URL is not allowed.");
      const escaped = yield* makePrepare(
        manifest({ permissions: { allowedHosts: ["plugin.test"], allowedEnv: [] } }),
        () => Effect.succeed({ baseUrl: "https://service.test/v1" }),
      )(prepareInput(service)).pipe(Effect.flip);
      expect(escaped.detail).toBe("The plugin URL is not allowed.");
      const overridden = yield* makePrepare(
        manifest({ permissions: { allowedHosts: ["plugin.test"], allowedEnv: [] } }),
        () => Effect.succeed({ baseUrl: "https://plugin.test/v2" }),
      )(prepareInput(service));
      expect(overridden.baseUrl).toBe("https://plugin.test/v2");
    }),
  );

  it.effect("caches by model by default and by service only within a protocol", () =>
    Effect.gen(function* () {
      const service = config({
        protocols: ["openai-chat", "anthropic-messages"],
        baseUrl: "https://plugin.test/v1",
        models: [
          { id: "model-a", capabilities: null },
          { id: "model-b", capabilities: null, baseUrl: "https://model.test/v1" },
        ],
      });
      let modelCalls = 0;
      const modelPrepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          modelCalls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer token-${modelCalls}` },
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const first = yield* modelPrepare(prepareInput(service, { modelId: "model-a" }));
      expect(yield* modelPrepare(prepareInput(service, { modelId: "model-a" }))).toBe(first);
      expect(modelCalls).toBe(1);
      const secondModel = yield* modelPrepare(prepareInput(service, { modelId: "model-b" }));
      expect(secondModel).not.toBe(first);
      expect(secondModel.baseUrl).toBe("https://model.test/v1");
      expect(modelCalls).toBe(2);
      expect(yield* modelPrepare(prepareInput(service, { modelId: "model-a" }))).toBe(first);
      expect(modelCalls).toBe(2);

      let serviceCalls = 0;
      const servicePrepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          serviceCalls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer service-token-${serviceCalls}` },
            expiresAt: isoAfter(now, 60_000),
            cacheScope: "service" as const,
          };
        }),
      );
      const sharedService = config({
        protocols: ["openai-chat", "anthropic-messages"],
        baseUrl: "https://plugin.test/v1",
        models: [
          { id: "model-a", capabilities: null },
          { id: "model-b", capabilities: null },
        ],
      });
      const sharedA = yield* servicePrepare(prepareInput(sharedService, { modelId: "model-a" }));
      const sharedB = yield* servicePrepare(prepareInput(sharedService, { modelId: "model-b" }));
      expect(sharedB).toBe(sharedA);
      expect(serviceCalls).toBe(1);
      const otherProtocol = yield* servicePrepare(
        prepareInput(sharedService, { modelId: "model-a", protocol: "anthropic-messages" }),
      );
      expect(otherProtocol).not.toBe(sharedA);
      expect(otherProtocol.headers.authorization).toBe("Bearer service-token-2");
      expect(otherProtocol.baseUrl).toBe("https://plugin.test/v1");
      expect(serviceCalls).toBe(2);
      const guardedService = config({
        protocols: ["openai-chat", "anthropic-messages"],
        baseUrl: "https://plugin.test/v1",
        models: [
          { id: "model-a", capabilities: null },
          { id: "model-b", capabilities: null, baseUrl: "https://model.test/v1" },
        ],
      });
      const guarded = yield* servicePrepare(prepareInput(guardedService, { modelId: "model-b" }));
      expect(guarded).not.toBe(sharedA);
      expect(guarded.baseUrl).toBe("https://model.test/v1");
      expect(serviceCalls).toBe(3);
      expect(yield* servicePrepare(prepareInput(sharedService, { modelId: "model-a" }))).toBe(
        sharedA,
      );
    }),
  );

  it.effect("pre-refreshes expiring routes and does not reuse request or timeless results", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let calls = 0;
      const prepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          calls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer token-${calls}` },
            expiresAt: isoAfter(now, 10_000),
          };
        }),
      );
      const route = yield* prepare(prepareInput(service));
      expect(yield* prepare(prepareInput(service))).toBe(route);
      yield* TestClock.adjust(Duration.seconds(5));
      expect(yield* prepare(prepareInput(service))).toBe(route);
      expect(calls).toBe(1);
      yield* TestClock.adjust(Duration.seconds(4));
      const refreshed = yield* prepare(prepareInput(service));
      expect(refreshed).not.toBe(route);
      expect(calls).toBe(2);
      yield* TestClock.adjust(Duration.seconds(10));
      yield* prepare(prepareInput(service));
      expect(calls).toBe(3);

      let requestCalls = 0;
      const requestPrepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          requestCalls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer request-${requestCalls}` },
            expiresAt: isoAfter(now, 60_000),
            cacheScope: "request" as const,
          };
        }),
      );
      yield* requestPrepare(prepareInput(service));
      yield* requestPrepare(prepareInput(service));
      expect(requestCalls).toBe(2);

      let timelessCalls = 0;
      const timelessPrepare = makePrepare(manifest(), () =>
        Effect.sync(() => {
          timelessCalls++;
          return { headers: { authorization: `Bearer timeless-${timelessCalls}` } };
        }),
      );
      yield* timelessPrepare(prepareInput(service));
      yield* timelessPrepare(prepareInput(service));
      expect(timelessCalls).toBe(2);

      const expired = yield* makePrepare(manifest(), () =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: "Bearer expired" },
            expiresAt: isoAfter(now, -1_000),
          };
        }),
      )(prepareInput(service));
      expect(expired.headers.authorization).toBe("Bearer expired");
    }),
  );

  it.effect("invalidates cached routes when the service configuration changes", () =>
    Effect.gen(function* () {
      let calls = 0;
      const prepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          calls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer token-${calls}` },
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      yield* prepare(prepareInput(service));
      yield* prepare(prepareInput(service));
      expect(calls).toBe(1);
      yield* prepare(prepareInput({ ...service, apiKey: "rotated-key" }));
      expect(calls).toBe(2);
      yield* prepare(prepareInput({ ...service, apiKey: "rotated-key" }));
      expect(calls).toBe(2);
      yield* prepare(
        prepareInput({ ...service, apiKey: "rotated-key", headers: { "x-extra": "new" } }),
      );
      expect(calls).toBe(3);
    }),
  );

  it.effect("coalesces concurrent prepares and shares the same route identity", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let calls = 0;
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const prepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          calls++;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(gate);
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer shared-${calls}` },
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const firstFiber = yield* prepare(prepareInput(service)).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const secondStarted = yield* Deferred.make<void>();
      const secondFiber = yield* Effect.gen(function* () {
        yield* Deferred.succeed(secondStarted, undefined);
        return yield* prepare(prepareInput(service));
      }).pipe(Effect.forkChild);
      yield* Deferred.await(secondStarted);
      yield* Deferred.succeed(gate, undefined);
      const first = yield* Fiber.join(firstFiber);
      const second = yield* Fiber.join(secondFiber);
      expect(calls).toBe(1);
      expect(second).toBe(first);

      let serviceCalls = 0;
      const serviceStarted = yield* Deferred.make<void>();
      const serviceGate = yield* Deferred.make<void>();
      const servicePrepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          serviceCalls++;
          yield* Deferred.succeed(serviceStarted, undefined);
          yield* Deferred.await(serviceGate);
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: "Bearer service-shared" },
            expiresAt: isoAfter(now, 60_000),
            cacheScope: "service" as const,
          };
        }),
      );
      const modelA = yield* servicePrepare(prepareInput(service, { modelId: "model-a" })).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(serviceStarted);
      const modelBStarted = yield* Deferred.make<void>();
      const modelB = yield* Effect.gen(function* () {
        yield* Deferred.succeed(modelBStarted, undefined);
        return yield* servicePrepare(prepareInput(service, { modelId: "model-b" }));
      }).pipe(Effect.forkChild);
      yield* Deferred.await(modelBStarted);
      yield* Deferred.succeed(serviceGate, undefined);
      const a = yield* Fiber.join(modelA);
      const b = yield* Fiber.join(modelB);
      expect(serviceCalls).toBe(1);
      expect(b).toBe(a);
    }),
  );

  it.effect("forces one refresh on stale previous routes and ignores late 401 responses", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      const calls: Array<Readonly<Record<string, unknown>>> = [];
      const prepare = makePrepare(manifest(), (params) =>
        Effect.gen(function* () {
          calls.push(params);
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: {
              authorization:
                params.previousError === undefined ? "Bearer initial" : "Bearer refreshed",
            },
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const input = prepareInput(service);
      const initial = yield* prepare(input);
      expect(initial.headers.authorization).toBe("Bearer initial");
      expect(calls[0]).toEqual({ modelId: "model-a", protocol: "openai-chat", attempt: 1 });
      const refreshed = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(refreshed.headers.authorization).toBe("Bearer refreshed");
      expect(refreshed).not.toBe(initial);
      expect(calls[1]).toEqual({
        modelId: "model-a",
        protocol: "openai-chat",
        attempt: 2,
        previousError: { status: 401 },
      });
      const late = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(late).toBe(refreshed);
      expect(calls).toHaveLength(2);
      const older = yield* prepare({ ...input, attempt: 2, previous: prepared() });
      expect(older).toBe(refreshed);
      expect(calls).toHaveLength(2);
    }),
  );

  it.effect("coalesces concurrent stale 401 responses into one forced refresh", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let calls = 0;
      const refreshStarted = yield* Deferred.make<void>();
      const refreshGate = yield* Deferred.make<void>();
      const prepare = makePrepare(manifest(), (params) =>
        Effect.gen(function* () {
          calls++;
          if (params.previousError !== undefined) {
            yield* Deferred.succeed(refreshStarted, undefined);
            yield* Deferred.await(refreshGate);
          }
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: {
              authorization:
                params.previousError === undefined ? "Bearer initial" : "Bearer refreshed",
            },
            expiresAt: isoAfter(now, 60_000),
          };
        }),
      );
      const input = prepareInput(service);
      const initial = yield* prepare(input);
      const first = yield* prepare({ ...input, attempt: 2, previous: initial }).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(refreshStarted);
      const secondStarted = yield* Deferred.make<void>();
      const second = yield* Effect.gen(function* () {
        yield* Deferred.succeed(secondStarted, undefined);
        return yield* prepare({ ...input, attempt: 2, previous: initial });
      }).pipe(Effect.forkChild);
      yield* Deferred.await(secondStarted);
      yield* Deferred.succeed(refreshGate, undefined);
      const a = yield* Fiber.join(first);
      const b = yield* Fiber.join(second);
      expect(calls).toBe(2);
      expect(a.headers.authorization).toBe("Bearer refreshed");
      expect(b).toBe(a);
      const late = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(late).toBe(a);
      expect(calls).toBe(2);
    }),
  );

  it.effect("keeps forced refresh single-use for non-cacheable plugin routes", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let calls = 0;
      const prepare = makePrepare(manifest(), (params) =>
        Effect.sync(() => {
          calls++;
          return {
            headers: {
              authorization:
                params.previousError === undefined ? "Bearer initial" : "Bearer refreshed",
            },
            cacheScope: "request" as const,
          };
        }),
      );
      const input = prepareInput(service);
      const initial = yield* prepare(input);
      const refreshed = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(calls).toBe(2);
      const late = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(late).toBe(refreshed);
      expect(calls).toBe(2);
      yield* prepare(input);
      expect(calls).toBe(3);
    }),
  );

  it.effect("does not reuse expired superseded routes after a forced refresh", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let calls = 0;
      const prepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          calls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer token-${calls}` },
            expiresAt: isoAfter(now, 10_000),
          };
        }),
      );
      const input = prepareInput(service);
      const initial = yield* prepare(input);
      const refreshed = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(refreshed.headers.authorization).toBe("Bearer token-2");
      yield* TestClock.adjust(Duration.seconds(10));
      const again = yield* prepare({ ...input, attempt: 2, previous: initial });
      expect(again.headers.authorization).toBe("Bearer token-3");
      expect(calls).toBe(3);

      let staleCalls = 0;
      const stalePrepare = makePrepare(manifest(), () =>
        Effect.gen(function* () {
          staleCalls++;
          const now = yield* Clock.currentTimeMillis;
          return {
            headers: { authorization: `Bearer stale-${staleCalls}` },
            expiresAt: isoAfter(now, -1_000),
          };
        }),
      );
      const staleInitial = yield* stalePrepare(input);
      const staleRefreshed = yield* stalePrepare({
        ...input,
        attempt: 2,
        previous: staleInitial,
      });
      const staleLate = yield* stalePrepare({
        ...input,
        attempt: 2,
        previous: staleInitial,
      });
      expect(staleLate).not.toBe(staleRefreshed);
      expect(staleCalls).toBe(3);
    }),
  );
});

describe("auth command prepare", () => {
  const cliManifest = (patch: Partial<ModelServicePluginManifest> = {}) =>
    manifest({ capabilities: ["auth.command"], ...patch });

  it.effect("applies authentication header modes and strips static credentials", () =>
    Effect.gen(function* () {
      let token = 0;
      const prepare = makePrepare(cliManifest(), () =>
        Effect.sync(() => {
          token++;
          return { token: `cli-token-${token}`, ttlSeconds: 10 };
        }),
      );
      const anthropic = config({
        protocols: ["anthropic-messages"],
        baseUrl: "https://cli.test/v1",
        apiKey: "static-key",
        headers: { "x-extra": "1" },
        models: [],
      });
      const route = yield* prepare(prepareInput(anthropic));
      expect(route.baseUrl).toBe("https://cli.test/v1");
      expect(route.headers).toEqual({
        "anthropic-version": "2023-06-01",
        "x-extra": "1",
        "x-api-key": "cli-token-1",
      });
      const cached = yield* prepare(prepareInput(anthropic));
      expect(cached).toBe(route);
      yield* TestClock.adjust(Duration.seconds(9));
      const refreshed = yield* prepare(prepareInput(anthropic));
      expect(refreshed.headers["x-api-key"]).toBe("cli-token-2");
      expect(token).toBe(2);

      const bearer = yield* prepare(prepareInput({ ...anthropic, authHeaderMode: "bearer" }));
      expect(bearer.headers.authorization).toBe("Bearer cli-token-3");
      expect(bearer.headers["x-api-key"]).toBeUndefined();
      const geminiDefault = yield* prepare(
        prepareInput({
          ...anthropic,
          protocols: ["gemini"],
          baseUrl: "https://cli.test/v1",
        }),
      );
      expect(geminiDefault.headers["x-goog-api-key"]).toBe("cli-token-4");
      const geminiXApiKey = yield* prepare(
        prepareInput({
          ...anthropic,
          protocols: ["gemini"],
          authHeaderMode: "x-api-key",
        }),
      );
      expect(geminiXApiKey.headers["x-api-key"]).toBe("cli-token-5");
      expect(geminiXApiKey.headers["x-goog-api-key"]).toBeUndefined();
    }),
  );

  it.effect("checks the final URL and validates the auth command result", () =>
    Effect.gen(function* () {
      const service = config({
        baseUrl: "https://service.test/v1",
        authCommand: "cli-auth",
        models: [],
      });
      const value = yield* makePrepare(
        cliManifest({ permissions: { allowedHosts: ["cli.test"], allowedEnv: [] } }),
        () => Effect.succeed({ token: "cli-token", ttlSeconds: 60 }),
      )(prepareInput(service)).pipe(Effect.flip);
      expect(value.detail).toBe("The plugin URL is not allowed.");
      const allowed = yield* makePrepare(
        cliManifest({ permissions: { allowedHosts: ["service.test"], allowedEnv: [] } }),
        () => Effect.succeed({ token: "cli-token", ttlSeconds: 60 }),
      )(prepareInput(service));
      expect(allowed.baseUrl).toBe("https://service.test/v1");
      const modelService = config({
        baseUrl: "https://service.test/v1",
        authCommand: "cli-auth",
        models: [{ id: "model-a", capabilities: null, baseUrl: "https://cli.test/v1" }],
      });
      const fromModel = yield* makePrepare(
        cliManifest({ permissions: { allowedHosts: ["cli.test"], allowedEnv: [] } }),
        () => Effect.succeed({ token: "cli-token", ttlSeconds: 60 }),
      )(prepareInput(modelService));
      expect(fromModel.baseUrl).toBe("https://cli.test/v1");

      for (const result of [
        null,
        { token: "", ttlSeconds: 60 },
        { token: "cli-token", ttlSeconds: 0 },
        { token: "cli-token", ttlSeconds: -1 },
        { token: "cli-token", ttlSeconds: Number.NaN },
        { token: "cli-token", ttlSeconds: "60" },
        { token: "secret-token\r\nX-Evil: injected", ttlSeconds: 60 },
      ]) {
        const error = yield* makePrepare(cliManifest(), () => Effect.succeed(result))(
          prepareInput(service),
        ).pipe(Effect.flip);
        expect(error.detail).not.toContain("secret-token");
      }
      let calls: Array<Readonly<Record<string, unknown>>> = [];
      const forced = makePrepare(cliManifest(), (params) =>
        Effect.sync(() => {
          calls = [...calls, params];
          return {
            token: params.previousError ? "refreshed-token" : "initial-token",
            ttlSeconds: 60,
          };
        }),
      );
      const initial = yield* forced(prepareInput(service));
      const next = yield* forced({ ...prepareInput(service), attempt: 2, previous: initial });
      expect(next.headers.authorization).toBe("Bearer refreshed-token");
      expect(calls[1]).toMatchObject({ previousError: { status: 401 } });
      const late = yield* forced({ ...prepareInput(service), attempt: 2, previous: initial });
      expect(late).toBe(next);
      expect(calls).toHaveLength(2);
    }),
  );

  it.effect("caches auth command tokens by model with TTL expiration", () =>
    Effect.gen(function* () {
      const service = config({
        baseUrl: "https://cli.test/v1",
        authCommand: "cli-auth",
        models: [{ id: "model-b", capabilities: null }],
      });
      let calls = 0;
      const prepare = makePrepare(cliManifest(), () =>
        Effect.sync(() => {
          calls++;
          return { token: `token-${calls}`, ttlSeconds: 5 };
        }),
      );
      const a = yield* prepare(prepareInput(service));
      const b = yield* prepare(prepareInput(service, { modelId: "model-b" }));
      expect(b).not.toBe(a);
      expect(calls).toBe(2);
      yield* TestClock.adjust(Duration.seconds(5));
      const next = yield* prepare(prepareInput(service));
      expect(next).not.toBe(a);
      expect(calls).toBe(3);
    }),
  );
});

describe("plugin prepare capability guard", () => {
  it.effect("fails closed when the manifest cannot prepare routes", () =>
    Effect.gen(function* () {
      const service = config({ baseUrl: "https://plugin.test/v1", models: [] });
      let called = false;
      const prepare = makePrepare(manifest({ capabilities: ["request.models"] }), () => {
        called = true;
        return Effect.succeed({});
      });
      const error = yield* prepare(prepareInput(service)).pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelServiceError);
      expect(error.detail).toContain("does not support");
      expect(called).toBe(false);
    }),
  );
});
