import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  trimAsciiWhitespace,
  type RunId,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { withNewFilesFolded } from "./lib/diffCollapse";
import { resolveStorage } from "./lib/storage";

export interface ToolCallDiffTarget {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
}

export type DiffPanelSelection =
  | ({ kind: "tool-call" } & ToolCallDiffTarget)
  | { kind: "branch"; baseRef: string | null }
  | { kind: "unstaged" }
  /** Follows the thread's newest turn, falling back to the branch while it has none. */
  | { kind: "latest-turn" }
  | { kind: "commit"; sha: string; baseRef: string | null }
  | {
      kind: "turn";
      turnId: RunId;
      /** From the thread's folder, so a tracked repository's file carries that repository's folder. */
      filePath: string | null;
      revealRequestId: number;
      /** A turn diff section key to narrow to; absent shows every repository. */
      repository?: string;
    };

export type DiffPanelDefaultScope = "branch" | "unstaged" | "latest-turn";

const DEFAULT_SELECTIONS: Record<DiffPanelDefaultScope, DiffPanelSelection> = {
  branch: { kind: "branch", baseRef: null },
  unstaged: { kind: "unstaged" },
  "latest-turn": { kind: "latest-turn" },
};

interface DiffPanelStoreState {
  defaultScope: DiffPanelDefaultScope;
  selectDefaultScope: (ref: ScopedThreadRef) => void;
  setDefaultScope: (scope: DiffPanelDefaultScope) => void;
  byThreadKey: Record<string, DiffPanelSelection>;
  branchBaseRefByThreadKey: Record<string, string | null>;
  gitRepositoryPathByThreadKey: Record<string, string>;
  /** A link that selected a commit before opening the closed pane; opening keeps that selection. */
  keepSelectionOnOpenThreadKey: string | null;
  selectGitScope: (ref: ScopedThreadRef, scope: "branch" | "unstaged") => void;
  selectBranchBaseRef: (ref: ScopedThreadRef, baseRef: string | null) => void;
  selectToolCall: (ref: ScopedThreadRef, target: ToolCallDiffTarget) => void;
  selectTurn: (ref: ScopedThreadRef, turnId: RunId, filePath?: string) => void;
  selectTurnRepository: (ref: ScopedThreadRef, turnId: RunId, repository: string | null) => void;
  selectCommit: (
    ref: ScopedThreadRef,
    sha: string,
    repositoryPath: string | null,
    keepOnOpen?: boolean,
  ) => void;
  selectGitRepository: (ref: ScopedThreadRef, repositoryPath: string | null) => void;
  consumeKeepSelectionOnOpen: (ref: ScopedThreadRef) => boolean;
  reconcileTurnSelection: (ref: ScopedThreadRef, availableTurnIds: ReadonlyArray<RunId>) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function normalizeBaseRef(baseRef: string | null): string | null {
  const normalized = baseRef === null ? null : trimAsciiWhitespace(baseRef);
  return normalized ? normalized : null;
}

function branchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  threadKey: string,
): string | null {
  const previous = state.byThreadKey[threadKey];
  return previous?.kind === "branch" || previous?.kind === "commit"
    ? previous.baseRef
    : (state.branchBaseRefByThreadKey[threadKey] ?? null);
}

function withGitRepositoryPath(
  byThreadKey: Record<string, string>,
  threadKey: string,
  repositoryPath: string | null,
): Record<string, string> {
  const { [threadKey]: _previous, ...rest } = byThreadKey;
  return repositoryPath === null ? rest : { ...rest, [threadKey]: repositoryPath };
}

function withScope(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef,
  scope: DiffPanelDefaultScope,
): Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey"> {
  const threadKey = scopedThreadKey(ref);
  const previous = state.byThreadKey[threadKey];
  return {
    byThreadKey: {
      ...state.byThreadKey,
      [threadKey]:
        scope === "branch"
          ? { kind: "branch", baseRef: branchBaseRef(state, threadKey) }
          : { ...DEFAULT_SELECTIONS[scope] },
    },
    branchBaseRefByThreadKey:
      previous?.kind === "branch" || previous?.kind === "commit"
        ? { ...state.branchBaseRefByThreadKey, [threadKey]: previous.baseRef }
        : state.branchBaseRefByThreadKey,
  };
}

