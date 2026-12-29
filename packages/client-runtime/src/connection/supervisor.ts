import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";
import { type ClientConnectionLossReport, WS_METHODS } from "@t3tools/contracts";

import type { ConnectionCatalogEntry } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  type ConnectionAttemptError,
  type ConnectionAttemptStage,
  type ConnectionTarget,
  ConnectionTransientError,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import * as RpcSession from "../rpc/session.ts";
import { PING_TIMEOUT } from "../rpc/protocol.ts";
import { probeTimeoutMillis } from "../rpc/roundTrip.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";

import * as ConnectionWakeups from "./wakeups.ts";

const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 15_000;
const SESSION_LOSS_RETRY_DELAY_MS = 250;
// A cold server with a large database can take longer than 15 seconds to
// answer, and that is not a reason to drop a working connection.
const CONNECTION_ESTABLISHMENT_TIMEOUT = "15 seconds";
const establishmentTimeout = Duration.fromInputUnsafe(CONNECTION_ESTABLISHMENT_TIMEOUT);
const establishmentTimeoutNanos = Duration.toNanosUnsafe(establishmentTimeout);
const synchronizationTimeout = Duration.fromInputUnsafe("75 seconds");
const QUICK_CONNECTION_PROBE_TIMEOUT = "3 seconds";
const SHORT_RESUME_PROBE_TIMEOUT = "3 seconds";
const LONG_RESUME_PROBE_TIMEOUT = "1500 millis";
const LIVENESS_CHECK_EVERY = "1 second";
const UNANSWERED_REQUEST_CHECK_NANOS = Duration.toNanosUnsafe("1 second");
const FRAME_CHECK_EVERY = "100 millis";
// A probe still unanswered this long checks the host with a fresh request. If
// the host answers while the socket stays silent, the socket is dead.
const SILENT_SOCKET_CHECK_AFTER = "500 millis";
// A socket that died while the app was suspended gives no close event, and
// waiting for its probe to time out costs seconds. A mobile resume whose probe
// is still unanswered when the host check starts connects a replacement beside
// the socket, and whichever answers first wins. A healthy socket answers sooner.
const RESUME_REPLACEMENT_AFTER = SILENT_SOCKET_CHECK_AFTER;
const SILENT_SOCKET_RECHECK_EVERY = "1 second";

const BACKOFF_RESET_AFTER_MS = 30_000;
const MAX_PENDING_LOSS_REPORTS = 8;

type ReplacementCause = "replacement-ready" | "probe-timeout";
type ConnectionLossProbe = NonNullable<ClientConnectionLossReport["probe"]>;

interface ObservedProbe {
  readonly trigger: ConnectionLossProbe["trigger"];
  timeoutMs: number;
  readonly startedAtNanos: bigint;
  replacement: ConnectionLossProbe["replacement"];
}

interface ProbeObservation {
  current: ObservedProbe | undefined;
}

interface LivenessGate {
  probedKey: string | undefined;
}

interface SupervisorIntent {
  readonly desired: boolean;
  readonly network: NetworkStatus;
}

type SupervisorSignal =
  | { readonly _tag: "ConnectRequested" }
  | { readonly _tag: "DisconnectRequested" }
  | { readonly _tag: "RetryRequested" }
  | { readonly _tag: "NetworkChanged"; readonly network: NetworkStatus }
  | { readonly _tag: "Wakeup"; readonly reason: ConnectionWakeups.ConnectionWakeup };

type ConnectedLeaseSignal =
  | SupervisorSignal
  | { readonly _tag: "RequestUnanswered" }
  | { readonly _tag: "LivenessCheck"; readonly key: string };

interface PendingRetryTrace {
  readonly previousAttempt: Tracer.Span;
  readonly failureCount: number;
  readonly delayMs: number;
  readonly reason: ConnectionAttemptError["reason"];
}

interface TracedAttemptFailure {
  readonly error: ConnectionAttemptError;
  readonly attemptSpan: Option.Option<Tracer.Span>;
}

type AttemptOutcome =
  | {
      readonly _tag: "Interrupted";
      readonly established: boolean;
      readonly stable: boolean;
      readonly resetRetry: boolean;
      readonly lossReport?: ClientConnectionLossReport;
    }
  | {
      readonly _tag: "Failure";
      readonly established: boolean;
      readonly stable: boolean;
      readonly failure: TracedAttemptFailure;
      readonly lossReport?: ClientConnectionLossReport;
    };

interface EstablishedLease {
  readonly attemptSpan: Option.Option<Tracer.Span>;
  readonly lease: ConnectionDriver.EnvironmentConnectionLease;
}

interface ReplacementProgress {
  stage: ConnectionAttemptStage;
  synchronizedRoutes: number;
  adopted?: {
    readonly attempt: number;
    readonly generation: number;
    readonly lastFailure: ConnectionAttemptError | null;
  };
}

// A session connecting or connected beside the live one. Whoever takes the
// fiber closes the scope.
type ReplacementFiber = Fiber.Fiber<
  EstablishedLease & { readonly scope: Scope.Closeable },
  TracedAttemptFailure
>;

interface Replacement {
  readonly fiber: ReplacementFiber;
  readonly startedAtNanos: bigint;
  readonly inboundFrames: number;
  readonly progress: ReplacementProgress;
}

type EstablishmentEvent =
  | {
      readonly _tag: "Completed";
      readonly exit: Exit.Exit<EstablishedLease, TracedAttemptFailure>;
    }
  | { readonly _tag: "Interrupted"; readonly resetRetry: boolean }
  | { readonly _tag: "TimedOut" };

