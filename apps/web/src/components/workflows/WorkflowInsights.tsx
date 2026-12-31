import type {
  EnvironmentId,
  WorkflowInspection,
  WorkflowRun,
  WorkflowStep,
} from "@t3tools/contracts";
import { workflowOutcomeLabel, workflowRunOutcome } from "@t3tools/client-runtime/workflows";
import type * as Schema from "effect/Schema";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  Code2Icon,
  FileTextIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { HighlightedTokens } from "../chat/HighlightedTokens";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WorkflowProgressView } from "./WorkflowRunProgress";
import {
  workflowStepExecutionState,
  type WorkflowStepExecutionState,
} from "./workflowProgress.logic";
import { WorkflowReport } from "./WorkflowReport";
import { WorkflowResultNote } from "./WorkflowResultNote";
import { useWorkflowStudio } from "./useWorkflowStudio";

type InsightsView = "progress" | "result" | "script";

const VIEWS = [
  { id: "progress", label: "Progress", Icon: ActivityIcon },
  { id: "result", label: "Result", Icon: FileTextIcon },
  { id: "script", label: "Script & logs", Icon: Code2Icon },
] as const satisfies ReadonlyArray<{
  readonly id: InsightsView;
  readonly label: string;
  readonly Icon: typeof ActivityIcon;
}>;

interface InspectionState {
  readonly key: string;
  readonly requestedRevision: string | null;
  readonly inspection: WorkflowInspection | null;
  readonly error: string | null;
  readonly loading: boolean;
}

function failureMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim() !== "") return cause.message.trim();
  if (typeof cause === "string" && cause.trim() !== "") return cause.trim();
  return "";
}

function jsonText(value: Schema.Json): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

const SourceSnapshot = memo(function SourceSnapshot({ source }: { readonly source: string }) {
  const { t: gt } = useTranslation();
  const resolvedTheme = useRenderedAppearance();
  const plain = <code className="block font-mono whitespace-pre">{source}</code>;
  return (
    <pre
      role="region"
      aria-label={gt("Workflow source snapshot")}
      tabIndex={0}
      data-language="typescript"
      className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
    >
      <RenderErrorBoundary fallback={plain} resetKeys={[source]}>
        <Suspense fallback={plain}>
          <HighlightedTokens code={source} language="typescript" theme={resolvedTheme} />
        </Suspense>
      </RenderErrorBoundary>
    </pre>
  );
});

const InputSnapshot = memo(function InputSnapshot({ text }: { readonly text: string }) {
  const { t: gt } = useTranslation();
  const resolvedTheme = useRenderedAppearance();
  const plain = <code className="block font-mono whitespace-pre">{text}</code>;
  return (
    <pre
      role="region"
      aria-label={gt("Run inputs")}
      tabIndex={0}
      data-language="json"
      className="max-h-64 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
    >
      <RenderErrorBoundary fallback={plain} resetKeys={[text]}>
        <Suspense fallback={plain}>
          <HighlightedTokens code={text} language="json" theme={resolvedTheme} />
        </Suspense>
      </RenderErrorBoundary>
    </pre>
  );
});

