import type {
  EnvironmentId,
  WorkflowInspection,
  WorkflowRun,
  WorkflowStudioEntry,
  WorkflowStudioInput,
  WorkflowStudioResult,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { useNavigate } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { randomUUID } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import {
  WorkflowFields,
  createWorkflowDraft,
  workflowDraftPayload,
  type WorkflowInputDraft,
} from "./WorkflowFields";
import { useWorkflowStudio } from "./useWorkflowStudio";
import { formatWorkflowTriggerLabel } from "./workflowTriggerLabel";

export interface WorkflowLauncherProps {
  readonly environmentId: EnvironmentId;
  readonly entry?: WorkflowStudioEntry | undefined;
  readonly run?: WorkflowRun | undefined;
  readonly threadId?: string | undefined;
  readonly initialInput?: Schema.Json | undefined;
  readonly onStarted?: ((runId: string) => void) | undefined;
  readonly onClose: () => void;
}

interface ResolvedWorkflow {
  readonly entry: WorkflowStudioEntry;
  readonly inspection: WorkflowInspection | undefined;
}

type LoadError = { readonly key: string } | { readonly message: string };

interface StartAttempt {
  readonly signature: string;
  readonly key: string;
}

function pickCatalogEntry(
  entries: readonly WorkflowStudioEntry[],
  run: WorkflowRun,
): WorkflowStudioEntry | undefined {
  const matching = entries.filter((candidate) => candidate.name === run.workflow);
  if (matching.length === 0) return undefined;
  return matching.toSorted((left, right) => right.version - left.version)[0];
}

export function WorkflowLauncher(props: WorkflowLauncherProps) {
  const { environmentId, entry, run, threadId } = props;
  const entryKey =
    entry === undefined ? null : JSON.stringify([entry.name, entry.version, entry.fingerprint]);
  const runKey = run === undefined ? null : JSON.stringify([run.runId, run.workflow, run.version]);
  return (
    <WorkflowLauncherDialog
      key={JSON.stringify([environmentId, entryKey, runKey, threadId ?? null])}
      {...props}
    />
  );
}

function WorkflowLauncherDialog({
  environmentId,
  entry,
  run,
  threadId,
  initialInput,
  onStarted,
  onClose,
}: WorkflowLauncherProps) {
  const { t: gt } = useTranslation();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const { allowed, call } = useWorkflowStudio(environmentId);
  const id = useId();
  const [request, setRequest] = useState(() => ({ entry, run, initialInput, reload: 0 }));
  const [resolved, setResolved] = useState<ResolvedWorkflow | null>(() =>
    request.entry !== undefined && request.run === undefined
      ? { entry: request.entry, inspection: undefined }
      : null,
  );
  const [draft, setDraft] = useState<WorkflowInputDraft | null>(() =>
    request.entry !== undefined && request.run === undefined
      ? createWorkflowDraft(request.entry.schema, request.initialInput)
      : null,
  );
  const [loading, setLoading] = useState(() => request.run !== undefined);
  const [loadError, setLoadError] = useState<LoadError | null>(() =>
    request.entry === undefined && request.run === undefined
      ? { key: "No workflow selected." }
      : null,
  );
  const [attempted, setAttempted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [wake, setWake] = useState(false);
  const attemptRef = useRef<StartAttempt | null>(null);

  useEffect(() => {
    const currentRun = request.run;
    if (currentRun === undefined) return;
    const currentEntry = request.entry;
    const initial = request.initialInput;
    let active = true;
    const load = async () => {
      let target = currentEntry;
      if (target === undefined) {
        const catalog = await call({ action: "catalog" });
        target = pickCatalogEntry(catalog.entries ?? [], currentRun);
        if (target === undefined) {
          if (active) {
            setLoadError({ key: "This workflow is no longer available on this server." });
          }
          return;
        }
      }
      const inspected = await call({ action: "inspect", runId: currentRun.runId });
      if (!active) return;
      if (inspected.inspection === undefined) {
        setLoadError({ key: "The previous run could not be read." });
        return;
      }
      setResolved({ entry: target, inspection: inspected.inspection });
      const source = initial !== undefined ? initial : inspected.inspection.input;
      setDraft(createWorkflowDraft(target.schema, source));
    };
    void load()
      .catch((error) => {
        if (!active) return;
        const message = error instanceof Error ? error.message.trim() : "";
        setLoadError(message === "" ? { key: "The previous run could not be read." } : { message });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [call, request]);

  const shownEntry = resolved?.entry ?? entry ?? null;
  const current = useMemo(
    () =>
      resolved !== null && draft !== null
        ? workflowDraftPayload(resolved.entry.schema, draft, gt)
        : null,
    [draft, gt, resolved],
  );
  const problems = current?.problems ?? [];
  const canRun = resolved !== null && draft !== null && !loading && loadError === null;
  const runLabel = run === undefined ? gt("Run") : gt("Run again");
  const titleName = shownEntry?.name ?? run?.workflow ?? "";
  const shownVersion = resolved?.entry.version ?? entry?.version ?? run?.version;
  const isRerun = run !== undefined;
  const warnings: string[] = [];
  if (resolved !== null && run !== undefined) {
    if (run.version !== resolved.entry.version) {
      warnings.push(
        gt("This run used version {previous}. Running it now uses version {current}.", {
          previous: run.version,
          current: resolved.entry.version,
        }),
      );
    }
    const originalFingerprint = resolved.inspection?.fingerprint;
    if (originalFingerprint !== undefined && originalFingerprint !== resolved.entry.fingerprint) {
      warnings.push(
        gt(
          "The workflow file changed since this run started. Check the inputs before running it again.",
        ),
      );
    }
  }
  const phaseCounts = new Map<string, number>();
  const phaseItems = (shownEntry?.phases ?? []).map((phase) => {
    const count = phaseCounts.get(phase) ?? 0;
    phaseCounts.set(phase, count + 1);
    return { key: `${phase}:${count}`, phase };
  });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || resolved === null || draft === null || current === null) return;
    setAttempted(true);
    setSubmitError(null);
    if (!allowed || current.problems.length > 0) return;
    const { entry: target } = resolved;
    const signature = JSON.stringify([
      target.name,
      target.version,
      target.fingerprint,
      threadId ?? null,
      threadId === undefined ? false : wake,
      current.value,
    ]);
    let attempt = attemptRef.current;
    if (attempt === null || attempt.signature !== signature) {
      attempt = { signature, key: randomUUID() };
      attemptRef.current = attempt;
    }
    const input: WorkflowStudioInput = {
      action: "start",
      workflow: target.name,
      version: target.version,
      key: attempt.key,
      input: current.value,
      fingerprint: target.fingerprint,
      ...(threadId === undefined ? {} : { threadId, wake }),
    };
    setSubmitting(true);
    let result: WorkflowStudioResult;
    try {
      result = await call(input);
    } catch (error) {
      const message = error instanceof Error ? error.message.trim() : "";
      setSubmitError(message === "" ? gt("Could not start the workflow.") : message);
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    if (result.runId === undefined || result.runId.trim() === "") {
      setSubmitError(gt("The server did not return a new run."));
      return;
    }
    attemptRef.current = null;
    if (onStarted !== undefined) onStarted(result.runId);
    else
      void navigate({
        to: "/workflows",
        search: { env: environmentId, run: result.runId },
      });
    onClose();
  };

  const retryLoad = () => {
    attemptRef.current = null;
    setAttempted(false);
    setSubmitError(null);
    setWake(false);
    setLoading(true);
    setLoadError(null);
    setResolved(null);
    setDraft(null);
    setRequest((current) => ({ ...current, reload: current.reload + 1 }));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogPopup width="2xl" showCloseButton={!submitting}>
        <form className="flex min-h-0 flex-col" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2 pe-8">
              <DialogTitle>
                {isRerun
                  ? gt("Run {name} again", { name: titleName })
                  : gt("Run {name}", { name: titleName })}
              </DialogTitle>
              {shownVersion === undefined ? null : (
                <Badge variant="outline" size="sm">
                  {gt("Version {version}", { version: shownVersion })}
                </Badge>
              )}
            </div>
            <div className={shownEntry?.description ? "wrap-anywhere" : "sr-only"}>
              <DialogDescription>
                {shownEntry?.description
                  ? shownEntry.description
                  : gt("Start this workflow with the inputs below.")}
              </DialogDescription>
            </div>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              {shownEntry === null ? null : (
                <div className="space-y-2 rounded-lg border bg-muted/24 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="wrap-anywhere">
                      <span className="text-muted-foreground">{gt("Triggers:")}</span>{" "}
                      {shownEntry.triggers.length === 0
                        ? gt("Manual only")
                        : shownEntry.triggers
                            .map((trigger) => formatWorkflowTriggerLabel(trigger, gt))
                            .join(", ")}
                    </span>
                    {shownEntry.nextAt === undefined ? null : (
                      <span>
                        <span className="text-muted-foreground">{gt("Next run:")}</span>{" "}
                        {formatDateTimeTimestamp(shownEntry.nextAt, timestampFormat) ||
                          shownEntry.nextAt}
                      </span>
                    )}
                    {shownEntry.lastFire === undefined ? null : (
                      <span>
                        <span className="text-muted-foreground">{gt("Last trigger:")}</span>{" "}
                        {shownEntry.lastFire.outcome}
                      </span>
                    )}
                  </div>
                  {phaseItems.length === 0 ? null : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-muted-foreground">{gt("Phases:")}</span>
                      <ol className="flex flex-wrap items-center gap-1.5">
                        {phaseItems.map(({ key: phaseKey, phase }, index) => (
                          <li key={phaseKey} className="inline-flex items-center gap-1.5">
                            {index === 0 ? null : (
                              <span aria-hidden className="text-muted-foreground">
                                →
                              </span>
                            )}
                            <span className="rounded-full border bg-background px-2 py-0.5 text-2xs text-foreground wrap-anywhere">
                              {phase}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {shownEntry.enabled ? null : (
                    <p className="text-muted-foreground">
                      {gt("Scheduled triggers are paused. You can still start it manually.")}
                    </p>
                  )}
                </div>
              )}
              {warnings.length === 0 ? null : (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground"
                >
                  <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    {warnings.map((warning) => (
                      <p key={warning} className="wrap-anywhere">
                        {warning}
                      </p>
                    ))}
                  </div>
                </div>
              )}
              {loading ? (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  {gt("Loading…")}
                </p>
              ) : null}
              {loadError === null ? null : (
                <div
                  role="alert"
                  className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-sm text-destructive-foreground"
                >
                  <p className="wrap-anywhere">
                    {"key" in loadError ? gt(loadError.key) : loadError.message}
                  </p>
                  {run === undefined ? null : (
                    <div>
                      <Button type="button" size="sm" variant="outline" onClick={retryLoad}>
                        {gt("Try again")}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {draft === null || resolved === null ? null : (
                <WorkflowFields
                  key={`${resolved.entry.name}:${resolved.entry.version}:${resolved.entry.fingerprint}`}
                  schema={resolved.entry.schema}
                  draft={draft}
                  onChange={(next) => {
                    setDraft(next);
                    setSubmitError(null);
                  }}
                  problems={attempted ? problems : []}
                  disabled={submitting}
                  idPrefix={`${id}-workflow`}
                />
              )}
              {threadId === undefined ? null : (
                <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
                  <div className="min-w-0 space-y-1">
                    <div className="cursor-pointer">
                      <Label htmlFor={`${id}-wake`}>
                        {gt("Wake this chat when the run finishes")}
                      </Label>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {gt(
                        "The complete report appears in this chat either way. Opting in starts an additional agent turn when the run finishes, which may incur model cost.",
                      )}
                    </p>
                  </div>
                  <Switch
                    id={`${id}-wake`}
                    checked={wake}
                    disabled={submitting}
                    onCheckedChange={setWake}
                  />
                </div>
              )}
              {allowed ? null : (
                <p
                  role="status"
                  className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground"
                >
                  {gt("You do not have permission to run workflows on this server.")}
                </p>
              )}
              {submitError === null ? null : (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-sm text-destructive-foreground wrap-anywhere"
                >
                  {submitError}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              {gt("Cancel")}
            </Button>
            <Button type="submit" disabled={submitting || !allowed || !canRun}>
              {submitting ? <Spinner size="sm" /> : null}
              {submitting ? gt("Starting…") : runLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
