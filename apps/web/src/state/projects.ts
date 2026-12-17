import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  projectIconFallbacksByKey,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { createEnvironmentProjectAtoms } from "@t3tools/client-runtime/state/projects";
import { createProjectEnvironmentAtoms } from "@t3tools/client-runtime/state/projects";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { Atom } from "effect/reactivity";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentSnapshotAtom } from "./shell";
import { serverEnvironment } from "./server";

export const environmentProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export const projectIconFallbacksByKeyAtom = Atom.family((settings: ProjectGroupingSettings) =>
  Atom.make((get) =>
    projectIconFallbacksByKey({
      projects: get(environmentProjects.projectsAtom),
      settings,
      preferredEnvironmentId: get(primaryEnvironmentIdAtom),
    }),
  ).pipe(Atom.withLabel("web-project-icon-fallbacks")),
);

const EMPTY_ICON_FALLBACKS: ReadonlyArray<EnvironmentProject> = [];

export function useProjectIconFallbacks(
  project: EnvironmentProject | null,
  settings: ProjectGroupingSettings,
): ReadonlyArray<EnvironmentProject> {
  const key = project ? `${project.environmentId}:${project.id}` : null;
  const matches = useAtomValue(projectIconFallbacksByKeyAtom(settings), (byKey) =>
    key === null ? undefined : byKey.get(key),
  );
  return matches ?? EMPTY_ICON_FALLBACKS;
}
export const projectEnvironment = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});
export const projectContentSearch = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:projects:search-contents",
  tag: WS_METHODS.projectsSearchContents,
  staleTimeMs: 5_000,
  idleTtlMs: 60_000,
});
