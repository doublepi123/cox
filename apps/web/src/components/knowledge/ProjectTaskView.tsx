import { useState, type ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { DeletionNotice, scheduleDeletion, usePendingDeletion } from "./knowledgeDeletion";
import { ProjectKnowledgeSheet } from "./KnowledgeLauncher";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { KnowledgeTodos } from "./KnowledgeTodos";
import type { useProjectKnowledge } from "./useProjectKnowledge";

type Props = ReturnType<typeof useProjectKnowledge> &
  Pick<
    KnowledgeSectionProps,
    "environmentId" | "projectId" | "threadId" | "draftId" | "query" | "onClose" | "teamId"
  > & {
    tools: ReactNode;
    compose?: boolean | undefined;
    composeTeam?: string | undefined;
    onComposed?: (() => void) | undefined;
    taskId: string | undefined;
    planId?: string | undefined;
    showPlan?: ((id: string | undefined) => void) | undefined;
    showTask: (id: string | undefined) => void;
  };

export function ProjectTaskView(props: Props) {
  const { t } = useTranslation();
  const { environmentId, projectId, data, error, refresh, mutate, saving, canWrite } = props;
  const scope = JSON.stringify([environmentId, projectId]);
  const pending = usePendingDeletion(scope);
  const [editing, setEditing] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  useHistoryBackDismiss(documentId !== null, () => setDocumentId(null));
  const visible =
    pending && data
      ? { ...data, entries: data.entries.filter((entry) => !pending.ids.has(entry.id)) }
      : data;
  if (!visible) {
    return (
      <div className="m-auto grid justify-items-center gap-3 p-4 text-sm">
        {error ? (
          <>
            <p role="alert" className="wrap-anywhere">
              {t("Could not load tasks")}: {error}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t("Retry")}
            </Button>
          </>
        ) : (
          <Spinner size="lg" />
        )}
      </div>
    );
  }
  const busy = saving || Boolean(pending);
  return (
    <>
      {error && (
        <p role="alert" className="p-3 text-sm wrap-anywhere text-destructive-foreground">
          {error}
        </p>
      )}
      {!canWrite && <p className="px-4 pt-2 text-sm text-muted-foreground">{t("Read only")}</p>}
      <KnowledgeTodos
        environmentId={environmentId}
        projectId={projectId}
        threadId={props.threadId}
        draftId={props.draftId}
        query={props.query}
        taskTools={props.tools}
        compose={props.compose}
        composeTeam={props.composeTeam}
        teamId={props.teamId}
        onComposed={props.onComposed}
        onClose={props.onClose}
        taskId={documentId ? undefined : props.taskId}
        showTask={props.showTask}
        planId={props.planId}
        showPlan={props.showPlan}
        kind="todo"
        data={visible}
        canWrite={canWrite}
        saving={busy}
        mutate={mutate}
        selectedId={editing}
        select={setEditing}
        openEntry={setDocumentId}
        remove={(entry) => {
          if (!canWrite || busy) return;
          if (editing === entry.id) setEditing(null);
          scheduleDeletion(scope, entry, visible.revision, mutate, t);
        }}
      />
      <DeletionNotice pending={pending} />
      {documentId && (
        <ProjectKnowledgeSheet
          environmentId={environmentId}
          projectId={projectId}
          initialEntryId={documentId}
          onClose={() => setDocumentId(null)}
        />
      )}
    </>
  );
}
