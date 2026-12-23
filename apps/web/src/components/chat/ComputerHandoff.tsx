import type { ChatAttachment, UploadChatAttachment } from "@t3tools/contracts";
import { toBlob } from "html-to-image";
import { useMemo, useState } from "react";
import { translateCurrent, useTranslation } from "../../i18n";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import type { ChatMessage } from "../../types";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";

const RECENT_SUMMARY_LIMIT = 8;
const SELECTABLE_MESSAGE_LIMIT = 24;
const SUMMARY_MESSAGE_CHARS = 240;
const SELECTED_MESSAGE_CHARS = 4000;

export type ComputerHandoffMode = "blank" | "recent" | "selected";

export type ComputerHandoffResult = {
  readonly prompt: string;
  readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
  readonly composerAttachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
};

export type ComputerHandoffAttachmentOption =
  | {
      readonly key: string;
      readonly source: "message";
      readonly name: string;
      readonly type: string;
      readonly messageId: string;
      readonly attachment: ChatAttachment;
    }
  | {
      readonly key: string;
      readonly source: "composer";
      readonly name: string;
      readonly type: "image" | "file";
      readonly attachment: ComposerImageAttachment | ComposerFileAttachment;
    };

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function roleLabel(role: ChatMessage["role"]): string {
  return role === "user" ? "User" : role === "assistant" ? "Assistant" : "System";
}

function messageSummary(message: ChatMessage): string {
  const text = collapseWhitespace(message.text).slice(0, SUMMARY_MESSAGE_CHARS);
  if (text) return text;
  return message.attachments && message.attachments.length > 0 ? "[attachment-only message]" : "";
}

export function selectableComputerHandoffMessages(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return messages
    .slice(-SELECTABLE_MESSAGE_LIMIT)
    .filter(
      (message) =>
        collapseWhitespace(message.text).length > 0 || (message.attachments?.length ?? 0) > 0,
    );
}

export function buildComputerHandoffSummary(messages: ReadonlyArray<ChatMessage>): string {
  const recent = selectableComputerHandoffMessages(messages).slice(-RECENT_SUMMARY_LIMIT);
  const lines = recent.flatMap((message) => {
    const summary = messageSummary(message);
    return summary ? [`- ${roleLabel(message.role)} (${message.createdAt}): ${summary}`] : [];
  });
  return lines.length === 0
    ? ""
    : ["Recent chat summary (generated locally):", ...lines].join("\n");
}

export function buildComputerHandoffPrompt(input: {
  readonly goal: string;
  readonly mode: ComputerHandoffMode;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly selectedMessageIds: ReadonlySet<string>;
}): string {
  const sections: string[] = [];
  const goal = input.goal.trim();
  if (goal) sections.push(goal);
  if (input.mode === "recent") {
    const summary = buildComputerHandoffSummary(input.messages);
    if (summary) sections.push(summary);
  }
  if (input.mode === "selected") {
    const lines = input.messages.flatMap((message) => {
      if (!input.selectedMessageIds.has(message.id)) return [];
      const text = collapseWhitespace(message.text).slice(0, SELECTED_MESSAGE_CHARS);
      const body =
        text || ((message.attachments?.length ?? 0) > 0 ? "[attachment-only message]" : "");
      return body ? [`- ${roleLabel(message.role)} (${message.createdAt}): ${body}`] : [];
    });
    if (lines.length > 0) sections.push(["Selected messages:", ...lines].join("\n"));
  }
  return sections.join("\n\n");
}

export function computerHandoffAttachmentOptions(input: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
}): ReadonlyArray<ComputerHandoffAttachmentOption> {
  const fromMessages = selectableComputerHandoffMessages(input.messages).flatMap((message) =>
    (message.attachments ?? []).map((attachment): ComputerHandoffAttachmentOption => ({
      key: `message:${message.id}:${attachment.id}`,
      source: "message",
      name: attachment.name,
      type: attachment.type,
      messageId: message.id,
      attachment,
    })),
  );
  const fromComposer = [...input.images, ...input.files].map(
    (attachment): ComputerHandoffAttachmentOption => ({
      key: `composer:${attachment.id}`,
      source: "composer",
      name: attachment.name,
      type: attachment.type,
      attachment,
    }),
  );
  return [...fromComposer, ...fromMessages];
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the screenshot."));
    reader.readAsDataURL(blob);
  });
}

export async function captureComposerScreenshot(): Promise<UploadChatAttachment> {
  const node =
    document.querySelector<HTMLElement>('[data-chat-composer-form="true"]') ??
    document.querySelector<HTMLElement>('[data-chat-composer-surface="true"]');
  if (!node) throw new Error(translateCurrent("Could not capture the composer screenshot."));
  const blob = await toBlob(node, {
    pixelRatio: 1,
    cacheBust: true,
    filter: (element) =>
      !(element instanceof HTMLElement) || !element.classList.contains("sr-only"),
  });
  if (!blob || blob.size === 0) {
    throw new Error(translateCurrent("Could not capture the composer screenshot."));
  }
  return {
    type: "image",
    name: "composer-screenshot.png",
    mimeType: "image/png",
    sizeBytes: blob.size,
    dataUrl: await blobToDataUrl(blob),
  };
}

