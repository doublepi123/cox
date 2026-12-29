import {
  isRetiredProviderDriver,
  providerInstanceConfigEnabledFlag,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
  type ProviderDriverKind,
  type ResolvedProviderInstanceEnvironment,
  type SecretReference,
  secretReferencesInSettings,
  type ServerProvider,
  type SettingsSecretSlot,
  withSettingsSecrets,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

import { buildUnavailableProviderSnapshot } from "./unavailableProviderSnapshot.ts";
import {
  makeProviderCredentialFingerprint,
  sameProviderCredentialFingerprint,
  type ProviderCredentialFingerprint,
} from "./providerCredentialGeneration.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import type { AnyProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";

export class ProviderInstanceRegistry extends Context.Service<
  ProviderInstanceRegistry,
  {
    readonly getInstance: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ProviderInstance | undefined>;
    readonly getCredentialGeneration?: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<number | undefined>;
    readonly synchronize?: Effect.Effect<void>;
    readonly listInstances: Effect.Effect<ReadonlyArray<ProviderInstance>>;
    readonly listUnavailable: Effect.Effect<ReadonlyArray<ServerProvider>>;
    /** streamChanges subscribes on consumption; use subscribeChanges before forking to avoid missing the next publish. */
    readonly streamChanges: Stream.Stream<void>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
  }
>()("cox/provider/ProviderInstanceRegistry") {}

interface InstanceSecrets {
  readonly environment: ResolvedProviderInstanceEnvironment;
  readonly config: ReadonlyArray<SettingsSecretSlot & { readonly value: string }>;
}

interface LiveEntry {
  readonly instance: ProviderInstance;
  readonly scope: Scope.Closeable;
  readonly entry: ProviderInstanceConfig;
  readonly secrets: InstanceSecrets;
  readonly credentialFingerprint: ProviderCredentialFingerprint;
  readonly credentialGeneration: number;
  readonly setPresentation: (entry: ProviderInstanceConfig) => void;
  readonly retire: Effect.Effect<void>;
}

interface RegistryState {
  readonly entries: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>;
  readonly unavailable: Ref.Ref<ReadonlyMap<ProviderInstanceId, ServerProvider>>;
  readonly secretsUnreadable: Ref.Ref<ReadonlyMap<ProviderInstanceId, ProviderInstanceConfig>>;
  readonly nextCredentialGeneration: Ref.Ref<number>;
  readonly changes: PubSub.PubSub<void>;
}

const entryEqual = (a: ProviderInstanceConfig, b: ProviderInstanceConfig): boolean =>
  Equal.equals(a, b);
const withoutPresentation = ({
  displayName: _displayName,
  accentColor: _accentColor,
  usageAccess: _usageAccess,
  ...runtime
}: ProviderInstanceConfig) => runtime;

// Labels and the usage access grant must not stop the instance's sessions; drivers read the grant live.
const runtimeEqual = (a: ProviderInstanceConfig, b: ProviderInstanceConfig): boolean =>
  Equal.equals(withoutPresentation(a), withoutPresentation(b));

// Drivers stamp the presentation they were created with into every snapshot, so a renamed
const withLivePresentation = (
  instance: ProviderInstance,
  created: ProviderInstanceConfig,
  defaultSnapshotDisplayName: string | undefined,
) => {
  let current = created;
  const restamp = <S extends ServerProvider>(snapshot: S): S => {
    const next: { -readonly [K in keyof S]: S[K] } = {
      ...snapshot,
      investigatesCheckout: instance.investigatesCheckout === true,
    };
    for (const key of ["displayName", "accentColor"] as const) {
      const value = current[key];
      if (value === created[key]) continue;
      const stamped = value || (key === "displayName" ? defaultSnapshotDisplayName : undefined);
      if (stamped) next[key] = stamped;
      else delete next[key];
    }
    if (current.usageAccess === "denied" && snapshot.usageLimits?.needsUsageAccess) {
      next.usageLimits = { ...snapshot.usageLimits, usageAccessDenied: true };
    }
    return next;
  };
  const { snapshot, snapshotForCwd } = instance;
  const wrapped: ProviderInstance = {
    ...instance,
    get displayName() {
      return current.displayName;
    },
    get accentColor() {
      return current.accentColor;
    },
    snapshot: {
      ...snapshot,
      getSnapshot: Effect.suspend(() => snapshot.getSnapshot).pipe(Effect.map(restamp)),
      refresh: Effect.suspend(() => snapshot.refresh).pipe(Effect.map(restamp)),
      streamChanges: Stream.suspend(() => snapshot.streamChanges).pipe(Stream.map(restamp)),
    },
    ...(snapshotForCwd
      ? { snapshotForCwd: (cwd: string) => snapshotForCwd(cwd).pipe(Effect.map(restamp)) }
      : {}),
  };
  const setPresentation = (entry: ProviderInstanceConfig) => {
    current = entry;
  };
  return { instance: wrapped, setPresentation };
};

const secretReferencesIn = (environment: ProviderInstanceEnvironment): Array<SecretReference> =>
  environment.flatMap((variable) => (typeof variable.value === "string" ? [] : [variable.value]));

const configSecretReferences = <R>(
  driver: AnyProviderDriver<R> | undefined,
  entry: ProviderInstanceConfig,
) => (driver === undefined ? [] : secretReferencesInSettings(driver.configSchema, entry.config));

const secretReferencesOf = <R>(
  driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>,
  entry: ProviderInstanceConfig,
): ReadonlyArray<SecretReference> => [
  ...secretReferencesIn(entry.environment ?? []),
  ...configSecretReferences(driversById.get(entry.driver), entry).map(({ reference }) => reference),
];

const withoutSecretReferences = (
  environment: ProviderInstanceEnvironment,
): ResolvedProviderInstanceEnvironment =>
  environment.flatMap((variable) =>
    typeof variable.value === "string" ? [{ ...variable, value: variable.value }] : [],
  );

const readInstanceSecrets = Effect.fn("ProviderInstanceRegistry.readInstanceSecrets")(function* <R>(
  driver: AnyProviderDriver<R> | undefined,
  entry: ProviderInstanceConfig,
) {
  const variables = entry.environment ?? [];
  const configFields = configSecretReferences(driver, entry);
  const references = [
    ...secretReferencesIn(variables),
    ...configFields.map(({ reference }) => reference),
  ];
  const values =
    references.length === 0 ? [] : yield* (yield* SecretResolver.SecretResolver).read(references);
  const unreadable: Array<string> = [];
  let index = 0;
  const next = () => {
    const secret = values[index++];
    return secret === undefined || secret.trim() === "" ? undefined : secret;
  };
  const environment: ResolvedProviderInstanceEnvironment = variables.flatMap((variable) => {
    if (typeof variable.value === "string") return [{ ...variable, value: variable.value }];
    const secret = next();
    if (secret === undefined) {
      unreadable.push(variable.name);
      return [];
    }
    return [{ ...variable, value: secret, sensitive: true }];
  });
  const config = configFields.flatMap(({ field, key }) => {
    const secret = next();
    if (secret !== undefined) return [{ field, key, value: secret }];
    unreadable.push(field);
    return [];
  });
  const secrets: InstanceSecrets = { environment, config };
  return { secrets, unreadable };
});

/** Conflicting saved flags must preserve any explicit disable. */
const resolveEntryEnabled = (entry: ProviderInstanceConfig, typedConfig: unknown): boolean => {
  const rawConfigEnabled = providerInstanceConfigEnabledFlag(entry.config);
  if (entry.enabled === false || rawConfigEnabled === false) {
    return false;
  }
  return entry.enabled ?? providerInstanceConfigEnabledFlag(typedConfig) ?? true;
};

// The enabled state `buildEntry` decodes, so a disabled instance never reads its secrets.
const isEntryEnabled = Effect.fn("ProviderInstanceRegistry.isEntryEnabled")(function* <R>(
  driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>,
  entry: ProviderInstanceConfig,
) {
  const driver = driversById.get(entry.driver);
  if (!driver) return false;
  const decoder = Schema.decodeUnknownEffect(driver.configSchema);
  const decoded = yield* decoder(entry.config ?? driver.defaultConfig()).pipe(Effect.option);
  return Option.isSome(decoded) && resolveEntryEnabled(entry, decoded.value);
});

const buildEntry = Effect.fn("ProviderInstanceRegistry.buildEntry")(function* <R>(input: {
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly instanceId: ProviderInstanceId;
  readonly rawInstanceId: string;
  readonly entry: ProviderInstanceConfig;
  readonly deferSecrets: boolean;
  readonly previous?: LiveEntry;
  readonly allocateCredentialGeneration: Effect.Effect<number>;
}): Effect.fn.Return<
  | { readonly kind: "live"; readonly live: LiveEntry }
  | {
      readonly kind: "unavailable";
      readonly snapshot: ServerProvider;
      readonly secretsUnreadable?: true;
    },
  never,
  R | SecretResolver.SecretResolver
> {
  const { driversById, parentScope, instanceId, rawInstanceId, entry, deferSecrets } = input;
  const driver = driversById.get(entry.driver);
  if (!driver) {
    const retired = isRetiredProviderDriver(entry.driver);
    return {
      kind: "unavailable" as const,
      snapshot: yield* buildUnavailableProviderSnapshot({
        driverKind: entry.driver,
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        reason: retired
          ? "This provider has been retired. Choose Grok Build or another provider to continue in a new agent session."
          : `Driver '${entry.driver}' is not registered in this build.`,
      }),
    };
  }

  const decoder = Schema.decodeUnknownEffect(driver.configSchema);
  const decodeResult = yield* decoder(entry.config ?? driver.defaultConfig()).pipe(Effect.result);
  if (decodeResult._tag === "Failure") {
    const issue = decodeResult.failure;
    const detail = issue.message ?? String(issue);
    yield* Effect.logError("Failed to decode provider instance config", {
      instanceId: rawInstanceId,
      driver: entry.driver,
      detail,
    });
    return {
      kind: "unavailable" as const,
      snapshot: yield* buildUnavailableProviderSnapshot({
        driverKind: entry.driver,
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        reason: `Invalid config for instance '${rawInstanceId}': ${detail}`,
      }),
    };
  }

  const typedConfig = decodeResult.success;
  const enabled = resolveEntryEnabled(entry, typedConfig);
  if (deferSecrets && enabled && secretReferencesOf(driversById, entry).length > 0) {
    return {
      kind: "unavailable" as const,
      snapshot: yield* buildUnavailableProviderSnapshot({
        driverKind: entry.driver,
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        reason: "Reading secrets…",
      }),
    };
  }
  const { secrets, unreadable } = enabled
    ? yield* readInstanceSecrets(driver, entry)
    : {
        secrets: { environment: withoutSecretReferences(entry.environment ?? []), config: [] },
        unreadable: [],
      };
  // Starting with a blank credential would fail later with a less useful error, or fall back to
  // whatever the server inherited.
  if (unreadable.length > 0) {
    return {
      kind: "unavailable" as const,
      secretsUnreadable: true as const,
      snapshot: yield* buildUnavailableProviderSnapshot({
        driverKind: entry.driver,
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        reason: `Could not read ${unreadable.join(", ")} from its secret provider. Unlock it, then refresh.`,
      }),
    };
  }

  const childScope = yield* Scope.fork(parentScope);
  let usageAccess = entry.usageAccess === "allowed";

  const createResult = yield* driver
    .create({
      instanceId,
      modelService: entry.modelService,
      displayName: entry.displayName,
      accentColor: entry.accentColor,
      environment: secrets.environment,
      enabled,
      usageAccess: Effect.sync(() => usageAccess),
      config:
        secrets.config.length === 0
          ? typedConfig
          : withSettingsSecrets(typedConfig, secrets.config),
    })
    .pipe(Effect.provideService(Scope.Scope, childScope), Effect.result);
  if (createResult._tag === "Failure") {
    yield* Effect.logError("Failed to create provider instance", {
      instanceId: rawInstanceId,
      driver: entry.driver,
      detail: createResult.failure.detail,
    });
    yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
    return {
      kind: "unavailable" as const,
      snapshot: yield* buildUnavailableProviderSnapshot({
        driverKind: entry.driver,
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        reason: `Driver '${entry.driver}' failed to create instance: ${createResult.failure.detail}`,
      }),
    };
  }

  const credentialFingerprint = makeProviderCredentialFingerprint(entry, enabled, secrets);
  const credentialGeneration =
    input.previous !== undefined &&
    sameProviderCredentialFingerprint(input.previous.credentialFingerprint, credentialFingerprint)
      ? input.previous.credentialGeneration
      : yield* input.allocateCredentialGeneration;

  const retired = yield* Deferred.make<void>();
  const drained = yield* Deferred.make<void>();
  let openSessions = 0;
  let retiring = false;
  yield* Scope.addFinalizer(childScope, Deferred.done(retired, Exit.void));
  const created = createResult.success;
  const adapter = created.orchestrationAdapter;
  const closeSession = Effect.suspend(() => {
    openSessions--;
    return retiring && openSessions === 0 ? Deferred.done(drained, Exit.void) : Effect.void;
  });
  const retire = Effect.suspend(() => {
    retiring = true;
    const close = Scope.close(childScope, Exit.void).pipe(Effect.ignore);
    return Deferred.done(retired, Exit.void).pipe(
      Effect.andThen(
        openSessions === 0
          ? close
          : Deferred.await(drained).pipe(Effect.andThen(close), Effect.forkIn(parentScope)),
      ),
      Effect.asVoid,
    );
  });
  const { instance, setPresentation } = withLivePresentation(
    {
      ...created,
      orchestrationAdapter: {
        ...adapter,
        retired: Deferred.await(retired),
        openSession: (sessionInput) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              openSessions++;
            }),
            () => closeSession,
          ).pipe(Effect.andThen(adapter.openSession(sessionInput))),
      },
    },
    entry,
    driver.metadata.snapshotOmitsDisplayName ? undefined : driver.metadata.displayName,
  );
  const setLiveEntry = (next: ProviderInstanceConfig) => {
    setPresentation(next);
    usageAccess = next.usageAccess === "allowed";
  };
  return {
    kind: "live" as const,
    live: {
      instance,
      setPresentation: setLiveEntry,
      scope: childScope,
      entry,
      secrets,
      credentialFingerprint,
      credentialGeneration,
      retire,
    },
  };
});