export const useDiffPanelStore = create<DiffPanelStoreState>()(
  persist(
    (set, get) => ({
      defaultScope: "branch",
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
      keepSelectionOnOpenThreadKey: null,
      selectGitScope: (ref, scope) => set((state) => withScope(state, ref, scope)),
      selectDefaultScope: (ref) => set((state) => withScope(state, ref, state.defaultScope)),
      setDefaultScope: (defaultScope) => set({ defaultScope }),
      selectBranchBaseRef: (ref, baseRef) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const normalizedBaseRef = normalizeBaseRef(baseRef);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "branch", baseRef: normalizedBaseRef },
            },
            branchBaseRefByThreadKey: {
              ...state.branchBaseRefByThreadKey,
              [threadKey]: normalizedBaseRef,
            },
          };
        }),
      selectToolCall: (ref, target) =>
        set((state) => ({
          byThreadKey: {
            ...state.byThreadKey,
            [scopedThreadKey(ref)]: { kind: "tool-call", ...target },
          },
        })),
      selectTurn: (ref, turnId, filePath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          // Git reports paths with their edge whitespace; only a blank one means no file.
          const requestedPath = filePath !== undefined && filePath.trim() !== "" ? filePath : null;
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: requestedPath,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId + 1 : 1,
                // A requested file may sit outside the repository the view was narrowed to.
                ...(requestedPath === null &&
                previous?.kind === "turn" &&
                previous.repository !== undefined
                  ? { repository: previous.repository }
                  : {}),
              },
            },
          };
        }),
      selectTurnRepository: (ref, turnId, repository) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: null,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId : 0,
                ...(repository === null ? {} : { repository }),
              },
            },
          };
        }),
      selectCommit: (ref, sha, repositoryPath, keepOnOpen = false) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const baseRef = branchBaseRef(state, threadKey);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "commit", sha, baseRef },
            },
            branchBaseRefByThreadKey: { ...state.branchBaseRefByThreadKey, [threadKey]: baseRef },
            gitRepositoryPathByThreadKey: withGitRepositoryPath(
              state.gitRepositoryPathByThreadKey,
              threadKey,
              repositoryPath,
            ),
            keepSelectionOnOpenThreadKey: keepOnOpen
              ? threadKey
              : state.keepSelectionOnOpenThreadKey,
          };
        }),
      selectGitRepository: (ref, repositoryPath) =>
        set((state) => ({
          gitRepositoryPathByThreadKey: withGitRepositoryPath(
            state.gitRepositoryPathByThreadKey,
            scopedThreadKey(ref),
            repositoryPath,
          ),
        })),
      consumeKeepSelectionOnOpen: (ref) => {
        if (get().keepSelectionOnOpenThreadKey !== scopedThreadKey(ref)) return false;
        set({ keepSelectionOnOpenThreadKey: null });
        return true;
      },
      reconcileTurnSelection: (ref, availableTurnIds) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        const previous = state.byThreadKey[threadKey];
        const latestTurnId = availableTurnIds[0];
        if (previous?.kind !== "turn" || availableTurnIds.includes(previous.turnId)) return;
        if (latestTurnId === undefined) {
          set((state) => withScope(state, ref, state.defaultScope));
          return;
        }
        set({
          byThreadKey: {
            ...state.byThreadKey,
            [threadKey]: { ...previous, turnId: latestTurnId },
          },
        });
      },
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.branchBaseRefByThreadKey) &&
            !(threadKey in state.gitRepositoryPathByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _removedBaseRef, ...branchBaseRefByThreadKey } =
            state.branchBaseRefByThreadKey;
          const { [threadKey]: _removedRepository, ...gitRepositoryPathByThreadKey } =
            state.gitRepositoryPathByThreadKey;
          return { byThreadKey, branchBaseRefByThreadKey, gitRepositoryPathByThreadKey };
        }),
    }),
    {
      name: "cox:diff-panel-state:v1",
      version: 2,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: state.byThreadKey,
        defaultScope: state.defaultScope,
        branchBaseRefByThreadKey: state.branchBaseRefByThreadKey,
        gitRepositoryPathByThreadKey: state.gitRepositoryPathByThreadKey,
      }),
    },
  ),
);

interface DiffPanelSessionStoreState {
  collapsedFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  // Every file present at a fold change; a file outside it starts folded as the default says.
  knownFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  updateCollapsedFileKeys: (
    scopeKey: string,
    fileKeys: ReadonlyArray<string>,
    defaults: ReadonlySet<string>,
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
}

// Session-only so folds survive right-panel switches without changing reload defaults.
export const useDiffPanelSessionStore = create<DiffPanelSessionStoreState>()((set) => ({
  collapsedFileKeysByScopeKey: {},
  knownFileKeysByScopeKey: {},
  updateCollapsedFileKeys: (scopeKey, fileKeys, defaults, update) =>
    set((state) => {
      const current = withNewFilesFolded(
        state.collapsedFileKeysByScopeKey[scopeKey],
        state.knownFileKeysByScopeKey[scopeKey],
        defaults,
      );
      const next = update(current);
      if (next === current) return state;
      const known = state.knownFileKeysByScopeKey[scopeKey] ?? [];
      return {
        collapsedFileKeysByScopeKey: { ...state.collapsedFileKeysByScopeKey, [scopeKey]: next },
        knownFileKeysByScopeKey: {
          ...state.knownFileKeysByScopeKey,
          [scopeKey]: new Set([...known, ...fileKeys]),
        },
      };
    }),
}));

export function selectThreadDiffPanelSelection(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "defaultScope">,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelSelection {
  const fallback = DEFAULT_SELECTIONS[state.defaultScope] ?? DEFAULT_SELECTIONS.branch;
  if (!ref) return fallback;
  return state.byThreadKey[scopedThreadKey(ref)] ?? fallback;
}

export function selectThreadBranchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? branchBaseRef(state, scopedThreadKey(ref)) : null;
}

export function resolveToolCallDiffTarget(
  target: ToolCallDiffTarget,
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ToolCallDiffTarget {
  const row = items.find(
    (row) => row.sourceThreadId === target.threadId && row.sourceItemId === target.itemId,
  );
  if (row?.item.type !== "file_change") return target;
  const revision = turnItemDetailRevision(row.item);
  return revision === target.revision ? target : { ...target, revision };
}
