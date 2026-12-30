import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";

type TaskTarget = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly entryId?: string;
  readonly planId?: string;
  readonly inbox?: boolean;
  readonly sourceDocument?: string;
};

export const useTaskCenter = create<{
  target: TaskTarget | null;
}>(() => ({ target: null }));

export function openTasks(target: TaskTarget) {
  useTaskCenter.setState({ target });
}
