import { useTranslation, useFormattingLocale } from "../../i18n";
import type { ChatComposerProps } from "./ChatComposer";
import {
  type ChatFileAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts";
import {
  type ComposerContextReference,
  stripInlineContextReferences,
} from "~/lib/composerContextReferences";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileDedupKey,
  composerFileMatchesReattachMarker,
  composerFileNeedsReattach,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { type ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import type { ComposerAttachmentInsertion } from "../composerAttachmentInsertion";
import { type PendingUserInput } from "../../session-logic";
import { changeQuestionAttachmentPreparation } from "../../questionAttachments";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  composerFilesHaveSameBytes,
  normalizeComposerImageFileMimeType,
} from "./composerAttachmentFiles";
import {
  type AttachmentAddition,
  beginAttachmentAddition,
  endAttachmentAddition,
  formatAttachmentSize,
  uploadTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";
import type { IndirectUploadRoute } from "@t3tools/client-runtime/connection";
import { fileContextReference, imageContextReference } from "~/lib/composerContextRecords";
import { isMacPlatform, randomUUID } from "~/lib/utils";
import {
  nextPastedTextFileName,
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
} from "@t3tools/client-runtime/text-paste";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import {
  inheritComposerImageThumbnail,
  MAX_COMPRESSIBLE_SOURCE_BYTES,
  prepareImageForAttachment,
} from "../../lib/imageCompression";
import { toastManager } from "../ui/toast";
import type { RefObject } from "react";
import { serializeComposerImages } from "./composerImagePersistence";
import { pendingDraftWork } from "./pendingDraftWork";
import {
  addPreparingComposerImages,
  joinPreparedImagesToDraft,
  isPreparingComposerImage,
  movedPreparingImageThread,
  removePreparingComposerImages,
} from "./preparingComposerImages";

/**
 * Takes files into the draft: validates and reserves slots, compresses images, inserts
 * their inline chips, and folds large pastes into text attachments.
 */
export function useComposerAttachmentIntake(input: {
  readonly activeThreadId: ChatComposerProps["activeThreadId"];
  readonly activePendingProgress: ChatComposerProps["activePendingProgress"];
  readonly activePendingIsResponding: boolean;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly supportsQuestionAttachments: boolean;
  readonly isLiteralPendingAnswer: boolean;
  readonly projectSelectionRequired: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly attachmentTargetKey: string;
  readonly attachmentDraftTarget: ChatComposerProps["composerDraftTarget"];
  readonly fileStagingLimit: number | null;
  readonly indirectUploadRoute: IndirectUploadRoute | null;
  /** Attachments the message keeps outside the draft, such as a queued message's while it is edited. */
  readonly existingAttachmentNames?: ReadonlyArray<string> | undefined;
  readonly promptRef: ChatComposerProps["promptRef"];
  readonly composerImagesRef: ChatComposerProps["composerImagesRef"];
  readonly composerFilesRef: ChatComposerProps["composerFilesRef"];
  readonly composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly isRevertingCheckpointRef: RefObject<boolean>;
  readonly setThreadError: ChatComposerProps["setThreadError"];
  readonly countReservedAttachments: () => number;
  readonly addComposerImage: (
    image: ComposerImageAttachment,
    addition?: AttachmentAddition,
  ) => string[];
  readonly addComposerImagesToDraft: (
    images: ComposerImageAttachment[],
    addition?: AttachmentAddition,
  ) => string[];
  readonly addComposerFilesToDraft: (
    files: ComposerFileAttachment[],
    options?: { readonly allowDuplicates?: boolean; readonly addition?: AttachmentAddition },
  ) => {
    readonly committedIds: ReadonlyArray<string>;
  };
  readonly removeComposerImageFromDraft: (imageId: string) => void;
  readonly insertAttachmentReferences: (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
    pendingInsertion?: ComposerAttachmentInsertion,
    focus?: boolean,
  ) => boolean;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const {
    activeThreadId,
    activePendingProgress,
    activePendingIsResponding,
    pendingUserInputs,
    supportsQuestionAttachments,
    isLiteralPendingAnswer,
    projectSelectionRequired,
    questionAttachmentTarget,
    attachmentTargetKey,
    attachmentDraftTarget,
    fileStagingLimit,
    indirectUploadRoute,
    existingAttachmentNames,
    promptRef,
    composerFilesRef,
    composerEditorRef,
    isRevertingCheckpointRef,
    setThreadError,
    countReservedAttachments,
    addComposerImage,
    addComposerImagesToDraft,
    addComposerFilesToDraft,
    removeComposerImageFromDraft,
    insertAttachmentReferences,
  } = input;
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);

  const stageAddition = async (
    addition: AttachmentAddition,
    files: File[],
    options?: {
      readonly source?: ChatFileAttachment["source"];
      readonly selection?: { start: number; end: number };
      readonly skipImageInlineChip?: boolean;
      readonly focus?: boolean;
    },
  ): Promise<{ inserted: boolean; staged: number }> => {
    const notStaged = { inserted: false, staged: 0 };
    if (!activeThreadId || files.length === 0 || isRevertingCheckpointRef.current) return notStaged;
    if (
      pendingUserInputs.length > 0 &&
      (!supportsQuestionAttachments ||
        activePendingProgress?.activeQuestion?.allowCustomAnswer === false ||
        activePendingIsResponding)
    ) {
      toastManager.add({
        type: "error",
        title: t("This question cannot accept attachments."),
      });
      return notStaged;
    }
    // Captured before the awaits below: the user may switch threads while a
    // large image is being compressed, and the attachments and errors belong
    // to the thread the paste happened in.
    const threadId = activeThreadId;
    const imageAttachmentsGetChips =
      !options?.skipImageInlineChip &&
      (options?.selection !== undefined ||
        pendingUserInputs.length > 0 ||
        projectSelectionRequired ||
        stripInlineContextReferences(promptRef.current).trim().length > 0);

    // Validation happens synchronously so concurrent pastes see each other:
    // accepted files reserve their attachment slots (as preparing images)
    // before the first await, keeping the total under the limit.
    let reservedCount = countReservedAttachments();
    // A pick that matches a needs-reattach marker replaces it in the draft, so
    // it must not consume a slot; a draft full of markers would otherwise hit
    // the capacity error before the replacement path could run.
    const reattachMarkers = composerFilesRef.current.filter(composerFileNeedsReattach);
    const replacedReattachMarkerIds = new Set<string>();
    const acceptedImages: File[] = [];
    const acceptedFiles: ComposerFileAttachment[] = [];
    let error: string | null = null;
    for (const file of files) {
      const attachmentKind = classifyComposerAttachmentFile(file);
      const fileMimeType =
        attachmentKind === "file" ? composerFileAttachmentMimeType(file) : file.type;
      const normalizedImage =
        attachmentKind === "image" ? normalizeComposerImageFileMimeType(file) : null;
      const matchingReattachMarker =
        attachmentKind === "file"
          ? reattachMarkers.find(
              (marker) =>
                !replacedReattachMarkerIds.has(marker.id) &&
                composerFileMatchesReattachMarker(marker, {
                  name: file.name.trim() ? file.name : "file",
                  mimeType: fileMimeType,
                  sizeBytes: file.size,
                }),
            )
          : undefined;
      if (matchingReattachMarker) {
        replacedReattachMarkerIds.add(matchingReattachMarker.id);
      }
      // Rejected before it reserves a slot that a readable image later in the batch needs.
      if (attachmentKind === "image" && file.size === 0) {
        error = t("'{name}' could not be read as an image.", { name: file.name });
        continue;
      }
      if (!matchingReattachMarker && reservedCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        error = t("You can attach up to {count} files per message.", {
          count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
        });
        continue;
      }
      if (attachmentKind === "unsupported-image") {
        error = t(
          "'{name}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.",
          { name: file.name },
        );
        continue;
      }
      if (normalizedImage !== null && file.size > MAX_COMPRESSIBLE_SOURCE_BYTES) {
        error = t("'{name}' is too large to attach, even after compression.", { name: file.name });
        continue;
      }
      if (normalizedImage !== null) {
        acceptedImages.push(normalizedImage);
      } else {
        if (fileStagingLimit === null) {
          error = t("This server does not support file attachments.");
          continue;
        }
        if (file.size <= 0) {
          error = t("'{name}' is empty or could not be read.", { name: file.name });
          continue;
        }
        if (file.size > fileStagingLimit) {
          error = uploadTooLargeMessage(
            { name: file.name, sizeBytes: file.size },
            fileStagingLimit,
            indirectUploadRoute,
          );
          continue;
        }
        const attachmentFile =
          file.type === fileMimeType
            ? file
            : new File([file], file.name, { type: fileMimeType, lastModified: file.lastModified });
        acceptedFiles.push({
          type: "file",
          id: randomUUID(),
          name: attachmentFile.name.trim() ? attachmentFile.name : "file",
          mimeType: fileMimeType,
          sizeBytes: attachmentFile.size,
          file: attachmentFile,
          ...(options?.source ? { source: options.source } : {}),
        });
      }
      if (!matchingReattachMarker) {
        reservedCount += 1;
      }
    }
    setThreadError(threadId, error);
    let insertedAny = false;
    let staged = 0;
    if (acceptedFiles.length > 0) {
      const heldFiles = getComposerDraft(attachmentDraftTarget)?.files ?? [];
      const heldDedupKeys = new Set(heldFiles.map(composerFileDedupKey));
      const storedIds = new Set(addComposerFilesToDraft(acceptedFiles, { addition }).committedIds);
      const repeatedFiles = acceptedFiles.filter(
        (file) => !storedIds.has(file.id) && heldDedupKeys.has(composerFileDedupKey(file)),
      );
      if (repeatedFiles.length > 0 && !questionAttachmentTarget) {
        pendingDraftWork.begin(attachmentTargetKey);
        const keepDistinctRepeatedFiles = async () => {
          for (const file of repeatedFiles) {
            const compared = new Set<string>();
            const nextHeld = () =>
              getComposerDraft(attachmentDraftTarget)?.files.find(
                (held) =>
                  !compared.has(held.id) &&
                  composerFileDedupKey(held) === composerFileDedupKey(file),
              );
            let held = nextHeld();
            let drop = false;
            while (held && !drop) {
              compared.add(held.id);
              drop =
                held.file !== null &&
                file.file !== null &&
                (await composerFilesHaveSameBytes(held.file, file.file));
              held = nextHeld();
            }
            if (drop) continue;
            const { committedIds } = addComposerFilesToDraft([file], {
              allowDuplicates: true,
              addition,
            });
            if (committedIds.length === 0) {
              setThreadError(
                threadId,
                t("You can attach up to {count} files per message.", {
                  count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
                }),
              );
            } else {
              storedIds.add(file.id);
            }
          }
        };
        await keepDistinctRepeatedFiles().finally(() => pendingDraftWork.end(attachmentTargetKey));
      }
      staged += storedIds.size;
      const storedFiles = acceptedFiles.filter((file) => storedIds.has(file.id));
      if (storedFiles.length > 0) {
        insertedAny = insertAttachmentReferences(
          storedFiles.map(fileContextReference),
          options?.selection,
          undefined,
          options?.focus,
        );
      }
      if (options?.source?._tag === "pasted-text" && storedFiles.length > 0) {
        const attached = storedFiles[0]!;
        toastManager.add({
          type: "info",
          title: t("Large paste attached as {name}", { name: attached.name }),
          description: t("{size} · Use {shortcut} to keep a large paste inline.", {
            size: formatAttachmentSize(attached.sizeBytes, locale),
            shortcut: isMacPlatform(navigator.platform) ? "⌘⇧V" : "Ctrl+Shift+V",
          }),
          data: { hideCopyButton: true },
        });
      }
    }
    if (acceptedImages.length === 0) return { inserted: insertedAny, staged };

    // The draft image reuses its placeholder's id and thumbnail so the strip tile stays exactly
    // as it is when the compressed file replaces it.
    const preparingImages = acceptedImages.map((file) => ({
      id: randomUUID(),
      name: file.name.trim() ? file.name : "image",
      file,
      addition,
    }));
    addPreparingComposerImages(attachmentTargetKey, preparingImages);
    if (questionAttachmentTarget)
      changeQuestionAttachmentPreparation(questionAttachmentTarget, acceptedImages.length);
    const compressed: { id: string; file: File }[] = [];
    // Keyed by image so a failure whose tile was removed (even mid-compression) is not reported.
    const compressionErrors = new Map<string, string>();
    const pendingInsertion =
      imageAttachmentsGetChips && !questionAttachmentTarget
        ? composerEditorRef.current?.captureAttachmentInsertion?.()
        : undefined;
    for (const image of preparingImages) {
      const { id, file } = image;
      const movedThread = movedPreparingImageThread(image);
      // Removed from the strip while an earlier image was compressing.
      if (
        !isPreparingComposerImage(
          movedThread ? composerTargetKey(movedThread) : attachmentTargetKey,
          id,
        )
      ) {
        continue;
      }
      // A rejection must still reach the cleanup below: a leaked
      // placeholder would block sending from this draft for good.
      const result = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
        resize: readResizeImageAttachments(),
      }).catch(() => ({ ok: false, reason: "unreadable" }) as const);
      if (!result.ok) {
        compressionErrors.set(
          id,
          result.reason === "unreadable"
            ? t("'{name}' could not be read as an image.", { name: file.name })
            : t("'{name}' is too large to attach, even after compression.", {
                name: file.name,
              }),
        );
        continue;
      }
      inheritComposerImageThumbnail(file, result.file);
      compressed.push({ id, file: result.file });
    }
    if (
      imageAttachmentsGetChips &&
      compressed.some(({ id }) => isPreparingComposerImage(attachmentTargetKey, id))
    ) {
      await composerEditorRef.current?.waitForComposition?.(
        AbortSignal.timeout(10_000),
        attachmentTargetKey,
      );
    }
    pendingInsertion?.dispose();
    const movedThread = preparingImages.map(movedPreparingImageThread).find(Boolean);
    const completionKey = movedThread ? composerTargetKey(movedThread) : attachmentTargetKey;
    const nextImages: ComposerImageAttachment[] = compressed
      .filter(({ id }) => isPreparingComposerImage(completionKey, id))
      .map(({ id, file }) => ({
        type: "image",
        id,
        name: file.name.trim() ? file.name : "image",
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: URL.createObjectURL(file),
        file,
      }));
    const store = useComposerDraftStore.getState();
    const rejectedNames: string[] = [];
    const storedImageIds = joinPreparedImagesToDraft(
      () =>
        new Set(
          movedThread
            ? store.addImages(movedThread, nextImages, {
                onCapacityExceeded: ({ name }) => rejectedNames.push(name),
                addition,
              })
            : nextImages.length === 1 && nextImages[0]
              ? addComposerImage(nextImages[0], addition)
              : nextImages.length > 1
                ? addComposerImagesToDraft(nextImages, addition)
                : [],
        ),
    );
    const errors = [...compressionErrors]
      .filter(([id]) => isPreparingComposerImage(completionKey, id))
      .map(([, message]) => message)
      .slice(-1);
    if (rejectedNames.length > 0) {
      errors.push(
        t("{names} could not be restored: the composer is at its {count}-attachment limit.", {
          names: rejectedNames.join(", "),
          count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
        }),
      );
    }
    const stillPreparingIds = removePreparingComposerImages(
      completionKey,
      new Set(preparingImages.map(({ id }) => id)),
      { cancelSubmission: errors.length > 0 },
    );
    if (questionAttachmentTarget && !movedThread) {
      changeQuestionAttachmentPreparation(questionAttachmentTarget, -stillPreparingIds.size);
    }
    const storedImages = nextImages.filter((image) => storedImageIds.has(image.id));
    // The draft may be gone by now; revoking a URL the store already revoked is harmless.
    for (const image of nextImages) {
      if (!storedImageIds.has(image.id)) URL.revokeObjectURL(image.previewUrl);
    }
    if (storedImages.length > 0 && imageAttachmentsGetChips && !movedThread) {
      insertedAny =
        joinPreparedImagesToDraft(() =>
          insertAttachmentReferences(
            storedImages.map(imageContextReference),
            undefined,
            pendingInsertion,
            options?.focus,
          ),
        ) || insertedAny;
    }
    // Only failures are reported here. Success must not pass `null`: by
    // now other work (a failed send, an overlapping paste) may have set a
    // thread error this call knows nothing about, and clearing it would
    // swallow that message.
    if (errors.length > 0) {
      setThreadError(threadId, errors.join("\n"));
    }
    if (movedThread && storedImages.length > 0) {
      const serialized = await serializeComposerImages(storedImages, []);
      await store.appendPersistedAttachments(movedThread, storedImages, serialized);
    }
    return { inserted: insertedAny, staged: staged + storedImages.length };
  };

  /** Resolves with whether inline references were inserted and how many attachments the draft took. */
  const stageComposerAttachments = (
    files: File[],
    options?: Parameters<typeof stageAddition>[2],
  ): ReturnType<typeof stageAddition> => {
    // Opened in the tick the user added them, so whatever joins the draft while these compress
    // or are read goes behind them. A .finally() call: the React Compiler cannot compile try/finally.
    const addition = beginAttachmentAddition();
    return stageAddition(addition, files, options).finally(() => endAttachmentAddition(addition));
  };

  const addComposerAttachments = async (
    files: File[],
    options?: Parameters<typeof stageComposerAttachments>[1],
  ): Promise<boolean> => (await stageComposerAttachments(files, options)).inserted;

  const removeComposerImage = (imageId: string) => {
    if (
      removePreparingComposerImages(attachmentTargetKey, new Set([imageId]), {
        cancelSubmission: true,
      }).size > 0
    ) {
      // Its compression finishes in the background and is dropped.
      if (questionAttachmentTarget)
        changeQuestionAttachmentPreparation(questionAttachmentTarget, -1);
      composerEditorRef.current?.focus();
      return;
    }
    removeComposerImageFromDraft(imageId);
    composerEditorRef.current?.focus();
  };

  const foldPastedText = (
    plainText: string,
    bypassAutoAttachment: boolean,
    selectionOverride?: { start: number; end: number },
  ): boolean => {
    if (isLiteralPendingAnswer) return false;
    const questionCanAttach =
      pendingUserInputs.length === 0 ||
      (supportsQuestionAttachments &&
        activePendingProgress?.activeQuestion?.allowCustomAnswer !== false &&
        !activePendingIsResponding);
    const hasAttachmentSlot = countReservedAttachments() < PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
    const selection = selectionOverride ?? composerEditorRef.current?.readSelectionRange();
    const wouldExceedInputLimit = wouldTextPasteExceedLimit({
      valueLength: promptRef.current.length,
      selection: selection ?? { start: 0, end: 0 },
      textLength: plainText.length,
      maxLength: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    });
    const shouldFold =
      pastedTextDisposition({
        text: plainText,
        bypassAutoAttachment,
        wouldExceedInputLimit,
        canAttach: true,
      }) === "attachment";
    if (!shouldFold) {
      return false;
    }

    const canStageAttachment =
      Boolean(activeThreadId) &&
      !isRevertingCheckpointRef.current &&
      questionCanAttach &&
      hasAttachmentSlot;
    if (!canStageAttachment || fileStagingLimit === null) {
      if (!wouldExceedInputLimit) {
        return false;
      }
      toastManager.add({
        type: "error",
        title: t("Pasted text is too large for this message"),
        description: t("Remove some text or an attachment, then paste again."),
        data: { hideCopyButton: true },
      });
      return true;
    }

    // The store, unlike composerFilesRef, already holds a paste folded earlier in this tick.
    const draftFiles = getComposerDraft(attachmentDraftTarget)?.files ?? [];
    const foldedFileName = nextPastedTextFileName([
      ...(existingAttachmentNames ?? []),
      ...draftFiles.map((file) => file.name),
    ]);
    const foldedFile = new File([plainText], foldedFileName, {
      type: "text/plain;charset=utf-8",
    });
    if (foldedFile.size > fileStagingLimit) {
      if (!wouldExceedInputLimit) return false;
      toastManager.add({
        type: "error",
        title: t("Pasted text is too large to attach"),
        description: t("Reduce the clipboard contents or save a smaller excerpt as a file."),
        data: { hideCopyButton: true },
      });
      return true;
    }

    void addComposerAttachments([foldedFile], {
      source: { _tag: "pasted-text" },
      ...(selection ? { selection } : {}),
    });
    return true;
  };

  return {
    addComposerAttachments,
    stageComposerAttachments,
    removeComposerImage,
    foldPastedText,
  };
}
