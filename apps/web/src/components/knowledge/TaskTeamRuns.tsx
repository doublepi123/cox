import { useAtomValue } from "@effect/atom-react";
import {
  hasTeamHandoff,
  workflowOutcomeLabel,
  workflowRunOutcome,
} from "@t3tools/client-runtime/workflows";
import {
  TASK_TEAM_WORKFLOW,
  ThreadId,
  type EnvironmentId,
  type KnowledgeEntry,
  type ScopedThreadRef,
  type TaskExecution,
  type WorkflowQuestion,
  type WorkflowStep,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import type { ThreadUsageAmount } from "@t3tools/client-runtime/state/thread-usage";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { PaperclipIcon } from "lucide-react";
import { useThreadShell } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useTranslation } from "~/i18n";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { SaveTaskResult } from "./SaveTaskResult";
import { Button } from "../ui/button";
import { hasThreadUsageAmount, ThreadUsageAmountView } from "../chat/ThreadUsageAmount";
import {
  deliveryStepStatus,
  taskDeliveryProgress,
  taskDeliveryStepName,
  taskQuestionText,
} from "./taskDelivery.logic";
import type { TaskActivityStatus } from "./useTaskActivity";

const statusLabels = {
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  completed: "Completed",
  stopped: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
  failed: "Failed",
  blocked: "Blocked",
  changes: "Returned for changes",
  approval: "Waiting",
} as const;

const executionStatusLabels = {
  preparing: "Preparing",
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  waiting: "Waiting",
  failed: "Failed",
  completed: "Completed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  rolled_back: "Interrupted",
  idle: "Unknown",
} as const;

const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      projectId: Schema.String,
      taskId: Schema.String,
      recipe: Schema.Literals(["quick", "ui", "standard", "complex", "council", "team"]),
      accepted: Schema.NullOr(Schema.Boolean),
      evidence: Schema.String,
      lesson: Schema.String,
    }),
  ),
);

const marker = "COX_TEAM_RESULT:";
const withoutMarker = (text: string) => text.replaceAll(/COX_TEAM_RESULT:[^\n]*/gu, "").trimEnd();

