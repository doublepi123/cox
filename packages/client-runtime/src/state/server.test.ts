import { CALM_HOST_PRESSURE } from "@t3tools/contracts";
import {
  EnvironmentId,
  ServerObservability,
  EnvironmentThemeId,
  ProviderInstanceId,
  UsageDay,
  UsageLimitSourceId,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleLegacyThreadMigrationPayload,
  type ServerLifecycleStreamEvent,
  type ServerLifecycleWelcomePayload,
  type UsageSummary,
  type UsageSummaryInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import * as Deferred from "effect/Deferred";

import * as Effect from "effect/Effect";

import * as Fiber from "effect/Fiber";

import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { RpcPermissionGuard } from "../rpc/client.ts";
import { bumpMcpGatewayRevision } from "./mcpGatewayRevision.ts";

import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyServerLifecycleEvent,
  createServerEnvironmentAtoms,
  diagnosticsHistorySinceTimestamp,
  hydrateUsageSummary,
  makeEnvironmentServerWelcomeState,
  makeEnvironmentServerConfigState,
  mergeIncrementalDiagnosticsBuckets,
  recordSkillMentions,
  resolveServerConfigValue,
  resolveServerWelcomeState,
} from "./server.ts";

const CONFIG = {
  availableEditors: [],
  issues: [],
  keybindings: {},
  keybindingsConfigPath: null,
  observability: null,
  providers: [],
  settings: {},
  environment: { capabilities: { environmentThemes: true } },
} as unknown as ServerConfig;

const snapshotEvent = (config: ServerConfig): ServerConfigStreamEvent => ({
  version: 1,
  type: "snapshot",
  config,
});

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client,
    initialConfig: Effect.succeed(CONFIG),
    subscribeServerConfig: (input) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeConfigPersistenceHarness = Effect.fn("test.makeConfigPersistenceHarness")(function* (
  saveServerConfig: Persistence.EnvironmentCacheStore["Service"]["saveServerConfig"],
) {
  const events = yield* Queue.unbounded<ServerConfigStreamEvent>();
  const client = {
    [WS_METHODS.subscribeServerConfig]: () => Stream.fromQueue(events),
  } as unknown as WsRpcProtocolClient;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session(client))),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const cache = Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedNone,
    saveThread: () => Effect.void,
    removeThread: () => Effect.void,
    loadServerConfig: () =>
      Effect.succeedSome({ ...CONFIG, keybindingsConfigPath: "/cached/keybindings.json" }),
    saveServerConfig,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const state = yield* makeEnvironmentServerConfigState({
    environmentThemes: true,
    usageLimitSources: true,
  }).pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.provideService(Persistence.EnvironmentCacheStore, cache),
  );
  const send = Effect.fn("test.sendConfigEvent")(function* (event: ServerConfigStreamEvent) {
    yield* Queue.offer(events, event);
    return yield* SubscriptionRef.changes(state).pipe(
      Stream.filter(Option.isSome),
      Stream.map((value) => value.value),
      Stream.filter((projection) => projection.latestEvent === event),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  });
  return { send };
});

