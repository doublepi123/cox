import {
  WS_METHODS,
  PullRequestActivity,
  PullRequestDetail as PullRequestDetailSchema,
  PullRequestPreview,
  PullRequestReviewGuideResult,
  PullRequestListResult,
  PullRequestChecks,
  PullRequestDiffResult,
  PullRequestChangeBreakdown,
  PullRequestFilesViewedResult,
  PullRequestLinkedThreadsResult,
  type EnvironmentId,
  type ProjectId,
  type PullRequestActor,
  type PullRequestActionInput,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestListStatsResult,
  type PullRequestDetail,
  type PullRequestDiffInput,
  type PullRequestListEntry,
  type PullRequestRef,
  type PullRequestMergeMethod,
  type PullRequestRefreshEvent,
  type PullRequestRefreshRepository,
  type PullRequestRefreshScope,
  type PullRequestRefreshSignal,
  type PullRequestSubscribeRefreshesInput,
  PullRequestOperationError,
  PullRequestSummary,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { persistPullRequestStats } from "./pullRequestStatsPersistence.ts";
import { persistQuery, type QueryPersistence } from "./queryPersistence.ts";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentQueryAtomFamily,
  queryPersistenceKey,
  revalidateOnMount,
  type QueryAnswerHandler,
} from "./runtime.ts";
import { createPullRequestRouter } from "./pullRequestRouting.ts";
import { resendAfterSocketLoss } from "../operations/commands.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { canPerformPullRequestAction } from "../pullRequestActions.ts";
import { isStalePullRequestReply } from "../pullRequestReply.ts";
import { sourceControlClients } from "../sourceControlClients.ts";
import { reuseUnchanged } from "./serverConfigProjection.ts";

export {
  type PullRequestDiffLoadError,
  PullRequestDiffCredentialRejectedError,
} from "./pullRequestDiffHttp.ts";
export * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";

/** @public Required to name the error in consumers' inferred pull request results. */
export class EnvironmentHttpConnectionNotReadyError extends Schema.TaggedError<EnvironmentHttpConnectionNotReadyError>()(
  "EnvironmentHttpConnectionNotReadyError",
  { message: Schema.String },
) {}

const LINKED_PULL_REQUEST_IDLE_TTL_MS = 5_000;
export const PULL_REQUEST_ACTIVITY_STALE_TIME_MS = 60_000;

function normalizePullRequestQuery<A>(
  query: (target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef }) => A,
) {
  return ({
    environmentId,
    input: { projectId, host, repository, number, allowStale, expectedAccountId },
  }: Parameters<typeof query>[0]) =>
    query({
      environmentId,
      input: {
        projectId,
        ...(host === undefined ? {} : { host }),
        repository,
        number,
        ...(allowStale === undefined ? {} : { allowStale }),
        ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
      },
    });
}

function writableQuery<A, E>(
  source: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  idleTtlMs = 5 * 60_000,
) {
  return Atom.writable(
    (get) => {
      const result = get(source);
      if (result._tag === "Success" && !result.waiting) return result;
      const previous = get.self<AsyncResult.AsyncResult<A, E>>();
      const value = Option.flatMap(previous, AsyncResult.value);
      if (Option.isNone(value)) return result;
      return result._tag === "Failure"
        ? AsyncResult.failureWithPrevious(result.cause, { previous, waiting: result.waiting })
        : AsyncResult.success<A, E>(value.value, result);
    },
    (context, value: AsyncResult.AsyncResult<A, E>) => context.setSelf(value),
    (refresh) => refresh(source),
  ).pipe(Atom.setIdleTTL(idleTtlMs));
}

function writableQueryFamily<A, E>(
  family: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) {
  const writable = Atom.family((source: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    writableQuery(source),
  );
  return normalizePullRequestQuery((target) => writable(family(target)));
}

/** Restart pre-mutation reads before patching so they cannot restore stale values. */
function updateCached<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Writable<AsyncResult.AsyncResult<A, E>>,
  update: (value: A) => A,
  refresh = false,
) {
  if (refresh || registry.get(atom).waiting) registry.refresh(atom);
  registry.update(atom, AsyncResult.map(update));
}

interface ActionReplyPatch {
  readonly pendingRead: (registry: AtomRegistry.AtomRegistry) => object | undefined;
  readonly apply: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    reference: PullRequestRef,
    reply: PullRequestSummary | undefined,
    readsBeforeSend: ReadonlySet<object>,
  ) => Effect.Effect<void>;
}

const actionReplyPatches = new WeakMap<object, ActionReplyPatch>();
// Readers that take a detail answer's merge verdict, applied when any client reads detail.
const detailObservers = new WeakMap<
  object,
  (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    reference: PullRequestRef,
    detail: PullRequestSummary,
  ) => void
>();

function samePullRequest(reader: PullRequestRef, acted: PullRequestRef) {
  return (
    reader.projectId === acted.projectId &&
    reader.host?.toLowerCase() === acted.host?.toLowerCase() &&
    reader.repository.toLowerCase() === acted.repository.toLowerCase() &&
    reader.number === acted.number &&
    reader.expectedAccountId === acted.expectedAccountId
  );
}

type PullRequestStatusOrder = Pick<PullRequestSummary, "state" | "updatedAt" | "observedAt">;

/** Positive when `incoming` is the newer answer: merged is final, then the host's date, then arrival. */
function comparePullRequestSummaries(
  current: PullRequestStatusOrder,
  incoming: PullRequestStatusOrder,
): number {
  const merged = Number(incoming.state === "merged") - Number(current.state === "merged");
  if (merged !== 0) return merged;
  const updated = Date.parse(incoming.updatedAt) - Date.parse(current.updatedAt);
  if (updated !== 0) return updated;
  if (current.observedAt === undefined && incoming.observedAt === undefined) return 0;
  return (incoming.observedAt ?? -Infinity) - (current.observedAt ?? -Infinity);
}

function pickDefined<T extends object, K extends keyof T>(
  source: T,
  keys: ReadonlyArray<K>,
): { [P in K]?: Exclude<T[P], undefined> } {
  const picked: { [P in K]?: T[P] } = {};
  for (const key of keys) if (source[key] !== undefined) picked[key] = source[key];
  return picked as { [P in K]?: Exclude<T[P], undefined> };
}

function listAccepts(input: PullRequestListInput, state: string, isDraft: boolean | undefined) {
  const draft = input.filters?.draft;
  return (
    (input.state === "all" || input.state === state) &&
    (draft !== "only" || isDraft !== false) &&
    (draft !== "hide" || isDraft !== true)
  );
}

export function patchPullRequestListEntries<Entry extends PullRequestListEntry>(
  input: PullRequestListInput,
  entries: ReadonlyArray<Entry>,
  reference: PullRequestRef,
  reply: PullRequestSummary,
): ReadonlyArray<Entry> | "refresh" {
  let found = false;
  let changed = false;
  const patched = entries.flatMap((entry): Entry[] => {
    if (!samePullRequest(entry, reference)) return [entry];
    found = true;
    if (isStalePullRequestReply(entry, reply)) return [entry];
    changed = true;
    const next = {
      ...entry,
      ...pickDefined(reply, [
        "title",
        "url",
        "author",
        "headBranch",
        "baseBranch",
        "state",
        "isDraft",
        "mergeability",
        "updatedAt",
      ]),
    };
    return listAccepts(input, next.state, next.isDraft) ? [next] : [];
  });
  if (!found) {
    return input.cursors === undefined && listAccepts(input, reply.state, reply.isDraft)
      ? "refresh"
      : entries;
  }
  return changed
    ? patched.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    : entries;
}

