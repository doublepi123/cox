import type { ScopedProjectRef } from "@t3tools/contracts";
import { create } from "zustand";

type KnowledgeRequest = ScopedProjectRef & {
  readonly entryId?: string;
  readonly initialKind?: "todo";
};

export const useKnowledgeRequest = create<{ readonly request: KnowledgeRequest | null }>(() => ({
  request: null,
}));

export function openKnowledge(input: KnowledgeRequest): void {
  useKnowledgeRequest.setState({ request: input });
}

export function closeKnowledge(request: KnowledgeRequest): void {
  useKnowledgeRequest.setState((state) => (state.request === request ? { request: null } : state));
}
