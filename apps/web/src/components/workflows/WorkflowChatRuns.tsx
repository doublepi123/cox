import { useAtomValue } from "@effect/atom-react";
import { requestConfirmDialog } from "../../confirmDialog";
import {
  readWorkflowQuestion,
  workflowDisplayRun,
  workflowOutcomeLabel,
  workflowReferenceLabel,
  workflowReferenceThreadId,
  workflowRunOutcome,
  workflowRunState,
  type WorkflowQuestionChoice,
} from "@t3tools/client-runtime/workflows";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  TASK_TEAM_WORKFLOW,
  ThreadId,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  FileTextIcon,
  MessageCircleQuestionIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
  UsersRoundIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { TeamRunTask } from "../knowledge/TeamRunTask";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { useWorkflowEnvironmentIds } from "./useWorkflowEnvironmentIds";
import { useWorkflowStudio } from "./useWorkflowStudio";
import { WorkflowReport } from "./WorkflowReport";
import { WorkflowResultNote } from "./WorkflowResultNote";

export interface WorkflowChatRunsProps {
  readonly onTeamRuns?: ((runs: readonly WorkflowRun[]) => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly revision?: number | undefined;
}

interface ReasonDraft {
  readonly text: string;
  readonly choice: string | null;
  readonly message: string | null;
}

const STATUS_LABEL: Record<WorkflowRun["status"], string> = {
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

type RunBadgeVariant = "success" | "warning" | "info" | "secondary" | "error";

const STATUS_VARIANT: Record<WorkflowRun["status"], RunBadgeVariant> = {
  running: "info",
  waiting: "info",
  paused: "warning",
  completed: "success",
  stopped: "secondary",
  skipped: "secondary",
  cancelled: "secondary",
};

const OUTCOME_VARIANT: Record<
  "success" | "partial" | "blocked" | "failed" | "cancelled" | "handoff",
  RunBadgeVariant
> = {
  handoff: "warning",
  success: "success",
  partial: "warning",
  blocked: "warning",
  failed: "error",
  cancelled: "secondary",
};

export function runStatusBadge(
  run: WorkflowRun,
  translate: (key: string) => string,
): { readonly label: string; readonly variant: RunBadgeVariant } {
  const outcome = workflowRunOutcome(run);
  if (run.workflow === TASK_TEAM_WORKFLOW || run.resumesAt || run.detail?.startsWith("queue ")) {
    if (
      run.workflow === TASK_TEAM_WORKFLOW &&
      run.status === "completed" &&
      outcome === null &&
      typeof run.result === "string" &&
      !run.result.includes("COX_TEAM_RESULT:")
    ) {
      return { label: translate("Finished"), variant: "secondary" };
    }
    const { word, tone } = workflowRunState({ run, children: [], questions: [] }, translate);
    return {
      label: word,
      variant:
        tone === "input"
          ? "warning"
          : tone === "failed"
            ? "error"
            : tone === "working"
              ? "info"
              : tone === "done"
                ? "success"
                : "secondary",
    };
  }
  if (outcome === null) {
    return {
      label: translate(STATUS_LABEL[run.status]),
      variant: STATUS_VARIANT[run.status],
    };
  }
  return {
    label: translate(workflowOutcomeLabel(outcome.kind)),
    variant: OUTCOME_VARIANT[outcome.kind],
  };
}

const questionKey = (question: Pick<WorkflowQuestion, "runId" | "name" | "askedAt">) =>
  JSON.stringify([question.runId, question.name, question.askedAt]);

function commandFailure<A, E>(result: AtomCommandResult<A, E>, fallback: string): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const message = atomCommandFailureMessage(result).trim();
  return message === "" ? fallback : message;
}

function RunSubjectLink({
  run,
  environmentId,
  currentThreadId,
}: {
  readonly run: WorkflowRun;
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: string;
}) {
  const subject = run.subject;
  if (subject === undefined) return null;
  const label =
    subject.title.trim() === "" ? workflowReferenceLabel(subject) : subject.title.trim();
  const threadId = workflowReferenceThreadId(subject);
  if (threadId !== null) {
    if (threadId === currentThreadId) {
      return <span className="text-xs text-muted-foreground">{label}</span>;
    }
    return (
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId, threadId: ThreadId.make(threadId) }}
        className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span dir="auto" className="min-w-0 break-words">
          {label}
        </span>
      </Link>
    );
  }
  if (subject.url !== null && /^https?:\/\//i.test(subject.url)) {
    return (
      <a
        href={subject.url}
        target="_blank"
        rel="noreferrer noopener"
        className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span dir="auto" className="min-w-0 break-words">
          {label}
        </span>
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
      </a>
    );
  }
  return <span className="text-xs text-muted-foreground">{label}</span>;
}

