import type {
  EnvironmentId,
  KnowledgeEntry,
  KnowledgeSnapshot,
  ProjectId,
  WorkflowRunDetail,
} from "@t3tools/contracts";
import { useTranslation } from "~/i18n";
import { useTaskReply } from "./TaskActivity";
import { taskRunText } from "./TaskTeamRuns";

export function useTaskReviewEvidence(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  data: KnowledgeSnapshot | null | undefined,
  todo: KnowledgeEntry | undefined,
  detail: WorkflowRunDetail | undefined,
) {
  const { language } = useTranslation();
  const task = todo?.task;
  const turn = task?.executions?.at(-1);
  const { answer } = useTaskReply({ environmentId, projectId }, turn);
  const reply = answer && !answer.streaming ? answer.text : "";
  const run = task?.runs?.at(-1);
  const report =
    todo && detail && detail.run.runId === run?.id
      ? taskRunText(detail, { projectId, taskId: todo.id }, language === "zh")
      : "";
  const note = task?.notes?.at(-1);
  const documents = data?.entries.filter((doc) => task?.documentIds?.includes(doc.id)) ?? [];
  const available = Boolean(report.trim() || reply.trim() || note || documents.length);
  return { report, reply, note, documents, available, linked: Boolean(run || turn) };
}

function Evidence({ text }: { text: string }) {
  return (
    <p dir="auto" className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
      {text}
    </p>
  );
}

export function TaskReviewEvidence({
  evidence,
  loading = false,
}: {
  evidence: ReturnType<typeof useTaskReviewEvidence>;
  loading?: boolean;
}) {
  const { t } = useTranslation();
  const { report, reply, note, documents, available, linked } = evidence;
  return (
    <section
      aria-label={t("Delivery evidence")}
      className="grid min-w-0 basis-full gap-2 border-y py-3 text-sm"
    >
      <h4 className="text-xs font-medium text-muted-foreground">{t("Delivery evidence")}</h4>
      {report && <Evidence text={report} />}
      {reply && reply !== report && <Evidence text={reply} />}
      {note && <Evidence text={note.text} />}
      {note?.attachments?.length ? (
        <p className="wrap-anywhere text-muted-foreground">
          {t("Attachments")}: {note.attachments.map((file) => file.name).join(", ")}
        </p>
      ) : null}
      {documents.map((doc) => (
        <details key={doc.id}>
          <summary className="cursor-pointer py-1 wrap-anywhere">{doc.title}</summary>
          <Evidence text={doc.body} />
        </details>
      ))}
      {!available && (
        <p className="text-muted-foreground">
          {loading && linked
            ? t("Loading…")
            : linked
              ? t("Open the task to review the full result.")
              : t("No delivery evidence attached.")}
        </p>
      )}
    </section>
  );
}
