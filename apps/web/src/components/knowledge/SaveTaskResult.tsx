import type { KnowledgeEntry, KnowledgeSource } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { KnowledgeNoteDialog } from "./SaveKnowledgeButton";

type Props = {
  section: KnowledgeSectionProps;
  task: KnowledgeEntry;
  text: string;
  source?: KnowledgeSource;
};

export function SaveTaskResult(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!props.section.canWrite || !props.text.trim()) return null;
  return (
    <>
      <Button
        size="sm-touch"
        variant="ghost"
        disabled={props.section.saving}
        onClick={() => setOpen(true)}
      >
        {t("Save result")}
      </Button>
      {open && <ResultEditor {...props} close={() => setOpen(false)} />}
    </>
  );
}

function ResultEditor({ section, task, text, source, close }: Props & { close: () => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<"note" | "decision">("note");
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(text);
  const [failure, setFailure] = useState<string | null>(null);
  const lock = useRef(false);
  const { data, canWrite, saving, mutate } = section;
  async function submit() {
    if (lock.current || saving || !canWrite || !body.trim() || !title.trim()) return;
    lock.current = true;
    setFailure(null);
    try {
      const next = await mutate(
        {
          type: "task",
          id: task.id,
          action: "saveResult",
          kind,
          title: title.trim(),
          body,
          ...(source ? { source } : {}),
        },
        data.revision,
      );
      const prior = new Set(data.entries.map((item) => item.id));
      const created = next.entries.find((item) => item.kind === kind && !prior.has(item.id));
      close();
      if (created) section.openEntry(created.id);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t("Could not save to project"));
      lock.current = false;
    }
  }
  return (
    <KnowledgeNoteDialog
      heading={t("Save result")}
      description={
        kind === "note" && data.repositoryEnabled
          ? t("This note will be shared in the repository. The task link stays local.")
          : t("This document will link back to the task.")
      }
      beforeFields={
        <label className="grid gap-1.5 text-xs font-medium">
          {t("Save as")}
          <select
            className="min-h-9 rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
            value={kind}
            disabled={saving}
            onChange={(e) => setKind(e.target.value === "decision" ? "decision" : "note")}
          >
            <option value="note">{t("Note")}</option>
            <option value="decision">{t("Decision")}</option>
          </select>
        </label>
      }
      title={title}
      body={body}
      onTitleChange={setTitle}
      onBodyChange={setBody}
      data={data}
      canWrite={canWrite}
      saving={saving}
      error={null}
      failure={failure}
      onSubmit={() => void submit()}
      onCancel={close}
    />
  );
}
