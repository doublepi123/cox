import { PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES } from "@t3tools/client-runtime/text-paste";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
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
    attachmentDraftTarget: DraftId.make("attachment-removal-focus"),
    fileStagingLimit: null,
    indirectUploadRoute: null,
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
type IntakeInput = Parameters<typeof useComposerAttachmentIntake>[0];
type Intake = ReturnType<typeof useComposerAttachmentIntake>;

function Harness({ input, ready }: { input: IntakeInput; ready: (value: Intake) => void }) {
  const intake = useComposerAttachmentIntake(input);
  useEffect(() => ready(intake));
  return null;
}
it("names folded pastes from the draft's current files", async () => {
  const target = DraftId.make("intake-folded-paste-names");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  let rejectNext = false;
  const added: string[] = [];
  const input = {
    activeThreadId: ThreadId.make("thread"),
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: target,
    attachmentDraftTarget: target,
    fileStagingLimit: 1024 * 1024,
    indirectUploadRoute: null,
    promptRef: { current: "" },
    composerImagesRef: { current: [] },
    // Lags the store until React commits, as in the composer.
    composerFilesRef: { current: [] },
    composerEditorRef: { current: null },
    isRevertingCheckpointRef: { current: false },
    setThreadError: () => {},
    countReservedAttachments: () => 0,
    addComposerImage: (image) => [image.id],
    addComposerImagesToDraft: () => [],
    addComposerFilesToDraft: (files) => {
      added.push(...files.map((file) => file.name));
      if (rejectNext) return { addedIds: [], committedIds: [] };
      return store.addFiles(target, files);
    },
    removeComposerImageFromDraft: () => {},
    insertAttachmentReferences: () => false,
  } satisfies IntakeInput;
  let intake!: Intake;
  await using _screen = await render(
    <Harness
      input={input}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  const largeText = "x".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES);
  const fold = () => act(async () => void intake.foldPastedText(largeText, false));

  // Two pastes in one tick, then one kept beside them.
  await act(async () => {
    intake.foldPastedText(largeText, false);
    intake.foldPastedText(largeText, false);
  });
  await fold();
  expect(added).toEqual(["pasted-text.txt", "pasted-text-2.txt", "pasted-text-3.txt"]);

  // Removing the chips (or sending) frees the names, and so does a paste the draft did not take.
  store.clearComposerContent(target);
  added.length = 0;
  rejectNext = true;
  await fold();
  rejectNext = false;
  await fold();
  store.clearComposerContent(target);
  await fold();
  expect(added).toEqual(["pasted-text.txt", "pasted-text.txt", "pasted-text.txt"]);

  // A queued message being edited keeps its attachments outside the draft.
  store.clearComposerContent(target);
  added.length = 0;
  let editIntake!: Intake;
  await using _editScreen = await render(
    <Harness
      input={{ ...input, existingAttachmentNames: ["pasted-text.txt"] }}
      ready={(value) => {
        editIntake = value;
      }}
    />,
  );
  await act(async () => void editIntake.foldPastedText(largeText, false));
  expect(added).toEqual(["pasted-text-2.txt"]);
});

