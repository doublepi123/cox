import { createChildThreadApprovalsAtom } from "@t3tools/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentCatalogState,
  enabledEnvironmentIds,
} from "@t3tools/client-runtime/state/connections";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  startIdleThreadPageSaver,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@t3tools/client-runtime/state/threads";
import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { isBranchPullRequestLinkedElsewhere } from "@t3tools/client-runtime/thread-pull-requests";
import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";
import { environmentPresentations } from "./presentation";

export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const olderSettledThreads = createOlderSettledThreadAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
  environmentShell.statusAtom,
);
const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const environmentThreadStateAtom = environmentThreads.stateAtom;
export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);
/**
 * The host can finish a message's run before its dispatch reply arrives. An ended run proves the
 * host took the message, so the send settles instead of holding the composer and the thread's queue.
 */
export function settleTurnOnRunEnd<A, E>(
  dispatch: Promise<AtomCommandResult<A, E>>,
  registry: AtomRegistry.AtomRegistry,
  stateAtom: Atom.Atom<EnvironmentThreadState>,
  messageId: MessageId,
  resultForSequence: (sequence: number) => A,
): Promise<AtomCommandResult<A, E>> {
  let unsubscribe: (() => void) | undefined;
  let settled = false;
  const runEnded = new Promise<AtomCommandResult<A, E>>((resolve) => {
    unsubscribe = registry.subscribe(
      stateAtom,
      (state) => {
        const ended = Option.exists(state.data, (thread) =>
          thread.runs.some((run) => run.userMessageId === messageId && run.completedAt !== null),
        );
        if (ended) resolve(AsyncResult.success(resultForSequence(state.sequence)));
      },
      { immediate: true },
    );
    if (settled) unsubscribe();
  });
  return Promise.race([dispatch, runEnded]).finally(() => {
    settled = true;
    unsubscribe?.();
  });
}

export const startComposerTurn: typeof threadEnvironment.startTurn = {
  label: threadEnvironment.startTurn.label,
  run: (registry, target) => {
    const dispatch = threadEnvironment.startTurn.run(registry, target);
    const { environmentId, input } = target;
    if (input.bootstrap) return dispatch;
    return settleTurnOnRunEnd(
      dispatch,
      registry,
      environmentThreadDetails.stateAtom({ environmentId, threadId: input.threadId }),
      input.message.messageId,
      (sequence) => ({ sequence }),
    );
  },
};

export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
});
export const installIdleThreadPages = (registry: AtomRegistry.AtomRegistry) =>
  startIdleThreadPageSaver({
    registry,
    threadsAtom: environmentThreadShells.liveNavigationThreadShellsAtom,
    save: ({ environmentId, threadId }) =>
      void runAtomCommand(
        registry,
        environmentThreads.saveLatestPage,
        { environmentId, input: { threadId } },
        { reportFailure: false },
      ),
  });

export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("web-environment-thread:empty"),
);

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
  return state;
}

/** Whether another thread on this thread's shared checkout linked the branch pull request. */
export function useBranchPullRequestLinkedElsewhere(
  environmentId: EnvironmentId,
  thread: Pick<OrchestrationV2ThreadShell, "projectId" | "worktreePath" | "pullRequests"> | null,
  pr: { readonly url: string; readonly number: number } | null | undefined,
): boolean {
  return useAtomValue(
    threadEnvironment.snapshotAtom(environmentId),
    (snapshot) =>
      snapshot !== null &&
      thread !== null &&
      pr != null &&
      isBranchPullRequestLinkedElsewhere(snapshot.threads, thread, pr),
  );
}

const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status)))
  );
}

/** Keeps active primary-environment detail streams warm for instant thread switches. */
export function localKeepAliveEnvironmentIds(
  catalog: EnvironmentCatalogState,
): ReadonlyArray<EnvironmentId> {
  const environmentIds: Array<EnvironmentId> = [];
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    const entry = catalog.entries.get(environmentId);
    if (entry?.target._tag === "PrimaryConnectionTarget") {
      environmentIds.push(environmentId);
    }
  }
  return environmentIds;
}

export function createLocalKeepAliveEnvironmentIdsAtom(
  catalogValueAtom: Atom.Atom<EnvironmentCatalogState>,
) {
  let previous: ReadonlyArray<EnvironmentId> = [];
  return Atom.make((get): ReadonlyArray<EnvironmentId> => {
    const next = localKeepAliveEnvironmentIds(get(catalogValueAtom));
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("web-local-keep-alive-environment-ids"));
}

/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const running = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        isRunning(thread.status) ? [thread.id] : [],
      );
      if (arrayElementsEqual(previous, running)) return previous;
      previous = running;
      return running;
    }).pipe(Atom.withLabel(`web-running-thread-ids:${environmentId}`));
  });

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const threadIds = new Set(get(runningThreadIdsAtom(environmentId)));
      for (const threadId of previous?.get(environmentId) ?? []) {
        if (threadIds.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom))) continue;
        threadIds.add(threadId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state)) get.refreshSelf();
        });
      }
      for (const threadId of threadIds) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threadIds);
    }
    return kept;
  }).pipe(Atom.withLabel("web-running-thread-keep-alive"));
}

export const runningThreadKeepAliveAtom = createRunningThreadKeepAliveAtom({
  environmentIdsAtom: createLocalKeepAliveEnvironmentIdsAtom(environmentCatalog.catalogValueAtom),
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  stateAtom: environmentThreads.stateAtom,
});