const makeReconcile = <R>(input: {
  readonly state: RegistryState;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
}): ((
  configMap: ProviderInstanceConfigMap,
  rebuild?: ReadonlySet<ProviderInstanceId>,
  deferSecrets?: boolean,
) => Effect.Effect<void, never, R | SecretResolver.SecretResolver>) => {
  const { state, driversById, parentScope } = input;
  return (configMap, rebuild = new Set(), deferSecrets = false) =>
    Effect.gen(function* () {
      const previousEntries = yield* Ref.get(state.entries);
      const previousUnavailable = yield* Ref.get(state.unavailable);
      const previousSecretsUnreadable = yield* Ref.get(state.secretsUnreadable);
      const nextRaw = Object.entries(configMap);
      const nextKeys = new Set<ProviderInstanceId>(
        nextRaw.map(([raw]) => ProviderInstanceId.make(raw)),
      );

      // Retire changed/removed instances before replacements; one with open sessions closes after them.
      const removedIds: Array<ProviderInstanceId> = [];
      const replacedIds = new Set<ProviderInstanceId>();
      for (const [instanceId, live] of previousEntries) {
        if (!nextKeys.has(instanceId)) {
          removedIds.push(instanceId);
          continue;
        }
        const nextEntry = configMap[instanceId];
        if (
          rebuild.has(instanceId) ||
          (nextEntry !== undefined && !runtimeEqual(live.entry, nextEntry))
        ) {
          replacedIds.add(instanceId);
        }
      }
      const retiredIds = [...removedIds, ...replacedIds];
      if (retiredIds.length > 0) {
        const remaining = new Map(previousEntries);
        for (const id of retiredIds) remaining.delete(id);
        yield* Ref.set(state.entries, remaining);
      }
      for (const id of retiredIds) {
        const live = previousEntries.get(id);
        if (live) {
          yield* live.retire;
        }
      }

      const parkedSnapshot = (instanceId: ProviderInstanceId, entry: ProviderInstanceConfig) => {
        const parked = previousSecretsUnreadable.get(instanceId);
        return !rebuild.has(instanceId) && parked !== undefined && entryEqual(parked, entry)
          ? previousUnavailable.get(instanceId)
          : undefined;
      };

      // Read every secret the builds below need in one go, so a vault unlocks once.
      const references = yield* Effect.forEach(nextRaw, ([rawInstanceId, entry]) =>
        Effect.gen(function* () {
          const instanceId = ProviderInstanceId.make(rawInstanceId);
          const kept = previousEntries.has(instanceId) && !replacedIds.has(instanceId);
          return kept ||
            parkedSnapshot(instanceId, entry) !== undefined ||
            !(yield* isEntryEnabled(driversById, entry))
            ? []
            : secretReferencesOf(driversById, entry);
        }),
      ).pipe(Effect.map((perEntry) => perEntry.flat()));
      if (references.length > 0 && !deferSecrets) {
        yield* (yield* SecretResolver.SecretResolver).read(references);
      }

      const builtEntries = new Map<ProviderInstanceId, LiveEntry>();
      const builtUnavailable = new Map<ProviderInstanceId, ServerProvider>();
      const builtSecretsUnreadable = new Map<ProviderInstanceId, ProviderInstanceConfig>();
      let orderChanged = false;
      let presentationChanged = false;
      const previousOrder = [...previousEntries.keys()];
      const nextOrder: Array<ProviderInstanceId> = [];

      for (const [rawInstanceId, entry] of nextRaw) {
        const instanceId = ProviderInstanceId.make(rawInstanceId);
        nextOrder.push(instanceId);

        const existing = previousEntries.get(instanceId);
        if (existing !== undefined && !replacedIds.has(instanceId)) {
          if (entryEqual(existing.entry, entry)) {
            builtEntries.set(instanceId, existing);
          } else {
            existing.setPresentation(entry);
            builtEntries.set(instanceId, { ...existing, entry });
            presentationChanged = true;
            if (existing.entry.usageAccess !== entry.usageAccess) {
              const { snapshot } = existing.instance;
              // The user changed access, so read now instead of waiting out a provider's interval.
              yield* (snapshot.refreshUsage?.({ fresh: true }) ?? snapshot.refresh).pipe(
                Effect.ignore,
                Effect.forkIn(existing.scope),
              );
            }
          }
          continue;
        }
        const parked = parkedSnapshot(instanceId, entry);
        if (parked !== undefined) {
          builtUnavailable.set(instanceId, parked);
          builtSecretsUnreadable.set(instanceId, entry);
          continue;
        }

        const result = yield* buildEntry({
          driversById,
          parentScope,
          instanceId,
          rawInstanceId,
          entry,
          deferSecrets,
          ...(existing === undefined ? {} : { previous: existing }),
          allocateCredentialGeneration: Ref.updateAndGet(
            state.nextCredentialGeneration,
            (value) => value + 1,
          ),
        });
        if (result.kind === "live") {
          builtEntries.set(instanceId, result.live);
        } else {
          builtUnavailable.set(instanceId, result.snapshot);
          if (result.secretsUnreadable) builtSecretsUnreadable.set(instanceId, entry);
        }
      }

      if (previousOrder.length === nextOrder.length) {
        for (let i = 0; i < previousOrder.length; i++) {
          if (previousOrder[i] !== nextOrder[i]) {
            orderChanged = true;
            break;
          }
        }
      } else {
        orderChanged = true;
      }

      const entriesChanged =
        presentationChanged ||
        orderChanged ||
        removedIds.length > 0 ||
        replacedIds.size > 0 ||
        builtEntries.size !== previousEntries.size;
      const unavailableChanged =
        builtUnavailable.size !== previousUnavailable.size ||
        [...builtUnavailable].some(([id, snapshot]) => {
          const prev = previousUnavailable.get(id);
          return prev === undefined || !Equal.equals(prev, snapshot);
        }) ||
        [...previousUnavailable].some(([id]) => !builtUnavailable.has(id));

      yield* Ref.set(state.entries, builtEntries);
      yield* Ref.set(state.unavailable, builtUnavailable);
      yield* Ref.set(state.secretsUnreadable, builtSecretsUnreadable);

      if (entriesChanged || unavailableChanged) {
        yield* PubSub.publish(state.changes, undefined);
      }
    });
};