export function ComputerHandoff({
  goal: initialGoal,
  messages,
  images,
  files,
  onConfirm,
  onClose,
  captureScreenshot = captureComposerScreenshot,
}: {
  readonly goal: string;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly onConfirm: (result: ComputerHandoffResult) => Promise<boolean>;
  readonly onClose: (started: boolean) => void;
  readonly captureScreenshot?: () => Promise<UploadChatAttachment>;
}) {
  const { t } = useTranslation();
  const [goal, setGoal] = useState(initialGoal);
  const [mode, setMode] = useState<ComputerHandoffMode>("blank");
  const [selectedMessageIds, setSelectedMessageIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [selectedAttachmentKeys, setSelectedAttachmentKeys] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recentMessages = useMemo(() => selectableComputerHandoffMessages(messages), [messages]);
  const attachmentOptions = useMemo(
    () => computerHandoffAttachmentOptions({ messages, images, files }),
    [messages, images, files],
  );
  const summary = useMemo(() => buildComputerHandoffSummary(recentMessages), [recentMessages]);
  const prompt = buildComputerHandoffPrompt({ goal, mode, messages, selectedMessageIds });

  const toggleMessage = (messageId: string) => {
    setSelectedMessageIds((current) => {
      const next = new Set(current);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };
  const toggleAttachment = (key: string) => {
    setSelectedAttachmentKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const hasSelectedContext =
    mode === "recent"
      ? summary.length > 0
      : mode === "selected" &&
        [...selectedMessageIds].some((id) => recentMessages.some((message) => message.id === id));
  const canStart =
    !submitting &&
    (goal.trim().length > 0 ||
      hasSelectedContext ||
      selectedAttachmentKeys.size > 0 ||
      includeScreenshot);

  const close = () => {
    if (!submitting) onClose(false);
  };

  const submit = async () => {
    if (!canStart) return;
    setSubmitting(true);
    setError(null);
    let started = false;
    try {
      const selectedOptions = attachmentOptions.filter((option) =>
        selectedAttachmentKeys.has(option.key),
      );
      const attachments: Array<ChatAttachment | UploadChatAttachment> = [];
      const composerAttachments: Array<ComposerImageAttachment | ComposerFileAttachment> = [];
      for (const option of selectedOptions) {
        if (option.source === "message") attachments.push(option.attachment);
        else composerAttachments.push(option.attachment);
      }
      if (includeScreenshot) attachments.push(await captureScreenshot());
      started = await onConfirm({ prompt, attachments, composerAttachments });
      if (!started) setError(t("Could not start the computer task."));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : t("Could not start the computer task."),
      );
    } finally {
      setSubmitting(false);
    }
    if (started) onClose(true);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup width="2xl">
        <DialogTitle>{t("Hand off to computer")}</DialogTitle>
        <DialogDescription>
          {t(
            "Review what this isolated computer task receives. Nothing from this chat is copied unless you choose it.",
          )}
        </DialogDescription>
        <div className="flex min-h-0 flex-col gap-4">
          <label className="flex flex-col gap-1 text-sm">
            {t("Goal")}
            <input
              className="rounded-md border bg-background p-2"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder={t("Describe the computer task")}
              disabled={submitting}
            />
          </label>
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="font-medium">{t("Context from this chat")}</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="computer-handoff-context"
                checked={mode === "blank"}
                onChange={() => setMode("blank")}
                disabled={submitting}
              />
              {t("Start blank")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="computer-handoff-context"
                checked={mode === "recent"}
                onChange={() => setMode("recent")}
                disabled={submitting}
              />
              {t("Recent summary (generated locally)")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="computer-handoff-context"
                checked={mode === "selected"}
                onChange={() => setMode("selected")}
                disabled={submitting}
              />
              {t("Selected messages")}
            </label>
          </fieldset>
          {mode === "recent" ? (
            summary ? (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border bg-muted/40 p-2 text-xs">
                {summary}
              </pre>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t("No recent messages to summarize.")}
              </p>
            )
          ) : null}
          {mode === "selected" ? (
            recentMessages.length === 0 ? (
              <p className="text-muted-foreground text-xs">{t("No recent messages to select.")}</p>
            ) : (
              <div className="flex max-h-56 flex-col gap-1 overflow-auto rounded border p-2">
                {recentMessages.map((message) => {
                  const preview =
                    collapseWhitespace(message.text).slice(0, 160) || t("Attachment-only message");
                  return (
                    <label key={message.id} className="flex items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={selectedMessageIds.has(message.id)}
                        onChange={() => toggleMessage(message.id)}
                        disabled={submitting}
                      />
                      <span>
                        <span className="font-medium">{roleLabel(message.role)}</span>: {preview}
                      </span>
                    </label>
                  );
                })}
              </div>
            )
          ) : null}
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="font-medium">{t("Attachments")}</legend>
            {attachmentOptions.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("No attachments in this chat or composer.")}
              </p>
            ) : (
              <div className="flex max-h-40 flex-col gap-1 overflow-auto rounded border p-2">
                {attachmentOptions.map((option) => (
                  <label key={option.key} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedAttachmentKeys.has(option.key)}
                      onChange={() => toggleAttachment(option.key)}
                      disabled={submitting}
                    />
                    <span>
                      {option.source === "composer" ? t("Composer") : t("Message")} ·{" "}
                      {option.type === "image" ? t("Image") : t("File")} · {option.name}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={includeScreenshot}
                onChange={(event) => setIncludeScreenshot(event.target.checked)}
                disabled={submitting}
              />
              <span>
                <span className="font-medium">{t("Composer screenshot")}</span>
                <span className="block text-muted-foreground text-xs">
                  {t("Capture this composer as a PNG image and include it.")}
                </span>
              </span>
            </label>
          </fieldset>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={submitting}>
              {t("Cancel")}
            </Button>
            <Button type="button" onClick={() => void submit()} disabled={!canStart}>
              {submitting ? t("Starting computer task…") : t("Start computer task")}
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
