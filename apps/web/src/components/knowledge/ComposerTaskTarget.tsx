import type { KnowledgeExecution, ComposerThreadTarget } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useTranslation } from "~/i18n";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import { useProjectKnowledge } from "./useProjectKnowledge";

export function ComposerTaskTarget({
  execution: stored,
  scope,
  target,
}: {
  scope: Pick<KnowledgeExecution, "environmentId" | "projectId" | "threadId">;
  execution: KnowledgeExecution | undefined;
  target: ComposerThreadTarget;
}) {
  const { t } = useTranslation();
  const execution =
    stored?.environmentId === scope.environmentId &&
    stored.projectId === scope.projectId &&
    stored.threadId === scope.threadId
      ? stored
      : undefined;
  const { data, canWrite } = useProjectKnowledge(scope.environmentId, scope.projectId);
  const choices =
    data?.entries.filter(
      (entry) =>
        entry.kind === "todo" &&
        !entry.done &&
        !entry.task?.archivedAt &&
        !knowledgeTodoBlocked(entry, data.entries),
    ) ?? [];
  if (!execution?.taskId && (!canWrite || !choices.length)) return null;
  return (
    <label className="flex min-w-0 items-center gap-2 px-2 text-xs text-muted-foreground">
      <span className="shrink-0">{t("Charge this turn to")}</span>
      <select
        className="min-h-7 min-w-0 max-w-full truncate rounded-md bg-background px-1 text-foreground max-sm:min-h-11"
        value={execution?.taskId ?? ""}
        onChange={(event) => {
          const store = useComposerDraftStore.getState();
          const draft = store.getComposerDraft(target);
          if (!draft || draft.knowledgeExecution !== stored) return;
          const taskId = event.currentTarget.value;
          store.setPrompt(target, draft.prompt, {
            ...scope,
            entries: (execution?.entries ?? []).filter(
              (item) => item.kind !== "todo" || item.id === taskId,
            ),
            ...(taskId ? { taskId } : {}),
          });
        }}
      >
        <option value="">{t("Do not assign this turn")}</option>
        {execution?.taskId && !choices.some((entry) => entry.id === execution.taskId) && (
          <option value={execution.taskId} disabled>
            {data ? t("Task unavailable") : t("Loading...")}
          </option>
        )}
        {choices.map((entry) => (
          <option key={entry.id} value={entry.id} disabled={!canWrite}>
            {entry.title}
          </option>
        ))}
      </select>
    </label>
  );
}
