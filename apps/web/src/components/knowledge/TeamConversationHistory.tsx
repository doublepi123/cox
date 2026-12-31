import { Link } from "@tanstack/react-router";
import {
  hasTeamHandoff,
  workflowRunOutcome,
  workflowOutcomeLabel,
} from "@t3tools/client-runtime/workflows";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type ProjectId,
} from "@t3tools/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { taskRunText } from "./TaskTeamRuns";
import {
  conversationRows,
  deliveryStatus,
  openDelivery,
  statusEntries,
  statusQuestion,
} from "./teamConversation";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  teamId: string;
  data: KnowledgeSnapshot;
  onTask: (id: string) => void;
  onFollow: (task: KnowledgeEntry) => void;
  onQuote: (text: string) => void;
  disabled: boolean;
};

const runStatus = {
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  completed: "Completed",
  stopped: "Failed",
  skipped: "Skipped",
  cancelled: "Cancelled",
} as const;
const action =
  "min-h-10 text-xs text-muted-foreground hover:text-foreground hover:underline sm:min-h-7";

function Run({
  environmentId,
  projectId,
  runId,
  taskId,
  onQuote,
  disabled,
  compact,
}: Pick<Props, "environmentId" | "projectId" | "onQuote" | "disabled"> & {
  runId: string;
  taskId: string;
  compact: boolean;
}) {
  const { language, t } = useTranslation();
  const zh = language === "zh";
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const { data, error, refresh, isPending } = useEnvironmentQuery(
    read ? serverEnvironment.workflowRun({ environmentId, input: { runId } }) : null,
  );
  const ended = Boolean(data?.run.endedAt);
  useEffect(() => {
    if (!read || ended || isPending) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [read, ended, isPending, refresh]);
  if (!read) return null;
  const report = (
    taskRunText(data ?? undefined, { projectId, taskId }, zh) ||
    data?.run.detail ||
    ""
  )
    .replaceAll(/COX_TEAM_RESULT:[^\n]*/gu, "")
    .trim();
  return (
    <div className="min-w-0 text-xs">
      <Link
        className="inline-flex min-h-9 items-center text-primary hover:underline sm:min-h-6"
        to="/workflows"
        search={{ env: environmentId, run: runId }}
      >
        {zh ? "运行" : "Run"} ·{" "}
        {data
          ? t(hasTeamHandoff(data.run) ? "Awaiting review" : runStatus[data.run.status])
          : error
            ? t("Unavailable")
            : t("Loading...")}{" "}
        ↗
      </Link>
      {data?.children?.map((child) => {
        const outcome = workflowRunOutcome(child);
        return (
          <Link
            key={child.runId}
            className="ms-2 inline-flex min-h-9 items-center text-primary hover:underline"
            to="/workflows"
            search={{ env: environmentId, run: child.runId }}
          >
            {child.workflow} ·{" "}
            {t(outcome ? workflowOutcomeLabel(outcome.kind) : runStatus[child.status])} ↗
          </Link>
        );
      })}
      {!compact && report && (
        <div className="border-s-2 ps-3">
          <p className="max-h-36 overflow-auto text-sm whitespace-pre-wrap wrap-anywhere select-text">
            {report}
          </p>
          <button
            type="button"
            className={action}
            disabled={disabled}
            onClick={() => onQuote(report)}
          >
            {zh ? "引用报告" : "Quote report"}
          </button>
        </div>
      )}
    </div>
  );
}

function TaskLine({ task, compact, ...props }: Props & { task: KnowledgeEntry; compact: boolean }) {
  const zh = useTranslation().language === "zh";
  const { data, onTask, onFollow, teamId, disabled } = props;
  const runs = task.task?.runs ?? [];
  const latest = runs.at(-1);
  const [older, setOlder] = useState(false);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3">
        <button
          type="button"
          className="min-h-10 min-w-0 text-start font-medium wrap-anywhere hover:underline sm:min-h-7"
          onClick={() => onTask(task.id)}
        >
          {task.title} ↗
        </button>
        <span className="text-xs text-muted-foreground">
          {deliveryStatus(task, data.entries, zh)}
        </span>
        {!compact && task.task?.ownerTeamId === teamId && openDelivery(task, data.entries) && (
          <button
            type="button"
            disabled={disabled}
            className={action}
            onClick={() => onFollow(task)}
          >
            {latest ? (zh ? "继续这项任务" : "Follow up") : zh ? "准备启动" : "Prepare run"}
          </button>
        )}
      </div>
      {!compact && task.body && task.body !== task.title && (
        <p className="max-h-28 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
          {task.body}
        </p>
      )}
      {!compact && runs.length > 1 && (
        <details onToggle={(event) => setOlder(event.currentTarget.open)}>
          <summary className="cursor-pointer py-2 text-xs text-muted-foreground">
            {zh ? "历史运行" : "Previous runs"} · {runs.length - 1}
          </summary>
          {older &&
            runs
              .slice(0, -1)
              .map((run) => (
                <Run key={run.id} {...props} taskId={task.id} runId={run.id} compact={false} />
              ))}
        </details>
      )}
      {latest && (
        <Run key={latest.id} {...props} taskId={task.id} runId={latest.id} compact={compact} />
      )}
    </div>
  );
}