it('names a file whose name is only spaces "file"', async () => {
  const target = DraftId.make("intake-blank-file-name");
  const added: string[] = [];
  const input = {
    activeThreadId: ThreadId.make("thread"),
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: target,
    attachmentDraftTarget: target,
    fileStagingLimit: 1024 * 1024,
    indirectUploadRoute: null,
    promptRef: { current: "" },
    composerImagesRef: { current: [] },
    composerFilesRef: { current: [] },
    composerEditorRef: { current: null },
    isRevertingCheckpointRef: { current: false },
    setThreadError: () => {},
    countReservedAttachments: () => 0,
    addComposerImage: (image) => [image.id],
    addComposerImagesToDraft: () => [],
    addComposerFilesToDraft: (files) => {
      added.push(...files.map((file) => file.name));
      return { addedIds: [], committedIds: [] };
    },
    removeComposerImageFromDraft: () => {},
    insertAttachmentReferences: () => false,
  } satisfies IntakeInput;
  let intake!: Intake;
  await using _screen = await render(
    <Harness
      input={input}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  await act(async () => {
    await intake.addComposerAttachments([new File(["notes"], "   ", { type: "text/plain" })]);
  });
  expect(added).toEqual(["file"]);
});

it("keeps a file whose bytes differ from a held file with the same name, type and size", async () => {
  const target = DraftId.make("intake-distinct-files");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  let intake!: Intake;
  await using _screen = await render(
    <Harness
      input={{
        activeThreadId: ThreadId.make("thread"),
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: target,
        attachmentDraftTarget: target,
        fileStagingLimit: 1024 * 1024,
        indirectUploadRoute: null,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: () => {},
        countReservedAttachments: () => 0,
        addComposerImage: (image) => [image.id],
        addComposerImagesToDraft: () => [],
        addComposerFilesToDraft: (files, options) => store.addFiles(target, files, options),
        removeComposerImageFromDraft: () => {},
        insertAttachmentReferences: () => false,
      }}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  const notes = (text: string) => new File([text], "notes.txt", { type: "text/plain" });
  await act(() => intake.addComposerAttachments([notes("abc")]));
  await act(() => intake.addComposerAttachments([notes("abc")]));
  await act(() => intake.addComposerAttachments([notes("xyz")]));
  await act(() => intake.addComposerAttachments([notes("def"), notes("def")]));

  const files = store.getComposerDraft(target)?.files ?? [];
  expect(await Promise.all(files.map((file) => file.file?.text()))).toEqual(["abc", "xyz", "def"]);
});

it("adds a pasted file whose held match was removed while a paste ran", async () => {
  const target = DraftId.make("intake-distinct-files-removed");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  let armed = false;
  let removedId: string | null = null;
  let intake!: Intake;
  await using _screen = await render(
    <Harness
      input={{
        activeThreadId: ThreadId.make("thread"),
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: target,
        attachmentDraftTarget: target,
        fileStagingLimit: 1024 * 1024,
        indirectUploadRoute: null,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: () => {},
        countReservedAttachments: () => 0,
        addComposerImage: (image) => [image.id],
        addComposerImagesToDraft: () => [],
        addComposerFilesToDraft: (files, options) => {
          const result = store.addFiles(target, files, options);
          if (armed && removedId !== null) {
            armed = false;
            store.removeFile(target, removedId);
          }
          return result;
        },
        removeComposerImageFromDraft: () => {},
        insertAttachmentReferences: () => false,
      }}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  const notes = (text: string) => new File([text], "notes.txt", { type: "text/plain" });
  await act(() => intake.addComposerAttachments([notes("blue")]));
  removedId = store.getComposerDraft(target)!.files[0]!.id;
  armed = true;
  await act(() => intake.addComposerAttachments([notes("gold")]));

  const files = store.getComposerDraft(target)?.files ?? [];
  expect(await Promise.all(files.map((file) => file.file?.text()))).toEqual(["gold"]);
});

it("keeps an edited copy of a file restored after reload without its bytes", async () => {
  const target = DraftId.make("intake-restored-file");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  // A reload restores an uploaded file with its upload id but no bytes.
  store.addFiles(target, [
    {
      type: "file",
      id: "restored-notes",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: null,
      uploadedAttachmentId: "uploaded-notes",
      uploadEnvironmentId: EnvironmentId.make("environment"),
    },
  ]);
  let intake!: Intake;
  await using _screen = await render(
    <Harness
      input={{
        activeThreadId: ThreadId.make("thread"),
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: target,
        attachmentDraftTarget: target,
        fileStagingLimit: 1024 * 1024,
        indirectUploadRoute: null,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: () => {},
        countReservedAttachments: () => 0,
        addComposerImage: (image) => [image.id],
        addComposerImagesToDraft: () => [],
        addComposerFilesToDraft: (files, options) => store.addFiles(target, files, options),
        removeComposerImageFromDraft: () => {},
        insertAttachmentReferences: () => false,
      }}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  await act(() =>
    intake.addComposerAttachments([new File(["gold"], "notes.txt", { type: "text/plain" })]),
  );

  const files = store.getComposerDraft(target)?.files ?? [];
  expect(files.map((file) => file.id)).toContain("restored-notes");
  expect(await Promise.all(files.map((file) => file.file?.text()))).toEqual([undefined, "gold"]);
});
