import { Link } from "@tanstack/react-router";
import type { KnowledgeEntry } from "@t3tools/contracts";
import { UsersRoundIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { taskOwner } from "../knowledge/TaskMeta";
import { knowledgeTodoBlocked } from "../knowledge/knowledgeActions.logic";
import { useTaskDelivery } from "../knowledge/useTaskDelivery";
import { useProjectKnowledge } from "../knowledge/useProjectKnowledge";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { runStatusBadge, WorkflowChatReport } from "../workflows/WorkflowChatRuns";
import type { TeamTimelineState } from "./TeamChat";

export default function TeamTimelineCards({
  environmentId,
  projectId,
  threadId,
  runs,
}: TeamTimelineState) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const { data } = useProjectKnowledge(environmentId, projectId, true);
  const delivery = useTaskDelivery(environmentId, projectId, data);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const byId = new Map(live.data?.runs.map((run) => [run.runId, run]));
  const linked = new Map<string, KnowledgeEntry>();
  for (const entry of data?.entries ?? []) {
    if (entry.kind !== "todo") continue;
    for (const ref of entry.task?.runs ?? []) linked.set(ref.id, entry);
  }
  const shown = new Set<string>();
  return (
    <div className="chat-content-lane space-y-2 py-2" data-team-timeline="">
      {runs
        .map((original) => {
          const run = byId.get(original.runId) ?? original;
          const task = linked.get(run.runId);
          if (task && shown.has(task.id)) return null;
          if (task) shown.add(task.id);
          const owner = data && task ? taskOwner(data, task) : null;
          const source = task?.source?.threadId === threadId ? task.source.messageId : undefined;
          const badge = runStatusBadge(run, t);
          const state =
            data && task
              ? delivery(task, [], knowledgeTodoBlocked(task, data.entries) ? [task.id] : [], {
                  run,
                })
              : null;
          const excerpt =
            source && task?.body.split(`\n\n${t("Selected history (reference only)")}\n`, 2)[1];
          return (
            <article
              key={task?.id ?? run.runId}
              data-source-message-id={source}
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-card px-3 py-2 text-xs"
            >
              <UsersRoundIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-32 flex-1">
                <p dir="auto" className="truncate font-medium">
                  {(task && data?.taskTitles?.[task.id]) || task?.title || run.title || t("Team")}
                </p>
                {excerpt && (
                  <blockquote
                    dir="auto"
                    className="truncate border-s-2 ps-1.5 text-muted-foreground"
                  >
                    {excerpt.slice(0, 120)}
                  </blockquote>
                )}
                <div className="mt-1 flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <Badge
                    size="sm"
                    variant={task ? (task.done ? "success" : "secondary") : badge.variant}
                  >
                    {state?.label ?? badge.label}
                  </Badge>
                  <span className="truncate">{owner || t("Team")}</span>
                </div>
                {state?.next && (
                  <p className="mt-1 wrap-anywhere text-muted-foreground">{state.next}</p>
                )}
              </div>
              {task ? (
                <Button
                  size="xs"
                  variant="outline"
                  render={
                    <Link
                      to="/tasks"
                      search={{
                        env: environmentId,
                        project: projectId,
                        space: task.task?.ownerTeamId,
                        task: task.id,
                      }}
                    />
                  }
                >
                  {zh ? "查看任务" : "Open task"}
                </Button>
              ) : run.endedAt ? (
                <WorkflowChatReport
                  compactTeam
                  run={run}
                  environmentId={environmentId}
                  currentThreadId={threadId}
                  canRead
                />
              ) : (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  render={<Link to="/workflows" search={{ env: environmentId, run: run.runId }} />}
                >
                  {zh ? "查看进度" : "View progress"}
                </Button>
              )}
            </article>
          );
        })
        .reverse()}
    </div>
  );
}
