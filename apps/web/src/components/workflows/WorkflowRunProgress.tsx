import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ThreadId,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  workflowRunState,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@t3tools/client-runtime/workflows";
import { Atom } from "effect/reactivity";
import { lazy, Suspense, useMemo } from "react";

import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { environmentThreadShells } from "../../state/threads";

const WorkflowActivity = lazy(() =>
  import("./WorkflowActivity").then((module) => ({ default: module.WorkflowActivity })),
);

const SLOTS = 8;
// Past this long without a change, a run that says it is working is worth a second look.
const QUIET_MS = 15 * 60_000;
const NO_THREAD_SHELL = Atom.make<EnvironmentThreadShell | null>(null);

function threadHeld(shell: EnvironmentThreadShell): boolean {
  return (
    shell.hasPendingUserInput ||
    shell.hasPendingApprovals ||
    shell.pendingSubagentRequest != null ||
    shell.runtime?.status === "queued" ||
    shell.blockedOnThreadWait === true ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
  );
}

const DOT_TONE: Record<WorkflowRunTone, string> = {
  input: "bg-warning border-warning",
  failed: "bg-destructive border-destructive",
  working: "bg-info border-info",
  quiet: "bg-muted-foreground border-muted-foreground",
  done: "bg-success border-success",
};
export const WORKFLOW_TONE_TEXT: Record<WorkflowRunTone, string> = {
  input: "text-warning-foreground",
  failed: "text-destructive-foreground",
  working: "text-foreground",
  quiet: "text-muted-foreground",
  done: "text-muted-foreground",
};

/** A run's steps as a fixed-width track: done ones filled, the one it is on ringed. */
export function WorkflowRunTrack({
  node,
  className,
}: {
  readonly node: WorkflowRunNode;
  readonly className?: string;
}) {
  const { t: m } = useTranslation();
  const { tone } = workflowRunState(node, m);
  const ended = node.run.endedAt !== null;
  const filled = Math.min(node.run.progress?.done ?? 0, ended ? SLOTS : SLOTS - 1);
  return (
    <span
      aria-hidden
      className={cn("relative flex w-14 shrink-0 items-center justify-between", className)}
    >
      <span className="absolute inset-x-0.5 top-1/2 h-px -translate-y-1/2 bg-border" />
      {Array.from({ length: SLOTS }, (_, index) => (
        <span
          key={index}
          className={cn(
            "relative rounded-full border",
            !ended && index === filled
              ? cn("size-2 bg-background bg-clip-content p-px ring-2", DOT_TONE[tone])
              : index < filled
                ? cn("size-1.5", ended ? DOT_TONE[tone] : "border-foreground/70 bg-foreground/70")
                : "size-1.5 border-border bg-background",
          )}
        />
      ))}
    </span>
  );
}

/**
 * What a run is doing, in a few words, and since when: the step it is on while it works, else its
 * state. The time is when that began, so a row says each age once.
 */
export function useWorkflowRunPhase(
  node: WorkflowRunNode,
  nowMs: number,
  environmentId: EnvironmentId,
): {
  readonly text: string;
  readonly tone: WorkflowRunTone;
  readonly since: string;
} {
  const { t: gt } = useTranslation();
  const { run } = node;
  const state = workflowRunState(node, gt);
  const ended = run.endedAt !== null;
  const step = run.progress?.step ?? null;
  // Only while it works: a queued or sleeping run says so, not the step it last ran.
  const onStep = !ended && step !== null && state.tone === "working";
  // Quiet since the run last changed or its current step began, whichever is later.
  const changedMs = Math.max(
    Date.parse(run.updatedAt),
    step === null ? 0 : Date.parse(step.startedAt),
  );
  const working = !ended && state.tone === "working";
  const thread = step?.thread ?? null;
  const threadRef =
    working && thread !== null
      ? scopeThreadRef(
          thread.environmentId == null ? environmentId : EnvironmentId.make(thread.environmentId),
          ThreadId.make(thread.threadId),
        )
      : null;
  const threadStalled = useAtomValue(
    threadRef === null ? NO_THREAD_SHELL : environmentThreadShells.threadShellAtom(threadRef),
    (shell) =>
      shell !== null &&
      !threadHeld(shell) &&
      nowMs - Math.max(changedMs, Date.parse(shell.updatedAt)) > QUIET_MS,
  );
  const stalled = working && (threadRef === null ? nowMs - changedMs > QUIET_MS : threadStalled);
  const text = onStep ? step.name.replaceAll(/[-_]/g, " ") : state.word;
  return {
    text: stalled ? `${text} · ${gt("may be stalled")}` : text,
    tone: stalled ? "input" : state.tone,
    since: ended ? (run.endedAt ?? run.updatedAt) : onStep ? step.startedAt : run.updatedAt,
  };
}