function exitUnlessInterrupted<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<Exit.Exit<A, E>, never, R> {
  return Effect.matchCauseEffect(effect, {
    onFailure: (cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(Exit.failCause(cause)),
    onSuccess: (value) => Effect.succeed(Exit.succeed(value)),
  });
}

export interface EnvironmentSupervisorOptions {
  readonly initiallyDesired?: boolean;
}

function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

const reportConnectionLosses = (
  session: RpcSession.RpcSession,
  reports: ReadonlyArray<ClientConnectionLossReport>,
) =>
  session.initialConfig.pipe(
    Effect.flatMap((config) =>
      config.environment.capabilities.connectionLossReports === true
        ? Effect.forEach(
            reports,
            (report) => session.client[WS_METHODS.serverReportConnectionLoss](report),
            { discard: true },
          )
        : Effect.void,
    ),
    Effect.ignore,
  );

function annotateTarget(target: ConnectionTarget) {
  return Effect.annotateCurrentSpan({
    "environment.id": target.environmentId,
    "environment.label": target.label,
    "environment.target.kind": target._tag,
  });
}

function availableState(intent: SupervisorIntent, generation: number): SupervisorConnectionState {
  return {
    desired: false,
    network: intent.network,
    phase: "available",
    stage: null,
    attempt: 0,
    generation,
    lastFailure: null,
    retryAt: null,
  };
}

function connectingState(
  intent: SupervisorIntent,
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
  stage: SupervisorConnectionState["stage"] = "preparing",
): SupervisorConnectionState {
  return {
    desired: true,
    network: intent.network,
    phase: "connecting",
    stage,
    attempt,
    generation,
    lastFailure,
    retryAt: null,
  };
}

function failureFromExit<A>(
  target: ConnectionTarget,
  exit: Exit.Exit<A, TracedAttemptFailure>,
  established: boolean,
  stable: boolean,
): AttemptOutcome {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
    return { _tag: "Interrupted", established, stable, resetRetry: false };
  }
  const typedFailure = exit.cause.reasons.find(Cause.isFailReason);
  if (typedFailure) {
    return {
      _tag: "Failure",
      established,
      stable,
      failure: typedFailure.error,
    };
  }
  return {
    _tag: "Failure",
    established,
    stable,
    failure: {
      error: new ConnectionTransientError({
        reason: "transport",
        detail: `${target.label} connection failed unexpectedly.`,
      }),
      attemptSpan: Option.none(),
    },
  };
}

