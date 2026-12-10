import { discardComposerDraftContent } from "~/lib/discardComposerDraft";
import { countPreparingComposerImages } from "../chat/preparingComposerImages";
import type { LinkedPrompt } from "@t3tools/shared/promptLinks";

import {
  composerDraftHasUserContent,
  composerTargetKey,
  resolveComposerDraftKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "~/composerDraftStore";

import { toastManager } from "../ui/toast";

export function warnAboutHiddenCharacters(prompt: LinkedPrompt): void {
  if (prompt.hiddenCharacters === 0) return;
  toastManager.add({
    type: "warning",
    title: "This prompt had hidden characters, it may be malicious",
    description: `Cox removed ${prompt.hiddenCharacters} hidden character${prompt.hiddenCharacters === 1 ? "" : "s"}. Read the prompt before you send it.`,
    timeout: 0,
  });
}

export function placeLinkedPrompt(
  target: ComposerThreadTarget,
  prompt: LinkedPrompt,
  notes: ReadonlyArray<string> = [],
): void {
  warnAboutHiddenCharacters(prompt);
  const place = () => {
    useComposerDraftStore.getState().setPrompt(target, prompt.text);
    toastManager.add({
      type: "info",
      title: "Prompt added from a link",
      description: ["Read it before you send.", ...notes].join(" "),
    });
  };
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  const existing = draft?.prompt ?? "";
  const key = resolveComposerDraftKey(store, target);
  const preparing =
    countPreparingComposerImages(composerTargetKey(target)) +
    (key === null ? 0 : countPreparingComposerImages(key));
  if (
    (existing.trim().length === 0 || existing === prompt.text) &&
    !composerDraftHasUserContent(draft && { ...draft, prompt: "" }) &&
    preparing === 0
  ) {
    place();
    return;
  }
  const id = toastManager.add({
    type: "info",
    title: "Linked prompt ready",
    description: "This thread already has a draft. Replace it with the linked prompt?",
    timeout: 0,
    actionProps: {
      children: "Replace draft",
      onClick: () => {
        toastManager.close(id);
        discardComposerDraftContent(target);
        place();
      },
    },
  });
}