/**
 * Whether a row should take a detail read's merge verdict: hosts calculate it lazily, so a list
 * read can say unknown while a later detail read of the same open pull request knows.
 */
export function acceptsObservedMergeability(
  entry: PullRequestListEntry,
  observed: Pick<
    PullRequestSummary,
    "state" | "mergeability" | "headBranch" | "baseBranch" | "updatedAt" | "observedAt"
  >,
): boolean {
  if (
    entry.state !== "open" ||
    observed.state !== "open" ||
    observed.mergeability === undefined ||
    observed.mergeability === "unknown" ||
    observed.mergeability === entry.mergeability ||
    observed.headBranch !== entry.headBranch ||
    observed.baseBranch !== entry.baseBranch
  )
    return false;
  // Without server timestamps the observation is the later arrival.
  const order = comparePullRequestSummaries(entry, observed);
  return order > 0 || (order === 0 && entry.observedAt === undefined);
}

/** Listing rows with a detail read's newer merge verdict; the same array when none change. */
export function withObservedPullRequestMergeability<Entry extends PullRequestListEntry>(
  entries: ReadonlyArray<Entry>,
  reference: PullRequestRef,
  observed: PullRequestSummary,
): ReadonlyArray<Entry> {
  let changed = false;
  const next = entries.map((entry) => {
    if (
      !samePullRequest(entry, reference) ||
      observed.mergeability === undefined ||
      !acceptsObservedMergeability(entry, observed)
    )
      return entry;
    changed = true;
    return { ...entry, mergeability: observed.mergeability };
  });
  return changed ? next : entries;
}

function patchListWithReply(
  input: PullRequestListInput,
  value: PullRequestListResult,
  reference: PullRequestRef,
  reply: PullRequestSummary,
): PullRequestListResult | "refresh" {
  const entries = patchPullRequestListEntries(input, value.entries, reference, reply);
  if (entries === "refresh") return entries;
  return entries === value.entries ? value : { ...value, entries };
}