describe("server state projection", () => {
  it.effect("skips duplicate keybinding saves but persists changed keybindings", () =>
    Effect.gen(function* () {
      const saved = yield* Ref.make<ReadonlyArray<ServerConfig>>([]);
      const keybindingsEvent = (key: string): ServerConfigStreamEvent => ({
        version: 1,
        type: "keybindingsUpdated",
        payload: {
          keybindings: [
            {
              command: "terminal.toggle",
              shortcut: {
                key,
                metaKey: false,
                ctrlKey: false,
                shiftKey: false,
                altKey: false,
                modKey: true,
              },
            },
          ],
          issues: [],
        },
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeConfigPersistenceHarness((_id, config) =>
            Ref.update(saved, (values) => [...values, config]),
          );
          const first = yield* h.send(keybindingsEvent("p"));
          yield* TestClock.adjust("500 millis");
          expect(yield* Ref.get(saved)).toEqual([first.config]);

          yield* h.send(keybindingsEvent("p"));
          yield* TestClock.adjust("10 seconds");
          expect(yield* Ref.get(saved)).toEqual([first.config]);

          const changed = yield* h.send(keybindingsEvent("q"));
          yield* TestClock.adjust("10 seconds");
          expect(yield* Ref.get(saved)).toEqual([first.config, changed.config]);
        }),
      );
    }),
  );

  it.effect(
    "compares nested durable values independently of key order and omitted undefined fields",
    () =>
      Effect.gen(function* () {
        const saved = yield* Ref.make<ReadonlyArray<ServerConfig>>([]);
        const observability = {
          logsDirectoryPath: "/synthetic/logs",
          localTracingEnabled: false,
          otlpTracesEnabled: false,
          otlpMetricsEnabled: false,
          otlpLogsEnabled: false,
        };
        yield* Effect.scoped(
          Effect.gen(function* () {
            const h = yield* makeConfigPersistenceHarness((_id, config) =>
              Ref.update(saved, (values) => [...values, config]),
            );
            const first = yield* h.send(snapshotEvent({ ...CONFIG, observability }));
            yield* TestClock.adjust("500 millis");
            const reordered = Object.fromEntries(
              Object.entries(observability).toReversed(),
            ) as typeof observability;
            for (const next of [
              { ...CONFIG, observability: reordered },
              { ...CONFIG, observability: { ...reordered, otlpTracesUrl: undefined } },
              { ...CONFIG, observability: { ...observability } },
            ]) {
              const encode = Schema.encodeEffect(Schema.fromJsonString(ServerObservability));
              expect(JSON.parse(yield* encode(next.observability))).toEqual(
                JSON.parse(yield* encode(observability)),
              );
              const projection = yield* h.send(snapshotEvent(next));
              expect(projection.config.observability).toEqual(next.observability);
              yield* TestClock.adjust("10 seconds");
              expect.soft(yield* Ref.get(saved)).toEqual([first.config]);
            }
            const writesBeforeChange = (yield* Ref.get(saved)).length;
            const changed = yield* h.send(
              snapshotEvent({
                ...CONFIG,
                observability: { ...observability, otlpTracesUrl: "https://traces.example.test" },
              }),
            );
            yield* TestClock.adjust("10 seconds");
            expect((yield* Ref.get(saved)).length).toBe(writesBeforeChange + 1);
            expect((yield* Ref.get(saved)).at(-1)).toEqual(changed.config);
          }),
        );
      }),
  );

  it.effect("saves once across transient themes, usage sources and stall updates", () =>
    Effect.gen(function* () {
      const saved = yield* Ref.make<ReadonlyArray<ServerConfig>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeConfigPersistenceHarness((_id, config) =>
            Ref.update(saved, (values) => [...values, config]),
          );
          yield* h.send(snapshotEvent(CONFIG));
          yield* TestClock.adjust("500 millis");
          expect((yield* Ref.get(saved)).length).toBe(1);
          for (const event of [
            {
              version: 1,
              type: "environmentThemesUpdated",
              payload: {
                themes: [
                  {
                    id: EnvironmentThemeId.make("theme-test"),
                    name: "Test theme",
                    appearance: "dark",
                  },
                ],
              },
            },
            {
              version: 1,
              type: "usageLimitSourcesUpdated",
              payload: {
                sources: [
                  {
                    id: UsageLimitSourceId.make("source-test"),
                    kind: "cliproxy",
                    label: "Test source",
                    checkedAt: "2026-10-20T07:50:37.633Z",
                    accounts: [],
                  },
                ],
              },
            },
            snapshotEvent({
              ...CONFIG,
              lastEventLoopStall: {
                detectedAt: "2026-10-20T07:50:37.633Z",
                durationMs: 1000,
                loadAverage: 1,
                cpuCount: 8,
              },
            }),
          ] satisfies ReadonlyArray<ServerConfigStreamEvent>) {
            const projection = yield* h.send(event);
            expect(projection.latestEvent).toBe(event);
            if (event.type === "environmentThemesUpdated")
              expect(projection.config.environmentThemes).toEqual(event.payload.themes);
            if (event.type === "usageLimitSourcesUpdated")
              expect(projection.config.usageLimitSources).toEqual(event.payload.sources);
            yield* TestClock.adjust("10 seconds");
          }
        }),
      );
      expect(yield* Ref.get(saved)).toEqual([CONFIG]);
    }),
  );

  it.effect("flushes pending durable changes after a transient event", () =>
    Effect.gen(function* () {
      const saved = yield* Ref.make<ReadonlyArray<ServerConfig>>([]);
      const changed = { ...CONFIG, keybindingsConfigPath: "/changed/keybindings.json" };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeConfigPersistenceHarness((_id, config) =>
            Ref.update(saved, (values) => [...values, config]),
          );
          yield* h.send(snapshotEvent(CONFIG));
          yield* TestClock.adjust("500 millis");
          yield* h.send(snapshotEvent(changed));
          yield* h.send({ version: 1, type: "environmentThemesUpdated", payload: { themes: [] } });
        }),
      );
      expect(yield* Ref.get(saved)).toEqual([CONFIG, changed]);
    }),
  );

  it.effect("retries a failed durable save on a transient event", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<ServerConfig>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeConfigPersistenceHarness((_id, config) =>
            Effect.gen(function* () {
              const values = yield* Ref.updateAndGet(attempts, (values) => [...values, config]);
              if (values.length === 1)
                return yield* new Persistence.ConnectionPersistenceError({
                  operation: "save-server-config",
                  message: "test failure",
                });
            }),
          );
          yield* h.send(snapshotEvent(CONFIG));
          yield* TestClock.adjust("500 millis");
          yield* h.send({
            version: 1,
            type: "usageLimitSourcesUpdated",
            payload: {
              sources: [
                {
                  id: UsageLimitSourceId.make("source-test"),
                  kind: "cliproxy",
                  label: "Test source",
                  checkedAt: "2026-10-20T07:50:37.633Z",
                  accounts: [],
                },
              ],
            },
          });
          yield* TestClock.adjust("10 seconds");
        }),
      );
      expect(yield* Ref.get(attempts)).toEqual([CONFIG, CONFIG]);
    }),
  );

  it("keeps a current welcome on ready and rejects a buffered welcome from the old session", () => {
    const firstSession = session({} as WsRpcProtocolClient);
    const secondSession = session({} as WsRpcProtocolClient);
    const welcome = {
      environment: {} as ServerLifecycleWelcomePayload["environment"],
      cwd: "/repo",
      projectName: "repo",
    } as ServerLifecycleWelcomePayload;
    const initial = {
      currentSession: firstSession,
      welcomeSession: firstSession,
      welcome: null,
      legacyThreadMigration: Option.none(),
    };
    const afterWelcome = applyServerLifecycleEvent(initial, firstSession, {
      type: "welcome",
      payload: welcome,
    });
    const afterReady = applyServerLifecycleEvent(afterWelcome, firstSession, {
      type: "ready",
      payload: {},
    });
    const afterSwitch = { ...afterReady, currentSession: secondSession };
    const afterBufferedOldWelcome = applyServerLifecycleEvent(afterSwitch, firstSession, {
      type: "welcome",
      payload: { ...welcome, cwd: "/stale" },
    });

    expect(afterReady).toBe(afterWelcome);
    expect(resolveServerWelcomeState(afterReady)).toBe(welcome);
    expect(afterBufferedOldWelcome).toBe(afterSwitch);
    expect(resolveServerWelcomeState(afterBufferedOldWelcome)).toBeNull();
  });

  it.effect("checks the authoritative session before accepting a buffered welcome", () =>
    Effect.gen(function* () {
      const firstEvents = yield* Queue.unbounded<{
        readonly type: "welcome" | "ready";
        readonly payload: unknown;
      }>();
      const firstSubscribed = yield* Deferred.make<void>();
      const firstClient = {
        [WS_METHODS.subscribeServerLifecycle]: () =>
          Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(firstEvents)),
          ),
      } as unknown as WsRpcProtocolClient;
      const firstSession = session(firstClient);
      const secondSession = session({} as WsRpcProtocolClient);
      const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: supervisorSession,
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const staleWelcome = {
        environment: {} as ServerLifecycleWelcomePayload["environment"],
        cwd: "/stale",
        projectName: "stale",
      } as ServerLifecycleWelcomePayload;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeEnvironmentServerWelcomeState().pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          );
          yield* Deferred.await(firstSubscribed);

          supervisorSession.value = Option.some(secondSession);
          const handled = yield* SubscriptionRef.changes(state).pipe(
            Stream.filter(
              (value) => value.currentSession === secondSession || value.welcome === staleWelcome,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.forkChild,
          );
          yield* Queue.offer(firstEvents, { type: "welcome", payload: staleWelcome });

          const next = yield* Fiber.join(handled);
          expect(next.currentSession).toBe(secondSession);
          expect(resolveServerWelcomeState(next)).toBeNull();
        }),
      );
    }),
  );

  it.effect("reads the authoritative session after waiting for the welcome state lock", () =>
    Effect.gen(function* () {
      const firstSubscribed = yield* Deferred.make<void>();
      const firstClient = {
        [WS_METHODS.subscribeServerLifecycle]: () =>
          Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(Stream.drain),
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeServerLifecycle]: () => Stream.never,
      } as unknown as WsRpcProtocolClient;
      const firstSession = session(firstClient);
      const secondSession = session(secondClient);
      const thirdSession = session({} as WsRpcProtocolClient);
      const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: supervisorSession,
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeEnvironmentServerWelcomeState().pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          );
          yield* Deferred.await(firstSubscribed);
          const changed = yield* SubscriptionRef.changes(state).pipe(
            Stream.filter((value) => value.currentSession !== firstSession),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.forkChild,
          );

          yield* state.semaphore.withPermit(
            Effect.gen(function* () {
              yield* SubscriptionRef.set(supervisorSession, Option.some(secondSession));
              yield* Effect.yieldNow;
              yield* Effect.yieldNow;
              yield* Effect.yieldNow;
              supervisorSession.value = Option.some(thirdSession);
            }),
          );

          expect((yield* Fiber.join(changed)).currentSession).toBe(thirdSession);
        }),
      );
    }),
  );

  it.effect("clears a welcome until the reconnected session sends its own", () =>
    Effect.gen(function* () {
      const firstEvents = yield* Queue.unbounded<{
        readonly type: "welcome" | "ready";
        readonly payload: unknown;
      }>();
      const secondEvents = yield* Queue.unbounded<{
        readonly type: "welcome" | "ready";
        readonly payload: unknown;
      }>();
      const firstClient = {
        [WS_METHODS.subscribeServerLifecycle]: () => Stream.fromQueue(firstEvents),
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeServerLifecycle]: () => Stream.fromQueue(secondEvents),
      } as unknown as WsRpcProtocolClient;
      const firstSession = session(firstClient);
      const secondSession = session(secondClient);
      const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: supervisorSession,
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const firstWelcome = {
        environment: {} as ServerLifecycleWelcomePayload["environment"],
        cwd: "/first",
        projectName: "first",
      } as ServerLifecycleWelcomePayload;
      const secondWelcome = {
        environment: {} as ServerLifecycleWelcomePayload["environment"],
        cwd: "/second",
        projectName: "second",
      } as ServerLifecycleWelcomePayload;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeEnvironmentServerWelcomeState().pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          );
          const nextResolved = (
            predicate: (value: ServerLifecycleWelcomePayload | null) => boolean,
          ) =>
            SubscriptionRef.changes(state).pipe(
              Stream.map(resolveServerWelcomeState),
              Stream.filter(predicate),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );

          const first = yield* nextResolved((value) => value === firstWelcome).pipe(
            Effect.forkChild,
          );
          yield* Queue.offer(firstEvents, { type: "welcome", payload: firstWelcome });
          expect(yield* Fiber.join(first)).toBe(firstWelcome);

          const cleared = yield* nextResolved((value) => value === null).pipe(Effect.forkChild);
          yield* SubscriptionRef.set(supervisorSession, Option.some(secondSession));
          expect(yield* Fiber.join(cleared)).toBeNull();
          expect(resolveServerWelcomeState(yield* SubscriptionRef.get(state))).toBeNull();

          const second = yield* nextResolved((value) => value === secondWelcome).pipe(
            Effect.forkChild,
          );
          yield* Queue.offer(secondEvents, { type: "welcome", payload: secondWelcome });
          expect(yield* Fiber.join(second)).toBe(secondWelcome);
        }),
      );
    }),
  );

  it("prefers an active session config over cache until a live event arrives", () => {
    const config = (source: string, serverVersion: string) =>
      ({
        ...CONFIG,
        environment: { serverVersion },
        settings: { source },
      }) as unknown as ServerConfig;
    const cached = config("cache", "0.0.29");
    const staleLive = config("stale-live", "0.0.29");
    const initial = config("session", "0.0.30");
    const live = config("live", "0.0.30");

    expect(
      resolveServerConfigValue(
        {
          config: cached,
          latestEvent: snapshotEvent(cached),
          source: "cache",
        },
        initial,
      ),
    ).toBe(initial);
    expect(
      resolveServerConfigValue(
        {
          config: staleLive,
          latestEvent: snapshotEvent(staleLive),
          source: "live",
        },
        initial,
      ),
    ).toBe(initial);
    expect(
      resolveServerConfigValue(
        {
          config: live,
          latestEvent: snapshotEvent(live),
          source: "live",
        },
        initial,
      ),
    ).toBe(live);
  });

  it.effect.each([true, false])(
    "starts from cached configuration and writes only a changed live projection (changed: %s)",
    (changed) =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<ServerConfigStreamEvent>();
        const client = {
          [WS_METHODS.subscribeServerConfig]: () => Stream.fromQueue(events),
        } as unknown as WsRpcProtocolClient;
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: TARGET,
          state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
          session: yield* SubscriptionRef.make(Option.some(session(client))),
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
        const savedConfigs = yield* Queue.unbounded<ServerConfig>();
        const cache = Persistence.EnvironmentCacheStore.of({
          loadShell: () => Effect.succeedNone,
          saveShell: () => Effect.void,
          loadThread: () => Effect.succeedNone,
          saveThread: () => Effect.void,
          removeThread: () => Effect.void,
          loadServerConfig: () => Effect.succeedSome(CONFIG),
          saveServerConfig: (_environmentId, config) => Queue.offer(savedConfigs, config),
          loadVcsRefs: () => Effect.succeedNone,
          saveVcsRefs: () => Effect.void,
          removeVcsRefs: () => Effect.void,
          clearVcsRefs: () => Effect.void,
          clear: () => Effect.void,
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const state = yield* makeEnvironmentServerConfigState({}).pipe(
              Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
              Effect.provideService(Persistence.EnvironmentCacheStore, cache),
            );
            expect(Option.getOrThrow(yield* SubscriptionRef.get(state)).config).toBe(CONFIG);

            const live = changed
              ? { ...CONFIG, keybindingsConfigPath: "/live/keybindings.json" }
              : CONFIG;
            yield* Queue.offer(events, snapshotEvent(live));
            const projected = yield* SubscriptionRef.changes(state).pipe(
              Stream.filter((value) =>
                Option.match(value, {
                  onNone: () => false,
                  onSome: (projection) => projection.source === "live",
                }),
              ),
              Stream.runHead,
            );
            expect(Option.getOrThrow(Option.getOrThrow(projected)).config).toEqual(live);

            const providers: ServerConfig["providers"] = [];
            yield* Queue.offer(events, {
              version: 1,
              type: "providerStatuses",
              payload: { providers },
            });
            const statuses = yield* SubscriptionRef.changes(state).pipe(
              Stream.filter((value) =>
                Option.match(value, {
                  onNone: () => false,
                  onSome: (projection) => projection.latestEvent.type === "providerStatuses",
                }),
              ),
              Stream.runHead,
            );
            expect(Option.getOrThrow(Option.getOrThrow(statuses)).config.providers).toEqual(
              providers,
            );
          }),
        );

        const saved = yield* Queue.poll(savedConfigs);
        if (changed) {
          expect(Option.getOrThrow(saved).keybindingsConfigPath).toBe("/live/keybindings.json");
        } else {
          expect(Option.isNone(saved)).toBe(true);
        }
      }),
  );

  it.effect("shows a reported stall but never caches it", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<ServerConfigStreamEvent>();
      const client = {
        [WS_METHODS.subscribeServerConfig]: () => Stream.fromQueue(events),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const savedConfigs = yield* Queue.unbounded<ServerConfig>();
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeedNone,
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeedSome(CONFIG),
        saveServerConfig: (_environmentId, config) => Queue.offer(savedConfigs, config),
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeEnvironmentServerConfigState({}).pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
            Effect.provideService(Persistence.EnvironmentCacheStore, cache),
          );
          expect(Option.getOrThrow(yield* SubscriptionRef.get(state)).config).toBe(CONFIG);

          const lastEventLoopStall = {
            detectedAt: "2026-10-20T07:50:37.633Z",
            durationMs: 12_422,
            loadAverage: 219.4,
            cpuCount: 18,
          };
          yield* Queue.offer(events, {
            version: 1,
            type: "snapshot",
            config: {
              ...CONFIG,
              keybindingsConfigPath: "/live/keybindings.json",
              lastEventLoopStall,
              hostPressure: { ...CALM_HOST_PRESSURE, memory: "severe" },
            },
          });
          const projected = yield* SubscriptionRef.changes(state).pipe(
            Stream.filter((value) =>
              Option.match(value, {
                onNone: () => false,
                onSome: (projection) => projection.source === "live",
              }),
            ),
            Stream.runHead,
          );
          expect(Option.getOrThrow(Option.getOrThrow(projected)).config.lastEventLoopStall).toEqual(
            lastEventLoopStall,
          );
        }),
      );

      // Cached, it would read as a fresh freeze on the next launch.
      const saved = yield* Queue.take(savedConfigs);
      expect(saved).not.toHaveProperty("lastEventLoopStall");
      // Never read back, and changes every sample while memory is short.
      expect(saved).not.toHaveProperty("hostPressure");
    }),
  );
});

