import { environmentFileUploadLimit } from "./composerAttachmentFiles";
import { readPreparedConnection } from "../../state/session";
import { useAtomValue } from "@effect/atom-react";
import {
  makeQueuedRunEditStore,
  makeQueuedRunsAtom,
  queuedRunEditBlockedReason,
} from "@t3tools/client-runtime/queued-run-edit";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
  type EnvironmentContextRecord,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type PreviewAnnotationPayload,
  type RunId,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  restoreAttachmentOnlyBootstrapPrompt,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { restoreTrailingTokenSpace } from "@t3tools/shared/composerInlineTokens";
import { trimMessageText } from "@t3tools/shared/model";
import { collectComposerPromptInlineTokens } from "../../composer-editor-mentions";
import { Atom } from "effect/reactivity";
import { useEffect, type RefObject } from "react";
import { useAssetUrls } from "../../assets/assetUrls";
import {
  composerDraftHasUserContent,
  queuedRunEditDraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import {
  collectInlineContextIds,
  removeInlineContextReference,
} from "../../lib/composerContextReferences";
import {
  asKnownContextRecord,
  buildMessageContext,
  previewAnnotationFromRecord,
  reviewCommentFromRecord,
  terminalContextDraftFromRecord,
} from "../../lib/composerContextRecords";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ChatComposerHandle } from "./ChatComposer";
import { fileAttachmentCapabilityBlockReason } from "./composerAttachmentFiles";
import {
  attachmentContextIdsForRecord,
  clearQueuedEditDraft,
  isQueuedFileAttachment,
  prepareQueuedEditAttachments,
  recoverQueuedMessageEdit,
} from "./queuedMessageEdit";
import type { EditQueuedRunRequest } from "./QueuedRunsControl";
import type { QueuedMessageStashMove } from "./useComposerStash";
import { translateCurrent } from "../../i18n";

interface EditingQueuedRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly originalText: string;
  readonly originalModelSelection?: ModelSelection;
  readonly followsThreadSelection: boolean;
  readonly originalAttachments: ReadonlyArray<ChatAttachment>;
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
}

// Keyed by the route thread, so an edit survives navigating away and back.
const queuedRunEdits = makeQueuedRunEditStore<EditingQueuedRun>({
  registry: appAtomRegistry,
  label: "web-queued-run-edits",
});

interface QueuedRunEditContent {
  readonly modelSelection: ModelSelection;
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly environmentContexts: ReadonlyArray<EnvironmentContextRecord>;
}

function queuedEditDraftTarget(routeThreadRef: ScopedThreadRef, runId: RunId) {
  return queuedRunEditDraftId(routeThreadRef, runId);
}

