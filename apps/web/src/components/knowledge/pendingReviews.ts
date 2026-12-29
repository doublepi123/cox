import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isGuestPage } from "~/guestPage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentProjects } from "~/state/projects";
import { environmentSession, sessionHasScope } from "~/state/session";

const revision = Atom.family((_id: EnvironmentId) => Atom.make(0));

export function invalidateReviews(id: EnvironmentId) {
  appAtomRegistry.update(revision(id), (value) => value + 1);
}

const reviews = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:projects:pending-reviews",
  tag: WS_METHODS.projectsPendingReviews,
  staleTimeMs: 10_000,
  idleTtlMs: 20_000,
  refreshIntervalMs: 45_000,
  refreshTrigger: ({ environmentId }) => revision(environmentId),
});

const pending = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const rows: { projectId: ProjectId; id: string; title: string; submittedAt: string }[] = [];
    if (
      isGuestPage() ||
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthFilesystemReadScope,
      )
    )
      return { rows, incomplete: false };
    const ids = get(environmentProjects.projectsAtom)
      .filter((project) => project.environmentId === environmentId && !project.archivedAt)
      .map((project) => project.id)
      .sort();
    let incomplete = false;
    for (let i = 0; i < ids.length; i += 64) {
      const result = get(reviews({ environmentId, input: { projectIds: ids.slice(i, i + 64) } }));
      if (!AsyncResult.isSuccess(result)) incomplete = true;
      for (const item of AsyncResult.getOrElse(result, () => [])) {
        if (item.reviews === null) incomplete = true;
        for (const review of item.reviews ?? [])
          rows.push({ ...review, projectId: item.projectId });
      }
    }
    return { rows, incomplete };
  }),
);
const empty = Atom.make({ rows: [], incomplete: false });

export function usePendingReviews(environmentId: EnvironmentId | null) {
  return useAtomValue(environmentId === null ? empty : pending(environmentId));
}