describe("resource telemetry history", () => {
  it.effect.each([
    ["resourceTelemetryHistory", WS_METHODS.serverGetResourceTelemetryHistory],
    ["processResourceHistory", WS_METHODS.serverGetProcessResourceHistory],
  ] as const)(
    "%s refreshes an initially empty history while mounted and stops after unmount",
    ([atomKey, method]) =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              let reads = 0;
              const client = {
                [method]: () =>
                  Effect.sync(() => ({
                    retainedSampleCount: reads++,
                  })),
              } as unknown as WsRpcProtocolClient;
              const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
                target: TARGET,
                state: yield* SubscriptionRef.make<SupervisorConnectionState>({
                  ...AVAILABLE_CONNECTION_STATE,
                  phase: "connected",
                }),
                session: yield* SubscriptionRef.make(Option.some(session(client))),
                prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
                connect: Effect.void,
                disconnect: Effect.void,
                retryNow: Effect.void,
              });
              const environments = EnvironmentRegistry.EnvironmentRegistry.of({
                run: (_id, effect) =>
                  Effect.provideService(
                    effect,
                    EnvironmentSupervisor.EnvironmentSupervisor,
                    supervisor,
                  ),
                followStream: (_id, stream) =>
                  Stream.provideService(
                    stream,
                    EnvironmentSupervisor.EnvironmentSupervisor,
                    supervisor,
                  ),
              } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
              const runtime = Atom.runtime(
                Layer.merge(
                  Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
                  Layer.succeed(Persistence.EnvironmentCacheStore, {
                    loadServerConfig: () => Effect.succeedNone,
                  } as unknown as Persistence.EnvironmentCacheStore["Service"]),
                ),
              );
              const atoms = createServerEnvironmentAtoms(runtime, {
                initialConfigValueAtom: () => Atom.make(CONFIG),
              });
              const registry = yield* Effect.acquireRelease(
                Effect.sync(AtomRegistry.make),
                (value) => Effect.sync(() => value.dispose()),
              );
              const history: Atom.Atom<
                AsyncResult.AsyncResult<{ readonly retainedSampleCount: number }, Error>
              > = atoms[atomKey]({
                environmentId: TARGET.environmentId,
                input: { windowMs: 900_000, bucketMs: 30_000 },
              });
              const unmount = registry.mount(history);
              const initial = yield* AtomRegistry.getResult(registry, history, {
                suspendOnWaiting: true,
              });
              expect(initial.retainedSampleCount).toBe(0);
              yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5_000));
              expect(reads).toBe(2);
              const updated = yield* AtomRegistry.getResult(registry, history, {
                suspendOnWaiting: true,
              });
              expect(updated.retainedSampleCount).toBe(1);
              unmount();
              yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
              expect(reads).toBe(2);
            }),
          );
        } finally {
          vi.useRealTimers();
        }
      }),
  );
});

