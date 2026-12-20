import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadWorkspaceDestination,
} from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";
import { create } from "zustand";

import { useTranslation } from "../i18n";
import { readThreadShell, useProjects, useThreadShell } from "../state/entities";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { useEnvironmentQuery } from "../state/query";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { ProjectFavicon } from "./ProjectFavicon";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

interface WorkspaceRecovery {
  readonly missingPath: string;
  readonly canReplaceProjectFolder: boolean;
  readonly canLeaveProject?: boolean | undefined;
}

interface MoveRequest {
  readonly threadRef: ScopedThreadRef;
  readonly sourceProjectId: ProjectId;
  readonly targetProjectId?: ProjectId;
  readonly recovery?: WorkspaceRecovery;
}

const useMoveRequest = create<{ readonly request: MoveRequest | null }>(() => ({ request: null }));

export function openThreadProjectMoveDialog(
  threadRef: ScopedThreadRef,
  recovery?: WorkspaceRecovery,
  targetProjectId?: ProjectId,
): void {
  const thread = readThreadShell(threadRef);
  if (thread === null) return;
  useMoveRequest.setState({
    request: {
      threadRef,
      sourceProjectId: thread.projectId,
      ...(targetProjectId ? { targetProjectId } : {}),
      ...(recovery ? { recovery } : {}),
    },
  });
}

export function ThreadProjectMoveDialogHost() {
  const request = useMoveRequest((state) => state.request);
  const thread = useThreadShell(request?.threadRef ?? null);
  if (request === null || thread === null) return null;
  return (
    <ThreadProjectMoveDialog
      key={`${request.threadRef.environmentId}:${request.threadRef.threadId}:${request.sourceProjectId}:${request.recovery?.missingPath ?? ""}`}
      request={request}
      threadTitle={thread.title}
    />
  );
}

function WorkspaceFolderBrowser(props: {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly disabled: boolean;
  readonly onPick: (path: string) => void;
}) {
  const { t } = useTranslation();
  const access = useFilesystemReadAccess(props.environmentId);
  const partialPath =
    props.folder === "" ? "~/" : /[\\/]$/.test(props.folder) ? props.folder : `${props.folder}/`;
  const listing = useEnvironmentQuery(
    access.canReadFiles
      ? filesystemEnvironment.browse({ environmentId: props.environmentId, input: { partialPath } })
      : null,
  );
  if (access.isPending || listing.isPending) return <p role="status">{t("Loading folders…")}</p>;
  if (!access.canReadFiles || listing.error)
    return <p role="status">{t("Could not open this folder.")}</p>;
  if (!listing.data) return null;
  const { parentPath, entries } = listing.data;
  return (
    <div className="flex max-h-40 flex-col items-start overflow-y-auto">
      <Button
        type="button"
        variant="ghost"
        disabled={props.disabled}
        onClick={() => props.onPick(parentPath)}
      >
        {parentPath}
      </Button>
      {entries.map((entry) => (
        <Button
          key={entry.fullPath}
          type="button"
          variant="ghost"
          disabled={props.disabled}
          onClick={() => props.onPick(entry.fullPath)}
        >
          {entry.name}
        </Button>
      ))}
    </div>
  );
}

