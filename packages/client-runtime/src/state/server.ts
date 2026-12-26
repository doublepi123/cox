import {
  applyWorkflowRunsUpdate,
  type WorkflowRunsSnapshot,
  type EnvironmentId,
  type ProjectId,
  ProviderInstanceId,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerFeatureFlags,
  type ServerLifecycleLegacyThreadMigrationPayload,
  type ServerLifecycleWelcomePayload,
  type ServerProviderWorkspaceSnapshot,
  TrimmedNonEmptyString,
  resolveProviderInstanceEnabled,
  canReclaimDatabase,
  shouldRecommendDatabaseCompaction,
  USAGE_CONTRACT_VERSION,
  UsageSummary,
  type UsageSummaryInput,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  KEYBINDINGS_DEFAULTS_DIGEST,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";
import type { ConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { workflowRunRefreshKey } from "../workflows.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as Persistence from "../platform/persistence.ts";
import { resolveProviderSkillSourceKind } from "../providerSkills.ts";
import { runCachePersistence } from "./cachePersistence.ts";
import { persistQuery, type QueryPersistence } from "./queryPersistence.ts";
import { sameData } from "./sameData.ts";
import {
  request,
  requestGuarded,
  runStream,
  subscribe,
  subscribeDynamicWithSession,
  type EnvironmentRpcInput,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { followStreamInEnvironment } from "./runtime.ts";
import { bumpMcpGatewayRevision, mcpGatewayRevision } from "./mcpGatewayRevision.ts";
import {
  applyServerConfigProjection,
  reuseUnchanged,
  type ServerConfigProjection,
  withoutEnvironmentThemes,
} from "./serverConfigProjection.ts";

export type { ServerConfigProjection } from "./serverConfigProjection.ts";

export function diagnosticsHistorySinceTimestamp(
  previous: Option.Option<{
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly retainedSampleCount: number;
    readonly buckets: ReadonlyArray<{ readonly startedAt: DateTime.Utc }>;
  }>,
  input: { readonly sinceTimestamp?: number | undefined },
): number | undefined {
  if (input.sinceTimestamp !== undefined || Option.isNone(previous)) {
    return undefined;
  }
  const prev = previous.value;
  // A failed native read returns zero-filled buckets with no samples. Request full history next
  // so recovered samples backfill those buckets instead of only the incremental tail.
  if (
    !(prev.retainedSampleCount > 0) ||
    !Array.isArray(prev.buckets) ||
    prev.buckets.length === 0 ||
    typeof prev.windowMs !== "number" ||
    typeof prev.bucketMs !== "number"
  ) {
    return undefined;
  }
  const lastBucket = prev.buckets[prev.buckets.length - 1];
  if (lastBucket === undefined || !DateTime.isDateTime(lastBucket.startedAt)) {
    return undefined;
  }
  const ms = DateTime.toEpochMillis(lastBucket.startedAt);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
}

function alignedDiagnosticsBucketStart(ms: number, bucketMs: number): number {
  return Math.floor(ms / bucketMs) * bucketMs;
}

export function mergeIncrementalDiagnosticsBuckets<
  Bucket extends { readonly startedAt: DateTime.Utc; readonly endedAt: DateTime.Utc },
>(
  previous: Option.Option<{
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly buckets: ReadonlyArray<Bucket>;
  }>,
  incoming: {
    readonly readAt: DateTime.Utc;
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly buckets: ReadonlyArray<Bucket>;
    readonly incremental?: boolean | undefined;
  },
): ReadonlyArray<Bucket> | null {
  if (
    incoming.incremental !== true ||
    Option.isNone(previous) ||
    !Array.isArray(previous.value.buckets) ||
    !Array.isArray(incoming.buckets) ||
    !DateTime.isDateTime(incoming.readAt) ||
    typeof incoming.windowMs !== "number" ||
    typeof incoming.bucketMs !== "number" ||
    incoming.bucketMs <= 0
  ) {
    return null;
  }
  const prev = previous.value;
  if (prev.windowMs !== incoming.windowMs || prev.bucketMs !== incoming.bucketMs) {
    return null;
  }
  const readAtMs = DateTime.toEpochMillis(incoming.readAt);
  const windowStartMs = readAtMs - incoming.windowMs;
  const bucketMs = incoming.bucketMs;

  const mergedBySlot = new Map<number, Bucket>();
  for (const bucket of incoming.buckets) {
    if (!DateTime.isDateTime(bucket.startedAt) || !DateTime.isDateTime(bucket.endedAt)) {
      return null;
    }
    const startMs = DateTime.toEpochMillis(bucket.startedAt);
    const endMs = DateTime.toEpochMillis(bucket.endedAt);
    if (startMs < windowStartMs || endMs <= startMs || endMs > readAtMs) {
      return null;
    }
    mergedBySlot.set(alignedDiagnosticsBucketStart(startMs, bucketMs), bucket);
  }

  // Only retain prior buckets fully inside [windowStartMs, readAtMs]; any bucket starting before
  // windowStartMs holds expired samples and must come recomputed from `incoming` (or a full read).
  for (const bucket of prev.buckets) {
    if (!DateTime.isDateTime(bucket.startedAt) || !DateTime.isDateTime(bucket.endedAt)) {
      continue;
    }
    const startMs = DateTime.toEpochMillis(bucket.startedAt);
    const endMs = DateTime.toEpochMillis(bucket.endedAt);
    if (startMs < windowStartMs || endMs <= startMs || endMs > readAtMs) {
      continue;
    }
    const slot = alignedDiagnosticsBucketStart(startMs, bucketMs);
    if (!mergedBySlot.has(slot)) {
      mergedBySlot.set(slot, bucket);
    }
  }

  const merged = [...mergedBySlot.values()].sort(
    (left, right) =>
      DateTime.toEpochMillis(left.startedAt) - DateTime.toEpochMillis(right.startedAt),
  );
  if (merged.length === 0) {
    return null;
  }
  if (
    DateTime.toEpochMillis(merged[0]!.startedAt) !== windowStartMs ||
    DateTime.toEpochMillis(merged[merged.length - 1]!.endedAt) !== readAtMs
  ) {
    return null;
  }
  for (let index = 1; index < merged.length; index += 1) {
    if (
      DateTime.toEpochMillis(merged[index - 1]!.endedAt) !==
      DateTime.toEpochMillis(merged[index]!.startedAt)
    ) {
      return null;
    }
  }
  return merged;
}

export function hydrateUsageSummary(reply: UsageSummary, base: UsageSummary | null): UsageSummary {
  if (
    reply.notModified !== true ||
    base === null ||
    reply.revision === undefined ||
    base.revision !== reply.revision
  ) {
    return reply;
  }
  const hydrated = { ...reply, buckets: base.buckets };
  delete hydrated.notModified;
  return hydrated;
}

const cachedConfigSnapshotEvent = (config: ServerConfig): ServerConfigStreamEvent => ({
  version: 1,
  type: "snapshot",
  config,
});

export interface ServerConfigSubscriptionOptions {
  readonly omitKeybindings?: boolean;
  readonly keybindingsOverridesOnly?: boolean;
  readonly sparseSettings?: boolean;
  readonly environmentThemes?: boolean | ((target: ConnectionTarget) => boolean);
  readonly usageLimitSources?: boolean;
  readonly hostPressure?: boolean;
  readonly usageLimitsCommand?: boolean;
  readonly providerCatalogsOnDemand?: boolean;
  readonly modelCapabilityProfiles?: boolean;
}

// Configs are JSON-shaped. Missing and undefined object fields persist identically.
function sameCacheValue(previous: unknown, next: unknown): boolean {
  if (previous === next) return true;
  if (
    previous === null ||
    next === null ||
    typeof previous !== "object" ||
    typeof next !== "object"
  ) {
    return false;
  }
  if (Array.isArray(previous) || Array.isArray(next)) {
    if (!Array.isArray(previous) || !Array.isArray(next) || previous.length !== next.length) {
      return false;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!sameCacheValue(previous[index], next[index])) return false;
    }
    return true;
  }
  if (
    Object.getPrototypeOf(previous) !== Object.prototype ||
    Object.getPrototypeOf(next) !== Object.prototype
  ) {
    return false;
  }
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  return (
    Object.keys(before).every((key) =>
      sameCacheValue(before[key], Object.hasOwn(after, key) ? after[key] : undefined),
    ) && Object.keys(after).every((key) => Object.hasOwn(before, key) || after[key] === undefined)
  );
}

export const makeEnvironmentServerConfigState = Effect.fn("EnvironmentServerConfigState.make")(
  function* (subscription: ServerConfigSubscriptionOptions) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const cache = yield* Persistence.EnvironmentCacheStore;
    const environmentId = supervisor.target.environmentId;
    const cachedConfig = yield* cache.loadServerConfig(environmentId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not load cached server configuration.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(error),
          }),
          Effect.as(Option.none<ServerConfig>()),
        ),
      ),
    );
    const state = yield* SubscriptionRef.make<Option.Option<ServerConfigProjection>>(
      Option.map(cachedConfig, (cached) => ({
        config: withoutEnvironmentThemes(cached),
        latestEvent: cachedConfigSnapshotEvent(withoutEnvironmentThemes(cached)),
        source: "cache" as const,
      })),
    );
    const persistence = yield* Queue.sliding<ServerConfig>(1);
    const pendingPersistence = yield* Ref.make<Option.Option<ServerConfig>>(Option.none());
    let lastPersisted = Option.getOrUndefined(cachedConfig);

    const persist = Effect.fn("EnvironmentServerConfigState.persist")(function* (
      config: ServerConfig,
    ) {
      // A cached stall would read as a fresh freeze on the next launch.
      const {
        environmentThemes: _themes,
        usageLimitSources: _sources,
        hostPressure: _pressure,
        lastEventLoopStall: _stall,
        ...cacheable
      } = config;
      if (lastPersisted !== undefined && sameCacheValue(lastPersisted, cacheable)) {
        return true;
      }
      const saved = yield* cache.saveServerConfig(environmentId, cacheable).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Could not persist cached server configuration.").pipe(
            Effect.annotateLogs({
              environmentId,
              ...safeErrorLogAttributes(error),
            }),
            Effect.as(false),
          ),
        ),
      );
      if (saved) lastPersisted = cacheable;
      return saved;
    });

    const persistPending = Effect.fn("EnvironmentServerConfigState.persistPending")(function* (
      config: ServerConfig,
    ) {
      if (!(yield* persist(config))) {
        return;
      }
      yield* Ref.update(pendingPersistence, (pending) =>
        Option.isSome(pending) && pending.value === config ? Option.none() : pending,
      );
    });

    yield* Effect.addFinalizer(() =>
      Ref.get(pendingPersistence).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (config) => persist(config).pipe(Effect.asVoid),
          }),
        ),
      ),
    );

    yield* runCachePersistence(persistence, persistPending).pipe(Effect.forkScoped);

    const keybindingsOverridesOnly =
      subscription.omitKeybindings !== true && subscription.keybindingsOverridesOnly === true;
    const environmentThemes =
      typeof subscription.environmentThemes === "function"
        ? subscription.environmentThemes(supervisor.target)
        : subscription.environmentThemes === true;
    yield* subscribe(WS_METHODS.subscribeServerConfig, {
      ...(subscription.omitKeybindings === true ? { omitKeybindings: true } : {}),
      ...(keybindingsOverridesOnly
        ? {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
          }
        : {}),
      ...(subscription.sparseSettings === true
        ? { sparseSettings: true, settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST }
        : {}),
      ...(environmentThemes ? { environmentThemes: true } : {}),
      ...(subscription.usageLimitSources === true ? { usageLimitSources: true } : {}),
      ...(subscription.hostPressure === true ? { hostPressure: true } : {}),
      ...(subscription.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
      ...(subscription.providerCatalogsOnDemand === true ? { providerCatalogsOnDemand: true } : {}),
      ...(subscription.modelCapabilityProfiles === true ? { modelCapabilityProfiles: true } : {}),
    }).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const next = applyServerConfigProjection(yield* SubscriptionRef.get(state), event);
          if (Option.isNone(next)) {
            return;
          }
          yield* Ref.set(pendingPersistence, Option.some(next.value.config));
          yield* SubscriptionRef.set(state, next);
          yield* Queue.offer(persistence, next.value.config);
        }),
      ),
      Effect.forkScoped,
    );

    return state;
  },
);

