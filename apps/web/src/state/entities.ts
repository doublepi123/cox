import type * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThread,
  EnvironmentThreadShell,
  EnvironmentThreadStructure,
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_THREAD_HISTORY_META,
  quietThreadShellList,
  type EnvironmentThreadStatus,
  type ThreadHistoryMeta,
} from "@t3tools/client-runtime/state/threads";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import type { ModelSelection, ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type {
  EnvironmentId,
  NodeId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { delegatedChildIsWorking } from "@t3tools/client-runtime/state/models";
import {
  hasAnyThreadSubagents,
  hasSettledDelegatedChild,
} from "@t3tools/client-runtime/state/thread-subagents";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./projects";
import { useEnvironmentQuery } from "./query";
import { environmentPresentations } from "./presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import {
  allEnvironmentProjectSnapshotsReadyAtom,
  allEnvironmentShellsBootstrappedAtom,
} from "./shell";
import { environmentThreadDetails, environmentThreadShells, threadFamilies } from "./threads";
import { waitForAtomValue } from "./waitForAtomValue";

const EMPTY_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_VISIBLE_TURN_ITEMS: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = Object.freeze([]);

const EMPTY_PROJECT_ATOM = Atom.make<EnvironmentProject | null>(null).pipe(
  Atom.withLabel("web-project:empty"),
);
const EMPTY_THREAD_REFS_ATOM = Atom.make(EMPTY_THREAD_REFS).pipe(
  Atom.withLabel("web-thread-refs:empty"),
);
const EMPTY_THREAD_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(
  Object.freeze([]),
).pipe(Atom.withLabel("web-thread-shells:empty"));
const EMPTY_THREAD_SHELL_ATOM = Atom.make<EnvironmentThreadShell | null>(null).pipe(
  Atom.withLabel("web-thread-shell:empty"),
);
const EMPTY_THREAD_WORKSPACE_ATOM = Atom.make(null).pipe(
  Atom.withLabel("web-thread-workspace:empty"),
);
const EMPTY_THREAD_PROJECTION_ATOM = Atom.make<EnvironmentThread | null>(null).pipe(
  Atom.withLabel("web-thread-projection:empty"),
);
const EMPTY_THREAD_STATUS_ATOM = Atom.make<EnvironmentThreadStatus>("empty").pipe(
  Atom.withLabel("web-thread-status:empty"),
);
const EMPTY_THREAD_ERROR_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("web-thread-error:empty"),
);
const EMPTY_VISIBLE_TURN_ITEMS_ATOM = Atom.make(EMPTY_VISIBLE_TURN_ITEMS).pipe(
  Atom.withLabel("web-thread-visible-turn-items:empty"),
);
const EMPTY_CHECKPOINT_SUMMARIES_ATOM = Atom.make<ReadonlyArray<ThreadCheckpointSummary>>(
  Object.freeze([]),
).pipe(Atom.withLabel("web-thread-checkpoint-summaries:empty"));
const EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("web-assistant-message-text:empty"),
);
const EMPTY_LAST_VISITED_AT_ATOM = Atom.make<DateTime.Utc | null>(null).pipe(
  Atom.withLabel("web-thread-last-visited:empty"),
);
const EMPTY_UPDATED_AT_ATOM = Atom.make<DateTime.Utc | null>(null).pipe(
  Atom.withLabel("web-thread-updated-at:empty"),
);
const EMPTY_THREAD_HISTORY_ATOM = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META).pipe(
  Atom.withLabel("web-thread-history:empty"),
);

export function useThreadRefs(enabled = true): ReadonlyArray<ScopedThreadRef> {
  return useAtomValue(enabled ? environmentThreadShells.threadRefsAtom : EMPTY_THREAD_REFS_ATOM);
}

export function useEnvironmentThreadRefs(
  environmentId: EnvironmentId | null,
): ReadonlyArray<ScopedThreadRef> {
  return useAtomValue(
    environmentId === null
      ? EMPTY_THREAD_REFS_ATOM
      : environmentThreadShells.environmentThreadRefsAtom(environmentId),
  );
}

export function useProjects(): ReadonlyArray<EnvironmentProject> {
  return useAtomValue(environmentProjects.projectsAtom);
}

