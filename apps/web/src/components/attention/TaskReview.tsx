import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type TaskExecution,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { knowledgeTodoBlocked } from "../knowledge/knowledgeActions.logic";
import { useTaskReply } from "../knowledge/TaskActivity";
import { taskOwner } from "../knowledge/TaskMeta";
import { taskRunText } from "../knowledge/TaskTeamRuns";
import { useProjectKnowledge } from "../knowledge/useProjectKnowledge";
import { executionKeys, useTaskActivity } from "../knowledge/useTaskActivity";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { AttentionItem } from "./TaskAttentionButton";

type Review = Extract<AttentionItem, { kind: "review" }>;

function Evidence({ text }: { text: string }) {
  return (
    <p dir="auto" className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
      {text}
    </p>
  );
}

function Reply(props: { environmentId: EnvironmentId; projectId: ProjectId; turn: TaskExecution }) {
  const { answer } = useTaskReply(props, props.turn);
  const { t } = useTranslation();
  return answer && !answer.streaming ? (
    <Evidence text={answer.text} />
  ) : (
    <p className="text-muted-foreground">{t("Open the task to review the full result.")}</p>
  );
}

export default function TaskReview({
  environmentId,
  review,
  onResolved,
}: {
  environmentId: EnvironmentId;
  review: Review;
  onResolved: () => void;
}) {
  const { projectId, id } = review;
  const { language, t } = useTranslation();
  const { data, error, canWrite, saving, refresh, mutate } = useProjectKnowledge(
    environmentId,
    projectId,
    true,
  );
  const [reason, setReason] = useState<string | null>(null);
  const locked = useRef(false);
  const [failure, setFailure] = useState("");
  const todo = data?.entries.find(
    (item) =>
      item.kind === "todo" &&
      item.id === id &&
      !item.done &&
      !item.task?.archivedAt &&
      item.task?.acceptance === "user" &&
      item.task.submittedAt === review.at,
  );
  const task = todo?.task;
  const run = task?.runs?.at(-1);
  const turn = task?.executions?.at(-1);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const result = useEnvironmentQuery(
    run && canRead
      ? serverEnvironment.workflowRun({ environmentId, input: { runId: run.id } })
      : null,
  );
  const activity = useTaskActivity(environmentId, projectId, todo ? [todo] : []);
  if (!data) return error ? <p role="alert">{error}</p> : <p>{t("Loading…")}</p>;
  if (!todo || !task) return <p role="status">{t("Request closed or already handled.")}</p>;

  const owner = taskOwner(data, todo);
  const note = task.notes?.at(-1);
  const documents = data.entries.filter((doc) => task.documentIds?.includes(doc.id));
  const report =
    result.data && result.data.run.runId === run?.id
      ? taskRunText(result.data, { projectId, taskId: id }, language === "zh")
      : "";
  const active = executionKeys(todo).some((key) => {
    const state = activity.get(key);
    return state && state.runtime?.status !== "failed";
  });
  const blocked = active || knowledgeTodoBlocked(todo, data.entries);
  const decide = async () => {
    const approve = reason === null;
    if (
      locked.current ||
      !canWrite ||
      saving ||
      error ||
      failure ||
      (approve ? blocked || result.isPending : !reason.trim())
    )
      return;
    locked.current = true;
    await mutate(
      approve
        ? { type: "task", id, action: "approve" }
        : { type: "task", id, action: "reject", reason: reason.trim() },
      data.revision,
    )
      .then(onResolved)
      .catch((cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : t("Could not update task."));
      })
      .finally(() => {
        locked.current = false;
      });
  };
  return (
    <div className="grid min-w-0 gap-3">
      {owner && <p className="wrap-anywhere text-muted-foreground">@{owner}</p>}
      {todo.body && <Evidence text={todo.body} />}
      <section className="grid min-w-0 gap-2 border-y py-3">
        <h4 className="text-xs font-medium text-muted-foreground">{t("Delivery evidence")}</h4>
        {run &&
          (report ? (
            <Evidence text={report} />
          ) : (
            <p className="text-muted-foreground">
              {result.isPending ? t("Loading…") : t("Open the task to review the full result.")}
            </p>
          ))}
        {turn && canRead && (
          <Reply environmentId={environmentId} projectId={projectId} turn={turn} />
        )}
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
        {!run && !(turn && canRead) && !note && !documents.length && (
          <p className="text-muted-foreground">{t("No delivery evidence attached.")}</p>
        )}
      </section>
      {blocked && (
        <p role="status">
          {active
            ? t("Wait for active work before accepting.")
            : t("Only unfinished tasks with completed dependencies can be started.")}
        </p>
      )}
      {error || failure ? (
        <div className="grid gap-2">
          <p role="alert" className="wrap-anywhere text-destructive-foreground">
            {failure || error}
          </p>
          <Button
            variant="outline"
            size="sm-touch"
            onClick={() => {
              setFailure("");
              refresh();
            }}
          >
            {t("Refresh")}
          </Button>
        </div>
      ) : !canWrite ? (
        <p className="text-muted-foreground">{t("Project knowledge is read-only")}</p>
      ) : reason === null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm-touch"
            disabled={saving || blocked || result.isPending}
            onClick={() => void decide()}
          >
            {t("Accept result")}
          </Button>
          <Button size="sm-touch" variant="outline" disabled={saving} onClick={() => setReason("")}>
            {t("Return for changes")}
          </Button>
        </div>
      ) : (
        <>
          <Textarea
            aria-label={t("Reason for returning")}
            placeholder={t("Reason for returning")}
            value={reason}
            rows={3}
            maxLength={4000}
            disabled={saving}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm-touch"
              disabled={saving || !reason.trim()}
              onClick={() => void decide()}
            >
              {t("Return without sending")}
            </Button>
            <Button
              size="sm-touch"
              variant="outline"
              disabled={saving}
              onClick={() => setReason(null)}
            >
              {t("Cancel")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