function actionPatchedQuery<Input, A, E>(
  source: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Input;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  options: {
    readonly label: string;
    readonly persistence?: QueryPersistence<A> | undefined;
    readonly onAnswer?: QueryAnswerHandler<Input, A> | undefined;
    readonly idleTtlMs?: number | undefined;
    readonly concerns: (input: Input, reference: PullRequestRef) => boolean;
    readonly patch: (
      input: Input,
      value: A,
      reference: PullRequestRef,
      reply: PullRequestSummary,
    ) => A | "refresh";

    readonly observeDetail?: (value: A, reference: PullRequestRef, detail: PullRequestSummary) => A;
    readonly rereads?: (value: A, reply: PullRequestSummary) => boolean;

    readonly rereadWithoutReply?: boolean;

    readonly refreshedByServer?: (input: Input) => boolean;
  },
) {
  const writable = Atom.family((atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    writableQuery(atom, options.idleTtlMs),
  );
  return (target: { readonly environmentId: EnvironmentId; readonly input: Input }) => {
    const query = source(target);
    const atom = writable(query);
    if (actionReplyPatches.has(atom)) return atom;
    const observeDetail = options.observeDetail;
    if (observeDetail !== undefined) {
      detailObservers.set(atom, (registry, environmentId, reference, detail) => {
        if (environmentId !== target.environmentId || !options.concerns(target.input, reference))
          return;
        const shown = Option.flatMap(
          registry.getNodes().get(atom)?.valueOption() ?? Option.none(),
          (current: AsyncResult.AsyncResult<A, E>) => AsyncResult.value(current),
        );
        if (Option.isNone(shown)) return;
        const next = observeDetail(shown.value, reference, detail);
        if (next !== shown.value)
          registry.update(
            atom,
            AsyncResult.map(() => next),
          );
      });
    }
    const pendingRead = (registry: AtomRegistry.AtomRegistry) => {
      const result = Option.getOrUndefined(
        registry.getNodes().get(query)?.valueOption() ?? Option.none(),
      ) as AsyncResult.AsyncResult<A, E> | undefined;
      return result?.waiting === true ? result : undefined;
    };
    actionReplyPatches.set(atom, {
      pendingRead,
      apply: Effect.fnUntraced(
        function* (registry, environmentId, reference, reply, readsBeforeSend) {
          if (environmentId !== target.environmentId || !options.concerns(target.input, reference))
            return;
          const pending = pendingRead(registry);
          const unrefreshed = options.refreshedByServer?.(target.input) === false;
          const freshRead = pending !== undefined && !unrefreshed && !readsBeforeSend.has(pending);
          const reread = () => (freshRead ? undefined : registry.refresh(atom));
          if (reply === undefined) {
            return options.rereadWithoutReply === true ? reread() : undefined;
          }
          const shown = Option.flatMap(
            registry.getNodes().get(atom)?.valueOption() ?? Option.none(),
            (current: AsyncResult.AsyncResult<A, E>) => AsyncResult.value(current),
          );
          if (Option.isNone(shown)) return reread();
          const patched = options.patch(target.input, shown.value, reference, reply);
          if (patched === "refresh") return reread();
          const lacking = options.rereads?.(shown.value, reply) === true;
          const next = reuseUnchanged(shown.value, patched);
          if (next === shown.value)
            return lacking || (unrefreshed && pending !== undefined) ? reread() : undefined;
          yield* options.onAnswer?.(target, next, registry) ?? Effect.void;
          const mounted = (registry.getNodes().get(atom)?.listeners.size ?? 0) > 0;
          if (!freshRead && (pending !== undefined || lacking || (unrefreshed && mounted)))
            registry.refresh(atom);
          registry.update(
            atom,
            AsyncResult.map(() => next),
          );
          if (options.persistence !== undefined) {
            yield* options.persistence.save(
              environmentId,
              queryPersistenceKey(options.label, target.input),
              next,
            );
          }
        },
      ),
    });
    return atom;
  };
}

const PULL_REQUEST_REFRESH_LOG_LIMIT = 64;

export interface PullRequestRefreshLog {
  readonly latestRevision: number;
  readonly evictedRevision: number;
  readonly lastSignal: PullRequestRefreshEvent | undefined;
  readonly events: ReadonlyArray<PullRequestRefreshEvent>;
}

export const EMPTY_PULL_REQUEST_REFRESH_LOG: PullRequestRefreshLog = {
  latestRevision: 0,
  evictedRevision: 0,
  lastSignal: undefined,
  events: [],
};

export interface ScopedPullRequestRefreshState {
  readonly scannedRevision: number;
  readonly matchingRevision: number;
}

function normalizePullRequestRefreshSignal(
  signal: PullRequestRefreshSignal,
): PullRequestRefreshEvent {
  return typeof signal === "number" ? { revision: signal } : signal;
}

function samePullRequestRefreshScope(
  left: PullRequestRefreshScope | undefined,
  right: PullRequestRefreshScope | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (left.projectId !== right.projectId) return false;
  const leftProjectIds = left.projectIds;
  const rightProjectIds = right.projectIds;
  if (leftProjectIds !== rightProjectIds) {
    if (
      leftProjectIds === undefined ||
      rightProjectIds === undefined ||
      leftProjectIds.length !== rightProjectIds.length ||
      leftProjectIds.some((id, index) => id !== rightProjectIds[index])
    ) {
      return false;
    }
  }
  const leftRepos = left.repositories;
  const rightRepos = right.repositories;
  if (leftRepos !== rightRepos) {
    if (
      leftRepos === undefined ||
      rightRepos === undefined ||
      leftRepos.length !== rightRepos.length ||
      leftRepos.some(
        (repo, index) =>
          repo.host !== rightRepos[index]?.host ||
          repo.repository !== rightRepos[index]?.repository,
      )
    ) {
      return false;
    }
  }
  const leftRef = left.reference;
  const rightRef = right.reference;
  if (leftRef === rightRef) return true;
  if (leftRef === undefined || rightRef === undefined) return false;
  return (
    leftRef.projectId === rightRef.projectId &&
    leftRef.host === rightRef.host &&
    leftRef.repository === rightRef.repository &&
    leftRef.number === rightRef.number
  );
}

export function appendPullRequestRefreshLog(
  log: PullRequestRefreshLog,
  signal: PullRequestRefreshSignal,
): PullRequestRefreshLog {
  const raw = normalizePullRequestRefreshSignal(signal);
  // Some streams seed revision 0 before the first real refresh; preserve baseline 0 without fabricating revision 1.
  if (raw.revision === 0 && log.lastSignal === undefined && log.latestRevision === 0) {
    return log;
  }
  const previousSignal = log.lastSignal;
  // Quiet reconnect replays the same raw server signal; ignore it so mounted queries do not refetch.
  if (
    previousSignal !== undefined &&
    raw.revision === previousSignal.revision &&
    raw.streamId === previousSignal.streamId &&
    raw.reason === previousSignal.reason &&
    samePullRequestRefreshScope(raw.scope, previousSignal.scope)
  ) {
    return log;
  }
  // An initial signal past revision 1, stream generation change, revision gap, or reset means
  // earlier scopes may have been missed.
  const missedIntermediate =
    previousSignal === undefined
      ? raw.revision > 1
      : raw.streamId !== previousSignal.streamId ||
        raw.revision <= previousSignal.revision ||
        raw.revision > previousSignal.revision + 1;
  const nextRevision = raw.revision > log.latestRevision ? raw.revision : log.latestRevision + 1;
  const recorded: PullRequestRefreshEvent = missedIntermediate
    ? { revision: nextRevision }
    : nextRevision === raw.revision
      ? raw
      : { ...raw, revision: nextRevision };
  if (log.events.length >= PULL_REQUEST_REFRESH_LOG_LIMIT) {
    const dropCount = log.events.length - PULL_REQUEST_REFRESH_LOG_LIMIT + 1;
    const dropped = log.events[dropCount - 1];
    return {
      latestRevision: nextRevision,
      evictedRevision:
        dropped === undefined
          ? log.evictedRevision
          : Math.max(log.evictedRevision, dropped.revision),
      lastSignal: raw,
      events: [...log.events.slice(dropCount), recorded],
    };
  }
  return {
    latestRevision: nextRevision,
    evictedRevision: log.evictedRevision,
    lastSignal: raw,
    events: [...log.events, recorded],
  };
}

export function advanceScopedPullRequestRefreshState(
  previous: ScopedPullRequestRefreshState | undefined,
  log: PullRequestRefreshLog,
  matches: (event: PullRequestRefreshEvent) => boolean,
): ScopedPullRequestRefreshState {
  if (log.latestRevision === 0) {
    return previous ?? { scannedRevision: 0, matchingRevision: 0 };
  }
  if (previous === undefined) {
    let matching = 0;
    for (const event of log.events) {
      if (matches(event)) matching = event.revision;
    }
    return {
      scannedRevision: log.latestRevision,
      matchingRevision: matching === 0 ? log.evictedRevision : matching,
    };
  }
  if (log.latestRevision <= previous.scannedRevision) {
    return previous;
  }
  if (log.evictedRevision > previous.scannedRevision) {
    return {
      scannedRevision: log.latestRevision,
      matchingRevision: log.latestRevision,
    };
  }
  let matching = previous.matchingRevision;
  for (const event of log.events) {
    if (event.revision > previous.scannedRevision && matches(event)) {
      matching = event.revision;
    }
  }
  return {
    scannedRevision: log.latestRevision,
    matchingRevision: matching,
  };
}

function samePullRequestRepository(
  left: Pick<PullRequestRef, "host" | "repository">,
  right: Pick<PullRequestRef, "host" | "repository">,
): boolean {
  const leftRepo = left.repository.toLowerCase();
  const rightRepo = right.repository.toLowerCase();
  const leftHost = left.host?.toLowerCase();
  const rightHost = right.host?.toLowerCase();
  if (
    leftRepo === rightRepo &&
    (leftHost === undefined || rightHost === undefined || leftHost === rightHost)
  ) {
    return true;
  }
  if (leftHost !== undefined && rightHost !== undefined) {
    return (
      sourceControlClients.canonicalRepositoryKey(`${leftHost}/${leftRepo}`) ===
      sourceControlClients.canonicalRepositoryKey(`${rightHost}/${rightRepo}`)
    );
  }
  return false;
}

function scopeMatchesRepository(
  repositories: ReadonlyArray<PullRequestRefreshRepository>,
  target: Pick<PullRequestRef, "host" | "repository">,
): boolean {
  return repositories.some((entry) => samePullRequestRepository(entry, target));
}

function scopeMatchesProject(
  scope: PullRequestRefreshScope,
  projectId: ProjectId,
  resolvedProjectId?: ProjectId,
): boolean {
  if (scope.projectIds !== undefined) {
    return (
      scope.projectIds.includes(projectId) ||
      (resolvedProjectId !== undefined && scope.projectIds.includes(resolvedProjectId))
    );
  }
  if (scope.projectId !== undefined) {
    return (
      scope.projectId === projectId ||
      (resolvedProjectId !== undefined && scope.projectId === resolvedProjectId)
    );
  }
  return true;
}

function scopeMatchesUnknownServingHost(
  scope: PullRequestRefreshScope,
  target: Pick<PullRequestRef, "host">,
): boolean {
  if (target.host === undefined) return false;
  if (scope.repositories === undefined || scope.repositories.length === 0) {
    return true;
  }
  const targetHost = target.host.toLowerCase();
  return scope.repositories.some((entry) => entry.host.toLowerCase() === targetHost);
}

export function pullRequestRefreshMatchesRef(
  event: PullRequestRefreshEvent,
  target: PullRequestRef,
  resolvedProjectId?: ProjectId,
): boolean {
  const scope = event.scope;
  if (scope === undefined) return true;
  if (scope.reference !== undefined) {
    if (scope.reference.number !== target.number) return false;
    if (samePullRequestRepository(scope.reference, target)) {
      return true;
    }
    return scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target);
  }
  if (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target)) {
    return true;
  }
  if (scope.projectIds !== undefined || scope.projectId !== undefined) {
    if (scopeMatchesProject(scope, target.projectId, resolvedProjectId)) {
      return true;
    }
    // Without a known serving project, cross-project reads can route through any same-host checkout.
    if (resolvedProjectId === undefined) {
      return scopeMatchesUnknownServingHost(scope, target);
    }
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesStack(
  event: PullRequestRefreshEvent,
  target: PullRequestRef,
  resolvedProjectId?: ProjectId,
): boolean {
  const scope = event.scope;
  if (scope === undefined) return true;
  if (scope.reference !== undefined) {
    if (
      samePullRequestRepository(scope.reference, target) ||
      (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target))
    ) {
      return true;
    }
    if (scope.projectIds !== undefined) {
      return (
        scope.projectIds.includes(target.projectId) ||
        (resolvedProjectId !== undefined && scope.projectIds.includes(resolvedProjectId))
      );
    }
    return (
      scope.reference.projectId === target.projectId ||
      (resolvedProjectId !== undefined && scope.reference.projectId === resolvedProjectId)
    );
  }
  if (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target)) {
    return true;
  }
  if (scope.projectIds !== undefined || scope.projectId !== undefined) {
    if (scopeMatchesProject(scope, target.projectId, resolvedProjectId)) {
      return true;
    }
    // Without a known serving project, cross-project reads can route through any same-host checkout.
    if (resolvedProjectId === undefined) {
      return scopeMatchesUnknownServingHost(scope, target);
    }
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesList(
  event: PullRequestRefreshEvent,
  input: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
): boolean {
  // Plain non-push turns leave server `listingsEpoch` untouched, so re-reading lists only re-transfers cached bytes.
  if (event.reason === "turn") return false;
  const scope = event.scope;
  if (scope === undefined) return true;
  if (input.host !== undefined) {
    const inputHost = input.host.toLowerCase();
    if (scope.repositories !== undefined && scope.repositories.length > 0) {
      if (!scope.repositories.some((repo) => repo.host.toLowerCase() === inputHost)) {
        return false;
      }
    } else if (
      scope.reference?.host !== undefined &&
      scope.reference.host.toLowerCase() !== inputHost
    ) {
      return false;
    }
  }
  if (scope.projectIds !== undefined) {
    if (input.projectId !== undefined && !scope.projectIds.includes(input.projectId)) {
      return false;
    }
    if (
      input.projectIds !== undefined &&
      !input.projectIds.some((id) => scope.projectIds!.includes(id))
    ) {
      return false;
    }
    return true;
  }
  // Without full repository membership from the server, another checkout may share this reference's repo.
  if (scope.reference !== undefined) {
    return true;
  }
  const projectId = scope.projectId;
  if (projectId === undefined) return true;
  if (input.projectId !== undefined && input.projectId !== projectId) {
    return false;
  }
  if (input.projectIds !== undefined && !input.projectIds.includes(projectId)) {
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesListStats(
  event: PullRequestRefreshEvent,
  input: Pick<PullRequestListStatsInput, "refs">,
  resolveProjectId?: (ref: PullRequestRef) => ProjectId | undefined,
): boolean {
  if (input.refs.length === 0) return false;
  if (event.scope === undefined) return true;
  return input.refs.some((ref) =>
    // listStats only queries each ref's own project checkout, never cross-project host fallback.
    pullRequestRefreshMatchesRef(event, ref, resolveProjectId?.(ref) ?? ref.projectId),
  );
}

type PullRequestRefreshLogFamily = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestSubscribeRefreshesInput;
}) => Atom.Atom<AsyncResult.AsyncResult<PullRequestRefreshLog, unknown>>;

type PullRequestRefreshRevisionFamily = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestSubscribeRefreshesInput;
}) => Atom.Atom<AsyncResult.AsyncResult<number, unknown>>;