describe("provider installation commands", () => {
  it.effect("scopes provider installation single-flight to each instance", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const claude = ProviderInstanceId.make("claude");
      const codex = ProviderInstanceId.make("codex");
      let calls = 0;
      const client = {
        [WS_METHODS.providerInstallStart]: (input: { readonly instanceId: ProviderInstanceId }) =>
          Effect.gen(function* () {
            calls += 1;
            yield* Deferred.await(release);
            return { instanceId: input.instanceId };
          }),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const environments = EnvironmentRegistry.EnvironmentRegistry.of({
        run: (_id, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_id, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const runtime = Atom.runtime(
        Layer.merge(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
          Layer.succeed(Persistence.EnvironmentCacheStore, {
            loadServerConfig: () => Effect.succeedNone,
          } as unknown as Persistence.EnvironmentCacheStore["Service"]),
        ),
      );
      const atoms = createServerEnvironmentAtoms(runtime, {
        initialConfigValueAtom: () => Atom.make(CONFIG),
      });
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
        Effect.sync(() => value.dispose()),
      );
      const start = (instanceId: ProviderInstanceId) =>
        atoms.startProviderInstall.run(registry, {
          environmentId: TARGET.environmentId,
          input: { instanceId },
        });

      const first = start(claude);
      const other = start(codex);
      const duplicate = start(claude);
      yield* Deferred.succeed(release, undefined);

      expect(calls).toBe(2);
      expect(yield* Effect.promise(() => first)).toMatchObject({
        _tag: "Success",
        value: { instanceId: claude },
      });
      expect(yield* Effect.promise(() => other)).toMatchObject({
        _tag: "Success",
        value: { instanceId: codex },
      });
      expect(yield* Effect.promise(() => duplicate)).toMatchObject({
        _tag: "Success",
        value: { instanceId: claude },
      });
    }),
  );
});

describe("shared server lifecycle stream", () => {
  it.effect(
    "opens one subscribeServerLifecycle stream per environment for welcome and legacyThreadMigration",
    () =>
      Effect.gen(function* () {
        let subscribeCalls = 0;
        const firstEvents = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
        const secondEvents = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
        const firstSubscribed = yield* Deferred.make<void>();
        const secondSubscribed = yield* Deferred.make<void>();
        const firstClient = {
          [WS_METHODS.subscribeServerLifecycle]: () => {
            subscribeCalls += 1;
            return Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromQueue(firstEvents)),
            );
          },
        } as unknown as WsRpcProtocolClient;
        const secondClient = {
          [WS_METHODS.subscribeServerLifecycle]: () => {
            subscribeCalls += 1;
            return Stream.fromEffect(Deferred.succeed(secondSubscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromQueue(secondEvents)),
            );
          },
        } as unknown as WsRpcProtocolClient;
        const firstSession = session(firstClient);
        const secondSession = session(secondClient);
        const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: TARGET,
          state: yield* SubscriptionRef.make<SupervisorConnectionState>({
            ...AVAILABLE_CONNECTION_STATE,
            phase: "connected",
          }),
          session: supervisorSession,
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        });
        const environments = EnvironmentRegistry.EnvironmentRegistry.of({
          run: (_id, effect) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          followStream: (_id, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const runtime = Atom.runtime(
          Layer.merge(
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
            Layer.succeed(Persistence.EnvironmentCacheStore, {
              loadServerConfig: () => Effect.succeedNone,
            } as unknown as Persistence.EnvironmentCacheStore["Service"]),
          ),
        );
        const atoms = createServerEnvironmentAtoms(runtime, {
          initialConfigValueAtom: () => Atom.make(CONFIG),
        });

        const firstWelcome = {
          environment: {} as ServerLifecycleWelcomePayload["environment"],
          cwd: "/first",
          projectName: "first",
        } as ServerLifecycleWelcomePayload;
        const secondWelcome = {
          environment: {} as ServerLifecycleWelcomePayload["environment"],
          cwd: "/second",
          projectName: "second",
        } as ServerLifecycleWelcomePayload;
        const migration: ServerLifecycleLegacyThreadMigrationPayload = {
          status: "running",
          totalThreadCount: 4,
        };

        yield* Effect.scoped(
          Effect.gen(function* () {
            const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
              Effect.sync(() => value.dispose()),
            );
            const target = { environmentId: TARGET.environmentId, input: {} };
            const welcomeAtom = atoms.welcome(target);
            const migrationAtom = atoms.legacyThreadMigration(target);

            yield* AtomRegistry.mount(registry, welcomeAtom);
            yield* AtomRegistry.mount(registry, migrationAtom);
            yield* Deferred.await(firstSubscribed);
            expect(subscribeCalls).toBe(1);

            let welcomeNotifications = 0;
            const unwatchWelcome = registry.subscribe(welcomeAtom, () => {
              welcomeNotifications += 1;
            });
            yield* Effect.addFinalizer(() => Effect.sync(unwatchWelcome));

            const awaitMatch = <A, E>(
              atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
              predicate: (result: AsyncResult.AsyncResult<A, E>) => boolean,
            ) =>
              AtomRegistry.toStream(registry, atom).pipe(
                Stream.filter(predicate),
                Stream.runHead,
                Effect.map(Option.getOrThrow),
              );

            const welcomeReceived = yield* awaitMatch(
              welcomeAtom,
              (result) => AsyncResult.isSuccess(result) && result.value === firstWelcome,
            ).pipe(Effect.forkChild);
            const migrationReceived = yield* awaitMatch(
              migrationAtom,
              (result) => AsyncResult.isSuccess(result) && result.value === migration,
            ).pipe(Effect.forkChild);

            yield* Queue.offer(firstEvents, {
              version: 1,
              sequence: 1,
              type: "welcome",
              payload: firstWelcome,
            });
            expect(AsyncResult.getOrElse(yield* Fiber.join(welcomeReceived), () => null)).toBe(
              firstWelcome,
            );
            const welcomeNotificationsAfterWelcome = welcomeNotifications;

            yield* Queue.offer(firstEvents, {
              version: 1,
              sequence: 2,
              type: "ready",
              payload: {
                at: "2026-08-01T00:00:00.000Z",
                environment: {} as ServerLifecycleWelcomePayload["environment"],
              },
            });
            yield* Queue.offer(firstEvents, {
              version: 1,
              sequence: 3,
              type: "legacyThreadMigration",
              payload: migration,
            });

            expect(AsyncResult.getOrElse(yield* Fiber.join(migrationReceived), () => null)).toBe(
              migration,
            );
            expect(welcomeNotifications).toBe(welcomeNotificationsAfterWelcome);
            expect(subscribeCalls).toBe(1);

            const cleared = yield* awaitMatch(welcomeAtom, AsyncResult.isInitial).pipe(
              Effect.forkChild,
            );
            yield* SubscriptionRef.set(supervisorSession, Option.some(secondSession));
            yield* Deferred.await(secondSubscribed);
            yield* Fiber.join(cleared);
            expect(subscribeCalls).toBe(2);

            const reconnectedWelcome = yield* awaitMatch(
              welcomeAtom,
              (result) => AsyncResult.isSuccess(result) && result.value === secondWelcome,
            ).pipe(Effect.forkChild);
            yield* Queue.offer(firstEvents, {
              version: 1,
              sequence: 4,
              type: "welcome",
              payload: { ...firstWelcome, cwd: "/stale" },
            });
            yield* Queue.offer(secondEvents, {
              version: 1,
              sequence: 1,
              type: "welcome",
              payload: secondWelcome,
            });
            expect(AsyncResult.getOrElse(yield* Fiber.join(reconnectedWelcome), () => null)).toBe(
              secondWelcome,
            );
          }),
        );
      }),
  );
});

