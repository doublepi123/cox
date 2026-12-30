import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";

type TaskTarget = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly entryId?: string;
};

export const useTaskCenter = create<{
  target: TaskTarget | null;
}>(() => ({ target: null }));

export function openTasks(target: TaskTarget) {
  useTaskCenter.setState({ target });
}
