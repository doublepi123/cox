import { isMacPlatform } from "~/lib/utils";
import { useTranslation } from "../../i18n";
import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type AssistantCitation } from "@t3tools/contracts";
import { useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { textDirection } from "~/textDirection";

import { Button } from "../ui/button";
import { assistantCitationCommentChanged } from "./assistantCitationCommentDismissal";

export type AssistantCitationCommentEditorHandle = { confirmDiscard: () => boolean };

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  editorRef,
  onSubmit,
  onSubmitAndSend,
  onCancel,
  onDraftChange,
}: {
  citation: AssistantCitation;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState(citation.comment ?? "");
  const localInputRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? localInputRef;
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const confirmDiscard = () => {
    if (!assistantCitationCommentChanged(comment, citation.comment)) return false;
    flushSync(() => setConfirmingDiscard(true));
    keepEditingRef.current?.focus();
    return true;
  };
  useImperativeHandle(editorRef, () => ({ confirmDiscard }));
  const cancel = () => {
    if (!confirmDiscard()) onCancel();
  };
  const keepEditing = () => {
    flushSync(() => setConfirmingDiscard(false));
    textareaRef.current?.focus();
  };
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const saveShortcut = "↵";
  const sendShortcut = isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  const canSend = onSubmitAndSend !== undefined && !commentTooLong;
  const submit = () => {
    if (!commentTooLong) onSubmit(comment);
  };
  const submitAndSend = () => {
    if (commentTooLong) return;
    if (onSubmitAndSend) {
      onSubmitAndSend(comment);
    } else {
      onSubmit(comment);
    }
  };

  return (
    <div
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (confirmingDiscard) keepEditing();
          else cancel();
        }
      }}
    >
      <textarea
        ref={textareaRef}
        aria-label={t("Comment on selected text")}
        aria-description="Enter to save the citation comment; Command/Ctrl+Enter to save and send; Shift+Enter for a new line."
        aria-invalid={commentTooLong || undefined}
        placeholder={t("Add an optional comment...")}
        rows={2}
        dir={textDirection(comment)}
        className="field-sizing-content block max-h-40 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
        value={comment}
        onChange={(event) => {
          setConfirmingDiscard(false);
          setComment(event.currentTarget.value);
          onDraftChange?.(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) {
              submitAndSend();
            } else {
              submit();
            }
          }
        }}
      />
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          {t("Comments can contain up to {count} characters.", {
            count: ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString(),
          })}
        </p>
      ) : null}
      <div className="mt-2 flex items-center justify-end gap-2">
        {confirmingDiscard ? (
          <>
            <p role="status" className="me-auto text-xs text-muted-foreground">
              {t("Discard your comment?")}
            </p>
            <Button variant="destructive-outline" size="xs" onClick={onCancel}>
              {t("Discard")}
            </Button>
            <Button ref={keepEditingRef} size="xs" onClick={keepEditing}>
              {t("Keep editing")}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              size="xs"
              onPointerDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="xs"
              title={saveShortcut}
              disabled={commentTooLong}
              onPointerDown={(event) => event.preventDefault()}
              data-citation-save=""
              onClick={submit}
            >
              {commentTooLong ? t("Shorten comment") : t("Save")}
            </Button>
            {onSubmitAndSend && (
              <Button
                size="xs"
                title={sendShortcut}
                disabled={!canSend}
                onPointerDown={(event) => event.preventDefault()}
                onClick={submitAndSend}
              >
                {t("Send")}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