const refreshLogsByFamily = new WeakMap<object, PullRequestRefreshLogFamily>();
const servingProjectsByFamily = new WeakMap<object, Map<string, ProjectId>>();

function servingProjectsFor(refreshes: PullRequestRefreshRevisionFamily): Map<string, ProjectId> {
  let map = servingProjectsByFamily.get(refreshes);
  if (map === undefined) {
    map = new Map<string, ProjectId>();
    servingProjectsByFamily.set(refreshes, map);
  }
  return map;
}

function refRefreshKey(environmentId: EnvironmentId, input: PullRequestRef): string {
  return JSON.stringify([
    environmentId,
    {
      projectId: input.projectId,
      ...(input.host === undefined ? {} : { host: input.host.toLowerCase() }),
      repository: input.repository.toLowerCase(),
      number: input.number,
    },
  ]);
}

function listRefreshKey(environmentId: EnvironmentId, input: PullRequestListInput): string {
  return JSON.stringify([
    environmentId,
    {
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
      ...(input.host === undefined ? {} : { host: input.host.toLowerCase() }),
    },
  ]);
}

function listStatsRefreshKey(
  environmentId: EnvironmentId,
  input: PullRequestListStatsInput,
): string {
  return JSON.stringify([
    environmentId,
    {
      refs: input.refs.map((ref) => ({
        projectId: ref.projectId,
        ...(ref.host === undefined ? {} : { host: ref.host.toLowerCase() }),
        repository: ref.repository.toLowerCase(),
        number: ref.number,
      })),
    },
  ]);
}

function createScopedRefreshAtom<Input>(
  refreshes: PullRequestRefreshRevisionFamily,
  label: string,
  keyOf: (environmentId: EnvironmentId, input: Input) => string,
  matches: (environmentId: EnvironmentId, input: Input, event: PullRequestRefreshEvent) => boolean,
): (target: { readonly environmentId: EnvironmentId; readonly input: Input }) => Atom.Atom<number> {
  const refreshLog = refreshLogsByFamily.get(refreshes);
  if (refreshLog === undefined) {
    const fallback = Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        AsyncResult.getOrElse(get(refreshes({ environmentId, input: {} })), () => 0),
      ).pipe(Atom.setIdleTTL(5 * 60_000)),
    );
    return ({ environmentId }) => fallback(environmentId);
  }
  const states = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, Input];
    const logAtom = refreshLog({ environmentId, input: { scoped: true } });
    return Atom.make((get): ScopedPullRequestRefreshState => {
      const previous = Option.getOrUndefined(get.self<ScopedPullRequestRefreshState>());
      const result = get(logAtom);
      if (result._tag !== "Success") {
        return previous ?? { scannedRevision: 0, matchingRevision: 0 };
      }
      return advanceScopedPullRequestRefreshState(previous, result.value, (event) =>
        matches(environmentId, input, event),
      );
    }).pipe(Atom.setIdleTTL(5 * 60_000));
  });
  const revisions = Atom.family((key: string) => {
    const stateAtom = states(key);
    return Atom.make((get) => get(stateAtom).matchingRevision).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`${label}:${key}`),
    );
  });
  return (target) => revisions(keyOf(target.environmentId, target.input));
}

