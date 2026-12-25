import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ModelServiceConfig,
  ModelServiceError,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerConfigStreamEvent,
  UsageLimitSourceId,
  applyUsageLimitSourceCheckStamps,
  usageLimitSourceCheckStamps,
  type ServerProvider,
  type ServerSettings as ServerSettingsValue,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ModelServicePlugins from "../modelServices/plugins.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";

const NOW = Date.parse("2026-11-13T12:00:00.000Z");

const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);
const decodeModelServiceConfig = Schema.decodeSync(ModelServiceConfig);

it.effect("publishes validated HTTP quotas as display-only accounts", () => {
  const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 };
  const accounts = [
    { id: "account", label: "External plan", providerInstanceId: "work-codex", windows: [window] },
  ];
  let usedPercent = 35;
  let oversized = false;
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      expect(url.href).toBe("https://quota.test/v1");
      expect(request.headers.authorization).toBe("Bearer test-token");
      return HttpClientResponse.fromWeb(
        request,
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({
                    version: 1,
                    accounts: [{ ...accounts[0], windows: [{ ...window, usedPercent }] }],
                  }),
                ),
              );
              if (oversized) controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
              controller.close();
            },
          }),
        ),
      );
    }),
  );
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    yield* sources.refresh;
    const [snapshot] = yield* sources.current;
    expect(snapshot).toMatchObject({ kind: "http", accounts: [], quotaAccounts: accounts });
    expect(snapshot?.endpoint).toBeUndefined();
    usedPercent = 101;
    yield* sources.refresh;
    const [failed] = yield* sources.current;
    expect(failed).toMatchObject({ accounts: [], error: "Could not read the HTTP quota source." });
    expect(failed?.quotaAccounts).toBeUndefined();
    usedPercent = 35;
    oversized = true;
    yield* sources.refresh;
    expect((yield* sources.current)[0]).toMatchObject({
      accounts: [],
      error: "Could not read the HTTP quota source.",
    });
  }).pipe(
    Effect.provide([
      ServerSettings.layerTest({
        usageLimitSources: {
          [UsageLimitSourceId.make("quota")]: {
            kind: "http",
            url: "https://quota.test/v1",
            managementKey: "test-token",
            enabled: true,
          },
        },
      }),
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(false),
      }),
      Layer.succeed(HttpClient.HttpClient, client),
      NodeCrypto.layer,
    ]),
    Effect.scoped,
  );
});

const countHttpQuotaReadsAfterProfileSwitch = (
  from: "performance" | "battery-saver",
  to: "performance" | "battery-saver",
) => {
  let requests = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests += 1;
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          version: 1,
          accounts: [
            {
              id: "account",
              label: "External plan",
              windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 }],
            },
          ],
        }),
      );
    }),
  );
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const updates = yield* Queue.unbounded<ServerSettingsValue>();
    const seen = yield* Queue.unbounded<void>();
    const select = (profile: "performance" | "battery-saver") =>
      settings.updateSettings({ backgroundActivity: { profile, schemaVersion: 1, overrides: {} } });
    yield* select(from);
    const sources = yield* UsageLimitSources.make.pipe(
      Effect.provideService(ServerSettings.ServerSettingsService, {
        ...settings,
        subscribeChanges: Effect.succeed(
          Stream.fromQueue(updates).pipe(Stream.tap(() => Queue.offer(seen, undefined))),
        ),
      }),
    );
    yield* sources.streamChanges.pipe(
      Stream.filter((rows) => rows.length > 0),
      Stream.runHead,
    );
    yield* TestClock.adjust("10 seconds");
    yield* Queue.offer(updates, yield* select(to));
    yield* Queue.take(seen);
    yield* TestClock.adjust("65 seconds");
    return requests;
  }).pipe(
    Effect.provide([
      Layer.succeed(SecretResolver.SecretResolver, {
        label: (provider) => Effect.succeed(provider),
        read: (references) => Effect.succeed(references.map(() => undefined)),
        invalidate: () => Effect.void,
      }),
      ServerSettings.layerTest({
        usageLimitSources: {
          [UsageLimitSourceId.make("quota")]: {
            kind: "http",
            url: "https://quota.test/v1",
            managementKey: "test-token",
            enabled: true,
          },
        },
      }),
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(true),
      }),
      Layer.succeed(HttpClient.HttpClient, client),
      NodeCrypto.layer,
    ]),
  );
};

