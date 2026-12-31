import {
  ProjectId,
  type EnvironmentId,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { useNavigate } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { agentDirectory, useKnowledgeReadPermission } from "../knowledge/useProjectKnowledge";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
  workflowFieldsOf,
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
  const [selectedPhases, setSelectedPhases] = useState<readonly string[]>([]);
  const [showMetadata, setShowMetadata] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const attemptRef = useRef<StartAttempt | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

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

  useEffect(() => {
    if (focusRequest === 0) return;
    const form = formRef.current;
    if (form === null) return;
    const invalid = form.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (invalid !== null) {
      invalid.focus({ preventScroll: true });
      invalid.scrollIntoView({ block: "center", inline: "nearest" });
      return;
    }
    form
      .querySelector<HTMLElement>('[role="alert"]')
      ?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [focusRequest]);

  const shownEntry = resolved?.entry ?? entry ?? null;
  const availablePhases = shownEntry?.breakpointPhases ?? [];
  const breakpoints = availablePhases.filter((phase) => selectedPhases.includes(phase));
  const current = useMemo(
    () =>
      resolved !== null && draft !== null
        ? workflowDraftPayload(resolved.entry.schema, draft, gt)
        : null,
    [draft, gt, resolved],
  );
  const problems = current?.problems ?? [];
  const teamInput =
    resolved &&
    workflowFieldsOf(resolved.entry.schema)?.fields.some(
      (field) =>
        field.key === "teamId" &&
        field.required &&
        field.kind === "text" &&
        field.title === "Saved team",
    );
  const projectId = teamInput ? resolved?.entry.projectId : undefined;
  const readable = useKnowledgeReadPermission(environmentId);
  const directory = useEnvironmentQuery(
    projectId && allowed && readable
      ? agentDirectory({ environmentId, input: { projectId: ProjectId.make(projectId) } })
      : null,
  );
  const teamLabels = teamInput ? new Map<string, string>() : undefined;
  for (const team of directory.data?.teams ?? []) {
    teamLabels?.set(team.id, `${team.name} · ${gt("Project")}`);
  }
  for (const team of directory.data?.globalTeams ?? []) {
    if (teamLabels?.has(team.id)) teamLabels.delete(team.id);
    else teamLabels?.set(team.id, `${team.name} · ${gt("Global")}`);
  }
  const selectedTeam =
    current?.value && typeof current.value === "object" && "teamId" in current.value
      ? current.value.teamId
      : undefined;
  const teamProblem = !teamLabels
    ? null
    : !projectId
      ? gt("Saved teams require a project workflow.")
      : !readable
        ? gt("You do not have permission to read project knowledge.")
        : directory.error
          ? gt("Could not load saved teams.")
          : !directory.data
            ? gt("Loading…")
            : !teamLabels.size
              ? gt("No saved teams are available for this project.")
              : typeof selectedTeam !== "string" || !teamLabels.has(selectedTeam)
                ? gt("Choose a saved team.")
                : null;
  const canRun = resolved !== null && draft !== null && !loading && !loadError && !teamProblem;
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
  const triggerLabels = (shownEntry?.triggers ?? []).map((trigger) =>
    formatWorkflowTriggerLabel(trigger, gt),
  );
  const hasMetadataDetails =
    triggerLabels.length > 0 ||
    phaseItems.length > 0 ||
    shownEntry?.nextAt !== undefined ||
    shownEntry?.lastFire !== undefined;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || !canRun || resolved === null || draft === null || current === null) return;
    setAttempted(true);
    setSubmitError(null);
    if (!allowed || current.problems.length > 0) {
      if (current.problems.length > 0) setFocusRequest((value) => value + 1);
      return;
    }
    const { entry: target } = resolved;
    const signature = JSON.stringify([
      target.name,
      target.version,
      target.fingerprint,
      threadId ?? null,
      threadId === undefined ? false : wake,
      breakpoints,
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
      ...(breakpoints.length === 0 ? {} : { breakpoints }),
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
    setSelectedPhases([]);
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
      <DialogPopup width="2xl" showCloseButton={!submitting} clipped>
        <form
          ref={formRef}
          className="flex min-h-0 min-w-0 flex-col"
          onSubmit={(event) => void submit(event)}
        >
          <div className="shrink-0">
            <DialogHeader>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 pe-8">
                <div className="min-w-0 max-w-full">
                  <DialogTitle>
                    {isRerun
                      ? gt("Run {name} again", { name: titleName })
                      : gt("Run {name}", { name: titleName })}
                  </DialogTitle>
                </div>
                {shownVersion === undefined ? null : (
                  <Badge variant="outline" size="sm">
                    {gt("Version {version}", { version: shownVersion })}
                  </Badge>
                )}
              </div>
              <div
                className={shownEntry?.description ? "min-w-0 max-w-full wrap-anywhere" : "sr-only"}
              >
                <DialogDescription>
                  {shownEntry?.description
                    ? shownEntry.description
                    : gt("Start this workflow with the inputs below.")}
                </DialogDescription>
              </div>
            </DialogHeader>
          </div>
          <DialogPanel>
            <div className="min-w-0 space-y-4">
              {warnings.length === 0 ? null : (
                <div
                  role="status"
                  className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground"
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
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-sm text-destructive-foreground"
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
                  teamLabels={teamLabels}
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
              {teamProblem && allowed ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {teamProblem}
                </p>
              ) : null}
              {availablePhases.length > 0 ? (
                <fieldset className="min-w-0 space-y-1.5" disabled={submitting}>
                  <legend className="text-sm font-medium">{gt("Pause before these phases")}</legend>
                  <p className="text-xs text-muted-foreground">
                    {gt(
                      "Choose where to wait for manual confirmation before starting the next step.",
                    )}
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {availablePhases.map((phase, index) => (
                      <Label key={phase} htmlFor={`${id}-phase-${index}`}>
                        <Checkbox
                          id={`${id}-phase-${index}`}
                          checked={breakpoints.includes(phase)}
                          disabled={submitting}
                          onCheckedChange={(checked) => {
                            setSelectedPhases((selected) =>
                              checked
                                ? [...selected, phase]
                                : selected.filter((item) => item !== phase),
                            );
                            setSubmitError(null);
                          }}
                        />
                        <span
                          dir="auto"
                          className="flex min-h-11 min-w-0 cursor-pointer items-center wrap-anywhere sm:min-h-8"
                        >
                          {phase}
                        </span>
                      </Label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              {threadId === undefined ? null : (
                <div className="flex min-w-0 items-start justify-between gap-4 rounded-lg border p-3">
                  <div className="min-w-0 space-y-1">
                    <div className="cursor-pointer">
                      <Label htmlFor={`${id}-wake`}>
                        {gt("Wake this chat when the run finishes")}
                      </Label>
                    </div>
                    <p className="text-xs text-muted-foreground wrap-anywhere">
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
              {shownEntry === null ? null : (
                <div className="min-w-0 space-y-2 rounded-lg border bg-muted/24 p-3 text-xs">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className={showMetadata ? "wrap-anywhere" : "line-clamp-2 wrap-anywhere"}>
                        <span className="text-muted-foreground">{gt("Triggers:")}</span>{" "}
                        {triggerLabels.length === 0 ? gt("Manual only") : triggerLabels.join(", ")}
                      </p>
                    </div>
                    {hasMetadataDetails ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost-muted"
                        aria-expanded={showMetadata}
                        onClick={() => setShowMetadata((value) => !value)}
                      >
                        {showMetadata ? gt("Hide details") : gt("Show details")}
                      </Button>
                    ) : null}
                  </div>
                  {showMetadata && hasMetadataDetails ? (
                    <div className="min-w-0 space-y-2 border-t pt-2">
                      {shownEntry.nextAt === undefined ? null : (
                        <p className="wrap-anywhere">
                          <span className="text-muted-foreground">{gt("Next run:")}</span>{" "}
                          {formatDateTimeTimestamp(shownEntry.nextAt, timestampFormat) ||
                            shownEntry.nextAt}
                        </p>
                      )}
                      {shownEntry.lastFire === undefined ? null : (
                        <p className="wrap-anywhere">
                          <span className="text-muted-foreground">{gt("Last trigger:")}</span>{" "}
                          {shownEntry.lastFire.outcome}
                        </p>
                      )}
                      {phaseItems.length === 0 ? null : (
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="text-muted-foreground">{gt("Phases:")}</span>
                          <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {phaseItems.map(({ key: phaseKey, phase }, index) => (
                              <li
                                key={phaseKey}
                                className="inline-flex min-w-0 items-center gap-1.5"
                              >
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
                    </div>
                  ) : null}
                  {!shownEntry.enabled && triggerLabels.length > 0 ? (
                    <p className="text-muted-foreground wrap-anywhere">
                      {gt("Scheduled triggers are paused. You can still start it manually.")}
                    </p>
                  ) : null}
                </div>
              )}
              {allowed ? null : (
                <p
                  role="status"
                  className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground wrap-anywhere"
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
          <div className="shrink-0">
            <DialogFooter>
              <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
                {gt("Cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !allowed || !canRun}>
                {submitting ? <Spinner size="sm" /> : null}
                {submitting ? gt("Starting…") : runLabel}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