function ChatQuestionCard({
  question,
  draft,
  busy,
  canAnswer,
  error,
  environmentId,
  currentThreadId,
  onChoose,
  onOpenReason,
  onReasonChange,
  onSendRequired,
}: {
  readonly question: WorkflowQuestion;
  readonly draft: ReasonDraft | undefined;
  readonly busy: boolean;
  readonly canAnswer: boolean;
  readonly error: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: string;
  readonly onChoose: (choice: WorkflowQuestionChoice) => void;
  readonly onOpenReason: () => void;
  readonly onReasonChange: (value: string) => void;
  readonly onSendRequired: () => void;
}) {
  const { t: gt } = useTranslation();
  const view = readWorkflowQuestion(question);
  const reason = draft?.text ?? "";
  const disabled = busy || !canAnswer;
  const thread = question.thread;
  const threadEnvironmentId =
    thread === null || thread.environmentId === null
      ? environmentId
      : EnvironmentId.make(thread.environmentId);
  const threadHere =
    thread !== null && thread.threadId === currentThreadId && threadEnvironmentId === environmentId;
  return (
    <div
      role="group"
      aria-label={view.title}
      className="min-w-0 rounded-lg border border-warning/35 bg-warning/6 p-2.5 dark:bg-warning/10"
    >
      <p className="flex items-center gap-1.5 text-xs font-medium text-warning-foreground">
        <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
        {gt("Needs you")}
        {busy ? <Spinner size="xs" tone="muted" /> : null}
      </p>
      <h3 dir="auto" className="mt-1 text-sm font-semibold break-words">
        {view.title}
      </h3>
      {view.body === null ? null : (
        <ChatMarkdown text={view.body} cwd={undefined} className="mt-1 text-sm" />
      )}
      {view.links.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {view.links.map((link) => (
            <Button
              key={`${link.label}:${link.url}`}
              size="xs"
              variant="outline"
              render={<a href={link.url} target="_blank" rel="noreferrer noopener" />}
            >
              <span dir="auto" className="min-w-0 truncate">
                {link.label}
              </span>
              <ExternalLinkIcon aria-hidden />
            </Button>
          ))}
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap items-start gap-2">
        {view.choices.map((choice, index) => (
          <div key={choice.value} className="flex max-w-full min-w-0 flex-col items-start gap-1">
            <Button
              size="sm"
              variant={index === 0 ? "default" : "outline"}
              shrink
              disabled={disabled}
              title={
                canAnswer ? undefined : gt("You do not have permission to answer this question.")
              }
              onClick={() => onChoose(choice)}
            >
              <span dir="auto" className="min-w-0 max-w-full truncate sm:max-w-56">
                {choice.value}
              </span>
            </Button>
            {choice.description === null ? null : (
              <span
                dir="auto"
                className="max-w-full text-xs break-words text-muted-foreground sm:max-w-60"
              >
                {choice.description}
              </span>
            )}
          </div>
        ))}
      </div>
      {draft === undefined ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <button
            type="button"
            disabled={disabled}
            className="cursor-pointer hover:text-foreground disabled:cursor-default disabled:opacity-64"
            onClick={onOpenReason}
          >
            {gt("Add a reason")}
          </button>
          {thread === null || threadHere ? null : (
            <Link
              to="/$environmentId/$threadId"
              params={{
                environmentId: threadEnvironmentId,
                threadId: ThreadId.make(thread.threadId),
              }}
              className="cursor-pointer underline underline-offset-2 hover:text-foreground"
            >
              {gt("Open agent thread")}
            </Link>
          )}
        </div>
      ) : (
        <div className="mt-2 space-y-1.5">
          <Input
            size="sm"
            autoFocus
            value={reason}
            dir="auto"
            disabled={disabled}
            aria-label={gt("Reason for {title}", { title: view.title })}
            placeholder={gt("Why, in a sentence.")}
            onChange={(event) => onReasonChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || draft.choice === null) return;
              event.preventDefault();
              onSendRequired();
            }}
          />
          {draft.choice === null ? (
            <p className="text-xs text-muted-foreground">
              {gt("Pick an answer and your reason goes with it.")}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={disabled || reason.trim() === ""}
                onClick={onSendRequired}
              >
                {gt("Send answer")}
              </Button>
              <span className="min-w-0 text-xs break-words text-muted-foreground">
                {gt("Answering {choice}", { choice: draft.choice })}
              </span>
            </div>
          )}
          {draft.message === null ? null : (
            <p className="text-xs text-warning-foreground">{draft.message}</p>
          )}
        </div>
      )}
      {error === undefined ? null : (
        <p
          role="alert"
          className="mt-2 flex items-start gap-1.5 text-xs text-destructive-foreground"
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}
    </div>
  );
}

