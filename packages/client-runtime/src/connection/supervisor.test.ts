import {
  EnvironmentId,
  type ServerConfig,
  type ClientConnectionLossReport,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { WsRpcProtocolClient } from "../rpc/protocol.ts";

import type { ConnectionCatalogEntry } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  type ConnectionAttemptError,
  type ConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import * as RpcSession from "../rpc/session.ts";
import { presentConnectionState } from "./presentation.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const TARGET_ENTRY: ConnectionCatalogEntry = {
  target: TARGET,
  profile: Option.none(),
  enabled: true,
};

const LOOPBACK_HTTP_BASE_URLS = [
  "http://localhost:4773",
  "http://127.0.0.5:4773",
  "http://[::1]:4773",
];

function loopbackEntry(httpBaseUrl: string): ConnectionCatalogEntry {
  const wsBaseUrl = new URL(httpBaseUrl);
  wsBaseUrl.protocol = "ws:";
  return {
    target: new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make("environment-loopback"),
      label: "Loopback server",
      httpBaseUrl,
      wsBaseUrl: wsBaseUrl.toString(),
    }),
    profile: Option.none(),
    enabled: true,
  };
}

const PREPARED_CONNECTION: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: null,
  target: TARGET,
};

const TEST_RPC_CLIENT = {} as WsRpcProtocolClient;

const PROBE_CAPABLE_CONFIG = {
  environment: { capabilities: { connectionProbe: true } },
} as ServerConfig;

const LOSS_REPORTING_CONFIG = {
  environment: { capabilities: { connectionProbe: true, connectionLossReports: true } },
} as ServerConfig;

function reportRecordingClient(reports: Array<ClientConnectionLossReport>) {
  return {
    "server.reportConnectionLoss": (report: ClientConnectionLossReport) =>
      Effect.sync(() => void reports.push(report)),
  } as unknown as WsRpcProtocolClient;
}

function preparedFor(target: ConnectionTarget): PreparedConnection {
  return { ...PREPARED_CONNECTION, target };
}

// After a mobile resume the second connect is the replacement. Failing it
// leaves the probe and the socket check to decide.
const failingReplacement = (attempt: number, target: ConnectionTarget) =>
  attempt === 2
    ? Effect.fail(transient("Replacement failed."))
    : Effect.succeed(preparedFor(target));

function transient(message = "Connection failed.") {
  return new ConnectionTransientError({
    reason: "transport",
    detail: message,
  });
}

function blocked(message = "Authentication required.") {
  return new ConnectionBlockedError({
    reason: "authentication",
    detail: message,
  });
}

function awaitState(
  state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>,
  predicate: (value: SupervisorConnectionState) => boolean,
) {
  return SubscriptionRef.changes(state).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}

const makeHarness = Effect.fn("TestConnectionHarness.make")(function* (options?: {
  readonly networkStatus?: NetworkStatus;
  readonly prepare?: (
    attempt: number,
    target: ConnectionTarget,
  ) => Effect.Effect<PreparedConnection, ConnectionAttemptError>;
  readonly ready?: (attempt: number) => Effect.Effect<void, ConnectionAttemptError>;
  readonly probe?: (attempt: number) => Effect.Effect<void, ConnectionAttemptError>;
  readonly initialConfig?: (attempt: number) => Effect.Effect<ServerConfig, ConnectionAttemptError>;
  readonly checkHost?: (prepared: PreparedConnection) => Effect.Effect<ConnectionDriver.RouteCheck>;
  readonly inboundFrames?: Effect.Effect<number>;
  readonly awaitingReply?: (attempt: number) => Effect.Effect<boolean>;
  readonly lastInboundFrameAt?: Effect.Effect<number>;
  readonly retransmissionTimeoutMillis?: Effect.Effect<number | undefined>;
  readonly client?: (attempt: number) => WsRpcProtocolClient;
  readonly release?: (attempt: number) => Effect.Effect<void>;
}) {
  const networkStatus = yield* SubscriptionRef.make<NetworkStatus>(
    options?.networkStatus ?? "online",
  );
  const prepareCount = yield* Ref.make(0);
  const sessionCount = yield* Ref.make(0);
  const releaseCount = yield* Ref.make(0);
  const wakeups = yield* SubscriptionRef.make<{
    readonly sequence: number;
    readonly reason: ConnectionWakeups.ConnectionWakeup;
  }>({
    sequence: 0,
    reason: "application-active",
  });
  const closedSessions = yield* Ref.make<
    ReadonlyArray<Deferred.Deferred<never, ConnectionTransientError>>
  >([]);

  const connectivity = Connectivity.Connectivity.of({
    status: SubscriptionRef.get(networkStatus),
    changes: SubscriptionRef.changes(networkStatus),
  });

  const prepare = Effect.fn("TestConnectionDriver.prepare")(function* (target: ConnectionTarget) {
    const attempt = yield* Ref.updateAndGet(prepareCount, (count) => count + 1);
    if (options?.prepare) {
      return yield* options.prepare(attempt, target);
    }
    return PREPARED_CONNECTION;
  });

  const connectRoute = Effect.fn("TestConnectionDriver.connectRoute")(function* (
    target: ConnectionTarget,
    reportProgress: (progress: ConnectionDriver.ConnectionDriverProgress) => Effect.Effect<void>,
  ) {
    const prepared = yield* prepare(target);
    yield* reportProgress({ stage: "opening", prepared });

    const attempt = yield* Ref.updateAndGet(sessionCount, (count) => count + 1);
    const closed = yield* Deferred.make<never, ConnectionTransientError>();
    yield* Ref.update(closedSessions, (sessions) => [...sessions, closed]);

    const session = yield* Effect.acquireRelease(
      Effect.succeed({
        client: options?.client?.(attempt) ?? TEST_RPC_CLIENT,
        initialConfig:
          options?.initialConfig?.(attempt) ??
          Effect.die(new Error("Initial config is not used by supervisor tests.")),
        subscribeServerConfig: (input) => TEST_RPC_CLIENT.subscribeServerConfig(input),
        ready: options?.ready?.(attempt) ?? Effect.void,
        probe: options?.probe?.(attempt) ?? Effect.void,
        inboundFrames: options?.inboundFrames ?? Effect.succeed(0),
        awaitingReply: options?.awaitingReply?.(attempt) ?? Effect.succeed(false),
        ...(options?.lastInboundFrameAt ? { lastInboundFrameAt: options.lastInboundFrameAt } : {}),
        ...(options?.retransmissionTimeoutMillis
          ? { retransmissionTimeoutMillis: options.retransmissionTimeoutMillis }
          : {}),
        closed: Deferred.await(closed),
      } satisfies RpcSession.RpcSession),
      () =>
        Ref.update(releaseCount, (count) => count + 1).pipe(
          Effect.andThen(options?.release?.(attempt) ?? Effect.void),
        ),
    );

    yield* reportProgress({ stage: "synchronizing", prepared });
    yield* session.ready;
    return { prepared, session } satisfies ConnectionDriver.EnvironmentConnectionLease;
  });

  const connect = Effect.fn("TestConnectionDriver.connect")(function* (
    entry: ConnectionCatalogEntry,
    reportProgress: (progress: ConnectionDriver.ConnectionDriverProgress) => Effect.Effect<void>,
  ) {
    yield* reportProgress({ stage: "preparing" });
    return yield* connectRoute(entry.target, reportProgress);
  });

  const layerDependencies = Layer.mergeAll(
    Layer.succeed(Random.Random, {
      nextDoubleUnsafe: () => 1 - Number.EPSILON,
      nextIntUnsafe: () => 0,
    }),
    Layer.succeed(Connectivity.Connectivity, connectivity),
    Layer.succeed(
      ConnectionWakeups.ConnectionWakeups,
      ConnectionWakeups.ConnectionWakeups.of({
        changes: SubscriptionRef.changes(wakeups).pipe(
          Stream.drop(1),
          Stream.map((event) => event.reason),
        ),
      }),
    ),
    Layer.succeed(
      ConnectionDriver.ConnectionDriver,
      ConnectionDriver.ConnectionDriver.of({
        connect,
        checkHost: (prepared) =>
          options?.checkHost?.(prepared) ??
          Effect.succeed<ConnectionDriver.RouteCheck>("unchecked"),
      }),
    ),
  );

  return {
    dependencies: layerDependencies,
    prepareCount,
    sessionCount,
    releaseCount,
    setNetworkStatus: (status: NetworkStatus) => SubscriptionRef.set(networkStatus, status),
    wake: (reason: ConnectionWakeups.ConnectionWakeup) =>
      SubscriptionRef.update(wakeups, (event) => ({
        sequence: event.sequence + 1,
        reason,
      })),
    closeLatestSession: Effect.fn("TestConnectionHarness.closeLatestSession")(function* (
      error = transient("Session closed."),
    ) {
      const sessions = yield* Ref.get(closedSessions);
      const latest = sessions.at(-1);
      if (latest) {
        yield* Deferred.fail(latest, error);
      }
    }),
  };
});

