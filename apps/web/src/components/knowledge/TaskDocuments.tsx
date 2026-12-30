import type { KnowledgeEntry } from "@t3tools/contracts";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

export function TaskDocuments({
  task,
  section,
  disabled,
  save,
}: {
  task: KnowledgeEntry;
  section: KnowledgeSectionProps;
  disabled: boolean;
  save: (documentId: string, linked: boolean) => void;
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState("");
  const documents = section.data.entries.filter(
    (e) => !e.personal && (e.kind === "note" || e.kind === "decision"),
  );
  const ids = new Set(task.task?.documentIds);
  const byId = new Map(documents.map((doc) => [doc.id, doc]));
  const available = documents.filter((doc) => !ids.has(doc.id));
  const selected = available.find((doc) => doc.id === choice);
  if (!ids.size && (!available.length || !section.canWrite)) return null;
  return (
    <section className="grid min-w-0 gap-2 border-t pt-3">
      <h3 className="font-medium">{t("Linked documents")}</h3>
      {Array.from(ids, (id) => {
        const doc = byId.get(id);
        return (
          <div className="flex min-w-0 items-center gap-2" key={id}>
            {doc ? (
              <>
                <span className="text-xs text-muted-foreground">
                  {doc.kind === "note" ? t("Note") : t("Decision")}
                </span>
                <button
                  type="button"
                  className="min-h-9 min-w-0 flex-1 cursor-pointer text-start wrap-anywhere hover:underline max-sm:min-h-11"
                  onClick={() => section.openEntry(id)}
                >
                  {doc.title}
                </button>
              </>
            ) : (
              <span className="flex-1 text-muted-foreground">
                {t("This entry is no longer available.")}
              </span>
            )}
            {section.canWrite && (
              <Button
                variant="ghost-muted"
                size="sm-touch"
                disabled={disabled}
                aria-label={doc ? t("Unlink {title}", { title: doc.title }) : t("Unlink")}
                onClick={() => save(id, false)}
              >
                {t("Unlink")}
              </Button>
            )}
          </div>
        );
      })}
      {section.canWrite && available.length > 0 && (
        <div className="flex min-w-0 items-center gap-2">
          <select
            className="min-h-9 min-w-0 flex-1 truncate rounded-md border bg-background px-2 max-sm:min-h-11"
            aria-label={t("Link document")}
            disabled={disabled}
            value={selected?.id ?? ""}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value="">{t("Link document")}</option>
            {available.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.kind === "note" ? t("Note") : t("Decision")} · {doc.title}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm-touch"
            disabled={!selected || disabled}
            onClick={() => selected && save(selected.id, true)}
          >
            {t("Link selected")}
          </Button>
        </div>
      )}
    </section>
  );
}