function serverConfigStateChanges(
  environmentId: EnvironmentId,
  subscription: ServerConfigSubscriptionOptions,
) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerConfigState(subscription).pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(
            Stream.filterMap((projection) =>
              Option.match(projection, {
                onNone: () => Result.failVoid,
                onSome: (value) => Result.succeed(value),
              }),
            ),
          ),
        ),
      ),
    ),
  );
}

export interface EnvironmentServerWelcomeState {
  readonly currentSession: RpcSession | null;
  readonly welcomeSession: RpcSession | null;
  readonly welcome: ServerLifecycleWelcomePayload | null;
}

interface EnvironmentServerLifecycleState extends EnvironmentServerWelcomeState {
  readonly legacyThreadMigration: Option.Option<ServerLifecycleLegacyThreadMigrationPayload>;
}

const EMPTY_SERVER_LIFECYCLE_STATE: EnvironmentServerLifecycleState = {
  currentSession: null,
  welcomeSession: null,
  welcome: null,
  legacyThreadMigration: Option.none(),
};

export function applyServerLifecycleEvent(
  current: EnvironmentServerLifecycleState,
  session: RpcSession,
  event: {
    readonly type: "welcome" | "ready" | "legacyThreadMigration";
    readonly payload: unknown;
  },
): EnvironmentServerLifecycleState {
  if (current.currentSession !== session) return current;
  switch (event.type) {
    case "welcome":
      return {
        ...current,
        welcomeSession: session,
        welcome: event.payload as ServerLifecycleWelcomePayload,
      };
    case "ready":
      return current;
    case "legacyThreadMigration":
      return {
        ...current,
        legacyThreadMigration: Option.some(
          event.payload as ServerLifecycleLegacyThreadMigrationPayload,
        ),
      };
  }
}

export function resolveServerWelcomeState(
  state: EnvironmentServerWelcomeState,
): ServerLifecycleWelcomePayload | null {
  return state.currentSession === state.welcomeSession ? state.welcome : null;
}

