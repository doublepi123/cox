import { useComposerDraftStore, type DraftId } from "../composerDraftStore";

const latestDraftPicks = new Map<DraftId, () => void>();

export function stopDraftBranchPick(key: DraftId) {
  latestDraftPicks.get(key)?.();
}

export function beginDraftBranchPick(key: DraftId): () => boolean {
  stopDraftBranchPick(key);
  const original = useComposerDraftStore.getState().getDraftThread(key);
  if (!original) return () => false;
  let valid = true;
  const finish = () => {
    unsubscribe();
    if (latestDraftPicks.get(key) === stop) latestDraftPicks.delete(key);
    return valid;
  };
  const stop = () => {
    valid = false;
    finish();
  };
  const unsubscribe = useComposerDraftStore.subscribe((state) => {
    const current = state.getDraftThread(key);
    if (
      !current ||
      current.environmentId !== original.environmentId ||
      current.projectId !== original.projectId ||
      current.envMode !== original.envMode ||
      current.worktreePath !== original.worktreePath ||
      current.promotedTo !== original.promotedTo
    ) {
      stop();
    }
  });
  latestDraftPicks.set(key, stop);
  return finish;
}
