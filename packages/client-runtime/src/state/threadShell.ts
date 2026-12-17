import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadFamily,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import {
  shellRuntime,
  threadFollowsConnection,
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
} from "./models.ts";
import { sameData, sameDataIgnoring } from "./sameData.ts";
import { getShellArrayReplacementIndex } from "./shellReducer.ts";
import { presentThreadShell, shellHasPendingUserInput, threadRuntimeIsActive } from "./models.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { type EnvironmentConnectionPhase } from "../connection/presentation.ts";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
  threadRefsEqual,
} from "./entities.ts";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_SCOPED_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> = new Map();
const EMPTY_SUBAGENT_REQUESTS: ReadonlyMap<ThreadId, PendingSubagentRequest> = new Map();
const EMPTY_SIDE_CHATS_BY_PARENT: ReadonlyMap<
  ThreadId,
  ReadonlyArray<OrchestrationV2ThreadShell>
> = new Map();
const EMPTY_THREAD_SHELLS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

// An async question outlives the subagent's run, but once that run ends the
// parent is no longer waiting on the answer, so it stops counting as input.
// The activity run stays set when a follow-up is queued behind a blocked run;
// older servers omit it, so fall back to the latest run's status.
const isChildRunLive = (thread: Pick<OrchestrationV2ThreadShell, "activityRunStatus" | "status">) =>
  thread.activityRunStatus !== undefined
    ? thread.activityRunStatus !== null
    : thread.status === "preparing" ||
      thread.status === "starting" ||
      thread.status === "running" ||
      thread.status === "waiting";

/**
 * Whether a thread shows under its parent rather than in thread lists: a
 * subagent, a side chat, or a task a linked environment delegated here whose parent the
 * client lists (`delegatedUnderParent`, by thread key). A task whose parent
 * the client cannot list stays in the lists, so its work is never out of reach.
 */
export function isShownUnderParent(
  ref: ScopedThreadRef,
  lineage: OrchestrationV2ThreadShell["lineage"],
  delegatedUnderParent: ReadonlySet<string>,
): boolean {
  return !isListedThreadLineage(lineage) || delegatedUnderParent.has(threadKey(ref));
}

const requestOf = (thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null => {
  const kind = thread.pendingRuntimeRequest?.kind;
  if (kind === undefined || kind === "auth_refresh") return null;
  return kind === "user_input" ? "user_input" : "approval";
};

// A wait only the user can end has no card and outlives the child's run; its end wakes the child.
const waitsOnUser = (thread: OrchestrationV2ThreadShell) =>
  backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? []);

/** Provider-native
    subagents ask on their parent, so they are skipped. */
