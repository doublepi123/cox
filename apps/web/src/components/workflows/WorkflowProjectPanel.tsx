import type { EnvironmentId, WorkflowProjectFile, WorkflowStudioEntry } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CircleAlertIcon,
  FileCode2Icon,
  FolderIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldOffIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { ProjectKnowledgeSheet } from "../knowledge/KnowledgeLauncher";
import { useKnowledgeReadPermission } from "../knowledge/useProjectKnowledge";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { WorkflowAuthor } from "./WorkflowAuthor";
import { useWorkflowStudio } from "./useWorkflowStudio";

const messageOf = (cause: unknown) =>
  cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : typeof cause === "string" && cause.trim().length > 0
      ? cause
      : "The workflow request failed.";

interface Authoring {
  readonly projectId: string;
  readonly file?: string;
  readonly source?: string;
}

interface PendingChoices {
  readonly projectId: string;
  readonly file: string;
  readonly entries: ReadonlyArray<WorkflowStudioEntry>;
}

interface BusyAction {
  readonly projectId: string;
  readonly file: string;
  readonly kind: "run" | "remove";
}

type ProjectLoad = {
  readonly projectId: string | null;
  readonly revision: number;
  readonly files: ReadonlyArray<WorkflowProjectFile> | null;
  readonly error: string | null;
};

type ProjectLoadResult =
  | {
      readonly revision: number;
      readonly ok: true;
      readonly files: ReadonlyArray<WorkflowProjectFile>;
    }
  | { readonly revision: number; readonly ok: false; readonly error: string };

export interface WorkflowProjectSelection {
  readonly projectId: string;
  readonly file: string;
}

interface WorkflowProjectPanelProps {
  readonly environmentId: EnvironmentId;
  readonly initialSelection?: WorkflowProjectSelection | null | undefined;
  readonly preferredProjectId?: string | undefined;
  readonly hideKnowledge?: boolean | undefined;
  readonly onChanged: (entries?: ReadonlyArray<WorkflowStudioEntry>) => void;
  readonly onLaunch: (entry: WorkflowStudioEntry) => void;
}

/**
 * Project workflows on one environment. Pick a registered project, see the workflow files in
 * its `.cox/workflows` folder, and review each file's full source and helpers. Choosing Run loads
 * that exact file into the workflow library without starting it; automatic triggers stay a
 * separate switch in the library.
 */
export function WorkflowProjectPanel(props: WorkflowProjectPanelProps) {
  const preference = props.initialSelection?.projectId ?? props.preferredProjectId ?? "";
  return (
    <WorkflowProjectPanelContent key={`${props.environmentId}\u0000${preference}`} {...props} />
  );
}