export const makeProviderInstanceRegistry = Effect.fn(
  "ProviderInstanceRegistry.makeProviderInstanceRegistry",
)(function* <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
}): Effect.fn.Return<
  {
    readonly registry: ProviderInstanceRegistry["Service"];
    readonly mutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape;
  },
  never,
  R | SecretResolver.SecretResolver | Scope.Scope
> {
  const driversById = new Map<ProviderDriverKind, AnyProviderDriver<R>>(
    input.drivers.map((driver) => [driver.driverKind, driver]),
  );

  // Capture the enclosing scope so per-instance child scopes can be
  // attached to it at `reconcile` time. Without this, `reconcile`
  // called later (e.g. from the hydration layer) would attach child
  // scopes to the *caller's* scope instead of the registry's.
  const parentScope = yield* Scope.Scope;

  const driverContext = yield* Effect.context<R | SecretResolver.SecretResolver>();

  const entries = yield* Ref.make<ReadonlyMap<ProviderInstanceId, LiveEntry>>(new Map());
  const unavailable = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ServerProvider>>(new Map());
  const secretsUnreadable = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, ProviderInstanceConfig>
  >(new Map());
  const nextCredentialGeneration = yield* Ref.make(0);
  const changes = yield* PubSub.unbounded<void>();
  yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

  const state: RegistryState = {
    entries,
    unavailable,
    secretsUnreadable,
    nextCredentialGeneration,
    changes,
  };
  const reconcileWithR = makeReconcile({ state, driversById, parentScope });
  const configMapRef = yield* Ref.make(input.configMap);
  const semaphore = yield* Semaphore.make(1);
  const reconcile: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape["reconcile"] =
    (configMap) =>
      semaphore.withPermits(1)(
        Ref.set(configMapRef, configMap).pipe(
          Effect.andThen(reconcileWithR(configMap)),
          Effect.provideContext(driverContext),
        ),
      );

  // Rebuilds an instance only when it was unavailable or its secrets changed, so a refresh does
  // not restart providers whose credentials are the same.
  const reloadSecrets: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape["reloadSecrets"] =
    Effect.fn("ProviderInstanceRegistry.reloadSecrets")(
      function* (instanceId) {
        const configMap = yield* Ref.get(configMapRef);
        const targets = yield* Effect.filter(Object.entries(configMap), ([rawInstanceId, entry]) =>
          (instanceId === undefined || rawInstanceId === instanceId) &&
          secretReferencesOf(driversById, entry).length > 0
            ? isEntryEnabled(driversById, entry)
            : Effect.succeed(false),
        );
        if (targets.length === 0) return;
        const resolver = yield* SecretResolver.SecretResolver;
        const references = targets.flatMap(([, entry]) => secretReferencesOf(driversById, entry));
        yield* resolver.invalidate(references);
        yield* resolver.read(references);
        const live = yield* Ref.get(entries);
        const rebuild = new Set<ProviderInstanceId>();
        for (const [rawInstanceId, entry] of targets) {
          const current = live.get(ProviderInstanceId.make(rawInstanceId));
          if (current === undefined) {
            rebuild.add(ProviderInstanceId.make(rawInstanceId));
            continue;
          }
          const { secrets, unreadable } = yield* readInstanceSecrets(
            driversById.get(entry.driver),
            entry,
          );
          // A failed re-read keeps the working instance and the value it already holds.
          if (unreadable.length === 0 && !Equal.equals(secrets, current.secrets)) {
            rebuild.add(current.instance.instanceId);
          }
        }
        yield* reconcileWithR(configMap, rebuild);
      },
      (effect) => semaphore.withPermits(1)(effect),
      Effect.provideContext(driverContext),
    );

  // Reading secrets can wait on a vault unlock, so the server does not wait for it to start.
  yield* semaphore.withPermits(1)(
    Ref.set(configMapRef, input.configMap).pipe(
      Effect.andThen(reconcileWithR(input.configMap, new Set(), true)),
      Effect.provideContext(driverContext),
    ),
  );
  const startupReferences = yield* Effect.filter(Object.entries(input.configMap), ([, entry]) =>
    secretReferencesOf(driversById, entry).length > 0
      ? isEntryEnabled(driversById, entry)
      : Effect.succeed(false),
  ).pipe(
    Effect.map((targets) => targets.flatMap(([, entry]) => secretReferencesOf(driversById, entry))),
  );
  if (startupReferences.length > 0) {
    // The read waits outside the lock so other mutations are not held for a vault prompt; a
    // configuration saved meanwhile has already reconciled itself.
    yield* Effect.gen(function* () {
      yield* (yield* SecretResolver.SecretResolver).read(startupReferences);
      yield* semaphore.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(configMapRef);
          if (current === input.configMap) yield* reconcileWithR(current);
        }),
      );
    }).pipe(Effect.provideContext(driverContext), Effect.forkScoped);
  }

  const registry: ProviderInstanceRegistry["Service"] = {
    getInstance: (id) => Ref.get(entries).pipe(Effect.map((map) => map.get(id)?.instance)),
    getCredentialGeneration: (id) =>
      Ref.get(entries).pipe(
        Effect.map((map) => {
          const live = map.get(id);
          return live?.instance.enabled ? live.credentialGeneration : undefined;
        }),
      ),
    synchronize: semaphore.withPermits(1)(Effect.void),
    listInstances: Ref.get(entries).pipe(
      Effect.map(
        (map) =>
          Array.from(map.values(), (live) => live.instance) as ReadonlyArray<ProviderInstance>,
      ),
    ),
    listUnavailable: Ref.get(unavailable).pipe(
      Effect.map((map) => Array.from(map.values()) as ReadonlyArray<ServerProvider>),
    ),
    get streamChanges() {
      return Stream.fromPubSub(changes);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changes);
    },
  };

  const mutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape = {
    reconcile,
    reloadSecrets,
    rebuild: (instanceIds) =>
      semaphore.withPermits(1)(
        Ref.get(configMapRef).pipe(
          Effect.flatMap((configMap) => reconcileWithR(configMap, new Set(instanceIds))),
          Effect.provideContext(driverContext),
        ),
      ),
  };

  return { registry, mutator };
});

export const layer = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
}): Layer.Layer<
  ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  never,
  R | SecretResolver.SecretResolver
> =>
  Layer.effectContext(
    makeProviderInstanceRegistry(input).pipe(
      Effect.map(({ registry, mutator }) =>
        Context.make(ProviderInstanceRegistry, registry).pipe(
          Context.add(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator, mutator),
        ),
      ),
    ),
  ) as Layer.Layer<
    ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
    never,
    R | SecretResolver.SecretResolver
  >;