function ThreadProjectMoveDialog(props: {
  readonly request: MoveRequest;
  readonly threadTitle: string;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const inputRef = useRef<HTMLInputElement>(null);
  const { threadRef, recovery } = props.request;
  const [query, setQuery] = useState(
    () =>
      projects.find(
        (project) =>
          project.environmentId === threadRef.environmentId &&
          project.id === props.request.targetProjectId,
      )?.workspaceRoot ?? "",
  );
  const [folder, setFolder] = useState("");
  const [browseFolders, setBrowseFolders] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moveToProject = useOrchestrationCommand(threadEnvironment.moveToProject, {
    reportFailure: false,
  });
  const moveWorkspace = useOrchestrationCommand(threadEnvironment.moveWorkspace, {
    reportFailure: false,
  });
  const close = () =>
    useMoveRequest.setState((state) =>
      state.request === props.request ? { request: null } : state,
    );
  const candidates = projects
    .filter(
      (project) =>
        project.environmentId === props.request.threadRef.environmentId &&
        project.id !== props.request.sourceProjectId &&
        !project.isScratch &&
        project.archivedAt == null,
    )
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleProjects = candidates.filter((project) =>
    normalizedQuery.length === 0
      ? true
      : `${project.title}\n${project.workspaceRoot}`.toLocaleLowerCase().includes(normalizedQuery),
  );

  const recoveryTarget = async (target: ThreadWorkspaceDestination) => {
    setPending(true);
    setError(null);
    const result = await moveWorkspace({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, target },
    });
    if (result._tag === "Failure") {
      setPending(false);
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : t("Failed to move thread"));
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Workspace recovered"),
      description: result.value.cwd,
    });
    close();
  };

  const selectProject = async (project: EnvironmentProject) => {
    if (recovery) return recoveryTarget({ type: "project", projectId: project.id });
    setPending(true);
    setError(null);
    const result = await moveToProject({
      environmentId: props.request.threadRef.environmentId,
      input: {
        threadId: props.request.threadRef.threadId,
        projectId: project.id,
        expectedProjectId: props.request.sourceProjectId,
      },
    });
    if (result._tag === "Failure") {
      setPending(false);
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : t("Failed to move thread"));
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Thread moved"),
      description: project.title,
    });
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup width="md" initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>
            {t(recovery ? "Recover thread workspace" : "Move thread to project")}
          </DialogTitle>
          <DialogDescription>
            {recovery
              ? t("The workspace folder is missing. Choose where this thread should work next.")
              : t(
                  "Only conversation content is moved. Code and uncommitted changes stay in the original project; future work uses the target project.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-h-0 flex-col gap-3">
            {recovery ? (
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!pending && folder.trim())
                    void recoveryTarget({ type: "directory", path: folder });
                }}
              >
                <p className="break-all text-muted-foreground text-sm">{recovery.missingPath}</p>
                <label className="flex flex-col gap-2 text-sm">
                  {t("Workspace folder")}
                  <Input
                    value={folder}
                    disabled={pending}
                    onChange={(event) => setFolder(event.target.value)}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    aria-expanded={browseFolders}
                    onClick={() => setBrowseFolders(!browseFolders)}
                  >
                    {t("Browse folders")}
                  </Button>
                  <Button type="submit" disabled={pending || !folder.trim()}>
                    {t("Use folder for this thread")}
                  </Button>
                  {recovery.canReplaceProjectFolder ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || !folder.trim()}
                      onClick={() =>
                        void recoveryTarget({ type: "project-directory", path: folder })
                      }
                    >
                      {t("Replace project folder")}
                    </Button>
                  ) : null}
                  {recovery.canLeaveProject !== false ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void recoveryTarget({ type: "scratch" })}
                    >
                      {t("No project")}
                    </Button>
                  ) : null}
                </div>
                {browseFolders ? (
                  <WorkspaceFolderBrowser
                    environmentId={threadRef.environmentId}
                    folder={folder}
                    disabled={pending}
                    onPick={setFolder}
                  />
                ) : null}
              </form>
            ) : null}
            <Input
              ref={inputRef}
              aria-label={t("Search projects")}
              placeholder={t("Search projects...")}
              value={query}
              disabled={pending}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="max-h-80 min-h-20 overflow-y-auto" aria-label={props.threadTitle}>
              {visibleProjects.map((project) => (
                <Button
                  key={project.id}
                  variant="ghost"
                  size="multiline"
                  align="start"
                  fill
                  aria-label={`${project.title} ${project.workspaceRoot}`}
                  disabled={pending}
                  onClick={() => void selectProject(project)}
                >
                  <ProjectFavicon project={project} className="size-5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" dir="auto">
                      {project.title}
                    </span>
                    <span className="block truncate text-muted-foreground text-xs font-normal">
                      {project.workspaceRoot}
                    </span>
                  </span>
                </Button>
              ))}
              {visibleProjects.length === 0 ? (
                <p className="px-3 py-8 text-center text-muted-foreground text-sm">
                  {candidates.length === 0
                    ? t("No other projects are available.")
                    : t("No matching projects.")}
                </p>
              ) : null}
            </div>
            {error ? (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={pending} onClick={close}>
            {t("Cancel")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
