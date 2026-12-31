import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { knowledgeTodoBlocked } from "../knowledge/knowledgeActions.logic";
import { TaskDeliverySummary } from "../knowledge/TaskDeliverySummary";
import { taskOwner } from "../knowledge/TaskMeta";
import { TaskReviewEvidence, useTaskReviewEvidence } from "../knowledge/TaskReviewEvidence";
import { useTaskDelivery } from "../knowledge/useTaskDelivery";
import { useProjectKnowledge } from "../knowledge/useProjectKnowledge";
import { executionKeys, useTaskActivity } from "../knowledge/useTaskActivity";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { AttentionItem } from "./TaskAttentionButton";

type Review = Extract<AttentionItem, { kind: "review" }>;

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
  const { t } = useTranslation();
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
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const result = useEnvironmentQuery(
    run && canRead
      ? serverEnvironment.workflowRun({ environmentId, input: { runId: run.id } })
      : null,
  );
  const activity = useTaskActivity(environmentId, projectId, todo ? [todo] : []);
  const deliveryFor = useTaskDelivery(environmentId, projectId, data);
  const detail = result.data && result.data.run.runId === run?.id ? result.data : undefined;
  const evidence = useTaskReviewEvidence(environmentId, projectId, data, todo, detail);
  if (!data) return error ? <p role="alert">{error}</p> : <p>{t("Loading…")}</p>;
  if (!todo || !task) return <p role="status">{t("Request closed or already handled.")}</p>;

  const owner = taskOwner(data, todo);
  const statuses = executionKeys(todo).map((key) => activity.get(key) ?? null);
  const dependencies = todo.dependsOn.flatMap((dependencyId) => {
    const dependency = data.entries.find((entry) => entry.id === dependencyId);
    if (dependency?.done && dependency.planId === todo.planId) return [];
    return [
      data.taskTitles?.[dependencyId] ??
        dependency?.title ??
        t("This entry is no longer available."),
    ];
  });
  const delivery = deliveryFor(todo, statuses, dependencies, detail);
  const round = Math.max(1, task.history?.filter((item) => item.action === "submit").length ?? 0);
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
      (approve ? !evidence.available || blocked || result.isPending : !reason.trim())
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
      <TaskDeliverySummary
        delivery={delivery}
        owner={owner}
        round={round}
        dependencies={dependencies}
      />
      <TaskReviewEvidence evidence={evidence} loading={result.isPending} />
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
          {evidence.available && (
            <Button
              size="sm-touch"
              disabled={saving || blocked || result.isPending}
              onClick={() => void decide()}
            >
              {t("Accept result")}
            </Button>
          )}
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
          <p className="text-xs text-muted-foreground">
            {t("Returning keeps the previous result and never starts rework automatically.")}
          </p>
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
      {todo.body && (
        <p
          dir="auto"
          className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere select-text"
        >
          {todo.body}
        </p>
      )}
    </div>
  );
}