/**
 * Providers and host pressure are left out; read them with `useEnvironmentProviders()` and
 * `environmentHostPressureAtom`.
 */
export function useServerConfigs() {
  return useAtomValue(environmentPresentations.serverConfigsAtom);
}

function sameEnvironmentIdSet(
  previous: ReadonlySet<EnvironmentId>,
  next: ReadonlySet<EnvironmentId>,
): boolean {
  if (previous.size !== next.size) return false;
  const previousValues = previous.values();
  for (const id of next) {
    if (previousValues.next().value !== id) return false;
  }
  return true;
}

const serverConfigEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>(get(environmentPresentations.serverConfigsAtom).keys());
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameEnvironmentIdSet(previous, next) ? previous : next;
}).pipe(Atom.withLabel("web-server-config-environment-ids"));

const projectOrganizationEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (config.environment.capabilities.projectOrganization === true) {
      next.add(environmentId);
    }
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameEnvironmentIdSet(previous, next) ? previous : next;
}).pipe(Atom.withLabel("web-project-organization-environment-ids"));

const threadProjectMoveEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (config.environment.capabilities.threadProjectMove === true) {
      next.add(environmentId);
    }
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameEnvironmentIdSet(previous, next) ? previous : next;
}).pipe(Atom.withLabel("web-thread-project-move-environment-ids"));

const threadAutoSettleOptOutEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (config.environment.capabilities.threadAutoSettleOptOut === true) {
      next.add(environmentId);
    }
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameEnvironmentIdSet(previous, next) ? previous : next;
}).pipe(Atom.withLabel("web-thread-auto-settle-opt-out-environment-ids"));

/** Enabled environments whose server config has loaded; skips unrelated config pushes. */
export function useServerConfigEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return useAtomValue(serverConfigEnvironmentIdsAtom);
}

/** Enabled environments whose server supports pinning and archiving projects. */
export function useProjectOrganizationEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return useAtomValue(projectOrganizationEnvironmentIdsAtom);
}

/** Enabled environments whose server supports moving threads between projects. */
export function useThreadProjectMoveEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return useAtomValue(threadProjectMoveEnvironmentIdsAtom);
}

/** Enabled environments whose server supports opting a thread out of auto settlement. */
export function useThreadAutoSettleOptOutEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return useAtomValue(threadAutoSettleOptOutEnvironmentIdsAtom);
}

export function useThreadShells(enabled = true): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(
    enabled ? environmentThreadShells.threadShellsAtom : EMPTY_THREAD_SHELLS_ATOM,
  );
}

const destinationThreadShellsAtom = quietThreadShellList(environmentThreadShells.threadShellsAtom);

/** Thread shells held through streaming ticks and recorded opens while `enabled`. */
export function useDestinationThreadShells(
  enabled: boolean,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(enabled ? destinationThreadShellsAtom : EMPTY_THREAD_SHELLS_ATOM);
}

// Only the command palette reads this, and it mounts only while open, so it reseeds from live
// rows on each open. It ranks threads by recorded opens, so it follows them.
const paletteThreadShellsAtom = quietThreadShellList(environmentThreadShells.threadShellsAtom, {
  followOpens: true,
});

/** Thread shells held through streaming ticks while mounted, following recorded opens. */
export function usePaletteThreadShells(): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(paletteThreadShellsAtom);
}

export function useAllEnvironmentShellsBootstrapped(): boolean {
  return useAtomValue(allEnvironmentShellsBootstrappedAtom);
}

export function useAllEnvironmentProjectSnapshotsReady(): boolean {
  return useAtomValue(allEnvironmentProjectSnapshotsReadyAtom);
}

/** Tasks linked environments run for a listed thread, by thread key; lists show them under it. */
export function useDelegatedUnderParent(): ReadonlySet<string> {
  return useAtomValue(environmentThreadShells.delegatedUnderParentAtom);
}

export function useProject(ref: ScopedProjectRef | null): EnvironmentProject | null {
  return useAtomValue(ref === null ? EMPTY_PROJECT_ATOM : environmentProjects.projectAtom(ref));
}

export function useThreadShell(ref: ScopedThreadRef | null): EnvironmentThreadShell | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_SHELL_ATOM : environmentThreadShells.threadShellAtom(ref),
  );
}