async function submitQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly draftTarget: ComposerThreadTarget;
  readonly editing: EditingQueuedRun;
  readonly content: QueuedRunEditContent;
  readonly modelSelection?: ModelSelection;
  readonly editQueuedRun: ReturnType<typeof useEditQueuedRunCommand>;
}): Promise<string | null> {
  const { environmentId, draftTarget, editing, content } = input;
  const editText = trimMessageText(content.prompt);
  const newAttachments = [...content.images, ...content.files];
  const uploadFiles = async (files: ReadonlyArray<ComposerFileAttachment>) => {
    const validateFiles = () => {
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
      const reason = fileAttachmentCapabilityBlockReason({
        files,
        environmentId,
        attachmentUploadsCapabilityKnown: config !== null,
        supportsAttachmentUploads: config !== null,
        ...environmentFileUploadLimit(
          config?.environment.capabilities.fileAttachments,
          readPreparedConnection(environmentId),
        ),
      });
      if (reason !== null) throw new Error(reason);
    };
    validateFiles();
    for (const file of files) startAttachmentUpload({ environmentId, image: file, draftTarget });
    await awaitAttachmentUploads(files.map((file) => file.id));
    validateFiles();
    const uploaded = getUploadedAttachments({ environmentId, images: files });
    if (uploaded === null)
      throw new Error(translateCurrent("Retry or remove failed uploads before saving."));
    return uploaded;
  };
  try {
    const uploads = await prepareQueuedEditAttachments({
      existingAttachments: editing.existingAttachments,
      images: content.images,
      files: content.files,
      readImage: readFileAsDataUrl,
      uploadFiles,
    });
    const originalIds = new Set(collectInlineContextIds(editing.originalText));
    const keptRecords = (editing.context?.records ?? []).filter(
      (record) =>
        record.kind !== "thread" &&
        record.kind !== "environment" &&
        !(
          originalIds.has(record.contextId) &&
          !("payload" in record) &&
          (record.kind === "terminal" ||
            record.kind === "review-comment" ||
            record.kind === "preview-annotation")
        ) &&
        (!("attachmentId" in record) ||
          editing.existingAttachments.some((attachment) => attachment.id === record.attachmentId)),
    );
    const newRecords =
      buildMessageContext({
        terminalContexts: content.terminalContexts.filter(
          (context) => context.text.trim().length > 0,
        ),
        reviewComments: content.reviewComments,
        previewAnnotations: content.previewAnnotations,
        threadContexts: content.threadContexts,
        environmentContexts: content.environmentContexts,
        attachments: newAttachments.map((attachment, index) => ({
          attachment,
          attachmentId: uploads[editing.existingAttachments.length + index]?.id ?? attachment.id,
        })),
      })?.records ?? [];
    const records = new Map(keptRecords.map((record) => [record.contextId, record]));
    for (const record of newRecords) {
      const known = asKnownContextRecord(record);
      const original =
        known?.kind === "preview-annotation"
          ? asKnownContextRecord(
              editing.context?.records.find((item) => item.contextId === record.contextId),
            )
          : undefined;
      if (known?.kind === "preview-annotation" && original?.kind === "preview-annotation") {
        const { screenshotContextId, ...rest } = original;
        const screenshot = known.screenshotContextId ?? screenshotContextId;
        const retained =
          screenshot &&
          (records.has(screenshot) || newRecords.some((item) => item.contextId === screenshot));
        records.set(record.contextId, {
          ...rest,
          comment: known.comment,
          ...(retained ? { screenshotContextId: screenshot } : {}),
        });
      } else records.set(record.contextId, record);
    }
    const result = await input.editQueuedRun({
      environmentId,
      input: {
        threadId: editing.threadId,
        runId: editing.runId,
        text: restoreAttachmentOnlyBootstrapPrompt(editText, uploads.length > 0),
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        edit: {
          messageId: editing.messageId,
          attachments: uploads,
          context: {
            version: 1,
            ...(editing.context?.nativeWorkflow
              ? { nativeWorkflow: editing.context.nativeWorkflow }
              : {}),
            records: [...records.values()],
          },
        },
      },
    });
    return result._tag === "Failure"
      ? translateCurrent("Could not save the edited queued message.")
      : null;
  } catch (error) {
    return error instanceof Error
      ? error.message
      : translateCurrent("Could not save the edited queued message.");
  }
}

function useEditQueuedRunCommand() {
  return useAtomCommand(threadEnvironment.editQueuedRun, { reportFailure: false });
}

