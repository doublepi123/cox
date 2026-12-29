import type { EnvironmentId, KnowledgeEntry, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";

export const useTaskCenter = create<{
  target: { environmentId: EnvironmentId; projectId: ProjectId | null } | null;
}>(() => ({ target: null }));

type TodoDetailsRequest = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly entryId: string;
};

export const useTodoDetailsRequest = create<{
  readonly request: TodoDetailsRequest | null;
}>(() => ({ request: null }));

export function openTodoDetails(request: TodoDetailsRequest): void {
  useTodoDetailsRequest.setState({ request });
}

export function closeTodoDetails(request: TodoDetailsRequest): void {
  useTodoDetailsRequest.setState((state) =>
    state.request === request ? { request: null } : state,
  );
}

export type TaskViewEntry = KnowledgeEntry;