/** The shell without its streaming timestamps; see quietThreadShellAtom. */
export function useQuietThreadShell(ref: ScopedThreadRef | null): EnvironmentThreadShell | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_SHELL_ATOM : environmentThreadShells.quietThreadShellAtom(ref),
  );
}

/** One field of the quiet shell; re-renders only when the selected value changes. */
export function useQuietThreadShellSelector<A>(
  ref: ScopedThreadRef | null,
  select: (shell: EnvironmentThreadShell | null) => A,
): A {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_SHELL_ATOM : environmentThreadShells.quietThreadShellAtom(ref),
    select,
  );
}

const selectShellModelInstanceId = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.modelSelection.instanceId;
const selectShellModel = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.modelSelection.model;

/** A thread's model. The shell can leave the thread out; its family read still carries the row. */
export function useThreadModelSelection(
  ref: ScopedThreadRef | null,
): Pick<ModelSelection, "instanceId" | "model"> | null {
  const instanceId = useQuietThreadShellSelector(ref, selectShellModelInstanceId);
  const model = useQuietThreadShellSelector(ref, selectShellModel);
  const family = useEnvironmentQuery(
    ref !== null && instanceId === null
      ? threadFamilies.familyAtom(ref.environmentId, ref.threadId)
      : null,
  );
  if (instanceId !== null && model !== null) return { instanceId, model };
  return family.data?.threads.find((row) => row.id === ref?.threadId)?.modelSelection ?? null;
}

/** The thread's `{ projectId, worktreePath }`, holding through non-workspace shell changes. */
export function useThreadWorkspace(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_WORKSPACE_ATOM : environmentThreadShells.threadWorkspaceAtom(ref),
  );
}

/** Every thread shell, held through streaming ticks and recorded opens unless `live` is set. */
export function useQuietThreadShells(live = false): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(
    live ? environmentThreadShells.threadShellsAtom : environmentThreadShells.quietThreadShellsAtom,
  );
}

export function useChildThreadInputs(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_SHELLS_ATOM : environmentThreadShells.childThreadInputsAtom(ref),
  );
}

export function useThreadProjection(ref: ScopedThreadRef | null): EnvironmentThread | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_PROJECTION_ATOM : environmentThreadDetails.threadAtom(ref),
  );
}

/** The thread's structure, held through streamed assistant and reasoning text; see ThreadStructure. */
export function useQuietThreadProjection(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStructure | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_PROJECTION_ATOM : environmentThreadDetails.quietThreadAtom(ref),
  );
}

const selectNodes = (thread: EnvironmentThreadStructure | null) => thread?.projection.nodes;
const selectSubagents = (thread: EnvironmentThreadStructure | null) =>
  thread?.projection.subagents ?? null;

export function useThreadNodes(ref: ScopedThreadRef | null): ThreadStructure["nodes"] | undefined {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_PROJECTION_ATOM : environmentThreadDetails.quietThreadAtom(ref),
    selectNodes,
  );
}

export function useThreadSubagents(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_PROJECTION_ATOM : environmentThreadDetails.quietThreadAtom(ref),
    selectSubagents,
  );
}

/** The detail's live visit mark, which the thread structure leaves out. */
export function useThreadLastVisitedAt(ref: ScopedThreadRef | null): DateTime.Utc | null {
  return useAtomValue(
    ref === null ? EMPTY_LAST_VISITED_AT_ATOM : environmentThreadDetails.lastVisitedAtAtom(ref),
  );
}

/** The detail's live `updatedAt`, which the thread structure leaves out. */
export function useThreadUpdatedAt(ref: ScopedThreadRef | null): DateTime.Utc | null {
  return useAtomValue(
    ref === null ? EMPTY_UPDATED_AT_ATOM : environmentThreadDetails.updatedAtAtom(ref),
  );
}

export function useThreadStatus(ref: ScopedThreadRef | null): EnvironmentThreadStatus {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_STATUS_ATOM : environmentThreadDetails.statusAtom(ref),
  );
}

export function useThreadError(ref: ScopedThreadRef | null): string | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_ERROR_ATOM : environmentThreadDetails.errorAtom(ref),
  );
}

export function useThreadHistory(ref: ScopedThreadRef | null): ThreadHistoryMeta {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_HISTORY_ATOM : environmentThreadDetails.historyAtom(ref),
  );
}