function WorkflowProjectPanelContent({
  environmentId,
  initialSelection,
  preferredProjectId,
  hideKnowledge,
  onChanged,
  onLaunch,
}: WorkflowProjectPanelProps) {
  const { t: gt } = useTranslation();
  const wide = useMediaQuery("md");
  const { allowed, call } = useWorkflowStudio(environmentId);
  const projects = useProjects();
  const available = useMemo(
    () =>
      projects
        .filter(
          (project) =>
            project.environmentId === environmentId &&
            project.isScratch !== true &&
            (project.archivedAt === null || project.archivedAt === undefined),
        )
        .toSorted((left, right) => left.title.localeCompare(right.title)),
    [projects, environmentId],
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    () => initialSelection?.projectId ?? preferredProjectId ?? null,
  );
  const [loaded, setLoaded] = useState<ProjectLoad>({
    projectId: null,
    revision: 0,
    files: null,
    error: null,
  });
  const [revision, setRevision] = useState(0);
  const [selectedFile, setSelectedFile] = useState<WorkflowProjectSelection | null>(() =>
    initialSelection === null || initialSelection === undefined
      ? null
      : { projectId: initialSelection.projectId, file: initialSelection.file },
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingChoices, setPendingChoices] = useState<PendingChoices | null>(null);
  const [busyState, setBusyState] = useState<BusyAction | null>(null);
  const [authoring, setAuthoring] = useState<Authoring | null>(null);
  const [filter, setFilter] = useState("");
  const [knowledgeProjectId, setKnowledgeProjectId] = useState<string | null>(null);
  const busyRef = useRef<BusyAction | null>(null);
  const canReadKnowledge = useKnowledgeReadPermission(environmentId);

  const selectedProject =
    selectedProjectId === null
      ? (available[0] ?? null)
      : (available.find((project) => String(project.id) === selectedProjectId) ?? null);
  const activeProjectId = selectedProject === null ? null : String(selectedProject.id);
  const busyAction =
    busyState !== null && busyState.projectId === activeProjectId ? busyState : null;
  const files = loaded.projectId === activeProjectId ? loaded.files : null;
  const query = filter;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleFiles =
    files === null
      ? null
      : normalizedQuery === ""
        ? files
        : files.filter((file) => file.file.toLocaleLowerCase().includes(normalizedQuery));
  const knowledgeOpen =
    knowledgeProjectId !== null &&
    knowledgeProjectId === activeProjectId &&
    hideKnowledge !== true &&
    canReadKnowledge;
  const loadError =
    loaded.projectId === activeProjectId && loaded.revision === revision ? loaded.error : null;
  const loading =
    activeProjectId !== null &&
    (loaded.projectId !== activeProjectId || loaded.revision !== revision);

  const loadProject = useCallback(
    (projectId: string): Promise<ProjectLoadResult> => {
      const requestedRevision = revision;
      return call({ action: "project", projectId }).then(
        (result): ProjectLoadResult => ({
          revision: requestedRevision,
          ok: true,
          files: result.files ?? [],
        }),
        (cause: unknown): ProjectLoadResult => ({
          revision: requestedRevision,
          ok: false,
          error: messageOf(cause),
        }),
      );
    },
    [call, revision],
  );

  useEffect(() => {
    if (!allowed || activeProjectId === null) return;
    let cancelled = false;
    void loadProject(activeProjectId).then((result) => {
      if (cancelled) return;
      setLoaded((current) => ({
        projectId: activeProjectId,
        revision: result.revision,
        files: result.ok
          ? result.files
          : current.projectId === activeProjectId
            ? current.files
            : null,
        error: result.ok ? null : result.error,
      }));
      if (result.ok) {
        setSelectedFile((current) =>
          current !== null &&
          current.projectId === activeProjectId &&
          !result.files.some((file) => file.file === current.file)
            ? null
            : current,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeProjectId, allowed, loadProject]);

  useEffect(() => {
    if (activeProjectId === null) return;
    return () => {
      busyRef.current = null;
    };
  }, [activeProjectId]);

  const selected =
    visibleFiles === null || selectedFile === null || selectedFile.projectId !== activeProjectId
      ? null
      : (visibleFiles.find((file) => file.file === selectedFile.file) ?? null);
  const choices =
    pendingChoices !== null &&
    pendingChoices.projectId === activeProjectId &&
    selected !== null &&
    selected.file === pendingChoices.file
      ? pendingChoices.entries
      : null;
  const detailOpen = selected !== null;
  const showList = wide || !detailOpen;
  const showDetail = wide || detailOpen;

  const isCurrentAction = (action: BusyAction) => busyRef.current === action;

  const beginAction = (kind: BusyAction["kind"], file: string): BusyAction | null => {
    if (!allowed || activeProjectId === null || busyRef.current !== null) return null;
    const action: BusyAction = { projectId: activeProjectId, file, kind };
    busyRef.current = action;
    setBusyState(action);
    setActionError(null);
    setPendingChoices(null);
    return action;
  };

  const endAction = (action: BusyAction) => {
    if (busyRef.current !== action) return;
    busyRef.current = null;
    setBusyState(null);
  };

  const runAction = (action: BusyAction, task: () => Promise<void>) => {
    void task()
      .catch((cause: unknown) => {
        if (isCurrentAction(action)) setActionError(messageOf(cause));
      })
      .finally(() => {
        endAction(action);
      });
  };

  const showFiles = (projectId: string, nextFiles: ReadonlyArray<WorkflowProjectFile>) => {
    setLoaded((current) =>
      current.projectId === projectId ? { ...current, files: nextFiles, error: null } : current,
    );
    setSelectedFile((current) =>
      current !== null &&
      current.projectId === projectId &&
      !nextFiles.some((file) => file.file === current.file)
        ? null
        : current,
    );
  };

  const chooseProject = (next: string) => {
    if (next === activeProjectId) return;
    busyRef.current = null;
    setBusyState(null);
    setPendingChoices(null);
    setSelectedProjectId(next);
    setSelectedFile(null);
    setFilter("");
    setKnowledgeProjectId(null);
    setActionError(null);
  };

  const changeFilter = (value: string) => {
    setFilter(value);
    setPendingChoices(null);
  };

  const refresh = () => {
    if (loading || busyAction !== null) return;
    setActionError(null);
    setPendingChoices(null);
    setRevision((current) => current + 1);
  };

  const openCreate = () => {
    if (!allowed || activeProjectId === null || busyAction !== null) return;
    setActionError(null);
    setPendingChoices(null);
    setKnowledgeProjectId(null);
    setAuthoring({ projectId: activeProjectId });
  };

  const openEdit = (file: WorkflowProjectFile) => {
    if (!allowed || activeProjectId === null || busyAction !== null) return;
    setActionError(null);
    setPendingChoices(null);
    setKnowledgeProjectId(null);
    setAuthoring({ projectId: activeProjectId, file: file.file, source: file.source });
  };

  const removeFromLibrary = (file: WorkflowProjectFile) => {
    const action = beginAction("remove", file.file);
    if (action === null) return;
    const { projectId } = action;
    runAction(action, async () => {
      const confirmed = await (requestConfirmDialog(
        gt(
          "Remove {file} from the library? This turns off automatic triggers and keeps the file in your project.",
          { file: file.file },
        ),
      ) ?? Promise.resolve(false));
      if (!confirmed || !isCurrentAction(action)) return;
      const result = await call({
        action: "trust",
        projectId,
        file: file.file,
        fingerprint: file.fingerprint,
        enabled: false,
      });
      if (!isCurrentAction(action)) return;
      if (result.files !== undefined) {
        showFiles(projectId, result.files);
      } else {
        setLoaded((current) =>
          current.projectId === projectId && current.files !== null
            ? {
                ...current,
                files: current.files.map((candidate) =>
                  candidate.file === file.file ? { ...candidate, trusted: false } : candidate,
                ),
              }
            : current,
        );
      }
      onChanged();
    });
  };

  const runFile = (file: WorkflowProjectFile) => {
    if (file.problem !== undefined) return;
    const action = beginAction("run", file.file);
    if (action === null) return;
    const { projectId } = action;
    runAction(action, async () => {
      const activated = await call({
        action: "trust",
        projectId,
        file: file.file,
        fingerprint: file.fingerprint,
        enabled: true,
      });
      if (!isCurrentAction(action)) return;
      if (activated.files !== undefined) {
        showFiles(projectId, activated.files);
      } else {
        setLoaded((current) =>
          current.projectId === projectId && current.files !== null
            ? {
                ...current,
                files: current.files.map((candidate) =>
                  candidate.file === file.file ? { ...candidate, trusted: true } : candidate,
                ),
              }
            : current,
        );
      }
      const catalog = await call({ action: "catalog" });
      if (!isCurrentAction(action)) return;
      const entries = catalog.entries ?? [];
      onChanged(entries);
      const matches = entries.filter(
        (entry) => entry.projectId === projectId && entry.file === file.file,
      );
      if (matches.length === 0) {
        setActionError(gt("No workflow was found in this project file."));
        return;
      }
      if (matches.length === 1) {
        endAction(action);
        onLaunch(matches[0]!);
        return;
      }
      setPendingChoices({
        projectId,
        file: file.file,
        entries: matches.toSorted(
          (left, right) =>
            left.name.localeCompare(right.name) ||
            right.version - left.version ||
            left.fingerprint.localeCompare(right.fingerprint),
        ),
      });
    });
  };

  if (authoring !== null) {
    return (
      <WorkflowAuthor
        environmentId={environmentId}
        projectId={authoring.projectId}
        {...(authoring.file === undefined ? {} : { file: authoring.file })}
        {...(authoring.source === undefined ? {} : { source: authoring.source })}
        onClose={() => setAuthoring(null)}
        onSaved={() => {
          setAuthoring(null);
          setRevision((current) => current + 1);
          onChanged();
        }}
      />
    );
  }

  if (!allowed) {
    return (
      <div
        role="status"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <CircleAlertIcon aria-hidden className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium">{gt("Project workflows are read-only here")}</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {gt(
            "You don’t have permission to manage project workflows on this environment. Ask for terminal access on the server.",
          )}
        </p>
      </div>
    );
  }

  if (available.length === 0) {
    return (
      <div
        role="status"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <FolderIcon aria-hidden className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium">{gt("No projects registered on this environment")}</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {gt("Add a project to this environment to use files in its .cox/workflows folder.")}
        </p>
      </div>
    );
  }

  const loadedCount = files?.filter((file) => file.trusted).length ?? 0;
  const dependencies = selected?.dependencies ?? [];
  const busy = busyAction !== null;

  return (
    <>
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 sm:px-4">
          <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-36 flex-1 sm:max-w-56">
            <Select<string>
              value={activeProjectId ?? ""}
              onValueChange={(next) => {
                if (next !== null) chooseProject(next);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Project")}>
                <SelectValue placeholder={gt("Choose a project")}>
                  {selectedProject?.title ?? gt("Choose a project")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {available.map((project) => (
                  <SelectItem key={project.id} value={project.id} label={project.title}>
                    <span dir="auto" className="truncate">
                      {project.title}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {selectedProject === null ? null : (
            <span
              dir="ltr"
              title={selectedProject.workspaceRoot}
              className="hidden min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground md:block"
            >
              {selectedProject.workspaceRoot}
            </span>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {!hideKnowledge && canReadKnowledge && selectedProject !== null ? (
              <Button
                size="sm"
                variant="outline"
                aria-label={gt("Project knowledge")}
                aria-haspopup="dialog"
                aria-expanded={knowledgeOpen}
                onClick={() => setKnowledgeProjectId(activeProjectId)}
              >
                <BookOpenIcon />
                <span className="hidden sm:inline">{gt("Project knowledge")}</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              aria-label={gt("Refresh project workflows")}
              disabled={activeProjectId === null || loading || busy}
              onClick={refresh}
            >
              <RefreshCwIcon className={cn(loading && "motion-safe:animate-spin")} />
              <span className="hidden sm:inline">{gt("Refresh")}</span>
            </Button>
            <Button
              size="sm"
              aria-label={gt("New project workflow")}
              disabled={activeProjectId === null || busy}
              onClick={openCreate}
            >
              <PlusIcon />
              <span className="hidden sm:inline">{gt("New project workflow")}</span>
            </Button>
          </div>
        </div>

        {actionError === null ? null : (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-b bg-destructive/4 px-3 py-2 text-xs sm:px-4"
          >
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
            <span className="min-w-0 flex-1 break-words text-destructive-foreground">
              {actionError}
            </span>
            <Button size="xs" variant="ghost" onClick={() => setActionError(null)}>
              {gt("Dismiss")}
            </Button>
          </div>
        )}

        {activeProjectId === null ? (
          <div
            role="status"
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
          >
            <FolderIcon aria-hidden className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">{gt("Choose a project")}</p>
          </div>
        ) : files === null && loading ? (
          <p className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
            <Spinner size="sm" tone="muted" />
            {gt("Loading project workflows…")}
          </p>
        ) : files === null && loadError !== null ? (
          <div role="alert" className="flex flex-col items-start gap-3 p-6 text-sm">
            <p className="font-medium text-destructive-foreground">
              {gt("Could not load project workflows")}
            </p>
            <p className="break-words text-xs text-muted-foreground">{loadError}</p>
            <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>
              <RefreshCwIcon />
              {gt("Try again")}
            </Button>
          </div>
        ) : files === null ? null : files.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <FileCode2Icon aria-hidden className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">{gt("No project workflows yet")}</p>
            <p className="max-w-sm text-xs text-muted-foreground">
              {gt("Add workflow files under .cox/workflows in this project, then choose Run here.")}
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1">
            <aside
              aria-label={gt("Project workflow files")}
              hidden={!showList}
              className={cn(
                "flex min-h-0 min-w-0 flex-col border-e",
                wide ? "w-64 shrink-0 lg:w-72" : "w-full flex-1 border-e-0",
              )}
            >
              {loadError === null ? null : (
                <div
                  role="alert"
                  className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground"
                >
                  <span className="min-w-0 flex-1 break-words">{loadError}</span>
                  <Button size="xs" variant="ghost" disabled={loading} onClick={refresh}>
                    {gt("Retry")}
                  </Button>
                </div>
              )}
              <div className="shrink-0 border-b px-2.5 py-2">
                <InputGroup>
                  <InputGroupAddon>
                    <SearchIcon aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    size="sm"
                    aria-label={gt("Search files")}
                    placeholder={gt("Search files")}
                    value={query}
                    onChange={(event) => changeFilter(event.currentTarget.value)}
                  />
                  {query === "" ? null : (
                    <InputGroupAddon align="inline-end">
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Clear search")}
                        onClick={() => changeFilter("")}
                      >
                        <XIcon />
                      </Button>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-[11px] text-muted-foreground">
                <span>
                  {gt("{loaded} of {total} in library", {
                    loaded: loadedCount,
                    total: files.length,
                  })}
                </span>
                {loading ? <Spinner size="xs" tone="muted" /> : null}
              </div>
              {visibleFiles !== null && visibleFiles.length === 0 ? (
                <div
                  role="status"
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
                >
                  <SearchIcon aria-hidden className="size-5 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground">
                    {gt("No files match your search.")}
                  </p>
                </div>
              ) : (
                <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                  {(visibleFiles ?? []).map((file) => {
                    const current = selected !== null && selected.file === file.file;
                    const helpers = file.dependencies?.length ?? 0;
                    return (
                      <li key={file.file}>
                        <button
                          type="button"
                          aria-current={current ? "true" : undefined}
                          onClick={() => {
                            if (
                              activeProjectId !== null &&
                              (selectedFile?.projectId !== activeProjectId ||
                                selectedFile.file !== file.file)
                            ) {
                              setPendingChoices(null);
                            }
                            if (activeProjectId !== null) {
                              setSelectedFile({ projectId: activeProjectId, file: file.file });
                            }
                            setActionError(null);
                          }}
                          className={cn(
                            "flex w-full min-w-0 items-start gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-start outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                            current && "bg-accent/70",
                          )}
                        >
                          <FileCode2Icon
                            aria-hidden
                            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                dir="ltr"
                                className="min-w-0 flex-1 truncate font-mono text-xs font-medium"
                              >
                                {file.file}
                              </span>
                              {file.problem === undefined ? null : (
                                <CircleAlertIcon
                                  aria-label={gt("Has a problem")}
                                  className="size-3.5 shrink-0 text-destructive"
                                />
                              )}
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Badge size="sm" variant={file.trusted ? "success" : "outline"}>
                                {file.trusted ? gt("In library") : gt("Not loaded")}
                              </Badge>
                              <span>
                                {helpers === 0
                                  ? gt("No helpers")
                                  : helpers === 1
                                    ? gt("1 helper")
                                    : gt("{count} helpers", { count: helpers })}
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
              aria-label={gt("File review")}
              hidden={!showDetail}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              {selected === null ? (
                <p className="p-6 text-center text-xs text-muted-foreground">
                  {gt("Pick a workflow file to review its source and helpers.")}
                </p>
              ) : (
                <>
                  <div className="shrink-0 space-y-2 border-b px-3 py-3 sm:px-4">
                    <div className="flex min-w-0 items-start gap-2">
                      {wide ? null : (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={gt("Back to files")}
                          onClick={() => setSelectedFile(null)}
                        >
                          <ArrowLeftIcon />
                        </Button>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <h3
                            dir="ltr"
                            className="min-w-0 max-w-full font-mono text-sm font-semibold break-all"
                          >
                            {selected.file}
                          </h3>
                          <Badge size="sm" variant={selected.trusted ? "success" : "outline"}>
                            {selected.trusted ? gt("In library") : gt("Not loaded")}
                          </Badge>
                        </div>
                        <p
                          title={selected.fingerprint}
                          className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
                        >
                          <span aria-hidden>{gt("Fingerprint")}: </span>
                          {selected.fingerprint}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:px-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => openEdit(selected)}
                      >
                        <PencilIcon />
                        {gt("Edit")}
                      </Button>
                      {selected.trusted ? (
                        <Button
                          size="sm"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void removeFromLibrary(selected)}
                        >
                          {busyAction?.kind === "remove" && busyAction.file === selected.file ? (
                            <Spinner size="sm" />
                          ) : (
                            <ShieldOffIcon />
                          )}
                          {gt("Remove from library")}
                        </Button>
                      ) : null}
                      <div className="ms-auto">
                        <Button
                          size="sm"
                          disabled={busy || selected.problem !== undefined}
                          onClick={() => void runFile(selected)}
                        >
                          {busyAction?.kind === "run" && busyAction.file === selected.file ? (
                            <Spinner size="sm" />
                          ) : (
                            <PlayIcon />
                          )}
                          {gt("Run")}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
                    {choices === null ? null : (
                      <div
                        role="group"
                        aria-label={gt("Choose a workflow to run")}
                        className="space-y-2 rounded-lg border bg-muted/20 px-3 py-2"
                      >
                        <p className="text-sm font-medium">{gt("Choose a workflow to run")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {choices.map((entry) => (
                            <Button
                              key={`${entry.name}\u0000${entry.version}\u0000${entry.fingerprint}`}
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setPendingChoices(null);
                                onLaunch(entry);
                              }}
                            >
                              {gt("{name} v{version}", {
                                name: entry.name,
                                version: entry.version,
                              })}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {selected.problem === undefined ? null : (
                      <div
                        role="alert"
                        className="rounded-lg border border-destructive/32 bg-destructive/4 px-3 py-2 text-xs"
                      >
                        <p className="font-medium text-destructive-foreground">
                          {gt("This file cannot run yet")}
                        </p>
                        <p className="mt-1 break-words whitespace-pre-wrap text-muted-foreground">
                          {selected.problem}
                        </p>
                      </div>
                    )}

                    <div
                      role="note"
                      className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/8 px-3 py-2 text-xs"
                    >
                      <TriangleAlertIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      />
                      <p className="min-w-0 break-words text-foreground">
                        {gt(
                          "Saving or choosing Run loads this file and its helpers as Node.js code on the Cox server with access to files, credentials and the network. Review the code first.",
                        )}
                      </p>
                    </div>
                    <div
                      role="note"
                      className="rounded-lg border px-3 py-2 text-xs text-muted-foreground"
                    >
                      {gt(
                        "Automatic triggers are separate. Enable them for this version in the workflow library.",
                      )}
                    </div>

                    <section aria-label={gt("Source")} className="space-y-1.5">
                      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        {gt("Source")}
                      </h4>
                      <pre
                        dir="ltr"
                        tabIndex={0}
                        className="max-h-80 overflow-auto rounded-lg border bg-muted/30 p-2.5 font-mono text-[11px] leading-5 whitespace-pre select-text"
                      >
                        {selected.source}
                      </pre>
                    </section>

                    <section aria-label={gt("Helpers")} className="space-y-2">
                      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        {gt("Helpers")}
                      </h4>
                      {dependencies.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          {gt("This workflow imports no helper files.")}
                        </p>
                      ) : (
                        dependencies.map((dependency) => (
                          <div key={dependency.file} className="space-y-1">
                            <p dir="ltr" className="font-mono text-xs font-medium break-all">
                              {dependency.file}
                            </p>
                            <pre
                              dir="ltr"
                              tabIndex={0}
                              className="max-h-80 overflow-auto rounded-lg border bg-muted/30 p-2.5 font-mono text-[11px] leading-5 whitespace-pre select-text"
                            >
                              {dependency.source}
                            </pre>
                          </div>
                        ))
                      )}
                    </section>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>
      {knowledgeOpen && selectedProject !== null ? (
        <ProjectKnowledgeSheet
          environmentId={environmentId}
          projectId={selectedProject.id}
          onClose={() => setKnowledgeProjectId(null)}
        />
      ) : null}
    </>
  );
}
