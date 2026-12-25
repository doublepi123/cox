import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  AuthFilesystemWriteScope,
  ThreadId,
  type EnvironmentId,
  type ProjectId,
  type WorkflowRun,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { NotebookPenIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { isGuestPage } from "~/guestPage";
import { useTranslation } from "~/i18n";
import { useProjects, useThreadWorkspace } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { KnowledgeNoteDialog, type SaveDialogKnowledge } from "../knowledge/SaveKnowledgeButton";
import { useKnowledgeReadPermission, useProjectKnowledge } from "../knowledge/useProjectKnowledge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { formatReportJson } from "./workflowReport.logic";

function ProjectChooser({
  projects,
  selectedProject,
  disabled,
  onChange,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedProject: EnvironmentProject | null;
  readonly disabled: boolean;
  readonly onChange: (projectId: ProjectId) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium">{t("Project")}</span>
      <Select<ProjectId>
        value={selectedProject?.id ?? null}
        disabled={disabled || projects.length === 0}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger fill aria-label={t("Project")}>
          <SelectValue placeholder={t("Choose a project")}>
            {selectedProject?.title ?? t("Choose a project")}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id} label={project.title}>
              <span dir="auto" className="min-w-0 truncate">
                {project.title}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function WorkflowResultNoteView({
  selectedProject,
  projects,
  title,
  body,
  onTitleChange,
  onBodyChange,
  onSelectProject,
  onClose,
  knowledge,
  failure,
  saving,
  onSubmit,
}: {
  readonly selectedProject: EnvironmentProject | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly title: string;
  readonly body: string;
  readonly onTitleChange: (value: string) => void;
  readonly onBodyChange: (value: string) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onClose: () => void;
  readonly knowledge: SaveDialogKnowledge | null;
  readonly failure: string | null;
  readonly saving: boolean;
  readonly onSubmit?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  return (
    <KnowledgeNoteDialog
      heading={t("Save as project note")}
      description={
        knowledge?.data?.repositoryEnabled
          ? t("This note will be saved in the repository. Review the content before saving.")
          : t("Choose where to save this result. Review the content before saving.")
      }
      beforeFields={
        <>
          <ProjectChooser
            projects={projects}
            selectedProject={selectedProject}
            disabled={saving}
            onChange={onSelectProject}
          />
          {projects.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("No projects registered on this environment")}
            </p>
          ) : null}
        </>
      }
      title={title}
      body={body}
      onTitleChange={onTitleChange}
      onBodyChange={onBodyChange}
      saving={saving}
      canWrite={knowledge?.canWrite ?? false}
      data={knowledge?.data ?? null}
      error={knowledge?.error ?? null}
      failure={failure}
      onCancel={onClose}
      {...(knowledge === null ? {} : { onSubmit, onRefresh: knowledge.refresh })}
    />
  );
}

function WorkflowResultNoteEditor({
  environmentId,
  project,
  projects,
  title,
  body,
  onTitleChange,
  onBodyChange,
  onSelectProject,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly title: string;
  readonly body: string;
  readonly onTitleChange: (value: string) => void;
  readonly onBodyChange: (value: string) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const knowledge = useProjectKnowledge(environmentId, project.id);
  const { data, saving, canWrite, mutate } = knowledge;
  const [failure, setFailure] = useState<{
    readonly projectId: ProjectId;
    readonly message: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const mounted = useRef(true);
  const busy = pending || saving;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const choose = (next: ProjectId) => {
    if (pendingRef.current || saving || next === project.id) return;
    setFailure(null);
    onSelectProject(next);
  };

  const submit = async () => {
    if (pendingRef.current || saving || !data || !canWrite) return;
    pendingRef.current = true;
    setPending(true);
    setFailure(null);
    let saved = false;
    try {
      await mutate(
        { type: "create", fields: { kind: "note", title: title.trim(), body } },
        data.revision,
      );
      saved = true;
    } catch (cause) {
      if (mounted.current) {
        setFailure({
          projectId: project.id,
          message: cause instanceof Error ? cause.message : t("Could not save to project"),
        });
      }
    }
    pendingRef.current = false;
    if (!mounted.current) return;
    setPending(false);
    if (saved) {
      toastManager.add({ type: "success", title: t("Project note saved") });
      onClose();
    }
  };

  return (
    <WorkflowResultNoteView
      selectedProject={project}
      projects={projects}
      title={title}
      body={body}
      onTitleChange={onTitleChange}
      onBodyChange={onBodyChange}
      onSelectProject={choose}
      onClose={onClose}
      knowledge={knowledge}
      failure={failure?.projectId === project.id ? failure.message : null}
      saving={busy}
      onSubmit={() => void submit()}
    />
  );
}

function WorkflowResultNoteDialog({
  environmentId,
  run,
  result,
  threadId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly result: Schema.Json;
  readonly threadId: string | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const threadRef = useMemo(
    () =>
      threadId === undefined || threadId === ""
        ? null
        : { environmentId, threadId: ThreadId.make(threadId) },
    [environmentId, threadId],
  );
  const workspace = useThreadWorkspace(threadRef);
  const eligible = useMemo(
    () =>
      projects.filter(
        (project) =>
          project.environmentId === environmentId &&
          project.archivedAt == null &&
          project.isScratch !== true,
      ),
    [environmentId, projects],
  );
  const originProjectId = workspace?.projectId ?? null;
  const [selection, setSelection] = useState<ProjectId | null>(null);
  const requestedId = selection ?? originProjectId;
  const requestedProject =
    requestedId === null ? null : (eligible.find((project) => project.id === requestedId) ?? null);
  const selectedProject =
    requestedProject ?? (selection === null && eligible.length === 1 ? eligible[0]! : null);
  if (selection === null && selectedProject !== null) setSelection(selectedProject.id);
  const [title, setTitle] = useState(() => {
    const seed = run.title.trim() || run.workflow.trim() || t("Note");
    return seed.match(/^.{1,120}/u)?.[0]?.trim() || t("Note");
  });
  const [body, setBody] = useState(() =>
    typeof result === "string" ? result : formatReportJson(result),
  );

  const noteProps = {
    projects: eligible,
    title,
    body,
    onTitleChange: setTitle,
    onBodyChange: setBody,
    onSelectProject: setSelection,
    onClose,
  };

  if (selectedProject === null) {
    return (
      <WorkflowResultNoteView
        {...noteProps}
        selectedProject={null}
        knowledge={null}
        failure={null}
        saving={false}
      />
    );
  }

  return (
    <WorkflowResultNoteEditor
      {...noteProps}
      environmentId={environmentId}
      project={selectedProject}
    />
  );
}

export interface WorkflowResultNoteProps {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly threadId?: string | undefined;
}

export function WorkflowResultNote({ environmentId, run, threadId }: WorkflowResultNoteProps) {
  const { t } = useTranslation();
  const canRead = useKnowledgeReadPermission(environmentId);
  const canWrite = useEnvironmentScope(
    isGuestPage() ? null : environmentId,
    AuthFilesystemWriteScope,
  );
  const [opened, setOpened] = useState<{
    readonly environmentId: EnvironmentId;
    readonly runId: string;
  } | null>(null);
  const current = opened?.environmentId === environmentId && opened.runId === run.runId;
  if (opened !== null && !current) setOpened(null);
  const result = run.result;
  if (result === null || !canRead || !canWrite) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setOpened({ environmentId, runId: run.runId })}
      >
        <NotebookPenIcon aria-hidden />
        {t("Save as project note")}
      </Button>
      {current ? (
        <WorkflowResultNoteDialog
          environmentId={environmentId}
          run={run}
          result={result}
          threadId={threadId}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </>
  );
}
