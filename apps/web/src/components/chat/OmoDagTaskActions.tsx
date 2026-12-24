import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  OmoDagGraphNode,
  OmoDagNodeState,
  OmoDagRun,
} from "@t3tools/client-runtime/state/omoDag";
import {
  ORCHESTRATION_V2_WORKFLOW_GRAPH_LIMITS,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import { subagentTaskObjective } from "@t3tools/shared/subagentTask";
import { CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useRef, useState } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { useQuietThreadProjection } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useThreadActionTurn } from "./useThreadActionTurn";

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

const PROMPT_ENCODER = new TextEncoder();
const PROMPT_BYTES_LIMIT = ORCHESTRATION_V2_WORKFLOW_GRAPH_LIMITS.promptBytes;
const INTERNAL_WORKPOOL_TEXT = /<\/?workpool\b|\/workpool:/i;
const TRUNCATION_MARKERS = /(?:\u2026|\[\s*truncated\s*\]|\[\s*omitted\s*\])\s*$/i;
const COMMAND_PREFIX = /^[/!]/u;

type TaskTextIssue = "missing" | "truncated" | "internal";

interface OriginalTaskText {
  readonly text: string | null;
  readonly issue: TaskTextIssue | null;
}

function isTerminalNodeState(state: OmoDagNodeState): boolean {
  return (
    state === "completed" || state === "failed" || state === "cancelled" || state === "skipped"
  );
}

function actionLabelForState(state: OmoDagNodeState, t: Translate): string | null {
  if (state === "failed") return t("Retry failed task");
  if (state === "completed") return t("Rerun completed task");
  if (state === "cancelled") return t("Rerun cancelled task");
  return null;
}

function readOriginalTaskText(prompt: string): OriginalTaskText {
  const raw = prompt.replace(/^\uFEFF/u, "");
  if (raw.trim().length === 0) return { text: null, issue: "missing" };
  if (
    PROMPT_ENCODER.encode(raw).byteLength >= PROMPT_BYTES_LIMIT ||
    TRUNCATION_MARKERS.test(raw.trimEnd())
  ) {
    return { text: null, issue: "truncated" };
  }
  const objective = subagentTaskObjective(raw);
  if (objective === null || INTERNAL_WORKPOOL_TEXT.test(objective)) {
    return { text: null, issue: "internal" };
  }
  return { text: objective, issue: null };
}

function resolveChildThreadId(
  projection: { readonly subagents: ReadonlyArray<OrchestrationV2Subagent> } | null | undefined,
  run: OmoDagRun,
  node: OmoDagGraphNode,
): ThreadId | undefined {
  const subagents = projection?.subagents ?? [];
  const matches: OrchestrationV2Subagent[] = [];
  if (node.subagentId !== undefined) {
    const bySubagent = subagents.find((subagent) => subagent.id === node.subagentId);
    if (bySubagent !== undefined) matches.push(bySubagent);
  }
  if (node.taskId !== undefined) {
    const byTask = subagents.find(
      (subagent) =>
        subagent.threadId === run.parentThreadId &&
        subagent.driver === run.driver &&
        subagent.providerInstanceId === run.providerInstanceId &&
        subagent.nativeTaskRef?.nativeId === node.taskId,
    );
    if (byTask !== undefined) matches.push(byTask);
  }
  for (const match of matches) {
    if (match.childThreadId !== null && match.childThreadId !== run.parentThreadId) {
      return match.childThreadId;
    }
  }
  return node.childThreadId !== undefined && node.childThreadId !== run.parentThreadId
    ? node.childThreadId
    : undefined;
}

function diagnosticSummary(run: OmoDagRun, node: OmoDagGraphNode, t: Translate): string {
  const label = node.label.trim().length === 0 ? node.id : node.label;
  const lines = [
    t("Run: {name} ({runId})", { name: run.name, runId: run.runId }),
    t("Graph: {id}", { id: run.id }),
    t("Node: {label} ({nodeId})", { label, nodeId: node.id }),
    t("State: {state}", { state: node.state }),
    t("Attempt: {count}", { count: node.attempt }),
    t("Driver: {driver}", { driver: run.driver }),
    t("Provider instance: {provider}", { provider: run.providerInstanceId }),
    t("Parent thread: {threadId}", { threadId: run.parentThreadId }),
  ];
  if (node.lastError === undefined) {
    lines.push(t("Error: Not reported"));
  } else {
    lines.push(
      t("Error ({code}): {message}", {
        code: node.lastError.code,
        message: node.lastError.message,
      }),
    );
  }
  return lines.join("\n");
}