export function resolveThreadDetailRef(
  ref: ScopedThreadRef | null,
  options: {
    shellExists: boolean;
    waitForShell: boolean;
  },
): ScopedThreadRef | null {
  return ref !== null && (!options.waitForShell || options.shellExists) ? ref : null;
}

export function useThreadVisibleTurnItems(
  ref: ScopedThreadRef | null,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.visibleTurnItemsAtom(ref),
  );
}

/** Visible turn items held through streamed assistant text; see useAssistantMessageText. */
export function useTimelineVisibleTurnItems(
  ref: ScopedThreadRef | null,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.timelineVisibleTurnItemsAtom(ref),
  );
}

/** One assistant message's live text, or null when the thread does not hold the item. */
export function useAssistantMessageText(
  ref: ScopedThreadRef | null,
  itemId: string | undefined,
): string | null {
  return useAtomValue(
    ref === null || itemId === undefined
      ? EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM
      : environmentThreadDetails.assistantMessageTextAtom(ref, itemId),
  );
}

/** Visible turn items without their streamed text; see ThreadStructure. */
export function useQuietThreadVisibleTurnItems(
  ref: ScopedThreadRef | null,
): ReadonlyArray<ThreadStructureVisibleTurnItem> {
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.quietVisibleTurnItemsAtom(ref),
  );
}

export function readThreadCheckpointSummaries(
  ref: ScopedThreadRef,
): ReadonlyArray<ThreadCheckpointSummary> {
  return appAtomRegistry.get(environmentThreadDetails.checkpointSummariesAtom(ref));
}

export function useThreadCheckpointSummaries(
  ref: ScopedThreadRef | null,
): ReadonlyArray<ThreadCheckpointSummary> {
  return useAtomValue(
    ref === null
      ? EMPTY_CHECKPOINT_SUMMARIES_ATOM
      : environmentThreadDetails.checkpointSummariesAtom(ref),
  );
}

export function readProject(ref: ScopedProjectRef): EnvironmentProject | null {
  return appAtomRegistry.get(environmentProjects.projectAtom(ref));
}

export function subscribeProject(
  ref: ScopedProjectRef,
  listener: (project: EnvironmentProject | null) => void,
): () => void {
  return appAtomRegistry.subscribe(environmentProjects.projectAtom(ref), listener);
}

export function readProjects(): ReadonlyArray<EnvironmentProject> {
  return appAtomRegistry.get(environmentProjects.projectsAtom);
}

export function subscribeProjects(
  listener: (projects: ReadonlyArray<EnvironmentProject>) => void,
): () => void {
  return appAtomRegistry.subscribe(environmentProjects.projectsAtom, listener);
}

export function waitForProject(
  ref: ScopedProjectRef,
  timeoutMs = 10_000,
): Promise<EnvironmentProject> {
  const current = readProject(ref);
  if (current !== null) return Promise.resolve(current);

  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | null = null;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("The project did not appear on the local server."));
    }, timeoutMs);
    const finish = (project: EnvironmentProject | null) => {
      if (project === null) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(project);
    };
    unsubscribe = appAtomRegistry.subscribe(environmentProjects.projectAtom(ref), finish);
    finish(readProject(ref));
  });
}

/** Waits for removal from the live store; delete replies arrive before the shell stream. */
export function waitForProjectRemoval(ref: ScopedProjectRef, timeoutMs = 5_000): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentProjects.projectAtom(ref),
    predicate: (project) => project === null,
    timeoutMs,
  });
}

/** The thread's loaded timeline, for a handler that reads it once instead of subscribing. */
export function readThreadTurnItems(ref: ScopedThreadRef) {
  return (
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection
      .visibleTurnItems ?? []
  );
}

/** An environment's thread shells with `threadId`'s family, which the shell can leave out. */
export function readEnvironmentThreadsWithFamily(environmentId: EnvironmentId, threadId: ThreadId) {
  return threadFamilies.readWithFamily(appAtomRegistry, environmentId, threadId, () =>
    appAtomRegistry.get(environmentThreadShells.environmentThreadsAtom(environmentId)),
  );
}

export function readThreadStructure(ref: ScopedThreadRef) {
  return appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null;
}

export function readThreadShell(ref: ScopedThreadRef): EnvironmentThreadShell | null {
  return appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
}