export function taskRunText(
  detail: WorkflowRunDetail | undefined,
  target: { readonly projectId: string; readonly taskId: string },
  zh: boolean,
) {
  const output = detail?.run.result;
  if (output == null) return "";
  if (typeof output !== "string") return JSON.stringify(output, null, 2);
  if (!output.includes(marker)) return output;
  const summary = withoutMarker(output);
  const last = output.trimEnd().split("\n").at(-1);
  if (
    detail?.run.workflow !== TASK_TEAM_WORKFLOW ||
    detail.run.status !== "completed" ||
    !last?.startsWith(marker)
  )
    return summary;
  const result = Option.getOrUndefined(decodeResult(last.slice(marker.length)));
  if (!result || result.projectId !== target.projectId || result.taskId !== target.taskId)
    return summary;
  const status =
    result.accepted === null
      ? zh
        ? "未验证"
        : "Not verified"
      : result.accepted
        ? zh
          ? "已通过"
          : "Passed"
        : zh
          ? "未通过"
          : "Failed";
  return [
    summary,
    `${zh ? "团队验收" : "Team acceptance"}: ${status}`,
    result.evidence && `${zh ? "验证证据" : "Evidence"}: ${withoutMarker(result.evidence)}`,
    result.lesson && `${zh ? "经验" : "Lessons"}: ${withoutMarker(result.lesson)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function StepRequests({
  threadRef,
  label,
  messageId,
  open,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  readonly messageId: string | undefined;
  readonly open: (id: ThreadId, messageId?: string) => void;
}) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef)) ?? {
    approvals: [],
    userInputs: [],
  };
  if (!pending.approvals.length && !pending.userInputs.length) return null;
  return (
    <div
      role="group"
      aria-label={zh ? `${label} 的待处理请求` : `${label} requests`}
      className="grid min-w-0 gap-2 rounded-lg border border-warning/32 bg-warning-surface p-3"
    >
      {pending.approvals.map((approval) => (
        <div key={approval.requestId} className="grid min-w-0 gap-2">
          <strong className="text-sm">{zh ? "需要审批" : "Approval required"}</strong>
          <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">
            {approval.detail || approval.requestKind}
          </p>
          <div>
            <Button
              size="sm-touch"
              variant="warning-outline"
              onClick={() => open(threadRef.threadId, messageId)}
            >
              {zh ? "查看并处理审批" : "Open approval"}
            </Button>
          </div>
        </div>
      ))}
      {pending.userInputs.map((input) => (
        <div key={input.requestId} className="grid min-w-0 gap-2">
          <strong className="text-sm">{zh ? "需要回答问题" : "Question needs an answer"}</strong>
          {input.questions.map((question) => (
            <p key={question.id} className="text-sm wrap-anywhere text-muted-foreground">
              {question.question}
            </p>
          ))}
          <div>
            <Button
              size="sm-touch"
              variant="warning-outline"
              onClick={() => open(threadRef.threadId, messageId)}
            >
              {zh ? "查看并回答问题" : "Open question"}
            </Button>
          </div>
        </div>
      ))}
      <span className="sr-only">{t("Needs you")}</span>
    </div>
  );
}

function MemberStep({
  step,
  environmentId,
  open,
}: {
  readonly step: WorkflowStep;
  readonly environmentId: EnvironmentId;
  readonly open: (id: ThreadId, messageId?: string) => void;
}) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const local =
    step.threadId && (!step.environmentId || step.environmentId === environmentId)
      ? scopeThreadRef(environmentId, ThreadId.make(step.threadId))
      : null;
  const thread = useThreadShell(local);
  const resolved = taskDeliveryStepName(step, thread?.title);
  const label = !resolved
    ? zh
      ? "岗位不可用"
      : "Role unavailable"
    : resolved === "plan"
      ? zh
        ? "规划"
        : "Planning"
      : resolved === "review"
        ? zh
          ? "最终复核"
          : "Final review"
        : resolved === "Rework"
          ? zh
            ? "针对性返工"
            : "Targeted rework"
          : resolved;
  const result = step.result;
  const outcome =
    result && typeof result === "object" && !Array.isArray(result)
      ? "report" in result
        ? result.report
        : "evidence" in result
          ? result.evidence
          : "resolution" in result && "reason" in result
            ? result.reason
            : null
      : null;
  const report =
    (typeof outcome === "string" ? outcome : step.said) ??
    (typeof step.result === "string"
      ? step.result
      : (step.detail ?? (step.result == null ? "" : JSON.stringify(step.result))));
  return (
    <div className="grid min-w-0 gap-1 border-t py-2">
      {local && step.status === "running" && (
        <StepRequests threadRef={local} label={label} messageId={step.messageId} open={open} />
      )}
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-sm wrap-anywhere sm:min-h-7 sm:py-1">
          {label} · {t(statusLabels[deliveryStepStatus(step)])}
        </summary>
        {thread && !thread.deletedAt && (
          <div>
            <Button size="sm-touch" variant="ghost" onClick={() => open(thread.id, step.messageId)}>
              {zh ? "查看执行会话" : "Open execution thread"}
            </Button>
          </div>
        )}
        {report && (
          <p className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
            {withoutMarker(report)}
          </p>
        )}
      </details>
    </div>
  );
}

function WorkflowQuestionRow({
  question,
  environmentId,
  detail,
  open,
  openRun,
}: {
  readonly question: WorkflowQuestion;
  readonly environmentId: EnvironmentId;
  readonly detail: WorkflowRunDetail;
  readonly open: (id: ThreadId, messageId?: string) => void;
  readonly openRun: (id: string) => void;
}) {
  const { language } = useTranslation();
  const zh = language === "zh";
  const step = detail.steps.find((item) => item.threadId === question.thread?.threadId);
  const threadId = question.thread?.threadId;
  const threadRef =
    threadId && (!question.thread?.environmentId || question.thread.environmentId === environmentId)
      ? scopeThreadRef(environmentId, ThreadId.make(threadId))
      : null;
  const thread = useThreadShell(threadRef);
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-warning/32 bg-warning-surface p-3">
      <strong className="text-sm">
        {step
          ? taskDeliveryStepName(step, thread?.title) || (zh ? "岗位问题" : "Role question")
          : detail.run.title}
        {" · "}
        {zh ? "等待回答" : "Waiting for an answer"}
      </strong>
      <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">
        {taskQuestionText(question.request)}
      </p>
      <div className="flex flex-wrap gap-2">
        {threadRef ? (
          <Button
            size="sm-touch"
            variant="warning-outline"
            onClick={() => open(threadRef.threadId, step?.messageId)}
          >
            {zh ? "查看问题" : "Open question"}
          </Button>
        ) : null}
        <Button size="sm-touch" variant="outline" onClick={() => openRun(question.runId)}>
          {zh ? "打开工作流" : "Open workflow"}
        </Button>
      </div>
    </div>
  );
}

function DirectExecution({
  turn,
  activity,
  open,
}: {
  readonly turn: TaskExecution;
  readonly activity: ReadonlyMap<string, TaskActivityStatus>;
  readonly open: (id: ThreadId, messageId?: string) => void;
}) {
  const { t, language } = useTranslation();
  const status = activity.get(JSON.stringify([turn.threadId, turn.messageId]));
  const label = turn.request?.agent || (language === "zh" ? "任务请求" : "Task request");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-t py-2">
      <Button size="sm-touch" variant="ghost" onClick={() => open(turn.threadId, turn.messageId)}>
        <span className="min-w-0 truncate">{label}</span>
      </Button>
      <span className="text-xs text-muted-foreground">
        {status?.queued
          ? t("Queued")
          : status?.runtime
            ? t(executionStatusLabels[status.runtime.status])
            : turn.at
              ? t("Open thread")
              : t("Unknown")}
      </span>
      {status?.hasPendingApprovals && (
        <span className="text-xs text-warning-foreground">
          {language === "zh" ? "需要审批" : "Approval required"}
        </span>
      )}
      {status?.hasPendingUserInput && (
        <span className="text-xs text-warning-foreground">
          {language === "zh" ? "需要回答" : "Question pending"}
        </span>
      )}
    </div>
  );
}

function ResumeDelivery({
  section,
  detail,
}: {
  section: KnowledgeSectionProps;
  detail: WorkflowRunDetail;
}) {
  const { environmentId, canWrite, saving } = section;
  const { language, t } = useTranslation();
  const allowed = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "workflow resume",
    reportFailure: false,
  });
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { run } = detail;
  const retry = async () => {
    if (lock.current || !allowed || !canWrite || saving || run.status !== "paused") return;
    lock.current = true;
    setPending(true);
    setError("");
    const result = await resume({ environmentId, input: { runId: run.runId } });
    if (result._tag === "Failure") {
      setError(atomCommandFailureMessage(result) || t("Could not resume the run."));
      lock.current = false;
      setPending(false);
    }
  };
  if (!allowed || !canWrite) return null;
  return (
    <div className="grid justify-items-start gap-1">
      <p className="text-xs text-muted-foreground">
        {language === "zh"
          ? "解决阻塞后再继续。已完成的独立步骤会保留。"
          : "Resolve the blocker first. Completed independent steps will be kept."}
      </p>
      <Button
        size="sm-touch"
        variant="outline"
        disabled={pending || saving}
        onClick={() => void retry()}
      >
        {language === "zh" ? "从受阻步骤继续" : "Resume blocked step"}
      </Button>
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
    </div>
  );
}

function LinkedWorkflow({
  environmentId,
  child,
  openRun,
}: {
  environmentId: EnvironmentId;
  child: WorkflowRunDetail["run"];
  openRun: (id: string) => void;
}) {
  const { t, language } = useTranslation();
  const { data } = useEnvironmentQuery(
    !child.endedAt ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const run = data?.runs.find((r) => r.runId === child.runId) ?? child;
  const outcome = workflowRunOutcome(run);
  const current = run.progress?.step;
  const needsInput = data?.questions.some((q) => q.runId === run.runId);
  const reason = outcome?.reason ?? (run.status === "paused" ? run.detail : null);
  return (
    <div className="grid gap-1 border-s-2 ps-3 text-xs wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm-touch" variant="outline" onClick={() => openRun(run.runId)}>
          {run.workflow} ↗
        </Button>
        <span>
          {needsInput
            ? t("Needs you")
            : outcome
              ? t(workflowOutcomeLabel(outcome.kind))
              : t(statusLabels[run.status])}
        </span>
      </div>
      {run.progress && (
        <p className="text-muted-foreground">
          {language === "zh"
            ? `已完成 ${run.progress.done} 步`
            : `${run.progress.done} steps completed`}
          {current?.status === "running" && ` · ${current.name}`}
        </p>
      )}
      {reason && <p className="line-clamp-3">{reason}</p>}
    </div>
  );
}

export function TaskTeamRuns({
  section,
  todo,
  details,
  openRun,
  open,
  activity,
  usage,
}: {
  readonly section: KnowledgeSectionProps;
  readonly todo: KnowledgeEntry;
  readonly details: ReadonlyMap<string, WorkflowRunDetail>;
  readonly openRun: (id: string) => void;
  readonly open: (id: ThreadId, messageId?: string) => void;
  readonly activity: ReadonlyMap<string, TaskActivityStatus>;
  readonly usage: ThreadUsageAmount;
}) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const target = { projectId: section.projectId, taskId: todo.id };
  const direct = todo.task?.executions ?? [];
  const runs = todo.task?.runs?.toReversed() ?? [];
  if (!direct.length && !runs.length) return null;
  return (
    <section aria-label={zh ? "交付进度" : "Delivery progress"} className="grid min-w-0 gap-2">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{zh ? "交付进度" : "Delivery progress"}</h3>
        {hasThreadUsageAmount(usage) && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <ThreadUsageAmountView amount={usage} />
          </span>
        )}
        {!!todo.task?.attachments?.length && (
          <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <PaperclipIcon className="size-3" aria-hidden />
            <span className="truncate">
              {todo.task.attachments.map((file) => file.name).join(", ")}
            </span>
          </span>
        )}
      </header>
      {direct.map((turn) => (
        <DirectExecution
          key={JSON.stringify([turn.threadId, turn.messageId])}
          turn={turn}
          activity={activity}
          open={open}
        />
      ))}
      {runs.map((record) => {
        const detail = details.get(record.id);
        const text = taskRunText(detail, target, zh);
        const progress = taskDeliveryProgress(detail);
        const queued =
          progress.queued || activity.get(JSON.stringify(["workflow", record.id]))?.queued;
        return (
          <article key={record.id} className="grid min-w-0 gap-2 border-b py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                size="sm-touch"
                variant="ghost"
                align="start"
                onClick={() => openRun(record.id)}
              >
                <span className="min-w-0 wrap-anywhere">{record.title}</span>
              </Button>
              <span className="text-xs text-muted-foreground">
                {queued
                  ? t("Queued")
                  : detail
                    ? t(
                        hasTeamHandoff(detail.run)
                          ? "Awaiting review"
                          : statusLabels[detail.run.status],
                      )
                    : t("Open run")}
              </span>
              {progress.total > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {zh
                    ? `${progress.done}/${progress.total} 个岗位已完成`
                    : `${progress.done}/${progress.total} jobs completed`}
                  {progress.failed > 0 &&
                    ` · ${zh ? `${progress.failed} 个失败` : `${progress.failed} failed`}`}
                </span>
              )}
            </div>
            {(detail?.run.status === "stopped" || detail?.run.status === "paused") &&
              detail.run.detail && (
                <p className="whitespace-pre-wrap wrap-anywhere text-warning-foreground">
                  {detail.run.detail}
                </p>
              )}
            {detail?.children?.map((child) => (
              <LinkedWorkflow
                key={child.runId}
                child={child}
                environmentId={section.environmentId}
                openRun={openRun}
              />
            ))}
            {detail?.run.workflow === TASK_TEAM_WORKFLOW &&
              detail.run.status === "paused" &&
              !todo.done &&
              !todo.task?.archivedAt &&
              !todo.task?.submittedAt &&
              detail.steps.some(
                (s) => s.kind === "step" && s.name.startsWith("blocked-") && s.status === "failed",
              ) && <ResumeDelivery key={detail.run.pauses} section={section} detail={detail} />}
            {detail?.questions?.map((question) => (
              <WorkflowQuestionRow
                key={`${question.runId}:${question.name}`}
                question={question}
                environmentId={section.environmentId}
                detail={detail}
                open={open}
                openRun={openRun}
              />
            ))}
            {detail?.steps
              .filter((step) => step.kind === "agent")
              .map((step) => (
                <MemberStep
                  key={`${step.name}:${step.startedAt}`}
                  step={step}
                  environmentId={section.environmentId}
                  open={open}
                />
              ))}
            {text && (
              <>
                <p className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
                  {text}
                </p>
                <div>
                  <SaveTaskResult section={section} task={todo} text={text} />
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