export const makeEnvironmentServerWelcomeState = Effect.fn("EnvironmentServerLifecycleState.make")(
  function* () {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const initialSession = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
    const state = yield* SubscriptionRef.make<EnvironmentServerLifecycleState>({
      ...EMPTY_SERVER_LIFECYCLE_STATE,
      currentSession: initialSession,
    });

    const updateWithCurrentSession = Effect.fn(
      "EnvironmentServerLifecycleState.updateWithCurrentSession",
    )(function* (
      update: (
        current: EnvironmentServerLifecycleState,
        currentSession: RpcSession | null,
      ) => EnvironmentServerLifecycleState,
    ) {
      return yield* SubscriptionRef.modifyEffect(state, (current) =>
        SubscriptionRef.get(supervisor.session).pipe(
          Effect.map(
            (latestSession) =>
              [undefined, update(current, Option.getOrNull(latestSession))] as const,
          ),
        ),
      );
    });

    yield* SubscriptionRef.changes(supervisor.session).pipe(
      Stream.runForEach(() =>
        updateWithCurrentSession((current, currentSession) =>
          current.currentSession === currentSession ? current : { ...current, currentSession },
        ),
      ),
      Effect.forkScoped,
    );

    yield* subscribeDynamicWithSession(
      WS_METHODS.subscribeServerLifecycle,
      Effect.fn("EnvironmentServerLifecycleState.makeSubscribeInput")(function* (session) {
        yield* updateWithCurrentSession((current, currentSession) =>
          currentSession === session
            ? {
                ...current,
                currentSession,
                welcomeSession: session,
                welcome: null,
              }
            : current.currentSession === currentSession
              ? current
              : { ...current, currentSession },
        );
        return {};
      }),
    ).pipe(
      Stream.runForEach(([session, event]) =>
        updateWithCurrentSession((current, currentSession) =>
          applyServerLifecycleEvent(
            current.currentSession === currentSession ? current : { ...current, currentSession },
            session,
            event,
          ),
        ),
      ),
      Effect.forkScoped,
    );

    return state;
  },
);

function serverLifecycleStateChanges(environmentId: EnvironmentId) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerWelcomeState().pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(Stream.changesWith((a, b) => a === b)),
        ),
      ),
    ),
  );
}

function mapLifecycleResult<A, E>(
  result: AsyncResult.AsyncResult<EnvironmentServerLifecycleState, E>,
  select: (state: EnvironmentServerLifecycleState) => A | null,
): AsyncResult.AsyncResult<A, E> {
  return AsyncResult.flatMap(result, (state): AsyncResult.AsyncResult<A, E> => {
    const value = select(state);
    if (value === null) return AsyncResult.initial(result.waiting);
    return result._tag === "Success"
      ? AsyncResult.success(value, result)
      : AsyncResult.success(value, { waiting: result.waiting });
  });
}

/** Whether an environment's server turned on a feature flag; unset flags and unloaded configs are off. */
export function hasFeatureFlag(
  config: Pick<ServerConfig, "featureFlags"> | null | undefined,
  flag: keyof ServerFeatureFlags,
): boolean {
  return config?.featureFlags?.[flag] === true;
}

export function resolveServerConfigValue(
  projection: ServerConfigProjection | null,
  initialConfig: ServerConfig | null,
): ServerConfig | null {
  if (
    projection?.source === "live" &&
    (initialConfig === null ||
      projection.config.environment.serverVersion === initialConfig.environment.serverVersion)
  ) {
    return projection.config;
  }
  return initialConfig ?? projection?.config ?? null;
}

type ServerProviderEntry = ServerConfig["providers"][number];

/**
 * The provider-wide fields a workspace snapshot builds on. A live session, a sign-out, or a
 * /usage-limits change shows up here, so a snapshot fetched before it no longer applies.
 */
const snapshotBasis = (provider: ServerProviderEntry | undefined) =>
  provider && {
    enabled: provider.enabled,
    slashCommands: provider.slashCommands,
    skills: provider.skills,
  };

interface FetchedWorkspaceSnapshot {
  readonly instanceId: ProviderInstanceId;
  readonly snapshot: ServerProviderWorkspaceSnapshot;
  readonly basis: ReturnType<typeof snapshotBasis>;
}

const MAX_FETCHED_WORKSPACE_SNAPSHOTS = 32;

/**
 * Servers with `providerWorkspaceSnapshotsOnDemand` leave per-cwd snapshots out of the config,
 * so the ones this client fetched are merged back in. Older servers send every snapshot and
 * their drops, so their config is used as is.
 */
export function withFetchedWorkspaceSnapshots(
  config: ServerConfig,
  fetched: ReadonlyArray<FetchedWorkspaceSnapshot>,
): ServerConfig {
  if (
    fetched.length === 0 ||
    config.environment.capabilities.providerWorkspaceSnapshotsOnDemand !== true
  ) {
    return config;
  }
  return {
    ...config,
    providers: config.providers.map((provider) => {
      // A dropped snapshot reads as lost, and the composer fetches it again.
      const own = fetched.filter(
        (entry) =>
          entry.instanceId === provider.instanceId &&
          Equal.equals(entry.basis, snapshotBasis(provider)),
      );
      return own.length === 0
        ? provider
        : { ...provider, workspaceSnapshots: own.map((entry) => entry.snapshot) };
    }),
  };
}

export function recordFetchedWorkspaceSnapshot(
  current: ReadonlyArray<FetchedWorkspaceSnapshot>,
  input: { readonly instanceId: ProviderInstanceId; readonly cwd: string; readonly fresh: boolean },
  providers: ServerConfig["providers"],
  configProvider: ServerProviderEntry | undefined,
): ReadonlyArray<FetchedWorkspaceSnapshot> {
  const basis = snapshotBasis(configProvider);
  const snapshot = providers
    .find((provider) => provider.instanceId === input.instanceId)
    ?.workspaceSnapshots?.find((candidate) => candidate.cwd === input.cwd);
  const stored = current.find(
    (entry) => entry.instanceId === input.instanceId && entry.snapshot.cwd === input.cwd,
  );
  // A cached answer from the server would otherwise re-render every config reader.
  if (
    !input.fresh &&
    snapshot &&
    stored &&
    Equal.equals(stored.snapshot, snapshot) &&
    Equal.equals(stored.basis, basis)
  ) {
    return current;
  }
  // A fresh scan drops the cwd's snapshots for every provider, as the server does.
  const kept = current.filter(
    (entry) =>
      entry.snapshot.cwd !== input.cwd || (!input.fresh && entry.instanceId !== input.instanceId),
  );
  if (!snapshot) return kept.length === current.length ? current : kept;
  return [...kept, { instanceId: input.instanceId, snapshot, basis }].slice(
    -MAX_FETCHED_WORKSPACE_SNAPSHOTS,
  );
}

/**
 * The personal skills one provider instance listed in this client's newest folder scan, by name
 * only. Sent messages keep their chips with these while a folder has no scan of its own, which
 * is every folder after a restart. A folder can override a personal skill, so the description
 * and the file wait for that folder's scan.
 */
const RetainedSkillMentions = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** When the server ran the scan these names come from. It answers from older scans too. */
  checkedAt: Schema.String,
  skills: Schema.Array(Schema.Struct({ name: TrimmedNonEmptyString })),
});
export type RetainedSkillMentions = typeof RetainedSkillMentions.Type;