describe("EnvironmentSupervisor", () => {
  it.effect("does not attempt a connection until it is desired", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY).pipe(
        Effect.provide(harness.dependencies),
      );

      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("available");
      expect(yield* Ref.get(harness.prepareCount)).toBe(0);
    }),
  );

  it.effect("does not let the initial connect signal cancel the first attempt", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY).pipe(
        Effect.provide(harness.dependencies),
      );

      yield* supervisor.connect;
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
    }),
  );

  it.effect("connects a reachable remote target while the network reports offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ networkStatus: "offline" });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      const ready = yield* awaitState(supervisor.state, (state) => state.phase === "connected");

      expect(ready).toMatchObject({
        desired: true,
        network: "offline",
        phase: "connected",
        attempt: 1,
        generation: 1,
        lastFailure: null,
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
    }),
  );

  it.effect("connects to loopback targets while the network reports offline", () =>
    Effect.gen(function* () {
      for (const httpBaseUrl of LOOPBACK_HTTP_BASE_URLS) {
        const harness = yield* makeHarness({
          networkStatus: "offline",
          prepare: (_attempt, target) => Effect.succeed(preparedFor(target)),
        });
        const supervisor = yield* EnvironmentSupervisor.make(loopbackEntry(httpBaseUrl), {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        const connected = yield* Effect.raceFirst(
          awaitState(supervisor.state, (state) => state.phase === "connected"),
          awaitState(supervisor.state, (state) => state.phase === "offline"),
        );
        expect(connected).toMatchObject({
          desired: true,
          network: "offline",
          phase: "connected",
          attempt: 1,
          generation: 1,
        });
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      }
    }),
  );

  it.effect("connects a loopback target on retry while the network reports offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, target) =>
          attempt === 1 ? Effect.fail(transient()) : Effect.succeed(preparedFor(target)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(loopbackEntry("http://127.0.0.1:4773"), {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "backoff");
      yield* harness.setNetworkStatus("offline");
      yield* supervisor.retryNow;
      const connected = yield* Effect.raceFirst(
        awaitState(supervisor.state, (state) => state.phase === "connected"),
        awaitState(supervisor.state, (state) => state.phase === "offline"),
      );
      expect(connected).toMatchObject({ phase: "connected", network: "offline" });
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([TARGET_ENTRY, loopbackEntry("http://127.0.0.1:4773")])(
    "does not cancel setup when the network reports offline (%j)",
    (entry) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const allow = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          prepare: (_attempt, target) =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(allow)),
              Effect.as(preparedFor(target)),
            ),
        });
        const supervisor = yield* EnvironmentSupervisor.make(entry, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* Deferred.await(started);
        yield* harness.setNetworkStatus("offline");
        yield* TestClock.adjust(0);
        const connected = yield* Effect.raceFirst(
          Deferred.succeed(allow, undefined).pipe(
            Effect.andThen(awaitState(supervisor.state, (state) => state.phase === "connected")),
          ),
          awaitState(supervisor.state, (state) => state.phase === "offline"),
        );
        expect(connected).toMatchObject({ phase: "connected", network: "offline" });
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps the latest failure visible throughout the next connection attempt", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1 ? Effect.fail(transient("Relay connection timed out.")) : Effect.never,
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      yield* TestClock.adjust("3 seconds");

      const retrying = yield* awaitState(
        supervisor.state,
        (state) =>
          state.phase === "connecting" && state.stage === "preparing" && state.attempt === 2,
      );
      expect(retrying).toMatchObject({
        phase: "connecting",
        stage: "preparing",
        attempt: 2,
        lastFailure: {
          _tag: "ConnectionTransientError",
          reason: "transport",
          message: "Relay connection timed out.",
        },
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("converts unexpected driver defects into retryable failures", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1
            ? Effect.die(new Error("Native transport defect."))
            : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      const failed = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      expect(failed).toMatchObject({
        lastFailure: {
          _tag: "ConnectionTransientError",
          reason: "transport",
          message: "Test environment connection failed unexpectedly.",
        },
      });

      yield* TestClock.adjust("3 seconds");
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("explicit retry interrupts the current backoff", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1 ? Effect.fail(transient()) : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "backoff");
      yield* supervisor.retryNow;
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");

      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }),
  );

  it.effect("a wake during failed setup shortens one wait and preserves backoff", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: () => Effect.sleep("100 millis").pipe(Effect.andThen(Effect.fail(transient()))),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      // The harness draws the maximum jitter. Even repeated wakes during setup
      // must leave the third failure on its original rung.
      for (const [index, delay] of [2_000, 2_000, 8_000].entries()) {
        if (index > 0) yield* harness.wake("application-active");
        yield* TestClock.adjust("100 millis");
        const state = yield* SubscriptionRef.get(supervisor.state);
        expect(state).toMatchObject({
          phase: "backoff",
          attempt: index + 1,
          retryAt: (yield* Clock.currentTimeMillis) + delay,
        });
        yield* TestClock.adjust(delay);
      }
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("bounds sustained connection failure backoff to 15 seconds", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ prepare: () => Effect.fail(transient()) });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));
      for (let attempt = 1; attempt <= 10; attempt++) {
        const current = yield* awaitState(
          supervisor.state,
          (state) => state.phase === "backoff" && state.attempt === attempt,
        );
        const delay = current.retryAt! - (yield* Clock.currentTimeMillis);
        expect(delay).toBeGreaterThanOrEqual(1000);
        expect(delay).toBeLessThanOrEqual(15_000);
        if (attempt >= 4) expect(delay).toBe(15_000);
        if (attempt < 10) yield* TestClock.adjust(delay);
      }
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("resets the retry ladder when an offline network returns", () =>
    Effect.gen(function* () {
      const reachable = yield* Ref.make(false);
      const harness = yield* makeHarness({
        prepare: () =>
          Ref.get(reachable).pipe(
            Effect.flatMap((ready) =>
              ready ? Effect.succeed(PREPARED_CONNECTION) : Effect.fail(transient()),
            ),
          ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));
      for (let attempt = 1; attempt <= 4; attempt++) {
        const current = yield* awaitState(
          supervisor.state,
          (state) => state.phase === "backoff" && state.attempt === attempt,
        );
        if (attempt < 4)
          yield* TestClock.adjust(current.retryAt! - (yield* Clock.currentTimeMillis));
      }
      yield* harness.setNetworkStatus("offline");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 5,
      );
      yield* Ref.set(reachable, true);
      yield* harness.setNetworkStatus("online");
      const ready = yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(ready.attempt).toBe(1);
      expect(yield* Ref.get(harness.prepareCount)).toBe(6);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("replaces stale preparation immediately on a physical network change", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Ref.update(stopped, (count) => count + 1)),
              )
            : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));
      yield* Deferred.await(started);
      yield* harness.wake("network-changed");
      const ready = yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(ready.attempt).toBe(1);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(stopped)).toBe(1);
    }),
  );

  it.effect(
    "does not discard a synchronized connection snapshot on network-change notifications",
    () =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const harness = yield* makeHarness({ ready: () => Deferred.await(ready) });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));
        yield* awaitState(supervisor.state, (state) => state.stage === "synchronizing");
        yield* harness.wake("network-changed");
        yield* Effect.yieldNow;
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);
        yield* Deferred.succeed(ready, undefined);
        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      }),
  );

  it.effect(
    "coalesces network-online and physical-network notifications during a fresh attempt",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const allow = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          prepare: (attempt) =>
            attempt === 1
              ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
              : Deferred.await(allow).pipe(Effect.as(PREPARED_CONNECTION)),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));
        yield* Deferred.await(started);
        yield* harness.wake("network-changed");
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === "connecting" && state.attempt === 1,
        );
        yield* harness.wake("network-changed");
        yield* Effect.yieldNow;
        yield* Deferred.succeed(allow, undefined);
        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        expect(yield* Ref.get(harness.prepareCount)).toBe(2);
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("manual retry cancels stale setup before creating a replacement", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const closed = yield* Ref.make(false);
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Ref.set(closed, true)),
              )
            : Ref.get(closed).pipe(
                Effect.flatMap((previousClosed) =>
                  previousClosed
                    ? Effect.succeed(PREPARED_CONNECTION)
                    : Effect.die("Previous setup still active"),
                ),
              ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));
      yield* Deferred.await(started);
      yield* supervisor.retryNow;
      const ready = yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(ready.attempt).toBe(1);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
    }),
  );

  it.effect("keeps a healthy session while offline and online notifications probe it", () =>
    Effect.gen(function* () {
      const probes = yield* Ref.make(0);
      const harness = yield* makeHarness({ probe: () => Ref.update(probes, (count) => count + 1) });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.setNetworkStatus("offline");
      yield* TestClock.adjust("1 millis");
      yield* harness.setNetworkStatus("online");
      yield* harness.wake("network-changed");
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(probes)).toBeGreaterThanOrEqual(1);
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("connected");
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps blocked failures idle until an external signal requests another attempt", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1 ? Effect.fail(blocked()) : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "blocked");
      yield* TestClock.adjust("1 hour");
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);

      yield* supervisor.retryNow;
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("retries a blocked connection when platform credentials change", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1 ? Effect.fail(blocked()) : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "blocked");
      yield* harness.wake("credentials-changed");
      yield* awaitState(supervisor.state, (state) => state.phase === "connected");

      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }),
  );

  it.effect("does not let platform wakeups reset an in-flight attempt", () =>
    Effect.gen(function* () {
      const firstAttemptStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: () =>
          Deferred.succeed(firstAttemptStarted, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* Deferred.await(firstAttemptStarted);
      yield* Effect.all(
        [
          harness.wake("credentials-changed"),
          harness.wake("application-active"),
          harness.wake("credentials-changed"),
        ],
        { concurrency: "unbounded" },
      );
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.prepareCount)).toBe(1);

      yield* TestClock.adjust("15 seconds");
      const retrying = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );

      expect(retrying).toMatchObject({
        lastFailure: {
          _tag: "ConnectionTransientError",
          reason: "timeout",
          message: "Test environment did not respond during connection setup.",
        },
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("treats an involuntary session close as transient and reconnects", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);

      yield* TestClock.adjust("250 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );

      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("does not report a session lost while suspended as a failed connection", () =>
    Effect.gen(function* () {
      const allowReconnect = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 2
            ? Deferred.await(allowReconnect).pipe(Effect.as(PREPARED_CONNECTION))
            : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      // The OS killed the socket while the app was suspended; its close arrives
      // before the app reports it is active again.
      yield* harness.closeLatestSession();
      const waiting = yield* awaitState(supervisor.state, (state) => state.phase === "backoff");
      expect(presentConnectionState(waiting)).toEqual({
        phase: "reconnecting",
        error: null,
        traceId: null,
      });

      yield* harness.wake("application-active");
      const replacing = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connecting" && state.stage === "preparing",
      );
      expect(presentConnectionState(replacing).error).toBeNull();

      yield* Deferred.succeed(allowReconnect, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("restarts the retry ladder when a resume replaces a silent socket", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (_attempt, target) => Effect.succeed(preparedFor(target)),
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 2 ? Effect.never : Effect.void),
        checkHost: () => Effect.succeed("answered"),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      yield* TestClock.adjust("2 seconds");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 2,
      );

      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 3 && state.attempt === 1,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("restarts the retry ladder when a long resume interrupts connection setup", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) => (attempt === 2 ? Effect.never : Effect.succeed(PREPARED_CONNECTION)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      yield* TestClock.adjust("3 seconds");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connecting" && state.attempt === 2,
      );

      yield* harness.wake("application-active-long");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 1,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("probes the active session without reconnecting on application activation", () =>
    Effect.gen(function* () {
      const probeCount = yield* Ref.make(0);
      const probeCalled = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: () =>
          Ref.update(probeCount, (count) => count + 1).pipe(
            Effect.andThen(Deferred.succeed(probeCalled, undefined)),
          ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* Deferred.await(probeCalled);

      expect(yield* Ref.get(probeCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("connected");
    }),
  );

  it.effect("keeps a live mobile session after a long background resume", () =>
    Effect.gen(function* () {
      const probeCount = yield* Ref.make(0);
      const harness = yield* makeHarness({
        probe: () => Ref.update(probeCount, (count) => count + 1),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("5 seconds");

      expect(yield* Ref.get(probeCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  const makeSilentSocketHarness = (options?: {
    readonly probe?: (attempt: number) => Effect.Effect<void, ConnectionAttemptError>;
    readonly checkHost?: (check: number) => ConnectionDriver.RouteCheck;
    readonly awaitingReply?: (attempt: number) => Effect.Effect<boolean>;
    readonly replacement?: "fails";
  }) =>
    Effect.gen(function* () {
      const hostChecks = yield* Ref.make<ReadonlyArray<string>>([]);
      const harness = yield* makeHarness({
        prepare:
          options?.replacement === "fails"
            ? failingReplacement
            : (_attempt, target) => Effect.succeed(preparedFor(target)),
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: options?.probe ?? ((attempt) => (attempt === 1 ? Effect.never : Effect.void)),
        ...(options?.awaitingReply ? { awaitingReply: options.awaitingReply } : {}),
        checkHost: (prepared) =>
          Ref.updateAndGet(hostChecks, (checks) => [...checks, prepared.target._tag]).pipe(
            Effect.map((checks) => options?.checkHost?.(checks.length) ?? "answered"),
          ),
      });
      return { ...harness, hostChecks };
    });

  it.effect("replaces a socket that stalls in the foreground before the ping timeout", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness({
        awaitingReply: (attempt) => Effect.succeed(attempt === 1),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* TestClock.adjust("10 seconds");

      expect(yield* Ref.get(harness.hostChecks)).toHaveLength(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("replaces a silent socket even while the network reports offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.setNetworkStatus("offline");
      yield* TestClock.adjust("500 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("checks the host afresh when the network changes after a frame", () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        inboundFrames: Ref.get(frames),
        checkHost: () => Effect.sleep("200 millis").pipe(Effect.as("answered" as const)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("600 millis");
      yield* Ref.update(frames, (count) => count + 1);
      yield* harness.wake("network-changed");

      yield* TestClock.adjust("799 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps a running check's window when the network changes during a long resume", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("1 second");
      yield* harness.wake("network-changed");
      yield* harness.setNetworkStatus("offline");
      yield* TestClock.adjust("1500 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("checks the host again when one check goes unanswered", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness({
        replacement: "fails",
        probe: (attempt) => (attempt === 1 ? Effect.sleep("2 seconds") : Effect.void),
        checkHost: (check) => (check === 1 ? "silent" : "answered"),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("1499 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(harness.hostChecks)).toHaveLength(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("checks the host when a network change arrives during a foreground probe", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("100 millis");
      yield* harness.wake("network-changed");
      yield* TestClock.adjust("499 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps waiting for the probe when a frame arrives during the host check", () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (_attempt, target) => Effect.succeed(preparedFor(target)),
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 1 ? Effect.sleep("2 seconds") : Effect.void),
        inboundFrames: Ref.get(frames),
        checkHost: () => Ref.update(frames, (count) => count + 1).pipe(Effect.as("answered")),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("5 seconds");

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("replaces an unanswered long resume probe even while the network reports offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* harness.setNetworkStatus("offline");
      yield* TestClock.adjust("1499 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      const reconnected = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      expect(reconnected.lastFailure).toBeNull();
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(["pending", "fails"] as const)(
    "lets a slow long resume answer beyond 1.5 seconds while its replacement is %s",
    (mode) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          prepare:
            mode === "fails"
              ? failingReplacement
              : (_attempt, target) => Effect.succeed(preparedFor(target)),
          ready: (attempt) => (attempt === 2 ? Effect.never : Effect.void),
          retransmissionTimeoutMillis: Effect.succeed(4_000),
          probe: (attempt) => (attempt === 1 ? Effect.sleep("5 seconds") : Effect.void),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        const original = yield* SubscriptionRef.get(supervisor.session);
        yield* harness.wake("application-active-long");

        yield* TestClock.adjust("1500 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(mode === "fails" ? 1 : 2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
        });

        yield* TestClock.adjust("3499 millis");
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);

        yield* TestClock.adjust("1 millis");
        yield* Effect.yieldNow;
        expect(yield* Ref.get(harness.prepareCount)).toBe(2);
        expect(yield* Ref.get(harness.sessionCount)).toBe(mode === "fails" ? 1 : 2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(mode === "fails" ? 0 : 1);
        expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
        });
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps the probe deadline when repeated wakes overlap a running probe", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        retransmissionTimeoutMillis: Effect.succeed(4_000),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("1 second");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("1 second");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("499 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust("5500 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);

      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    { rto: 500, timeoutMs: 1_500 },
    { rto: 4_000, timeoutMs: 8_000 },
    { rto: 30_000, timeoutMs: 15_000 },
  ])("bounds the adaptive long-resume timeout at $timeoutMs for RTO $rto", ({ rto, timeoutMs }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        retransmissionTimeoutMillis: Effect.succeed(rto),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust(timeoutMs - 1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust(1);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(["application-active-probe", "application-active-long"] as const)(
    "opens no replacement while a mobile resume probe answers within 500 milliseconds (%s)",
    (reason) =>
      Effect.gen(function* () {
        const probes = yield* Ref.make(0);
        const harness = yield* makeHarness({
          probe: () =>
            Ref.update(probes, (count) => count + 1).pipe(
              Effect.andThen(Effect.sleep("400 millis")),
            ),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        yield* harness.wake(reason);
        yield* TestClock.adjust("5 seconds");

        expect(yield* Ref.get(probes)).toBe(1);
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
        });
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(["application-active-probe", "application-active-long"] as const)(
    "replaces a dead socket as soon as its replacement connects on a mobile resume (%s)",
    (reason) =>
      Effect.gen(function* () {
        // A resume probe allows 3 seconds and a long resume 1.5, and neither ever answers.
        const harness = yield* makeHarness({
          probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
          ready: (attempt) => (attempt === 1 ? Effect.void : Effect.sleep("300 millis")),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        const phases = yield* Ref.make<ReadonlyArray<string>>([]);
        yield* SubscriptionRef.changes(supervisor.state).pipe(
          Stream.runForEach((state) => Ref.update(phases, (seen) => [...seen, state.phase])),
          Effect.forkScoped,
        );
        const sessionGaps = yield* Ref.make(0);
        yield* SubscriptionRef.changes(supervisor.session).pipe(
          Stream.runForEach((session) =>
            Option.isNone(session) ? Ref.update(sessionGaps, (gaps) => gaps + 1) : Effect.void,
          ),
          Effect.forkScoped,
        );

        yield* harness.wake(reason);
        yield* TestClock.adjust("499 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);

        // The probe is still unanswered at 500 milliseconds, so a replacement
        // connects beside it and the dead socket stays on screen until it is live.
        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);

        yield* TestClock.adjust("299 millis");
        expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);

        // The replacement is live at 800 milliseconds, before either probe timeout.
        yield* TestClock.adjust("1 millis");
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === "connected" && state.generation === 2,
        );
        // The session on screen never read as disconnected, and the dead socket is closed.
        expect(new Set(yield* Ref.get(phases))).toEqual(new Set(["connected"]));
        expect(yield* Ref.get(sessionGaps)).toBe(0);
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
        expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps a slow socket when the host answers before its replacement is ready", () =>
    Effect.gen(function* () {
      const probes = yield* Ref.make(0);
      const hostChecks = yield* Ref.make(0);
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) =>
          Ref.update(probes, (count) => count + 1).pipe(
            Effect.andThen(attempt === 1 ? Effect.sleep("1 second") : Effect.void),
          ),
        ready: (attempt) => (attempt === 2 ? Effect.never : Effect.void),
        checkHost: () =>
          Ref.update(hostChecks, (count) => count + 1).pipe(Effect.as("answered" as const)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-probe");

      yield* TestClock.adjust("500 millis");
      expect(yield* Ref.get(hostChecks)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;
      expect(yield* Ref.get(probes)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("closes a replacement that is still connecting when its probe answers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.sleep("800 millis") : Effect.void),
        ready: (attempt) => (attempt === 1 ? Effect.void : Effect.never),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("500 millis");
      // The replacement opened its socket, and is still synchronizing.
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);

      yield* TestClock.adjust("300 millis");
      // The live socket answered, so the replacement is closed and the session stays.
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
        lastFailure: null,
      });

      yield* TestClock.adjust("5 seconds");
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("closing the supervisor while a replacement connects closes both sessions", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) => (attempt === 1 ? Effect.void : Effect.never),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
            initiallyDesired: true,
          }).pipe(Effect.provide(harness.dependencies));
          yield* awaitState(supervisor.state, (state) => state.phase === "connected");
          yield* harness.wake("application-active-probe");
          yield* TestClock.adjust("500 millis");
          expect(yield* Ref.get(harness.sessionCount)).toBe(2);
          expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        }),
      );

      // The replacement belongs to no attempt, so the supervisor's scope closes it.
      expect(yield* Ref.get(harness.releaseCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "closing the supervisor while a pending replacement connects closes both sessions",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
          ready: (attempt) => (attempt === 1 ? Effect.void : Effect.never),
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
              initiallyDesired: true,
            }).pipe(Effect.provide(harness.dependencies));
            yield* awaitState(supervisor.state, (state) => state.phase === "connected");
            yield* harness.wake("application-active-long");
            yield* TestClock.adjust("1500 millis");
            expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
              phase: "connected",
              generation: 1,
            });
            expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
            expect(yield* Ref.get(harness.sessionCount)).toBe(2);
            expect(yield* Ref.get(harness.prepareCount)).toBe(2);
            expect(yield* Ref.get(harness.releaseCount)).toBe(0);
          }),
        );

        expect(yield* Ref.get(harness.releaseCount)).toBe(2);
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("closes a connecting replacement on an explicit disconnect", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) => (attempt === 1 ? Effect.void : Effect.never),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("500 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);

      yield* supervisor.disconnect;
      yield* awaitState(supervisor.state, (state) => state.phase === "available");
      expect(yield* Ref.get(harness.releaseCount)).toBe(2);
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("closes a replacement once a frame shows the live socket still works", () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) => (attempt === 1 ? Effect.void : Effect.never),
        inboundFrames: Ref.get(frames),
        checkHost: () => Effect.succeed("silent"),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("500 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);

      // The host stays silent, but a frame arrives before the replacement connects.
      yield* Ref.update(frames, (count) => count + 1);
      yield* TestClock.adjust("100 millis");
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps waiting for the probe when the replacement fails to connect", () =>
    Effect.gen(function* () {
      const hostChecks = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 1 ? Effect.sleep("2 seconds") : Effect.void),
        // The host answers its fresh request only after the replacement failed.
        checkHost: () =>
          Ref.update(hostChecks, (count) => count + 1).pipe(
            Effect.andThen(Effect.sleep("1 second")),
            Effect.as("answered" as const),
          ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("1499 millis");
      expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);

      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(hostChecks)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("closes a replacement that fails after opening its socket", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        probe: (attempt) => (attempt === 1 ? Effect.sleep("2 seconds") : Effect.void),
        ready: (attempt) =>
          attempt === 2
            ? Effect.sleep("100 millis").pipe(
                Effect.andThen(Effect.fail(transient("Replacement failed."))),
              )
            : Effect.void,
        checkHost: () => Effect.sleep("1 second").pipe(Effect.as("answered" as const)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("600 millis");
      // The replacement opened a socket at 500 milliseconds and failed at 600.
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      // Its scope closed with it, and the live session is untouched.
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);

      yield* TestClock.adjust("900 millis");
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("finishes a pending replacement without a disconnect once it is ready", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) => (attempt === 1 ? Effect.void : Effect.sleep("2 seconds")),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("1500 millis");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);

      yield* TestClock.adjust("999 millis");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      // The replacement was not restarted.
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "closing the supervisor while a ready replacement awaits its handoff closes it too",
    () =>
      Effect.gen(function* () {
        const releaseStarted = yield* Deferred.make<void>();
        const allowRelease = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
          // A dead socket is slow to close, so the handoff waits on its release.
          release: (attempt) =>
            attempt === 1
              ? Deferred.succeed(releaseStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(allowRelease)),
                )
              : Effect.void,
        });
        const supervisorScope = yield* Scope.make();
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Scope.provide(supervisorScope), Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        yield* harness.wake("application-active-probe");
        yield* TestClock.adjust("500 millis");
        yield* Deferred.await(releaseStarted);
        // The replacement is live, and belongs to no attempt until the old session closes.
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
        expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);

        // The close runs until it waits on the loop, which is still closing the dead socket.
        const closing = yield* Scope.close(supervisorScope, Exit.void).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        // The supervisor closed the replacement, which no attempt had taken.
        expect(yield* Ref.get(harness.releaseCount)).toBe(2);

        yield* Deferred.succeed(allowRelease, undefined);
        yield* Fiber.join(closing);
        expect(yield* Ref.get(harness.releaseCount)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("releases an adopted replacement when its session ends", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) => (attempt === 2 ? Effect.sleep("2 seconds") : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("2500 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);

      yield* harness.closeLatestSession();
      yield* TestClock.adjust("250 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 3,
      );
      // The attempt that adopted the replacement closed its scope with it.
      expect(yield* Ref.get(harness.sessionCount)).toBe(3);
      expect(yield* Ref.get(harness.releaseCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reconnects immediately when the session closes during a resume probe", () =>
    Effect.gen(function* () {
      const probeStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: (attempt) =>
          attempt === 1
            ? Deferred.succeed(probeStarted, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* Deferred.await(probeStarted);
      yield* harness.closeLatestSession();

      const reconnected = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      expect(reconnected.attempt).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reconnects immediately when the foreground liveness probe fails", () =>
    Effect.gen(function* () {
      const allowReconnect = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 2
            ? Deferred.await(allowReconnect).pipe(Effect.as(PREPARED_CONNECTION))
            : Effect.succeed(PREPARED_CONNECTION),
        probe: (attempt) =>
          attempt === 1 ? Effect.fail(transient("The live session is stale.")) : Effect.void,
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      const reconnecting = yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connecting",
      );
      expect(reconnecting.attempt).toBe(1);
      expect(reconnecting.generation).toBe(2);
      expect(reconnecting.lastFailure).toBeNull();
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);

      yield* Deferred.succeed(allowReconnect, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 1,
      );

      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "keeps a slow socket on screen until its replacement connects after a probe timeout",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
          ready: (attempt) => (attempt === 2 ? Effect.sleep("2 seconds") : Effect.void),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        yield* harness.wake("application-active");
        yield* TestClock.adjust("2999 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);

        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
        });
        expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);

        yield* TestClock.adjust("2 seconds");
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === "connected" && state.generation === 2,
        );
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "keeps a slow socket that answers its probe after the timeout and drops the replacement",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          probe: (attempt) => (attempt === 1 ? Effect.sleep("4 seconds") : Effect.void),
          ready: (attempt) => (attempt === 2 ? Effect.sleep("10 seconds") : Effect.void),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        yield* harness.wake("application-active");
        yield* TestClock.adjust("3 seconds");
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);

        yield* TestClock.adjust("1 second");
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
        });

        yield* TestClock.adjust("20 seconds");
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reconnects when a timed-out probe's replacement cannot connect", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("3 seconds");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("bounds an adopted replacement's opening to 15 seconds from its dial start", () =>
    Effect.gen(function* () {
      const replacementStarted = yield* Deferred.make<void>();
      const stopped = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 2
            ? Deferred.succeed(replacementStarted, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Ref.update(stopped, (count) => count + 1)),
              )
            : Effect.succeed(PREPARED_CONNECTION),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(replacementStarted);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("14999 millis");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(stopped)).toBe(0);

      yield* TestClock.adjust("1 millis");
      yield* Effect.yieldNow;
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "backoff" && state.attempt === 1,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(stopped)).toBe(1);

      yield* TestClock.adjust("1999 millis");
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("backoff");
      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 2,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("bounds a pending replacement's opening to 15 seconds from its dial start", () =>
    Effect.gen(function* () {
      const replacementStarted = yield* Deferred.make<void>();
      const stopped = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 2
            ? Deferred.succeed(replacementStarted, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Ref.update(stopped, (count) => count + 1)),
              )
            : Effect.succeed(PREPARED_CONNECTION),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      const original = yield* SubscriptionRef.get(supervisor.session);
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(replacementStarted);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 second");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(stopped)).toBe(0);

      yield* TestClock.adjust("13999 millis");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* Ref.get(stopped)).toBe(0);

      yield* TestClock.adjust("1 millis");
      yield* Effect.yieldNow;
      expect(yield* Ref.get(stopped)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);

      yield* TestClock.adjust("5 seconds");
      yield* Effect.yieldNow;
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 2,
      });
      expect(yield* SubscriptionRef.get(supervisor.session)).not.toBe(original);
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps a synchronizing replacement's snapshot budget and ignores network churn", () =>
    Effect.gen(function* () {
      const readyStarted = yield* Deferred.make<void>();
      const allowReady = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        ready: (attempt) =>
          attempt === 1
            ? Effect.void
            : Deferred.succeed(readyStarted, undefined).pipe(
                Effect.andThen(Deferred.await(allowReady)),
              ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(readyStarted);
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);

      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust("15 seconds");
      const synchronizing = yield* awaitState(
        supervisor.state,
        (state) =>
          state.phase === "connecting" && state.generation === 2 && state.stage === "synchronizing",
      );
      expect(synchronizing.attempt).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);

      yield* TestClock.adjust("30 seconds");
      yield* harness.setNetworkStatus("offline");
      yield* harness.setNetworkStatus("online");
      yield* harness.wake("network-changed");
      yield* TestClock.adjust("1 millis");
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connecting",
        generation: 2,
        stage: "synchronizing",
        attempt: 1,
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);

      yield* Deferred.succeed(allowReady, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 1,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    ["pending", "retry"],
    ["pending", "network-return"],
    ["pending", "network-change"],
    ["failed", "retry"],
    ["failed", "network-return"],
    ["failed", "network-change"],
  ] as const)("restarts a %s replacement on %s during a stalled probe", ([mode, signal]) =>
    Effect.gen(function* () {
      const secondStarted = yield* Deferred.make<void>();
      const secondSettled = yield* Deferred.make<void>();
      const thirdStarted = yield* Deferred.make<void>();
      const allowThird = yield* Deferred.make<void>();
      const stopped = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (attempt) => {
          if (attempt === 1) return Effect.succeed(PREPARED_CONNECTION);
          if (attempt === 2) {
            const second =
              mode === "failed"
                ? Deferred.succeed(secondStarted, undefined).pipe(
                    Effect.andThen(Effect.fail(transient("Replacement failed."))),
                  )
                : Deferred.succeed(secondStarted, undefined).pipe(Effect.andThen(Effect.never));
            return second.pipe(
              Effect.ensuring(
                Ref.update(stopped, (count) => count + 1).pipe(
                  Effect.andThen(Deferred.succeed(secondSettled, undefined)),
                ),
              ),
            );
          }
          return Deferred.succeed(thirdStarted, undefined).pipe(
            Effect.andThen(Deferred.await(allowThird)),
            Effect.as(PREPARED_CONNECTION),
          );
        },
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(secondStarted);
      if (mode === "failed") yield* Deferred.await(secondSettled);
      yield* Effect.yieldNow;

      switch (signal) {
        case "retry":
          yield* supervisor.retryNow;
          break;
        case "network-return":
          yield* harness.setNetworkStatus("offline");
          yield* harness.setNetworkStatus("online");
          break;
        case "network-change":
          yield* harness.wake("network-changed");
          break;
      }
      yield* Deferred.await(thirdStarted);
      yield* Deferred.await(secondSettled);
      expect(yield* Ref.get(stopped)).toBe(1);
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);

      yield* Deferred.succeed(allowThird, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 1,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("coalesces duplicate retry and network restarts during a stalled probe", () =>
    Effect.gen(function* () {
      const secondStarted = yield* Deferred.make<void>();
      const thirdStarted = yield* Deferred.make<void>();
      const allowThird = yield* Deferred.make<void>();
      const stopped = yield* Ref.make(0);
      const harness = yield* makeHarness({
        prepare: (attempt) => {
          if (attempt === 1) return Effect.succeed(PREPARED_CONNECTION);
          if (attempt === 2)
            return Deferred.succeed(secondStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(Ref.update(stopped, (count) => count + 1)),
            );
          return Deferred.succeed(thirdStarted, undefined).pipe(
            Effect.andThen(Deferred.await(allowThird)),
            Effect.as(PREPARED_CONNECTION),
          );
        },
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(secondStarted);

      yield* supervisor.retryNow;
      yield* harness.wake("network-changed");
      yield* harness.setNetworkStatus("offline");
      yield* harness.setNetworkStatus("online");
      yield* Deferred.await(thirdStarted);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(stopped)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* Deferred.succeed(allowThird, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2 && state.attempt === 1,
      );
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "keeps the live session when its probe answers after a restarted replacement opens",
    () =>
      Effect.gen(function* () {
        const reply = yield* Deferred.make<void>();
        const secondStarted = yield* Deferred.make<void>();
        const secondStopped = yield* Deferred.make<void>();
        const thirdStarted = yield* Deferred.make<void>();
        const thirdReady = yield* Deferred.make<void>();
        const thirdHeld = yield* Deferred.make<void>();
        const thirdStopped = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          prepare: (attempt) => {
            if (attempt === 1) return Effect.succeed(PREPARED_CONNECTION);
            if (attempt === 2)
              return Deferred.succeed(secondStarted, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Deferred.succeed(secondStopped, undefined)),
              );
            return Deferred.succeed(thirdStarted, undefined).pipe(Effect.as(PREPARED_CONNECTION));
          },
          ready: (attempt) =>
            attempt === 2
              ? Deferred.succeed(thirdReady, undefined).pipe(
                  Effect.andThen(Deferred.await(thirdHeld)),
                )
              : Effect.void,
          probe: (attempt) => (attempt === 1 ? Deferred.await(reply) : Effect.void),
          release: (attempt) =>
            attempt === 2 ? Deferred.succeed(thirdStopped, undefined) : Effect.void,
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        const original = yield* SubscriptionRef.get(supervisor.session);
        yield* harness.wake("application-active-long");
        yield* TestClock.adjust("500 millis");
        yield* Deferred.await(secondStarted);
        yield* supervisor.retryNow;
        yield* Deferred.await(thirdStarted);
        yield* Deferred.await(secondStopped);
        yield* Deferred.await(thirdReady);
        expect(yield* Ref.get(harness.prepareCount)).toBe(3);
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
          lastFailure: null,
        });
        expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);

        yield* Deferred.succeed(reply, undefined);
        yield* Deferred.await(thirdStopped);
        expect(yield* SubscriptionRef.get(supervisor.session)).toBe(original);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: "connected",
          generation: 1,
          lastFailure: null,
        });
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps the live session when a frame arrives after a restarted replacement", () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const secondStarted = yield* Deferred.make<void>();
      const secondStopped = yield* Deferred.make<void>();
      const thirdStarted = yield* Deferred.make<void>();
      const thirdStopped = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        prepare: (attempt) => {
          if (attempt === 1) return Effect.succeed(PREPARED_CONNECTION);
          if (attempt === 2)
            return Deferred.succeed(secondStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(Deferred.succeed(secondStopped, undefined)),
            );
          return Deferred.succeed(thirdStarted, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Deferred.succeed(thirdStopped, undefined)),
          );
        },
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        inboundFrames: Ref.get(frames),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("500 millis");
      yield* Deferred.await(secondStarted);
      yield* supervisor.retryNow;
      yield* Deferred.await(thirdStarted);
      yield* Deferred.await(secondStopped);
      expect(yield* Ref.get(harness.prepareCount)).toBe(3);

      yield* Ref.update(frames, (count) => count + 1);
      yield* TestClock.adjust("100 millis");
      yield* Deferred.await(thirdStopped);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
        lastFailure: null,
      });
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("stretches the foreground probe budget on a slow route", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        retransmissionTimeoutMillis: Effect.succeed(4_000),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("7999 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reports a lost session to its replacement when the server accepts reports", () =>
    Effect.gen(function* () {
      const reports: Array<ClientConnectionLossReport> = [];
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(LOSS_REPORTING_CONFIG),
        client: () => reportRecordingClient(reports),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* TestClock.adjust("5 seconds");
      yield* harness.closeLatestSession();
      yield* TestClock.adjust("1 second");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      yield* Effect.yieldNow;

      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        reason: "transport",
        detail: "Session closed.",
        recovery: "reconnected",
        network: "online",
        connectedMs: 5_000,
      });
      expect(reports[0]?.probe).toBeUndefined();
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("sends no loss report to a server that does not advertise them", () =>
    Effect.gen(function* () {
      const reports: Array<ClientConnectionLossReport> = [];
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(PROBE_CAPABLE_CONFIG),
        client: () => reportRecordingClient(reports),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.closeLatestSession();
      yield* TestClock.adjust("1 second");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      yield* Effect.yieldNow;

      expect(reports).toHaveLength(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    { trigger: "application-active-long", timeoutMs: 1_500 },
    { trigger: "application-active-probe", timeoutMs: 3_000 },
  ] as const)(
    "reports the probe that drove a replacement and not a later ordinary close ($trigger)",
    ({ trigger, timeoutMs }) =>
      Effect.gen(function* () {
        const reports: Array<ClientConnectionLossReport> = [];
        const harness = yield* makeHarness({
          ready: (attempt) => (attempt === 2 ? Effect.sleep("300 millis") : Effect.void),
          initialConfig: () => Effect.succeed(LOSS_REPORTING_CONFIG),
          client: () => reportRecordingClient(reports),
          probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
        });
        const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === "connected");
        yield* harness.wake(trigger);
        yield* TestClock.adjust("500 millis");
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
        yield* TestClock.adjust("300 millis");
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === "connected" && state.generation === 2,
        );
        yield* Effect.yieldNow;

        expect(reports).toHaveLength(1);
        expect(reports[0]).toMatchObject({
          recovery: "replaced",
          probe: {
            trigger,
            timeoutMs,
            elapsedMs: 800,
            replacement: "ready",
          },
        });

        yield* harness.closeLatestSession();
        yield* TestClock.adjust("1 second");
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === "connected" && state.generation === 3,
        );
        yield* Effect.yieldNow;
        expect(reports).toHaveLength(2);
        expect(reports[1]?.probe).toBeUndefined();
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reports a failed replacement when an unanswered probe expires", () =>
    Effect.gen(function* () {
      const reports: Array<ClientConnectionLossReport> = [];
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        initialConfig: () => Effect.succeed(LOSS_REPORTING_CONFIG),
        client: () => reportRecordingClient(reports),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("3 seconds");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.prepareCount)).toBe(3);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        recovery: "reconnected",
        probe: {
          trigger: "application-active",
          timeoutMs: 3_000,
          elapsedMs: 3_000,
          replacement: "failed",
        },
      });

      yield* harness.closeLatestSession();
      yield* TestClock.adjust("1 second");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 3,
      );
      yield* Effect.yieldNow;
      expect(reports).toHaveLength(2);
      expect(reports[1]?.probe).toBeUndefined();
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reports an effective probe deadline shortened by a later wake", () =>
    Effect.gen(function* () {
      const reports: Array<ClientConnectionLossReport> = [];
      const harness = yield* makeHarness({
        prepare: failingReplacement,
        initialConfig: () => Effect.succeed(LOSS_REPORTING_CONFIG),
        client: () => reportRecordingClient(reports),
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("500 millis");
      yield* harness.wake("application-active-long");
      yield* TestClock.adjust("1499 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      yield* Effect.yieldNow;

      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        recovery: "reconnected",
        probe: {
          trigger: "application-active",
          timeoutMs: 2_000,
          elapsedMs: 2_000,
          replacement: "failed",
        },
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("does not leak a successful probe into a later ordinary close", () =>
    Effect.gen(function* () {
      const reports: Array<ClientConnectionLossReport> = [];
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(LOSS_REPORTING_CONFIG),
        client: () => reportRecordingClient(reports),
        probe: () => Effect.sleep("100 millis"),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active-probe");
      yield* TestClock.adjust("200 millis");
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);

      yield* harness.closeLatestSession();
      yield* TestClock.adjust("1 second");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      yield* Effect.yieldNow;

      expect(reports).toHaveLength(1);
      expect(reports[0]?.probe).toBeUndefined();
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("honors an explicit disconnect while a foreground probe is stalled", () =>
    Effect.gen(function* () {
      const probeStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: () => Deferred.succeed(probeStarted, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* Deferred.await(probeStarted);
      yield* supervisor.disconnect;
      yield* awaitState(supervisor.state, (state) => state.phase === "available");

      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }),
  );

  it.effect("does not churn a healthy session when credentials change", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("credentials-changed");
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("connected");
    }),
  );

  it.effect("does not lose an explicit disconnect among concurrent wakeup signals", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* Effect.all(
        [
          supervisor.disconnect,
          harness.wake("credentials-changed"),
          harness.wake("application-active"),
          harness.wake("credentials-changed"),
        ],
        { concurrency: "unbounded" },
      );
      yield* awaitState(supervisor.state, (state) => state.phase === "available");

      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
    }),
  );

  it.effect("reconnects to the primary environment after six failures while still offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        networkStatus: "offline",
        prepare: (attempt) =>
          attempt <= 6 ? Effect.fail(transient("offline")) : Effect.succeed(PREPARED_CONNECTION),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      for (let attempt = 1; attempt <= 6; attempt++) {
        const waiting = yield* awaitState(
          supervisor.state,
          (state) => state.phase === "backoff" && state.attempt === attempt,
        );
        const delay = waiting.retryAt! - (yield* Clock.currentTimeMillis);
        yield* TestClock.adjust(delay);
      }

      const connected = yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      expect(connected.network).toBe("offline");
      expect(yield* Ref.get(harness.prepareCount)).toBe(7);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("probes a stale foreground socket instead of dropping it", () =>
    Effect.gen(function* () {
      const openedAt = yield* Clock.currentTimeMillis;
      const probes = yield* Ref.make(0);
      const harness = yield* makeHarness({
        lastInboundFrameAt: Effect.succeed(openedAt),
        probe: () =>
          Ref.update(probes, (count) => count + 1).pipe(Effect.andThen(Effect.sleep("500 millis"))),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* TestClock.adjust("16 seconds");
      expect(yield* Ref.get(probes)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: "connected",
        generation: 1,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reconnects when the fresh liveness probe fails", () =>
    Effect.gen(function* () {
      const openedAt = yield* Clock.currentTimeMillis;
      const harness = yield* makeHarness({
        lastInboundFrameAt: Effect.succeed(openedAt),
        probe: (attempt) =>
          attempt === 1 ? Effect.fail(transient("Liveness probe failed.")) : Effect.void,
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* TestClock.adjust("16 seconds");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("replaces a session that misses the short foreground probe within 3 seconds", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (attempt) => (attempt === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(TARGET_ENTRY, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === "connected");
      yield* harness.wake("application-active");
      yield* TestClock.adjust("2999 millis");
      expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);

      yield* TestClock.adjust("1 millis");
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === "connected" && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );
});
