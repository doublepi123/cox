import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  type KnowledgeChange,
  type KnowledgeEntry,
  type KnowledgeTodoTask,
  type TaskAttachment,
  TaskAttachments,
} from "@t3tools/contracts";
import { isSvgAttachment } from "@t3tools/shared/image";
import * as Schema from "effect/Schema";
import {
  attachmentFileExtension,
  createPendingAttachmentId,
  parseAttachmentFileExtension,
  parseAttachmentUuid,
  planAttachmentClaim,
  resolveAttachmentPath,
} from "../attachmentStore.ts";

export class TaskFileError extends Error {}

export interface TaskFileStore {
  readonly originals: string;
  readonly uploads: string | undefined;
}

export interface FileCopy {
  readonly source: string;
  readonly destination: string;
  readonly size: number;
}

const isUuid = Schema.is(Schema.String.check(Schema.isUUID()));
const validFiles = Schema.is(TaskAttachments);

export function taskFiles(task: KnowledgeTodoTask | undefined) {
  return [
    ...(task?.attachments ?? []),
    ...(task?.notes?.flatMap((n) => n.attachments ?? []) ?? []),
    ...(task?.executions?.flatMap((e) => e.request?.attachments ?? []) ?? []),
  ];
}

export function withoutTaskFile(task: KnowledgeTodoTask, id: string): KnowledgeTodoTask {
  if (!taskFiles(task).some((file) => file.id === id))
    throw new TaskFileError("Attachment not found on this task.");
  const filter = <T extends { readonly attachments?: readonly TaskAttachment[] }>(row: T) =>
    row.attachments?.some((file) => file.id === id)
      ? { ...row, attachments: row.attachments.filter((file) => file.id !== id) }
      : row;
  return {
    ...filter(task),
    ...(task.notes ? { notes: task.notes.map(filter) } : {}),
    ...(task.executions
      ? {
          executions: task.executions.map((turn) =>
            turn.request ? { ...turn, request: filter(turn.request) } : turn,
          ),
        }
      : {}),
  };
}

export function removedTaskFiles(
  before: readonly KnowledgeEntry[],
  after: readonly KnowledgeEntry[],
) {
  const retained = new Set(after.flatMap((item) => taskFiles(item.task).map((f) => f.id)));
  return before.flatMap((item) => taskFiles(item.task).filter((file) => !retained.has(file.id)));
}

export function originalTaskFile(store: TaskFileStore, id: string) {
  if (!isUuid(id)) throw new TaskFileError("Invalid task attachment.");
  const path = resolveAttachmentRelativePath({ attachmentsDir: store.originals, relativePath: id });
  if (!path) throw new TaskFileError("Invalid task attachment.");
  return path;
}

function pendingCopy(store: TaskFileStore, item: TaskAttachment) {
  const attachmentsDir = store.uploads;
  if (!attachmentsDir) throw new TaskFileError("Attachment uploads are unavailable.");
  const claim = planAttachmentClaim({ attachmentsDir, threadId: "task", attachmentId: item.id });
  if (!claim.ok) throw new TaskFileError(`Invalid task upload: ${claim.reason}.`);
  const file =
    item.type === "file" && isSvgAttachment(item) && !/\.svg$/i.test(item.name)
      ? { ...item, name: `${item.name}.svg` }
      : item;
  if (
    (parseAttachmentFileExtension(file.id) !== null) !== (file.type === "file") ||
    resolveAttachmentPath({ attachmentsDir, attachment: file }) !== claim.currentPath
  )
    throw new TaskFileError("Attachment type does not match the upload.");
  const id = parseAttachmentUuid(claim.finalId);
  if (!id) throw new TaskFileError("Could not allocate a task attachment.");
  return {
    file: { ...file, id },
    copy: {
      source: claim.currentPath,
      destination: originalTaskFile(store, id),
      size: file.sizeBytes,
    },
  };
}

export function planTaskFiles(
  store: TaskFileStore,
  change: KnowledgeChange,
  entries: readonly KnowledgeEntry[],
) {
  const copies: FileCopy[] = [];
  const storeFiles = (items: readonly TaskAttachment[], retained: readonly TaskAttachment[] = []) =>
    items.map((item) => {
      const existing = retained.find((file) => file.id === item.id);
      if (existing) return existing;
      const next = pendingCopy(store, item);
      copies.push(next.copy);
      return next.file;
    });
  const normalize = (): KnowledgeChange => {
    if (change.type === "task") {
      if (change.action === "note" && change.attachments)
        return { ...change, attachments: storeFiles(change.attachments) };
      if (change.action === "assign" && change.request?.attachments) {
        const task = entries.find((entry) => entry.id === change.id)?.task;
        if (
          task?.executions?.some(
            (turn) => turn.threadId === change.threadId && turn.messageId === change.messageId,
          )
        )
          return change;
        return {
          ...change,
          request: { ...change.request, attachments: storeFiles(change.request.attachments) },
        };
      }
    }
    if ((change.type === "create" || change.type === "update") && change.attachments) {
      if (change.fields.kind !== "todo") throw new TaskFileError("Expected a task.");
      const old = change.type === "update" ? entries.find((e) => e.id === change.id) : undefined;
      return { ...change, attachments: storeFiles(change.attachments, old?.task?.attachments) };
    }
    return change;
  };
  return { change: normalize(), copies };
}

export function planTaskCopies(
  store: TaskFileStore,
  task: KnowledgeTodoTask,
  ids: readonly string[],
) {
  const attachmentsDir = store.uploads;
  if (!attachmentsDir) throw new TaskFileError("Attachment uploads are unavailable.");
  const selected = ids.map((id) => {
    const file = task.attachments?.find((item) => item.id === id);
    if (!file)
      throw new TaskFileError("Attachment not found on this task. Refresh before sending.");
    return file;
  });
  if (!validFiles(selected)) throw new TaskFileError("Invalid attachment selection.");
  const copies: FileCopy[] = [];
  const pending = selected.map((file) => {
    const ext = file.type === "file" ? attachmentFileExtension(file.name) : undefined;
    const attachment = { ...file, id: createPendingAttachmentId(ext) };
    const destination = resolveAttachmentPath({ attachmentsDir, attachment });
    if (!destination) throw new TaskFileError("Invalid task attachment.");
    copies.push({ source: originalTaskFile(store, file.id), destination, size: file.sizeBytes });
    return attachment;
  });
  return { copies, pending };
}