it.effect("an HTTP quota refresh moves to the shorter interval when the profile speeds up", () =>
  Effect.gen(function* () {
    expect(yield* countHttpQuotaReadsAfterProfileSwitch("battery-saver", "performance")).toBe(2);
  }),
);

it.effect("an HTTP quota refresh drops the old shorter timer when the profile slows down", () =>
  Effect.gen(function* () {
    expect(yield* countHttpQuotaReadsAfterProfileSwitch("performance", "battery-saver")).toBe(1);
  }),
);

it.effect("keeps malformed source URLs encodable for config subscribers", () =>
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    yield* sources.refresh;
    const snapshots = yield* sources.current;
    expect(snapshots.map((source) => source.label)).toEqual([
      "local-hub",
      "opaque-hub",
      "Named hub",
      "hub.test:8317",
      "Usage limit source",
    ]);
    expect(snapshots.map(({ endpoint }) => endpoint)).toEqual([
      undefined,
      undefined,
      undefined,
      "https://hub.test:8317/team-a",
      undefined,
    ]);
    expect(() =>
      encodeConfigEvent({
        version: 1,
        type: "usageLimitSourcesUpdated",
        payload: { sources: snapshots },
      }),
    ).not.toThrow();
    expect(snapshots.every((source) => source.error === "No management key configured.")).toBe(
      true,
    );
  }).pipe(
    Effect.provide([
      ServerSettings.layerTest({
        usageLimitSources: {
          [UsageLimitSourceId.make("local-hub")]: {
            kind: "cliproxy",
            url: "localhost:8317",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make("opaque-hub")]: {
            kind: "cliproxy",
            url: "file:///tmp/hub",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make("named-hub")]: {
            kind: "cliproxy",
            url: "localhost:8317",
            label: "Named hub",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make("valid-hub")]: {
            kind: "cliproxy",
            url: "https://hub.test:8317/team-a/management.html?view=limits#section",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make(" ")]: {
            kind: "cliproxy",
            url: "localhost:8317",
            managementKey: "",
            enabled: true,
          },
        },
      }),
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(false),
      }),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unexpected network request")),
      ),
      NodeCrypto.layer,
    ]),
    Effect.scoped,
  ),
);

