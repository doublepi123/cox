import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";
import { useId, useMemo, useState } from "react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { revisionedQuery } from "../state/revisionedQuery";
import { environmentThreadDetails } from "../state/threads";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, type vcsEnvironment } from "../state/vcs";

interface WorkspaceVisit {
  readonly threadKey: string | null;
  readonly visit: number;
  /** The revision this visit's reads start under. */
  readonly revision: string;
  /** Whether this visit's reads cover the mutation id the history will load with. */
  readonly awaitsBaseline: boolean;
  /** The mutation id the history loaded with; `undefined` until it loads. */
  readonly baseline: string | null | undefined;
}

interface WorkspaceVisitInput {
  readonly threadKey: string | null;
  /** A settled server thread whose history is not synchronized yet. */
  readonly unloaded: boolean;
  readonly mutationId: string | null;
}

export interface WorkspaceRevision {
  /** What workspace queries are read under; changes only when the workspace may have. */
  readonly revision: string | null;
  /** The history is not synchronized: the mutation id is unknown, not absent. */
  readonly pending: boolean;
}

export function advanceWorkspaceVisit(
  visit: WorkspaceVisit | null,
  input: WorkspaceVisitInput,
  instanceId: string,
): WorkspaceVisit {
  if (visit === null || visit.threadKey !== input.threadKey) {
    const next = (visit?.visit ?? 0) + 1;
    return {
      threadKey: input.threadKey,
      visit: next,
      revision: `visit:${instanceId}:${next}:${input.threadKey ?? ""}`,
      awaitsBaseline: input.unloaded,
      baseline: undefined,
    };
  }
  return visit.awaitsBaseline && visit.baseline === undefined && !input.unloaded
    ? { ...visit, baseline: input.mutationId }
    : visit;
}

export function workspaceRevisionOf(
  visit: WorkspaceVisit,
  mutationId: string | null,
): WorkspaceRevision {
  if (!visit.awaitsBaseline) return { revision: mutationId, pending: false };
  if (visit.baseline === undefined) return { revision: visit.revision, pending: true };
  return { revision: mutationId === visit.baseline ? visit.revision : mutationId, pending: false };
}

const noMutation = Atom.make<string | null>(null);

/**
 * The revision a thread's workspace queries are read under. The mutation id a thread's history
 * loads with was made before the visit began, so the reads the visit already started cover it:
 * the visit keeps one revision of its own until an id replaces that one.
 */
export function useWorkspaceVisit(
  input: Omit<WorkspaceVisitInput, "mutationId"> & {
    readonly detailRef: ScopedThreadRef | null;
  },
) {
  const instanceId = useId();
  const mutation =
    input.detailRef === null
      ? noMutation
      : environmentThreadDetails.workspaceMutationIdAtom(input.detailRef);
  const [visit, setVisit] = useState(() =>
    advanceWorkspaceVisit(null, { ...input, mutationId: null }, instanceId),
  );
  const mutationId =
    visit.awaitsBaseline && visit.baseline === undefined && !input.unloaded
      ? appAtomRegistry.get(mutation)
      : null;
  const current = advanceWorkspaceVisit(visit, { ...input, mutationId }, instanceId);
  if (current !== visit) setVisit(current);
  return { visit: current, mutation };
}

export type ThreadWorkspace = ReturnType<typeof useWorkspaceVisit>;

export function useThreadGitStatus(
  { visit, mutation }: ThreadWorkspace,
  status: ReturnType<typeof vcsEnvironment.status> | null,
  checkout: string,
) {
  const query = useMemo(() => {
    if (status === null) return NO_CHAT_GIT_STATUS_ATOM;
    return Atom.make((get) => {
      const id = get(mutation);
      const { revision, pending } = workspaceRevisionOf(visit, id);
      const key = revision === null ? undefined : `${checkout}\u0000${revision}`;
      return get(
        chatGitStatusAtom(
          pending
            ? revisionedQuery(status, undefined, { startedUnder: key })
            : revisionedQuery(status, id === null ? undefined : key),
        ),
      );
    }).pipe(Atom.withEquality(Equal.equals), Atom.setIdleTTL(0));
  }, [status, visit, mutation, checkout]);
  return useAtomValue(query);
}
