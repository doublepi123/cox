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
import { requestConfirmDialog } from "~/confirmDialog";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { SaveTaskResult } from "./SaveTaskResult";
import { Button } from "../ui/button";
import { hasThreadUsageAmount, ThreadUsageAmountView } from "../chat/ThreadUsageAmount";
import {
  currentCheckpoint,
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
  progress: "In progress",
  decision: "Needs you",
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
    result.evidence &&
      !summary.endsWith(result.evidence) &&
      `${zh ? "验证证据" : "Evidence"}: ${withoutMarker(result.evidence)}`,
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
  ended,
  environmentId,
  open,
}: {
  readonly step: WorkflowStep;
  readonly ended: boolean;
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
  const round = /^(owner|verify)-(\d+)$/.exec(step.name);
  const state = deliveryStepStatus(step);
  const phase = round?.[1] === "verify" ? (zh ? "复核" : "Verification") : zh ? "执行" : "Work";
  return (
    <div className="grid min-w-0 gap-1 border-t py-2">
      {local && !ended && state === "running" && (
        <StepRequests threadRef={local} label={label} messageId={step.messageId} open={open} />
      )}
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-sm wrap-anywhere sm:min-h-7 sm:py-1">
          {round ? `${phase} ${round[2]}${thread ? ` · ${label}` : ""}` : label} ·{" "}
          {ended && state === "running"
            ? t("Interrupted")
            : state === "progress"
              ? zh
                ? "阶段进展"
                : "Checkpoint"
              : t(statusLabels[state])}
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
  showText = true,
}: {
  readonly question: WorkflowQuestion;
  readonly environmentId: EnvironmentId;
  readonly detail: WorkflowRunDetail;
  readonly open: (id: ThreadId, messageId?: string) => void;
  readonly openRun: (id: string) => void;
  readonly showText?: boolean;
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
      {showText && (
        <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">
          {taskQuestionText(question.request)}
        </p>
      )}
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

export function TaskRunControls({
  section,
  detail,
}: {
  readonly section: KnowledgeSectionProps;
  readonly detail: WorkflowRunDetail;
}) {
  const { environmentId, canWrite, saving } = section;
  const { language, t } = useTranslation();
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const canStop = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "workflow resume",
    reportFailure: false,
  });
  const stop = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "workflow cancel",
    reportFailure: false,
  });
  const lock = useRef(false);
  const [pending, setPending] = useState<"resume" | "stop" | null>(null);
  const [requested, setRequested] = useState<"resume" | "stop" | null>(null);
  const [error, setError] = useState("");
  const { run } = detail;
  const recoverable =
    run.status === "paused" &&
    detail.steps.some(
      (step) =>
        step.kind === "step" && step.name.startsWith("blocked-") && step.status === "failed",
    );
  const control = async (action: "resume" | "stop") => {
    if (
      lock.current ||
      !canWrite ||
      saving ||
      (action === "resume" ? !canResume || !recoverable : !canStop || run.endedAt !== null)
    )
      return;
    lock.current = true;
    setPending(action);
    setError("");
    const confirmed =
      action === "resume" ||
      (await requestConfirmDialog(
        t("Stop {title}? Active agents and child runs will stop. Saved changes remain available.", {
          title: run.title,
        }),
        { variant: "destructive" },
      ));
    if (!confirmed) {
      lock.current = false;
      setPending(null);
      return;
    }
    const result =
      action === "resume"
        ? await resume({ environmentId, input: { runId: run.runId } })
        : await stop({ environmentId, input: { runId: run.runId } });
    if (result._tag === "Failure") {
      setError(
        atomCommandFailureMessage(result) ||
          (action === "resume" ? t("Could not resume the run.") : t("Could not stop the run.")),
      );
      lock.current = false;
      setPending(null);
      return;
    }
    setRequested(action);
    setPending(null);
  };
  if (!canWrite || (!recoverable && run.endedAt !== null)) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {canResume && recoverable && (
        <Button
          size="sm-touch"
          disabled={pending !== null || requested !== null || saving}
          onClick={() => void control("resume")}
        >
          {language === "zh" ? "从受阻步骤继续" : "Resume blocked step"}
        </Button>
      )}
      {canStop && run.endedAt === null && (
        <Button
          size="sm-touch"
          variant="ghost-destructive"
          aria-label={t("Stop {title}", { title: run.title })}
          disabled={pending !== null || requested !== null || saving}
          onClick={() => void control("stop")}
        >
          {t("Stop")}
        </Button>
      )}
      {requested && (
        <span role="status" className="text-xs text-muted-foreground">
          {requested === "resume"
            ? language === "zh"
              ? "已请求继续，等待运行状态更新。"
              : "Resume requested. Waiting for the run state to update."
            : language === "zh"
              ? "已请求停止，等待运行状态更新。"
              : "Stop requested. Waiting for the run state to update."}
        </span>
      )}
      {error && (
        <p role="alert" className="basis-full text-destructive-foreground wrap-anywhere">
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
      {runs.map((record, index) => {
        const detail = details.get(record.id);
        const latest = record.id === todo.task?.runs?.at(-1)?.id;
        const round = runs.length - index;
        const text = taskRunText(detail, target, zh);
        const progress = taskDeliveryProgress(detail);
        const limit = detail?.run.tags
          ?.find((tag) => /^follow-through:\d+$/.test(tag))
          ?.split(":")[1];
        const checkpoint = detail && limit ? currentCheckpoint(detail.steps) : null;
        const status = activity.get(JSON.stringify(["workflow", record.id]));
        const live = !detail?.run.endedAt;
        const queued = live && (progress.queued || status?.queued);
        const needsInput =
          live &&
          (detail?.questions?.length ||
            status?.hasPendingApprovals ||
            status?.hasPendingUserInput ||
            status?.pendingSubagentRequest ||
            status?.pendingGuestMessageCount);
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
                        needsInput
                          ? "Needs you"
                          : detail.run.status === "waiting" &&
                              detail.run.detail?.startsWith("agent ") &&
                              progress.active &&
                              !status?.blockedOnThreadWait
                            ? "Running"
                            : hasTeamHandoff(detail.run)
                              ? "Awaiting review"
                              : statusLabels[detail.run.status],
                      )
                    : t("Open run")}
              </span>
              <span className="text-xs text-muted-foreground">
                {limit
                  ? zh
                    ? `第 ${round} 次派发`
                    : `Dispatch ${round}`
                  : zh
                    ? `第 ${round} 轮`
                    : `Round ${round}`}
              </span>
              {limit ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {zh
                    ? `持续负责 · 已用 ${progress.total}/${limit} 轮`
                    : `Follow-through · ${progress.total}/${limit} turns used`}
                </span>
              ) : (
                progress.total > 0 && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {zh
                      ? `${progress.done}/${progress.total} 个岗位已完成`
                      : `${progress.done}/${progress.total} jobs completed`}
                    {progress.failed > 0 &&
                      ` · ${zh ? `${progress.failed} 个失败` : `${progress.failed} failed`}`}
                  </span>
                )
              )}
            </div>
            {checkpoint && !text && (
              <div className="grid min-w-0 gap-1 text-xs wrap-anywhere">
                {checkpoint.evidence && (
                  <p className="line-clamp-3 text-muted-foreground">
                    {zh ? "最近证据：" : "Latest evidence: "}
                    {withoutMarker(checkpoint.evidence)}
                  </p>
                )}
                {checkpoint.remaining.length > 0 && (
                  <p>
                    {zh ? "尚待完成：" : "Remaining: "}
                    {withoutMarker(checkpoint.remaining.join(" · "))}
                  </p>
                )}
              </div>
            )}
            {!latest &&
              (detail?.run.status === "stopped" || detail?.run.status === "paused") &&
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
            {!latest &&
              detail &&
              !todo.done &&
              !todo.task?.archivedAt &&
              !todo.task?.submittedAt && (
                <TaskRunControls
                  key={`${detail.run.runId}:${detail.run.status}:${detail.run.pauses}`}
                  section={section}
                  detail={detail}
                />
              )}
            {live &&
              detail?.questions?.map((question) => (
                <WorkflowQuestionRow
                  key={`${question.runId}:${question.name}`}
                  question={question}
                  environmentId={section.environmentId}
                  detail={detail}
                  open={open}
                  openRun={openRun}
                  showText={!latest}
                />
              ))}
            {detail?.steps
              .filter((step) => step.kind === "agent")
              .map((step) => (
                <MemberStep
                  key={`${step.name}:${step.startedAt}`}
                  step={step}
                  ended={!live}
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