it.effect(
  "keeps checkedAt fresh for pooled multi-environment limits on unchanged polls while ignoring unrelated settings edits",
  () => {
    let usedPercent = 35;
    let pollCount = 0;
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (new URL(request.url).pathname.endsWith("/auth-files")) {
          pollCount += 1;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              files: [
                {
                  id: "first.json",
                  auth_index: "a",
                  provider: "codex",
                  email: "first@example.com",
                  id_token: { chatgpt_account_id: "account-a" },
                },
              ],
            }),
          );
        }
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            status_code: 200,
            body: JSON.stringify({
              plan_type: "pro",
              rate_limit: {
                secondary_window: {
                  used_percent: usedPercent,
                  reset_at: 4070908800,
                  limit_window_seconds: 604800,
                },
              },
            }),
          }),
        );
      }),
    );
    const hubSettings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: {
        [UsageLimitSourceId.make("hub")]: {
          kind: "cliproxy",
          url: "http://hub.test:8317",
          managementKey: "management-secret",
          enabled: true,
        },
      },
    };
    const otherEnvironmentProvider = (checkedAt: string): ServerProvider => ({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "first@example.com", label: "Pro" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 60 }],
      },
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const settingsChanges = yield* Queue.unbounded<ServerSettingsValue>();
      const settingsPulled = yield* Queue.unbounded<void>();
      const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed(hubSettings),
        subscribeChanges: Effect.succeed(
          Stream.fromQueue(settingsChanges).pipe(
            Stream.tap(() => Queue.offer(settingsPulled, undefined)),
          ),
        ),
      });
      const sources = yield* UsageLimitSources.make.pipe(Effect.provide(settingsLayer));

      const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.length > 0),
        Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
        Effect.forkScoped,
      );
      // Wait for the startup refresh to settle before exercising subsequent refreshes and settings edits.
      const initial = yield* Queue.take(emissions);
      expect(initial[0]?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(35);
      const initialCheckedAt = initial[0]!.checkedAt;
      const peerCheckedAt = DateTime.formatIso(DateTime.makeUnsafe(NOW + 60_000));
      const expectedRefreshedAt = DateTime.formatIso(DateTime.makeUnsafe(NOW + 120_000));

      const hubEnv = EnvironmentId.make("env-hub");
      const peerEnv = EnvironmentId.make("env-peer");
      const pooledFor = (hubSources: ReadonlyArray<UsageLimitSourceSnapshot>) =>
        collectLimitAccounts(
          new Map([
            [
              hubEnv,
              {
                entry: { target: { label: "Hub" } },
                serverConfig: { providers: [], usageLimitSources: hubSources },
              },
            ],
            [
              peerEnv,
              {
                entry: { target: { label: "Peer" } },
                serverConfig: { providers: [otherEnvironmentProvider(peerCheckedAt)] },
              },
            ],
          ]),
        );

      // Before the hub re-polls, the peer's newer reading wins.
      expect(pooledFor(initial)[0]?.limits.windows[0]?.usedPercent).toBe(60);

      // A successful hub poll with unchanged quota advances checkedAt so the hub wins again.
      yield* TestClock.adjust("2 minutes");
      yield* sources.refresh;
      const refreshed = yield* Queue.take(emissions);
      const refreshedCheckedAt = refreshed[0]!.checkedAt;
      expect(refreshedCheckedAt).toBe(expectedRefreshedAt);
      expect(refreshedCheckedAt > initialCheckedAt).toBe(true);
      expect((yield* sources.current)[0]?.checkedAt).toBe(refreshedCheckedAt);

      // Applying only the compact check-stamp delta keeps the pooled hub reading freshest.
      const stamps = usageLimitSourceCheckStamps(initial, refreshed);
      const clientSources = applyUsageLimitSourceCheckStamps(initial, stamps);
      expect(pooledFor(clientSources)[0]?.limits.checkedAt).toBe(expectedRefreshedAt);
      expect(pooledFor(clientSources)[0]?.limits.windows[0]?.usedPercent).toBe(35);

      // Unrelated settings edits with structurally identical usageLimitSources do not trigger a poll.
      const pollsBeforeSettingsEdit = pollCount;
      yield* Queue.offer(settingsChanges, {
        ...hubSettings,
        defaultAutoPull: !hubSettings.defaultAutoPull,
        usageLimitSources: structuredClone(hubSettings.usageLimitSources),
      });
      yield* Queue.take(settingsPulled);
      yield* Queue.offer(settingsChanges, {
        ...hubSettings,
        defaultAutoPull: hubSettings.defaultAutoPull,
        usageLimitSources: structuredClone(hubSettings.usageLimitSources),
      });
      yield* Queue.take(settingsPulled);
      yield* Effect.yieldNow;
      expect(pollCount).toBe(pollsBeforeSettingsEdit);

      // A real quota change publishes immediately as the very next stream item.
      usedPercent = 52;
      yield* TestClock.adjust("1 minute");
      yield* sources.refresh;
      const updated = yield* Queue.take(emissions);
      expect(updated[0]?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(52);
    }).pipe(
      Effect.provide([
        Layer.mock(BackgroundPolicy.BackgroundPolicy)({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "subscribes to settings changes before the initial getSettings read so edits in flight are not missed",
  () => {
    const addedSettings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: {
        [UsageLimitSourceId.make("late-hub")]: {
          kind: "cliproxy",
          url: "http://late-hub.test:8317",
          managementKey: "management-secret",
          enabled: true,
        },
      },
    };
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (new URL(request.url).pathname.endsWith("/auth-files")) {
          return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
        }
        return HttpClientResponse.fromWeb(request, Response.json({ status_code: 200, body: "{}" }));
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const changesPubSub = yield* PubSub.unbounded<ServerSettingsValue>();
      const releaseInitialReads = yield* Deferred.make<void>();
      const allInitialReadsStarted = yield* Deferred.make<void>();
      let initialPhase = true;
      let waitingInitialReads = 0;
      let currentSettings: ServerSettingsValue = DEFAULT_SERVER_SETTINGS;

      const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.suspend(() => {
          // Hold startup getSettings reads (watcher, interval, initial refresh) while an edit lands.
          if (initialPhase) {
            waitingInitialReads += 1;
            const notify =
              waitingInitialReads === 3
                ? Deferred.succeed(allInitialReadsStarted, undefined)
                : Effect.void;
            return notify.pipe(
              Effect.andThen(Deferred.await(releaseInitialReads)),
              Effect.as(DEFAULT_SERVER_SETTINGS),
            );
          }
          return Effect.sync(() => currentSettings);
        }),
        subscribeChanges: PubSub.subscribe(changesPubSub).pipe(
          Effect.map((subscription) => Stream.fromSubscription(subscription)),
        ),
      });

      const sources = yield* UsageLimitSources.make.pipe(Effect.provide(settingsLayer));
      const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.length > 0),
        Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
        Effect.forkScoped,
      );

      yield* Deferred.await(allInitialReadsStarted);
      // Publish the new source while the watcher's initial getSettings is still in flight.
      initialPhase = false;
      currentSettings = addedSettings;
      yield* PubSub.publish(changesPubSub, addedSettings);
      yield* Deferred.succeed(releaseInitialReads, undefined);

      const snapshots = yield* Queue.take(emissions);
      expect(snapshots.map((source) => source.id)).toEqual(["late-hub"]);
    }).pipe(
      Effect.provide([
        Layer.mock(BackgroundPolicy.BackgroundPolicy)({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "publishes plugin usage as HTTP quota sources with isolated failures and unique ids",
  () => {
    const client = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({
            version: 1,
            accounts: [
              {
                id: "configured",
                label: "Configured plan",
                windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 10 }],
              },
            ],
          }),
        ),
      ),
    );
    const quotaId = ModelServiceId.make("quota-plugin");
    const brokenId = ModelServiceId.make("broken-plugin");
    const silentId = ModelServiceId.make("silent-plugin");
    const disabledId = ModelServiceId.make("disabled-plugin");
    const calls: Array<ModelServiceId> = [];
    const host = {
      manage: () => Effect.die("Unexpected plugin management call"),
      discover: () => Effect.die("Unexpected plugin discovery call"),
      prepare: () => Effect.die("Unexpected plugin prepare call"),
      usage: (id: ModelServiceId) => {
        calls.push(id);
        if (id === quotaId) {
          return Effect.succeed({
            version: 1 as const,
            accounts: [
              {
                id: "plugin-account",
                label: "Plugin plan",
                windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 42 }],
              },
            ],
          });
        }
        if (id === brokenId) {
          return Effect.fail(
            new ModelServiceError({ detail: "upstream secret detail must not reach clients" }),
          );
        }
        if (id === silentId) return Effect.succeed(null);
        return Effect.die("Unexpected plugin usage call");
      },
    } as unknown as ModelServicePlugins.PluginHost;
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      yield* sources.refresh;
      const snapshots = yield* sources.current;
      expect(new Set(snapshots.map((source) => source.id)).size).toBe(snapshots.length);
      expect(
        snapshots.find(
          (source) => source.id === UsageLimitSourceId.make("model-service:quota-plugin"),
        ),
      ).toMatchObject({
        kind: "http",
        accounts: [],
        quotaAccounts: [
          {
            id: "configured",
            windows: [{ id: "monthly", usedPercent: 10 }],
          },
        ],
      });
      const plugin = snapshots.find((source) => source.label === "Plugin quota");
      expect(snapshots.filter((source) => source.modelServiceId === quotaId)).toEqual([plugin]);
      expect(plugin).toMatchObject({
        id: UsageLimitSourceId.make("model-service:quota-plugin#1"),
        kind: "http",
        accounts: [],
        quotaAccounts: [
          {
            id: "plugin-account",
            windows: [{ id: "monthly", usedPercent: 42 }],
          },
        ],
      });
      const broken = snapshots.find(
        (source) => source.id === UsageLimitSourceId.make("model-service:broken-plugin"),
      );
      expect(broken).toMatchObject({
        kind: "http",
        label: "Broken plugin",
        accounts: [],
        error: "Could not read plugin usage.",
      });
      expect(broken?.quotaAccounts).toBeUndefined();
      expect(JSON.stringify(snapshots)).not.toContain("upstream secret detail");
      expect(snapshots.some((source) => source.label === "Silent plugin")).toBe(false);
      expect(snapshots.some((source) => source.label === "Disabled plugin")).toBe(false);
      expect(calls).not.toContain(disabledId);
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [UsageLimitSourceId.make("model-service:quota-plugin")]: {
              kind: "http",
              url: "https://quota.test/v1",
              managementKey: "test-token",
              enabled: true,
            },
          },
          modelServices: {
            [quotaId]: {
              name: "Plugin quota",
              baseUrl: "https://plugin.test/v1",
              protocols: ["openai-chat" as const],
              driver: { kind: "quota-driver", config: {}, secrets: {} },
              models: [],
              enabled: true,
            },
            [brokenId]: {
              name: "Broken plugin",
              baseUrl: "https://broken.test/v1",
              protocols: ["openai-chat" as const],
              driver: { kind: "broken-driver", config: {}, secrets: {} },
              models: [],
              enabled: true,
            },
            [silentId]: {
              name: "Silent plugin",
              baseUrl: "https://silent.test/v1",
              protocols: ["openai-chat" as const],
              driver: { kind: "silent-driver", config: {}, secrets: {} },
              models: [],
              enabled: true,
            },
            [disabledId]: {
              name: "Disabled plugin",
              baseUrl: "https://disabled.test/v1",
              protocols: ["openai-chat" as const],
              driver: { kind: "disabled-driver", config: {}, secrets: {} },
              models: [],
              enabled: false,
            },
          },
        }),
        Layer.succeed(ModelServicePlugins.ModelServicePlugins, host),
        Layer.mock(BackgroundPolicy.BackgroundPolicy)({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
      Effect.scoped,
    );
  },
);

