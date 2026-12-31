import { useAtomValue } from "@effect/atom-react";
import { workflowRunState } from "@t3tools/client-runtime/workflows";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  summarizeThreadUsage,
  type ThreadUsageAmount,
  type TurnUsageSummary,
} from "@t3tools/client-runtime/state/thread-usage";
import {
  EnvironmentId,
  TASK_TEAM_WORKFLOW,
  ThreadId,
  type ScopedThreadRef,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import { formatWorkflowDuration } from "@t3tools/shared/orchestrationTiming";
import {
  ArrowUpRightIcon,
  BotIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import {
  useQuietThreadProjection,
  useQuietThreadShellSelector,
  useThreadModelSelection,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { formatThreadUsageCost, formatThreadUsageTokens } from "../chat/ThreadUsageAmount";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RunUsageSummary } from "./RunUsageSummary";
import {
  deriveWorkflowActivity,
  deriveWorkflowThreadOperation,
  type WorkflowActivityPhase,
  type WorkflowActivityStep,
  type WorkflowThreadOperation,
} from "./workflowActivity.logic";
import { workflowModelName } from "./workflowModelName";
import {
  countWorkflowExecution,
  selectWorkflowAgentLiveState,
  workflowWaitLabel,
  type WorkflowAgentLiveState,
  type WorkflowStepExecutionState,
} from "./workflowProgress.logic";

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

type BadgeTone = "error" | "info" | "outline" | "success" | "warning";

type AgentLiveState = WorkflowAgentLiveState;

const EMPTY_EXPANDED: ReadonlySet<string> = new Set<string>();
const MAX_VISIBLE_FILES = 6;

const useWorkflowAgentThreadState = (
  environmentId: EnvironmentId,
  thread: WorkflowActivityStep["thread"],
): {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadEnvironmentId: EnvironmentId;
  readonly model: string | null;
  readonly liveState: AgentLiveState;
} => {
  const threadEnvironmentId =
    thread === null || thread.environmentId === null
      ? environmentId
      : EnvironmentId.make(thread.environmentId);
  const threadRef =
    thread === null ? null : scopeThreadRef(threadEnvironmentId, ThreadId.make(thread.threadId));
  const modelSelection = useThreadModelSelection(threadRef);
  const liveState = useQuietThreadShellSelector(threadRef, selectWorkflowAgentLiveState);
  const modelSlug = modelSelection?.model;
  return {
    threadRef,
    threadEnvironmentId,
    model: workflowModelName(modelSlug),
    liveState,
  };
};

const liveStateLabel = (state: AgentLiveState, gt: Translate): string => {
  switch (state) {
    case "input":
      return gt("Asks you");
    case "approval":
      return gt("Waiting for your approval");
    case "starting":
      return gt("Starting");
    case "queued":
      return gt("Queued");
    case "waiting":
      return gt("Waiting");
    case "working":
      return gt("Working");
    case "failed":
      return gt("Failed");
    case "background":
      return gt("Running in background");
    case "idle":
      return gt("Idle");
    case "unavailable":
      return gt("Status unavailable");
  }
};

const liveStateDot = (state: AgentLiveState): string => {
  switch (state) {
    case "input":
    case "approval":
      return "bg-warning";
    case "starting":
    case "queued":
    case "waiting":
      return "bg-muted-foreground";
    case "working":
    case "background":
      return "bg-info";
    case "failed":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/60";
  }
};

const formatDurationText = (ms: number | null, active: boolean, gt: Translate): string => {
  if (ms === null) return gt("Unknown");
  const duration = formatWorkflowDuration(ms, gt);
  return active ? gt("{duration} elapsed", { duration }) : gt("Took {duration}", { duration });
};

const stepStatusLabel = (item: WorkflowActivityStep, gt: Translate): string => {
  if (item.failed) return gt("Failed");
  if (!item.active && item.step.status === "running") return gt("Stopped");
  switch (item.execution) {
    case "approval":
      return gt("Awaiting approval");
    case "waiting":
      return gt("Waiting");
    case "queued":
      return gt("Queued");
    case "running":
      return gt("Running");
    case null:
      return gt("Done");
  }
};

const stepStatusTone = (item: WorkflowActivityStep): BadgeTone => {
  if (item.failed) return "error";
  if (!item.active && item.step.status === "running") return "outline";
  switch (item.execution) {
    case "approval":
    case "queued":
    case "waiting":
      return "warning";
    case "running":
      return "info";
    case null:
      return "success";
  }
};

const stepStatusDot = (item: WorkflowActivityStep): string => {
  if (item.failed) return "bg-destructive";
  if (!item.active && item.step.status === "running") return "bg-muted-foreground";
  switch (item.execution) {
    case "approval":
    case "queued":
      return "bg-warning";
    case "waiting":
      return "bg-muted-foreground";
    case "running":
      return "bg-info";
    case null:
      return "bg-success";
  }
};

const kindLabel = (kind: WorkflowStep["kind"], gt: Translate): string => {
  switch (kind) {
    case "agent":
      return gt("Agent");
    case "ask":
      return gt("Question");
    case "queue":
      return gt("Queue");
    case "sleep":
      return gt("Sleep");
    case "wait":
      return gt("Wait");
    case "step":
      return gt("Step");
  }
};

const queueLabelOf = (item: WorkflowActivityStep, gt: Translate): string | null => {
  if (!item.queued) return null;
  return item.queueAhead === null || item.queueAhead === 0
    ? gt("Queued · next in line")
    : gt("Queued · {count} ahead", { count: item.queueAhead });
};

const sleepWakeLabel = (
  item: WorkflowActivityStep,
  nowMs: number,
  gt: Translate,
): string | null => {
  if (!item.active || item.step.kind !== "sleep" || item.step.detail === null) return null;
  const wakeMs = Date.parse(item.step.detail);
  if (!Number.isFinite(wakeMs)) return null;
  if (wakeMs <= nowMs) return gt("About to wake");
  return gt("Wakes in {duration}", {
    duration: formatWorkflowDuration(wakeMs - nowMs, gt),
  });
};

const runStatusMeta = (
  status: WorkflowRun["status"],
  gt: Translate,
): { readonly label: string; readonly tone: BadgeTone } => {
  switch (status) {
    case "running":
      return { label: gt("Running"), tone: "info" };
    case "waiting":
      return { label: gt("Waiting"), tone: "warning" };
    case "paused":
      return { label: gt("Paused"), tone: "warning" };
    case "completed":
      return { label: gt("Completed"), tone: "success" };
    case "stopped":
      return { label: gt("Stopped"), tone: "outline" };
    case "skipped":
      return { label: gt("Skipped"), tone: "outline" };
    case "cancelled":
      return { label: gt("Cancelled"), tone: "outline" };
  }
};

const phaseStatusMeta = (
  phase: WorkflowActivityPhase,
  gt: Translate,
): { readonly label: string; readonly tone: BadgeTone } => {
  if (phase.failed > 0) return { label: gt("Failed"), tone: "error" };
  if (phase.running > 0) return { label: gt("Running"), tone: "info" };
  if (phase.total > 0 && phase.completed === phase.total) {
    return { label: gt("Done"), tone: "success" };
  }
  if (phase.approvals > 0) return { label: gt("Awaiting approval"), tone: "warning" };
  if (phase.waiting > 0) return { label: gt("Waiting"), tone: "warning" };
  if (phase.queued > 0) return { label: gt("Queued"), tone: "warning" };
  return { label: gt("Pending"), tone: "outline" };
};

const operationActionText = (operation: WorkflowThreadOperation, gt: Translate): string => {
  switch (operation.action) {
    case "editing":
      return gt("Editing");
    case "creating":
      return gt("Creating");
    case "deleting":
      return gt("Deleting");
    case "moving":
      return gt("Moving");
    case "reading":
      return gt("Reading");
    case "writing":
      return gt("Writing");
    case "running":
      return gt("Running");
    case "searching":
      return gt("Searching");
    case "thinking":
      return gt("Thinking");
    case "responding":
      return gt("Writing a response");
    case "using":
      return gt("Using {tool}", { tool: operation.target ?? gt("tool") });
    case "working":
      return gt("Working");
    case "asking":
      return gt("Asks you");
    case "approving":
      return gt("Waiting for your approval");
    case "waiting":
      return gt("Waiting");
  }
};

const usageTokensText = (
  amount: ThreadUsageAmount | null,
  locale: string | undefined,
  gt: Translate,
): string =>
  amount?.tokens === null || amount?.tokens === undefined
    ? gt("Unknown")
    : formatThreadUsageTokens(amount.tokens, locale);

const usageCostText = (amount: ThreadUsageAmount | null, gt: Translate): string => {
  if (amount === null || amount.costUsd === null) return gt("Unknown");
  return `${amount.estimated ? "≈" : ""}${formatThreadUsageCost(amount.costUsd)}`;
};

type UsageCostSource = "estimated" | "reported";

interface StepCostDisplay {
  readonly text: string;
  readonly source: UsageCostSource | null;
}

const stepCostDisplay = (amount: TurnUsageSummary | null, gt: Translate): StepCostDisplay => {
  if (amount !== null && amount.costUsd !== null) {
    return { text: `≈${formatThreadUsageCost(amount.costUsd)}`, source: "estimated" };
  }
  if (amount !== null && amount.reportedCostUsd !== null) {
    return { text: formatThreadUsageCost(amount.reportedCostUsd), source: "reported" };
  }
  return { text: gt("Unknown"), source: null };
};

function UsageFlags({
  partial,
  estimated,
}: {
  readonly partial: boolean;
  readonly estimated: boolean;
}) {
  const { t: gt } = useTranslation();
  return (
    <>
      {partial ? (
        <Badge size="sm" variant="warning">
          {gt("Partial")}
        </Badge>
      ) : null}
      {estimated ? (
        <Badge size="sm" variant="outline">
          {gt("Estimated")}
        </Badge>
      ) : null}
    </>
  );
}

function AgentUsageAtAGlance({ item }: { readonly item: WorkflowActivityStep }) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const amount = item.usage?.amount ?? null;
  const cost = stepCostDisplay(amount, gt);
  const model = workflowModelName(item.usage?.model) ?? gt("Model unknown");
  return (
    <span
      data-workflow-agent-usage
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      <span className="inline-flex min-w-0 items-start gap-1">
        <BotIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words" title={model}>
          {model}
        </span>
      </span>
      <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
        {gt("Tokens")}
        <span className="font-medium text-foreground">{usageTokensText(amount, locale, gt)}</span>
      </span>
      <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
        {gt("Cost")}
        <span className="font-medium text-foreground">{cost.text}</span>
        {cost.source === null ? null : (
          <span className="text-muted-foreground">
            {cost.source === "estimated" ? gt("Configured estimate") : gt("Agent reported")}
          </span>
        )}
      </span>
      <UsageFlags partial={amount?.partial === true} estimated={cost.source === "estimated"} />
    </span>
  );
}

const operationFallback = (
  item: WorkflowActivityStep,
  liveState: AgentLiveState,
  gt: Translate,
): string => {
  if (!item.active) return item.failed ? gt("No active operation") : gt("Finished");
  if (liveState === "input") return gt("Asks you");
  if (liveState === "approval") return gt("Waiting for your approval");
  if (liveState === "starting") return gt("Starting");
  if (liveState === "queued") return gt("Queued");
  if (liveState === "waiting") return gt("Waiting");
  if (liveState === "working") return gt("Working");
  if (liveState === "failed") return gt("Failed");
  if (liveState === "background") return gt("Running in background");
  return gt("Current operation unavailable");
};

function Metric({
  label,
  value,
  tone = "default",
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: "default" | "failed" | "warning" | "info";
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-baseline justify-between gap-2 px-2.5 py-1.5",
        tone === "failed" ? "bg-destructive/5" : "bg-background",
      )}
    >
      <dt className="min-w-0 truncate text-2xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "shrink-0 text-sm font-semibold tabular-nums",
          tone === "failed"
            ? "text-destructive-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : tone === "info"
                ? "text-info-foreground"
                : "text-foreground",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function StepMembershipRow({
  item,
  nowMs,
}: {
  readonly item: WorkflowActivityStep;
  readonly nowMs: number;
}) {
  const { t: gt } = useTranslation();
  const queue = queueLabelOf(item, gt);
  const wake = sleepWakeLabel(item, nowMs, gt);
  return (
    <li className="flex min-w-0 items-start gap-2 text-xs">
      <span
        aria-hidden
        className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", stepStatusDot(item))}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span
            className={cn(
              "min-w-0 break-words",
              item.failed
                ? "text-destructive-foreground"
                : item.active
                  ? "font-medium text-foreground"
                  : "text-foreground/85",
            )}
          >
            {item.step.name}
          </span>
          {item.step.kind === "agent" || item.step.kind === "step" ? null : (
            <span className="text-muted-foreground">{kindLabel(item.step.kind, gt)}</span>
          )}
          {item.failed ? <span className="text-destructive-foreground">{gt("Failed")}</span> : null}
          {queue === null ? null : <span className="text-warning-foreground">{queue}</span>}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
          {wake === null ? (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <ClockIcon aria-hidden className="size-3 shrink-0" />
              {formatDurationText(item.elapsedMs, item.active, gt)}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 tabular-nums text-warning-foreground">
              <ClockIcon aria-hidden className="size-3 shrink-0" />
              {wake}
            </span>
          )}
          {item.step.kind === "agent" ? null : (
            <span>{gt("Attempts: {count}", { count: item.attempts })}</span>
          )}
        </span>
        {item.failed && item.step.detail !== null && item.step.kind !== "agent" ? (
          <span className="mt-1 block break-words whitespace-pre-wrap text-destructive-foreground">
            {item.step.detail}
          </span>
        ) : null}
      </span>
    </li>
  );
}

function PhaseCard({
  phase,
  nowMs,
}: {
  readonly phase: WorkflowActivityPhase;
  readonly nowMs: number;
}) {
  const { t: gt } = useTranslation();
  const meta = phaseStatusMeta(phase, gt);
  const percent =
    phase.total === 0
      ? 0
      : Math.max(0, Math.min(100, Math.round((phase.completed / phase.total) * 100)));
  const working = phase.running > 0;
  const active = phase.steps.some((item) => item.active);
  const toneClass =
    phase.failed > 0
      ? "border-destructive/35 bg-destructive/4"
      : working
        ? "border-info/35 bg-info/4"
        : phase.total > 0 && phase.completed === phase.total
          ? "border-success/30 bg-success/4"
          : "border-border/70 bg-card/40";
  const barClass =
    phase.failed > 0
      ? "bg-destructive"
      : working
        ? "bg-info"
        : phase.total > 0 && phase.completed === phase.total
          ? "bg-success"
          : "bg-muted-foreground/40";
  return (
    <article
      data-workflow-phase={phase.name}
      className={cn("min-w-0 rounded-lg border p-3", toneClass)}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="break-words text-sm font-semibold text-foreground" title={phase.name}>
            {phase.name}
          </h4>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {phase.total === 0
              ? gt("No steps")
              : gt("{done} of {total} done", { done: phase.completed, total: phase.total })}
          </p>
        </div>
        <Badge size="sm" variant={meta.tone}>
          {phase.failed > 0 ? <CircleAlertIcon aria-hidden /> : null}
          {meta.label}
        </Badge>
      </div>
      <div
        role="progressbar"
        aria-label={gt("{phase} progress", { phase: phase.name })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full rounded-full", barClass)} style={{ width: `${percent}%` }} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1 tabular-nums">
          <ClockIcon aria-hidden className="size-3 shrink-0" />
          {formatDurationText(phase.elapsedMs, active, gt)}
        </span>
        {phase.failed > 0 ? (
          <span className="text-destructive-foreground">
            {gt("{count} failed", { count: phase.failed })}
          </span>
        ) : null}
        {phase.approvals > 0 ? (
          <span className="text-warning-foreground">
            {gt("{count} awaiting approval", { count: phase.approvals })}
          </span>
        ) : null}
        {phase.queued > 0 ? (
          <span className="text-warning-foreground">
            {phase.queued === 1
              ? gt("1 step queued")
              : gt("{count} steps queued", { count: phase.queued })}
          </span>
        ) : null}
        {phase.waiting > 0 ? (
          <span className="text-muted-foreground">
            {phase.waiting === 1
              ? gt("1 step waiting")
              : gt("{count} steps waiting", { count: phase.waiting })}
          </span>
        ) : null}
        <span className="tabular-nums">{gt("Attempts: {count}", { count: phase.attempts })}</span>
        {phase.activeStep === null ? null : (
          <span className="min-w-0 basis-full break-words @md/activity:basis-auto @md/activity:truncate">
            {gt("Now: {step}", { step: phase.activeStep.step.name })}
          </span>
        )}
      </div>
      {phase.steps.length === 0 ? (
        <p className="mt-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
          {gt("No steps in this phase yet.")}
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
          {phase.steps.map((item) => (
            <StepMembershipRow key={item.key} item={item} nowMs={nowMs} />
          ))}
        </ul>
      )}
    </article>
  );
}

function ParallelAgentPill({
  environmentId,
  item,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkflowActivityStep;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
}) {
  const { t: gt } = useTranslation();
  const { threadRef, model, liveState } = useWorkflowAgentThreadState(environmentId, item.thread);
  const structure = useQuietThreadProjection(threadRef);
  const operation = deriveWorkflowThreadOperation(structure?.projection ?? null);
  const operationTarget =
    operation === null || operation.action === "using"
      ? null
      : (operation.target ?? operation.files[0] ?? null);
  const usageModel = workflowModelName(item.usage?.model);
  const displayModel = usageModel ?? model;
  const displayModelText = displayModel ?? gt("Model unknown");
  const queue = queueLabelOf(item, gt);
  const duration =
    item.elapsedMs === null ? gt("Unknown") : formatWorkflowDuration(item.elapsedMs, gt);
  return (
    <li className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/70 bg-background/75 px-2 py-1.5 text-xs @md/activity:flex-initial @md/activity:basis-auto">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", liveStateDot(liveState))} />
      <span
        className="min-w-0 max-w-[14rem] truncate font-medium text-foreground"
        title={item.step.name}
      >
        {item.step.name}
      </span>
      <span className="min-w-0 break-words text-muted-foreground" title={displayModelText}>
        {displayModelText}
      </span>
      <span
        className={cn(
          "text-xs",
          liveState === "failed"
            ? "font-medium text-destructive-foreground"
            : liveState === "input" || liveState === "approval"
              ? "font-medium text-warning-foreground"
              : liveState === "working" || liveState === "background"
                ? "text-info-foreground"
                : "text-muted-foreground",
        )}
      >
        {liveStateLabel(liveState, gt)}
      </span>
      {operation === null ? null : (
        <span
          data-workflow-operation
          className="flex min-w-0 max-w-full basis-full items-center gap-1 text-muted-foreground @md/activity:max-w-[18rem] @md/activity:basis-auto"
          title={operationTarget ?? undefined}
        >
          {operationActionText(operation, gt) !== liveStateLabel(liveState, gt) && (
            <span className="shrink-0 font-medium text-foreground">
              {operationActionText(operation, gt)}
            </span>
          )}
          {operationTarget === null ? null : (
            <span className="min-w-0 truncate">{operationTarget}</span>
          )}
        </span>
      )}
      {queue === null ? null : <span className="text-warning-foreground">{queue}</span>}
      {item.attempts > 1 ? (
        <span className="text-muted-foreground tabular-nums">
          {gt("Attempts: {count}", { count: item.attempts })}
        </span>
      ) : null}
      <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
        <ClockIcon aria-hidden className="size-3 shrink-0" />
        {duration}
      </span>
      {item.thread === null ? null : (
        <Button
          size="micro"
          variant="ghost-muted"
          title={gt("Open thread for {name}", { name: item.step.name })}
          onClick={() => item.thread !== null && onOpenThread(item.thread)}
        >
          {gt("Thread")}
          <ArrowUpRightIcon />
        </Button>
      )}
    </li>
  );
}

