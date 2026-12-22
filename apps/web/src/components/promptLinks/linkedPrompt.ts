import { discardComposerDraftContent } from "~/lib/discardComposerDraft";
import { countPreparingComposerImages } from "../chat/preparingComposerImages";
import { translateCurrent } from "../../i18n";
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
    title: translateCurrent("This prompt had hidden characters, it may be malicious"),
    description: translateCurrent(
      prompt.hiddenCharacters === 1
        ? "Cox removed {count} hidden character. Read the prompt before you send it."
        : "Cox removed {count} hidden characters. Read the prompt before you send it.",
      { count: prompt.hiddenCharacters },
    ),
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
      title: translateCurrent("Prompt added from a link"),
      description: [translateCurrent("Read it before you send."), ...notes].join(" "),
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
    title: translateCurrent("Linked prompt ready"),
    description: translateCurrent(
      "This thread already has a draft. Replace it with the linked prompt?",
    ),
    timeout: 0,
    actionProps: {
      children: translateCurrent("Replace draft"),
      onClick: () => {
        toastManager.close(id);
        discardComposerDraftContent(target);
        place();
      },
    },
  });
}