export class EnvironmentSupervisor extends Context.Service<
  EnvironmentSupervisor,
  {
    readonly target: ConnectionTarget;
    readonly state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>;
    readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
    readonly connect: Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly retryNow: Effect.Effect<void>;
    /**
     * Resolves once the supervisor is torn down (environment replaced or removed). `state` keeps
     * its last phase then, since publishing one would show the environment as switched off.
     */
    readonly closed?: Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/connection/supervisor/EnvironmentSupervisor") {}

export const make = Effect.fn("EnvironmentSupervisor.make")(function* (
  entry: ConnectionCatalogEntry,
  options?: EnvironmentSupervisorOptions,
): Effect.fn.Return<
  EnvironmentSupervisor["Service"],
  never,
  | Connectivity.Connectivity
  | ConnectionDriver.ConnectionDriver
  | Scope.Scope
  | ConnectionWakeups.ConnectionWakeups
> {
  const target = entry.target;
  const setupTimeoutDetail = `${target.label} did not respond during connection setup.`;
  const healthCheckTimeoutDetail = `${target.label} did not respond to a connection health check.`;
  const pendingLossReports: Array<ClientConnectionLossReport> = [];
  yield* annotateTarget(target);

  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const initialIntent: SupervisorIntent = {
    desired: options?.initiallyDesired ?? false,
    network: yield* connectivity.status,
  };
  const intent = yield* Ref.make(initialIntent);
  const signals = yield* Queue.unbounded<SupervisorSignal>();
  const resetRetryState = yield* Ref.make(false);
  const probeUnanswered = yield* Ref.make(false);
  const closed = yield* Deferred.make<void>();
  let nextNetworkSetupRestartAt = 0n;
  const noteNetworkSetupChange = Clock.monotonicTimeNanos.pipe(
    Effect.map((now) => {
      if (now < nextNetworkSetupRestartAt) return false;
      nextNetworkSetupRestartAt = now + 500_000_000n;
      return true;
    }),
  );
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(
    !initialIntent.desired
      ? availableState(initialIntent, 0)
      : connectingState(initialIntent, 0, 1, null),
  );
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const clearLease = Effect.all(
    [SubscriptionRef.set(session, Option.none()), SubscriptionRef.set(prepared, Option.none())],
    { discard: true },
  );

  const setState = Effect.fn("EnvironmentSupervisor.setState")(function* (
    next: SupervisorConnectionState,
  ) {
    yield* SubscriptionRef.set(state, next);
  });

  const signal = Effect.fn("EnvironmentSupervisor.signal")(function* (next: SupervisorSignal) {
    yield* Queue.offer(signals, next);
  });

  const reportProgress = Effect.fn("EnvironmentSupervisor.reportProgress")(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ConnectionDriver.ConnectionDriverProgress,
  ) {
    if ("prepared" in progress) {
      yield* SubscriptionRef.set(prepared, Option.some(progress.prepared));
    }
    yield* setState(
      connectingState(yield* Ref.get(intent), generation, attempt, lastFailure, progress.stage),
    );
  });

  const establishConnection = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ReplacementProgress,
  ) {
    return yield* driver.connect(entry, (next) => {
      progress.stage = next.stage;
      if (next.stage === "synchronizing") progress.synchronizedRoutes += 1;
      return reportProgress(attempt, generation, lastFailure, next);
    });
  });

  // Low-cardinality dimensions for time-to-connected dashboards; the error
  // detail stays in the span status, never in an attribute.
  const annotateAttemptOutcome = Effect.fnUntraced(function* (
    exit: Exit.Exit<ConnectionDriver.EnvironmentConnectionLease, ConnectionAttemptError>,
  ) {
    if (Exit.isSuccess(exit)) {
      return yield* Effect.annotateCurrentSpan({
        "connection.outcome": "connected",
        "connection.route": "loopback",
      });
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      return yield* Effect.annotateCurrentSpan("connection.outcome", "interrupted");
    }
    const failure = exit.cause.reasons.find(Cause.isFailReason)?.error;
    yield* Effect.annotateCurrentSpan({
      "connection.outcome": "failed",
      "connection.failure.tag": failure?._tag ?? "defect",
      "connection.failure.reason": failure?.reason ?? "defect",
    });
  });

  const traceLocalEstablishment = (
    effect: Effect.Effect<
      ConnectionDriver.EnvironmentConnectionLease,
      ConnectionAttemptError,
      Scope.Scope
    >,
    attempt: number,
    generation: number,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ) => {
    // The span must end with the ConnectionAttemptError itself: the exporter
    // can only describe an Error-like failure, and a TracedAttemptFailure
    // wrapper reached it as "[object Object]". The wrapper is added outside.
    let attemptSpan = Option.none<Tracer.Span>();
    const traced = Effect.gen(function* () {
      attemptSpan = Option.some(yield* Effect.currentSpan.pipe(Effect.orDie));
      yield* annotateTarget(target);
      yield* Effect.annotateCurrentSpan({
        "connection.attempt": attempt,
        "connection.generation": generation,
        "connection.retry.failure_count": Option.match(pendingRetry, {
          onNone: () => 0,
          onSome: (retry) => retry.failureCount,
        }),
      });
      return yield* effect.pipe(Effect.onExit(annotateAttemptOutcome));
    }).pipe(Effect.withSpan("local.connection.attempt", { root: true }));

    return Option.match(pendingRetry, {
      onNone: () => traced,
      onSome: (retry) =>
        traced.pipe(
          Effect.linkSpans(retry.previousAttempt, {
            "connection.retry.delay_ms": retry.delayMs,
            "connection.retry.reason": retry.reason,
          }),
        ),
    }).pipe(
      Effect.map((lease) => ({ attemptSpan, lease })),
      Effect.mapError((error): TracedAttemptFailure => ({ error, attemptSpan })),
    );
  };

  const establishTracedConnection = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
    progress: ReplacementProgress,
  ) {
    return yield* traceLocalEstablishment(
      establishConnection(attempt, generation, lastFailure, progress),
      attempt,
      generation,
      pendingRetry,
    );
  });

  const supervisorScope = yield* Scope.Scope;
  // Set while a resume probe is unanswered. The next attempt adopts it unless
  // the live socket answers first or the loop parks.
  let replacement: Replacement | undefined;
  // The replacement connected before the live socket answered, so the session
  // on screen stays until the next attempt publishes its successor.
  let replacementReady = false;
  let replacementToken = 0;
  const connectReplacement = Effect.fnUntraced(function* (
    generation: number,
    progress: ReplacementProgress,
  ) {
    const scope = yield* Scope.make();
    // Progress is not published, so the live session stays the one on screen.
    const dial = driver.connect(entry, (next) => {
      progress.stage = next.stage;
      if (next.stage === "synchronizing") progress.synchronizedRoutes += 1;
      const adopted = progress.adopted;
      return adopted === undefined
        ? Effect.void
        : reportProgress(adopted.attempt, adopted.generation, adopted.lastFailure, next);
    });
    return yield* traceLocalEstablishment(dial, 1, generation + 1, Option.none()).pipe(
      Scope.provide(scope),
      Effect.map((established) => ({ ...established, scope })),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
  });
  // Uninterruptible: an interrupt between taking the fiber and closing its
  // scope would leave a connected session that nothing owns.
  const closeReplacement = (running: Replacement) =>
    Fiber.interrupt(running.fiber).pipe(
      Effect.andThen(Fiber.await(running.fiber)),
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit) ? Scope.close(exit.value.scope, Exit.void) : Effect.void,
      ),
      Effect.uninterruptible,
    );
  // Closing a socket mid-handshake can take a second. Once the live socket answers,
  // let its attempt own that cleanup without holding up the resume probe.
  const cancelLosingReplacement = Effect.gen(function* () {
    const losing = replacement;
    if (losing === undefined) return;
    replacement = undefined;
    replacementToken += 1;
    yield* closeReplacement(losing).pipe(
      Effect.forkScoped({ startImmediately: true, uninterruptible: true }),
    );
  }).pipe(Effect.uninterruptible);
  const keepOrClearLease = Effect.suspend(() => (replacementReady ? Effect.void : clearLease));
  const dropReplacement = Effect.suspend(() => {
    const running = replacement;
    // A lease kept for a handover that will not happen is cleared with it.
    const kept = replacementReady;
    replacement = undefined;
    replacementReady = false;
    replacementToken += 1;
    return (running === undefined ? Effect.void : closeReplacement(running)).pipe(
      Effect.andThen(kept ? clearLease : Effect.void),
    );
  }).pipe(Effect.uninterruptible);

  let wokeDuringSetup = false;
  const waitForEstablishmentInterrupt = Effect.fnUntraced(function* (
    progress: ReplacementProgress,
  ) {
    for (;;) {
      const next = yield* Queue.take(signals);
      switch (next._tag) {
        case "DisconnectRequested":
        case "RetryRequested":
          return false;
        case "NetworkChanged":
          if (
            next.network === "online" &&
            progress.stage !== "synchronizing" &&
            (yield* noteNetworkSetupChange)
          ) {
            return true;
          }
          break;
        case "ConnectRequested":
          break;
        case "Wakeup":
          // An attempt that ran into a long suspension is likely stuck.
          if (
            next.reason === "application-active-long" ||
            (next.reason === "network-changed" &&
              progress.stage !== "synchronizing" &&
              (yield* noteNetworkSetupChange))
          ) {
            return true;
          }
          // Let a slow setup finish. If it fails on the old path, remember the wake it consumed.
          if (ConnectionWakeups.resetsRetryBackoff(next.reason)) {
            wokeDuringSetup = true;
          }
          break;
      }
    }
  });

  const connectedLeaseEnd = (next: ConnectedLeaseSignal) =>
    Effect.succeed(next._tag === "DisconnectRequested" ? ("end" as const) : undefined);

  const adaptiveTimeout = Effect.fnUntraced(function* (
    lease: ConnectionDriver.EnvironmentConnectionLease,
    timeout: Duration.Input,
  ) {
    const rto =
      lease.session.retransmissionTimeoutMillis === undefined
        ? undefined
        : yield* lease.session.retransmissionTimeoutMillis;
    const timeoutMs = Math.max(0, Math.round(probeTimeoutMillis(Duration.toMillis(timeout), rto)));
    return { timeoutMs, timeoutNanos: BigInt(timeoutMs) * 1_000_000n };
  });

  const isLongResume = (signal: ConnectedLeaseSignal) =>
    signal._tag === "Wakeup" && signal.reason === "application-active-long";

  const isMobileResume = (signal: ConnectedLeaseSignal) =>
    signal._tag === "Wakeup" &&
    (signal.reason === "application-active-probe" || signal.reason === "application-active-long");

  const probeTimeoutFor = (next: ConnectedLeaseSignal): Duration.Input | undefined => {
    switch (next._tag) {
      case "RequestUnanswered":
      case "RetryRequested":
      case "LivenessCheck":
        return QUICK_CONNECTION_PROBE_TIMEOUT;
      case "NetworkChanged":
        return QUICK_CONNECTION_PROBE_TIMEOUT;
      case "Wakeup":
        if (next.reason === "application-active") {
          return SHORT_RESUME_PROBE_TIMEOUT;
        }
        // After a long suspension the data on screen is stale, so a slow
        // answer reconnects as quickly as a missing one, even on a remote
        // route where a reconnect takes longer than the wait it replaces.
        if (next.reason === "application-active-long") {
          return LONG_RESUME_PROBE_TIMEOUT;
        }
        if (next.reason !== "application-active-probe" && next.reason !== "network-changed") {
          return undefined;
        }
        return QUICK_CONNECTION_PROBE_TIMEOUT;
      case "ConnectRequested":
      case "DisconnectRequested":
        return undefined;
    }
  };

  const probeTriggerFor = (
    next: ConnectedLeaseSignal,
  ): ConnectionLossProbe["trigger"] | undefined => {
    switch (next._tag) {
      case "RequestUnanswered":
        return "request-unanswered";
      case "RetryRequested":
        return "retry";
      case "NetworkChanged":
        return "network-changed";
      case "LivenessCheck":
        return "liveness";
      case "Wakeup":
        return next.reason === "credentials-changed" ? undefined : next.reason;
      case "ConnectRequested":
      case "DisconnectRequested":
        return undefined;
    }
  };

  // Ends "silent" when the host answers a fresh request while the socket
  // delivers nothing, as when iOS kills a suspended socket without a close
  // event, and "alive" once the socket delivers a frame. A slow or
  // unreachable host never ends it.
  const awaitSilentSocket = Effect.fn("EnvironmentSupervisor.awaitSilentSocket")(function* (
    lease: ConnectionDriver.EnvironmentConnectionLease,
  ) {
    yield* Effect.sleep(SILENT_SOCKET_CHECK_AFTER);
    const configLoaded = yield* lease.session.initialConfig.pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (!configLoaded) return yield* Effect.never;
    // Frames that queued while the app was suspended have drained by now, so
    // a later frame shows the path still works.
    const framesBefore = yield* lease.session.inboundFrames;
    const socketSilent = lease.session.inboundFrames.pipe(
      Effect.map((frames) => frames === framesBefore),
    );
    const frameArrives = Effect.sleep(FRAME_CHECK_EVERY).pipe(
      Effect.andThen(socketSilent),
      Effect.repeat({ while: (silent) => silent }),
      Effect.as({ status: "alive" as const }),
    );
    const hostAnswers = Effect.gen(function* () {
      while ((yield* driver.checkHost(lease.prepared)) !== "answered")
        yield* Effect.sleep(SILENT_SOCKET_RECHECK_EVERY);
      return (yield* socketSilent)
        ? ({ status: "silent" as const, frames: framesBefore } as const)
        : ({ status: "alive" as const } as const);
    });
    return yield* Effect.race(hostAnswers, frameArrives);
  });

  const awaitSocketAlive = Effect.fnUntraced(function* (
    lease: ConnectionDriver.EnvironmentConnectionLease,
    framesBefore: number,
  ) {
    for (;;) {
      yield* Effect.sleep(FRAME_CHECK_EVERY);
      if ((yield* lease.session.inboundFrames) !== framesBefore) {
        return { status: "alive" as const };
      }
    }
  });

  // Returning to the app, an explicit retry, and the network reporting offline
  // all probe the live session instead of replacing it, so a healthy socket is
  // not torn down (the offline report is often wrong, for example for a
  // loopback server).
  const monitorConnectedLease = Effect.fnUntraced(function* (
    lease: ConnectionDriver.EnvironmentConnectionLease,
    generation: number,
    observation: ProbeObservation,
    livenessGate: LivenessGate,
    livenessCheck: Effect.Effect<{ readonly _tag: "LivenessCheck"; readonly key: string }>,
  ) {
    // A probe answers an explicit retry here, so the retry must not also reset
    // the backoff of a later, unrelated failure.
    const takeSignal = Queue.take(signals).pipe(
      Effect.tap((next) =>
        next._tag === "RetryRequested" ? Ref.set(resetRetryState, false) : Effect.void,
      ),
    );
    // Skip idle ticks. Keep the same sampling times so a request must still
    // span two checks without an inbound frame before we probe.
    const requestUnanswered = Effect.gen(function* () {
      let awaitingAtFrames: number | undefined;
      for (;;) {
        let delay = UNANSWERED_REQUEST_CHECK_NANOS;
        if (awaitingAtFrames === undefined && lease.session.awaitRequest !== undefined) {
          const parkedAt = yield* Clock.monotonicTimeNanos;
          yield* lease.session.awaitRequest;
          delay -= ((yield* Clock.monotonicTimeNanos) - parkedAt) % UNANSWERED_REQUEST_CHECK_NANOS;
        }
        yield* Effect.sleep(Duration.nanos(delay));
        const frames = yield* lease.session.inboundFrames;
        if (awaitingAtFrames === frames) return { _tag: "RequestUnanswered" } as const;
        awaitingAtFrames = (yield* lease.session.awaitingReply) ? frames : undefined;
      }
    });
    type SocketCheck =
      | { readonly status: "alive" }
      | { readonly status: "silent"; readonly frames: number };
    for (;;) {
      const next: ConnectedLeaseSignal = yield* Effect.raceAllFirst([
        takeSignal,
        requestUnanswered,
        livenessCheck,
      ]);
      if (next._tag === "LivenessCheck") livenessGate.probedKey = next.key;
      const end = yield* connectedLeaseEnd(next);
      if (end !== undefined) {
        return false;
      }
      const probeTimeout = probeTimeoutFor(next);
      const probeTrigger = probeTriggerFor(next);
      if (probeTimeout === undefined || probeTrigger === undefined) {
        continue;
      }
      yield* Ref.set(probeUnanswered, true);
      // Scoped to the attempt: a monitor that ends the attempt need not wait for
      // the probe to acknowledge its interrupt, because the attempt's scope interrupts it.
      const probe = yield* Effect.forkScoped(lease.session.probe);
      let socketWatcher: Fiber.Fiber<SocketCheck> | undefined;
      // A signal during a running check, such as a network change that kills
      // the socket, needs a fresh check only if the running one sees a frame.
      let recheck = false;
      let longResume = isLongResume(next);
      let probeTimedOut = false;
      let deadline = 0n;
      const startSilentSocketCheck = Effect.gen(function* () {
        socketWatcher = yield* Effect.forkChild(awaitSilentSocket(lease));
        recheck = false;
      });
      // A short return to the app allows a busy host 3 seconds.
      // A busy host can answer a fresh request before a queued probe.
      const armSilentSocketCheck = Effect.fnUntraced(function* (signal: ConnectedLeaseSignal) {
        if (signal._tag === "Wakeup" && signal.reason === "application-active") return;
        if (socketWatcher !== undefined) {
          recheck = true;
          return;
        }
        yield* startSilentSocketCheck;
      });
      yield* armSilentSocketCheck(next);
      let replacementDue: Fiber.Fiber<void> | undefined;
      const armReplacement = Effect.fnUntraced(function* (signal: ConnectedLeaseSignal) {
        if (replacement !== undefined || replacementDue !== undefined) return;
        if (!isMobileResume(signal)) return;
        replacementDue = yield* Effect.forkChild(Effect.sleep(RESUME_REPLACEMENT_AFTER));
      });
      yield* armReplacement(next);
      const stopSocketWatcher = Effect.suspend(() => {
        const watcher = socketWatcher;
        socketWatcher = undefined;
        return watcher === undefined ? Effect.void : Fiber.interrupt(watcher);
      });
      const stopReplacementDue = Effect.suspend(() => {
        const due = replacementDue;
        replacementDue = undefined;
        return due === undefined ? Effect.void : Fiber.interrupt(due);
      });
      const startReplacement = Effect.gen(function* () {
        if (replacement !== undefined) return;
        const observed = observation.current;
        if (observed !== undefined) observed.replacement = "pending";
        const progress: ReplacementProgress = {
          stage: "preparing",
          synchronizedRoutes: 0,
        };
        const token = ++replacementToken;
        // Uninterruptible: an interrupt between forking the replacement and
        // recording it would leave a connected session that nothing owns.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const startedAtNanos = yield* Clock.monotonicTimeNanos;
            const inboundFrames = yield* lease.session.inboundFrames;
            const fiber = yield* connectReplacement(generation, progress).pipe(
              Effect.onExit((exit) =>
                Effect.sync(() => {
                  if (token !== replacementToken || observed === undefined) return;
                  if (Exit.isSuccess(exit)) {
                    observed.replacement = "ready";
                  } else if (!Cause.hasInterruptsOnly(exit.cause)) {
                    observed.replacement = "failed";
                  }
                }),
              ),
              Effect.forkIn(supervisorScope),
            );
            replacement = { fiber, startedAtNanos, inboundFrames, progress };
            if (probeTimedOut) deadline = startedAtNanos + establishmentTimeoutNanos;
          }),
        );
      });
      let nextReplacementRestartAt = 0n;
      const noteReplacementRestart = Clock.monotonicTimeNanos.pipe(
        Effect.map((now) => {
          if (now < nextReplacementRestartAt) return false;
          nextReplacementRestartAt = now + 500_000_000n;
          return true;
        }),
      );
      const probeStartedAt = yield* Clock.monotonicTimeNanos;
      let longResumeStartedAt = probeStartedAt;
      const initialTiming = yield* adaptiveTimeout(lease, probeTimeout);
      deadline = probeStartedAt + initialTiming.timeoutNanos;
      const observedProbe: ObservedProbe = {
        trigger: probeTrigger,
        timeoutMs: initialTiming.timeoutMs,
        startedAtNanos: probeStartedAt,
        replacement: "none",
      };
      observation.current = observedProbe;
      const probeLoop = Effect.gen(function* () {
        for (;;) {
          const remaining = deadline - (yield* Clock.monotonicTimeNanos);
          const probeEvent = yield* Effect.raceAllFirst([
            Fiber.await(probe).pipe(
              Effect.map((exit) => ({ _tag: "ProbeCompleted" as const, exit })),
            ),
            takeSignal.pipe(Effect.map((signal) => ({ _tag: "Signal" as const, signal }))),
            Effect.sleep(Duration.nanos(remaining > 0n ? remaining : 0n)).pipe(
              Effect.as({ _tag: "TimedOut" as const }),
            ),
            (socketWatcher ? Fiber.join(socketWatcher) : Effect.never).pipe(
              Effect.map((check) =>
                check.status === "silent"
                  ? { _tag: "SocketSilent" as const, frames: check.frames }
                  : { _tag: "SocketAlive" as const },
              ),
            ),
            (replacementDue ? Fiber.join(replacementDue) : Effect.never).pipe(
              Effect.as({ _tag: "ReplacementDue" as const }),
            ),
            // A replacement that fails decides nothing until the probe has timed out.
            (replacement ? Fiber.await(replacement.fiber) : Effect.never).pipe(
              Effect.flatMap(
                (
                  exit,
                ): Effect.Effect<
                  { readonly _tag: "ReplacementReady" } | { readonly _tag: "ReplacementFailed" }
                > =>
                  Exit.isSuccess(exit)
                    ? Effect.succeed({ _tag: "ReplacementReady" as const })
                    : probeTimedOut && !Cause.hasInterruptsOnly(exit.cause)
                      ? Effect.succeed({ _tag: "ReplacementFailed" as const })
                      : Effect.never,
              ),
            ),
          ]);
          if (probeEvent._tag === "ReplacementDue") {
            replacementDue = undefined;
            yield* startReplacement;
            continue;
          }
          if (probeEvent._tag === "ReplacementReady") {
            replacementReady = true;
            return "replacement-ready" satisfies ReplacementCause;
          }
          if (probeEvent._tag === "ReplacementFailed") {
            return yield* new ConnectionTransientError({
              reason: "timeout",
              detail: healthCheckTimeoutDetail,
            });
          }
          if (probeEvent._tag === "SocketAlive") {
            socketWatcher = undefined;
            yield* stopReplacementDue;
            yield* cancelLosingReplacement;
            if (observation.current !== undefined && observation.current.replacement !== "failed") {
              observation.current.replacement = "none";
            }
            // A frame shows the socket still works, so its probe gets the usual resume time.
            if (longResume && !probeTimedOut) {
              const aliveTiming = yield* adaptiveTimeout(lease, QUICK_CONNECTION_PROBE_TIMEOUT);
              const aliveDeadline = longResumeStartedAt + aliveTiming.timeoutNanos;
              if (aliveDeadline > deadline) {
                deadline = aliveDeadline;
                observedProbe.timeoutMs = Math.max(
                  0,
                  Math.round(Number(deadline - probeStartedAt) / 1_000_000),
                );
              }
            }
            if (recheck) yield* startSilentSocketCheck;
            continue;
          }
          if (probeEvent._tag === "SocketSilent") {
            socketWatcher = undefined;
            yield* stopReplacementDue;
            yield* startReplacement;
            socketWatcher = yield* Effect.forkChild(awaitSocketAlive(lease, probeEvent.frames));
            continue;
          }
          if (probeEvent._tag === "TimedOut") {
            // A long suspension leaves the socket suspect even when the network
            // reports offline, so it is replaced like a silent one.
            if (!probeTimedOut) {
              probeTimedOut = true;
              yield* stopReplacementDue;
              if (replacement === undefined) {
                yield* startReplacement;
              } else {
                const exit = replacement.fiber.pollUnsafe();
                if (
                  exit !== undefined &&
                  Exit.isFailure(exit) &&
                  !Cause.hasInterruptsOnly(exit.cause)
                ) {
                  return yield* new ConnectionTransientError({
                    reason: "timeout",
                    detail: healthCheckTimeoutDetail,
                  });
                }
              }
              deadline =
                (replacement?.startedAtNanos ?? (yield* Clock.monotonicTimeNanos)) +
                establishmentTimeoutNanos;
              continue;
            }
            if (replacement !== undefined) return "probe-timeout" satisfies ReplacementCause;
            return yield* new ConnectionTransientError({
              reason: "timeout",
              detail: healthCheckTimeoutDetail,
            });
          }
          if (probeEvent._tag === "ProbeCompleted") {
            if (Exit.isSuccess(probeEvent.exit)) {
              yield* Ref.set(probeUnanswered, false);
              observation.current = undefined;
              yield* cancelLosingReplacement;
              return "continue" as const;
            }
            yield* probeEvent.exit;
            return "continue" as const;
          }
          const endDuringProbe = yield* connectedLeaseEnd(probeEvent.signal);
          if (endDuringProbe !== undefined) {
            // The lease ends on request, and a replacement would outlive its session.
            yield* dropReplacement;
            return false;
          }
          const signalTimeout = probeTimeoutFor(probeEvent.signal);
          if (signalTimeout !== undefined) {
            if (isLongResume(probeEvent.signal) && !longResume) {
              longResume = true;
              longResumeStartedAt = yield* Clock.monotonicTimeNanos;
            }
            yield* armSilentSocketCheck(probeEvent.signal);
            yield* armReplacement(probeEvent.signal);
            const restartSignal =
              probeEvent.signal._tag === "RetryRequested" ||
              (probeEvent.signal._tag === "NetworkChanged" &&
                probeEvent.signal.network === "online") ||
              (probeEvent.signal._tag === "Wakeup" &&
                probeEvent.signal.reason === "network-changed");
            if (restartSignal && replacement !== undefined) {
              const exit = replacement.fiber.pollUnsafe();
              if (
                (exit === undefined && replacement.progress.stage !== "synchronizing") ||
                (exit !== undefined && Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
              ) {
                const frames = yield* lease.session.inboundFrames;
                if (frames === replacement.inboundFrames && (yield* noteReplacementRestart)) {
                  yield* Effect.uninterruptible(
                    Effect.andThen(cancelLosingReplacement, startReplacement),
                  );
                }
              }
            }
            if (!probeTimedOut) {
              const signalNow = yield* Clock.monotonicTimeNanos;
              const signalTiming = yield* adaptiveTimeout(lease, signalTimeout);
              const signalDeadline = signalNow + signalTiming.timeoutNanos;
              if (signalDeadline < deadline) {
                deadline = signalDeadline;
                observedProbe.timeoutMs = Math.max(
                  0,
                  Math.round(Number(deadline - probeStartedAt) / 1_000_000),
                );
              }
            }
          }
        }
      });
      const probeResult = yield* probeLoop.pipe(
        Effect.ensuring(Effect.all([stopSocketWatcher, stopReplacementDue], { discard: true })),
      );
      if (probeResult === "continue") continue;
      return probeResult;
    }
  });

  const runAttempt = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ) {
    const pending = replacement;
    const seamless = replacementReady;
    if (pending !== undefined) {
      yield* Effect.addFinalizer(() => closeReplacement(pending));
      replacement = undefined;
      replacementReady = false;
      replacementToken += 1;
    }
    // One that already failed decides nothing, so this attempt connects afresh.
    const pendingExit = pending?.fiber.pollUnsafe();
    const adopting =
      pendingExit !== undefined &&
      Exit.isFailure(pendingExit) &&
      !Cause.hasInterruptsOnly(pendingExit.cause)
        ? undefined
        : pending;
    const progress: ReplacementProgress = adopting?.progress ?? {
      stage: "preparing",
      synchronizedRoutes: 0,
    };
    if (!seamless) {
      yield* SubscriptionRef.set(prepared, Option.none());
      if (adopting !== undefined) {
        progress.adopted = { attempt, generation, lastFailure };
        yield* setState(
          connectingState(yield* Ref.get(intent), generation, attempt, lastFailure, progress.stage),
        );
      }
    }
    const startedAt =
      adopting !== undefined ? adopting.startedAtNanos : yield* Clock.monotonicTimeNanos;
    const establishment = yield* Effect.raceAllFirst([
      exitUnlessInterrupted(
        adopting !== undefined
          ? Fiber.join(adopting.fiber)
          : establishTracedConnection(attempt, generation, lastFailure, pendingRetry, progress),
      ).pipe(
        Effect.map((exit): EstablishmentEvent => ({
          _tag: "Completed",
          exit,
        })),
      ),
      waitForEstablishmentInterrupt(progress).pipe(
        Effect.map((resetRetry): EstablishmentEvent => ({
          _tag: "Interrupted",
          resetRetry,
        })),
      ),
      // Each route may use the full setup time before the next is tried, and
      // each route that reaches synchronizing adds its own snapshot budget, so
      // a route that fails late does not eat the next route's time.
      Effect.gen(function* () {
        const routeCount = 1;
        const setup = Duration.toNanosUnsafe(Duration.times(establishmentTimeout, routeCount));
        while (true) {
          const synchronized = BigInt(progress.synchronizedRoutes);
          const deadline =
            startedAt + setup + synchronized * Duration.toNanosUnsafe(synchronizationTimeout);
          const remaining = deadline - (yield* Clock.monotonicTimeNanos);
          if (remaining <= 0n) {
            return { _tag: "TimedOut" } as const satisfies EstablishmentEvent;
          }
          yield* Effect.sleep(Duration.nanos(remaining));
        }
      }),
    ]);

    if (establishment._tag === "Interrupted") {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: establishment.resetRetry,
      } satisfies AttemptOutcome;
    }
    if (establishment._tag === "TimedOut") {
      return {
        _tag: "Failure",
        established: false,
        stable: false,
        failure: {
          error: new ConnectionTransientError({
            reason: "timeout",
            detail: setupTimeoutDetail,
          }),
          attemptSpan: Option.none(),
        },
      } satisfies AttemptOutcome;
    }
    if (Exit.isFailure(establishment.exit)) {
      const isUnexpectedDefect =
        !Cause.hasInterruptsOnly(establishment.exit.cause) &&
        !establishment.exit.cause.reasons.some(Cause.isFailReason);
      const outcome = failureFromExit(target, establishment.exit, false, false);
      if (isUnexpectedDefect) {
        const defect = establishment.exit.cause.reasons.find(Cause.isDieReason)?.defect;
        yield* Effect.logError("Connection attempt failed with an unexpected defect.").pipe(
          Effect.annotateLogs({
            "environment.id": target.environmentId,
            "environment.label": target.label,
            "cause.reason_count": establishment.exit.cause.reasons.length,
            ...safeErrorLogAttributes(defect),
          }),
        );
      }
      return outcome;
    }

    const active = establishment.exit.value;
    const currentIntent = yield* Ref.get(intent);
    if (!currentIntent.desired) {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: false,
      } satisfies AttemptOutcome;
    }

    const connectedAt = yield* Clock.currentTimeMillis;
    yield* SubscriptionRef.set(prepared, Option.some(active.lease.prepared));
    yield* SubscriptionRef.set(session, Option.some(active.lease.session));
    yield* setState({
      desired: true,
      network: currentIntent.network,
      phase: "connected",
      stage: null,
      attempt,
      generation,
      lastFailure: null,
      retryAt: null,
    });

    const readLastInboundFrameAt =
      active.lease.session.lastInboundFrameAt ?? Clock.currentTimeMillis;
    const readLivenessTimeout =
      active.lease.session.livenessTimeoutMillis ?? Effect.succeed(Duration.toMillis(PING_TIMEOUT));
    if (pendingLossReports.length > 0) {
      yield* reportConnectionLosses(active.lease.session, pendingLossReports.splice(0)).pipe(
        Effect.forkScoped,
      );
    }
    const observation: ProbeObservation = { current: undefined };
    const livenessGate: LivenessGate = { probedKey: undefined };
    const livenessCheck = Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(LIVENESS_CHECK_EVERY);
        const timeoutMs = yield* readLivenessTimeout;
        const lastInboundAt = yield* readLastInboundFrameAt;
        if ((yield* Clock.currentTimeMillis) - lastInboundAt <= timeoutMs) continue;
        const frames = yield* active.lease.session.inboundFrames;
        const key = `${lastInboundAt}:${frames}`;
        if (livenessGate.probedKey === key) continue;
        return { _tag: "LivenessCheck" as const, key };
      }
    });
    const connectedExit = yield* Effect.raceFirst(
      active.lease.session.closed.pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
      monitorConnectedLease(
        active.lease,
        generation,
        observation,
        livenessGate,
        livenessCheck,
      ).pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
    ).pipe(exitUnlessInterrupted);
    const connectedForMs = (yield* Clock.currentTimeMillis) - connectedAt;
    const describeLoss = Effect.fnUntraced(function* (
      reason: string,
      detail: string,
      recovery: ClientConnectionLossReport["recovery"],
    ) {
      const rto =
        active.lease.session.retransmissionTimeoutMillis === undefined
          ? undefined
          : yield* active.lease.session.retransmissionTimeoutMillis;
      const lastInboundAgeMs = (yield* Clock.currentTimeMillis) - (yield* readLastInboundFrameAt);
      const observedProbe = observation.current;
      let probe: ConnectionLossProbe | undefined;
      if (observedProbe !== undefined) {
        let replacementOutcome = observedProbe.replacement;
        if (replacementReady) {
          replacementOutcome = "ready";
        } else if (replacement !== undefined) {
          const exit = replacement.fiber.pollUnsafe();
          if (exit !== undefined) {
            replacementOutcome = Exit.isSuccess(exit)
              ? "ready"
              : Cause.hasInterruptsOnly(exit.cause)
                ? replacementOutcome
                : "failed";
          }
        } else if (replacementOutcome !== "failed") {
          replacementOutcome = "none";
        }
        const elapsedNanos = (yield* Clock.monotonicTimeNanos) - observedProbe.startedAtNanos;
        probe = {
          trigger: observedProbe.trigger,
          timeoutMs: Math.max(0, Math.round(observedProbe.timeoutMs)),
          elapsedMs: Math.max(0, Math.round(Number(elapsedNanos) / 1_000_000)),
          replacement: replacementOutcome,
        };
      }
      return {
        reason: reason.slice(0, 64),
        detail: detail.slice(0, 512),
        recovery,
        network: (yield* Ref.get(intent)).network,
        connectedMs: Math.max(0, Math.round(connectedForMs)),
        lastInboundAgeMs: Math.max(0, Math.round(lastInboundAgeMs)),
        ...(rto === undefined ? {} : { retransmissionTimeoutMs: Math.round(rto) }),
        ...(probe === undefined ? {} : { probe }),
        lostAt: yield* DateTime.now,
      } satisfies ClientConnectionLossReport;
    });
    if (Exit.isSuccess(connectedExit)) {
      const cause = connectedExit.value;
      return {
        _tag: "Interrupted",
        established: true,
        stable: connectedForMs >= BACKOFF_RESET_AFTER_MS,
        resetRetry: cause !== false,
        ...(cause === false
          ? {}
          : {
              lossReport: yield* describeLoss(
                cause,
                "",
                replacementReady ? "replaced" : "reconnected",
              ),
            }),
      } satisfies AttemptOutcome;
    }
    const outcome = failureFromExit(
      target,
      connectedExit,
      true,
      connectedForMs >= BACKOFF_RESET_AFTER_MS,
    );
    if (outcome._tag === "Failure") {
      yield* Effect.void.pipe(
        Effect.withSpan("EnvironmentSupervisor.connectionLost", {
          root: true,
          attributes: {
            "environment.id": target.environmentId,
            "environment.label": target.label,
            "environment.target.kind": target._tag,
            "connection.connected_ms": connectedForMs,
            "connection.failure.reason": outcome.failure.error.reason,
            "connection.failure.detail": outcome.failure.error.detail,
          },
        }),
      );
      return {
        ...outcome,
        lossReport: yield* describeLoss(
          outcome.failure.error.reason,
          outcome.failure.error.detail,
          "reconnected",
        ),
      } satisfies AttemptOutcome;
    }
    return outcome;
  }, Effect.ensuring(keepOrClearLease));

  const waitForRetrySignal = Effect.fnUntraced(function* (delayMs: number) {
    yield* dropReplacement;
    // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - the sleep is the retry delay (false), not a timeout around the signal loop
    return yield* Effect.raceFirst(
      Effect.sleep(delayMs).pipe(Effect.as(false)),
      Effect.gen(function* () {
        for (;;) {
          const next = yield* Queue.take(signals);
          switch (next._tag) {
            case "Wakeup":
              if (next.reason === "network-changed") yield* noteNetworkSetupChange;
              return ConnectionWakeups.resetsRetryBackoff(next.reason);
            case "ConnectRequested":
            case "DisconnectRequested":
            case "RetryRequested":
              return false;
            case "NetworkChanged":
              if (next.network === "online") yield* noteNetworkSetupChange;
              return next.network === "online";
          }
        }
      }),
    );
  });

  const waitForSignal = dropReplacement.pipe(
    Effect.andThen(Queue.take(signals)),
    Effect.tap((next) =>
      (next._tag === "NetworkChanged" && next.network === "online") ||
      (next._tag === "Wakeup" && next.reason === "network-changed")
        ? noteNetworkSetupChange
        : Effect.void,
    ),
    Effect.map(
      (next) =>
        (next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason)) ||
        (next._tag === "NetworkChanged" && next.network === "online") ||
        next._tag === "RetryRequested",
    ),
  );

  const run = Effect.fnUntraced(function* () {
    let failureCount = 0;
    let retryAfterWake = false;
    let generation = 0;
    let latestFailure: ConnectionAttemptError | null = null;
    let pendingRetry = Option.none<PendingRetryTrace>();
    const resetRetryLadder = () => {
      failureCount = 0;
      retryAfterWake = false;

      pendingRetry = Option.none();
    };

    for (;;) {
      if (yield* Ref.getAndSet(resetRetryState, false)) {
        resetRetryLadder();
        latestFailure = null;
      }
      const currentIntent = yield* Ref.get(intent);
      if (!currentIntent.desired) {
        resetRetryLadder();
        latestFailure = null;
        yield* clearLease;
        yield* setState(availableState(currentIntent, generation));
        yield* waitForSignal;
        continue;
      }

      const attempt = failureCount + 1;
      const nextGeneration = generation + 1;
      wokeDuringSetup = false;
      const outcome: AttemptOutcome = yield* Effect.scoped(
        runAttempt(attempt, nextGeneration, latestFailure, pendingRetry),
      );
      const failedProbe = yield* Ref.getAndSet(probeUnanswered, false);
      if (outcome.lossReport !== undefined) {
        pendingLossReports.push(outcome.lossReport);
        pendingLossReports.splice(0, pendingLossReports.length - MAX_PENDING_LOSS_REPORTS);
      }
      if (outcome.established) {
        generation = nextGeneration;
        // A session came up, so no earlier failure describes the connection.
        // Losing a live session is not a failed connection either, for example
        // a socket the OS killed while the app was suspended: its replacement
        // reports no failure until it fails itself.
        latestFailure = null;
        if (outcome.stable) {
          resetRetryLadder();
        }
      }
      if (outcome._tag === "Interrupted") {
        if (outcome.resetRetry) {
          resetRetryLadder();
        }
        continue;
      }

      const attemptSpan: Option.Option<Tracer.Span> = outcome.failure.attemptSpan;
      const error: ConnectionAttemptError = outcome.failure.error;
      if (!outcome.established) {
        latestFailure = error;
      }
      if (error._tag === "ConnectionBlockedError") {
        const blockedIntent = yield* Ref.get(intent);
        yield* setState({
          desired: blockedIntent.desired,
          network: blockedIntent.network,
          phase: "blocked",
          stage: null,
          attempt,
          generation,
          lastFailure: error,
          retryAt: null,
        });
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      if (failedProbe) {
        resetRetryLadder();
        continue;
      }

      const firstLoss = outcome.established && failureCount === 0;
      failureCount += 1;
      retryAfterWake =
        wokeDuringSetup &&
        !outcome.established &&
        !retryAfterWake &&
        failureCount > 1 &&
        error.httpStatus === undefined &&
        (error.reason === "network" || error.reason === "transport" || error.reason === "timeout");
      const delayMs = firstLoss
        ? Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + (yield* Random.next) / 2))
        : retryDelayMs(retryAfterWake ? 0 : failureCount - 1, yield* Random.next);
      pendingRetry = Option.map(attemptSpan, (previousAttempt) => ({
        previousAttempt,
        failureCount,
        delayMs,
        reason: error.reason,
      }));
      const failedIntent = yield* Ref.get(intent);
      yield* setState({
        desired: failedIntent.desired,
        network: failedIntent.network,
        phase: "backoff",
        stage: null,
        attempt,
        generation,
        lastFailure: latestFailure,
        retryAt: (yield* Clock.currentTimeMillis) + delayMs,
      });
      const applicationActivated = yield* waitForRetrySignal(delayMs);
      if (applicationActivated) {
        resetRetryLadder();
      }
    }
  });

  yield* connectivity.changes.pipe(
    Stream.runForEach((network) =>
      Ref.modify(intent, (current) =>
        current.network === network ? [false, current] : ([true, { ...current, network }] as const),
      ).pipe(
        Effect.flatMap((changed) =>
          changed ? signal({ _tag: "NetworkChanged", network }) : Effect.void,
        ),
      ),
    ),
    Effect.forkScoped,
  );
  yield* wakeups.changes.pipe(
    Stream.runForEach((reason) => signal({ _tag: "Wakeup", reason })),
    Effect.forkScoped,
  );
  yield* run().pipe(Effect.forkScoped);

  const connect = Ref.update(intent, (current) => ({
    ...current,
    desired: true,
  })).pipe(
    Effect.andThen(signal({ _tag: "ConnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.connect"),
  );

  const disconnect = Ref.update(intent, (current) => ({
    ...current,
    desired: false,
  })).pipe(
    Effect.andThen(signal({ _tag: "DisconnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.disconnect"),
  );

  const retryNow = Ref.set(resetRetryState, true).pipe(
    Effect.andThen(signal({ _tag: "RetryRequested" })),
    Effect.withSpan("EnvironmentSupervisor.retryNow"),
  );

  // A replacement that no attempt took belongs to the scope, so it closes with it.
  yield* Effect.addFinalizer(() =>
    Queue.shutdown(signals).pipe(
      Effect.andThen(dropReplacement),
      Effect.andThen(clearLease),
      Effect.andThen(Deferred.succeed(closed, undefined)),
    ),
  );

  return EnvironmentSupervisor.of({
    target,
    state,
    session,
    prepared,
    connect,
    disconnect,
    retryNow,
    closed: Deferred.await(closed),
  });
});