describe("live host resources", () => {
  it.effect("polls every 15s while mounted and stops immediately on unmount", () =>
    Effect.gen(function* () {
      vi.useFakeTimers();
      try {
        yield* Effect.scoped(
          Effect.gen(function* () {
            let reads = 0;
            const client = {
              [WS_METHODS.serverGetHostResources]: () =>
                Effect.sync(() => ({
                  sampledAt: reads++,
                  cpuUtilization: 0.25,
                  cpuCount: 8,
                  availableMemoryBytes: 8_000,
                  totalMemoryBytes: 16_000,
                })),
            } as unknown as WsRpcProtocolClient;
            const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
              target: TARGET,
              state: yield* SubscriptionRef.make<SupervisorConnectionState>({
                ...AVAILABLE_CONNECTION_STATE,
                phase: "connected",
              }),
              session: yield* SubscriptionRef.make(Option.some(session(client))),
              prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
              connect: Effect.void,
              disconnect: Effect.void,
              retryNow: Effect.void,
            });
            const environments = EnvironmentRegistry.EnvironmentRegistry.of({
              run: (_id, effect) =>
                Effect.provideService(
                  effect,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              followStream: (_id, stream) =>
                Stream.provideService(
                  stream,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
            } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
            const runtime = Atom.runtime(
              Layer.merge(
                Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
                Layer.succeed(Persistence.EnvironmentCacheStore, {
                  loadServerConfig: () => Effect.succeedNone,
                } as unknown as Persistence.EnvironmentCacheStore["Service"]),
              ),
            );
            const atoms = createServerEnvironmentAtoms(runtime, {
              initialConfigValueAtom: () => Atom.make(CONFIG),
            });
            const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
              Effect.sync(() => value.dispose()),
            );
            const live = atoms.liveHostResources({
              environmentId: TARGET.environmentId,
              input: {},
            });
            const unmount = registry.mount(live);
            const initial = yield* AtomRegistry.getResult(registry, live, {
              suspendOnWaiting: true,
            });
            expect(initial.sampledAt).toBe(0);
            expect(reads).toBe(1);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5_000));
            expect(reads).toBe(1);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(9_999));
            expect(reads).toBe(1);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
            expect(reads).toBe(2);

            unmount();
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(30_000));
            expect(reads).toBe(2);
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    }),
  );
});

describe("MCP gateway and icon query inputs", () => {
  it.effect(
    "preserves mcpGatewayServers and mcpServerIcons triggers alongside the shared lifecycle stream",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let lifecycleCalls = 0;
          let gatewayCalls = 0;
          let iconCalls = 0;
          const client = {
            [WS_METHODS.subscribeServerConfig]: () => Stream.never,
            [WS_METHODS.subscribeServerLifecycle]: () => {
              lifecycleCalls += 1;
              return Stream.never;
            },
            [WS_METHODS.mcpGatewayServers]: () =>
              Effect.sync(() => {
                gatewayCalls += 1;
                return { enabled: true, servers: [] };
              }),
            [WS_METHODS.mcpServerIcons]: () =>
              Effect.sync(() => {
                iconCalls += 1;
                return { icons: {} };
              }),
            [WS_METHODS.mcpGatewaySignInComplete]: () => Effect.succeed({ signedIn: true }),
          } as unknown as WsRpcProtocolClient;
          const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
            target: TARGET,
            state: yield* SubscriptionRef.make<SupervisorConnectionState>({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected",
            }),
            session: yield* SubscriptionRef.make(Option.some(session(client))),
            prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          });
          const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
          const runStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["runStream"] = (
            _id,
            stream,
          ) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
          const environments = EnvironmentRegistry.EnvironmentRegistry.of({
            run,
            runStream,
            followStream: runStream,
            stateChanges: () => Stream.never,
            retryNow: () => Effect.void,
          } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
          const runtime = Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
              Layer.succeed(RpcPermissionGuard, { authorize: () => Effect.void }),
              Layer.succeed(Persistence.EnvironmentCacheStore, {
                loadServerConfig: () => Effect.succeedNone,
              } as unknown as Persistence.EnvironmentCacheStore["Service"]),
            ),
          );
          const baseConfig = {
            ...CONFIG,
            settings: {
              defaultAutoPull: false,
              mcpGatewayEnabled: true,
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: { type: "http", url: "https://mcp.linear.app/v1" },
                },
              },
            },
          } as unknown as ServerConfig;
          const configAtom = Atom.make<ServerConfig | null>(baseConfig).pipe(Atom.keepAlive);
          const atoms = createServerEnvironmentAtoms(runtime, {
            initialConfigValueAtom: () => configAtom,
          });
          const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
            Effect.sync(() => value.dispose()),
          );

          const gatewayAtom = atoms.mcpGatewayServers({
            environmentId: TARGET.environmentId,
            input: {},
          });
          const iconsAtom = atoms.mcpServerIcons({
            environmentId: TARGET.environmentId,
            input: {},
          });
          const unmounts = [
            registry.mount(atoms.welcome({ environmentId: TARGET.environmentId, input: {} })),
            registry.mount(
              atoms.legacyThreadMigration({ environmentId: TARGET.environmentId, input: {} }),
            ),
            registry.mount(gatewayAtom),
            registry.mount(iconsAtom),
          ];
          yield* Effect.addFinalizer(() => Effect.sync(() => unmounts.forEach((u) => u())));

          yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
          yield* AtomRegistry.getResult(registry, iconsAtom, { suspendOnWaiting: true });
          expect(lifecycleCalls).toBe(1);
          expect(gatewayCalls).toBe(1);
          expect(iconCalls).toBe(1);

          // Changing an MCP HTTP server URL refreshes both gateway servers and server icons.
          registry.set(configAtom, {
            ...baseConfig,
            settings: {
              ...baseConfig.settings,
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: { type: "http", url: "https://mcp.linear.app/v2" },
                },
              },
            },
          } as unknown as ServerConfig);
          yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
          yield* AtomRegistry.getResult(registry, iconsAtom, { suspendOnWaiting: true });
          expect(gatewayCalls).toBe(2);
          expect(iconCalls).toBe(2);

          // Unrelated settings changes leave mcpGatewayServers and mcpServerIcons untouched.
          registry.set(configAtom, {
            ...baseConfig,
            settings: {
              ...baseConfig.settings,
              defaultAutoPull: true,
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: { type: "http", url: "https://mcp.linear.app/v2" },
                },
              },
            },
          } as unknown as ServerConfig);
          yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
          expect(gatewayCalls).toBe(2);
          expect(iconCalls).toBe(2);

          // Bumping mcpGatewayRevision (as sign-in completion / sign-out does) refreshes both queries.
          bumpMcpGatewayRevision(registry, TARGET.environmentId);
          yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
          yield* AtomRegistry.getResult(registry, iconsAtom, { suspendOnWaiting: true });
          expect(gatewayCalls).toBe(3);
          expect(iconCalls).toBe(3);
          expect(lifecycleCalls).toBe(1);
        }),
      ),
  );
});

