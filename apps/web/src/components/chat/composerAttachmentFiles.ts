import {
  indirectUploadRoute,
  type IndirectUploadRoute,
  isDirectUploadConnection,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import {
  type EnvironmentId,
  type ServerConfig,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts";
import {
  directFileAttachmentUploadBytes,
  uploadTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { isHeicImageFile } from "../../lib/imageCompression";
import { isVideoAttachment, videoMimeType } from "../../types";
import { GENERIC_MIME_TYPES, imageMimeType, isSvgAttachment } from "@t3tools/shared/image";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";

type ComposerAttachmentFileKind = "image" | "file" | "unsupported-image";

export function environmentFileUploadLimit(
  advertised: ServerConfig["environment"]["capabilities"]["fileAttachments"],
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
): {
  readonly maxFileAttachmentBytes: number | null;
  readonly indirectRoute: IndirectUploadRoute | null;
} {
  return {
    maxFileAttachmentBytes:
      advertised === undefined
        ? null
        : directFileAttachmentUploadBytes(
            advertised.maxUploadBytes,
            isDirectUploadConnection(connection, advertised.tailscalePeer),
          ),
    indirectRoute: indirectUploadRoute(connection, advertised?.tailscalePeer),
  };
}

interface FileAttachmentCapabilityState {
  readonly attachmentUploadsCapabilityKnown: boolean;
  readonly supportsAttachmentUploads: boolean;
  /** From `environmentFileUploadLimit`, so it already reflects the route. */
  readonly maxFileAttachmentBytes: number | null;
  readonly indirectRoute: IndirectUploadRoute | null;
}

/**
 * Some sources (drags from other apps, files piped through a shell) hand over a
 * `File` with an empty, generic, or legacy MIME type.
 */
function composerImageMimeTypeOverride(file: Pick<File, "name" | "type">): string | null {
  const mimeType = file.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mimeType !== "" && !GENERIC_MIME_TYPES.has(mimeType) && mimeType !== "image/jpg") {
    return null;
  }
  return imageMimeType({ name: file.name, mimeType });
}

export function normalizeComposerImageFileMimeType(file: File): File {
  const inferredMimeType = composerImageMimeTypeOverride(file);
  if (!inferredMimeType) {
    return file;
  }
  return new File([file], file.name, {
    type: inferredMimeType,
    lastModified: file.lastModified,
  });
}

export async function composerFilesHaveSameBytes(left: File, right: File): Promise<boolean> {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  const chunkBytes = 4 * 1024 * 1024;
  try {
    for (let start = 0; start < left.size; start += chunkBytes) {
      const [leftBuffer, rightBuffer] = await Promise.all(
        [left, right].map((file) => file.slice(start, start + chunkBytes).arrayBuffer()),
      );
      const leftBytes = new Uint8Array(leftBuffer!);
      const rightBytes = new Uint8Array(rightBuffer!);
      for (let index = 0; index < leftBytes.length; index++) {
        if (leftBytes[index] !== rightBytes[index]) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isDngFile(file: Pick<File, "name" | "type">): boolean {
  const mimeType = file.type.split(";", 1)[0]?.trim().toLowerCase();
  return (
    file.name.toLowerCase().endsWith(".dng") ||
    mimeType === "image/dng" ||
    mimeType === "image/x-dng" ||
    mimeType === "image/x-adobe-dng"
  );
}

export function composerFileAttachmentMimeType(file: Pick<File, "name" | "type">): string {
  // Downstream image detection uses MIME, even for attachments staged as files.
  if (isDngFile(file)) return "image/x-adobe-dng";
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "image/svg+xml";
  return (
    videoMimeType({ name: file.name, mimeType: file.type }) ??
    (file.type || "application/octet-stream")
  );
}

export function classifyComposerAttachmentFile(
  file: Pick<File, "name" | "type">,
): ComposerAttachmentFileKind {
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "file";
  if (isDngFile(file)) return "file";
  if (isHeicImageFile(file)) {
    return "image";
  }
  if (composerImageMimeTypeOverride(file)) {
    return "image";
  }
  if (!file.type.toLowerCase().startsWith("image/")) {
    return "file";
  }
  if (isProviderSendTurnSupportedImageMimeType(file.type)) return "image";
  // These can be previewed as files, but providers must not receive them as images.
  return isWorkspaceImagePreviewPath(file.name) ? "file" : "unsupported-image";
}

function isFileUploadedTo(
  file: Pick<ComposerFileAttachment, "uploadedAttachmentId" | "uploadEnvironmentId">,
  environmentId: EnvironmentId,
): boolean {
  return file.uploadedAttachmentId !== undefined && file.uploadEnvironmentId === environmentId;
}

export function isPreviewableComposerVideo(
  file: ComposerFileAttachment,
  environmentId: EnvironmentId,
): boolean {
  return isVideoAttachment(file) && (file.file !== null || isFileUploadedTo(file, environmentId));
}

export function composerOtherFilesForPresentation(
  files: ReadonlyArray<ComposerFileAttachment>,
  environmentId: EnvironmentId,
  inlineFileIds: ReadonlySet<string>,
): ComposerFileAttachment[] {
  return files.filter(
    (file) => !isPreviewableComposerVideo(file, environmentId) && !inlineFileIds.has(file.id),
  );
}

/** A file the environment already stores does not upload again, so a smaller route limit skips it. */
export function fileFitsUploadLimit(
  file: Pick<ComposerFileAttachment, "sizeBytes" | "uploadedAttachmentId" | "uploadEnvironmentId">,
  maxFileAttachmentBytes: number | null,
  environmentId: EnvironmentId,
): boolean {
  return (
    maxFileAttachmentBytes !== null &&
    (file.sizeBytes <= maxFileAttachmentBytes || isFileUploadedTo(file, environmentId))
  );
}

export function fileAttachmentStagingLimit(input: FileAttachmentCapabilityState): number | null {
  if (!input.attachmentUploadsCapabilityKnown) {
    return PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  }
  if (!input.supportsAttachmentUploads || input.maxFileAttachmentBytes === null) {
    return null;
  }
  return input.maxFileAttachmentBytes;
}

export function fileAttachmentCapabilityBlockReason(
  input: FileAttachmentCapabilityState & {
    readonly files: ReadonlyArray<
      Pick<
        ComposerFileAttachment,
        "name" | "sizeBytes" | "uploadedAttachmentId" | "uploadEnvironmentId"
      >
    >;
    readonly environmentId: EnvironmentId;
  },
): string | null {
  if (input.files.length === 0) {
    return null;
  }
  if (!input.attachmentUploadsCapabilityKnown) {
    return "Waiting for the server before file attachments can send";
  }
  const maxFileAttachmentBytes = fileAttachmentStagingLimit(input);
  if (maxFileAttachmentBytes === null) {
    return "This server does not accept file attachments right now. Remove the files to send.";
  }
  const oversizedFile = input.files.find(
    (file) => !fileFitsUploadLimit(file, maxFileAttachmentBytes, input.environmentId),
  );
  if (oversizedFile) {
    return uploadTooLargeMessage(
      { name: oversizedFile.name, sizeBytes: oversizedFile.sizeBytes },
      maxFileAttachmentBytes,
      input.indirectRoute,
    );
  }
  return null;
}

/** Release only unpersisted uploads; hydrated files still need their server copies. */
export function attachmentsToReleaseOnUploadCapabilityLoss(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
): Array<ComposerImageAttachment | ComposerFileAttachment> {
  return attachments.filter(
    (attachment) => !(attachment.type === "file" && attachment.uploadedAttachmentId !== undefined),
  );
}

/**
 * A browser's Copy Image puts only an <img> in text/html; a chat message (QQ, WeChat) puts its text
 * beside the <img>; rich text sources (Word, Pages) put only the text there.
 */
export function clipboardHtmlImageContent(html: string): "only-image" | "image-and-text" | "none" {
  if (html.length === 0) return "none";
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (body.querySelector("img") === null) return "none";
  return (body.textContent ?? "").trim().length === 0 ? "only-image" : "image-and-text";
}

function isPastedImageFile(file: File): boolean {
  const classification = classifyComposerAttachmentFile(file);
  return classification === "image" || classification === "unsupported-image";
}

/**
 * macOS Universal Clipboard fetches a photo from the phone on demand, so a first paste can offer
 * only an image Chromium cannot read yet: an item with no file, or an empty file.
 */
export function clipboardImageNotReady(input: {
  readonly types: ReadonlyArray<string>;
  readonly files: ReadonlyArray<File>;
  readonly folders: ReadonlyArray<File>;
  readonly unreadyImages: number;
}): boolean {
  // Text, HTML and links beside the image paste as usual.
  if (input.types.some((type) => type !== "Files") || input.folders.length > 0) return false;
  if (input.files.length === 0) return input.unreadyImages > 0;
  return input.files.every(
    (file) => file.size === 0 && classifyComposerAttachmentFile(file) === "image",
  );
}

/** The images of a message copied with its text: they attach while the text pastes as text. */
export function imagesToAttachBesidePastedText(input: {
  readonly files: ReadonlyArray<File>;
  readonly plainText: string;
  readonly bypassAutoAttachment?: boolean;
  readonly htmlHasImageAndText: boolean;
}): File[] {
  if (input.bypassAutoAttachment || input.plainText.length === 0 || !input.htmlHasImageAndText) {
    return [];
  }
  return input.files.filter(isPastedImageFile);
}

export function shouldHandleComposerAttachmentPaste(input: {
  readonly files: ReadonlyArray<File>;
  readonly plainText: string;
  readonly bypassAutoAttachment?: boolean;
  readonly htmlIsOnlyImage?: boolean;
}): boolean {
  // Paste as Text keeps the text even when the source also put an image of it on the clipboard.
  if (input.bypassAutoAttachment && input.plainText.length > 0) return false;
  if (
    input.files.some(
      (file) => isDngFile(file) || isSvgAttachment({ name: file.name, mimeType: file.type }),
    )
  ) {
    return true;
  }
  const hasImage = input.files.some(isPastedImageFile);
  if (input.plainText.length === 0) {
    return hasImage || input.files.some((file) => classifyComposerAttachmentFile(file) === "file");
  }
  // Rich text sources (Word, Pages) add a picture of the text. Copy Image adds the image URL as
  // text beside an <img>, and a Finder copy adds the file names.
  const lines = input.plainText.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length === 0) return hasImage;
  const names = new Set(input.files.map((file) => file.name));
  return lines.every((line) => names.has(line)) || (hasImage && input.htmlIsOnlyImage === true);
}