function LiveParallelOverview({
  environmentId,
  agents,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<WorkflowActivityStep>;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
}) {
  const { t: gt } = useTranslation();
  if (agents.length === 0) return null;
  const { approvals, queued, waiting, running } = countWorkflowExecution(
    agents.map((item) => item.execution),
  );
  return (
    <section
      aria-label={gt("Live agent overview")}
      data-workflow-live-overview
      className={cn(
        "rounded-lg border p-2.5",
        running === 0
          ? "border-warning/40 bg-warning/8"
          : "border-info/40 bg-info/8 dark:bg-info/12",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {approvals > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-warning-foreground">
            <span aria-hidden className="size-2 rounded-full bg-warning" />
            {gt("{count} awaiting approval", { count: approvals })}
          </span>
        )}
        {queued > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-warning-foreground">
            <span aria-hidden className="size-2 rounded-full bg-muted-foreground" />
            {queued === 1 ? gt("1 agent queued") : gt("{count} agents queued", { count: queued })}
          </span>
        )}
        {waiting > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <span aria-hidden className="size-2 rounded-full bg-muted-foreground" />
            {waiting === 1
              ? gt("1 agent waiting")
              : gt("{count} agents waiting", { count: waiting })}
          </span>
        )}
        {running > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-info-foreground">
            <span aria-hidden className="size-2 rounded-full bg-info" />
            {running === 1
              ? gt("1 agent running")
              : gt("{count} agents running in parallel", { count: running })}
          </span>
        )}
      </div>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {agents.map((item) => (
          <ParallelAgentPill
            key={item.key}
            environmentId={environmentId}
            item={item}
            onOpenThread={onOpenThread}
          />
        ))}
      </ul>
    </section>
  );
}