const skillMentionsPersistence = persistQuery(Schema.Array(RetainedSkillMentions));
const SKILL_MENTIONS_KEY = "provider-skill-mentions";
const EMPTY_SKILL_MENTIONS: ReadonlyArray<RetainedSkillMentions> = [];

const comparablePath = (pathValue: string) => pathValue.replaceAll("\\", "/").toLowerCase();

export function recordSkillMentions(
  current: ReadonlyArray<RetainedSkillMentions>,
  instanceId: ProviderInstanceId,
  scanned: ServerProviderWorkspaceSnapshot,
): ReadonlyArray<RetainedSkillMentions> {
  // The server reuses a folder's scan for a while, so a reply can be older than what is held.
  const held = current.find((entry) => entry.instanceId === instanceId);
  if (held !== undefined && !(Date.parse(scanned.checkedAt) > Date.parse(held.checkedAt))) {
    return current;
  }
  // A config or plugin directory given relative to the folder reports user scope from inside it.
  const folders = [scanned.cwd, scanned.fallbackCwd].flatMap((folder) =>
    folder === undefined ? [] : [`${comparablePath(folder).replace(/\/+$/, "")}/`],
  );
  const names = new Set<string>();
  for (const skill of scanned.skills) {
    const kind = resolveProviderSkillSourceKind(skill);
    const skillPath = comparablePath(skill.path);
    if (
      (kind === "personal" || kind === "system") &&
      !folders.some((folder) => skillPath.startsWith(folder))
    ) {
      names.add(skill.name);
    }
  }
  return [
    ...current.filter((entry) => entry.instanceId !== instanceId),
    { instanceId, checkedAt: scanned.checkedAt, skills: Array.from(names, (name) => ({ name })) },
  ];
}

const USAGE_STALE_TIME_MS = 2 * 60_000;
const USAGE_IDLE_TTL_MS = 30 * 60_000;
const USAGE_MAX_STALE_MS = 60_000;

const baseUsageSummaryPersistence = persistQuery(UsageSummary);
const isHourlyUsagePersistenceKey = (key: string) => key.includes('"resolution":"hour"');
const usageSummaryPersistence: QueryPersistence<UsageSummary> = {
  load: (environmentId, key) =>
    isHourlyUsagePersistenceKey(key)
      ? Effect.succeedNone
      : baseUsageSummaryPersistence
          .load(environmentId, key)
          .pipe(
            Effect.map(
              Option.filter(
                (summary) =>
                  summary.contractVersion === USAGE_CONTRACT_VERSION &&
                  summary.notModified !== true,
              ),
            ),
          ),
  save: (environmentId, key, value) =>
    isHourlyUsagePersistenceKey(key) ||
    value.notModified === true ||
    value.sources.some((source) => source.refreshing === true)
      ? Effect.void
      : baseUsageSummaryPersistence.save(environmentId, key, value),
};

const agentMcpServersOffWriting = new Map<EnvironmentId, ReadonlyArray<string>>();

/**
 * Settings arrays are replaced whole and the settings stream lags a write, so each turn-off or
 * turn-on builds on this client's previous write until it settles. Another device can still race.
 */
export async function writeAgentMcpServerOff<A>(
  environmentId: EnvironmentId,
  current: ReadonlyArray<string>,
  change: { readonly server: string; readonly off: boolean },
  write: (disabledAgentMcpServers: ReadonlyArray<string>) => Promise<A>,
): Promise<A> {
  const base = agentMcpServersOffWriting.get(environmentId) ?? current;
  const others = base.filter((name) => name !== change.server);
  const next = change.off ? [...others, change.server] : others;
  agentMcpServersOffWriting.set(environmentId, next);
  try {
    return await write(next);
  } finally {
    if (agentMcpServersOffWriting.get(environmentId) === next) {
      agentMcpServersOffWriting.delete(environmentId);
    }
  }
}

