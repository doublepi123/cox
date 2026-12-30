import {
  getProviderAttachmentLimitError,
  type KnowledgeEntry,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { translateCurrent as t } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { loadTaskFile, releaseTaskUploads, taskExecutionFiles } from "./taskFileTransfer";

const draftFilePrefix = (id: string) => `task-${id}-`;

export async function prepareTaskDraftFiles(project: ScopedProjectRef, entry: KnowledgeEntry) {
  const originals = entry.task?.attachments ?? [];
  const images = await Promise.all(
    originals.flatMap((item) =>
      item.type === "image"
        ? [
            loadTaskFile(project, entry.id, item).then((blob) => ({
              ...item,
              file: new File([blob], item.name, { type: item.mimeType }),
            })),
          ]
        : [],
    ),
  );
  const documents = originals.filter((item) => item.type === "file");
  const files = await taskExecutionFiles(project, entry, documents);
  const claimed = new Set<string>();
  return {
    attach(target: ComposerThreadTarget, preparePrompt: () => void) {
      const store = useComposerDraftStore.getState();
      const draft = store.getComposerDraft(target);
      const existing = [...(draft?.images ?? []), ...(draft?.files ?? [])];
      const missing = (id: string) =>
        !existing.some((item) => item.id.startsWith(draftFilePrefix(id)));
      const fresh = images.filter((item) => missing(item.id));
      const additions: ComposerFileAttachment[] = files.flatMap((item, index) => {
        const source = documents[index];
        if (!source || item.type !== "file") throw new Error(t("The attachment is unavailable."));
        if (!missing(source.id)) return [];
        return [
          {
            ...item,
            id: draftFilePrefix(source.id) + randomUUID(),
            file: null,
            uploadEnvironmentId: project.environmentId,
            uploadedAttachmentId: item.id,
          },
        ];
      });
      const issue = getProviderAttachmentLimitError([...existing, ...fresh, ...additions]);
      if (issue) throw new Error(issue);
      preparePrompt();
      const thumbnails: ComposerImageAttachment[] = fresh.map((item) => ({
        ...item,
        id: draftFilePrefix(item.id) + randomUUID(),
        previewUrl: URL.createObjectURL(item.file),
      }));
      store.addImages(target, thumbnails, { allowDuplicates: true });
      const { committedIds } = store.addFiles(target, additions, {
        appendReference: true,
        allowDuplicates: true,
      });
      for (const item of additions) {
        if (item.uploadedAttachmentId && committedIds.includes(item.id))
          claimed.add(item.uploadedAttachmentId);
      }
    },
    release() {
      releaseTaskUploads(
        project.environmentId,
        files.filter((file) => !claimed.has(file.id)),
      );
    },
  };
}