function ExpandedAgentDetail({
  item,
  threadRef,
  threadEnvironmentId,
  liveState,
}: {
  readonly item: WorkflowActivityStep;
  readonly threadRef: ScopedThreadRef | null;
  readonly threadEnvironmentId: EnvironmentId;
  readonly liveState: AgentLiveState;
}) {
  const { t: gt } = useTranslation();
  const locale = useFormattingLocale();
  const structure = useQuietThreadProjection(threadRef);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(threadEnvironmentId));
  const projection = structure?.projection ?? null;
  const operation = deriveWorkflowThreadOperation(projection);
  const threadTotal = projection === null ? null : summarizeThreadUsage(projection, settings).total;
  const stepAmount = item.usage?.amount ?? null;
  const stepCost = stepCostDisplay(stepAmount, gt);
  const files = operation?.files ?? [];
  const visibleFiles = files.slice(0, MAX_VISIBLE_FILES);
  const hiddenFiles = files.length - visibleFiles.length;
  const fallbackText = operationFallback(item, liveState, gt);
  return (
    <div data-workflow-agent-detail={item.key} className="grid gap-2.5 @md/activity:grid-cols-2">
      <section className="min-w-0 space-y-1.5 rounded-md border border-border/60 bg-background/50 p-2.5">
        <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {gt("Current operation")}
        </h4>
        {operation === null ? (
          <p className="break-words text-sm text-muted-foreground">{fallbackText}</p>
        ) : (
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-sm">
            <span className="font-medium text-foreground">
              {operationActionText(operation, gt)}
            </span>
            {operation.action === "using" ||
            operation.target === null ||
            operation.files[0] === operation.target ? null : (
              <span className="min-w-0 break-words text-muted-foreground">{operation.target}</span>
            )}
          </p>
        )}
        {visibleFiles.length === 0 ? null : (
          <div className="flex min-w-0 flex-wrap gap-1">
            {visibleFiles.map((file) => (
              <Badge key={file} size="sm" variant="outline" layout="label" title={file}>
                <span className="min-w-0 truncate">{file}</span>
              </Badge>
            ))}
            {hiddenFiles > 0 ? (
              <Badge size="sm" variant="secondary">
                {gt("+{count} more", { count: hiddenFiles })}
              </Badge>
            ) : null}
          </div>
        )}
        {threadRef === null ? (
          <p className="text-xs text-muted-foreground">{gt("This step has no agent thread.")}</p>
        ) : null}
      </section>
      <section
        data-workflow-usage
        className="min-w-0 space-y-1.5 rounded-md border border-border/60 bg-background/50 p-2.5"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {gt("Step usage")}
          </h4>
          <UsageFlags
            partial={stepAmount?.partial === true}
            estimated={stepCost.source === "estimated"}
          />
        </div>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <div className="min-w-0">
            <dt className="text-muted-foreground">{gt("Tokens")}</dt>
            <dd className="font-medium text-foreground tabular-nums">
              {usageTokensText(stepAmount, locale, gt)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{gt("Cost")}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="font-medium text-foreground tabular-nums">{stepCost.text}</span>
              {stepCost.source === null ? null : (
                <span className="text-muted-foreground">
                  {stepCost.source === "estimated"
                    ? gt("Configured estimate")
                    : gt("Agent reported")}
                </span>
              )}
            </dd>
          </div>
        </dl>
        {item.usage === null ? (
          <p className="text-xs text-muted-foreground">
            {gt("This step did not report its own usage.")}
          </p>
        ) : null}
      </section>
      <section
        data-workflow-thread-usage
        className="min-w-0 space-y-1.5 rounded-md border border-border/60 bg-background/50 p-2.5 @md/activity:col-span-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {gt("Thread total")}
          </h4>
          <UsageFlags
            partial={threadTotal?.partial === true}
            estimated={threadTotal?.estimated === true}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {gt("All activity in this thread, including other workflow steps.")}
        </p>
        {projection === null ? (
          <p className="text-xs text-muted-foreground">
            {gt("Thread details are not available yet.")}
          </p>
        ) : (
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <div className="min-w-0">
              <dt className="text-muted-foreground">{gt("Tokens")}</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {usageTokensText(threadTotal, locale, gt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground">{gt("Cost")}</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {usageCostText(threadTotal, gt)}
              </dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}

function AgentActivityRow({
  environmentId,
  item,
  expanded,
  onToggle,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkflowActivityStep;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
}) {
  const { t: gt } = useTranslation();
  const panelId = useId();
  const { threadRef, threadEnvironmentId, liveState } = useWorkflowAgentThreadState(
    environmentId,
    item.thread,
  );
  const statusLabel = stepStatusLabel(item, gt);
  const queue = queueLabelOf(item, gt);
  return (
    <li
      data-workflow-agent={item.step.name}
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border bg-card/40",
        item.failed ? "border-destructive/45" : item.active ? "border-info/45" : "border-border/70",
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 p-3 @md/activity:flex-row @md/activity:items-start">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className="min-w-0 break-words text-sm font-semibold text-foreground"
                title={item.step.name}
              >
                {item.step.name}
              </span>
              <Badge size="sm" variant={stepStatusTone(item)}>
                {statusLabel}
              </Badge>
              {queue === null ? null : (
                <Badge size="sm" variant="warning">
                  {queue}
                </Badge>
              )}
            </span>
            <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {item.active ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1",
                    liveState === "failed"
                      ? "font-medium text-destructive-foreground"
                      : liveState === "input" || liveState === "approval"
                        ? "font-medium text-warning-foreground"
                        : liveState === "working" || liveState === "background"
                          ? "text-info-foreground"
                          : null,
                  )}
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", liveStateDot(liveState))}
                  />
                  {liveStateLabel(liveState, gt)}
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1 tabular-nums">
                <ClockIcon aria-hidden className="size-3 shrink-0" />
                {formatDurationText(item.elapsedMs, item.active, gt)}
              </span>
              <span className="tabular-nums">
                {gt("Attempts: {count}", { count: item.attempts })}
              </span>
            </span>
            <span className="mt-1 block min-w-0">
              <AgentUsageAtAGlance item={item} />
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2 ps-6 @md/activity:ps-0">
          {item.thread === null ? null : (
            <Button
              size="compact"
              variant="outline"
              title={gt("Open thread for {name}", { name: item.step.name })}
              onClick={() => item.thread !== null && onOpenThread(item.thread)}
            >
              {gt("Thread")}
              <ArrowUpRightIcon />
            </Button>
          )}
        </div>
      </div>
      {item.failed && item.step.detail !== null ? (
        <p className="mx-3 mb-3 flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-destructive-foreground">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words whitespace-pre-wrap">{item.step.detail}</span>
        </p>
      ) : null}
      {expanded ? (
        <div id={panelId} className="border-t border-border/60 p-3">
          <ExpandedAgentDetail
            item={item}
            threadRef={threadRef}
            threadEnvironmentId={threadEnvironmentId}
            liveState={liveState}
          />
        </div>
      ) : null}
    </li>
  );
}

export interface WorkflowActivityProps {
  readonly executionStates: ReadonlyArray<WorkflowStepExecutionState>;
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
  readonly inspection?: WorkflowInspection | undefined;
}

export function WorkflowActivity({
  executionStates,
  environmentId,
  run,
  steps,
  inspection,
  onOpenThread,
}: WorkflowActivityProps) {
  const { t: gt } = useTranslation();
  const nowMs = useNowSecond();
  const headingId = useId();
  const [expanded, setExpanded] = useState<{
    readonly runId: string;
    readonly keys: ReadonlySet<string>;
  }>(() => ({ runId: run.runId, keys: EMPTY_EXPANDED }));
  const expandedKeys = expanded.runId === run.runId ? expanded.keys : EMPTY_EXPANDED;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const view = deriveWorkflowActivity({ run, steps, executionStates, inspection, nowMs, settings });
  const state = workflowRunState({ run, children: [], questions: [] }, gt);
  const waiting = !run.endedAt && run.status !== "paused" && workflowWaitLabel(view.summary);
  const runMeta: { label: string; tone: BadgeTone } = waiting
    ? { label: gt(waiting), tone: "warning" }
    : run.workflow === TASK_TEAM_WORKFLOW || run.resumesAt
      ? {
          label: state.word,
          tone:
            state.tone === "input"
              ? "warning"
              : state.tone === "failed"
                ? "error"
                : state.tone === "working"
                  ? "info"
                  : state.tone === "done"
                    ? "success"
                    : "outline",
        }
      : runStatusMeta(run.status, gt);
  const toggle = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current.runId === run.runId ? current.keys : EMPTY_EXPANDED);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { runId: run.runId, keys: next };
    });
  };
  const unphasedTitle = view.phases.length > 0 ? gt("Other steps") : gt("Steps");
  return (
    <section
      aria-labelledby={headingId}
      data-workflow-activity
      className="@container/activity min-w-0 space-y-3"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 id={headingId} className="text-sm font-semibold text-foreground">
            {gt("Phase activity")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {gt("Steps grouped by phase, with live agent activity.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge size="sm" variant={runMeta.tone}>
            {runMeta.label}
          </Badge>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <ClockIcon aria-hidden className="size-3.5 shrink-0" />
            {formatDurationText(
              view.summary.elapsedMs,
              run.status === "running" || run.status === "waiting" || run.status === "paused",
              gt,
            )}
          </span>
        </div>
      </div>

      <LiveParallelOverview
        environmentId={environmentId}
        agents={view.runningAgents}
        onOpenThread={onOpenThread}
      />

      <div className="min-w-0 overflow-hidden rounded-lg border border-border/70">
        <dl className="grid grid-cols-2 gap-px bg-border/50 @sm/activity:grid-cols-3 @xl/activity:grid-cols-5">
          <Metric
            label={gt("Steps")}
            value={gt("{done} of {total}", {
              done: view.summary.completed,
              total: view.summary.total,
            })}
          />
          <Metric label={gt("Running")} value={view.summary.running} tone="info" />
          <Metric label={gt("Queued")} value={view.summary.queued} tone="warning" />
          <Metric label={gt("Attempts")} value={view.summary.attempts} />
          <Metric
            label={gt("Failures")}
            value={view.summary.failed}
            tone={view.summary.failed > 0 ? "failed" : "default"}
          />
          <div aria-hidden className="bg-background @xl/activity:hidden" />
        </dl>
        <RunUsageSummary key={run.runId} usage={view.summary.usage} />
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {gt("Phases")}
        </h3>
        {view.phases.length === 0 ? (
          <p className="rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-xs text-muted-foreground">
            {gt("Phase metadata is not available for this run.")}
          </p>
        ) : (
          <div className="grid min-w-0 gap-2 @md/activity:grid-cols-2 @3xl/activity:grid-cols-3">
            {view.phases.map((phase) => (
              <PhaseCard key={phase.name} phase={phase} nowMs={nowMs} />
            ))}
          </div>
        )}
      </div>

      {view.unphased.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {unphasedTitle}
          </h3>
          <ul className="space-y-1.5 rounded-lg border border-border/70 bg-card/40 p-3">
            {view.unphased.map((item) => (
              <StepMembershipRow key={item.key} item={item} nowMs={nowMs} />
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {gt("Agent activity")}
        </h3>
        {view.agents.length === 0 ? (
          <p className="rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-xs text-muted-foreground">
            {gt("No agent steps in this run.")}
          </p>
        ) : (
          <ul className="space-y-2">
            {view.agents.map((item) => (
              <AgentActivityRow
                key={item.key}
                environmentId={environmentId}
                item={item}
                expanded={expandedKeys.has(item.key)}
                onToggle={() => toggle(item.key)}
                onOpenThread={onOpenThread}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
