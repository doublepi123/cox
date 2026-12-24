import type { EnvironmentId, WorkflowProjectFile } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  FileCode2Icon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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

/**
 * Project workflows on one environment. Pick a registered project, see the workflow files in
 * its `.cox/workflows` folder, review each file's full source and helpers, then trust or revoke
 * that exact content. Nothing runs until a file is trusted; automatic triggers stay a separate
 * switch in the workflow library.
 */
export function WorkflowProjectPanel({
  environmentId,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly onChanged: () => void;
}) {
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
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<ProjectLoad>({
    projectId: null,
    revision: 0,
    files: null,
    error: null,
  });
  const [revision, setRevision] = useState(0);
  const [selectedFile, setSelectedFile] = useState<{
    readonly projectId: string;
    readonly file: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [authoring, setAuthoring] = useState<Authoring | null>(null);

  const selectedProject =
    available.find((project) => String(project.id) === selectedProjectId) ?? available[0] ?? null;
  const activeProjectId = selectedProject === null ? null : String(selectedProject.id);
  const files = loaded.projectId === activeProjectId ? loaded.files : null;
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

  const selected =
    files === null || selectedFile === null || selectedFile.projectId !== activeProjectId
      ? null
      : (files.find((file) => file.file === selectedFile.file) ?? null);
  const detailOpen = selected !== null;
  const showList = wide || !detailOpen;
  const showDetail = wide || detailOpen;

  const chooseProject = (next: string) => {
    if (next === activeProjectId) return;
    setSelectedProjectId(next);
    setSelectedFile(null);
    setActionError(null);
  };

  const refresh = () => {
    if (loading) return;
    setActionError(null);
    setRevision((current) => current + 1);
  };

  const openCreate = () => {
    if (!allowed || activeProjectId === null) return;
    setActionError(null);
    setAuthoring({ projectId: activeProjectId });
  };

  const openEdit = (file: WorkflowProjectFile) => {
    if (!allowed || activeProjectId === null) return;
    setActionError(null);
    setAuthoring({ projectId: activeProjectId, file: file.file, source: file.source });
  };

  const changeTrust = async (file: WorkflowProjectFile, enabled: boolean) => {
    if (!allowed || activeProjectId === null || busyFile !== null) return;
    if (!enabled) {
      const confirmed = await (requestConfirmDialog(
        gt(
          "Revoke trust for {file}? Runs will stop starting from this project version, and its approved snapshot will be removed once nothing is using it.",
          { file: file.file },
        ),
      ) ?? Promise.resolve(false));
      if (!confirmed) return;
    }
    setBusyFile(file.file);
    setActionError(null);
    await call({
      action: "trust",
      projectId: activeProjectId,
      file: file.file,
      fingerprint: file.fingerprint,
      enabled,
    })
      .then((result) => {
        if (result.files !== undefined) {
          const nextFiles = result.files;
          setLoaded((current) =>
            current.projectId === activeProjectId
              ? { ...current, files: nextFiles, error: null }
              : current,
          );
          setSelectedFile((current) =>
            current !== null &&
            current.projectId === activeProjectId &&
            !nextFiles.some((file) => file.file === current.file)
              ? null
              : current,
          );
        } else {
          setRevision((current) => current + 1);
        }
        onChanged();
      })
      .catch((cause: unknown) => {
        setActionError(messageOf(cause));
      })
      .finally(() => {
        setBusyFile(null);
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
            "You don’t have permission to review or trust project workflows on this environment. Ask for terminal access on the server.",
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
          {gt(
            "Add a project to this environment, then review and trust the workflow files in its .cox/workflows folder.",
          )}
        </p>
      </div>
    );
  }

  const trustedCount = files?.filter((file) => file.trusted).length ?? 0;
  const dependencies = selected?.dependencies ?? [];
  const busy = busyFile !== null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 sm:px-4">
        <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="w-44 max-w-full sm:w-56">
          <Select<string>
            value={activeProjectId ?? ""}
            onValueChange={(next) => {
              if (next !== null) chooseProject(next);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt("Project")}>
              <SelectValue>{selectedProject?.title ?? ""}</SelectValue>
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
        <span
          dir="ltr"
          title={selectedProject?.workspaceRoot}
          className="hidden min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground md:block"
        >
          {selectedProject?.workspaceRoot}
        </span>
        <Button
          size="sm"
          variant="outline"
          aria-label={gt("Refresh project workflows")}
          disabled={loading || busy}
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

      {files === null && loading ? (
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
            {gt(
              "Add workflow files under .cox/workflows in this project, then review and trust each version here.",
            )}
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
            <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-[11px] text-muted-foreground">
              <span>
                {gt("{trusted} of {total} trusted", {
                  trusted: trustedCount,
                  total: files.length,
                })}
              </span>
              {loading ? <Spinner size="xs" tone="muted" /> : null}
            </div>
            <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {files.map((file) => {
                const current =
                  selectedFile !== null &&
                  selectedFile.projectId === activeProjectId &&
                  file.file === selectedFile.file;
                const helpers = file.dependencies?.length ?? 0;
                return (
                  <li key={file.file}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      onClick={() => {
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
                            {file.trusted ? gt("Trusted") : gt("Not trusted")}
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
                <div className="flex shrink-0 items-start gap-2 border-b px-3 py-3 sm:px-4">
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
                      <h3 dir="ltr" className="min-w-0 font-mono text-sm font-semibold break-all">
                        {selected.file}
                      </h3>
                      <Badge size="sm" variant={selected.trusted ? "success" : "outline"}>
                        {selected.trusted ? gt("Trusted") : gt("Not trusted")}
                      </Badge>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      <span aria-hidden>{gt("Fingerprint")}: </span>
                      {selected.fingerprint}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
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
                        onClick={() => void changeTrust(selected, false)}
                      >
                        {busyFile === selected.file ? <Spinner size="sm" /> : <ShieldOffIcon />}
                        {gt("Revoke trust")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy || selected.problem !== undefined}
                        onClick={() => void changeTrust(selected, true)}
                      >
                        {busyFile === selected.file ? <Spinner size="sm" /> : <ShieldCheckIcon />}
                        {gt("Trust")}
                      </Button>
                    )}
                  </div>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
                  {selected.problem === undefined ? null : (
                    <div
                      role="alert"
                      className="rounded-lg border border-destructive/32 bg-destructive/4 px-3 py-2 text-xs"
                    >
                      <p className="font-medium text-destructive-foreground">
                        {gt("This file cannot be trusted yet")}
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
                        "Trusting approves this exact version. Workflows run as Node.js code on the Cox server with access to this machine’s files and network, so only trust source you have reviewed.",
                      )}
                    </p>
                  </div>
                  <div
                    role="note"
                    className="rounded-lg border px-3 py-2 text-xs text-muted-foreground"
                  >
                    {gt(
                      "Automatic triggers are separate. A trusted project workflow only runs when you start it; turn automatic triggers on for this exact version in the workflow library.",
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
  );
}