it.effect("polls plugin usage on settings changes and removes deleted services", () => {
  const serviceId = ModelServiceId.make("quota-plugin");
  const serviceConfig = decodeModelServiceConfig({
    name: "Plugin quota",
    baseUrl: "https://plugin.test/v1",
    protocols: ["openai-chat"],
    driver: { kind: "quota-driver", config: {}, secrets: {} },
    models: [],
    enabled: true,
  });
  const initial: ServerSettingsValue = {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: { [serviceId]: serviceConfig },
  };
  let current = initial;
  let usedPercent = 42;
  let calls = 0;
  const host = {
    manage: () => Effect.die("Unexpected plugin management call"),
    discover: () => Effect.die("Unexpected plugin discovery call"),
    prepare: () => Effect.die("Unexpected plugin prepare call"),
    usage: (id: ModelServiceId) => {
      if (id !== serviceId) return Effect.succeed(null);
      calls += 1;
      return Effect.succeed({
        version: 1 as const,
        accounts: [
          {
            id: "plugin-account",
            label: "Plugin plan",
            windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent }],
          },
        ],
      });
    },
  } as unknown as ModelServicePlugins.PluginHost;
  return Effect.gen(function* () {
    const changes = yield* Queue.unbounded<ServerSettingsValue>();
    const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.sync(() => current),
      subscribeChanges: Effect.succeed(Stream.fromQueue(changes)),
    });
    const sources = yield* UsageLimitSources.make.pipe(
      Effect.provide(
        Layer.merge(settingsLayer, Layer.succeed(ModelServicePlugins.ModelServicePlugins, host)),
      ),
    );
    const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
    yield* sources.streamChanges.pipe(
      Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
      Effect.forkScoped,
    );
    let initialSnapshots = yield* Queue.take(emissions);
    while (initialSnapshots.length === 0) initialSnapshots = yield* Queue.take(emissions);
    expect(initialSnapshots).toHaveLength(1);
    expect(initialSnapshots[0]).toMatchObject({
      kind: "http",
      label: "Plugin quota",
      quotaAccounts: [
        {
          id: "plugin-account",
          windows: [{ id: "monthly", usedPercent: 42 }],
        },
      ],
    });
    expect(calls).toBe(1);
    current = { ...initial, modelServices: {} };
    yield* Queue.offer(changes, current);
    expect(yield* Queue.take(emissions)).toEqual([]);
    usedPercent = 55;
    current = {
      ...initial,
      modelServices: { [serviceId]: { ...serviceConfig, name: "Renamed plugin" } },
    };
    yield* Queue.offer(changes, current);
    const renamed = yield* Queue.take(emissions);
    expect(renamed[0]).toMatchObject({
      label: "Renamed plugin",
      quotaAccounts: [
        {
          id: "plugin-account",
          windows: [{ id: "monthly", usedPercent: 55 }],
        },
      ],
    });
    expect(calls).toBe(2);
  }).pipe(
    Effect.provide([
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(false),
      }),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unexpected network request")),
      ),
      NodeCrypto.layer,
    ]),
    Effect.scoped,
  );
});