/**
 * A run's progress as an accessible summary, with its activity underneath. The bar counts every
 * step the run has taken so far; finished, failed and running steps each keep their own colour.
 */
export function WorkflowProgressView({
  environmentId,
  run,
  steps,
  onOpenThread,
  inspection,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
  readonly inspection?: WorkflowInspection | undefined;
}) {
  const { t: gt } = useTranslation();
  const total = steps.length;
  const done = steps.filter((step) => step.status === "completed").length;
  const failed = steps.filter((step) => step.status === "failed").length;
  const approvalCount = useMemo(
    () =>
      Atom.make((get) => {
        let count = 0;
        for (const step of steps) {
          if (step.status !== "running" || step.kind !== "agent" || !step.threadId) continue;
          const ref = scopeThreadRef(
            step.environmentId ? EnvironmentId.make(step.environmentId) : environmentId,
            ThreadId.make(step.threadId),
          );
          if (get(environmentThreadShells.quietThreadShellAtom(ref))?.hasPendingApprovals) count++;
        }
        return count;
      }),
    [environmentId, steps],
  );
  const approvals = useAtomValue(approvalCount);
  const running = steps.filter((step) => step.status === "running").length - approvals;
  const share = (count: number) => (total === 0 ? 0 : Math.min(100, (count / total) * 100));
  const summary = gt("{done} of {total} steps finished", { done, total });
  const detail = [
    summary,
    failed === 0 ? null : gt("{count} failed", { count: failed }),
    approvals === 0 ? null : gt("{count} awaiting approval", { count: approvals }),
    running === 0 ? null : gt("{count} running", { count: running }),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return (
    <div className="min-w-0 space-y-4">
      <section aria-label={gt("Run progress")} className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">{gt("Progress")}</h3>
          <p className="text-xs text-muted-foreground tabular-nums">{detail}</p>
        </div>
        {total === 0 ? (
          <p role="status" className="text-xs text-muted-foreground">
            {gt("No steps have run yet.")}
          </p>
        ) : (
          <div
            role="progressbar"
            aria-label={gt("Run progress")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-valuetext={detail}
            className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            {done === 0 ? null : (
              <span
                aria-hidden
                className="h-full bg-success transition-[width] motion-reduce:transition-none"
                style={{ width: `${share(done)}%` }}
              />
            )}
            {failed === 0 ? null : (
              <span
                aria-hidden
                className="h-full bg-destructive"
                style={{ width: `${share(failed)}%` }}
              />
            )}
            {approvals > 0 && (
              <span
                aria-hidden
                className="h-full bg-warning"
                style={{ width: `${share(approvals)}%` }}
              />
            )}
            {running === 0 ? null : (
              <span
                aria-hidden
                className="h-full bg-info"
                style={{ width: `${share(running)}%` }}
              />
            )}
          </div>
        )}
      </section>
      <Suspense
        fallback={
          <p role="status" className="text-xs text-muted-foreground">
            {gt("Loading activity…")}
          </p>
        }
      >
        <WorkflowActivity
          approvals={approvals}
          environmentId={environmentId}
          run={run}
          steps={steps}
          onOpenThread={onOpenThread}
          {...(inspection === undefined ? {} : { inspection })}
        />
      </Suspense>
    </div>
  );
}
