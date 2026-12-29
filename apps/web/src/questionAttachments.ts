import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  onThreadRequestsResolved,
  resolvedQuestionDraftKeys,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { create } from "zustand";

import { translateCurrent } from "./i18n";
import {
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  questionAttachmentDraftEnvironmentPrefix,
  useComposerDraftStore,
} from "./composerDraftStore";
import {
  cancelPreparingComposerImages,
  countPreparingComposerImages,
  getPreparingComposerImages,
  movePreparingComposerImagesToThread,
} from "./components/chat/preparingComposerImages";
import { toastManager } from "./components/ui/toast";
import { releaseDraftAttachments } from "./lib/attachmentUploadQueue";

export function questionAttachmentDraftPrefix(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string {
  return `${questionAttachmentDraftEnvironmentPrefix(environmentId)}${encodeURIComponent(JSON.stringify(threadId))}-`;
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

// Setting a question's attachments aside or clearing it ends its slot, even when a later
// attachment reopens the same key; work held on the old slot must not land in the new one.
const preparationSlots = new Map<string, object>();

/** Reserves a question attachment slot for work that lands later, until it is released. */
export function holdQuestionAttachmentPreparation(key: DraftId) {
  let slot = preparationSlots.get(key);
  if (!slot) {
    slot = {};
    preparationSlots.set(key, slot);
  }
  const held = slot;
  let holding = true;
  changeQuestionAttachmentPreparation(key, 1);
  const owns = () => preparationSlots.get(key) === held;
  return {
    owns,
    release: () => {
      if (!holding) return;
      holding = false;
      if (owns()) changeQuestionAttachmentPreparation(key, -1);
    },
  };
}

function endQuestionAttachmentPreparation(key: DraftId): void {
  preparationSlots.delete(key);
  useQuestionAttachmentPreparation.setState(({ counts }) => {
    const next = { ...counts };
    delete next[key];
    return { counts: next };
  });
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
  endQuestionAttachmentPreparation(key);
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
  const dropped: Array<string> = [];
  store.addImages(to, images, {
    onCapacityExceeded: (image) => dropped.push(image.name),
  });
  store.addFiles(to, files, {
    onCapacityExceeded: (file) => dropped.push(file.name),
  });
  const destination = useComposerDraftStore.getState().getComposerDraft(to);
  const arrived = new Set(
    [...(destination?.images ?? []), ...(destination?.files ?? [])].map(({ id }) => id),
  );
  // Only a mounted composer re-serializes images, so carry their saved copies for a reload.
  void store.appendPersistedAttachments(to, images, draft.persistedAttachments);
  releaseDraftAttachments(attachments.filter(({ id }) => !arrived.has(id)));
  store.removeMovedAttachments(from, new Set(attachments.map(({ id }) => id)));
  if (dropped.length > 0) {
    toastManager.add({
      type: "warning",
      title: translateCurrent("Some attachments were not restored"),
      description: translateCurrent(
        "{names} could not be restored: the composer is at its {max}-attachment limit.",
        { names: dropped.join(", "), max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS },
      ),
    });
  }
  return attachments.filter(({ id }) => arrived.has(id)).map(({ id }) => id);
}

/** The files and images `draft` holds or is still compressing; each takes a send slot. */
function countDraftAttachments(draft: ComposerThreadTarget): number {
  const current = useComposerDraftStore.getState().getComposerDraft(draft);
  return (
    (current?.images.length ?? 0) +
    (current?.files.length ?? 0) +
    countPreparingComposerImages(composerTargetKey(draft))
  );
}

/**
 * An option replaced the question's custom answer, which can be attachments alone, so they
 * leave the question for `target`; left behind, they would be sent with the option.
 * Images still compressing land, under the ids returned, in the thread's own draft. A
 * destination without room for all of them would release the rest, so nothing moves: null.
 */
export function setQuestionAttachmentsAside(
  key: DraftId,
  target: ComposerThreadTarget,
  thread: ScopedThreadRef,
): string[] | null {
  const moving = countDraftAttachments(key);
  const preparing = countPreparingComposerImages(key);
  const { getComposerDraft } = useComposerDraftStore.getState();
  const sameDraft = getComposerDraft(target) === getComposerDraft(thread);
  const max = PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
  if (
    countDraftAttachments(target) + (sameDraft ? moving : moving - preparing) > max ||
    countDraftAttachments(thread) + (sameDraft ? moving : preparing) > max
  ) {
    return null;
  }
  const preparingIds = getPreparingComposerImages(key).map(({ id }) => id);
  if (preparingIds.length > 0) movePreparingComposerImagesToThread(key, thread);
  // Downloads in flight hold this slot too; ending it keeps them off the question.
  endQuestionAttachmentPreparation(key);
  return [...moveDraftAttachments(key, target), ...preparingIds];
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