it.effect("reads CLIProxyAPI hubs at most every 5 minutes on automatic refreshes", () => {
  let polls = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      if (new URL(request.url).pathname.endsWith("/auth-files")) {
        polls += 1;
        return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
      }
      return HttpClientResponse.fromWeb(request, Response.json({ status_code: 200, body: "{}" }));
    }),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const sources = yield* UsageLimitSources.make;
    yield* sources.streamChanges.pipe(
      Stream.filter((rows) => rows.length > 0),
      Stream.runHead,
    );
    expect(polls).toBe(1);
    for (let minute = 0; minute < 3; minute += 1) yield* TestClock.adjust("61 seconds");
    expect(polls).toBe(1);
    yield* sources.refresh;
    expect(polls).toBe(2);
    for (let minute = 0; minute < 6; minute += 1) yield* TestClock.adjust("61 seconds");
    expect(polls).toBeGreaterThan(2);
  }).pipe(
    Effect.provide([
      Layer.succeed(SecretResolver.SecretResolver, {
        label: (provider) => Effect.succeed(provider),
        read: (references) => Effect.succeed(references.map(() => undefined)),
        invalidate: () => Effect.void,
      }),
      ServerSettings.layerTest({
        backgroundActivity: { profile: "performance", schemaVersion: 1, overrides: {} },
        usageLimitSources: {
          [UsageLimitSourceId.make("hub")]: {
            kind: "cliproxy",
            url: "http://hub.test:8317",
            managementKey: "management-secret",
            enabled: true,
          },
        },
      }),
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(true),
      }),
      Layer.succeed(HttpClient.HttpClient, client),
      NodeCrypto.layer,
    ]),
  );
});