function SnapshotContents({
  inspection,
  onOpenThread,
}: {
  readonly inspection: WorkflowInspection;
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
}) {
  const { t: gt } = useTranslation();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const fingerprint = inspection.fingerprint;
  const threadId = inspection.threadId;
  const input = inspection.input;
  const inputText = useMemo(() => (input === undefined ? null : jsonText(input)), [input]);
  const logs = useMemo(() => {
    const seen = new Map<string, number>();
    return inspection.logs.map((entry) => {
      const base = `${entry.at}:${entry.message}`;
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      return { key: occurrence === 0 ? base : `${base}#${occurrence}`, entry };
    });
  }, [inspection.logs]);
  return (
    <div className="min-w-0 space-y-4">
      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <dt className="text-muted-foreground">{gt("Inspect status:")}</dt>
          <dd className="inline-flex items-center gap-1 font-medium text-success-foreground">
            <CheckIcon aria-hidden className="size-3.5" />
            {gt("Snapshot loaded")}
          </dd>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <dt className="text-muted-foreground">{gt("Origin:")}</dt>
          <dd className="min-w-0 font-medium break-words text-foreground">{inspection.origin}</dd>
        </div>
        {fingerprint === undefined ? null : (
          <div className="flex min-w-0 items-center gap-1.5">
            <dt className="text-muted-foreground">{gt("Snapshot:")}</dt>
            <dd
              className="max-w-56 truncate font-mono text-2xs text-foreground"
              title={fingerprint}
            >
              {fingerprint}
            </dd>
          </div>
        )}
        {threadId === undefined ? null : (
          <div className="flex min-w-0 items-center gap-1.5">
            <dt className="text-muted-foreground">{gt("Thread:")}</dt>
            <dd className="min-w-0">
              <button
                type="button"
                className="max-w-56 cursor-pointer truncate rounded-sm font-mono text-2xs text-foreground underline underline-offset-2 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => onOpenThread({ threadId, environmentId: null })}
              >
                {threadId}
              </button>
            </dd>
          </div>
        )}
      </dl>

      <section
        aria-label={gt("Source snapshot")}
        className="min-w-0 overflow-hidden rounded-lg border bg-code"
      >
        <header className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
          <Code2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <h4 className="text-xs font-medium">{gt("Source snapshot")}</h4>
          <span className="text-2xs text-muted-foreground">
            {gt("The exact version this run started from.")}
          </span>
        </header>
        {inspection.source === undefined ? (
          <p role="status" className="px-3 py-3 text-xs text-muted-foreground">
            {gt("The source snapshot was not kept for this run.")}
          </p>
        ) : (
          <SourceSnapshot source={inspection.source} />
        )}
      </section>

      <section aria-label={gt("Inputs")} className="min-w-0 overflow-hidden rounded-lg border">
        <header className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
          <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <h4 className="text-xs font-medium">{gt("Inputs")}</h4>
        </header>
        {inputText === null ? (
          <p role="status" className="px-3 py-3 text-xs text-muted-foreground">
            {gt("No inputs were recorded for this run.")}
          </p>
        ) : (
          <InputSnapshot text={inputText} />
        )}
      </section>

      <section aria-label={gt("Logs")} className="min-w-0 space-y-2">
        <header className="flex flex-wrap items-baseline gap-2">
          <h4 className="text-sm font-semibold">{gt("Logs")}</h4>
          <span className="text-xs text-muted-foreground tabular-nums">
            {inspection.logs.length === 1
              ? gt("{count} entry", { count: inspection.logs.length })
              : gt("{count} entries", { count: inspection.logs.length })}
          </span>
        </header>
        {inspection.logs.length === 0 ? (
          <p role="status" className="text-xs text-muted-foreground">
            {gt("No log entries for this run.")}
          </p>
        ) : (
          <ol
            aria-label={gt("Run logs")}
            className="max-h-80 overflow-auto rounded-lg border bg-card/50 font-mono text-xs"
          >
            {logs.map(({ key, entry }) => (
              <li
                key={key}
                className="flex items-start gap-2 border-b border-border/50 px-3 py-1.5 last:border-b-0"
              >
                <time dateTime={entry.at} className="shrink-0 text-muted-foreground tabular-nums">
                  {formatShortTimestamp(entry.at, timestampFormat) || entry.at}
                </time>
                <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
                  {entry.message}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/**
 * A run's additional views: its progress and activity, its structured result, and the exact script
 * snapshot and logs it was admitted with. The snapshot is read only while a view that shows it is
 * open, never for a run still in a list, and follows a live run whenever its steps or logs change.
 */
export function WorkflowInsights({
  environmentId,
  run,
  steps,
  executionStates,
  onOpenThread,
  resultLoading = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly executionStates: readonly WorkflowStepExecutionState[];
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
  readonly resultLoading?: boolean;
}) {
  const { allowed, call } = useWorkflowStudio(environmentId);
  const inspect = useCallback(
    async (runId: string) => (await call({ action: "inspect", runId })).inspection,
    [call],
  );
  const resultNote =
    run.status === "completed" && run.result !== null ? (
      <WorkflowResultNote environmentId={environmentId} run={run} />
    ) : undefined;
  return (
    <WorkflowInsightsView
      environmentId={environmentId}
      run={run}
      steps={steps}
      executionStates={executionStates}
      onOpenThread={onOpenThread}
      allowed={allowed}
      inspectRun={inspect}
      resultNote={resultNote}
      resultLoading={resultLoading}
    />
  );
}

export function WorkflowInsightsView({
  environmentId,
  run,
  steps,
  executionStates,
  onOpenThread,
  allowed,
  inspectRun,
  resultNote,
  resultLoading = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly executionStates?: readonly WorkflowStepExecutionState[];
  readonly onOpenThread: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
  readonly allowed: boolean;
  readonly inspectRun: (runId: string) => Promise<WorkflowInspection | undefined>;
  readonly resultNote?: ReactNode | undefined;
  readonly resultLoading?: boolean;
}) {
  const { t: gt } = useTranslation();
  const baseId = useId();
  const ended = run.endedAt !== null;
  const runKey = `${environmentId}:${run.runId}`;
  const outcome = workflowRunOutcome(run);
  const outcomeFailed = outcome?.kind === "blocked" || outcome?.kind === "failed";
  const outcomeReason = outcome === null ? null : (outcome.reason ?? run.detail ?? null);
  const [chosen, setChosen] = useState<{
    readonly key: string;
    readonly view: InsightsView;
  } | null>(null);
  const view: InsightsView =
    chosen !== null && chosen.key === runKey
      ? chosen.view
      : ended && run.result !== null
        ? "result"
        : "progress";
  const [reloadKey, setReloadKey] = useState(0);
  const [inspect, setInspect] = useState<InspectionState | null>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const mounted = useRef(true);
  const requests = useRef(0);
  const inFlight = useRef<{ readonly key: string; readonly revision: string } | null>(null);
  const inspectRef = useRef<InspectionState | null>(null);
  const previousRun = useRef({ key: runKey, ended });
  const wantedRevision = `${run.updatedAt}:${reloadKey}`;
  const current = inspect !== null && inspect.key === runKey ? inspect : null;
  const snapshot = allowed ? (current?.inspection ?? null) : null;
  const panelId = `${baseId}-panel`;
  const tabId = (id: InsightsView) => `${baseId}-tab-${id}`;
  const chooseView = (next: InsightsView) => setChosen({ key: runKey, view: next });

  useEffect(() => {
    inspectRef.current = inspect;
  }, [inspect]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requests.current += 1;
      inFlight.current = null;
    };
  }, []);

  useEffect(() => {
    const previous = previousRun.current;
    previousRun.current = { key: runKey, ended };
    if (previous.key !== runKey) {
      requests.current += 1;
      inFlight.current = null;
      inspectRef.current = null;
      setChosen(null);
      setInspect(null);
      return;
    }
    if (!previous.ended && ended) {
      setChosen((existing) => {
        if (existing === null || existing.key !== runKey) return existing;
        if (existing.view === "script" || existing.view === "result") return existing;
        return { key: runKey, view: run.result !== null ? "result" : "progress" };
      });
    }
  }, [ended, run.result, runKey]);

  useEffect(() => {
    if (!allowed) {
      if (inFlight.current !== null) {
        requests.current += 1;
        inFlight.current = null;
      }
      if (inspectRef.current !== null) {
        inspectRef.current = null;
        setInspect(null);
      }
      return;
    }
    if (view !== "progress" && view !== "script") return;
    const latest = inspectRef.current;
    if (latest !== null && latest.key === runKey && latest.requestedRevision === wantedRevision) {
      return;
    }
    if (
      inFlight.current !== null &&
      inFlight.current.key === runKey &&
      inFlight.current.revision === wantedRevision
    ) {
      return;
    }
    const id = requests.current + 1;
    requests.current = id;
    const request = { key: runKey, revision: wantedRevision };
    inFlight.current = request;
    const loading: InspectionState =
      latest !== null && latest.key === runKey
        ? { ...latest, requestedRevision: wantedRevision, loading: true, error: null }
        : {
            key: runKey,
            requestedRevision: wantedRevision,
            inspection: null,
            error: null,
            loading: true,
          };
    inspectRef.current = loading;
    setInspect(loading);
    const settle = (error: string | null, inspection: WorkflowInspection | null) => {
      if (inFlight.current === request) inFlight.current = null;
      if (!mounted.current || requests.current !== id) return;
      const previous = inspectRef.current;
      const next: InspectionState =
        inspection !== null
          ? {
              key: request.key,
              requestedRevision: request.revision,
              inspection,
              error: null,
              loading: false,
            }
          : previous !== null && previous.key === request.key
            ? { ...previous, requestedRevision: request.revision, loading: false, error }
            : {
                key: request.key,
                requestedRevision: request.revision,
                inspection: null,
                error,
                loading: false,
              };
      inspectRef.current = next;
      setInspect(next);
    };
    void inspectRun(run.runId).then(
      (inspection) => {
        if (inspection === undefined) {
          settle(gt("The server did not return a snapshot for this run."), null);
          return;
        }
        settle(null, inspection);
      },
      (cause: unknown) => {
        const message = failureMessage(cause);
        settle(message === "" ? gt("Could not read the run snapshot.") : message, null);
      },
    );
  }, [allowed, gt, inspectRun, run.runId, runKey, view, wantedRevision]);

  const move = (from: number, step: 1 | -1 | "first" | "last") => {
    const count = VIEWS.length;
    const index =
      step === "first" ? 0 : step === "last" ? count - 1 : (from + step + count) % count;
    const target = VIEWS[index]!;
    chooseView(target.id);
    tabs.current[index]?.focus();
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        move(index, 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        move(index, -1);
        break;
      case "Home":
        event.preventDefault();
        move(index, "first");
        break;
      case "End":
        event.preventDefault();
        move(index, "last");
        break;
    }
  };

  return (
    <section aria-label={gt("Run insights")} className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label={gt("Run views")}
          className="flex w-full min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain rounded-lg border bg-muted/40 p-0.5 sm:inline-flex sm:w-auto sm:max-w-full"
        >
          {VIEWS.map(({ id, label, Icon }, index) => {
            const selected = view === id;
            return (
              <button
                key={id}
                ref={(element) => {
                  tabs.current[index] = element;
                }}
                type="button"
                role="tab"
                id={tabId(id)}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                onClick={() => chooseView(id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className={cn(
                  "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:px-3",
                  selected
                    ? "bg-background text-foreground shadow-sm ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {gt(label)}
              </button>
            );
          })}
        </div>
        {ended || !allowed || view === "result" ? null : (
          <Button
            size="xs"
            variant="outline"
            disabled={current?.loading === true}
            onClick={() => setReloadKey((key) => key + 1)}
          >
            <RefreshCwIcon
              aria-hidden
              className={cn("size-3", current?.loading === true && "animate-spin")}
            />
            {gt("Refresh")}
          </Button>
        )}
      </div>
      {outcome !== null && outcome.kind !== "success" ? (
        <div
          role="status"
          className={cn(
            "flex gap-1.5 rounded-lg border p-3 text-sm",
            outcomeFailed
              ? "border-destructive/30 bg-destructive/4 text-destructive-foreground"
              : "border-warning/30 bg-warning-surface text-warning-foreground",
          )}
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium">{gt(workflowOutcomeLabel(outcome.kind))}</p>
            {outcomeReason === null ? null : (
              <p className="break-words whitespace-pre-wrap">{outcomeReason}</p>
            )}
          </div>
        </div>
      ) : null}
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(view)} className="min-w-0">
        {view === "progress" ? (
          <WorkflowProgressView
            environmentId={environmentId}
            run={run}
            steps={steps}
            executionStates={
              executionStates ??
              steps.map((step) =>
                ended ? null : workflowStepExecutionState(step, () => "unavailable"),
              )
            }
            onOpenThread={onOpenThread}
            {...(snapshot === null ? {} : { inspection: snapshot })}
          />
        ) : null}
        {view === "result" ? (
          <div className="min-w-0 space-y-3">
            {outcome === null &&
            run.detail !== null &&
            run.status !== "completed" &&
            run.status !== "running" ? (
              <p className="flex gap-1.5 rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-sm text-destructive-foreground">
                <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words whitespace-pre-wrap">{run.detail}</span>
              </p>
            ) : null}
            {run.result === null ? (
              resultLoading ? (
                <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner size="sm" />
                  {gt("Loading result…")}
                </p>
              ) : (
                <p role="status" className="text-xs text-muted-foreground">
                  {run.endedAt === null
                    ? gt("This run has no result yet.")
                    : gt("This run ended without a result.")}
                </p>
              )
            ) : (
              <div className="min-w-0 space-y-2">
                <div className="min-w-0 rounded-lg border bg-card/50 p-3">
                  <WorkflowReport result={run.result} />
                </div>
                {resultNote === undefined ? null : (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">{resultNote}</div>
                )}
              </div>
            )}
          </div>
        ) : null}
        {view === "script" ? (
          !allowed ? (
            <div
              role="status"
              className="flex flex-col items-start gap-1 rounded-lg border bg-muted/24 p-4"
            >
              <p className="text-sm font-medium">{gt("Scripts and logs are not available here")}</p>
              <p className="max-w-prose text-xs text-muted-foreground">
                {gt(
                  "You don’t have permission to read this run’s script and logs on this environment. Ask for terminal access on the server.",
                )}
              </p>
            </div>
          ) : current === null || (current.inspection === null && current.loading) ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" />
              {gt("Reading the run snapshot…")}
            </p>
          ) : (
            <div className="min-w-0 space-y-3">
              {current.error === null ? null : (
                <div
                  role="alert"
                  className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/4 p-4 text-sm text-destructive-foreground"
                >
                  <p className="flex items-center gap-2 font-medium">
                    <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                    {gt("Could not read the run snapshot")}
                  </p>
                  <p className="text-xs break-words whitespace-pre-wrap">{current.error}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setReloadKey((key) => key + 1)}
                  >
                    <RefreshCwIcon />
                    {gt("Try again")}
                  </Button>
                </div>
              )}
              {current.inspection === null ? (
                current.loading ? null : (
                  <p role="status" className="text-xs text-muted-foreground">
                    {gt("No snapshot was recorded for this run.")}
                  </p>
                )
              ) : (
                <SnapshotContents inspection={current.inspection} onOpenThread={onOpenThread} />
              )}
            </div>
          )
        ) : null}
      </div>
    </section>
  );
}
