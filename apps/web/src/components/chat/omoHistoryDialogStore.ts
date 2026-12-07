import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

export interface OmoHistoryDialogRequest {
  readonly threadRef: ScopedThreadRef;
  readonly editEntryId?: string;
}

export const useOmoHistoryDialogRequest = create<{
  readonly request: OmoHistoryDialogRequest | null;
}>(() => ({ request: null }));

export function openOmoHistoryDialog(threadRef: ScopedThreadRef, editEntryId?: string): void {
  useOmoHistoryDialogRequest.setState({
    request: { threadRef, ...(editEntryId === undefined ? {} : { editEntryId }) },
  });
}

export function closeOmoHistoryDialog(request: OmoHistoryDialogRequest): void {
  useOmoHistoryDialogRequest.setState((state) =>
    state.request === request ? { request: null } : state,
  );
}