export function TeamConversationHistory(props: Props) {
  const { teamId, data, onQuote, disabled } = props;
  const zh = useTranslation().language === "zh";
  const { tasks, rows } = conversationRows(data, teamId);
  const [limit, setLimit] = useState(24);
  const container = useRef<HTMLDivElement>(null);
  const last = rows.at(-1)?.key;
  useLayoutEffect(() => {
    if (last && container.current) container.current.scrollTop = container.current.scrollHeight;
  }, [last]);
  return (
    <div ref={container} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1">
      {!rows.length && (
        <p className="py-6 text-sm text-muted-foreground">
          {zh
            ? "在这里交代工作、咨询或查进度。对话仅保存在当前项目的这个团队中。"
            : "Request work, ask for advice or check progress. History stays with this team in this project."}
        </p>
      )}
      {limit < rows.length && (
        <Button variant="ghost" size="sm-touch" onClick={() => setLimit(limit + 24)}>
          {zh ? "更早的记录" : "Earlier messages"}
        </Button>
      )}
      {rows.slice(-limit).map(({ key, at, entry, message }) => {
        const text = entry
          ? entry.body && entry.body !== entry.title
            ? `${entry.title}\n${entry.body}`
            : entry.title
          : message.text;
        const status =
          message?.kind === "note" && statusQuestion(message.text)
            ? statusEntries(tasks, message)
            : null;
        const target = tasks.find((task) => task.id === message?.taskId);
        const runId =
          message?.runId ?? target?.task.runs?.find((run) => run.dispatchKey === message?.id)?.id;
        return (
          <article
            key={key}
            className="min-w-0 border-b border-border/60 py-2 text-sm wrap-anywhere"
          >
            <header className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              <span>
                {entry || message?.kind === "task"
                  ? zh
                    ? "任务"
                    : "Task"
                  : message?.kind === "consult"
                    ? zh
                      ? "咨询"
                      : "Consultation"
                    : status
                      ? zh
                        ? "进度"
                        : "Progress"
                      : zh
                        ? "留言"
                        : "Note"}
              </span>
              <time dateTime={at}>
                {new Date(at).toLocaleString(zh ? "zh-CN" : "en", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </time>
              <button
                className={`${action} ms-auto`}
                type="button"
                disabled={disabled}
                onClick={() => onQuote(text)}
              >
                {zh ? "引用" : "Quote"}
              </button>
            </header>
            {entry ? (
              <TaskLine {...props} task={entry} compact={false} />
            ) : (
              <p className="max-h-36 overflow-auto whitespace-pre-wrap select-text">
                {message.text}
              </p>
            )}
            {target && (
              <button type="button" className={action} onClick={() => props.onTask(target.id)}>
                {target.title} ↗
              </button>
            )}
            {message && runId && (
              <Run {...props} runId={runId} taskId={message.taskId ?? message.id} compact={false} />
            )}
            {status && (
              <div className="mt-2 max-h-60 overflow-auto border-s-2 ps-3">
                <p className="text-xs text-muted-foreground">
                  {zh
                    ? `实时状态 · 匹配 ${status.length} 项任务`
                    : `Live status · ${status.length} matching tasks`}
                </p>
                {status.map((task) => (
                  <TaskLine key={task.id} {...props} task={task} compact />
                ))}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
