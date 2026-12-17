import type {
  OrchestrationV2ProviderCapabilities,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  ProviderAdapterCapabilitiesError,
  ProviderAdapterOpenSessionError,
  ProviderAdapterV2,
  type ProviderAdapterV2Error,
} from "./ProviderAdapter.ts";
import type {
  ProviderSelectionTransitionInput,
  ProviderSelectionTransitionPlan,
} from "./selectionTransition.ts";

export class ProviderModuleLoadError extends Schema.TaggedError<ProviderModuleLoadError>()(
  "ProviderModuleLoadError",
  { cause: Schema.Defect() },
) {}

export const loadProviderModule = Effect.fn("ProviderAdapter.loadModule")(function <A>(
  load: () => Promise<A>,
) {
  return Effect.tryPromise({
    try: load,
    catch: (cause) => new ProviderModuleLoadError({ cause }),
  });
});

type ProviderAdapterV2Service = ProviderAdapterV2["Service"];

export interface LazyProviderAdapterOptions<Module, E, R> {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly requiresInstallationWhileRunning?: boolean;
  readonly configuredModelContextWindow?: ProviderAdapterV2Service["configuredModelContextWindow"];
  readonly viewedIdlePolicy?: NonNullable<ProviderAdapterV2Service["viewedIdlePolicy"]>;
  readonly retired?: Effect.Effect<void>;
  /**
   * Capabilities reported until the adapter loads. Omit to load the adapter on the first call.
   */
  readonly getCapabilities?: () => Effect.Effect<
    OrchestrationV2ProviderCapabilities,
    ProviderAdapterV2Error
  >;
  readonly planSelectionTransition: (
    input: ProviderSelectionTransitionInput,
  ) => Effect.Effect<ProviderSelectionTransitionPlan, ProviderAdapterV2Error>;
  readonly hasNeedsOwnTurn?: boolean;
  readonly loadModule: () => Promise<Module>;
  readonly create: (module: Module) => Effect.Effect<ProviderAdapterV2Service, E, R | Scope.Scope>;
}

/**
 * Memoizes a successful load in the owner's scope. A failed load closes its own scope and
 * runs again on the next call instead of poisoning the owner.
 */
export const makeLazyLoad = Effect.fn("ProviderAdapter.makeLazyLoad")(function* <A, E, R>(
  load: Effect.Effect<A, E, R | Scope.Scope>,
) {
  const ownerScope = yield* Effect.scope;
  const services = yield* Effect.context<R>();
  const cache = yield* Cache.makeWith(
    (_key: "value") =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(ownerScope);
        return yield* load.pipe(
          Scope.provide(scope),
          Effect.provide(services),
          Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
        );
      }),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  return Cache.get(cache, "value");
});

/**
 * A viewer can start the import. Only a session or a capability read without
 * a static answer can construct the adapter.
 */
export const makeLazyProviderAdapter = Effect.fn("ProviderAdapter.makeLazy")(function* <
  Module,
  E,
  R,
>(options: LazyProviderAdapterOptions<Module, E, R>) {
  const ownerScope = yield* Effect.scope;
  let loaded: ProviderAdapterV2Service | undefined;

  // A send can arrive while the import is pending. Only the module is safe to
  // prepare on a read, since construction can touch the provider's home directory.
  let modulePromise: Promise<Module> | undefined;
  const loadModule = loadProviderModule(
    () =>
      (modulePromise ??= options.loadModule().catch((cause: unknown) => {
        modulePromise = undefined;
        throw cause;
      })),
  );
  const preload = Effect.suspend(() =>
    modulePromise
      ? Effect.void
      : loadModule.pipe(
          Effect.ignore,
          Effect.forkIn(ownerScope, { startImmediately: true }),
          Effect.asVoid,
        ),
  );

  const getAdapter = yield* makeLazyLoad<ProviderAdapterV2Service, E | ProviderModuleLoadError, R>(
    loadModule.pipe(
      Effect.flatMap(options.create),
      Effect.tap((adapter) =>
        Effect.sync(() => {
          loaded = adapter;
        }),
      ),
    ),
  );

  return ProviderAdapterV2.of({
    instanceId: options.instanceId,
    driver: options.driver,
    preload,
    ...(options.requiresInstallationWhileRunning && { requiresInstallationWhileRunning: true }),
    ...(options.configuredModelContextWindow && {
      configuredModelContextWindow: options.configuredModelContextWindow,
    }),
    ...(options.viewedIdlePolicy && { viewedIdlePolicy: options.viewedIdlePolicy }),
    ...(options.retired === undefined ? {} : { retired: options.retired }),
    // Once loaded, the adapter is authoritative: it can learn capabilities from the live runtime.
    getCapabilities: Effect.fn("ProviderAdapter.lazyGetCapabilities")(function* () {
      if (loaded !== undefined) return yield* loaded.getCapabilities();
      if (options.getCapabilities !== undefined) return yield* options.getCapabilities();
      const adapter = yield* getAdapter.pipe(
        Effect.mapError(
          (cause) => new ProviderAdapterCapabilitiesError({ driver: options.driver, cause }),
        ),
      );
      return yield* adapter.getCapabilities();
    }),
    planSelectionTransition: options.planSelectionTransition,
    ...(options.hasNeedsOwnTurn
      ? {
          needsOwnTurn: (input) =>
            loaded?.needsOwnTurn ? loaded.needsOwnTurn(input) : Effect.succeed(false),
        }
      : {}),
    openSession: Effect.fn("ProviderAdapter.lazyOpenSession")(function* (input) {
      const adapter = yield* getAdapter.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterOpenSessionError({
              driver: options.driver,
              providerSessionId: input.providerSessionId,
              cause,
            }),
        ),
      );
      return yield* adapter.openSession(input);
    }),
  });
});