function refRefreshTriggerFor(refreshes: PullRequestRefreshRevisionFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestRef>(
    refreshes,
    "environment-data:pull-requests:refresh:ref",
    refRefreshKey,
    (environmentId, target, event) =>
      pullRequestRefreshMatchesRef(
        event,
        target,
        servingProjects.get(refRefreshKey(environmentId, target)),
      ),
  );
}

function stackRefreshTriggerFor(refreshes: PullRequestRefreshRevisionFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestRef>(
    refreshes,
    "environment-data:pull-requests:refresh:stack",
    refRefreshKey,
    (environmentId, target, event) =>
      pullRequestRefreshMatchesStack(
        event,
        target,
        servingProjects.get(refRefreshKey(environmentId, target)),
      ),
  );
}

function listRefreshTriggerFor(refreshes: PullRequestRefreshRevisionFamily) {
  return createScopedRefreshAtom<PullRequestListInput>(
    refreshes,
    "environment-data:pull-requests:refresh:list",
    listRefreshKey,
    (_environmentId, input, event) => pullRequestRefreshMatchesList(event, input),
  );
}

function listStatsRefreshTriggerFor(refreshes: PullRequestRefreshRevisionFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestListStatsInput>(
    refreshes,
    "environment-data:pull-requests:refresh:list-stats",
    listStatsRefreshKey,
    (environmentId, input, event) =>
      pullRequestRefreshMatchesListStats(event, input, (ref) =>
        servingProjects.get(refRefreshKey(environmentId, ref)),
      ),
  );
}

function makePullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const refreshLog = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pull-requests:turn-refreshes",
    tag: WS_METHODS.pullRequestsSubscribeRefreshes,
    transform: (stream) => {
      let log = EMPTY_PULL_REQUEST_REFRESH_LOG;
      return stream.pipe(
        Stream.map((signal) => {
          log = appendPullRequestRefreshLog(log, signal);
          return log;
        }),
      );
    },
  });
  const revisionsByEnvironment = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.map(
        get(refreshLog({ environmentId, input: { scoped: true } })),
        (log) => log.latestRevision,
      ),
    ).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const refreshes = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestSubscribeRefreshesInput;
  }) => revisionsByEnvironment(target.environmentId);
  refreshLogsByFamily.set(refreshes, refreshLog);
  return refreshes;
}

const refreshFamiliesByRuntime = new WeakMap<
  object,
  ReturnType<typeof makePullRequestRefreshAtomFamily>
>();

function createPullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): ReturnType<typeof makePullRequestRefreshAtomFamily<R, E>> {
  const existing = refreshFamiliesByRuntime.get(runtime);
  if (existing) return existing as ReturnType<typeof makePullRequestRefreshAtomFamily<R, E>>;
  const refreshes = makePullRequestRefreshAtomFamily(runtime);
  refreshFamiliesByRuntime.set(runtime, refreshes);
  return refreshes;
}

export function createLinkedPullRequestSummaryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
  onAnswer?: QueryAnswerHandler<PullRequestRef, PullRequestSummary>,
) {
  const routedRequest = createPullRequestRouter();
  const refRefreshTrigger = refRefreshTriggerFor(refreshes);
  const label = "environment-data:pull-requests:linked-summary";
  const persistence = persistQuery(PullRequestSummary);
  return actionPatchedQuery(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label,
      persistence,
      tag: WS_METHODS.pullRequestsSummary,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSummary, input),
      staleTimeMs: 60_000,
      refreshIntervalMs: 60_000,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      refreshTrigger: refRefreshTrigger,
      isFinal: (summary) => summary.state === "merged",
      ...(onAnswer === undefined ? {} : { onAnswer }),
    }),
    {
      label,
      persistence,
      onAnswer,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      concerns: samePullRequest,
      patch: (_input, value, _reference, reply) =>
        isStalePullRequestReply(value, reply)
          ? value
          : {
              ...value,
              ...reply,
              projectId: value.projectId,
              repository: value.repository,
              number: value.number,
              ...(value.observedAt === undefined ? {} : { observedAt: value.observedAt }),
            },
    },
  );
}

/** Lets a client record what each answer says where it lands, rather than watching the data. */
export interface PullRequestAnswerHandlers {
  readonly list?: QueryAnswerHandler<PullRequestListInput, PullRequestListResult>;
  readonly listStats?: QueryAnswerHandler<PullRequestListStatsInput, PullRequestListStatsResult>;
  readonly detail?: QueryAnswerHandler<PullRequestRef, PullRequestDetail>;
  readonly checks?: QueryAnswerHandler<PullRequestRef, PullRequestChecks | null>;
  readonly reviewGuide?: QueryAnswerHandler<PullRequestRef, PullRequestReviewGuideResult>;

  readonly actionReply?: QueryAnswerHandler<PullRequestRef, PullRequestSummary>;
}

export function createPullRequestStackAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
) {
  const routedRequest = createPullRequestRouter();
  const stackRefreshTrigger = stackRefreshTriggerFor(refreshes);
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:stack",
    tag: WS_METHODS.pullRequestsStack,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsStack, input),
    staleTimeMs: 60_000,
    idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
    refreshTrigger: stackRefreshTrigger,
  });
}

export function pullRequestDetailToVcsStatus(
  detail: PullRequestDetail | PullRequestSummary,
): NonNullable<VcsStatusResult["pr"]> {
  return {
    number: detail.number,
    title: detail.title,
    url: detail.url,
    baseRef: detail.baseBranch,
    headRef: detail.headBranch,
    state: detail.state,
    ...(detail.isDraft === true ? { isDraft: true } : {}),
    updatedAt: detail.updatedAt,
  };
}