describe("resource telemetry history", () => {
  it.effect.each([
    ["resourceTelemetryHistory", WS_METHODS.serverGetResourceTelemetryHistory],
    ["processResourceHistory", WS_METHODS.serverGetProcessResourceHistory],
  ] as const)(
    "%s merges recomputed leading partial and trailing incremental buckets, and falls back to full reads when leading buckets are missing",
    ([atomKey, method]) =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const baseMs = Date.parse("2026-06-17T12:00:00.000Z");
              const bucket = (
                startOffsetMs: number,
                endOffsetMs: number,
                avgCpuPercent: number,
              ) => ({
                startedAt: DateTime.makeUnsafe(baseMs + startOffsetMs),
                endedAt: DateTime.makeUnsafe(baseMs + endOffsetMs),
                avgCpuPercent,
                maxCpuPercent: avgCpuPercent,
                maxRssBytes: 1_024,
                ioReadBytes: 0,
                ioWriteBytes: 0,
                maxProcessCount: 1,
              });
              const requests: Array<{
                readonly windowMs: number;
                readonly bucketMs: number;
                readonly sinceTimestamp?: number;
              }> = [];
              const client = {
                [method]: (input: {
                  readonly windowMs: number;
                  readonly bucketMs: number;
                  readonly sinceTimestamp?: number;
                }) =>
                  Effect.sync(() => {
                    requests.push(input);
                    if (requests.length === 1) {
                      return {
                        readAt: DateTime.makeUnsafe(baseMs + 63_000),
                        windowMs: 60_000,
                        bucketMs: 10_000,
                        sampleIntervalMs: 1_000,
                        retainedSampleCount: 7,
                        buckets: [
                          bucket(3_000, 10_000, 99),
                          bucket(10_000, 20_000, 10),
                          bucket(20_000, 30_000, 20),
                          bucket(30_000, 40_000, 30),
                          bucket(40_000, 50_000, 40),
                          bucket(50_000, 60_000, 50),
                          bucket(60_000, 63_000, 60),
                        ],
                        topProcesses: [],
                      };
                    }
                    if (requests.length === 2) {
                      // Rolling 63s -> 68s: server recomputes partial leading [8s, 10s) and trailing [60s, 68s].
                      return {
                        readAt: DateTime.makeUnsafe(baseMs + 68_000),
                        windowMs: 60_000,
                        bucketMs: 10_000,
                        sampleIntervalMs: 1_000,
                        retainedSampleCount: 8,
                        incremental: true,
                        buckets: [bucket(8_000, 10_000, 12), bucket(60_000, 68_000, 65)],
                        topProcesses: [],
                      };
                    }
                    if (requests.length === 3) {
                      // Rolling 68s -> 73s without recomputed leading [13s, 20s) must trigger a full-read fallback.
                      return {
                        readAt: DateTime.makeUnsafe(baseMs + 73_000),
                        windowMs: 60_000,
                        bucketMs: 10_000,
                        sampleIntervalMs: 1_000,
                        retainedSampleCount: 8,
                        incremental: true,
                        buckets: [bucket(60_000, 70_000, 66), bucket(70_000, 73_000, 70)],
                        topProcesses: [],
                      };
                    }
                    // Full fallback read (no sinceTimestamp) returns the exact rolling window.
                    return {
                      readAt: DateTime.makeUnsafe(baseMs + 73_000),
                      windowMs: 60_000,
                      bucketMs: 10_000,
                      sampleIntervalMs: 1_000,
                      retainedSampleCount: 8,
                      buckets: [
                        bucket(13_000, 20_000, 15),
                        bucket(20_000, 30_000, 20),
                        bucket(30_000, 40_000, 30),
                        bucket(40_000, 50_000, 40),
                        bucket(50_000, 60_000, 50),
                        bucket(60_000, 70_000, 66),
                        bucket(70_000, 73_000, 70),
                      ],
                      topProcesses: [],
                    };
                  }),
              } as unknown as WsRpcProtocolClient;
              const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
                target: TARGET,
                state: yield* SubscriptionRef.make<SupervisorConnectionState>({
                  ...AVAILABLE_CONNECTION_STATE,
                  phase: "connected",
                }),
                session: yield* SubscriptionRef.make(Option.some(session(client))),
                prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
                connect: Effect.void,
                disconnect: Effect.void,
                retryNow: Effect.void,
              });
              const environments = EnvironmentRegistry.EnvironmentRegistry.of({
                run: (_id, effect) =>
                  Effect.provideService(
                    effect,
                    EnvironmentSupervisor.EnvironmentSupervisor,
                    supervisor,
                  ),
                followStream: (_id, stream) =>
                  Stream.provideService(
                    stream,
                    EnvironmentSupervisor.EnvironmentSupervisor,
                    supervisor,
                  ),
              } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
              const runtime = Atom.runtime(
                Layer.merge(
                  Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
                  Layer.succeed(Persistence.EnvironmentCacheStore, {
                    loadServerConfig: () => Effect.succeedNone,
                  } as unknown as Persistence.EnvironmentCacheStore["Service"]),
                ),
              );
              const atoms = createServerEnvironmentAtoms(runtime, {
                initialConfigValueAtom: () => Atom.make(CONFIG),
              });
              const registry = yield* Effect.acquireRelease(
                Effect.sync(AtomRegistry.make),
                (value) => Effect.sync(() => value.dispose()),
              );
              const history: Atom.Atom<
                AsyncResult.AsyncResult<
                  {
                    readonly buckets: ReadonlyArray<{
                      readonly startedAt: DateTime.Utc;
                      readonly endedAt: DateTime.Utc;
                      readonly avgCpuPercent: number;
                    }>;
                    readonly incremental?: boolean | undefined;
                  },
                  Error
                >
              > = atoms[atomKey]({
                environmentId: TARGET.environmentId,
                input: { windowMs: 60_000, bucketMs: 10_000 },
              });
              const unmount = registry.mount(history);
              const first = yield* AtomRegistry.getResult(registry, history, {
                suspendOnWaiting: true,
              });
              expect(requests[0]).toEqual({ windowMs: 60_000, bucketMs: 10_000 });
              expect(first.buckets.map((entry) => entry.avgCpuPercent)).toEqual([
                99, 10, 20, 30, 40, 50, 60,
              ]);

              yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5_000));
              const merged = yield* AtomRegistry.getResult(registry, history, {
                suspendOnWaiting: true,
              });
              expect(requests[1]).toEqual({
                windowMs: 60_000,
                bucketMs: 10_000,
                sinceTimestamp: baseMs + 60_000,
              });
              expect(merged.incremental).toBe(false);
              // Old [3s, 10s) (avg 99) is replaced by recomputed [8s, 10s) (avg 12); interior [10s..60s) retained.
              expect(merged.buckets.map((entry) => entry.avgCpuPercent)).toEqual([
                12, 10, 20, 30, 40, 50, 65,
              ]);
              expect(DateTime.toEpochMillis(merged.buckets[0]!.startedAt)).toBe(baseMs + 8_000);

              // Next tick: server omits recomputed leading [13s, 20s) -> client refuses stale [10s, 20s) and falls back to full read.
              yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5_000));
              const fallback = yield* AtomRegistry.getResult(registry, history, {
                suspendOnWaiting: true,
              });
              expect(requests[2]).toEqual({
                windowMs: 60_000,
                bucketMs: 10_000,
                sinceTimestamp: baseMs + 60_000,
              });
              expect(requests[3]).toEqual({
                windowMs: 60_000,
                bucketMs: 10_000,
              });
              expect(fallback.buckets.map((entry) => entry.avgCpuPercent)).toEqual([
                15, 20, 30, 40, 50, 66, 70,
              ]);
              expect(DateTime.toEpochMillis(fallback.buckets[0]!.startedAt)).toBe(baseMs + 13_000);
              unmount();
            }),
          );
        } finally {
          vi.useRealTimers();
        }
      }),
  );

  it("requests full history after a read with no retained samples so recovered samples backfill", () => {
    const lastBucketStartMs = Date.parse("2026-06-17T12:00:50.000Z");
    const previous = (retainedSampleCount: number) =>
      Option.some({
        windowMs: 60_000,
        bucketMs: 10_000,
        retainedSampleCount,
        buckets: [{ startedAt: DateTime.makeUnsafe(lastBucketStartMs) }],
      });
    expect(diagnosticsHistorySinceTimestamp(previous(0), {})).toBeUndefined();
    expect(diagnosticsHistorySinceTimestamp(previous(3), {})).toBe(lastBucketStartMs);
  });

  it("rejects incremental merge when windowStartMs cuts through a retained bucket without replacement", () => {
    const baseMs = Date.parse("2026-06-17T12:00:00.000Z");
    const bucket = (startOffsetMs: number, endOffsetMs: number, avgCpuPercent: number) => ({
      startedAt: DateTime.makeUnsafe(baseMs + startOffsetMs),
      endedAt: DateTime.makeUnsafe(baseMs + endOffsetMs),
      avgCpuPercent,
    });
    const merged = mergeIncrementalDiagnosticsBuckets(
      Option.some({
        windowMs: 30_000,
        bucketMs: 10_000,
        buckets: [bucket(0, 10_000, 10), bucket(10_000, 20_000, 50), bucket(20_000, 30_000, 30)],
      }),
      {
        readAt: DateTime.makeUnsafe(baseMs + 42_000),
        windowMs: 30_000,
        bucketMs: 10_000,
        incremental: true,
        buckets: [
          bucket(20_000, 30_000, 30),
          bucket(30_000, 40_000, 40),
          bucket(40_000, 42_000, 42),
        ],
      },
    );
    expect(merged).toBeNull();
  });
});

