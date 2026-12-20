import type { ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import { fileInstallingMarker } from "./providerMaintenanceCommandCoordinator.ts";

interface RunningSession {
  readonly scope: Scope.Scope;
  readonly requestIdleRelease: Deferred.Deferred<void>;
  readonly closed: Deferred.Deferred<void>;
}

interface InstanceGate {
  readonly turnstile: Semaphore.Semaphore;
  readonly room: Semaphore.Semaphore;
  readonly sessions: Set<RunningSession>;
}

const ROOM_PERMITS = Number.MAX_SAFE_INTEGER;

type MaintenanceIdentity = Pick<
  ProviderMaintenanceCapabilities,
  "provider" | "update" | "installPath"
>;

export interface Installation {
  readonly provider: string;
  readonly location: string | null;
}

export type LocatedInstallation = Installation & { readonly location: string };

export interface InstallingMarker {
  readonly isInstalling: (installation: Installation) => Effect.Effect<boolean>;
  readonly hold: (installation: LocatedInstallation) => Effect.Effect<void, null, Scope.Scope>;
}

const installation = <Location extends string | null>(
  capabilities: MaintenanceIdentity,
  location: Location,
) => ({ provider: capabilities.provider, location });

export const installingIdentity = (capabilities: MaintenanceIdentity): LocatedInstallation | null =>
  capabilities.update
    ? installation(capabilities, capabilities.installPath ?? capabilities.update.lockKey)
    : null;

export const launchedInstallation = (
  capabilities: MaintenanceIdentity & Pick<ProviderMaintenanceCapabilities, "installPath">,
): Installation | null => {
  if (capabilities.installPath !== undefined) {
    return installation(capabilities, capabilities.installPath);
  }
  return capabilities.update !== null
    ? installingIdentity(capabilities)
    : installation(capabilities, null);
};

export class ProviderInstallationGate extends Context.Service<
  ProviderInstallationGate,
  {
    readonly execute: <A, E, R>(
      instanceId: ProviderInstanceId,
      effect: Effect.Effect<A, E, R>,
      session?: RunningSession,
    ) => Effect.Effect<A, E, R>;
    readonly update: <A, E, R>(
      instanceIds: ReadonlyArray<ProviderInstanceId>,
      effect: Effect.Effect<A, E, R>,
      installation?: LocatedInstallation | null,
      options?: {
        readonly drainTimeout: Duration.Input;
        readonly onTimeout: Effect.Effect<A, E, R>;
      },
    ) => Effect.Effect<A, E | null, R>;
    readonly setInstallationResolver: (
      resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
    ) => Effect.Effect<void>;
  }
>()("cox/provider/ProviderInstallationGate") {}

export const make = (marker: InstallingMarker) => {
  const gates = new Map<ProviderInstanceId, InstanceGate>();
  const gateFor = (instanceId: ProviderInstanceId) =>
    Effect.sync(() => {
      const existing = gates.get(instanceId);
      if (existing) return existing;
      const gate = {
        turnstile: Semaphore.makeUnsafe(1),
        room: Semaphore.makeUnsafe(ROOM_PERMITS),
        sessions: new Set<RunningSession>(),
      };
      gates.set(instanceId, gate);
      return gate;
    });
  let resolveInstallation = (_instanceId: ProviderInstanceId): Effect.Effect<Installation | null> =>
    Effect.succeed(null);

  const execute = Effect.fn("ProviderInstallationGate.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
    session?: RunningSession,
  ) {
    const installation = yield* resolveInstallation(instanceId);
    if (installation !== null) {
      yield* marker.isInstalling(installation).pipe(
        Effect.repeat({
          while: (installing) => installing,
          schedule: Schedule.spaced("1 second"),
        }),
      );
    }
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermit(
      session === undefined
        ? effect
        : Effect.gen(function* () {
            gate.sessions.add(session);
            yield* Scope.addFinalizer(
              session.scope,
              Effect.sync(() => gate.sessions.delete(session)),
            );
            return yield* effect;
          }),
    );
  });

  const update = Effect.fn("ProviderInstallationGate.update")(function* <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
    installing?: LocatedInstallation | null,
    options?: {
      readonly drainTimeout: Duration.Input;
      readonly onTimeout: Effect.Effect<A, E, R>;
    },
  ) {
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        for (const gate of instanceGates) yield* gate.turnstile.takeScoped(1);
        const drain = Effect.gen(function* () {
          for (const gate of instanceGates) yield* gate.room.takeScoped(ROOM_PERMITS);
          const sessions = instanceGates.flatMap((gate) => [...gate.sessions]);
          for (const session of sessions)
            yield* Deferred.succeed(session.requestIdleRelease, undefined);
          for (const session of sessions) yield* Deferred.await(session.closed);
        });
        if (options !== undefined) {
          if (Option.isNone(yield* drain.pipe(Effect.timeoutOption(options.drainTimeout))))
            return yield* options.onTimeout;
        } else {
          yield* drain;
        }
        if (installing) yield* marker.hold(installing);
        return yield* effect;
      }),
    );
  });

  const setInstallationResolver = (
    resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
  ) =>
    Effect.sync(() => {
      resolveInstallation = resolve;
    });

  return ProviderInstallationGate.of({ execute, update, setInstallationResolver });
};

export const layer = Layer.effect(
  ProviderInstallationGate,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const marker = fileInstallingMarker();
    return make({
      isInstalling: (installation) =>
        marker.isInstalling(installation).pipe(
          Effect.orElseSucceed(() => true),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      hold: (installation) =>
        marker
          .hold(installation)
          .pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
    });
  }),
);