export function subagentRequest(thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null {
  if (
    (thread.lineage.relationshipToParent !== "subagent" && thread.delegatedFrom === undefined) ||
    isProviderNativeSubagentThread(thread)
  ) {
    return null;
  }
  // A link card still asks the user after the run that posted it ends.
  return (
    (isChildRunLive(thread) || thread.pendingRuntimeRequest?.userOnly === true
      ? requestOf(thread)
      : null) ?? (waitsOnUser(thread) ? "user_input" : null)
  );
}

/**
 * A side chat asks its user directly, so questions roll up to the parent as well as approvals,
 * when its own row would show them.
 */
function sideChatRequest(thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null {
  const kind = thread.pendingRuntimeRequest?.kind;
  if (kind === undefined || kind === "auth_refresh" || thread.lineage.sideChat !== true) {
    return null;
  }
  if (kind !== "user_input") return "approval";
  return shellHasPendingUserInput(thread) ? "user_input" : null;
}

const asksParent = (thread: OrchestrationV2ThreadShell) =>
  subagentRequest(thread) !== null || sideChatRequest(thread) !== null;

/**
 * The threads to flag for a subagent's live approval, up its
 * subagent chain and through a side chat to its parent. `delegated` are tasks this
 * environment's threads delegated to linked environments, with what each one, or its
 * own subagents, asks.
 */
const atOrAfter = (at: DateTime.Utc | null | undefined, since: DateTime.Utc) =>
  at != null && DateTime.toEpochMillis(at) >= DateTime.toEpochMillis(since);
const wakeIsPending = (parent: OrchestrationV2ThreadShell, askedAt: DateTime.Utc) =>
  parent.status === "queued" ||
  !(
    atOrAfter(parent.latestRunRequestedAt, askedAt) ||
    ((parent.status === "interrupted" || parent.status === "cancelled") &&
      atOrAfter(parent.latestRunCompletedAt, askedAt))
  );

function pendingSubagentRequestsByThread(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  delegated: ReadonlyArray<{
    readonly parentThreadId: ThreadId;
    readonly request: PendingSubagentRequest;
    readonly userOnly: boolean;
  }> = [],
): ReadonlyMap<ThreadId, PendingSubagentRequest> {
  const requests = new Map<ThreadId, PendingSubagentRequest>();
  let byId: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> | undefined;
  const flag = (
    firstParentId: ThreadId | null,
    request: PendingSubagentRequest,
    seen: Set<ThreadId>,
    allowUserInput = false,
  ) => {
    byId ??= new Map(threads.map((thread) => [thread.id, thread] as const));
    let parentId = firstParentId;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (request === "user_input" && !allowUserInput && (!parent || isChildRunLive(parent)))
        return;
      if (requests.get(parentId) !== "approval") requests.set(parentId, request);
      parentId =
        parent?.lineage.relationshipToParent === "subagent" || parent?.lineage.sideChat === true
          ? parent.lineage.parentThreadId
          : null;
    }
  };
  for (const child of threads) {
    const parentId = child.lineage.parentThreadId;
    if (child.lineage.sideChat === true) {
      const request = sideChatRequest(child);
      if (parentId !== null && request !== null && requests.get(parentId) !== "approval") {
        requests.set(parentId, request);
      }
      continue;
    }
    if (child.lineage.relationshipToParent !== "subagent") continue;
    const request = subagentRequest(child);
    if (request === null) continue;
    const userOnly = waitsOnUser(child);
    if (request === "user_input" && !userOnly && parentId !== null && child.pendingRuntimeRequest) {
      byId ??= new Map(threads.map((t) => [t.id, t] as const));
      const parent = byId.get(parentId);
      if (parent && wakeIsPending(parent, child.pendingRuntimeRequest.createdAt)) continue;
    }
    flag(parentId, request, new Set([child.id]), userOnly);
  }
  for (const task of delegated) flag(task.parentThreadId, task.request, new Set(), task.userOnly);
  return requests.size === 0 ? EMPTY_SUBAGENT_REQUESTS : requests;
}

const sameRequests = (
  left: ReadonlyMap<ThreadId, PendingSubagentRequest>,
  right: ReadonlyMap<ThreadId, PendingSubagentRequest>,
): boolean => {
  if (left.size !== right.size) return false;
  for (const [threadId, request] of right) {
    if (left.get(threadId) !== request) return false;
  }
  return true;
};

export function childThreadInputsTitle(
  children: ReadonlyArray<Pick<EnvironmentThreadShell, "hasPendingApprovals" | "lineage">>,
): string {
  const approvals = children.filter((child) => child.hasPendingApprovals).length;
  const need = approvals === 0 ? "input" : approvals === children.length ? "approval" : "you";
  const sideChats = children.filter((child) => child.lineage.sideChat === true).length;
  const noun =
    sideChats === children.length ? "side chat" : sideChats === 0 ? "subagent" : "thread";
  return children.length === 1
    ? `${noun === "side chat" ? "Side chat" : "Subagent"} needs ${need}`
    : `${children.length} ${noun}s need ${need}`;
}

// Quiet shells hold through recorded opens (which only rank search, read from live
// shells) and, while a run streams, through timestamps, item counts and latest message.
// Only the zero crossing of the counts says whether a running thread has started. Once
// the run stops every other field counts again, so snooze wakes and failure times update.
function sameQuietThreadShell(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  return (
    previous.environmentId === next.environmentId &&
    previous.connectionPhase === next.connectionPhase &&
    previous.pendingSubagentRequest === next.pendingSubagentRequest &&
    sameQuietThread(previous.source, next.source, threadRuntimeIsActive(next.runtime))
  );
}

// Subscribe to the list once. Keeping its live rows alongside the quiet ones lets us
// skip rows whose last change was an open or a streaming tick.
function quietRows<Row>(
  source: Atom.Atom<ReadonlyArray<Row>>,
  key: (row: Row) => string,
  same: (held: Row, live: Row) => boolean,
) {
  const rows = Atom.make((get) => {
    const live = get(source);
    const previous = Option.getOrNull(get.self<{ live: typeof live; quiet: typeof live }>());
    if (!previous?.live.length) return { live, quiet: live };
    let byKey: Map<string, Row> | undefined;
    const quiet = live.map((row, index) => {
      let held = previous.quiet[index];
      if (held !== undefined && previous.live[index] === row) return held;
      // A family can insert or remove rows ahead of another family's streaming thread.
      if (held === undefined && byKey === undefined) return row;
      if (held === undefined || key(held) !== key(row)) {
        byKey ??= new Map(previous.quiet.map((item) => [key(item), item]));
        held = byKey.get(key(row));
      }
      return held !== undefined && held !== row && same(held, row) ? held : row;
    });
    return { live, quiet };
  });
  return Atom.make((get) => get(rows).quiet).pipe(Atom.withEquality(arrayElementsEqual<Row>));
}

const shellKey = (thread: EnvironmentThreadShell) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

const sameQuietThreadShellAndOpens = (
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
) => sameData(previous.source.opens, next.source.opens) && sameQuietThreadShell(previous, next);

/**
 * A quiet list of its own over `source`. It starts from live rows each time a reader mounts it,
 * so a picker that opens mid-run sorts by current timestamps rather than ones the shared list held.
 * `followOpens` is for a list that ranks by recorded opens, so a pick on another client moves it.
 */
export function quietThreadShellList(
  source: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>,
  options?: { readonly followOpens?: boolean },
) {
  return quietRows(
    source,
    shellKey,
    options?.followOpens === true ? sameQuietThreadShellAndOpens : sameQuietThreadShell,
  );
}

/** The server's side of `sameQuietThreadShell`. `running`: the run of `after` is active. */
export interface ThreadWorkspace {
  readonly projectId: OrchestrationV2ThreadShell["projectId"];
  readonly worktreePath: OrchestrationV2ThreadShell["worktreePath"];
}

const QUIET_IDLE_IGNORED_KEYS: ReadonlySet<string> = new Set(["opens"]);
const QUIET_RUNNING_IGNORED_KEYS: ReadonlySet<string> = new Set([
  "opens",
  "updatedAt",
  "itemCount",
  "visibleItemCount",
  "latestVisibleMessage",
]);

export function sameQuietThread(
  before: OrchestrationV2ThreadShell,
  after: OrchestrationV2ThreadShell,
  running: boolean,
): boolean {
  if (!running) {
    return sameDataIgnoring(before, after, QUIET_IDLE_IGNORED_KEYS);
  }
  return (
    before.itemCount > 0 === after.itemCount > 0 &&
    before.visibleItemCount > 0 === after.visibleItemCount > 0 &&
    sameDataIgnoring(before, after, QUIET_RUNNING_IGNORED_KEYS)
  );
}

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionPhaseAtom?: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
}) {
  // Point reads and aggregate lists share values without keeping an atom alive
  // for every listed thread. Replaced source objects can be collected.
  const scopedThreads = new WeakMap<
    OrchestrationV2ThreadShell,
    Map<string, EnvironmentThreadShell>
  >();
  const scopedThread = (
    environmentId: EnvironmentId,
    thread: OrchestrationV2ThreadShell,
    subagentRequests: ReadonlyMap<ThreadId, PendingSubagentRequest>,
    connectionPhase: EnvironmentConnectionPhase | undefined,
  ) => {
    let byEnvironment = scopedThreads.get(thread);
    if (byEnvironment === undefined) {
      byEnvironment = new Map();
      scopedThreads.set(thread, byEnvironment);
    }
    const request = subagentRequests.get(thread.id) ?? null;
    const key = `${environmentId}:${request ?? ""}:${connectionPhase ?? ""}`;
    let value = byEnvironment.get(key);
    if (value === undefined) {
      value = { ...presentThreadShell(environmentId, thread, request), connectionPhase };
      byEnvironment.set(key, value);
    }
    // A reconnect flips the phase of every environment at once. Idle rows keep their
    // identity, or each flip rebuilds every list holding them once per row.
    if (connectionPhase === undefined || !threadFollowsConnection(value)) return value;
    const phasedKey = `${key}:${connectionPhase}`;
    let phased = byEnvironment.get(phasedKey);
    if (phased === undefined) {
      phased = { ...value, connectionPhase };
      byEnvironment.set(phasedKey, phased);
    }
    return phased;
  };

  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<OrchestrationV2ThreadShell> => {
      const threads = get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS;
      // A family changes the list and its visibility filter together. Publish inside
      // the batch so subscribers never see new children with the old hidden keys.
      Atom.batch(() => get.setSelf(threads));
      return threads;
    }).pipe(Atom.withLabel(`environment-threads:${environmentId}`)),
  );

  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (threads.length === 0) {
        return EMPTY_THREAD_INDEX;
      }
      const index = new Map<ThreadId, OrchestrationV2ThreadShell>();
      for (let i = 0; i < threads.length; i += 1) {
        const thread = threads[i]!;
        index.set(thread.id, thread);
      }
      return index;
    }).pipe(Atom.withLabel(`environment-thread-index:${environmentId}`)),
  );

  // Side chats by parent, built once per change for every parent's row. Without side chats
  // it stays the same empty map, so those rows do no work.
  const environmentSideChatsByParentAtom = Atom.family((environmentId: EnvironmentId) => {
    let previousThreads: ReadonlyArray<OrchestrationV2ThreadShell> | undefined;
    let previous: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2ThreadShell>
    > = EMPTY_SIDE_CHATS_BY_PARENT;
    return Atom.make((get) => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (previousThreads !== undefined) {
        const replacedIndex = getShellArrayReplacementIndex(previousThreads, threads);
        if (
          replacedIndex !== undefined &&
          previousThreads[replacedIndex]?.lineage.sideChat !== true &&
          threads[replacedIndex]?.lineage.sideChat !== true
        ) {
          previousThreads = threads;
          return previous;
        }
      }
      previousThreads = threads;
      let byParent: Map<ThreadId, OrchestrationV2ThreadShell[]> | undefined;
      for (const thread of threads) {
        const parentId = thread.lineage.parentThreadId;
        if (thread.lineage.sideChat !== true || parentId === null) continue;
        byParent ??= new Map();
        const siblings = byParent.get(parentId);
        if (siblings) siblings.push(thread);
        else byParent.set(parentId, [thread]);
      }
      if (byParent === undefined) {
        previous = EMPTY_SIDE_CHATS_BY_PARENT;
        return previous;
      }
      let sameMap = byParent.size === previous.size;
      for (const [parentId, siblings] of byParent) {
        const prior = previous.get(parentId);
        if (prior !== undefined && prior.length === siblings.length) {
          let sameSiblings = true;
          for (let index = 0; index < prior.length; index += 1) {
            if (prior[index] !== siblings[index]) {
              sameSiblings = false;
              break;
            }
          }
          if (sameSiblings) {
            byParent.set(parentId, prior as OrchestrationV2ThreadShell[]);
            continue;
          }
        }
        sameMap = false;
      }
      if (sameMap) return previous;
      previous = byParent;
      return previous;
    }).pipe(Atom.withLabel(`environment-side-chats-by-parent:${environmentId}`));
  });

  // What an environment's own subagents ask. Kept apart from the tasks other
  // environments run for it, so two environments delegating to each other
  // never read each other's totals.
  const localSubagentRequestsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous = EMPTY_SUBAGENT_REQUESTS;
    return Atom.make((get) => {
      const next = pendingSubagentRequestsByThread(get(environmentThreadsAtom(environmentId)));
      if (sameRequests(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-local-subagent-requests:${environmentId}`));
  });

  // Flags for environments whose threads delegated tasks, counting what each task
  // or anything it delegated on asks. Each pass settles one more hop of a chain;
  // flags only grow, so environments delegating to each other settle too.
  const EMPTY_DELEGATED_REQUESTS: ReadonlyMap<
    EnvironmentId,
    ReadonlyMap<ThreadId, PendingSubagentRequest>
  > = new Map();
  let previousDelegatedRequests = EMPTY_DELEGATED_REQUESTS;
  const delegatedSubagentRequestsAtom = Atom.make((get) => {
    const tasksByDelegator = new Map<
      EnvironmentId,
      Array<{
        readonly runsIn: EnvironmentId;
        readonly thread: OrchestrationV2ThreadShell;
        readonly parentThreadId: ThreadId;
      }>
    >();
    for (const runsIn of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(runsIn))) {
        const from = thread.delegatedFrom;
        if (from === undefined || from.environmentId === runsIn) continue;
        const task = { runsIn, thread, parentThreadId: from.threadId };
        const tasks = tasksByDelegator.get(from.environmentId);
        if (tasks === undefined) tasksByDelegator.set(from.environmentId, [task]);
        else tasks.push(task);
      }
    }
    if (tasksByDelegator.size === 0) {
      previousDelegatedRequests = EMPTY_DELEGATED_REQUESTS;
      return previousDelegatedRequests;
    }
    let flags = new Map<EnvironmentId, ReadonlyMap<ThreadId, PendingSubagentRequest>>();
    const requestsOf = (environmentId: EnvironmentId) =>
      flags.get(environmentId) ?? get(localSubagentRequestsAtom(environmentId));
    for (let changed = true; changed;) {
      changed = false;
      const next = new Map(flags);
      for (const [environmentId, tasks] of tasksByDelegator) {
        const delegated = tasks.flatMap(({ runsIn, thread, parentThreadId }) => {
          const own = subagentRequest(thread);
          const nested = requestsOf(runsIn).get(thread.id);
          const request = own === "approval" ? own : (nested ?? own);
          return request === null
            ? []
            : [{ parentThreadId, request, userOnly: waitsOnUser(thread) }];
        });
        if (delegated.length === 0) continue;
        const requests = pendingSubagentRequestsByThread(
          get(environmentThreadsAtom(environmentId)),
          delegated,
        );
        if (sameRequests(requestsOf(environmentId), requests)) continue;
        next.set(environmentId, requests);
        changed = true;
      }
      flags = next;
    }
    if (flags.size === 0) {
      previousDelegatedRequests = EMPTY_DELEGATED_REQUESTS;
      return previousDelegatedRequests;
    }
    if (flags.size === previousDelegatedRequests.size) {
      let unchanged = true;
      for (const [envId, reqs] of flags) {
        const prior = previousDelegatedRequests.get(envId);
        if (prior === undefined || !sameRequests(prior, reqs)) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return previousDelegatedRequests;
    }
    previousDelegatedRequests = flags;
    return flags;
  }).pipe(Atom.withLabel("environment-delegated-subagent-requests"));

  const pendingSubagentRequestsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous = EMPTY_SUBAGENT_REQUESTS;
    return Atom.make((get) => {
      const next =
        get(delegatedSubagentRequestsAtom).get(environmentId) ??
        get(localSubagentRequestsAtom(environmentId));
      if (sameRequests(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-pending-subagent-requests:${environmentId}`));
  });

  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previousThreads: ReadonlyArray<OrchestrationV2ThreadShell> | undefined;
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (previousThreads !== undefined) {
        const replacedIndex = getShellArrayReplacementIndex(previousThreads, threads);
        if (
          replacedIndex !== undefined &&
          previousThreads[replacedIndex]?.id === threads[replacedIndex]?.id
        ) {
          previousThreads = threads;
          return previous;
        }
      }
      previousThreads = threads;
      if (
        previous.length === threads.length &&
        threads.every((thread, index) => previous[index]!.threadId === thread.id)
      ) {
        return previous;
      }
      const next = threads.map((thread) => ({
        environmentId,
        threadId: thread.id,
      }));
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-thread-refs:${environmentId}`));
  });

  const environmentThreadRefsByProjectAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ProjectId,
      ReadonlyArray<ScopedThreadRef>
    > = EMPTY_THREAD_REFS_BY_PROJECT;
    let previousThreads: ReadonlyArray<OrchestrationV2ThreadShell> | undefined;
    return Atom.make((get) => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (previousThreads !== undefined) {
        const replacedIndex = getShellArrayReplacementIndex(previousThreads, threads);
        if (
          replacedIndex !== undefined &&
          previousThreads[replacedIndex]?.id === threads[replacedIndex]?.id &&
          previousThreads[replacedIndex]?.projectId === threads[replacedIndex]?.projectId
        ) {
          previousThreads = threads;
          return previous;
        }
      }
      previousThreads = threads;
      const grouped = new Map<ProjectId, ScopedThreadRef[]>();
      for (const thread of threads) {
        const refs = grouped.get(thread.projectId);
        const ref = { environmentId, threadId: thread.id };
        if (refs === undefined) {
          grouped.set(thread.projectId, [ref]);
        } else {
          refs.push(ref);
        }
      }
      if (grouped.size === 0) {
        previous = EMPTY_THREAD_REFS_BY_PROJECT;
        return previous;
      }
      const next = new Map<ProjectId, ReadonlyArray<ScopedThreadRef>>();
      for (const [projectId, refs] of grouped) {
        const previousRefs = previous.get(projectId);
        next.set(
          projectId,
          previousRefs !== undefined && threadRefsEqual(previousRefs, refs) ? previousRefs : refs,
        );
      }
      if (next.size === previous.size) {
        const previousEntries = previous.entries();
        let unchanged = true;
        for (const [projectId, refs] of next) {
          const priorEntry = previousEntries.next().value;
          if (priorEntry === undefined || priorEntry[0] !== projectId || priorEntry[1] !== refs) {
            unchanged = false;
            break;
          }
        }
        if (unchanged) return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-refs-by-project:${environmentId}`));
  });

  const environmentRemovedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const catalog = get(input.catalogValueAtom);
      return catalog.isReady && !catalog.entries.has(environmentId);
    }).pipe(Atom.withLabel(`environment-removed:${environmentId}`)),
  );

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      if (get(environmentRemovedAtom(ref.environmentId))) return null;
      const source = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId) ?? null;
      return source === null
        ? null
        : scopedThread(
            ref.environmentId,
            source,
            get(pendingSubagentRequestsAtom(ref.environmentId)),
            input.connectionPhaseAtom === undefined
              ? undefined
              : get(input.connectionPhaseAtom(ref.environmentId)),
          );
    }).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  // Keeps the previous shell while only recorded opens or (during a run) streaming
  // ticks changed; anything that needs live opens or counts reads threadShellAtom.
  const quietThreadShellAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const next = get(threadShellAtomFamily(key));
      if (previous !== null && next !== null && sameQuietThreadShell(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-quiet-thread-shell:${key}`));
  });

  // Workspace pickers read only where the thread's files live, so runs, visits and
  // status changes leave them alone.
  const threadWorkspaceAtomFamily = Atom.family((key: string) => {
    let previous: ThreadWorkspace | null = null;
    return Atom.make((get) => {
      const shell = get(threadShellAtomFamily(key));
      if (shell === null) return (previous = null);
      if (previous?.projectId === shell.projectId && previous.worktreePath === shell.worktreePath) {
        return previous;
      }
      previous = { projectId: shell.projectId, worktreePath: shell.worktreePath };
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-workspace:${key}`));
  });

  const hasChildThreadInputsAtom = Atom.make((get) => {
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (get(environmentThreadsAtom(environmentId)).some(asksParent)) return true;
    }
    return false;
  }).pipe(Atom.withLabel("environment-has-child-thread-inputs"));

  const childrenByParentKeyAtom = Atom.make((get) => {
    const children = new Map<
      string,
      Array<{ readonly environmentId: EnvironmentId; readonly thread: OrchestrationV2ThreadShell }>
    >();
    const addChild = (
      parent: ScopedThreadRef,
      environmentId: EnvironmentId,
      thread: OrchestrationV2ThreadShell,
    ) => {
      const parentKey = threadKey(parent);
      const siblings = children.get(parentKey);
      if (siblings) siblings.push({ environmentId, thread });
      else children.set(parentKey, [{ environmentId, thread }]);
    };
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const parent = thread.lineage.parentThreadId;
        if (
          parent !== null &&
          (thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true)
        ) {
          addChild({ environmentId, threadId: parent }, environmentId, thread);
        } else if (thread.delegatedFrom !== undefined) {
          addChild(thread.delegatedFrom, environmentId, thread);
        }
      }
    }
    return children;
  }).pipe(Atom.withLabel("environment-children-by-parent-key"));

  // Child approvals and questions are hidden with their sidebar rows. Read their
  // shell summaries, without subscribing to every child transcript. A task
  // delegated to a linked environment is a child too, with its own subagents.
  const childThreadInputsAtomFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      if (!get(hasChildThreadInputsAtom)) {
        if (previous.length !== 0) previous = [];
        return previous;
      }
      const children = get(childrenByParentKeyAtom);
      const seen = new Set<string>([key]);
      const pending = [key];
      const next: EnvironmentThreadShell[] = [];
      for (const parent of pending) {
        for (const { environmentId, thread } of children.get(parent) ?? []) {
          const childKey = threadKey({ environmentId, threadId: thread.id });
          if (seen.has(childKey)) continue;
          seen.add(childKey);
          pending.push(childKey);
          if (asksParent(thread)) {
            next.push(
              scopedThread(
                environmentId,
                thread,
                get(pendingSubagentRequestsAtom(environmentId)),
                input.connectionPhaseAtom === undefined
                  ? undefined
                  : get(input.connectionPhaseAtom(environmentId)),
              ),
            );
          }
        }
      }
      // Indicators read only ids, titles and the request kind, so other shell
      // updates keep the old array.
      if (
        previous.length === next.length &&
        previous.every(
          (thread, index) =>
            thread.environmentId === next[index]?.environmentId &&
            thread.id === next[index]?.id &&
            thread.title === next[index]?.title &&
            thread.hasPendingApprovals === next[index]?.hasPendingApprovals,
        )
      ) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-child-thread-inputs:${key}`));
  });

  // A parent's side chats. Rows read only ids, titles and whether one needs the user, so
  // streaming updates keep the old array.
  const sideChatsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous = EMPTY_THREAD_SHELLS;
    return Atom.make((get) => {
      const sideChats = get(environmentSideChatsByParentAtom(ref.environmentId)).get(ref.threadId);
      if (sideChats === undefined) {
        previous = EMPTY_THREAD_SHELLS;
        return previous;
      }
      const subagentRequests = get(pendingSubagentRequestsAtom(ref.environmentId));
      const next = sideChats.map((thread) =>
        scopedThread(
          ref.environmentId,
          thread,
          subagentRequests,
          input.connectionPhaseAtom === undefined
            ? undefined
            : get(input.connectionPhaseAtom(ref.environmentId)),
        ),
      );
      if (
        previous.length === next.length &&
        previous.every(
          (thread, index) =>
            thread.id === next[index]?.id &&
            thread.title === next[index]?.title &&
            thread.hasPendingApprovals === next[index]?.hasPendingApprovals &&
            thread.hasPendingUserInput === next[index]?.hasPendingUserInput &&
            thread.pendingGuestMessageCount === next[index]?.pendingGuestMessageCount &&
            thread.pendingSubagentRequest === next[index]?.pendingSubagentRequest,
        )
      ) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-side-chats:${key}`));
  });

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const next: EnvironmentThreadShell[] = [];
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        const refs =
          get(environmentThreadRefsByProjectAtom(projectRef.environmentId)).get(
            projectRef.projectId,
          ) ?? EMPTY_SCOPED_THREAD_REFS;
        if (refs.length === 0) continue;
        const threads = get(environmentThreadIndexAtom(projectRef.environmentId));
        const subagentRequests = get(pendingSubagentRequestsAtom(projectRef.environmentId));
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = threads.get(ref.threadId);
          if (thread !== undefined) {
            next.push(
              scopedThread(
                ref.environmentId,
                thread,
                subagentRequests,
                input.connectionPhaseAtom === undefined
                  ? undefined
                  : get(input.connectionPhaseAtom(ref.environmentId)),
              ),
            );
          }
        }
      }
      if (arrayElementsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-shells-for-projects:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs: ScopedThreadRef[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      refs.push(...get(environmentThreadRefsAtom(environmentId)));
    }
    if (threadRefsEqual(previousThreadRefs, refs)) {
      return previousThreadRefs;
    }
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  const threadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const subagentRequests = get(pendingSubagentRequestsAtom(environmentId));
      const connectionPhase =
        input.connectionPhaseAtom === undefined
          ? undefined
          : get(input.connectionPhaseAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread, subagentRequests, connectionPhase));
      }
    }
    return next;
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("environment-thread-shell-list"),
  );

  const quietThreadShellsAtom = quietRows(threadShellsAtom, shellKey, sameQuietThreadShell).pipe(
    Atom.withLabel("environment-quiet-thread-shell-list"),
  );

  let previousDelegatedUnderParent: ReadonlySet<string> = new Set();
  const delegatedUnderParentAtom = Atom.make((get) => {
    const environmentIds = new Set(enabledEnvironmentIds(get(input.catalogValueAtom)));
    const next = new Set<string>();
    for (const environmentId of environmentIds) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const parent = thread.delegatedFrom;
        if (
          parent !== undefined &&
          environmentIds.has(parent.environmentId) &&
          // An archived parent leaves navigation; its task there stays listed on its own.
          get(environmentThreadIndexAtom(parent.environmentId)).get(parent.threadId)?.archivedAt ===
            null
        ) {
          next.add(threadKey({ environmentId, threadId: thread.id }));
        }
      }
    }
    if (
      next.size === previousDelegatedUnderParent.size &&
      [...next].every((key) => previousDelegatedUnderParent.has(key))
    ) {
      return previousDelegatedUnderParent;
    }
    previousDelegatedUnderParent = next;
    return next;
  }).pipe(Atom.withLabel("environment-delegated-under-parent"));

  // Lists that arrange threads read navigationThreadShellsAtom; search paths read
  // liveNavigationThreadShellsAtom so open recency stays current while searching.
  const liveNavigationThreadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const next: EnvironmentThreadShell[] = [];
    const underParent = get(delegatedUnderParentAtom);
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const subagentRequests = get(pendingSubagentRequestsAtom(environmentId));
      const connectionPhase =
        input.connectionPhaseAtom === undefined
          ? undefined
          : get(input.connectionPhaseAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        if (
          thread.archivedAt !== null ||
          isShownUnderParent({ environmentId, threadId: thread.id }, thread.lineage, underParent)
        ) {
          continue;
        }
        next.push(scopedThread(environmentId, thread, subagentRequests, connectionPhase));
      }
    }

    return next;
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("environment-live-navigation-thread-shells"),
  );

  const navigationThreadShellsAtom = quietRows(
    liveNavigationThreadShellsAtom,
    shellKey,
    sameQuietThreadShell,
  ).pipe(Atom.withLabel("environment-navigation-thread-shells"));

  // Quiet subagent children grouped by parent thread; suppresses streaming ticks on running subagents.
  const subagentChildrenByParentAtomFamily = Atom.family((environmentId: EnvironmentId) => {
    const quietThreads = quietRows(
      environmentThreadsAtom(environmentId),
      (thread) => thread.id,
      (before, after) => sameQuietThread(before, after, threadRuntimeIsActive(shellRuntime(after))),
    );
    const grouped = Atom.make((get) => {
      const next = new Map<ThreadId, OrchestrationV2ThreadShell[]>();
      for (const thread of get(quietThreads)) {
        if (thread.lineage.relationshipToParent !== "subagent") continue;
        if (thread.lineage.sideChat === true) continue;
        const parentId = thread.lineage.parentThreadId;
        if (parentId === null || parentId === thread.id) continue;
        const existing = next.get(parentId);
        if (existing) existing.push(thread);
        else next.set(parentId, [thread]);
      }
      return next;
    });
    return Atom.withEquality(grouped, (previous, next) => {
      if (next.size !== previous.size) return false;
      for (const [parentId, children] of next) {
        const prevChildren = previous.get(parentId);
        if (prevChildren === undefined || !arrayElementsEqual(prevChildren, children)) return false;
      }
      return true;
    }).pipe(Atom.withLabel(`environment-subagent-children-by-parent:${environmentId}`));
  });

  // Descendant subagent shells under a thread (direct children and nested sub-subagents).
  const descendantSubagentsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const childrenByParent = get(subagentChildrenByParentAtomFamily(ref.environmentId));
      if (!childrenByParent.has(ref.threadId)) return EMPTY_THREADS;
      const seen = new Set<ThreadId>([ref.threadId]);
      const queue: ThreadId[] = [ref.threadId];
      const next: OrchestrationV2ThreadShell[] = [];
      for (const parentId of queue) {
        for (const child of childrenByParent.get(parentId) ?? []) {
          if (seen.has(child.id)) continue;
          seen.add(child.id);
          next.push(child);
          queue.push(child.id);
        }
      }
      return next;
    }).pipe(
      Atom.withEquality(arrayElementsEqual<OrchestrationV2ThreadShell>),
      Atom.withLabel(`environment-descendant-subagents:${key}`),
    );
  });

  return {
    environmentThreadsAtom,
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom,
    threadRefsAtom,
    threadShellsAtom,
    quietThreadShellsAtom,
    liveNavigationThreadShellsAtom,
    navigationThreadShellsAtom,
    delegatedUnderParentAtom,
    pendingSubagentRequestsAtom,
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) => quietThreadShellAtomFamily(threadKey(ref)),
    threadWorkspaceAtom: (ref: ScopedThreadRef) => threadWorkspaceAtomFamily(threadKey(ref)),
    childThreadInputsAtom: (ref: ScopedThreadRef) => childThreadInputsAtomFamily(threadKey(ref)),
    descendantSubagentsAtom: (ref: ScopedThreadRef) =>
      descendantSubagentsAtomFamily(threadKey(ref)),
    sideChatsAtom: (ref: ScopedThreadRef) => sideChatsAtomFamily(threadKey(ref)),
  };
}