describe("usage summary revision deduplication", () => {
  it.effect(
    "passes ifRevision across provisional, plain, and awaitRefresh reads and hydrates cached buckets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const requests: UsageSummaryInput[] = [];
          const bucket = {
            day: UsageDay.make("2026-08-01"),
            provider: "claude" as const,
            model: "claude-fable-5",
            totals: {
              uncachedInputTokens: 10,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens: 5,
              reasoningTokens: 0,
            },
            costUsd: 0.01,
            cacheSavingsUsd: 0,
            costSource: "modelPriced" as const,
            records: 1,
            unpricedRecords: 0,
            sessions: 1,
          };
          const baseSource = {
            fingerprint: {
              hostId: "host-1",
              provider: "claude" as const,
              resolvedHomePath: "/home/user/.claude",
              volumeId: "1:1",
            },
            status: "ok" as const,
            scannedFiles: 1,
            skippedFiles: 0,
            malformedRecords: 0,
            distinctSessions: 1,
            message: null,
          };
          const baseSummary: UsageSummary = {
            contractVersion: 6,
            readAt: "2026-08-01T10:00:00.000Z",
            timeZone: "UTC",
            sinceDay: UsageDay.make("2026-08-01"),
            untilDay: UsageDay.make("2026-08-01"),
            buckets: [bucket],
            sources: [{ ...baseSource, refreshing: true }],
            pricing: {
              status: "fresh",
              source: "litellm",
              fetchedAt: "2026-08-01T09:00:00.000Z",
              knownModels: 1,
            },
            scanDurationMs: 12,
            revision: "rev-1",
          };
          const client = {
            [WS_METHODS.serverRefreshUsageRates]: () => Effect.succeed(baseSummary.pricing),
            [WS_METHODS.serverGetUsageSummary]: (input: UsageSummaryInput) =>
              Effect.sync((): UsageSummary => {
                requests.push(input);
                if (input.provisional === true) {
                  return baseSummary;
                }
                if (input.awaitRefresh === true) {
                  return {
                    ...baseSummary,
                    readAt: "2026-08-01T10:00:02.000Z",
                    buckets: [],
                    sources: [baseSource],
                    notModified: true,
                  };
                }
                if (requests.length === 2) {
                  return {
                    ...baseSummary,
                    readAt: "2026-08-01T10:00:01.000Z",
                    buckets: [],
                    notModified: true,
                  };
                }
                if (requests.length === 4) {
                  // Warm refresh with changed usage returns new buckets and new revision.
                  return {
                    ...baseSummary,
                    readAt: "2026-08-01T10:05:00.000Z",
                    buckets: [{ ...bucket, records: 2 }],
                    sources: [baseSource],
                    revision: "rev-2",
                  };
                }
                // Forced fresh scan with unchanged buckets still benefits from ifRevision hydration.
                return {
                  ...baseSummary,
                  readAt: "2026-08-01T10:06:00.000Z",
                  buckets: [],
                  sources: [baseSource],
                  revision: "rev-2",
                  notModified: true,
                };
              }),
          } as unknown as WsRpcProtocolClient;
          const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
            target: TARGET,
            state: yield* SubscriptionRef.make<SupervisorConnectionState>({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected",
            }),
            session: yield* SubscriptionRef.make(Option.some(session(client))),
            prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          });
          const environments = EnvironmentRegistry.EnvironmentRegistry.of({
            run: (_id, effect) =>
              Effect.provideService(
                effect,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
            followStream: (_id, stream) =>
              Stream.provideService(
                stream,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
          } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
          const runtime = Atom.runtime(
            Layer.merge(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
              Layer.succeed(Persistence.EnvironmentCacheStore, {
                loadServerConfig: () => Effect.succeedNone,
              } as unknown as Persistence.EnvironmentCacheStore["Service"]),
            ),
          );
          const atoms = createServerEnvironmentAtoms(runtime, {
            initialConfigValueAtom: () => Atom.make(CONFIG),
          });
          const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
            Effect.sync(() => value.dispose()),
          );
          const queryInput: UsageSummaryInput = {
            timeZone: "UTC",
            sinceDay: UsageDay.make("2026-08-01"),
            untilDay: UsageDay.make("2026-08-01"),
          };
          const query = atoms.usageSummary({
            environmentId: TARGET.environmentId,
            input: queryInput,
          });
          const unmount = registry.mount(query);
          const settled = yield* AtomRegistry.getResult(registry, query, {
            suspendOnWaiting: true,
          });
          expect(requests).toEqual([
            { ...queryInput, provisional: true },
            { ...queryInput, maxStaleMs: 60_000, ifRevision: "rev-1" },
            { ...queryInput, awaitRefresh: true, maxStaleMs: 60_000, ifRevision: "rev-1" },
          ]);
          expect(settled.revision).toBe("rev-1");
          expect(settled.notModified).toBeUndefined();
          expect(settled.buckets).toEqual([bucket]);
          expect(settled.sources[0]?.refreshing).toBeUndefined();

          registry.refresh(query);
          const refreshed = yield* AtomRegistry.getResult(registry, query, {
            suspendOnWaiting: true,
          });
          expect(requests[3]).toEqual({
            ...queryInput,
            maxStaleMs: 60_000,
            ifRevision: "rev-1",
          });
          expect(refreshed.revision).toBe("rev-2");
          expect(refreshed.buckets).toEqual([{ ...bucket, records: 2 }]);

          // A held manual refresh omits maxStaleMs while keeping ifRevision hydration.
          let forced: UsageSummary | undefined;
          const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
          yield* Effect.promise(() =>
            atoms.holdUsageSummary(
              registry,
              { environmentId: TARGET.environmentId, input: queryInput },
              async (ready) => {
                registry.refresh(query);
                ready(true);
                forced = await runPromise(
                  AtomRegistry.getResult(registry, query, { suspendOnWaiting: true }),
                );
              },
            ),
          );
          expect(requests[4]).toEqual({
            ...queryInput,
            ifRevision: "rev-2",
          });
          expect(forced?.revision).toBe("rev-2");
          expect(forced?.notModified).toBeUndefined();
          expect(forced?.buckets).toEqual([{ ...bucket, records: 2 }]);
          unmount();
        }),
      ),
  );

  it("hydrateUsageSummary reuses cached buckets only when notModified matches base.revision", () => {
    const bucket = {
      day: UsageDay.make("2026-08-01"),
      provider: "claude" as const,
      model: "claude-fable-5",
      totals: {
        uncachedInputTokens: 10,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 5,
        reasoningTokens: 0,
      },
      costUsd: 0.01,
      cacheSavingsUsd: 0,
      costSource: "modelPriced" as const,
      records: 1,
      unpricedRecords: 0,
      sessions: 1,
    };
    const base: UsageSummary = {
      contractVersion: 6,
      readAt: "2026-08-01T10:00:00.000Z",
      timeZone: "UTC",
      sinceDay: UsageDay.make("2026-08-01"),
      untilDay: UsageDay.make("2026-08-01"),
      buckets: [bucket],
      sources: [],
      pricing: {
        status: "fresh",
        source: "litellm",
        fetchedAt: "2026-08-01T09:00:00.000Z",
        knownModels: 1,
      },
      scanDurationMs: 10,
      revision: "rev-2",
    };

    // Matching revision hydrates cached buckets and strips notModified.
    const matched = hydrateUsageSummary(
      { ...base, buckets: [], revision: "rev-2", notModified: true },
      base,
    );
    expect(matched.buckets).toEqual([bucket]);
    expect(matched.notModified).toBeUndefined();

    // Mismatched revision must NOT attach base's buckets from a different revision.
    const mismatchedReply: UsageSummary = {
      ...base,
      buckets: [],
      revision: "rev-1",
      notModified: true,
    };
    expect(hydrateUsageSummary(mismatchedReply, base)).toBe(mismatchedReply);

    // Null base or missing revision returns the reply unchanged.
    expect(hydrateUsageSummary(mismatchedReply, null)).toBe(mismatchedReply);
    const { revision: _ignoredRevision, ...baseWithoutRevision } = base;
    const missingRevisionReply: UsageSummary = {
      ...baseWithoutRevision,
      buckets: [],
      notModified: true,
    };
    expect(hydrateUsageSummary(missingRevisionReply, baseWithoutRevision)).toBe(
      missingRevisionReply,
    );
  });
});

