import { ThreadId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { imageContextReference } from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import type { ComposerImageAttachment } from "../../composerDraftStore";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";

function ComposerRemovalHarness() {
  const [image] = useState<ComposerImageAttachment>(() => ({
    type: "image",
    id: "referenced-image",
    name: "picture.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "blob:composer-removal-test",
    file: new File(["x"], "picture.png", { type: "image/png" }),
  }));
  const [attached, setAttached] = useState(true);
  const prompt = formatInlineContextReference(imageContextReference(image));
  const promptRef = useRef(prompt);
  const imagesRef = useRef([image]);
  const filesRef = useRef([]);
  const revertingRef = useRef(false);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const { removeComposerImage } = useComposerAttachmentIntake({
    activeThreadId: ThreadId.make("attachment-removal-focus"),
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: "attachment-removal-focus",
    fileStagingLimit: null,
    promptRef,
    composerImagesRef: imagesRef,
    composerFilesRef: filesRef,
    composerEditorRef: editorRef,
    isRevertingCheckpointRef: revertingRef,
    setThreadError: () => {},
    countReservedAttachments: () => imagesRef.current.length,
    addComposerImage: () => [],
    addComposerImagesToDraft: () => [],
    addComposerFilesToDraft: () => ({ committedIds: [] }),
    removeComposerImageFromDraft: () => {
      imagesRef.current = [];
      setAttached(false);
    },
    insertAttachmentReferences: () => false,
  });
  return (
    <>
      <textarea
        aria-label="Composer"
        ref={(element) => {
          const focus = () => element?.focus();
          editorRef.current = element
            ? {
                focus,
                focusAt: focus,
                focusAtEnd: focus,
                pasteAtCodeBlockEnd: () => false,
                readSelectionRange: () => ({ start: 0, end: 0 }),
                requestCitationComment: () => {},
                readSnapshot: () => ({
                  value: prompt,
                  cursor: 0,
                  expandedCursor: 0,
                  contextIds: [],
                }),
                isCaretOnVisualEdge: () => false,
              }
            : null;
        }}
      />
      {attached ? (
        <button type="button" onClick={() => removeComposerImage(image.id)}>
          Remove picture.png
        </button>
      ) : null}
    </>
  );
}

it("returns focus to the composer after removing a referenced image by keyboard", async () => {
  await using screen = await render(
    <>
      <ComposerRemovalHarness />
      <ConfirmDialogHost />
    </>,
    { router: false },
  );
  const trigger = screen.getByRole("button", { name: "Remove picture.png" });
  trigger.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
  await userEvent.keyboard("{Tab}{Enter}");
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  await expect.element(trigger).not.toBeInTheDocument();
  await expect.element(screen.getByRole("textbox", { name: "Composer" })).toHaveFocus();
});