export function createPullRequestEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | PullRequestDiffLoader.PullRequestDiffLoader | R,
    E
  >,
  onAnswer: PullRequestAnswerHandlers = {},
) {
  const refreshes = createPullRequestRefreshAtomFamily(runtime);
  const refRefreshTrigger = refRefreshTriggerFor(refreshes);
  const listRefreshTrigger = listRefreshTriggerFor(refreshes);
  const listStatsRefreshTrigger = listStatsRefreshTriggerFor(refreshes);
  const refreshesForRefFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, PullRequestRef];
    const trigger = refRefreshTrigger({ environmentId, input });
    const base = refreshes({ environmentId, input: {} });
    return Atom.make((get) => {
      const revision = get(trigger);
      const current = get(base);
      if (revision === 0) {
        return current._tag === "Failure" ? current : AsyncResult.initial(true);
      }
      return AsyncResult.map(current, () => revision);
    }).pipe(Atom.setIdleTTL(5 * 60_000));
  });
  const refreshesForRef = normalizePullRequestQuery((target) =>
    refreshesForRefFamily(refRefreshKey(target.environmentId, target.input)),
  );
  // Cox servers do not signal link changes, so linked threads poll; a change to the ref still
  // refreshes them at once.
  const linkedThreadsRefreshes = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, PullRequestRef];
    return refRefreshTrigger({ environmentId, input });
  });
  const commandScheduler = createAtomCommandScheduler();
  const routedRequest = createPullRequestRouter();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const heldActivity = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:activity",
      persistence: persistQuery(PullRequestActivity),
      tag: WS_METHODS.pullRequestsActivity,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsActivity, input),
      staleTimeMs: PULL_REQUEST_ACTIVITY_STALE_TIME_MS,
      refreshTrigger: refRefreshTrigger,
    }),
  );
  const activityReaders = Atom.family(
    (held: ReturnType<typeof heldActivity>) =>
      held.pipe(revalidateOnMount(PULL_REQUEST_ACTIVITY_STALE_TIME_MS)) as typeof held,
  );
  const activity = (target: Parameters<typeof heldActivity>[0]) =>
    activityReaders(heldActivity(target));
  const detailAnswerAtoms = Atom.family((_key: string) =>
    Atom.make<{ readonly value: PullRequestDetail; readonly version: number } | null>(null).pipe(
      Atom.setIdleTTL(5 * 60_000),
    ),
  );
  const detailAnswers = normalizePullRequestQuery((target) =>
    detailAnswerAtoms(JSON.stringify(target)),
  );
  const detailLabel = "environment-data:pull-requests:detail";
  const detailPersistence = persistQuery(PullRequestDetailSchema);
  const detail = normalizePullRequestQuery(
    actionPatchedQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: detailLabel,
        persistence: detailPersistence,
        tag: WS_METHODS.pullRequestsDetail,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsDetail, input),
        staleTimeMs: 60_000,
        // No server event reports an edit made on the host, and never final: a merged pull
        // request's title and description stay editable. Longer than the server's 60 s detail
        // cache: at 60 s a re-read races that cache's expiry and can get the old answer again.
        refreshIntervalMs: 65_000,
        refreshTrigger: refRefreshTrigger,
        onAnswer: (target, value, registry) =>
          Effect.sync(() => {
            registry.update(detailAnswers(target), (previous) => ({
              value,
              version: (previous?.version ?? 0) + 1,
            }));
            for (const node of registry.getNodes().keys()) {
              if (typeof node !== "string")
                detailObservers.get(node)?.(registry, target.environmentId, target.input, value);
            }
          }).pipe(Effect.andThen(() => onAnswer.detail?.(target, value, registry) ?? Effect.void)),
      }),
      {
        label: detailLabel,
        persistence: detailPersistence,
        onAnswer: onAnswer.detail,
        concerns: samePullRequest,
        rereadWithoutReply: true,
        rereads: (value, reply) =>
          !isStalePullRequestReply(value, reply) &&
          ((value.state === "closed" && reply.state === "open") ||
            (reply.headSha !== undefined && reply.headSha !== value.headSha)),
        patch: (_input, value, _reference, reply) => {
          if (isStalePullRequestReply(value, reply)) return value;
          const patched = {
            ...value,
            ...pickDefined(reply, [
              "title",
              "url",
              "author",
              "state",
              "isDraft",
              "mergeability",
              "additions",
              "deletions",
              "changedFiles",
              "headBranch",
              "baseBranch",
              "updatedAt",
              "mergedAt",
              "closedAt",
              "autoMergeEnabled",
              "autoMergeMethod",
              "mergeQueue",
            ]),
          };
          if (reply.autoMergeEnabled !== false) return patched;
          const {
            autoMergeMethod: _disarmed,
            mergeQueue: _unqueued,
            ...withoutAutoMerge
          } = patched;
          return withoutAutoMerge;
        },
      },
    ),
  );
  const loadedDetails = (
    registry: AtomRegistry.AtomRegistry,
    target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef },
  ) =>
    [
      detail({ ...target, input: { ...target.input, allowStale: undefined } }),
      detail({ ...target, input: { ...target.input, allowStale: false } }),
    ].filter((atom) => registry.getNodes().has(atom));
  const detailReadVersions = Atom.family((source: ReturnType<typeof detail>) =>
    Atom.family((answer: ReturnType<typeof detailAnswers>) =>
      Atom.make((get) => {
        const result = get(source);
        const latest = get(answer);
        return result._tag === "Success" && !result.waiting && result.value === latest?.value
          ? latest.version
          : Option.getOrElse(get.self<number>(), () => 0);
      }).pipe(Atom.setIdleTTL(5 * 60_000)),
    ),
  );
  const detailReadVersion = normalizePullRequestQuery((target) =>
    detailReadVersions(detail(target))(detailAnswers(target)),
  );
  const previewPersistence = persistQuery(PullRequestPreview);
  const previewQuery = (label: string) =>
    normalizePullRequestQuery(
      actionPatchedQuery(
        createEnvironmentRpcQueryAtomFamily(runtime, {
          label,
          persistence: previewPersistence,
          tag: WS_METHODS.pullRequestsPreview,
          execute: (input) => routedRequest(WS_METHODS.pullRequestsPreview, input),
          staleTimeMs: 60_000,
          refreshTrigger: refRefreshTrigger,
        }),
        {
          label,
          persistence: previewPersistence,
          concerns: samePullRequest,
          rereadWithoutReply: true,
          patch: (_input, value, _reference, reply) =>
            value.updatedAt === undefined && value.observedAt === undefined
              ? "refresh"
              : isStalePullRequestReply(value, reply)
                ? value
                : {
                    ...value,
                    ...pickDefined(reply, [
                      "title",
                      "url",
                      "author",
                      "state",
                      "isDraft",
                      "updatedAt",
                      "observedAt",
                    ]),
                  },
        },
      ),
    );
  const preview = previewQuery("environment-data:pull-requests:preview");
  const previewCard = previewQuery("environment-data:pull-requests:preview-card");
  const labelCandidates = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:label-candidates",
      tag: WS_METHODS.pullRequestsLabelCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsLabelCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  const reviewGuide = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:review-guide",
      persistence: persistQuery(PullRequestReviewGuideResult),
      tag: WS_METHODS.pullRequestsReviewGuide,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewGuide, input),
      staleTimeMs: 60_000,
      refreshTrigger: refRefreshTrigger,
      ...(onAnswer.reviewGuide === undefined ? {} : { onAnswer: onAnswer.reviewGuide }),
    }),
  );
  const reviewerCandidates = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:reviewer-candidates",
      tag: WS_METHODS.pullRequestsReviewerCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewerCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  const reviewerSearch = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:reviewer-search",
    tag: WS_METHODS.pullRequestsReviewerCandidates,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewerCandidates, input),
    staleTimeMs: 60_000,
  });
  const loadDiff = Effect.fn("PullRequests.loadDiff")(function* (input: PullRequestDiffInput) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const loader = yield* PullRequestDiffLoader.PullRequestDiffLoader;
    const prepared = yield* SubscriptionRef.get(supervisor.prepared);
    if (Option.isNone(prepared)) {
      return yield* new EnvironmentHttpConnectionNotReadyError({
        message: "The environment HTTP connection is not ready.",
      });
    }
    return yield* loader.load(prepared.value, input);
  });

  const runAction = Effect.fn("PullRequests.runAction")(function* (
    input: PullRequestActionInput & {
      readonly resolveMergeMethod?: (detail: PullRequestDetail) => PullRequestMergeMethod;
    },
  ) {
    const { resolveMergeMethod, ...actionInput } = input;
    let preparedInput = actionInput;
    if (actionInput.action === "merge" && resolveMergeMethod !== undefined) {
      const { projectId, host, repository, number } = actionInput;
      const reference = { projectId, host, repository, number, allowStale: false };
      const detail = yield* routedRequest(WS_METHODS.pullRequestsDetail, reference);
      if (!canPerformPullRequestAction(detail, "merge")) {
        return yield* new PullRequestOperationError({
          operation: "runAction",
          detail: "This pull request cannot be merged.",
        });
      }
      if (detail.capabilities.stackActions) {
        const stack = yield* routedRequest(WS_METHODS.pullRequestsStack, reference);
        if (stack !== null) {
          return yield* new PullRequestOperationError({
            operation: "runAction",
            detail: "Open this pull request to merge its stack.",
          });
        }
      }
      const mergeMethod = yield* Effect.try({
        try: () => resolveMergeMethod(detail),
        catch: (cause) =>
          new PullRequestOperationError({
            operation: "runAction",
            detail: cause instanceof Error ? cause.message : "Could not choose a merge method.",
          }),
      });
      // Without a head the caller showed, pin to the one this read judged mergeable.
      preparedInput = {
        ...actionInput,
        mergeMethod,
        ...(actionInput.expectedHeadSha === undefined && detail.headSha !== undefined
          ? { expectedHeadSha: detail.headSha }
          : {}),
      };
    }
    return yield* routedRequest(WS_METHODS.pullRequestsRunAction, {
      ...preparedInput,
      replyWithSummary: true,
    });
  });
  const actionReplyReaders = (registry: AtomRegistry.AtomRegistry) =>
    Array.from(registry.getNodes().keys()).flatMap((atom) => {
      const patch = typeof atom === "string" ? undefined : actionReplyPatches.get(atom);
      return patch === undefined ? [] : [patch];
    });
  const readsInFlight = (registry: AtomRegistry.AtomRegistry): ReadonlySet<object> =>
    new Set(actionReplyReaders(registry).flatMap((reader) => reader.pendingRead(registry) ?? []));
  const applyActionReply = Effect.fn("PullRequests.applyActionReply")(function* (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    reference: PullRequestRef,
    reply: PullRequestSummary | undefined,
    readsBeforeSend: ReadonlySet<object>,
  ) {
    for (const reader of actionReplyReaders(registry)) {
      yield* reader.apply(registry, environmentId, reference, reply, readsBeforeSend);
    }
    if (reply !== undefined && reference.expectedAccountId === undefined) {
      yield* (
        onAnswer.actionReply?.({ environmentId, input: reference }, reply, registry) ?? Effect.void
      );
    }
  });
  const listLabel = "environment-data:pull-requests:list";
  const listPersistence = persistQuery(PullRequestListResult);

  const checks = normalizePullRequestQuery(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:checks",
      persistence: persistQuery(Schema.NullOr(PullRequestChecks)),
      tag: WS_METHODS.pullRequestsChecks,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsChecks, input),
      staleTimeMs: 45_000,
      refreshTrigger: refRefreshTrigger,
      ...(onAnswer.checks === undefined ? {} : { onAnswer: onAnswer.checks }),
    }),
  );

  return {
    refreshes,
    refreshesForRef,
    linkedThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads",
      persistence: persistQuery(PullRequestLinkedThreadsResult),
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      refreshIntervalMs: 10_000,
      refreshTrigger: ({ environmentId, input }) =>
        linkedThreadsRefreshes(refRefreshKey(environmentId, input)),
    }),
    linkedThreadsUncached: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads-uncached",
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    list: actionPatchedQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: listLabel,
        persistence: listPersistence,
        tag: WS_METHODS.pullRequestsList,
        staleTimeMs: 30_000,
        refreshTrigger: ({ environmentId, input }) =>
          input.cursors === undefined ? listRefreshTrigger({ environmentId, input }) : undefined,
        ...(onAnswer.list === undefined ? {} : { onAnswer: onAnswer.list }),
      }),
      {
        label: listLabel,
        persistence: listPersistence,
        onAnswer: onAnswer.list,
        concerns: (input, reference) =>
          reference.expectedAccountId === undefined &&
          (input.projectId === undefined || input.projectId === reference.projectId) &&
          (input.projectIds === undefined || input.projectIds.includes(reference.projectId)) &&
          (input.host === undefined ||
            reference.host === undefined ||
            input.host.toLowerCase() === reference.host.toLowerCase()),
        refreshedByServer: (input) => input.cursors === undefined,
        patch: patchListWithReply,
        observeDetail: (value, reference, detail) => {
          const entries = withObservedPullRequestMergeability(value.entries, reference, detail);
          return entries === value.entries ? value : { ...value, entries };
        },
      },
    ),
    /**
     * Its own query because the listing is quicker without them — measured over twelve
     * repositories, ~4.0s against ~7.1s — so the rows arrive first and their stats a moment
     * later.
     */
    listStats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:list-stats",
      persistence: persistPullRequestStats(),
      tag: WS_METHODS.pullRequestsListStats,
      staleTimeMs: 60_000,
      refreshTrigger: listStatsRefreshTrigger,
      ...(onAnswer.listStats === undefined ? {} : { onAnswer: onAnswer.listStats }),
    }),
    filterOptions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:filter-options",
      tag: WS_METHODS.pullRequestsFilterOptions,
      staleTimeMs: 5 * 60_000,
    }),
    detail,
    detailReadVersion,
    preview,
    previewCard,
    checks,
    activity,
    artifacts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:artifacts",
      tag: WS_METHODS.pullRequestsArtifacts,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsArtifacts, input),
      staleTimeMs: 60_000,
    }),
    threadComments: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:thread-comments",
      tag: WS_METHODS.pullRequestsThreadComments,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsThreadComments, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.cursor]),
      },
    }),
    diff: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:diff",
      persistence: persistQuery(PullRequestDiffResult),
      staleTimeMs: 60_000,
      execute: loadDiff,
    }),
    diffFileContents: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:diff-file-contents",
      tag: WS_METHODS.pullRequestsDiffFileContents,
      // A read is safe to resend, and the viewer keeps a failed load, so a line link would stop.
      execute: (input) =>
        resendAfterSocketLoss(routedRequest(WS_METHODS.pullRequestsDiffFileContents, input)),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.projectId,
            input.host?.toLowerCase() ?? null,
            input.repository,
            input.number,
            input.commit ?? null,
            input.changeType,
            input.oldPath,
            input.newPath,
          ]),
      },
    }),
    // Normalized like `detail`: queries are keyed by the serialized input, so another field order
    // is another query, and a refresh through one reference would miss the other.
    filesViewed: normalizePullRequestQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:pull-requests:files-viewed",
        persistence: persistQuery(PullRequestFilesViewedResult),
        tag: WS_METHODS.pullRequestsFilesViewed,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsFilesViewed, input),
        staleTimeMs: 15_000,
      }),
    ),
    changeBreakdown: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:change-breakdown",
      persistence: persistQuery(PullRequestChangeBreakdown),
      tag: WS_METHODS.pullRequestsChangeBreakdown,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsChangeBreakdown, input),
      staleTimeMs: 60_000,
      refreshTrigger: refRefreshTrigger,
    }),
    /**
     * One write in flight per change request: the host applies these in order, and a reader
     * ticking down a file list faster than the round trip would otherwise race their own presses.
     */
    setFilesViewed: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-files-viewed",
      tag: WS_METHODS.pullRequestsSetFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetFilesViewed, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.projectId, input.repository, input.number]),
      },
    }),
    runAction: createEnvironmentRpcCommand(runtime, {
      tag: WS_METHODS.pullRequestsRunAction,
      label: "environment-data:pull-requests:run-action",
      execute: runAction,
      onStart: (_target, registry) => readsInFlight(registry),
      onSuccess: Effect.fnUntraced(function* (
        { environmentId, input },
        registry,
        reply,
        readsBeforeSend: ReadonlySet<object> | undefined,
      ) {
        const { projectId, host, repository, number, expectedAccountId } = input;
        const reference = {
          projectId,
          ...(host === undefined ? {} : { host }),
          repository,
          number,
          ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
        };
        yield* applyActionReply(
          registry,
          environmentId,
          reference,
          reply,
          readsBeforeSend ?? new Set(),
        );
        if (input.action !== "approve-workflows") return;
        const query = checks({ environmentId, input: reference });
        if (!registry.getNodes().get(query)?.listeners.size) return;
        if (Option.getOrUndefined(AsyncResult.value(registry.get(query))) === null) return;
        registry.refresh(query);
        yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true }).pipe(
          Effect.ignore,
        );
      }),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update",
      tag: WS_METHODS.pullRequestsUpdate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdate, input),
      onSuccess: (target, registry) => Effect.sync(() => registry.refresh(preview(target))),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    comment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:comment",
      tag: WS_METHODS.pullRequestsComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update-comment",
      tag: WS_METHODS.pullRequestsUpdateComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdateComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input: { projectId, host, repository, number } }, registry) =>
        Effect.sync(() =>
          registry.refresh(
            activity({
              environmentId,
              input: { projectId, ...(host === undefined ? {} : { host }), repository, number },
            }),
          ),
        ),
    }),
    submitReview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:submit-review",
      tag: WS_METHODS.pullRequestsSubmitReview,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSubmitReview, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    replyToThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:reply-to-thread",
      tag: WS_METHODS.pullRequestsReplyToThread,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReplyToThread, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    reviewerCandidates,

    reviewerSearch,
    requestReviewers: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:request-reviewers",
      tag: WS_METHODS.pullRequestsRequestReviewers,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsRequestReviewers, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { reviewers, requested } = target.input;
          const candidatesAtom = reviewerCandidates(target);
          const candidates = AsyncResult.getOrElse(registry.get(candidatesAtom), () => null);
          const selected =
            candidates?.candidates.filter((candidate) =>
              reviewers.some(
                (reviewer) => reviewer.id === candidate.id && reviewer.kind === candidate.kind,
              ),
            ) ?? [];
          const missingIdentities = selected.length < reviewers.length;
          updateCached(
            registry,
            candidatesAtom,
            (value) => ({
              ...value,
              candidates: value.candidates.map((candidate) =>
                selected.includes(candidate) ? { ...candidate, isRequested: requested } : candidate,
              ),
            }),
            missingIdentities,
          );
          const selectedLogins = new Set(
            selected.map((candidate) => candidate.login.toLowerCase()),
          );
          const updateReviewers = (
            actors: ReadonlyArray<PullRequestActor>,
            keep = (_actor: PullRequestActor) => false,
          ) =>
            requested
              ? [
                  ...actors,
                  ...selected
                    .filter(
                      (candidate) =>
                        !actors.some(
                          (actor) => actor.login.toLowerCase() === candidate.login.toLowerCase(),
                        ),
                    )
                    .map(({ login, name, avatarUrl }) => ({ login, name, avatarUrl })),
                ]
              : actors.filter(
                  (actor) => !selectedLogins.has(actor.login.toLowerCase()) || keep(actor),
                );
          for (const atom of loadedDetails(registry, target)) {
            updateCached(
              registry,
              atom,
              (value) => ({
                ...value,
                reviewers: updateReviewers(value.reviewers),
              }),
              missingIdentities,
            );
          }
          updateCached(
            registry,
            activity(target),
            (value) => ({
              ...value,
              reviewers:
                value.reviewers === undefined
                  ? undefined
                  : updateReviewers(value.reviewers, (actor) =>
                      value.comments.some(
                        (comment) =>
                          (comment.kind === "review" || comment.kind === "review-comment") &&
                          comment.author?.login.toLowerCase() === actor.login.toLowerCase(),
                      ),
                    ),
            }),
            missingIdentities,
          );
        }),
    }),
    reviewGuide,
    generateReviewGuide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:generate-review-guide",
      tag: WS_METHODS.pullRequestsGenerateReviewGuide,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsGenerateReviewGuide, input),
      onSuccess: (target, registry, result) =>
        Effect.sync(() => {
          updateCached(registry, reviewGuide(target), () => result, true);
        }),
    }),
    labelCandidates,
    setLabels: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-labels",
      tag: WS_METHODS.pullRequestsSetLabels,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetLabels, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { labels, applied } = target.input;
          const candidatesAtom = labelCandidates(target);
          const candidates = AsyncResult.getOrElse(registry.get(candidatesAtom), () => null);
          const names = new Set(labels);
          updateCached(registry, candidatesAtom, (value) => ({
            ...value,
            candidates: value.candidates.map((candidate) =>
              names.has(candidate.name) ? { ...candidate, isApplied: applied } : candidate,
            ),
          }));
          for (const atom of loadedDetails(registry, target)) {
            updateCached(registry, atom, (value) => ({
              ...value,
              labels: applied
                ? [
                    ...value.labels,
                    ...labels
                      .filter((name) => !value.labels.some((label) => label.name === name))
                      .map((name) => ({
                        name,
                        color:
                          candidates?.candidates.find((candidate) => candidate.name === name)
                            ?.color ?? null,
                      })),
                  ]
                : value.labels.filter((label) => !names.has(label.name)),
            }));
          }
        }),
      onSettled: (target, registry, exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) registry.refresh(labelCandidates(target));
        }),
    }),
    setThreadResolution: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-thread-resolution",
      tag: WS_METHODS.pullRequestsSetThreadResolution,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetThreadResolution, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    setReaction: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-reaction",
      tag: WS_METHODS.pullRequestsSetReaction,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetReaction, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    /**
     * A separate request rather than a flag on a read, so only a person's refresh spends
     * host requests while every silent re-read shares the cache.
     */
    invalidate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:invalidate",
      tag: WS_METHODS.pullRequestsInvalidate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsInvalidate, input),
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          if (input.reference !== undefined) {
            registry.refresh(preview({ environmentId, input: input.reference }));
            registry.refresh(previewCard({ environmentId, input: input.reference }));
          }
        }),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