describe("derived server query triggers", () => {
  it.effect("keeps toolsList and mcpGatewayServers stable across unrelated config updates", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let toolsCalls = 0;
        let gatewayCalls = 0;
        const client = {
          [WS_METHODS.toolsList]: () =>
            Effect.sync(() => {
              toolsCalls += 1;
              return { tools: [], mcpServers: [] };
            }),
          [WS_METHODS.mcpGatewayServers]: () =>
            Effect.sync(() => {
              gatewayCalls += 1;
              return { enabled: false, servers: [] };
            }),
        } as unknown as WsRpcProtocolClient;
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: TARGET,
          state: yield* SubscriptionRef.make<SupervisorConnectionState>({
            ...AVAILABLE_CONNECTION_STATE,
            desired: true,
            network: "online",
            phase: "connected",
            attempt: 1,
            generation: 1,
          }),
          session: yield* SubscriptionRef.make(Option.some(session(client))),
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
        type Environments = EnvironmentRegistry.EnvironmentRegistry["Service"];
        const run: Environments["run"] = (_environmentId, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
        const runStream: Environments["runStream"] = (_environmentId, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
        const environments = EnvironmentRegistry.EnvironmentRegistry.of({
          run,
          runStream,
          followStream: runStream,
          stateChanges: () => Stream.never,
          retryNow: () => Effect.void,
        } as unknown as Environments);
        const runtime = Atom.runtime(
          Layer.mergeAll(
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
            Layer.succeed(Persistence.EnvironmentCacheStore, {
              loadServerConfig: () => Effect.succeedNone,
            } as unknown as Persistence.EnvironmentCacheStore["Service"]),
          ),
        );
        const baseConfig = {
          ...CONFIG,
          providers: [
            {
              instanceId: ProviderInstanceId.make("codex"),
              enabled: true,
              checkedAt: "2026-01-01T00:00:00.000Z",
              skills: [],
              workspaceSnapshots: [
                {
                  cwd: "/repo",
                  checkedAt: "2026-01-01T00:00:00.000Z",
                  slashCommands: [],
                  skills: [],
                },
              ],
            },
          ],
          settings: {
            defaultAutoPull: false,
            disabledSkills: [],
            mcpServers: {},
            projectSettingsOverrides: {},
            mcpGatewayEnabled: false,
            secretProviders: [],
          },
        } as unknown as ServerConfig;
        const configAtom = Atom.make<ServerConfig | null>(baseConfig).pipe(Atom.keepAlive);
        const atoms = createServerEnvironmentAtoms(runtime, {
          initialConfigValueAtom: () => configAtom,
        });
        const registry = yield* Effect.acquireRelease(
          Effect.sync(() =>
            AtomRegistry.make({
              scheduleTask: (task) => {
                let cancelled = false;
                queueMicrotask(() => {
                  if (!cancelled) task();
                });
                return () => {
                  cancelled = true;
                };
              },
            }),
          ),
          (value) => Effect.sync(() => value.dispose()),
        );
        const toolsAtom = atoms.toolsList({ environmentId: TARGET.environmentId, input: {} });
        const gatewayAtom = atoms.mcpGatewayServers({
          environmentId: TARGET.environmentId,
          input: {},
        });
        const unmountTools = registry.mount(toolsAtom);
        const unmountGateway = registry.mount(gatewayAtom);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unmountTools();
            unmountGateway();
          }),
        );

        yield* AtomRegistry.getResult(registry, toolsAtom, { suspendOnWaiting: true });
        yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
        expect(toolsCalls).toBe(1);
        expect(gatewayCalls).toBe(1);

        // Unrelated updates (usage limit polls, checkedAt/slashCommands, unrelated settings) must not refetch either query.
        registry.set(configAtom, {
          ...baseConfig,
          usageLimitSources: [{ id: "usage-1" }],
          providers: [
            {
              ...baseConfig.providers[0]!,
              checkedAt: "2026-01-01T00:01:00.000Z",
              workspaceSnapshots: [
                {
                  cwd: "/repo",
                  checkedAt: "2026-01-01T00:01:00.000Z",
                  slashCommands: [{ name: "compact" }],
                  skills: [],
                },
              ],
            },
          ],
          settings: { ...baseConfig.settings, defaultAutoPull: true },
        } as unknown as ServerConfig);
        yield* Effect.yieldNow;
        expect(toolsCalls).toBe(1);
        expect(gatewayCalls).toBe(1);

        // A skill toggle refetches only toolsList.
        registry.set(configAtom, {
          ...baseConfig,
          settings: { ...baseConfig.settings, disabledSkills: ["skill-a"] },
        } as unknown as ServerConfig);
        yield* AtomRegistry.getResult(registry, toolsAtom, { suspendOnWaiting: true });
        expect(toolsCalls).toBe(2);
        expect(gatewayCalls).toBe(1);

        // Toggling the MCP gateway refetches only mcpGatewayServers.
        registry.set(configAtom, {
          ...baseConfig,
          settings: {
            ...baseConfig.settings,
            disabledSkills: ["skill-a"],
            mcpGatewayEnabled: true,
          },
        } as unknown as ServerConfig);
        yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
        expect(toolsCalls).toBe(2);
        expect(gatewayCalls).toBe(2);

        // Remounting while fresh after the projected trigger atom was disposed must not refetch.
        unmountGateway();
        yield* Effect.promise(() => Promise.resolve().then(() => Promise.resolve()));
        const remountGateway = registry.mount(gatewayAtom);
        yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
        expect(gatewayCalls).toBe(2);

        // Changing a relevant field while unmounted stays silent until remount, then refetches once.
        remountGateway();
        yield* Effect.promise(() => Promise.resolve().then(() => Promise.resolve()));
        registry.set(configAtom, {
          ...baseConfig,
          settings: {
            ...baseConfig.settings,
            disabledSkills: ["skill-a"],
            mcpGatewayEnabled: false,
          },
        } as unknown as ServerConfig);
        yield* Effect.yieldNow;
        expect(gatewayCalls).toBe(2);

        const remountAfterChange = registry.mount(gatewayAtom);
        yield* Effect.addFinalizer(() => Effect.sync(remountAfterChange));
        yield* AtomRegistry.getResult(registry, gatewayAtom, { suspendOnWaiting: true });
        expect(gatewayCalls).toBe(3);
      }),
    ),
  );
});

describe("recordSkillMentions", () => {
  const instanceId = ProviderInstanceId.make("claude");
  const scan = (checkedAt: string) => ({
    cwd: "/workspace/project",
    checkedAt,
    slashCommands: [],
    skills: [
      { name: "land", path: "/home/me/.claude/skills/land/SKILL.md", scope: "user", enabled: true },
      {
        name: "local",
        path: "/workspace/project/.claude/skills/local/SKILL.md",
        scope: "user",
        enabled: true,
      },
      {
        name: "repo",
        path: "/workspace/project/skills/repo/SKILL.md",
        scope: "project",
        enabled: true,
      },
    ],
  });

  it("keeps personal skill names from outside the folder and ignores older scans", () => {
    const first = recordSkillMentions([], instanceId, scan("2026-01-01T00:02:00.000Z"));
    expect(first).toEqual([
      { instanceId, checkedAt: "2026-01-01T00:02:00.000Z", skills: [{ name: "land" }] },
    ]);
    expect(recordSkillMentions(first, instanceId, scan("2026-01-01T00:01:00.000Z"))).toBe(first);
  });
});
