import { workflowOutcomeLabel, workflowRunOutcome } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, WorkflowRun, WorkflowStudioEntry } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FolderIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDateTimeTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkflowAuthor } from "./WorkflowAuthor";
import { WorkflowLauncher } from "./WorkflowLauncher";
import { WorkflowProjectPanel, type WorkflowProjectSelection } from "./WorkflowProjectPanel";
import { WorkflowChip } from "./WorkflowRunFeed";
import { WorkflowSearch } from "./WorkflowSearch";
import { useWorkflowStudio } from "./useWorkflowStudio";
import { formatWorkflowTriggerLabel } from "./workflowTriggerLabel";

const MANAGED_PROJECT_PREFIX = "cox-project-";

export interface WorkflowLibraryGroup {
  readonly name: string;
  readonly versions: ReadonlyArray<WorkflowStudioEntry>;
  readonly latest: WorkflowStudioEntry;
}

type CatalogLoadResult =
  | { readonly revision: number; readonly entries: ReadonlyArray<WorkflowStudioEntry> }
  | { readonly revision: number; readonly error: string };

/** One row per workflow name, newest version first, with every registered version kept. */
export function groupWorkflowLibraryEntries(
  entries: ReadonlyArray<WorkflowStudioEntry>,
): ReadonlyArray<WorkflowLibraryGroup> {
  const byName = new Map<string, Array<WorkflowStudioEntry>>();
  for (const entry of entries) {
    const versions = byName.get(entry.name);
    if (versions === undefined) byName.set(entry.name, [entry]);
    else versions.push(entry);
  }
  return [...byName.entries()]
    .map(([name, versions]) => {
      const sorted = versions.toSorted((left, right) => right.version - left.version);
      return { name, versions: sorted, latest: sorted[0]! };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/** A run that failed, was blocked, failed a step, or is paused because a step failed. */
export function workflowRunFailed(run: WorkflowRun): boolean {
  const outcome = workflowRunOutcome(run);
  return (
    outcome?.kind === "failed" ||
    outcome?.kind === "blocked" ||
    (run.progress?.failed ?? 0) > 0 ||
    (run.pauses > 0 && run.pauseKind === undefined)
  );
}

const messageOf = (cause: unknown) =>
  cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : typeof cause === "string" && cause.trim().length > 0
      ? cause
      : "The workflow request failed.";

function When({
  value,
  withDate = false,
}: {
  readonly value: string;
  readonly withDate?: boolean;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const text = withDate
    ? formatDateTimeTimestamp(value, timestampFormat)
    : formatShortTimestamp(value, timestampFormat);
  return (
    <time dateTime={value} className="tabular-nums">
      {text || value}
    </time>
  );
}

function SectionHeading({ children }: { readonly children: string }) {
  return (
    <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </h3>
  );
}

/**
 * Saved workflows on one environment: browse what is registered, see how each ran and what it
 * declares, start one, turn its automatic triggers on or off, and hand edits to an agent. Project
 * snapshots are edited in their own panel, never as mutable global files.
 */
export function WorkflowLibrary({
  environmentId,
  threadId,
  preferredProjectId,
  fromKnowledge = false,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId?: string | undefined;
  readonly preferredProjectId?: string | undefined;
  readonly fromKnowledge?: boolean | undefined;
  readonly onClose: () => void;
  readonly onStarted?: ((runId: string) => void) | undefined;
}) {
  const { t: gt } = useTranslation();
  const navigate = useNavigate();
  const wide = useMediaQuery("md");
  const { allowed, call } = useWorkflowStudio(environmentId);
  const [revision, setRevision] = useState(0);
  const catalogGeneration = useRef(0);
  const [loaded, setLoaded] = useState<{
    readonly revision: number | null;
    readonly entries: ReadonlyArray<WorkflowStudioEntry> | null;
    readonly error: string | null;
  }>({ revision: null, entries: null, error: null });
  const [view, setView] = useState<"workflows" | "projects">(() =>
    fromKnowledge ? "projects" : "workflows",
  );
  const [query, setQuery] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [failedOnly, setFailedOnly] = useState(false);
  const [busyTrigger, setBusyTrigger] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [launching, setLaunching] = useState<WorkflowStudioEntry | null>(null);
  const [projectReturnTarget, setProjectReturnTarget] = useState<WorkflowProjectSelection | null>(
    null,
  );
  const [authoring, setAuthoring] = useState<{
    readonly file?: string;
    readonly source?: string;
  } | null>(null);

  const definitions = useEnvironmentQuery(
    allowed ? serverEnvironment.workflowDefinition({ environmentId, input: {} }) : null,
  );
  const live = useEnvironmentQuery(
    allowed ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );

  const entries = loaded.entries;
  const catalogError = loaded.revision === revision ? loaded.error : null;
  const loading = loaded.revision !== revision;

  const loadCatalog = useCallback((): Promise<CatalogLoadResult> => {
    const requestedRevision = revision;
    return call({ action: "catalog" }).then(
      (result): CatalogLoadResult => ({
        revision: requestedRevision,
        entries: result.entries ?? [],
      }),
      (cause: unknown): CatalogLoadResult => ({
        revision: requestedRevision,
        error: messageOf(cause),
      }),
    );
  }, [call, revision]);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    const generation = ++catalogGeneration.current;
    void loadCatalog().then((result) => {
      if (cancelled || catalogGeneration.current !== generation) return;
      setLoaded((current) => ({
        revision: result.revision,
        entries: "entries" in result ? result.entries : current.entries,
        error: "error" in result ? result.error : null,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [allowed, loadCatalog]);

  const groups = useMemo(() => groupWorkflowLibraryEntries(entries ?? []), [entries]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredGroups =
    normalizedQuery === ""
      ? groups
      : groups.filter((group) => {
          const entry = group.latest;
          return [group.name, entry.description, entry.file, ...entry.phases].some((text) =>
            text.toLocaleLowerCase().includes(normalizedQuery),
          );
        });
  const selectedGroup =
    filteredGroups.find((group) => group.name === selectedName) ?? filteredGroups[0] ?? null;
  const selectedEntry =
    selectedGroup === null
      ? null
      : selectedGroup.name === selectedName
        ? (selectedGroup.versions.find((candidate) => candidate.version === selectedVersion) ??
          selectedGroup.latest)
        : selectedGroup.latest;
  const lastFire = selectedEntry?.lastFire;
  const lastRunId = lastFire?.runId;
  const managedSelected =
    selectedEntry !== null &&
    (selectedEntry.projectId !== undefined ||
      selectedEntry.file.startsWith(MANAGED_PROJECT_PREFIX));

  const workflowRuns = useMemo(() => {
    if (!allowed || selectedGroup === null || live.data === null) return [];
    return live.data.runs
      .filter((run) => run.workflow === selectedGroup.name)
      .toSorted((left, right) =>
        left.startedAt === right.startedAt ? 0 : left.startedAt < right.startedAt ? 1 : -1,
      );
  }, [allowed, live.data, selectedGroup]);
  const failedRuns = useMemo(() => workflowRuns.filter(workflowRunFailed), [workflowRuns]);
  const shownRuns = failedOnly ? failedRuns : workflowRuns;

  const openRun = (runId: string) => {
    onClose();
    void navigate({ to: "/workflows", search: { env: environmentId, run: runId } });
  };

  const chooseGroup = (name: string) => {
    setSelectedName(name);
    setSelectedVersion(null);
    setDetailOpen(true);
    setFailedOnly(false);
    setActionError(null);
  };

  const clearQuery = () => {
    setQuery("");
    setFailedOnly(false);
    setActionError(null);
    if (!wide) setDetailOpen(false);
  };

  const modifyWithAgent = (entry: WorkflowStudioEntry) => {
    if (
      !allowed ||
      entry.projectId !== undefined ||
      entry.file.startsWith(MANAGED_PROJECT_PREFIX)
    ) {
      return;
    }
    const file = definitions.data?.files.find((candidate) => candidate.name === entry.file);
    if (file === undefined) {
      setActionError(
        gt(
          "Could not read {file} from the server. Try again once the workflow files have loaded.",
          {
            file: entry.file,
          },
        ),
      );
      definitions.refresh();
      return;
    }
    setActionError(null);
    setAuthoring({ file: entry.file, source: file.source });
  };

  const setTriggers = async (entry: WorkflowStudioEntry, enabled: boolean) => {
    if (!allowed || busyTrigger !== null || entry.version !== selectedGroup?.latest.version) return;
    const message = enabled
      ? gt(
          "Turn on automatic triggers for {name}? It will start runs on its own whenever a trigger fires, without asking you first.",
          { name: entry.name },
        )
      : gt(
          "Turn off automatic triggers for {name}? Triggers will stop starting runs until you turn them on again. You can still run it by hand.",
          { name: entry.name },
        );
    const confirmed = await (requestConfirmDialog(message) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusyTrigger(entry.name);
    setActionError(null);
    await call({
      action: "triggers",
      workflow: entry.name,
      version: entry.version,
      fingerprint: entry.fingerprint,
      enabled,
    })
      .then(
        (result) => {
          setLoaded((current) => ({
            ...current,
            entries:
              result.entries !== undefined
                ? result.entries
                : current.entries === null
                  ? null
                  : current.entries.map((candidate) =>
                      candidate.name === entry.name && candidate.version === entry.version
                        ? { ...candidate, enabled }
                        : candidate,
                    ),
          }));
        },
        (cause: unknown) => {
          setActionError(messageOf(cause));
        },
      )
      .finally(() => {
        setBusyTrigger(null);
      });
  };

  const statusLabel = (status: WorkflowRun["status"]) => {
    switch (status) {
      case "running":
        return gt("Running");
      case "waiting":
        return gt("Waiting");
      case "paused":
        return gt("Paused");
      case "completed":
        return gt("Completed");
      case "stopped":
        return gt("Stopped");
      case "skipped":
        return gt("Skipped");
      case "cancelled":
        return gt("Cancelled");
    }
  };

  if (launching !== null) {
    return (
      <WorkflowLauncher
        environmentId={environmentId}
        entry={launching}
        {...(threadId === undefined ? {} : { threadId })}
        onStarted={(runId) => {
          onStarted?.(runId);
          onClose();
        }}
        onClose={() => setLaunching(null)}
      />
    );
  }
  if (authoring !== null) {
    return (
      <WorkflowAuthor
        environmentId={environmentId}
        {...(authoring.file === undefined ? {} : { file: authoring.file })}
        {...(authoring.source === undefined ? {} : { source: authoring.source })}
        onClose={() => setAuthoring(null)}
        onSaved={() => {
          setAuthoring(null);
          setRevision((current) => current + 1);
          definitions.refresh();
        }}
      />
    );
  }

  const showDetail = selectedGroup !== null && (wide || detailOpen);
  const showList = wide || !detailOpen;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup width="4xl" clipped>
        <div className="flex h-[min(88dvh,48rem)] max-h-[min(88dvh,48rem)] min-h-0 flex-col max-sm:h-[88dvh] max-sm:max-h-[88dvh]">
          <header className="flex shrink-0 items-center gap-2 border-b py-2.5 ps-4 pe-12 sm:py-3 sm:ps-5">
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <DialogTitle withIcon>
                <BookOpenIcon aria-hidden className="me-1.5 size-4 text-muted-foreground" />
                {gt("Workflow library")}
              </DialogTitle>
              <div className="min-w-0 max-sm:sr-only">
                <DialogDescription>
                  {gt("Browse saved workflows, see their runs, and start one.")}
                </DialogDescription>
              </div>
            </div>
            {allowed ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
                <WorkflowSearch environmentId={environmentId} onOpen={openRun} />
                {view === "workflows" ? (
                  <Button
                    size="sm"
                    aria-label={gt("New workflow")}
                    onClick={() => {
                      setActionError(null);
                      setAuthoring({});
                    }}
                  >
                    <PlusIcon />
                    <span className="hidden sm:inline">{gt("New workflow")}</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </header>

          {!allowed ? (
            <div
              role="status"
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
            >
              <CircleAlertIcon aria-hidden className="size-6 text-muted-foreground" />
              <p className="text-sm font-medium">{gt("Workflow library is read-only here")}</p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {gt(
                  "You don’t have permission to view or manage workflows on this environment. Ask for terminal access on the server.",
                )}
              </p>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 sm:px-4">
                <ToggleGroup
                  aria-label={gt("Library section")}
                  size="sm"
                  value={[view]}
                  onValueChange={(next) => {
                    const section = next[0];
                    if (section === "projects" || section === "workflows") {
                      if (section === "workflows") setProjectReturnTarget(null);
                      setView(section);
                    }
                  }}
                >
                  <Toggle value="workflows">{gt("Workflows")}</Toggle>
                  <Toggle value="projects">{gt("Projects")}</Toggle>
                </ToggleGroup>
                {view === "workflows" ? (
                  <div className="relative w-44 max-w-full sm:w-56">
                    <Input
                      type="search"
                      size="sm"
                      dir="auto"
                      aria-label={gt("Filter workflows")}
                      placeholder={gt("Filter workflows")}
                      value={query}
                      hasEndAddon={query !== ""}
                      onChange={(event) => {
                        setQuery(event.currentTarget.value);
                        setFailedOnly(false);
                        setActionError(null);
                        if (!wide) setDetailOpen(false);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && query !== "") {
                          event.preventDefault();
                          clearQuery();
                        }
                      }}
                    />
                    {query === "" ? null : (
                      <div className="absolute inset-y-0 end-1 flex items-center">
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Clear search")}
                          onClick={clearQuery}
                        >
                          <XIcon aria-hidden />
                        </Button>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {actionError === null ? null : (
                <div
                  role="alert"
                  className="flex shrink-0 items-center gap-2 border-b bg-destructive/4 px-4 py-2 text-xs"
                >
                  <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                  <span className="min-w-0 flex-1 text-destructive-foreground">{actionError}</span>
                  <Button size="xs" variant="ghost" onClick={() => setActionError(null)}>
                    {gt("Dismiss")}
                  </Button>
                </div>
              )}

              {view === "projects" ? (
                <div className="min-h-0 flex-1 overflow-auto">
                  <WorkflowProjectPanel
                    environmentId={environmentId}
                    preferredProjectId={preferredProjectId}
                    hideKnowledge={fromKnowledge}
                    initialSelection={projectReturnTarget}
                    onLaunch={(entry) => {
                      setProjectReturnTarget(
                        entry.projectId === undefined
                          ? null
                          : { projectId: entry.projectId, file: entry.file },
                      );
                      setLaunching(entry);
                    }}
                    onChanged={(next) => {
                      if (next === undefined) {
                        setRevision((current) => current + 1);
                        return;
                      }
                      catalogGeneration.current += 1;
                      setLoaded({ revision, entries: next, error: null });
                    }}
                  />
                </div>
              ) : entries === null && loading ? (
                <p className="p-6 text-sm text-muted-foreground" role="status">
                  {gt("Loading saved workflows…")}
                </p>
              ) : catalogError !== null && entries === null ? (
                <div role="alert" className="flex flex-col items-start gap-3 p-6 text-sm">
                  <p className="font-medium text-destructive-foreground">
                    {gt("Could not load saved workflows")}
                  </p>
                  <p className="text-xs text-muted-foreground">{catalogError}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setRevision((current) => current + 1)}
                  >
                    <RefreshCwIcon />
                    {gt("Try again")}
                  </Button>
                </div>
              ) : (
                <div className="flex min-h-0 min-w-0 flex-1">
                  <aside
                    aria-label={gt("Saved workflows")}
                    hidden={!showList}
                    className={cn(
                      "flex min-h-0 min-w-0 flex-col border-e",
                      wide ? "w-64 shrink-0 lg:w-72" : "w-full flex-1 border-e-0",
                    )}
                  >
                    {catalogError === null ? null : (
                      <div
                        role="alert"
                        className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground"
                      >
                        <span className="min-w-0 flex-1">{catalogError}</span>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setRevision((current) => current + 1)}
                        >
                          {gt("Retry")}
                        </Button>
                      </div>
                    )}
                    {groups.length === 0 ? (
                      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                        <BookOpenIcon aria-hidden className="size-6 text-muted-foreground" />
                        <p className="text-sm font-medium">{gt("No saved workflows yet")}</p>
                        <p className="max-w-xs text-xs text-muted-foreground">
                          {gt(
                            "Describe a workflow to an agent, or run a project workflow in the Projects section.",
                          )}
                        </p>
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button size="sm" onClick={() => setAuthoring({})}>
                            <SparklesIcon />
                            {gt("Create with agent")}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setView("projects")}>
                            <FolderIcon />
                            {gt("Projects")}
                          </Button>
                        </div>
                      </div>
                    ) : filteredGroups.length === 0 ? (
                      <p className="p-6 text-center text-xs text-muted-foreground">
                        {gt("No workflow matches that filter.")}
                      </p>
                    ) : (
                      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                        {filteredGroups.map((group) => {
                          const entry = group.latest;
                          const current = selectedGroup?.name === group.name;
                          const failed = group.versions.some((candidate) => {
                            const outcome = candidate.lastFire?.outcome;
                            return outcome !== undefined && /fail|error/i.test(outcome);
                          });
                          return (
                            <li key={group.name}>
                              <button
                                type="button"
                                aria-current={current ? "true" : undefined}
                                onClick={() => chooseGroup(group.name)}
                                className={cn(
                                  "flex w-full min-w-0 items-start gap-2.5 rounded-md border border-transparent px-2.5 py-2 text-start outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                                  current && "border-border bg-accent shadow-xs",
                                )}
                              >
                                <span className="mt-0.5">
                                  <WorkflowChip name={group.name} />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      dir="auto"
                                      className={cn(
                                        "min-w-0 flex-1 truncate text-sm",
                                        current ? "font-semibold" : "font-medium",
                                      )}
                                    >
                                      {group.name}
                                    </span>
                                    {failed ? (
                                      <CircleAlertIcon
                                        aria-label={gt("Last trigger failed")}
                                        className="size-3.5 shrink-0 text-destructive"
                                      />
                                    ) : null}
                                  </span>
                                  <span
                                    dir="auto"
                                    className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground"
                                  >
                                    {entry.description.trim() || gt("No description.")}
                                  </span>
                                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span>{gt("v{version}", { version: entry.version })}</span>
                                    {group.versions.length > 1 ? (
                                      <span>
                                        {gt("{count} versions", { count: group.versions.length })}
                                      </span>
                                    ) : null}
                                    {entry.projectId === undefined &&
                                    !entry.file.startsWith(MANAGED_PROJECT_PREFIX) ? null : (
                                      <Badge size="sm" variant="outline">
                                        <FolderIcon aria-hidden className="size-2.5" />
                                        {gt("Project")}
                                      </Badge>
                                    )}
                                    <span>
                                      {entry.triggers.length === 0
                                        ? gt("Manual")
                                        : entry.enabled
                                          ? gt("Automatic")
                                          : gt("Triggers off")}
                                    </span>
                                  </span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </aside>

                  <section
                    aria-label={gt("Workflow details")}
                    hidden={!showDetail}
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                  >
                    {selectedGroup === null || selectedEntry === null ? (
                      <p className="p-6 text-center text-xs text-muted-foreground">
                        {gt("Pick a workflow to see its details.")}
                      </p>
                    ) : (
                      <>
                        <div className="flex shrink-0 flex-col gap-2 border-b px-3 py-2.5 sm:px-4">
                          <div className="flex items-start gap-2">
                            {wide ? null : (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={gt("Back to workflows")}
                                onClick={() => setDetailOpen(false)}
                              >
                                <ArrowLeftIcon />
                              </Button>
                            )}
                            <span className="mt-0.5">
                              <WorkflowChip name={selectedGroup.name} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <h2
                                  dir="auto"
                                  className="min-w-0 text-sm font-semibold break-words sm:text-base"
                                >
                                  {selectedEntry.name}
                                </h2>
                                {selectedGroup.versions.length > 1 ? null : (
                                  <Badge size="sm" variant="secondary">
                                    {gt("v{version}", { version: selectedEntry.version })}
                                  </Badge>
                                )}
                                {managedSelected ? (
                                  <Badge size="sm" variant="outline">
                                    <FolderIcon aria-hidden className="size-2.5" />
                                    {gt("Project snapshot")}
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                {selectedEntry.file}
                              </p>
                            </div>
                            <Button size="sm" onClick={() => setLaunching(selectedEntry)}>
                              <PlayIcon />
                              {gt("Run")}
                            </Button>
                          </div>
                          {selectedGroup.versions.length > 1 ? (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <div
                                role="group"
                                aria-label={gt("Versions")}
                                className="flex flex-wrap gap-1"
                              >
                                {selectedGroup.versions.map((candidate) => (
                                  <Button
                                    key={candidate.version}
                                    size="xs"
                                    variant={
                                      candidate.version === selectedEntry.version
                                        ? "default"
                                        : "outline"
                                    }
                                    aria-pressed={candidate.version === selectedEntry.version}
                                    onClick={() => {
                                      setSelectedName(selectedGroup.name);
                                      setSelectedVersion(candidate.version);
                                      setFailedOnly(false);
                                      setActionError(null);
                                    }}
                                  >
                                    {gt("v{version}", { version: candidate.version })}
                                  </Button>
                                ))}
                              </div>
                              <p className="text-[11px] text-muted-foreground">
                                {gt("Runs started here pin version {version}.", {
                                  version: selectedEntry.version,
                                })}
                              </p>
                            </div>
                          ) : null}
                        </div>

                        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
                          <section aria-label={gt("Description")}>
                            <p dir="auto" className="whitespace-pre-wrap text-sm">
                              {selectedEntry.description.trim() || gt("No description.")}
                            </p>
                          </section>

                          <section aria-label={gt("Phases")} className="space-y-1">
                            <SectionHeading>{gt("Phases")}</SectionHeading>
                            {selectedEntry.phases.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                {gt("This workflow declares no phases.")}
                              </p>
                            ) : (
                              <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                {selectedEntry.phases.map((phase, index) => (
                                  <li
                                    key={phase}
                                    className="inline-flex min-w-0 items-center gap-1.5"
                                  >
                                    {index === 0 ? null : (
                                      <ChevronRightIcon
                                        aria-hidden
                                        className="size-3 shrink-0 text-muted-foreground/70"
                                      />
                                    )}
                                    <span className="inline-flex min-w-0 items-center gap-1 rounded-full border bg-muted/32 px-2 py-0.5 text-xs">
                                      <span className="text-[10px] text-muted-foreground tabular-nums">
                                        {index + 1}
                                      </span>
                                      <span dir="auto" className="min-w-0 break-words">
                                        {phase}
                                      </span>
                                    </span>
                                  </li>
                                ))}
                              </ol>
                            )}
                          </section>

                          <section aria-label={gt("Recent runs")} className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h3 className="text-sm font-semibold">{gt("Recent runs")}</h3>
                              <ToggleGroup
                                aria-label={gt("Filter recent runs")}
                                size="sm"
                                value={[failedOnly ? "failed" : "all"]}
                                onValueChange={(next) => {
                                  setFailedOnly(next[0] === "failed");
                                }}
                              >
                                <Toggle value="all">{gt("All")}</Toggle>
                                <Toggle value="failed">
                                  {gt("Failed")}
                                  <span className="ms-1 text-muted-foreground tabular-nums">
                                    {failedRuns.length}
                                  </span>
                                </Toggle>
                              </ToggleGroup>
                            </div>
                            {live.data === null && live.error === null ? (
                              <p className="text-xs text-muted-foreground" role="status">
                                {gt("Loading recent runs…")}
                              </p>
                            ) : live.error !== null && live.data === null ? (
                              <p className="text-xs text-muted-foreground">
                                {gt("Could not load recent runs: {reason}", { reason: live.error })}
                              </p>
                            ) : shownRuns.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                {failedOnly
                                  ? gt("No failed runs.")
                                  : gt("This workflow has not run yet.")}
                              </p>
                            ) : (
                              <ul className="divide-y overflow-hidden rounded-lg border">
                                {shownRuns.map((run) => {
                                  const outcome = workflowRunOutcome(run);
                                  const failed = workflowRunFailed(run);
                                  const failedCount = run.progress?.failed ?? 0;
                                  const outcomeLabel =
                                    outcome === null
                                      ? null
                                      : gt(workflowOutcomeLabel(outcome.kind));
                                  const outcomeReason = outcome?.reason?.trim() ?? "";
                                  const failureBadge =
                                    failedCount > 0
                                      ? {
                                          variant:
                                            outcome?.kind === "blocked"
                                              ? ("warning" as const)
                                              : ("error" as const),
                                          label: gt("{count} failed", { count: failedCount }),
                                        }
                                      : outcome === null && failed
                                        ? { variant: "error" as const, label: gt("Failed") }
                                        : null;
                                  return (
                                    <li key={run.runId}>
                                      <button
                                        type="button"
                                        onClick={() => openRun(run.runId)}
                                        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                      >
                                        <span className="min-w-0 flex-1">
                                          <span className="flex min-w-0 items-center gap-1.5">
                                            <span
                                              dir="auto"
                                              className="min-w-0 flex-1 truncate text-sm"
                                            >
                                              {run.title.trim() || run.runId}
                                            </span>
                                            {failureBadge === null ? null : (
                                              <Badge size="sm" variant={failureBadge.variant}>
                                                {failureBadge.label}
                                              </Badge>
                                            )}
                                          </span>
                                          {outcomeReason === "" ? null : (
                                            <span
                                              dir="auto"
                                              className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground"
                                            >
                                              {outcomeReason}
                                            </span>
                                          )}
                                          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                                            <span>{outcomeLabel ?? statusLabel(run.status)}</span>
                                            <span>·</span>
                                            <span>
                                              {gt("v{version}", { version: run.version })}
                                            </span>
                                            <span>·</span>
                                            <When value={run.startedAt} />
                                          </span>
                                        </span>
                                        <ChevronRightIcon
                                          aria-hidden
                                          className="size-3.5 shrink-0 text-muted-foreground"
                                        />
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </section>

                          <section aria-label={gt("Automation")} className="space-y-2.5">
                            <SectionHeading>{gt("Automation")}</SectionHeading>
                            {selectedEntry.triggers.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                {gt("Started by hand only. This workflow declares no triggers.")}
                              </p>
                            ) : (
                              <>
                                <div className="flex flex-wrap gap-1.5">
                                  {selectedEntry.triggers.map((trigger) => (
                                    <Badge key={trigger} variant="secondary" layout="label">
                                      {formatWorkflowTriggerLabel(trigger, gt)}
                                    </Badge>
                                  ))}
                                </div>
                                <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                                  <div className="min-w-0">
                                    <p className="text-sm font-medium">{gt("Run automatically")}</p>
                                    <p className="text-xs text-muted-foreground">
                                      {selectedEntry.version !== selectedGroup.latest.version
                                        ? gt(
                                            "Automatic triggers can only be changed on the latest version (v{version}).",
                                            { version: selectedGroup.latest.version },
                                          )
                                        : selectedEntry.enabled
                                          ? gt("Triggers are on for this version.")
                                          : gt("Triggers are off. You can still run it by hand.")}
                                    </p>
                                  </div>
                                  <Switch
                                    checked={selectedEntry.enabled}
                                    disabled={
                                      !allowed ||
                                      busyTrigger === selectedEntry.name ||
                                      selectedEntry.version !== selectedGroup.latest.version
                                    }
                                    aria-label={gt("Run {name} automatically", {
                                      name: selectedEntry.name,
                                    })}
                                    onCheckedChange={(checked) => {
                                      void setTriggers(selectedEntry, checked);
                                    }}
                                  />
                                </div>
                              </>
                            )}
                            <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                              <dt className="text-muted-foreground">{gt("Next automatic run")}</dt>
                              <dd>
                                {selectedEntry.triggers.length === 0 ? (
                                  gt("None — this workflow has no triggers.")
                                ) : !selectedEntry.enabled ? (
                                  gt("Paused — automatic triggers are off.")
                                ) : selectedEntry.nextAt === undefined ? (
                                  gt("Waiting for its next trigger.")
                                ) : (
                                  <When value={selectedEntry.nextAt} withDate />
                                )}
                              </dd>
                              <dt className="text-muted-foreground">{gt("Last outcome")}</dt>
                              <dd>
                                {lastFire === undefined ? (
                                  gt("No trigger has fired yet.")
                                ) : (
                                  <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="font-medium">{lastFire.outcome}</span>
                                    <When value={lastFire.at} />
                                  </span>
                                )}
                              </dd>
                            </dl>
                            {lastFire === undefined ? null : (
                              <div className="rounded-lg border bg-muted/20 px-3 py-2 text-xs">
                                {lastFire.reason.trim() === "" ? null : (
                                  <p dir="auto" className="text-muted-foreground">
                                    {lastFire.reason}
                                  </p>
                                )}
                                {lastRunId === undefined ? null : (
                                  <div className="mt-2">
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => {
                                        if (lastRunId !== undefined) openRun(lastRunId);
                                      }}
                                    >
                                      {gt("Open run")}
                                    </Button>
                                  </div>
                                )}
                              </div>
                            )}
                          </section>

                          <section
                            aria-label={gt("Edit")}
                            className="flex flex-wrap items-center gap-2 border-t pt-3"
                          >
                            {!managedSelected ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => modifyWithAgent(selectedEntry)}
                              >
                                <SparklesIcon />
                                {gt("Modify with agent")}
                              </Button>
                            ) : (
                              <>
                                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                                  {gt(
                                    "This file is a read-only snapshot. Edit the project workflow in the workflow library instead.",
                                  )}
                                </p>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setProjectReturnTarget(
                                      selectedEntry.projectId === undefined
                                        ? null
                                        : {
                                            projectId: selectedEntry.projectId,
                                            file: selectedEntry.file,
                                          },
                                    );
                                    setView("projects");
                                  }}
                                >
                                  <FolderIcon />
                                  {gt("Open project panel")}
                                </Button>
                              </>
                            )}
                          </section>
                        </div>
                      </>
                    )}
                  </section>
                </div>
              )}
            </>
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
