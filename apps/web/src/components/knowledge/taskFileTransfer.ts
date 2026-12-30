import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  deletePendingAttachmentUpload,
  runAttachmentUploadCycle,
} from "@t3tools/client-runtime/state/attachments";
import { atomCommandFailureMessage, executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type KnowledgeEntry,
  type ScopedProjectRef,
  type TaskAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@t3tools/contracts";
import { readResizeImageAttachments } from "~/hooks/useResizeImageAttachments";
import { translateCurrent as t } from "~/i18n";
import { uploadBytes } from "~/lib/attachmentUploadTransport";
import { isHeicImageFile, prepareImageForAttachment } from "~/lib/imageCompression";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { attachmentEnvironment } from "~/state/attachments";
import { readPreparedConnection } from "~/state/session";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";
import { prepareTaskAttachments } from "./useProjectKnowledge";

export type TaskFile = File | TaskAttachment;

function resolveUrl(environmentId: EnvironmentId, relativeUrl: string) {
  const connection = readPreparedConnection(environmentId);
  return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
}

export async function loadTaskFile(
  { environmentId, projectId }: ScopedProjectRef,
  taskId: string,
  file: TaskAttachment,
) {
  const result = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource: { _tag: "task-attachment", projectId, taskId, attachmentId: file.id } },
    }),
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw new Error(atomCommandFailureMessage(result));
  const url = resolveUrl(environmentId, result.value.relativeUrl);
  if (!url) throw new Error(t("Offline"));
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(t("The attachment is unavailable."));
  const blob = await response.blob();
  if (blob.size !== file.sizeBytes) throw new Error(t("The attachment is unavailable."));
  return blob.slice(0, blob.size, file.mimeType);
}

export async function taskExecutionFiles(
  { environmentId, projectId }: ScopedProjectRef,
  task: KnowledgeEntry,
  files = task.task?.attachments,
): Promise<readonly TaskAttachment[]> {
  if (!files?.length) return [];
  const result = await prepareTaskAttachments.run(appAtomRegistry, {
    environmentId,
    input: { projectId, taskId: task.id, attachmentIds: files.map((file) => file.id) },
  });
  if (result._tag === "Failure") throw new Error(atomCommandFailureMessage(result));
  if (result.value.length !== files.length) throw new Error(t("The attachment is unavailable."));
  return result.value;
}

export function releaseTaskUploads(environmentId: EnvironmentId, files: readonly TaskAttachment[]) {
  for (const file of files) {
    deletePendingAttachmentUpload({
      registry: appAtomRegistry,
      remove: attachmentEnvironment.remove,
      environmentId,
      attachmentId: file.id,
    });
  }
}

export function taskFileProblem(file: File) {
  const name = file.name;
  if (
    !file.size ||
    !name.trim() ||
    name.trim().length > 255 ||
    /[/\\\u0000-\u001f\u007f]/.test(name)
  )
    return t("'{name}' is empty or could not be read.", { name });
  if (file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES)
    return t("'{name}' exceeds the 50 MB task file limit.", { name });
  if (classifyComposerAttachmentFile(file) === "unsupported-image")
    return t("'{name}' could not be read as an image.", { name });
  return null;
}

async function prepareFile(item: File) {
  const file = normalizeComposerImageFileMimeType(item);
  if (
    classifyComposerAttachmentFile(file) !== "image" ||
    (!isHeicImageFile(file) && file.size <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
  )
    return file;
  const result = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
    resize: readResizeImageAttachments(),
  });
  if (!result.ok) {
    const name = file.name;
    throw new Error(
      result.reason === "too-large"
        ? t("'{name}' is too large to attach, even after compression.", { name })
        : t("'{name}' could not be read as an image.", { name }),
    );
  }
  return result.file;
}

interface Transfer {
  readonly environmentId: EnvironmentId;
  readonly signal: AbortSignal;
  readonly progress: (fraction: number) => void;
}

export async function uploadTaskFiles(
  items: readonly TaskFile[],
  transfer: Transfer,
  uploaded: TaskAttachment[],
) {
  const { environmentId, signal, progress } = transfer;
  const files: TaskAttachment[] = [];
  for (const item of items) {
    if (!(item instanceof File)) {
      files.push(item);
      continue;
    }
    signal.throwIfAborted();
    const file = await prepareFile(item);
    signal.throwIfAborted();
    const name = file.name.trim();
    const sizeBytes = file.size;
    const imageType = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
      (type) => type === file.type.toLowerCase(),
    );
    const meta =
      imageType && classifyComposerAttachmentFile(file) === "image"
        ? { type: "image" as const, name, sizeBytes, mimeType: imageType }
        : {
            type: "file" as const,
            name,
            sizeBytes,
            mimeType: composerFileAttachmentMimeType(file),
          };
    const result = await runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId,
      upload: meta,
      resolveUploadUrl: (relativeUrl) => resolveUrl(environmentId, relativeUrl),
      onMinted: () => (signal.aborted ? "cancel" : "continue"),
      transport: (url) =>
        uploadBytes({
          url,
          file,
          mimeType: meta.mimeType,
          onProgress: (value) => progress((files.length + value) / items.length),
        }),
      onTransferStart: (abort) => signal.addEventListener("abort", abort, { once: true }),
    });
    if (result.status === "cancelled") throw new Error(t("Upload cancelled"));
    if (result.status === "failed") {
      if (result.attachmentId) uploaded.push({ ...meta, id: result.attachmentId });
      throw new Error(t("Could not upload {name}. Try again.", { name }), { cause: result.error });
    }
    const attachment = { ...meta, id: result.attachmentId };
    uploaded.push(attachment);
    files.push(attachment);
  }
  signal.throwIfAborted();
  const issue = getProviderAttachmentLimitError(files);
  if (issue) throw new Error(issue);
  return files;
}