export function createServerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E
  >,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
    readonly omitKeybindings?: boolean;
    readonly keybindingsOverridesOnly?: boolean;
    readonly sparseSettings?: boolean;
    readonly environmentThemes?: ServerConfigSubscriptionOptions["environmentThemes"];
    readonly usageLimitSources?: boolean;
    readonly hostPressure?: boolean;
    readonly usageLimitsCommand?: boolean;
    readonly providerCatalogsOnDemand?: boolean;
    readonly modelCapabilityProfiles?: boolean;
  },
) {
  const configScheduler = createAtomCommandScheduler();
  // A manual Refresh holds its own query's reads until new rates land, then forces them past the
  // server's scan reuse until it settles. Reads of other windows or registries are untouched.
  const usageRefreshes = new WeakMap<
    AtomRegistry.AtomRegistry,
    Map<string, { readonly ready: Deferred.Deferred<boolean>; readonly done: Promise<void> }>
  >();
  const usageRefreshKey = (environmentId: EnvironmentId, input: UsageSummaryInput) =>
    JSON.stringify([environmentId, input]);

  const configConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const requestKeybindingsOverridesOnly =
    options.omitKeybindings !== true && options.keybindingsOverridesOnly === true;
  const configProjectionFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(
        serverConfigStateChanges(environmentId, {
          ...(options.omitKeybindings === true ? { omitKeybindings: true } : {}),
          ...(requestKeybindingsOverridesOnly ? { keybindingsOverridesOnly: true } : {}),
          ...(options.sparseSettings === true ? { sparseSettings: true } : {}),
          ...(options.environmentThemes === undefined
            ? {}
            : { environmentThemes: options.environmentThemes }),
          ...(options.usageLimitSources === true ? { usageLimitSources: true } : {}),
          ...(options.hostPressure === true ? { hostPressure: true } : {}),
          ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
          ...(options.providerCatalogsOnDemand === true ? { providerCatalogsOnDemand: true } : {}),
          ...(options.modelCapabilityProfiles === true ? { modelCapabilityProfiles: true } : {}),
        }),
      )
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:config-projection:${environmentId}`),
      ),
  );
  const configProjection = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerConfig>;
  }) => configProjectionFamily(target.environmentId);
  const fetchedWorkspaceSnapshotsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<FetchedWorkspaceSnapshot>>([]).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:server:fetched-workspace-snapshots:${environmentId}`),
    ),
  );
  const storedSkillMentionsAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(
        skillMentionsPersistence
          .load(environmentId, SKILL_MENTIONS_KEY)
          .pipe(Effect.map(Option.getOrElse(() => EMPTY_SKILL_MENTIONS))),
      )
      .pipe(Atom.keepAlive),
  );
  const recordedSkillMentionsAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<RetainedSkillMentions> | null>(null).pipe(Atom.keepAlive),
  );
  /** Skill names kept from this client's folder scans, restored from the last launch. */
  const skillMentionsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(recordedSkillMentionsAtom(environmentId)) ??
        AsyncResult.getOrElse(
          get(storedSkillMentionsAtom(environmentId)),
          () => EMPTY_SKILL_MENTIONS,
        ),
    ).pipe(Atom.withLabel(`environment-data:server:skill-mentions:${environmentId}`)),
  );
  const emptyConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
    Atom.withLabel("environment-data:server:config:empty"),
  );
  const configValueAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) {
      return emptyConfigAtom;
    }
    let previousProviders: ServerConfig["providers"] | undefined;
    return Atom.make((get): ServerConfig | null => {
      const projection = AsyncResult.getOrElse(
        get(configProjection({ environmentId, input: {} })),
        () => null,
      );
      const config = resolveServerConfigValue(
        projection,
        get(options.initialConfigValueAtom(environmentId)),
      );
      if (config === null) return null;
      const merged = withFetchedWorkspaceSnapshots(
        config,
        get(fetchedWorkspaceSnapshotsAtom(environmentId)),
      );
      if (merged === config) return config;
      // Keep provider identities stable across config events; the projection already reuses the rest.
      previousProviders = reuseUnchanged(previousProviders, merged.providers);
      return { ...merged, providers: previousProviders };
    }).pipe(Atom.withLabel(`environment-data:server:config:${environmentId}`));
  });
  const settingsValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.settings ?? null).pipe(
      Atom.withLabel(`environment-data:server:settings:${environmentId}`),
    ),
  );
  const usagePricesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const overrides = get(settingsValueAtom(environmentId))?.usagePriceOverrides ?? {};
      // Only changed prices should trigger another transcript scan. Settings
      // snapshots can recreate the same mapping in a different property order.
      return JSON.stringify(
        Object.keys(overrides)
          .sort()
          .map((model) => {
            const price = overrides[model]!;
            return [
              model,
              price.inputCostPerMillionTokens,
              price.outputCostPerMillionTokens,
              price.cacheReadCostPerMillionTokens,
              price.cacheWriteCostPerMillionTokens,
            ];
          }),
      );
    }).pipe(Atom.withLabel(`environment-data:server:usage-prices:${environmentId}`)),
  );
  const usageScanSettingsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      const aliases = settings?.usageModelAliases ?? {};
      const instances = settings?.providerInstances ?? {};
      return JSON.stringify([
        get(usagePricesAtom(environmentId)),
        Object.keys(aliases)
          .sort()
          .map((model) => [model, aliases[model]]),
        // The server scans only enabled instances whose usage access is allowed.
        Object.entries(instances)
          .map(([id, instance]) => [
            id,
            resolveProviderInstanceEnabled(instance),
            instance.usageAccess,
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ]);
    }).pipe(Atom.withLabel(`environment-data:server:usage-scan-settings:${environmentId}`)),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null).pipe(
      Atom.withLabel(`environment-data:server:providers:${environmentId}`),
    ),
  );
  // Changes only when what `tools.list` reads does: MCP/skill settings or providers' skill scans.
  const toolsListInputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      const providers = get(providersValueAtom(environmentId));
      return {
        mcpServers: settings?.mcpServers ?? null,
        disabledSkills: settings?.disabledSkills ?? null,
        projectToolOverrides:
          settings === null
            ? null
            : Object.fromEntries(
                Object.entries(settings.projectSettingsOverrides).flatMap(([projectId, override]) =>
                  override.mcpServers === undefined && override.disabledSkills === undefined
                    ? []
                    : [
                        [
                          projectId,
                          {
                            mcpServers: override.mcpServers,
                            disabledSkills: override.disabledSkills,
                          },
                        ],
                      ],
                ),
              ),
        providers:
          providers?.map((provider) => ({
            instanceId: provider.instanceId,
            enabled: provider.enabled,
            skills: provider.skills,
            workspaceSnapshots: provider.workspaceSnapshots?.map((snapshot) => ({
              cwd: snapshot.cwd,
              skills: snapshot.skills,
            })),
          })) ?? null,
      };
    }).pipe(Atom.withEquality(sameData)),
  );
  const mcpGatewayInputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      return {
        mcpServers: settings?.mcpServers ?? null,
        secretProviders: settings?.secretProviders ?? null,
        revision: get(mcpGatewayRevision(environmentId)),
      };
    }).pipe(Atom.withEquality(sameData)),
  );
  /** A project's own servers on top: an agent can add or remove one while Settings shows them. */
  const projectMcpGatewayInputs = Atom.family((key: string) => {
    const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId];
    return Atom.make((get) => ({
      environment: get(mcpGatewayInputs(environmentId)),
      mcpServers:
        get(settingsValueAtom(environmentId))?.projectSettingsOverrides[projectId]?.mcpServers ??
        null,
    })).pipe(Atom.withEquality(sameData));
  });
  const mcpServerIconInputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const servers = get(settingsValueAtom(environmentId))?.mcpServers ?? {};
      const addresses = Object.entries(servers)
        .map(([name, config]) =>
          config.transport.type === "http" ? `${name} ${config.transport.url}` : name,
        )
        .sort()
        .join("\n");
      return `${get(mcpGatewayRevision(environmentId))}\n${addresses}`;
    }),
  );
  const bumpMcpGateway = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => bumpMcpGatewayRevision(registry, environmentId));
  const lifecycleStateFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(serverLifecycleStateChanges(environmentId), {
        initialValue: EMPTY_SERVER_LIFECYCLE_STATE,
      })
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:lifecycle-state:${environmentId}`),
      ),
  );
  const welcomeFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), resolveServerWelcomeState),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:welcome:${environmentId}`),
    ),
  );
  const legacyThreadMigrationFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), (state) =>
        Option.getOrNull(state.legacyThreadMigration),
      ),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:legacy-thread-migration:${environmentId}`),
    ),
  );
  const databaseStorage = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:database-storage",
    tag: WS_METHODS.serverGetDatabaseStorage,
    idleTtlMs: 0,
  });
  const reclaimDatabaseSpace = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:reclaim-database-space",
    tag: WS_METHODS.serverReclaimDatabaseSpace,
    concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
  });
  // Keyed by a JSON array of environment ids so one notice can list every machine.
  const databaseCompactionRecommendations = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: databaseStorage({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources
        .flatMap(({ environmentId, atom }) => {
          const result = get(atom);
          return result._tag === "Success" &&
            result.value !== null &&
            shouldRecommendDatabaseCompaction(result.value)
            ? [
                {
                  environmentId,
                  status: result.value,
                  /** This client can start the repair. Otherwise the user runs the command. */
                  reclaimable:
                    canReclaimDatabase(result.value) &&
                    get(reclaimDatabaseSpace.permissionAtom(environmentId)),
                },
              ]
            : [];
        })
        .sort((left, right) => right.status.reclaimableBytes - left.status.reclaimableBytes),
    ).pipe(
      Atom.withLabel(
        `environment-data:server:database-compaction-recommendations:${environmentIdsKey}`,
      ),
    );
  });
  const workflowsLive = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:workflows:live",
    // Asks for what changed after the first list; a server older than that sends whole lists.
    subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.workflowsSubscribe>) =>
      subscribe(WS_METHODS.workflowsSubscribe, { ...input, changes: true }).pipe(
        Stream.mapAccum(
          (): WorkflowRunsSnapshot | undefined => undefined,
          (snapshot, update) => {
            const next = applyWorkflowRunsUpdate(snapshot, update);
            return [next, [next]] as const;
          },
        ),
      ),
  });
  const liveWorkflowSnapshot = (environmentId: EnvironmentId) => {
    const live = workflowsLive({ environmentId, input: {} });
    return (get: Atom.AtomContext) => Option.getOrUndefined(AsyncResult.value(get(live)));
  };
  // Keyed by a JSON array of environment ids, like the compaction notice, to read them as one.
  const workflowsLiveAcross = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: workflowsLive({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
    ).pipe(Atom.withLabel(`environment-data:server:workflows:live-across:${environmentIdsKey}`));
  });
  // One change of a run or file at a time per target, so a double click does not act twice.
  const workflowRunConcurrency = {
    mode: "singleFlight" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { runId: string } }) =>
      JSON.stringify([environmentId, input.runId]),
  };
  const workflowDefinitionScheduler = createAtomCommandScheduler();
  const workflowDefinitionConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { name: string } }) =>
      JSON.stringify([environmentId, input.name]),
  };
  const welcome = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => welcomeFamily(target.environmentId);
  const legacyThreadMigration = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => legacyThreadMigrationFamily(target.environmentId);
  const updateSettings = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:update-settings",
    tag: WS_METHODS.serverUpdateSettings,
    scheduler: configScheduler,
    concurrency: configConcurrency,
    execute: (input) => {
      const requestSparse =
        input.sparseResult ?? (options.sparseSettings === true ? true : undefined);
      return requestGuarded(
        WS_METHODS.serverUpdateSettings,
        requestSparse === true
          ? {
              ...input,
              sparseResult: true,
              settingsDefaultsDigest:
                input.settingsDefaultsDigest ?? SERVER_SETTINGS_DEFAULTS_DIGEST,
            }
          : input,
      );
    },
  });

  return {
    configValueAtom,
    skillMentionsAtom,
    runStorageCleanup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:run-storage-cleanup",
      tag: WS_METHODS.serverRunStorageCleanup,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    prepareTriage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:prepare-triage",
      tag: WS_METHODS.serverPrepareTriage,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    omoMemoryList: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:omo-memory-list",
      tag: WS_METHODS.omoMemoryList,
    }),
    omoMemoryRead: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:omo-memory-read",
      tag: WS_METHODS.omoMemoryRead,
    }),
    omoMemoryWrite: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:omo-memory-write",
      tag: WS_METHODS.omoMemoryWrite,
    }),
    databaseStorage,
    databaseCompactionRecommendations,
    reclaimDatabaseSpace,
    storageCleanupReport: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:storage-cleanup-report",
      tag: WS_METHODS.serverGetStorageCleanupReport,
      idleTtlMs: 0,
    }),
    settingsValueAtom,
    providersValueAtom,
    /** A thread's MCP servers and skills; `enabled` reads its overrides as of the last fetch. */
    toolsList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:tools-list",
      tag: WS_METHODS.toolsList,
      refreshTrigger: ({ environmentId }) => toolsListInputs(environmentId),
    }),
    mcpGatewayServers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:mcp-gateway-servers",
      tag: WS_METHODS.mcpGatewayServers,
      refreshTrigger: ({ environmentId, input }) =>
        input.projectId === undefined
          ? mcpGatewayInputs(environmentId)
          : projectMcpGatewayInputs(JSON.stringify([environmentId, input.projectId])),
    }),
    mcpServerIcons: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:mcp-server-icons",
      tag: WS_METHODS.mcpServerIcons,
      refreshTrigger: ({ environmentId }) => mcpServerIconInputs(environmentId),
    }),
    agentMcpServers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:agent-mcp-servers",
      tag: WS_METHODS.toolsAgentMcpServers,
    }),
    mcpGatewaySignInStart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-gateway-sign-in-start",
      tag: WS_METHODS.mcpGatewaySignInStart,
    }),
    mcpGatewaySignInComplete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-gateway-sign-in-complete",
      tag: WS_METHODS.mcpGatewaySignInComplete,
      onSuccess: ({ environmentId }, registry) => bumpMcpGateway(registry, environmentId),
    }),
    mcpGatewaySignOut: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-gateway-sign-out",
      tag: WS_METHODS.mcpGatewaySignOut,
      onSuccess: ({ environmentId }, registry) => bumpMcpGateway(registry, environmentId),
    }),
    providerAuthState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:provider:auth-state",
      tag: WS_METHODS.providerAuthSubscribe,
      idleTtlMs: 0,
    }),
    startProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-start",
      tag: WS_METHODS.providerAuthStart,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    respondProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-respond",
      tag: WS_METHODS.providerAuthRespond,
    }),
    completeProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-complete",
      tag: WS_METHODS.providerAuthComplete,
    }),
    chatGptReconnectProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chatgpt:reconnect-profile",
      tag: WS_METHODS.chatGptReconnectProfile,
    }),
    chatGptImportProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chatgpt:import-profile",
      tag: WS_METHODS.chatGptImportProfile,
    }),
    chatGptHandoffState: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:chatgpt:handoff",
      sensitiveInput: true,
      // OAuth must not be replayed when the connection recovers.
      subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.chatGptHandoffSubscribe>) =>
        runStream(WS_METHODS.chatGptHandoffSubscribe, input),
      idleTtlMs: 0,
    }),
    cancelProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-cancel",
      tag: WS_METHODS.providerAuthCancel,
    }),
    removeProviderAuthMethod: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-remove-method",
      tag: WS_METHODS.providerAuthRemoveMethod,
    }),
    logoutProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-logout",
      tag: WS_METHODS.providerAuthLogout,
    }),
    providerInstallState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:provider:install-state",
      tag: WS_METHODS.providerInstallSubscribe,
      idleTtlMs: 0,
    }),
    startProviderInstall: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-start",
      tag: WS_METHODS.providerInstallStart,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.instanceId}`,
      },
    }),
    discoverModelService: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:model-service:discover",
      tag: WS_METHODS.modelServiceDiscover,
    }),
    modelServicePlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:model-service:plugin",
      tag: WS_METHODS.modelServicePlugin,
    }),
    testModelService: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:model-service:test",
      tag: WS_METHODS.modelServiceTest,
    }),
    cancelProviderInstall: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-cancel",
      tag: WS_METHODS.providerInstallCancel,
    }),
    removeProviderInstallation: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-remove",
      tag: WS_METHODS.providerInstallRemove,
    }),
    // Short-lived so opening a mode picker shows a setting changed a moment ago.
    providerRuntimeModeLimits: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:provider-runtime-mode-limits",
      tag: WS_METHODS.serverGetProviderRuntimeModeLimits,
      staleTimeMs: 5_000,
    }),
    traceDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:trace-diagnostics",
      tag: WS_METHODS.serverGetTraceDiagnostics,
    }),
    processDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-diagnostics",
      tag: WS_METHODS.serverGetProcessDiagnostics,
    }),
    hostResources: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:host-resources",
      idleTtlMs: 0,
      staleTimeMs: 5_000,
      execute: (input: EnvironmentRpcInput<typeof WS_METHODS.serverGetHostResources>) =>
        request(WS_METHODS.serverGetHostResources, input).pipe(Effect.timeout("5 seconds")),
    }),
    /** The same snapshot, refreshed while a thread's details card shows machine load. */
    liveHostResources: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:live-host-resources",
      idleTtlMs: 0,
      staleTimeMs: 15_000,
      refreshIntervalMs: 15_000,
      execute: (input: EnvironmentRpcInput<typeof WS_METHODS.serverGetHostResources>) =>
        request(WS_METHODS.serverGetHostResources, input).pipe(Effect.timeout("5 seconds")),
    }),
    processResourceHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-resource-history",
      tag: WS_METHODS.serverGetProcessResourceHistory,
      staleTimeMs: 5_000,
      refreshIntervalMs: 5_000,
      idleTtlMs: 0,
      execute: (input, _emit, previous) => {
        const sinceTimestamp = diagnosticsHistorySinceTimestamp(previous, input);
        return request(
          WS_METHODS.serverGetProcessResourceHistory,
          sinceTimestamp === undefined ? input : { ...input, sinceTimestamp },
        ).pipe(
          Effect.flatMap((incoming) => {
            if (incoming.incremental !== true) {
              return Effect.succeed(incoming);
            }
            const merged = mergeIncrementalDiagnosticsBuckets(previous, incoming);
            return merged !== null
              ? Effect.succeed({ ...incoming, buckets: merged, incremental: false })
              : request(WS_METHODS.serverGetProcessResourceHistory, input);
          }),
        );
      },
    }),
    scheduledTaskWebhookDeliveries: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:scheduled-task:webhook-deliveries",
      tag: WS_METHODS.scheduledTasksListWebhookDeliveries,
    }),
    scheduledTaskWebhookDelivery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:scheduled-task:webhook-delivery",
      tag: WS_METHODS.scheduledTasksGetWebhookDelivery,
    }),
    workflowsLive,
    workflowsLiveAcross,
    workflowRun: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:run",
      tag: WS_METHODS.workflowsGet,
      refreshTrigger: ({ environmentId, input }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => workflowRunRefreshKey(snapshot(get), input.runId));
      },
      isFinal: (detail) => detail.run.endedAt !== null,
    }),
    // Read when an item's view opens: the live list holds only the newest runs of every subject.
    workflowRunsAbout: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:about",
      tag: WS_METHODS.workflowsAbout,
    }),
    // Read again whenever the server loads the files or finds them wrong, which `revision` says.
    workflowDefinition: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:definition",
      tag: WS_METHODS.workflowsGetDefinition,
      refreshTrigger: ({ environmentId }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => snapshot(get)?.definition?.revision);
      },
    }),
    scheduledTasksLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:scheduled-tasks:live",
      tag: WS_METHODS.scheduledTasksSubscribe,
    }),
    // A cold transcript scan is measured in seconds, so keep the result around
    // long enough that switching windows or re-rendering does not rescan.
    usageSummary: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:usage-summary",
      persistence: usageSummaryPersistence,
      staleTimeMs: USAGE_STALE_TIME_MS,
      idleTtlMs: USAGE_IDLE_TTL_MS,
      refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
        usageScanSettingsAtom(environmentId),
      execute: Effect.fn("serverEnvironment.usageSummary")(function* (
        input: UsageSummaryInput,
        emit: (value: UsageSummary) => Effect.Effect<void>,
        previous: Option.Option<UsageSummary>,
      ) {
        const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        const hold = usageRefreshes
          .get(yield* AtomRegistry.AtomRegistry)
          ?.get(usageRefreshKey(target.environmentId, input));
        const forced = hold === undefined ? false : yield* Deferred.await(hold.ready);
        const { maxStaleMs: requestedMaxStaleMs, ...baseInput } = input;
        const readBaseInput: UsageSummaryInput = forced
          ? baseInput
          : { ...baseInput, maxStaleMs: requestedMaxStaleMs ?? USAGE_MAX_STALE_MS };
        const followUpBaseInput: UsageSummaryInput = forced
          ? { ...baseInput, awaitRefresh: true }
          : {
              ...baseInput,
              awaitRefresh: true,
              maxStaleMs: requestedMaxStaleMs ?? USAGE_MAX_STALE_MS,
            };
        const settled = (summary: UsageSummary) =>
          !summary.sources.some((source) => source.refreshing === true);
        let base: UsageSummary | null = Option.getOrNull(previous);
        if (base === null && !forced) {
          const provisional = yield* request(WS_METHODS.serverGetUsageSummary, {
            ...input,
            provisional: true,
          }).pipe(Effect.option);
          if (Option.isSome(provisional)) {
            if (settled(provisional.value)) return provisional.value;
            yield* emit(provisional.value);
            base = provisional.value;
          }
        }
        const readInput: UsageSummaryInput =
          readBaseInput.ifRevision !== undefined || base?.revision === undefined
            ? readBaseInput
            : { ...readBaseInput, ifRevision: base.revision };
        const summary = hydrateUsageSummary(
          yield* request(WS_METHODS.serverGetUsageSummary, readInput),
          base,
        );
        if (settled(summary)) return summary;
        yield* emit(summary);
        const refreshInput: UsageSummaryInput =
          followUpBaseInput.ifRevision !== undefined || summary.revision === undefined
            ? followUpBaseInput
            : { ...followUpBaseInput, ifRevision: summary.revision };
        return yield* request(WS_METHODS.serverGetUsageSummary, refreshInput).pipe(
          Effect.map((reply) => hydrateUsageSummary(reply, summary)),
          Effect.catch((error) =>
            Effect.logWarning("Could not refresh slow usage sources.").pipe(
              Effect.annotateLogs({ ...safeErrorLogAttributes(error) }),
              Effect.as(summary),
            ),
          ),
        );
      }),
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs: 0,
    }),
    resourceTelemetryHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry-history",
      tag: WS_METHODS.serverGetResourceTelemetryHistory,
      staleTimeMs: 5_000,
      refreshIntervalMs: 5_000,
      idleTtlMs: 0,
      execute: (input, _emit, previous) => {
        const sinceTimestamp = diagnosticsHistorySinceTimestamp(previous, input);
        return request(
          WS_METHODS.serverGetResourceTelemetryHistory,
          sinceTimestamp === undefined ? input : { ...input, sinceTimestamp },
        ).pipe(
          Effect.flatMap((incoming) => {
            if (incoming.incremental !== true) {
              return Effect.succeed(incoming);
            }
            const merged = mergeIncrementalDiagnosticsBuckets(previous, incoming);
            return merged !== null
              ? Effect.succeed({ ...incoming, buckets: merged, incremental: false })
              : request(WS_METHODS.serverGetResourceTelemetryHistory, input);
          }),
        );
      },
    }),
    searchAcpRegistry: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:acp-registry:search",
      tag: WS_METHODS.serverSearchAcpRegistry,
      // Reopening Add provider reuses recent results. Submitting the same search asks the
      // server again, which reuses a Registry index fetched in the last five minutes.
      staleTimeMs: 5 * 60_000,
    }),
    configProjection,
    welcome,
    legacyThreadMigration,
    consumeResetCredit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:consume-reset-credit",
      tag: WS_METHODS.providerConsumeResetCredit,
      concurrency: {
        mode: "singleFlight",
        // Both ids are free-form strings; a delimiter could collide.
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    refreshProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-providers",
      tag: WS_METHODS.serverRefreshProviders,
      execute: (input) =>
        requestGuarded(WS_METHODS.serverRefreshProviders, {
          ...input,
          workspaceSnapshotsOnDemand: true,
          ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
          ...(options.providerCatalogsOnDemand === true ? { providerCatalogsOnDemand: true } : {}),
        }),
      onSuccess: Effect.fn("refreshProviders.onSuccess")(function* (
        { environmentId, input },
        registry,
        result,
      ) {
        const { instanceId, cwd } = input;
        if (instanceId === undefined || cwd === undefined) return;
        registry.update(fetchedWorkspaceSnapshotsAtom(environmentId), (current) =>
          recordFetchedWorkspaceSnapshot(
            current,
            { instanceId, cwd, fresh: input.fresh === true },
            result.providers,
            registry
              .get(configValueAtom(environmentId))
              ?.providers.find((provider) => provider.instanceId === instanceId),
          ),
        );
        const scanned = result.providers
          .find((provider) => provider.instanceId === instanceId)
          ?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
        // A pending snapshot is rescanned, and its skills can still be incomplete.
        if (scanned === undefined || scanned.slashCommandsPending === true) return;
        const held = registry.get(skillMentionsAtom(environmentId));
        const next = recordSkillMentions(held, instanceId, scanned);
        if (next === held) return;
        registry.set(recordedSkillMentionsAtom(environmentId), next);
        yield* skillMentionsPersistence.save(environmentId, SKILL_MENTIONS_KEY, next);
      }),
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.instanceId ?? null,
            input.cwd ?? null,
            input.fresh ?? false,
            input.refreshModels ?? false,
            input.modelCatalogOnly ?? false,
            input.limitsOnly ?? false,
          ]),
      },
    }),
    updateProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-provider",
      tag: WS_METHODS.serverUpdateProvider,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    upsertKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:upsert-keybinding",
      tag: WS_METHODS.serverUpsertKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        const requestOverridesOnly =
          input.overridesOnly ?? (requestKeybindingsOverridesOnly ? true : undefined);
        return requestGuarded(
          WS_METHODS.serverUpsertKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    removeKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:remove-keybinding",
      tag: WS_METHODS.serverRemoveKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        const requestOverridesOnly =
          input.overridesOnly ?? (requestKeybindingsOverridesOnly ? true : undefined);
        return requestGuarded(
          WS_METHODS.serverRemoveKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    updateSettings,
    mutateProviderInstance: updateSettings,
    prepareAcpRegistryAgent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:prepare",
      tag: WS_METHODS.serverPrepareAcpRegistryAgent,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.agentId}`,
      },
    }),
    uninstallAcpRegistryManagedBinary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:uninstall-managed-binary",
      tag: WS_METHODS.serverUninstallAcpRegistryManagedBinary,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.agentId}`,
      },
    }),
    acceptAcpRegistryUrlAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:accept-url-auth",
      tag: WS_METHODS.serverAcceptAcpRegistryUrlAuth,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.elicitationId}`,
      },
    }),
    listAcpRegistrySessions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:list-sessions",
      tag: WS_METHODS.serverListAcpRegistrySessions,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.cursor ?? "first"}`,
      },
    }),
    importAcpRegistrySession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:import-session",
      tag: WS_METHODS.serverImportAcpRegistrySession,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.sessionId}`,
      },
    }),
    deleteAcpRegistrySession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:delete-session",
      tag: WS_METHODS.serverDeleteAcpRegistrySession,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.sessionId}`,
      },
    }),
    listAcpRegistryProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:list-providers",
      tag: WS_METHODS.serverListAcpRegistryProviders,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}`,
      },
    }),
    setAcpRegistryProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:set-provider",
      tag: WS_METHODS.serverSetAcpRegistryProvider,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.providerId}`,
      },
    }),
    disableAcpRegistryProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:disable-provider",
      tag: WS_METHODS.serverDisableAcpRegistryProvider,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.providerId}`,
      },
    }),
    logoutAcpRegistry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:logout",
      tag: WS_METHODS.serverLogoutAcpRegistry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.instanceId}`,
      },
    }),
    signalProcess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:signal-process",
      tag: WS_METHODS.serverSignalProcess,
    }),
    answerWorkflowQuestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:answer",
      tag: WS_METHODS.workflowsAnswer,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId, input.name]),
      },
    }),
    resumeWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:resume",
      tag: WS_METHODS.workflowsResume,
      concurrency: workflowRunConcurrency,
    }),
    cancelWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:cancel",
      tag: WS_METHODS.workflowsCancel,
      concurrency: workflowRunConcurrency,
    }),
    // Saves and deletes of one file go one after another: each carries its own text.
    saveWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:save-definition",
      tag: WS_METHODS.workflowsSaveDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    deleteWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:delete-definition",
      tag: WS_METHODS.workflowsDeleteDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    workflowStudio: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:studio",
      tag: WS_METHODS.workflowsStudio,
    }),
    upsertScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:upsert",
      tag: WS_METHODS.scheduledTasksUpsert,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setScheduledTaskEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:set-enabled",
      tag: WS_METHODS.scheduledTasksSetEnabled,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    deleteScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:delete",
      tag: WS_METHODS.scheduledTasksDelete,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Deliberately not on the config lane: run-now blocks until the run is
    // dispatched, and a slow run must not stall settings/keybinding/provider
    // mutations (or other scheduled-task edits) queued behind it.
    runScheduledTaskNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:run-now",
      tag: WS_METHODS.scheduledTasksRunNow,
    }),
    rotateScheduledTaskWebhookToken: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:rotate-webhook-token",
      tag: WS_METHODS.scheduledTasksRotateWebhookToken,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    storePastedSecret: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:store-pasted",
      tag: WS_METHODS.secretsStorePasted,
    }),
    // Off the config lane: answering a card must not queue behind settings
    // edits. One answer per card at a time.
    answerSecretRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:answer-request",
      tag: WS_METHODS.secretsAnswerRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    /**
     * Runs one manual Refresh of a Usage query. Its reads wait until `run` calls `ready`, then
     * skip provisional and reused scans when `ready(true)` until `run` ends. A Refresh of a held
     * query joins it.
     */
    async holdUsageSummary(
      registry: AtomRegistry.AtomRegistry,
      target: { readonly environmentId: EnvironmentId; readonly input: UsageSummaryInput },
      run: (ready: (forced: boolean) => void) => Promise<void>,
    ): Promise<void> {
      let holds = usageRefreshes.get(registry);
      if (holds === undefined) {
        holds = new Map();
        usageRefreshes.set(registry, holds);
      }
      const key = usageRefreshKey(target.environmentId, target.input);
      const existing = holds.get(key);
      if (existing !== undefined) return existing.done;
      const ready = Deferred.makeUnsafe<boolean>();
      let resolveDone = () => {};
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const hold = { ready, done };
      holds.set(key, hold);
      try {
        await run((forced) => {
          Deferred.doneUnsafe(ready, Exit.succeed(forced));
        });
      } finally {
        if (holds.get(key) === hold) holds.delete(key);
        Deferred.doneUnsafe(ready, Exit.succeed(false));
        resolveDone();
      }
    },
    refreshUsageRates: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-usage-rates",
      tag: WS_METHODS.serverRefreshUsageRates,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    checkOtlpEndpoint: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:check-otlp-endpoint",
      tag: WS_METHODS.serverCheckOtlpEndpoint,
    }),
    retryResourceTelemetry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:retry-resource-telemetry",
      tag: WS_METHODS.serverRetryResourceTelemetry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}