/** Edits preserve the thread draft; attachment removals stay local until save. */
export function useQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly threadDraftTarget: ComposerThreadTarget;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: Pick<
    ThreadStructure,
    "thread" | "messages" | "runs" | "runtimeRequests" | "turnItems"
  > | null;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
}) {
  const {
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget,
    activeThreadId,
    serverProjection,
    promptRef,
    composerRef,
  } = input;
  const editQueuedRunCommand = useEditQueuedRunCommand();
  const promoteQueuedRun = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const cancelQueuedRun = useAtomCommand(threadEnvironment.cancelQueuedRun, {
    reportFailure: false,
  });
  const editKey = scopedThreadKey(routeThreadRef);
  const storedEdit = useAtomValue(queuedRunEdits.atom)[editKey] ?? null;
  const editing = activeThreadId === null ? null : storedEdit;
  const isSaving = useAtomValue(queuedRunEdits.savingAtom)[editKey] === true;
  const draftTarget =
    editing === null ? threadDraftTarget : queuedEditDraftTarget(routeThreadRef, editing.runId);

  const imageResources = (editing?.existingAttachments ?? [])
    .filter((attachment) => attachment.type === "image")
    .map((attachment) => ({ _tag: "attachment" as const, attachmentId: attachment.id }));
  const imageUrls = useAssetUrls(environmentId, imageResources);
  const urlByAttachmentId = new Map(
    imageResources.map((resource, index) => [resource.attachmentId, imageUrls[index] ?? null]),
  );
  const originalReferencedContextIds =
    editing === null ? null : new Set(collectInlineContextIds(editing.originalText));
  const attachmentContextIds = (attachment: ChatAttachment) =>
    editing === null
      ? []
      : attachmentContextIdsForRecord(editing.context, attachment).filter((contextId) =>
          originalReferencedContextIds!.has(contextId),
        );
  // A stash entry holds only the draft, so it must hold everything a save would keep: thread and
  // machine records and the referenced reply live in the draft; any other kept record does not.
  const canMoveEditToStash =
    editing !== null &&
    editing.existingAttachments.length === 0 &&
    (editing.context?.records ?? []).every(
      (record) =>
        record.kind === "thread" ||
        record.kind === "environment" ||
        "attachmentId" in record ||
        (record.kind === "response" && originalReferencedContextIds!.has(record.contextId)),
    );
  const editingAttachments =
    editing === null
      ? null
      : editing.existingAttachments.map((attachment) => ({
          attachment,
          url: urlByAttachmentId.get(attachment.id) ?? null,
          contextIds: attachmentContextIds(attachment),
        }));
  const existingAttachmentIds = new Set(
    (editing?.existingAttachments ?? []).map((attachment) => attachment.id),
  );
  const removedEditingAttachments =
    editing === null
      ? []
      : editing.originalAttachments
          .filter((attachment) => !existingAttachmentIds.has(attachment.id))
          .map((attachment) => ({
            attachment,
            contextIds: attachmentContextIds(attachment),
          }));

  const focusComposerSoon = () => {
    window.requestAnimationFrame(() => {
      if (currentRouteThreadKeyRef.current === editKey) composerRef.current?.focusAtEnd();
    });
  };
  const clearEditDraft = (runId: RunId) =>
    clearQueuedEditDraft(queuedEditDraftTarget(routeThreadRef, runId), threadDraftTarget);

  const isSaveInFlight = () => editKey in appAtomRegistry.get(queuedRunEdits.savingAtom);

  const openEdit = (request: EditQueuedRunRequest, resume: boolean) => {
    if (activeThreadId === null || isSaveInFlight()) return;
    const target = queuedEditDraftTarget(routeThreadRef, request.runId);
    const savedDraft = useComposerDraftStore.getState().getComposerDraft(target);
    if (
      resume &&
      (queuedRunEdits.get(editKey) !== null || !composerDraftHasUserContent(savedDraft))
    )
      return;
    if (editing !== null && editing.runId !== request.runId) clearEditDraft(editing.runId);
    const text = restoreTrailingTokenSpace(
      stripAttachmentOnlyBootstrapPrompt(request.text),
      collectComposerPromptInlineTokens,
    );
    const message = serverProjection?.messages.find(
      (candidate) => candidate.id === request.messageId,
    );
    const context = message?.context;
    const referenced = new Set(collectInlineContextIds(text));
    const records = (context?.records ?? []).filter((record) => referenced.has(record.contextId));
    const run = serverProjection?.runs.find((candidate) => candidate.id === request.runId);
    const followsThreadSelection = message?.followsThreadSelection === true;
    const originalModelSelection = followsThreadSelection
      ? serverProjection?.thread.modelSelection
      : run?.modelSelection;
    if (!resume) {
      const store = useComposerDraftStore.getState();
      clearEditDraft(request.runId);
      store.setPrompt(target, text);
      const known = records.map(asKnownContextRecord);
      store.setTerminalContexts(
        target,
        known.flatMap((record) =>
          record?.kind === "terminal"
            ? [terminalContextDraftFromRecord(record, activeThreadId)]
            : [],
        ),
      );
      store.setReviewComments(
        target,
        known.flatMap((record) =>
          record?.kind === "review-comment" ? [reviewCommentFromRecord(record)] : [],
        ),
      );
      store.setPreviewAnnotations(
        target,
        known.flatMap((record) =>
          record?.kind === "preview-annotation" ? [previewAnnotationFromRecord(record)] : [],
        ),
      );
      if (originalModelSelection && !followsThreadSelection) {
        store.setModelSelection(target, originalModelSelection, {
          explicit: true,
          replaceOptions: true,
        });
      }
      store.setThreadContexts(
        target,
        records.filter((record): record is ThreadContextRecord => record.kind === "thread"),
      );
      store.setEnvironmentContexts(
        target,
        records.filter(
          (record): record is EnvironmentContextRecord => record.kind === "environment",
        ),
      );
    }
    const savedChipIds = resume ? new Set(collectInlineContextIds(savedDraft?.prompt ?? "")) : null;
    const existingAttachments =
      savedChipIds === null
        ? request.attachments
        : request.attachments.filter((attachment) => {
            if (!isQueuedFileAttachment(attachment)) return true;
            const chips = attachmentContextIdsForRecord(context, attachment).filter((contextId) =>
              referenced.has(contextId),
            );
            return chips.length === 0 || chips.some((contextId) => savedChipIds.has(contextId));
          });
    const threadRef = { environmentId, threadId: activeThreadId };
    queuedRunEdits.begin(
      editKey,
      {
        threadId: activeThreadId,
        runId: request.runId,
        messageId: request.messageId,
        originalText: text,
        originalAttachments: request.attachments,
        existingAttachments,
        followsThreadSelection,
        ...(originalModelSelection ? { originalModelSelection } : {}),
        context,
      },
      {
        runs: makeQueuedRunsAtom({
          threadId: activeThreadId,
          snapshot: threadEnvironment.snapshotAtom(environmentId),
          detailStatus: environmentThreadDetails.statusAtom(threadRef),
          runs: Atom.make(
            (get) =>
              get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection.runs ?? null,
          ),
        }),
        // The run started or was cancelled from another client. A changed
        // edit moves into the thread's own draft when that draft is empty;
        // otherwise it is dropped. Edits outlive navigation, so the toast is
        // unscoped and names the thread: the user may be anywhere by now.
        onRunLeftQueue: (_, edit) => {
          const recovery = recoverQueuedMessageEdit({
            editTarget: queuedEditDraftTarget(routeThreadRef, edit.runId),
            threadTarget: threadDraftTarget,
            originalText: edit.originalText,
            ...(edit.originalModelSelection
              ? { originalModelSelection: edit.originalModelSelection }
              : {}),
            removedExistingAttachment:
              edit.existingAttachments.length < edit.originalAttachments.length,
            existingAttachmentContextIds: (edit.context?.records ?? []).flatMap((record) =>
              (record.kind === "image" || record.kind === "file") && "attachmentId" in record
                ? [record.contextId]
                : [],
            ),
          });
          if (recovery === "clean") return;
          const title = appAtomRegistry.get(
            environmentThreadShells.threadShellAtom(threadRef),
          )?.title;
          const description =
            recovery === "kept"
              ? title === undefined
                ? translateCurrent("Your unsaved edit was kept in the composer.")
                : translateCurrent("Your unsaved edit in “{title}” was kept in the composer.", {
                    title,
                  })
              : title === undefined
                ? translateCurrent("Your unsaved edit was discarded.")
                : translateCurrent("Your unsaved edit in “{title}” was discarded.", { title });
          toastManager.add(
            stackedThreadToast({
              type: recovery === "kept" ? "info" : "warning",
              title: translateCurrent("Queued message is no longer queued"),
              description,
            }),
          );
        },
      },
    );
    if (!resume) focusComposerSoon();
  };
  const beginEdit = useStableCallback((request: EditQueuedRunRequest) => openEdit(request, false));
  const resumeEdit = useStableCallback((request: EditQueuedRunRequest) => openEdit(request, true));

  const findMessage = (run: { readonly userMessageId: MessageId }) =>
    serverProjection?.messages.find((message) => message.id === run.userMessageId);
  const savedEditRun = useComposerDraftStore((store) =>
    storedEdit === null
      ? serverProjection?.runs.find(
          (run) =>
            composerDraftHasUserContent(
              store.draftsByThreadKey[queuedRunEditDraftId(routeThreadRef, run.id)],
            ) && findMessage(run) !== undefined,
        )
      : undefined,
  );
  const savedEditMessage = savedEditRun && findMessage(savedEditRun);
  const resumeBlocked =
    savedEditRun !== undefined &&
    serverProjection !== null &&
    queuedRunEditBlockedReason({
      openQuestionCount: derivePendingThreadRequests(serverProjection).userInputs.length,
    }) !== null;
  useEffect(() => {
    if (savedEditRun === undefined || savedEditMessage === undefined) return;
    if (activeThreadId === null || resumeBlocked) return;
    resumeEdit({
      runId: savedEditRun.id,
      messageId: savedEditMessage.id,
      text: savedEditMessage.text,
      attachments: savedEditMessage.attachments,
    });
  }, [savedEditRun, savedEditMessage, activeThreadId, resumeBlocked, resumeEdit]);

  const cancelEdit = useStableCallback(() => {
    if (editing === null || isSaveInFlight()) return;
    clearEditDraft(editing.runId);
    queuedRunEdits.end(editKey);
    focusComposerSoon();
  });
  const removeEditedRun = useStableCallback(async (move: QueuedMessageStashMove) => {
    const finishRemoval = editing === null ? null : queuedRunEdits.startSave(editKey);
    if (editing === null || finishRemoval === null) {
      move.unstash();
      return false;
    }
    const { threadId, runId } = editing;
    const before = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const result = await cancelQueuedRun({ environmentId, input: { threadId, runId } });
    if (result._tag !== "Success") {
      move.unstash();
      finishRemoval(false);
      toastManager.add({
        type: "error",
        title: translateCurrent("Could not move the queued message to the stash"),
        description: translateCurrent("The message is still queued."),
      });
      return false;
    }
    const store = useComposerDraftStore.getState();
    const after = store.getComposerDraft(draftTarget);
    const changed = before !== after;
    if (changed && queuedRunEdits.get(editKey) === editing) {
      for (const file of before?.files ?? []) {
        if (after?.files.includes(file)) store.removeFile(draftTarget, file.id);
      }
    }
    if (finishRemoval(!changed) && !changed) {
      move.clearComposer();
      clearEditDraft(runId);
      focusComposerSoon();
    }
    return true;
  });
  const removeEditingAttachment = useStableCallback((attachmentId: string) => {
    const removed = editing?.existingAttachments.find(
      (attachment) => attachment.id === attachmentId,
    );
    const contextIds = removed ? attachmentContextIdsForRecord(editing?.context, removed) : [];
    queuedRunEdits.update(editKey, (current) => ({
      ...current,
      existingAttachments: current.existingAttachments.filter(
        (attachment) => attachment.id !== attachmentId,
      ),
    }));
    if (editing !== null && contextIds.length > 0) {
      const target = queuedEditDraftTarget(routeThreadRef, editing.runId);
      const store = useComposerDraftStore.getState();
      const currentPrompt = store.getComposerDraft(target)?.prompt ?? "";
      const nextPrompt = contextIds.reduce(
        (prompt, contextId) => removeInlineContextReference(prompt, contextId).prompt,
        currentPrompt,
      );
      if (nextPrompt !== currentPrompt) store.setPrompt(target, nextPrompt);
    }
  });
  const restoreEditingAttachment = useStableCallback((attachment: ChatAttachment) => {
    queuedRunEdits.update(editKey, (current) => {
      const keptIds = new Set([
        ...current.existingAttachments.map((entry) => entry.id),
        attachment.id,
      ]);
      // Filtering the originals keeps the restored attachment in its original position.
      return {
        ...current,
        existingAttachments: current.originalAttachments.filter((entry) => keptIds.has(entry.id)),
      };
    });
  });

  const saveEdit = async (
    content: QueuedRunEditContent,
    setThreadError: (threadId: ThreadId, error: string | null) => void,
    steerAfterSave = false,
  ) => {
    if (editing === null || isSaving) return;
    const newAttachments = [...content.images, ...content.files];
    if (
      editing.existingAttachments.length + newAttachments.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      setThreadError(
        editing.threadId,
        translateCurrent("A message can have at most {count} attachments.", {
          count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
        }),
      );
      return;
    }
    const replyContextIds = new Set(
      (editing.context?.records ?? [])
        .filter((record) => record.kind === "response")
        .map((record) => record.contextId),
    );
    const promptWithoutReply = [...replyContextIds].reduce(
      (prompt, contextId) => removeInlineContextReference(prompt, contextId).prompt,
      content.prompt,
    );
    if (
      promptWithoutReply.trim().length === 0 &&
      editing.existingAttachments.length === 0 &&
      newAttachments.length === 0
    ) {
      return;
    }
    // The save's result decides the edit's fate, even if the run starts meanwhile.
    const finishSave = queuedRunEdits.startSave(editKey);
    if (finishSave === null) return;
    const beforeSave = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const error = await submitQueuedRunEdit({
      environmentId,
      draftTarget,
      editing,
      content,
      ...(!editing.followsThreadSelection ||
      useComposerDraftStore.getState().getComposerDraft(draftTarget)?.modelSelectionExplicit
        ? { modelSelection: content.modelSelection }
        : {}),
      editQueuedRun: editQueuedRunCommand,
    });
    const afterSave = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const changedAfterSave =
      error === null &&
      (beforeSave?.prompt !== afterSave?.prompt ||
        beforeSave?.files !== afterSave?.files ||
        beforeSave?.images !== afterSave?.images ||
        beforeSave?.modelSelectionByProvider !== afterSave?.modelSelectionByProvider);
    const current = finishSave(error === null && !changedAfterSave);
    const activeEdit = appAtomRegistry.get(queuedRunEdits.atom)[editKey];
    const replacedByAnotherEdit = activeEdit !== undefined && activeEdit !== editing;
    if (!replacedByAnotherEdit && (current || !changedAfterSave))
      setThreadError(
        editing.threadId,
        changedAfterSave
          ? translateCurrent(
              "The earlier edit was saved. Review your newer changes and save again.",
            )
          : error,
      );
    if (error !== null || changedAfterSave) return;
    releaseDraftAttachments(newAttachments);
    // The edit was cancelled or begun again while this save ran; its drafts are the newer edit's.
    if (!current) return;
    clearEditDraft(editing.runId);
    if (currentRouteThreadKeyRef.current === editKey) {
      promptRef.current = "";
      composerRef.current?.resetCursorState();
    }
    if (!steerAfterSave) return;
    const projection = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId: editing.threadId }),
    )?.projection;
    if (!projection) return;
    const { queuedRuns, activeRun, canPromoteToSteer, promoteSkipsCompaction } =
      deriveThreadQueueWorkflowState(projection);
    const queued = queuedRuns.find(({ run }) => run.id === editing.runId);
    if (
      !queued ||
      !activeRun ||
      !canPromoteToSteer ||
      queued.stopBlocksPromotion ||
      (queued.run.freshContext && !promoteSkipsCompaction)
    )
      return;
    await promoteQueuedRun({
      environmentId,
      input: { threadId: editing.threadId, queuedRunId: editing.runId, targetRunId: activeRun.id },
    });
  };

  return {
    editingRunId: editing?.runId ?? null,
    isEditing: editing !== null,
    isSaving,
    draftTarget,
    editingAttachments,
    removedEditingAttachments,
    beginEdit,
    cancelEdit,
    canMoveEditToStash,
    removeEditedRun,
    removeEditingAttachment,
    restoreEditingAttachment,
    saveEdit,
  };
}