function draftGuard(draft: string, original: OriginalTaskText, t: Translate): string | null {
  const trimmed = draft.trim();
  if (trimmed.length === 0) {
    if (original.issue === "truncated") {
      return t(
        "The original task text is truncated. Enter the complete task before starting a new turn.",
      );
    }
    if (original.issue === "internal") {
      return t(
        "The original task contains internal workpool markup. Enter the task before starting a new turn.",
      );
    }
    if (original.issue === "missing") {
      return t("The original task text is missing. Enter the task before starting a new turn.");
    }
    return t("Enter the task before starting a new turn.");
  }
  if (COMMAND_PREFIX.test(trimmed)) {
    return t("This prompt would run a slash command or shell command. Describe the task instead.");
  }
  if (INTERNAL_WORKPOOL_TEXT.test(draft)) {
    return t("Remove internal workpool markup before starting a new turn.");
  }
  return null;
}

export function OmoDagTaskActions({
  environmentId,
  run,
  node,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: OmoDagRun;
  readonly node: OmoDagGraphNode;
}) {
  const { t } = useTranslation();
  const turn = useThreadActionTurn(environmentId, run.parentThreadId);
  const parentStructure = useQuietThreadProjection(
    scopeThreadRef(environmentId, run.parentThreadId),
  );
  const parentThread =
    parentStructure?.environmentId === environmentId &&
    parentStructure.projection.thread.id === run.parentThreadId
      ? parentStructure.projection.thread
      : null;
  const resolvedChildThreadId = resolveChildThreadId(parentStructure?.projection, run, node);
  const childStructure = useQuietThreadProjection(
    resolvedChildThreadId === undefined
      ? null
      : scopeThreadRef(environmentId, resolvedChildThreadId),
  );
  const childThread =
    resolvedChildThreadId !== undefined &&
    childStructure?.environmentId === environmentId &&
    childStructure.projection.thread.id === resolvedChildThreadId
      ? childStructure.projection.thread
      : null;
  const original = readOriginalTaskText(node.prompt);
  const summary = diagnosticSummary(run, node, t);
  const failureContext = node.state === "failed" || node.lastError !== undefined;
  const initialDraft =
    original.text === null
      ? ""
      : failureContext
        ? `${original.text}\n\n${t("Previous attempt context:")}\n${summary}`
        : original.text;
  const identity = [
    environmentId,
    run.id,
    node.id,
    node.attempt,
    node.state,
    node.prompt,
    original.text ?? "",
    original.issue ?? "",
    summary,
  ].join("\u0000");
  const [draftState, setDraftState] = useState({ identity, text: initialDraft });
  const draft = draftState.identity === identity ? draftState.text : initialDraft;
  const [confirmState, setConfirmState] = useState({ identity, confirmed: false });
  const confirmed = confirmState.identity === identity && confirmState.confirmed;
  const [feedbackState, setFeedbackState] = useState<{
    readonly identity: string;
    readonly text: string;
    readonly error: boolean;
  } | null>(null);
  const feedback = feedbackState?.identity === identity ? feedbackState : null;
  const [errorState, setErrorState] = useState<{
    readonly identity: string;
    readonly text: string;
  } | null>(null);
  const localError = errorState?.identity === identity ? errorState.text : null;
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const terminal = isTerminalNodeState(node.state);
  const action = terminal ? actionLabelForState(node.state, t) : null;
  const providerMismatch =
    (parentThread !== null && parentThread.providerInstanceId !== run.providerInstanceId) ||
    (childThread !== null && childThread.providerInstanceId !== run.providerInstanceId);
  const branchMismatch =
    parentThread !== null &&
    childThread !== null &&
    (childThread.branch !== null || parentThread.branch !== null) &&
    childThread.branch !== parentThread.branch;
  const mismatchMessage = providerMismatch
    ? t(
        "This task's original context used a different provider ({provider}). Start a new turn from a thread on that provider.",
        { provider: run.providerInstanceId },
      )
    : branchMismatch
      ? t(
          "This task's original context used a different branch. Switch to its branch before starting a new turn.",
        )
      : null;
  const guard = draftGuard(draft, original, t);
  const turnBlocked = sending
    ? null
    : !turn.canStart
      ? (turn.error ?? t("A new turn cannot start in this thread right now."))
      : turn.busy
        ? t("Wait for the current turn to finish before starting another.")
        : null;
  const primaryError =
    localError !== null
      ? (turn.error ?? localError)
      : guard !== null
        ? guard
        : mismatchMessage !== null
          ? mismatchMessage
          : turnBlocked;
  const startDisabled =
    sending ||
    turn.busy ||
    action === null ||
    !confirmed ||
    guard !== null ||
    mismatchMessage !== null ||
    !turn.canStart;

  const copy = async (text: string, success: string, failure: string) => {
    setErrorState(null);
    try {
      const copied = await writeTextToClipboard(text, "task context");
      setFeedbackState({
        identity,
        text: copied ? success : failure,
        error: !copied,
      });
    } catch {
      setFeedbackState({ identity, text: failure, error: true });
    }
  };

  const copyOriginal = () => {
    if (original.text === null) return;
    void copy(
      original.text,
      t("Copied original assignment."),
      t("Could not copy the original assignment."),
    );
  };

  const copySummary = () => {
    void copy(summary, t("Copied failure summary."), t("Could not copy the failure summary."));
  };

  const start = async () => {
    if (
      sendingRef.current ||
      sending ||
      turn.busy ||
      !turn.canStart ||
      action === null ||
      !confirmed ||
      guard !== null ||
      mismatchMessage !== null
    ) {
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setErrorState(null);
    setFeedbackState(null);
    await (async () => {
      const started = await turn.start(draft);
      if (!started) {
        setErrorState({ identity, text: t("Could not start a new turn.") });
        return;
      }
      setConfirmState({ identity, confirmed: false });
      setFeedbackState({ identity, text: t("Started a separate new turn."), error: false });
    })()
      .catch(() => {
        setErrorState({ identity, text: t("Could not start a new turn.") });
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  };

  if (!terminal) {
    return (
      <section
        aria-label={t("Task actions")}
        className="min-w-0 space-y-1.5 rounded-md border border-border/60 bg-muted/15 p-2 text-xs"
        data-omo-dag-task-actions
        data-state={node.state}
      >
        <h4 className="text-2xs font-medium text-muted-foreground">{t("Task actions")}</h4>
        <p className="min-w-0 text-2xs text-muted-foreground">
          {node.state === "running"
            ? t("This task is running. Retry is available after it finishes.")
            : t("This task has not finished. Retry is available after it finishes.")}
        </p>
      </section>
    );
  }

  const transcriptLink =
    resolvedChildThreadId === undefined ? null : (
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(environmentId, resolvedChildThreadId))}
        className="inline-flex min-w-0 items-center gap-1 text-2xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-omo-dag-task-transcript
      >
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{t("Open task transcript")}</span>
      </Link>
    );

  return (
    <section
      aria-label={t("Task actions")}
      className="min-w-0 space-y-2 rounded-md border border-border/60 bg-muted/15 p-2 text-xs"
      data-omo-dag-task-actions
      data-state={node.state}
    >
      <h4 className="text-2xs font-medium text-muted-foreground">{t("Task actions")}</h4>
      <p className="min-w-0 text-2xs text-muted-foreground">
        {t(
          "This starts a separate new turn in the parent thread. It does not retry the original worker, pool item, or native task.",
        )}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={original.text === null}
          data-omo-dag-copy-assignment
          onClick={copyOriginal}
        >
          <CopyIcon aria-hidden />
          {t("Copy original assignment")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-omo-dag-copy-summary
          onClick={copySummary}
        >
          <CopyIcon aria-hidden />
          {t("Copy failure summary")}
        </Button>
      </div>
      {transcriptLink}
      <div className="min-w-0 rounded border border-border/50 bg-background/60 p-1.5">
        <p className="text-2xs font-medium text-muted-foreground">{t("Diagnostic summary")}</p>
        <p
          className="mt-0.5 min-w-0 text-2xs whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]"
          data-omo-dag-task-diagnostic
        >
          {summary}
        </p>
      </div>
      {action === null ? (
        <p className="min-w-0 text-2xs text-muted-foreground">
          {t("Skipped tasks cannot be retried from here.")}
        </p>
      ) : (
        <>
          <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
            <span>{t("New turn prompt")}</span>
            <Textarea
              size="sm"
              aria-label={t("New turn prompt")}
              data-omo-dag-task-prompt
              value={draft}
              disabled={sending}
              onChange={(event) => {
                setDraftState({ identity, text: event.target.value });
                setConfirmState({ identity, confirmed: false });
                setErrorState(null);
              }}
            />
          </label>
          <label className="flex min-w-0 items-start gap-1.5 text-2xs text-muted-foreground">
            <input
              type="checkbox"
              className="mt-0.5 shrink-0"
              aria-label={t("Confirm separate new turn")}
              data-omo-dag-confirm
              checked={confirmed}
              disabled={sending || turn.busy}
              onChange={(event) => {
                setConfirmState({ identity, confirmed: event.target.checked });
                setErrorState(null);
              }}
            />
            <span>
              {t(
                "I understand this starts a separate new turn in this thread, not a retry of the original worker.",
              )}
            </span>
          </label>
          {primaryError !== null ? (
            <p
              role="alert"
              className="min-w-0 text-2xs break-words text-destructive"
              data-omo-dag-task-guard
            >
              {primaryError}
            </p>
          ) : null}
          {primaryError === null && !confirmed ? (
            <p className="min-w-0 text-2xs text-muted-foreground">
              {t("Confirm that this starts a separate new turn before continuing.")}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              disabled={startDisabled}
              data-omo-dag-task-start
              onClick={() => void start()}
            >
              {sending ? t("Starting new turn…") : action}
            </Button>
          </div>
        </>
      )}
      {feedback !== null ? (
        <p
          role={feedback.error ? "alert" : "status"}
          className={
            feedback.error
              ? "min-w-0 text-2xs break-words text-destructive"
              : "min-w-0 text-2xs break-words text-muted-foreground"
          }
          data-omo-dag-task-feedback
        >
          {feedback.text}
        </p>
      ) : null}
    </section>
  );
}
