import { useAtomValue } from "@effect/atom-react";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SidebarProjectSortOrder } from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";

import {
  computeProjectSortRanks,
  orderItemsByPreferredIds,
  sameProjectSortRanks,
  sortLogicalProjectsByRanks,
  type ProjectSortRanks,
} from "../components/Sidebar.logic";
import {
  getProjectOrderKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { useProjects } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { environmentThreadShells } from "../state/threads";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

const EMPTY_PROJECT_SORT_RANKS_ATOM = Atom.make<ProjectSortRanks>([]);

const projectSortRanksAtomFamily = Atom.family(
  (key: `${Exclude<SidebarProjectSortOrder, "manual">}:${"visible" | "all"}`) => {
    const [sortOrder, scope] = key.split(":") as [
      Exclude<SidebarProjectSortOrder, "manual">,
      "visible" | "all",
    ];
    return Atom.make((get): ProjectSortRanks => {
      const threads = get(environmentThreadShells.quietThreadShellsAtom);
      return computeProjectSortRanks(
        get(environmentProjects.projectsAtom),
        scope === "visible"
          ? filterVisibleThreadListThreads(threads, {
              delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
            })
          : threads,
        sortOrder,
      );
    }).pipe(Atom.withEquality(sameProjectSortRanks));
  },
);

/** Project activity ranks, holding through thread updates that leave the project order alone. */
export function useProjectSortRanks(
  sortOrder: SidebarProjectSortOrder,
  scope: "visible" | "all",
): ProjectSortRanks {
  return useAtomValue(
    sortOrder === "manual"
      ? EMPTY_PROJECT_SORT_RANKS_ATOM
      : projectSortRanksAtomFamily(`${sortOrder}:${scope}`),
  );
}

export function useSidebarProjectGroups(excludedEnvironmentIds?: ReadonlySet<EnvironmentId>) {
  const projects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const sortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const ranks = useProjectSortRanks(sortOrder, "visible");
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const orderedProjects = orderItemsByPreferredIds({
    items: projects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const unsortedGroups = buildSidebarProjectSnapshots({
    projects: sortOrder === "manual" ? orderedProjects : projects,
    excludedEnvironmentIds,
    groupScratchProjects: true,
    settings: groupingSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
  });
  return sortLogicalProjectsByRanks(unsortedGroups, ranks);
}