export function waitForThreadShell(ref: ScopedThreadRef, timeoutMs = 5_000): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadShells.threadShellAtom(ref),
    predicate: (thread) => thread !== null,
    timeoutMs,
  });
}

/** Waits for removal from the live store; delete replies arrive before the shell stream. */
export function waitForThreadShellRemoval(
  ref: ScopedThreadRef,
  timeoutMs = 5_000,
): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadShells.threadShellAtom(ref),
    predicate: (thread) => thread === null,
    timeoutMs,
  });
}

const FALSE_BOOLEAN_ATOM = Atom.make(false).pipe(Atom.withLabel("web-boolean:false"));

const environmentSupportsServerBrowserAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .serverBrowser === true,
  ).pipe(Atom.withLabel(`web-env-supports-server-browser:${environmentId}`)),
);

export function useEnvironmentSupportsServerBrowser(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? FALSE_BOOLEAN_ATOM
      : environmentSupportsServerBrowserAtomFamily(environmentId),
  );
}

export function readEnvironmentSupportsServerBrowser(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .serverBrowser === true
  );
}

export function readEnvironmentServerConfigLoaded(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(environmentServerConfigsAtom).has(environmentId);
}

const environmentSupportsReviewFileGroupsAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .reviewFileGroups === true,
  ).pipe(Atom.withLabel(`web-env-supports-review-file-groups:${environmentId}`)),
);

export function useEnvironmentSupportsReviewFileGroups(environmentId: EnvironmentId | null) {
  return useAtomValue(
    environmentId === null
      ? FALSE_BOOLEAN_ATOM
      : environmentSupportsReviewFileGroupsAtomFamily(environmentId),
  );
}

export function readEnvironmentSupportsAutoSettleOptOut(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .threadAutoSettleOptOut === true
  );
}

export function readEnvironmentSupportsProjectMove(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .threadProjectMove === true
  );
}

export function readEnvironmentThreadRefs(
  environmentId: EnvironmentId,
): ReadonlyArray<ScopedThreadRef> {
  return appAtomRegistry.get(environmentThreadShells.environmentThreadRefsAtom(environmentId));
}

export function readThreadShells(): ReadonlyArray<EnvironmentThreadShell> {
  return appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
}

function shellParentThreadId(
  thread: Pick<OrchestrationV2ThreadShell, "forkedFrom" | "lineage">,
): ThreadId | null {
  return thread.forkedFrom?.type === "run"
    ? thread.forkedFrom.threadId
    : thread.lineage.parentThreadId;
}

/** Retains unchanged reachable shells so unrelated streams do not re-render the panel. */
export function selectThreadRelationshipShells(
  threadId: ThreadId,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "subagents" | "contextTransfers"
  > | null,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  const named = new Set<string>([threadId]);
  if (projection !== null) {
    const parentThreadId = shellParentThreadId(projection.thread);
    if (parentThreadId !== null) named.add(parentThreadId);
    for (const subagent of projection.subagents) {
      if (subagent.childThreadId !== null) named.add(subagent.childThreadId);
      for (const agent of subagent.workflow?.agents ?? []) {
        if (agent.childThreadId !== undefined) named.add(agent.childThreadId);
      }
    }
    for (const transfer of projection.contextTransfers) {
      named.add(transfer.sourceThreadId);
      named.add(transfer.targetThreadId);
    }
  }
  const current = threads.find((thread) => thread.id === threadId);
  const currentParentId = current === undefined ? null : shellParentThreadId(current);
  if (currentParentId !== null) named.add(currentParentId);
  return threads.filter(
    (thread) => named.has(thread.id) || shellParentThreadId(thread) === threadId,
  );
}

const relationshipShellsAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ReadonlyArray<OrchestrationV2ThreadShell> = [];
  return Atom.make((get) => {
    const next = selectThreadRelationshipShells(
      ref.threadId,
      get(environmentThreadDetails.threadAtom(ref))?.projection ?? null,
      get(environmentThreadShells.environmentThreadsAtom(ref.environmentId)),
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-thread-relationship-shells:${key}`));
});

export function useThreadRelationshipShells(
  ref: ScopedThreadRef,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  return useAtomValue(relationshipShellsAtomFamily(threadKey(ref)));
}

const EMPTY_SUBAGENT_SHELLS: ReadonlyArray<OrchestrationV2ThreadShell> = [];
const EMPTY_SUBAGENT_SHELLS_ATOM = Atom.make(EMPTY_SUBAGENT_SHELLS);

export function useDescendantSubagentShells(
  ref: ScopedThreadRef | null,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  return useAtomValue(
    ref === null
      ? EMPTY_SUBAGENT_SHELLS_ATOM
      : environmentThreadShells.descendantSubagentsAtom(ref),
  );
}

const NO_SUBAGENTS_ATOM = Atom.make(false);
const NO_FAMILY_MOUNT_ATOM = Atom.make(null);

const threadNeedsFamilyAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) =>
    hasSettledDelegatedChild(get(environmentThreadDetails.quietThreadAtom(ref))?.projection),
  ).pipe(Atom.withLabel(`web-thread-subagents-needs-family:${key}`));
});

const threadSubagentFamilySettledAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make(
    (get) =>
      get(threadNeedsFamilyAtomFamily(key)) &&
      threadFamilyRead(get(threadFamilies.familyAtom(ref.environmentId, ref.threadId))) ===
        "settled",
  ).pipe(Atom.withLabel(`web-thread-subagents-family-settled:${key}`));
});

export function useSubagentChildShellsComplete(ref: ScopedThreadRef | null): boolean {
  const key = ref === null ? null : threadKey(ref);
  const needsFamily = useAtomValue(
    key === null ? NO_SUBAGENTS_ATOM : threadNeedsFamilyAtomFamily(key),
  );
  useAtomMount(
    ref === null || !needsFamily
      ? NO_FAMILY_MOUNT_ATOM
      : threadFamilies.mountAtom(ref.environmentId, ref.threadId, "subagents"),
  );
  return useAtomValue(
    key === null ? NO_SUBAGENTS_ATOM : threadSubagentFamilySettledAtomFamily(key),
  );
}

const threadHasSubagentsAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) =>
    hasAnyThreadSubagents({
      currentThreadId: ref.threadId,
      projection: get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null,
      shells: get(environmentThreadShells.descendantSubagentsAtom(ref)),
      childShellsComplete: get(threadSubagentFamilySettledAtomFamily(key)),
    }),
  ).pipe(Atom.withLabel(`web-thread-has-subagents:${key}`));
});

/** Whether the thread's projection or child shells show a subagent; holds while that answer does. */
export function useThreadHasSubagents(ref: ScopedThreadRef | null): boolean {
  useSubagentChildShellsComplete(ref);
  return useAtomValue(
    ref === null ? NO_SUBAGENTS_ATOM : threadHasSubagentsAtomFamily(threadKey(ref)),
  );
}

const EMPTY_NODE_ID_SET: ReadonlySet<NodeId> = new Set();
const EMPTY_NODE_ID_SET_ATOM = Atom.make(EMPTY_NODE_ID_SET);

const reopenedRemoteTasksAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ReadonlySet<NodeId> = EMPTY_NODE_ID_SET;
  return Atom.make((get) => {
    const reopened = new Set<NodeId>();
    const seen = new Set<string>();
    const tasks = get(environmentThreadDetails.quietThreadAtom(ref))?.projection.subagents ?? [];
    for (const task of tasks.toReversed()) {
      const child = task.remoteChild;
      if (child === undefined || seen.has(threadKey(child))) continue;
      seen.add(threadKey(child));
      const shell = get(environmentThreadShells.quietThreadShellAtom(child));
      if (
        task.completedAt !== null &&
        shell?.connectionPhase === "connected" &&
        delegatedChildIsWorking(shell.source)
      ) {
        reopened.add(task.id);
      }
    }
    const next = reopened.size === 0 ? EMPTY_NODE_ID_SET : reopened;
    if (previous.size === next.size) {
      let same = true;
      for (const id of next) {
        if (!previous.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-reopened-remote-tasks:${key}`));
});

export function useReopenedRemoteTasks(ref: ScopedThreadRef | null): ReadonlySet<NodeId> {
  return useAtomValue(
    ref === null ? EMPTY_NODE_ID_SET_ATOM : reopenedRemoteTasksAtomFamily(threadKey(ref)),
  );
}