export function WorkflowChatReport({
  run,
  environmentId,
  currentThreadId,
  canRead,
  compactTeam = false,
}: {
  readonly run: WorkflowRun;
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: string;
  readonly canRead: boolean;
  readonly compactTeam?: boolean;
}) {
  const { t: gt } = useTranslation();
  const [inlineOpen, setInlineOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const detail = useEnvironmentQuery(
    canRead && (!compactTeam || dialogOpen)
      ? serverEnvironment.workflowRun({ environmentId, input: { runId: run.runId } })
      : null,
  );
  const raw = detail.data !== null && detail.data.run.runId === run.runId ? detail.data.run : null;
  const resolved =
    raw && raw.workflow === TASK_TEAM_WORKFLOW && typeof raw.result === "string"
      ? { ...raw, result: raw.result.replaceAll(/COX_TEAM_RESULT:[^\n]*/gu, "").trimEnd() }
      : raw;
  const error = canRead ? detail.error : null;
  const loading = canRead && resolved === null && error === null;
  const runTitle = run.title.trim() || (compactTeam ? gt("Team") : run.workflow);
  const endedDetail = run.detail === null || run.detail.trim() === "" ? null : run.detail;
  const availableResult = resolved === null ? run.result : resolved.result;
  const hasReport =
    availableResult != null &&
    (typeof availableResult !== "string" || availableResult.trim() !== "");
  const inlineResult =
    canRead && error === null && resolved !== null && hasReport ? resolved.result : null;
  const notedRun =
    resolved !== null && resolved.status === "completed" && hasReport ? resolved : null;
  const badge = runStatusBadge(run, gt);
  const outcomeReason = workflowRunOutcome(run)?.reason?.trim() ?? "";

  const renderContents = (compact: boolean) => {
    if (!canRead) {
      return (
        <p role="status" className="text-xs break-words text-muted-foreground">
          {gt("You do not have permission to read this run’s report on this environment.")}
        </p>
      );
    }
    if (loading) {
      return (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="xs" tone="muted" />
          {gt("Loading the full report…")}
        </p>
      );
    }
    if (error !== null) {
      return (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive-foreground">
          <p role="alert" className="flex min-w-0 flex-1 items-start gap-2">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words">
              {error.trim() === "" ? gt("Could not load the full report.") : error}
            </span>
          </p>
          <Button size="xs" variant="outline" onClick={detail.refresh}>
            <RefreshCwIcon />
            {gt("Try again")}
          </Button>
        </div>
      );
    }
    if (resolved === null) {
      return (
        <p role="status" className="text-xs break-words text-muted-foreground">
          {gt("The full report is not available for this run.")}
        </p>
      );
    }
    if (resolved.result === null || !hasReport) {
      return (
        <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {endedDetail ?? gt("This run ended without a result.")}
        </p>
      );
    }
    return <WorkflowReport result={resolved.result} compact={compact} />;
  };

  const summary = compactTeam ? (
    <Button size="sm-touch" variant="ghost-muted" onClick={() => setDialogOpen(true)}>
      {gt("Complete report")}
    </Button>
  ) : (
    <article
      aria-label={gt("Workflow report: {title}", { title: runTitle })}
      className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <header className="flex min-w-0 flex-col gap-2 p-2.5 sm:flex-row sm:items-start sm:gap-3 sm:p-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={badge.variant}>
              {badge.label}
            </Badge>
            <h3 dir="auto" className="min-w-0 text-sm font-semibold break-words">
              {runTitle}
            </h3>
          </div>
          {outcomeReason === "" ? null : (
            <p
              dir="auto"
              className="mt-1 text-xs break-words whitespace-pre-wrap text-muted-foreground"
            >
              {outcomeReason}
            </p>
          )}
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <WorkflowIcon aria-hidden className="size-3 shrink-0" />
            <span dir="auto" className="min-w-0 break-words">
              {run.workflow === TASK_TEAM_WORKFLOW ? gt("Team") : run.workflow}
            </span>
            <span aria-hidden>·</span>
            <span>{gt("Final report")}</span>
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end">
          {hasReport && (
            <Button size="sm" variant="default" onClick={() => setDialogOpen(true)}>
              <FileTextIcon />
              {gt("Complete report")}
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            render={<Link to="/workflows" search={{ env: environmentId, run: run.runId }} />}
          >
            {gt("Open run")}
          </Button>
        </div>
      </header>
      {run.subject === undefined ? null : (
        <div className="px-2.5 pb-2 sm:px-3">
          <RunSubjectLink
            run={run}
            environmentId={environmentId}
            currentThreadId={currentThreadId}
          />
        </div>
      )}
      <div className="mx-2.5 mb-2.5 min-w-0 rounded-lg border bg-background/70 px-2.5 py-2 sm:mx-3 sm:mb-3 sm:px-3 sm:py-2.5">
        {inlineResult !== null && resolved !== null ? (
          <Collapsible open={inlineOpen} onOpenChange={setInlineOpen}>
            <div className="flex w-full min-w-0">
              <CollapsibleTrigger variant="review-heading" aria-expanded={inlineOpen}>
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    inlineOpen && "rotate-90",
                  )}
                />
                <span>{gt("Compact report")}</span>
                <span className="ms-auto text-[11px] font-normal">
                  {inlineOpen ? gt("Hide") : gt("Show")}
                </span>
              </CollapsibleTrigger>
            </div>
            {inlineOpen ? (
              <div className="mt-2 max-h-60 min-w-0 overflow-y-auto overscroll-contain pe-1">
                <WorkflowReport result={inlineResult} compact />
              </div>
            ) : null}
          </Collapsible>
        ) : (
          renderContents(true)
        )}
      </div>
    </article>
  );
  return (
    <>
      {summary}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        {dialogOpen ? (
          <DialogPopup width="3xl" clipped>
            <header className="flex shrink-0 flex-col gap-1.5 border-b ps-4 pe-12 pb-3 pt-4 sm:ps-6 sm:pe-12 sm:pt-5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <DialogTitle>
                  <span className="min-w-0 wrap-anywhere">
                    {gt("Workflow report: {title}", { title: runTitle })}
                  </span>
                </DialogTitle>
                <Badge size="sm" variant={badge.variant}>
                  {badge.label}
                </Badge>
              </div>
              <DialogDescription>
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                  <WorkflowIcon aria-hidden className="size-3 shrink-0" />
                  <span dir="auto" className="min-w-0 break-words">
                    {run.workflow === TASK_TEAM_WORKFLOW ? gt("Team") : run.workflow}
                  </span>
                  <span aria-hidden>·</span>
                  <span>{gt("Complete report")}</span>
                </span>
                {outcomeReason === "" ? null : (
                  <span
                    dir="auto"
                    className="mt-1 block max-w-full min-w-0 break-words whitespace-pre-wrap"
                  >
                    {outcomeReason}
                  </span>
                )}
              </DialogDescription>
            </header>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-6">
              <div className="min-w-0 rounded-lg border bg-background/70 p-3 sm:p-4">
                {renderContents(false)}
              </div>
              {notedRun === null ? null : (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {notedRun.workflow === TASK_TEAM_WORKFLOW && (
                    <TeamRunTask
                      environmentId={environmentId}
                      threadId={currentThreadId}
                      runId={notedRun.runId}
                    />
                  )}
                  <WorkflowResultNote
                    environmentId={environmentId}
                    run={notedRun}
                    threadId={currentThreadId}
                  />
                </div>
              )}
            </div>
          </DialogPopup>
        ) : null}
      </Dialog>
    </>
  );
}

export function WorkflowChatRuns({
  environmentId,
  threadId,
  revision = 0,
  onTeamRuns,
}: WorkflowChatRunsProps) {
  const { t: gt } = useTranslation();
  const workflowsEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.workflowsEnabled === true,
  );
  const enabled = useWorkflowEnvironmentIds().includes(environmentId) || workflowsEnabled;
  const { allowed, call } = useWorkflowStudio(environmentId);
  const active = enabled && allowed;
  const live = useEnvironmentQuery(
    active ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "workflow answer",
    reportFailure: false,
  });
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "workflow resume",
    reportFailure: false,
  });
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "workflow cancel",
    reportFailure: false,
  });

  const [runs, setRuns] = useState<ReadonlyArray<WorkflowRun> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reasonDrafts, setReasonDrafts] = useState<Readonly<Record<string, ReasonDraft>>>({});
  const [answerErrors, setAnswerErrors] = useState<Readonly<Record<string, string>>>({});
  const [runErrors, setRunErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  const runsRef = useRef<ReadonlyArray<WorkflowRun> | null>(null);
  const callRef = useRef(call);
  const teamRef = useRef(onTeamRuns);
  const environmentRef = useRef(environmentId);
  const threadRef = useRef(threadId);
  const activeRef = useRef(active);
  const scopeRef = useRef("");
  const handledKeyRef = useRef("");
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    callRef.current = call;
    teamRef.current = onTeamRuns;
    environmentRef.current = environmentId;
    threadRef.current = threadId;
    activeRef.current = active;
  }, [active, call, environmentId, threadId, onTeamRuns]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    },
    [],
  );

  const fetchRuns = useCallback(async function fetchRunsInner() {
    if (!activeRef.current) return;
    if (inFlightRef.current) {
      pendingRef.current = true;
      return;
    }
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    const targetEnvironment = environmentRef.current;
    const targetThread = threadRef.current;
    const targetKey = handledKeyRef.current;
    const initial = runsRef.current === null;
    if (initial) setLoading(true);
    await (async () => {
      const result = await callRef.current({ action: "thread", threadId: targetThread });
      if (
        !mountedRef.current ||
        !activeRef.current ||
        seq !== requestSeqRef.current ||
        environmentRef.current !== targetEnvironment ||
        threadRef.current !== targetThread ||
        handledKeyRef.current !== targetKey
      ) {
        return;
      }
      const next = result.runs ?? [];
      runsRef.current = next;
      setRuns(next);
      setLoadError(null);
    })()
      .catch((cause: unknown) => {
        if (
          !mountedRef.current ||
          !activeRef.current ||
          seq !== requestSeqRef.current ||
          environmentRef.current !== targetEnvironment ||
          threadRef.current !== targetThread ||
          handledKeyRef.current !== targetKey
        ) {
          return;
        }
        const message =
          cause instanceof Error && cause.message.trim() !== ""
            ? cause.message.trim()
            : typeof cause === "string" && cause.trim() !== ""
              ? cause.trim()
              : "";
        setLoadError(message);
      })
      .finally(() => {
        inFlightRef.current = false;
        if (pendingRef.current) {
          pendingRef.current = false;
          if (activeRef.current && mountedRef.current) void fetchRunsInner();
        }
        if (mountedRef.current && seq === requestSeqRef.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const scope = `${environmentId}\u0000${threadId}`;
    const key = `${scope}\u0000${revision}\u0000${reloadToken}`;
    const scopeChanged = scopeRef.current !== scope;
    scopeRef.current = scope;
    handledKeyRef.current = key;
    requestSeqRef.current += 1;
    pendingRef.current = false;
    if (scopeChanged || !active) {
      runsRef.current = null;
      setRuns(null);
      setLoadError(null);
      setLoading(false);
      setHistoryOpen(false);
      setReasonDrafts({});
      setAnswerErrors({});
      setRunErrors({});
    }
    if (!active) return;
    void fetchRuns();
  }, [active, environmentId, threadId, revision, reloadToken, fetchRuns]);

  const mappedRuns = useMemo(() => {
    if (!active || !runs) return [];
    const liveById = new Map((live.data?.runs ?? []).map((run) => [run.runId, run]));
    return runs.flatMap((run) => {
      const current = workflowDisplayRun(run, liveById.get(run.runId));
      return current.archived || current.status === "cancelled" || current.status === "skipped"
        ? []
        : [current];
    });
  }, [active, runs, live.data]);

  useEffect(() => {
    teamRef.current?.(mappedRuns.filter((run) => run.workflow === TASK_TEAM_WORKFLOW));
  }, [mappedRuns]);

  const mappedIds = useMemo(() => new Set(mappedRuns.map((run) => run.runId)), [mappedRuns]);

  const openQuestions = useMemo(
    () => (live.data?.questions ?? []).filter((question) => mappedIds.has(question.runId)),
    [live.data?.questions, mappedIds],
  );

  const workflows = onTeamRuns
    ? mappedRuns.filter((run) => run.workflow !== TASK_TEAM_WORKFLOW)
    : mappedRuns;
  const teamRuns = onTeamRuns
    ? mappedRuns.filter((run) => run.workflow === TASK_TEAM_WORKFLOW && run.endedAt === null)
    : [];
  const firstTeam = teamRuns[0];
  const activeRuns = workflows.filter((run) => run.endedAt === null);
  const endedRuns = workflows.filter((run) => run.endedAt !== null);
  const featuredRun = endedRuns[0] ?? null;
  const historyRuns = endedRuns.slice(1);

  const addBusy = (key: string) =>
    setBusy((current) => {
      const next = new Set(current);
      next.add(key);
      return next;
    });
  const removeBusy = (key: string) =>
    setBusy((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });

  const stopRun = async (run: WorkflowRun) => {
    const key = `stop:${run.runId}`;
    if (busy.has(key)) return;
    setRunErrors((current) => {
      if (!(run.runId in current)) return current;
      const next = { ...current };
      delete next[run.runId];
      return next;
    });
    addBusy(key);
    const result = await cancel({ environmentId, input: { runId: run.runId } });
    if (!mountedRef.current) return;
    removeBusy(key);
    const failure = commandFailure(result, gt("Could not stop the run."));
    if (failure !== null) {
      setRunErrors((current) => ({ ...current, [run.runId]: failure }));
    }
  };

  const pauseRun = async (run: WorkflowRun) => {
    const key = `pause:${run.runId}`;
    if (busy.has(key)) return;
    addBusy(key);
    const scope = scopeRef.current;
    setRunErrors((current) => {
      const next = { ...current };
      delete next[run.runId];
      return next;
    });
    try {
      await call({ action: "pause", runId: run.runId });
      if (mountedRef.current && scope === scopeRef.current) void fetchRuns();
    } catch (cause) {
      if (mountedRef.current && scope === scopeRef.current) {
        setRunErrors((current) => ({
          ...current,
          [run.runId]: cause instanceof Error ? cause.message : String(cause),
        }));
      }
    }
    if (mountedRef.current) removeBusy(key);
  };

  const resumeRun = async (run: WorkflowRun) => {
    const key = `resume:${run.runId}`;
    if (busy.has(key) || run.retired || !canResume || run.status !== "paused") return;
    if (
      (run.progress?.failed || run.pauses > 0) &&
      !(await requestConfirmDialog(
        gt(
          "Resume {title}? Completed steps are kept. Failed steps may repeat changes and incur costs.",
          { title: run.title },
        ),
      ))
    )
      return;
    if (!mountedRef.current) return;
    setRunErrors((current) => {
      if (!(run.runId in current)) return current;
      const next = { ...current };
      delete next[run.runId];
      return next;
    });
    addBusy(key);
    const result = await resume({ environmentId, input: { runId: run.runId } });
    if (!mountedRef.current) return;
    removeBusy(key);
    const failure = commandFailure(result, gt("Could not resume the run."));
    if (failure !== null) {
      setRunErrors((current) => ({ ...current, [run.runId]: failure }));
    }
  };

  const submitAnswer = async (question: WorkflowQuestion, choice: string, reason: string) => {
    const key = questionKey(question);
    if (busy.has(`answer:${key}`)) return;
    setAnswerErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    addBusy(`answer:${key}`);
    const result = await answer({
      environmentId,
      input: {
        runId: question.runId,
        name: question.name,
        choice,
        ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
      },
    });
    if (!mountedRef.current) return;
    removeBusy(`answer:${key}`);
    const failure = commandFailure(result, gt("Could not answer the question."));
    if (failure !== null) {
      setAnswerErrors((current) => ({ ...current, [key]: failure }));
      return;
    }
    setReasonDrafts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const choose = (question: WorkflowQuestion, choice: WorkflowQuestionChoice) => {
    const key = questionKey(question);
    const draft = reasonDrafts[key];
    const text = draft?.text ?? "";
    if (choice.requireReason) {
      if (draft?.choice === choice.value && text.trim() !== "") {
        void submitAnswer(question, choice.value, text);
        return;
      }
      setReasonDrafts((current) => ({
        ...current,
        [key]: {
          text,
          choice: choice.value,
          message:
            text.trim() === "" ? gt("{choice} needs a reason.", { choice: choice.value }) : null,
        },
      }));
      return;
    }
    void submitAnswer(question, choice.value, text);
  };

  const openReason = (question: WorkflowQuestion) => {
    const key = questionKey(question);
    setReasonDrafts((current) => {
      if (key in current) return current;
      return { ...current, [key]: { text: "", choice: null, message: null } };
    });
  };

  const changeReason = (question: WorkflowQuestion, value: string) => {
    const key = questionKey(question);
    setReasonDrafts((current) => {
      const draft = current[key] ?? { text: "", choice: null, message: null };
      return {
        ...current,
        [key]: {
          ...draft,
          text: value,
          message: value.trim() === "" ? draft.message : null,
        },
      };
    });
  };

  const sendRequired = (question: WorkflowQuestion) => {
    const key = questionKey(question);
    const draft = reasonDrafts[key];
    if (draft === undefined || draft.choice === null) return;
    if (draft.text.trim() === "") {
      setReasonDrafts((current) => {
        const currentDraft = current[key];
        if (currentDraft === undefined || currentDraft.choice === null) return current;
        return {
          ...current,
          [key]: {
            ...currentDraft,
            message: gt("{choice} needs a reason.", { choice: currentDraft.choice }),
          },
        };
      });
      return;
    }
    void submitAnswer(question, draft.choice, draft.text);
  };

  if (!firstTeam && workflows.length === 0 && loadError === null) return null;

  return (
    <section
      aria-label={gt("Workflow runs in this chat")}
      data-slot="workflow-chat-runs"
      className="min-w-0 space-y-2 bg-background"
    >
      {firstTeam && (
        <article className="max-h-28 min-w-0 overflow-y-auto overscroll-contain rounded-lg bg-card text-xs text-muted-foreground">
          {teamRuns.map((run) => (
            <Link
              key={run.runId}
              to="/workflows"
              search={{ env: environmentId, run: run.runId }}
              className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-3 py-1 hover:bg-accent focus-visible:outline-ring sm:min-h-8"
            >
              <UsersRoundIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="shrink-0">{runStatusBadge(run, gt).label}</span>
              <span dir="auto" className="min-w-0 flex-1 truncate text-foreground">
                {run.title || gt("Team")}
              </span>
              <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
            </Link>
          ))}
        </article>
      )}
      {workflows.length === 0 ? null : (
        <header className="flex min-w-0 items-center justify-end gap-2">
          {loading ? <Spinner size="xs" tone="muted" /> : null}
          <Link
            to="/workflows"
            search={{ env: environmentId }}
            className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {gt("Open Workflows")}
          </Link>
        </header>
      )}

      {loadError === null ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive-foreground">
          <p role="alert" className="flex min-w-0 flex-1 items-start gap-2">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              {loadError ||
                (mappedRuns.length === 0
                  ? gt("Could not load workflow runs for this chat.")
                  : gt("Could not refresh workflow runs."))}
            </span>
          </p>
          <Button size="xs" variant="outline" onClick={() => setReloadToken((token) => token + 1)}>
            <RefreshCwIcon />
            {gt("Try again")}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Dismiss error")}
            onClick={() => setLoadError(null)}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      )}

      {activeRuns.map((run) => {
        const progress = run.progress;
        const step = progress?.step ?? null;
        const runQuestions = openQuestions.filter((question) => question.runId === run.runId);
        const stopBusy = busy.has(`stop:${run.runId}`);
        const resumeBusy = busy.has(`resume:${run.runId}`);
        const runBusy = stopBusy || resumeBusy || busy.has(`pause:${run.runId}`);
        const error = runErrors[run.runId];
        const detail = run.pausePhase
          ? gt("Paused before {phase}", { phase: run.pausePhase })
          : run.pauseKind === "manual"
            ? gt("Paused by request")
            : run.pauseRequested
              ? gt("Active steps can finish. The run will pause before the next step.")
              : run.detail;
        const progressParts = [
          step === null ? null : gt("On {step}", { step: step.name.replaceAll(/[-_]/g, " ") }),
          progress === undefined ? null : gt("{done} finished", { done: progress.done }),
          progress === undefined || progress.failed === 0
            ? null
            : gt("{count} failed", { count: progress.failed }),
        ].filter((part): part is string => part !== null);
        const badge = runStatusBadge(run, gt);
        return (
          <article
            key={run.runId}
            aria-label={gt("Workflow run: {title}", {
              title: run.title.trim() === "" ? run.workflow : run.title,
            })}
            className="rounded-xl border bg-card p-3 shadow-xs"
          >
            <header className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant={badge.variant}>
                    {badge.label}
                  </Badge>
                  <h3 dir="auto" className="min-w-0 text-sm font-semibold break-words">
                    {run.title.trim() === "" ? run.workflow : run.title}
                  </h3>
                </div>
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  <WorkflowIcon aria-hidden className="size-3 shrink-0" />
                  <span dir="auto" className="min-w-0 break-words">
                    {run.workflow === TASK_TEAM_WORKFLOW ? gt("Team") : run.workflow}
                  </span>
                  {run.retired ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>{gt("its version is no longer registered")}</span>
                    </>
                  ) : null}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5 sm:shrink-0">
                {run.status !== "paused" && allowed && canResume ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={runBusy || run.pauseRequested || run.retired}
                    title={gt("Let active steps finish, then pause before the next step.")}
                    onClick={() => void pauseRun(run)}
                  >
                    <PauseIcon aria-hidden />
                    {run.pauseRequested ? gt("Pause requested") : gt("Pause")}
                  </Button>
                ) : null}
                {run.status === "paused" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={runBusy || !canResume || run.retired}
                    title={
                      canResume ? undefined : gt("You do not have permission to resume this run.")
                    }
                    onClick={() => void resumeRun(run)}
                  >
                    {resumeBusy ? <Spinner size="xs" /> : <PlayIcon />}
                    {gt("Resume")}
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={runBusy || !canCancel}
                  title={canCancel ? undefined : gt("You do not have permission to stop this run.")}
                  onClick={() => void stopRun(run)}
                >
                  {stopBusy ? <Spinner size="xs" /> : <SquareIcon className="fill-current" />}
                  {gt("Stop")}
                </Button>
              </div>
            </header>

            {run.subject === undefined ? null : (
              <div className="mt-1.5 min-w-0">
                <RunSubjectLink
                  run={run}
                  environmentId={environmentId}
                  currentThreadId={threadId}
                />
              </div>
            )}

            <div className="mt-2 flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              {progressParts.length === 0 ? (
                <span className="flex min-w-0 items-start gap-1.5">
                  {run.status === "running" ? <Spinner size="xs" tone="muted" /> : null}
                  <span className="min-w-0 break-words">
                    {detail === null || detail.trim() === ""
                      ? gt("Waiting for the first step.")
                      : detail}
                  </span>
                </span>
              ) : (
                <>
                  <span
                    role="status"
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
                  >
                    {step !== null && run.status === "running" ? (
                      <Spinner size="xs" tone="muted" />
                    ) : null}
                    {progressParts.map((part) => (
                      <span key={part} className="min-w-0 break-words">
                        {part}
                      </span>
                    ))}
                  </span>
                  {detail !== null && detail.trim() !== "" ? (
                    <p className="min-w-0 break-words">{detail}</p>
                  ) : null}
                </>
              )}
            </div>

            {runQuestions.length === 0 ? null : (
              <div className="mt-2.5 space-y-2">
                {runQuestions.map((question) => {
                  const key = questionKey(question);
                  const draft = reasonDrafts[key];
                  return (
                    <ChatQuestionCard
                      key={key}
                      question={question}
                      draft={draft}
                      busy={busy.has(`answer:${key}`)}
                      canAnswer={canAnswer}
                      error={answerErrors[key]}
                      environmentId={environmentId}
                      currentThreadId={threadId}
                      onChoose={(choice) => choose(question, choice)}
                      onOpenReason={() => openReason(question)}
                      onReasonChange={(value) => changeReason(question, value)}
                      onSendRequired={() => sendRequired(question)}
                    />
                  );
                })}
              </div>
            )}

            {error === undefined ? null : (
              <p
                role="alert"
                className="mt-2 flex items-start gap-1.5 text-xs text-destructive-foreground"
              >
                <CircleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </p>
            )}

            <footer className="mt-2 flex flex-wrap items-center justify-end gap-2">
              <Button
                size="xs"
                variant="outline"
                render={<Link to="/workflows" search={{ env: environmentId, run: run.runId }} />}
              >
                {gt("Open run")}
              </Button>
            </footer>
          </article>
        );
      })}

      {featuredRun === null ? null : (
        <WorkflowChatReport
          key={featuredRun.runId}
          run={featuredRun}
          environmentId={environmentId}
          currentThreadId={threadId}
          canRead={allowed}
        />
      )}

      {historyRuns.length === 0 ? null : (
        <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
          <div className="flex w-full min-w-0">
            <CollapsibleTrigger variant="review-heading" aria-expanded={historyOpen}>
              <ChevronRightIcon
                aria-hidden
                className={cn("size-3.5 shrink-0 transition-transform", historyOpen && "rotate-90")}
              />
              <span>{gt("History")}</span>
              <Badge size="sm" variant="outline">
                {historyRuns.length}
              </Badge>
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            {historyOpen ? (
              <div className="space-y-2 pt-1">
                {historyRuns.map((run) => (
                  <WorkflowChatReport
                    key={run.runId}
                    run={run}
                    environmentId={environmentId}
                    currentThreadId={threadId}
                    canRead={allowed}
                  />
                ))}
              </div>
            ) : null}
          </CollapsiblePanel>
        </Collapsible>
      )}
    </section>
  );
}

export default WorkflowChatRuns;
