import type { KnowledgeEntry } from "@t3tools/contracts";
import { create } from "zustand";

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
