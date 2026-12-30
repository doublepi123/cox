import {
  AuthOrchestrationOperateScope,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type KnowledgeEntry,
  type ScopedProjectRef,
  type TaskAttachment,
} from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import {
  TaskAttachmentList,
  TaskAttachmentPicker,
  useTaskFileDrop,
} from "./TaskAttachmentControls";
import {
  loadTaskFile,
  releaseTaskUploads,
  taskFileProblem,
  uploadTaskFiles,
  type TaskFile,
} from "./taskFileTransfer";

export function useTaskFileLoader({ environmentId, projectId }: ScopedProjectRef, taskId: string) {
  return useCallback(
    (file: TaskAttachment) => loadTaskFile({ environmentId, projectId }, taskId, file),
    [environmentId, projectId, taskId],
  );
}

export function useTaskFiles(project: ScopedProjectRef, disabled: boolean, entry?: KnowledgeEntry) {
  const { t } = useTranslation();
  const { environmentId } = project;
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const load = useTaskFileLoader(project, entry?.id ?? "");
  const [selected, setSelected] = useState<readonly TaskFile[] | null>(null);
  const [original, setOriginal] = useState<string | null>(null);
  const current = JSON.stringify(entry?.task?.attachments?.map((file) => file.id) ?? []);
  const [problem, setProblem] = useState("");
  const [fraction, setFraction] = useState<number | null>(null);
  const transfer = useRef<AbortController | null>(null);
  const items = selected ?? entry?.task?.attachments ?? [];
  const busy = disabled || fraction !== null;
  const edit = (files: readonly TaskFile[]) => {
    if (!selected) setOriginal(current);
    setProblem("");
    setSelected(files);
  };
  const add = (files: File[]) => {
    if (busy || !allowed || !files.length) return;
    if (items.length + files.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      setProblem(t("The attachment limit has been reached."));
      return;
    }
    const error = files.map(taskFileProblem).find(Boolean);
    if (error) {
      setProblem(error);
      return;
    }
    edit([...items, ...files]);
  };
  const { dropProps, dragging } = useTaskFileDrop(add, busy || !allowed);
  const clear = () => {
    setSelected(null);
    setProblem("");
  };
  useEffect(() => () => transfer.current?.abort(), []);

  async function withUploads<T>(commit: (files: readonly TaskAttachment[]) => Promise<T>) {
    if (!selected) return commit(entry?.task?.attachments ?? []);
    if (original !== current)
      throw new Error(
        t("This task changed while you were editing. Cancel to see the latest version."),
      );
    const controller = new AbortController();
    transfer.current = controller;
    const uploaded: TaskAttachment[] = [];
    setFraction(0);
    return uploadTaskFiles(
      items,
      { environmentId, signal: controller.signal, progress: setFraction },
      uploaded,
    )
      .then((files) => {
        transfer.current = null;
        setFraction(null);
        return commit(files);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) throw new Error(t("Upload cancelled"), { cause: error });
        throw error;
      })
      .finally(() => {
        if (transfer.current === controller) {
          transfer.current = null;
          setFraction(null);
        }
        releaseTaskUploads(environmentId, uploaded);
      });
  }

  return {
    items,
    changed: selected !== null,
    clear,
    withUploads,
    dropProps,
    dragging,
    picker: allowed && <TaskAttachmentPicker add={add} disabled={busy} />,
    list: (
      <>
        <TaskAttachmentList
          items={items}
          disabled={busy}
          load={load}
          remove={(item) => edit(items.filter((i) => i !== item))}
        />
        {problem && (
          <p role="alert" className="text-xs wrap-anywhere text-destructive-foreground">
            {problem}
          </p>
        )}
        {fraction !== null && (
          <div className="flex min-w-0 items-center gap-2">
            <progress
              className="h-1.5 min-w-0 flex-1 accent-primary"
              aria-label={t("Sending attachment")}
              value={fraction}
              max={1}
            />
            <Button size="sm-touch" variant="ghost" onClick={() => transfer.current?.abort()}>
              {t("Cancel")}
            </Button>
          </div>
        )}
      </>
    ),
  };
}

export function TaskFilesSection({
  section,
  todo,
  disabled,
}: {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = pending || disabled;
  const files = useTaskFiles(section, busy, todo);
  const load = useTaskFileLoader(section, todo.id);
  const save = async () => {
    if (busy || !files.changed) return;
    setPending(true);
    setError("");
    try {
      await files.withUploads((attachments) =>
        section.mutate(
          {
            type: "update",
            id: todo.id,
            fields: { kind: "todo", title: todo.title },
            attachments,
          },
          section.data.revision,
        ),
      );
      files.clear();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not update task."));
    }
    setPending(false);
  };
  if (!section.canWrite && !files.items.length) return null;
  return (
    <section
      {...files.dropProps}
      className={cn(
        "grid min-w-0 gap-2 border-t pt-3",
        files.dragging && "rounded-md ring-2 ring-primary",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="font-medium">{t("Attachments")}</h3>
        {section.canWrite && files.picker}
        {files.changed && (
          <div className="ms-auto flex gap-1">
            <Button size="sm-touch" variant="ghost" disabled={busy} onClick={files.clear}>
              {t("Cancel")}
            </Button>
            <Button size="sm-touch" disabled={busy} onClick={() => void save()}>
              {t("Save")}
            </Button>
          </div>
        )}
      </div>
      {section.canWrite ? files.list : <TaskAttachmentList items={files.items} load={load} />}
      {error && files.changed && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive-foreground">
          {error}
        </p>
      )}
      {files.items.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("Saved attachments are included when agents work on this task.")}
        </p>
      )}
    </section>
  );
}
