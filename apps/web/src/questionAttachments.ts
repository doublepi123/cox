import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  onThreadRequestsResolved,
  resolvedQuestionDraftKeys,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { type ComposerThreadTarget, DraftId, useComposerDraftStore } from "./composerDraftStore";
import {
  cancelPreparingComposerImages,
  countPreparingComposerImages,
  movePreparingComposerImagesToThread,
} from "./components/chat/preparingComposerImages";
import { releaseDraftAttachments } from "./lib/attachmentUploadQueue";

export function questionAttachmentDraftPrefix(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string {
  return `${encodeURIComponent(JSON.stringify(environmentId))}:question-${encodeURIComponent(JSON.stringify(threadId))}-`;
}

export function questionAttachmentDraftId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
  questionId: string,
): DraftId {
  return DraftId.make(
    `${questionAttachmentDraftPrefix(environmentId, threadId)}${encodeURIComponent(JSON.stringify([requestId, questionId]))}`,
  );
}

type OpenQuestionAttachmentDraft = {
  readonly draftId: DraftId;
  readonly requestKeys: ReadonlyArray<DraftId>;
};

const openQuestionDrafts = new Map<string, OpenQuestionAttachmentDraft>();

export function openQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
): OpenQuestionAttachmentDraft | null {
  return openQuestionDrafts.get(scopedThreadKey(threadRef)) ?? null;
}

export function countQuestionRequestAttachments(draftId: DraftId): number | null {
  for (const draft of openQuestionDrafts.values()) {
    if (draft.draftId === draftId) return countQuestionAttachments(draft.requestKeys);
  }
  return null;
}

export function trackOpenQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
  draft: OpenQuestionAttachmentDraft,
): () => void {
  const key = scopedThreadKey(threadRef);
  openQuestionDrafts.set(key, draft);
  return () => {
    if (openQuestionDrafts.get(key) === draft) openQuestionDrafts.delete(key);
  };
}

export const useQuestionAttachmentPreparation = create<{ counts: Record<string, number> }>(() => ({
  counts: {},
}));

export function countQuestionAttachments(keys: ReadonlyArray<DraftId>): number {
  const store = useComposerDraftStore.getState();
  const { counts } = useQuestionAttachmentPreparation.getState();
  return keys.reduce((total, key) => {
    const draft = store.getComposerDraft(key);
    return total + (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + (counts[key] ?? 0);
  }, 0);
}

export function changeQuestionAttachmentPreparation(key: DraftId, delta: number): void {
  useQuestionAttachmentPreparation.setState((state) =>
    delta < 0 && !(key in state.counts)
      ? state
      : {
          counts: { ...state.counts, [key]: Math.max(0, (state.counts[key] ?? 0) + delta) },
        },
  );
}

export function clearQuestionAttachmentDraft(key: DraftId): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(key);
  if (draft) {
    releaseDraftAttachments([...draft.images, ...draft.files]);
    for (const image of draft.images) {
      if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
    }
  }
  store.clearComposerContent(key);
  cancelPreparingComposerImages(key);
  useQuestionAttachmentPreparation.setState(({ counts }) => {
    const next = { ...counts };
    delete next[key];
    return { counts: next };
  });
}

/**
 * Moves a draft's files and images (only `ids`, when given) to another draft and returns the
 * ids that arrived. One the destination has no room for, or already holds a copy of, is
 * released. Thread chips stay behind: an answer restored with undo still references them.
 */
export function moveDraftAttachments(
  from: ComposerThreadTarget,
  to: ComposerThreadTarget,
  ids?: ReadonlySet<string>,
): string[] {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(from);
  const wanted = ({ id }: { readonly id: string }) => ids === undefined || ids.has(id);
  const images = draft?.images.filter(wanted) ?? [];
  const files = draft?.files.filter(wanted) ?? [];
  const attachments = [...images, ...files];
  if (!draft || attachments.length === 0) return [];
  store.addImages(to, images);
  store.addFiles(to, files);
  const destination = useComposerDraftStore.getState().getComposerDraft(to);
  const arrived = new Set(
    [...(destination?.images ?? []), ...(destination?.files ?? [])].map(({ id }) => id),
  );
  // Only a mounted composer re-serializes images, so carry their saved copies for a reload.
  void store.appendPersistedAttachments(to, images, draft.persistedAttachments);
  releaseDraftAttachments(attachments.filter(({ id }) => !arrived.has(id)));
  store.removeMovedAttachments(from, new Set(attachments.map(({ id }) => id)));
  return attachments.filter(({ id }) => arrived.has(id)).map(({ id }) => id);
}

/**
 * An option replaced the question's custom answer, so what was attached to that answer leaves
 * the question for `target` with its text; left behind, it would be sent with the option.
 * Images still compressing land in the thread's own draft.
 */
export function setQuestionAttachmentsAside(key: DraftId, thread: ScopedThreadRef): string[] {
  const store = useComposerDraftStore.getState();
  const attachments = store.getComposerDraft(key);
  if (countPreparingComposerImages(key) > 0) {
    movePreparingComposerImagesToThread(key, thread);
    useQuestionAttachmentPreparation.setState(({ counts }) => {
      const next = { ...counts };
      delete next[key];
      return { counts: next };
    });
  }
  if (!attachments) return [];
  store.recoverQuestionAttachments(key, thread);
  const moved = new Set(
    [
      ...(store.getComposerDraft(thread)?.images ?? []),
      ...(store.getComposerDraft(thread)?.files ?? []),
    ].map(({ id }) => id),
  );
  return [...attachments.images, ...attachments.files]
    .filter(({ id }) => moved.has(id))
    .map(({ id }) => id);
}

/** Clears the thread's question attachment drafts for every request outside `pendingRequestIds`. */
function pruneResolvedQuestionAttachmentDrafts(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  pendingRequestIds: ReadonlyArray<string>,
  unansweredRequestIds: ReadonlyArray<string>,
): void {
  const keys = new Set([
    ...Object.keys(useComposerDraftStore.getState().draftsByThreadKey),
    ...Object.keys(useQuestionAttachmentPreparation.getState().counts),
  ]);
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const unanswered = new Set(unansweredRequestIds);
  for (const key of resolvedQuestionDraftKeys(keys, prefix, pendingRequestIds)) {
    const draftId = DraftId.make(key);
    const [requestId] = JSON.parse(decodeURIComponent(key.slice(prefix.length))) as [
      string,
      string,
    ];
    if (unanswered.has(requestId)) {
      const target = { environmentId, threadId };
      movePreparingComposerImagesToThread(draftId, target);
      useComposerDraftStore.getState().recoverQuestionAttachments(draftId, target);
    }
    clearQuestionAttachmentDraft(draftId);
  }
}

// Attachment drafts persist across reloads, so a request resolved while this
// client was away is pruned when its thread's projection first synchronizes.
onThreadRequestsResolved(
  ({ environmentId, threadId, pendingRequestIds, unansweredRequestIds = [] }) =>
    pruneResolvedQuestionAttachmentDrafts(
      environmentId,
      threadId,
      pendingRequestIds,
      unansweredRequestIds,
    ),
);
