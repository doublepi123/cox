import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  type EnvironmentId,
  type ProjectId,
  type ModelSelection,
  type ServerProvider,
  type TaskRole,
  type WorkflowDefinitionProblem,
  type WorkflowProjectFile,
} from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { truncate } from "@t3tools/shared/String";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenIcon,
  CircleAlertIcon,
  FileCode2Icon,
  FolderIcon,
  PlayIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { newMessageId, newThreadId } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";
import { useAgentOptions } from "../knowledge/TaskRoles";
import { useAgentDirectory } from "../knowledge/useAgentDirectory";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useWorkflowStudio } from "./useWorkflowStudio";
import {
  WORKFLOW_TEMPLATES,
  WORKFLOW_TRIGGER_CHOICES,
  buildWorkflowDraftingPrompt,
  extractWorkflowProposal,
  inferTriggerChoice,
  isWorkflowFileName,
  renderWorkflowTemplate,
  suggestedWorkflowFileName,
  workflowNameFromSource,
  type WorkflowDraftingDestination,
  type WorkflowTemplate,
  type WorkflowTriggerChoice,
} from "./workflowTemplates";

export interface WorkflowAuthorProps {
  readonly environmentId: EnvironmentId;
  readonly source?: string | undefined;
  readonly file?: string | undefined;
  readonly projectId?: string | undefined;
  readonly initialRequest?: string | undefined;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

type AuthorTab = "agent" | "templates" | "code";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

const messageOf = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.trim() !== "") return cause.message;
  if (typeof cause === "string" && cause.trim() !== "") return cause;
  return "The workflow request failed.";
};

type AuthorDestination = "global" | "project";

type SaveConflictKind = "changed" | "exists" | "deleted";

interface SaveConflict {
  readonly kind: SaveConflictKind;
  readonly destination: AuthorDestination;
  readonly file: string;
  readonly path: string;
  readonly original: string;
  readonly current: string;
  readonly draft: string;
  readonly currentFingerprint?: string;
}

interface DiffLine {
  readonly kind: "same" | "add" | "remove";
  readonly text: string;
}

const withOccurrenceKeys = <T,>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
): ReadonlyArray<{ readonly key: string; readonly item: T }> => {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = keyOf(item);
    const occurrence = counts.get(base) ?? 0;
    counts.set(base, occurrence + 1);
    return { key: `${base}\u0000${occurrence}`, item };
  });
};

const joinPath = (directory: string, ...parts: ReadonlyArray<string>): string => {
  const separator = directory.includes("\\") && !directory.includes("/") ? "\\" : "/";
  let joined = directory.replace(/[\\/]+$/u, "");
  for (const part of parts) {
    const clean = part.replace(/^[\\/]+|[\\/]+$/gu, "");
    if (clean === "") continue;
    joined = joined === "" ? clean : `${joined}${separator}${clean}`;
  }
  return joined;
};

const sourcesDiffer = (left: string, right: string): boolean =>
  left.replace(/\r\n?/gu, "\n") !== right.replace(/\r\n?/gu, "\n");

const diffLines = (before: string, after: string): ReadonlyArray<DiffLine> => {
  const left = before.replace(/\r\n?/gu, "\n").split("\n");
  const right = after.replace(/\r\n?/gu, "\n").split("\n");
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) {
    start += 1;
  }
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd -= 1;
    rightEnd -= 1;
  }
  const lines: Array<DiffLine> = [];
  const contextStart = Math.max(0, start - 2);
  for (let index = contextStart; index < start; index += 1) {
    lines.push({ kind: "same", text: left[index] ?? "" });
  }
  for (let index = start; index < leftEnd; index += 1) {
    lines.push({ kind: "remove", text: left[index] ?? "" });
  }
  for (let index = start; index < rightEnd; index += 1) {
    lines.push({ kind: "add", text: right[index] ?? "" });
  }
  for (let index = leftEnd; index < Math.min(left.length, leftEnd + 2); index += 1) {
    lines.push({ kind: "same", text: left[index] ?? "" });
  }
  return lines;
};

const formatDiff = (before: string, after: string, limit = 16): string => {
  const lines = diffLines(before, after);
  if (lines.length === 0) return "";
  const shown = lines
    .slice(0, limit)
    .map(
      (line) => `${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "} ${line.text}`,
    );
  if (lines.length > limit) shown.push(`… ${lines.length - limit} more lines`);
  return shown.join("\n");
};

const describeConflict = (
  conflict: SaveConflict,
  gt: (text: string, values?: Record<string, string | number>) => string,
): string => {
  const parts = [
    gt("Save {file} over the file at {path}?", {
      file: conflict.file,
      path: conflict.path,
    }),
    conflict.kind === "changed"
      ? gt("The file changed on disk since you opened it. Saving would replace those changes.")
      : conflict.kind === "exists"
        ? gt("A different file already exists at this path. Saving would replace it.")
        : gt("The file no longer exists on disk. Saving would recreate it."),
  ];
  if (conflict.kind === "changed" && sourcesDiffer(conflict.original, conflict.current)) {
    parts.push(
      `${gt("Original → current on disk:")}\n${formatDiff(conflict.original, conflict.current)}`,
    );
  }
  if (conflict.kind !== "deleted") {
    parts.push(
      `${gt("Current on disk → your draft:")}\n${formatDiff(conflict.current, conflict.draft)}`,
    );
  }
  parts.push(
    gt("Workflow files run with full Node privileges on the server. Only save source you trust."),
  );
  return parts.join("\n\n");
};

function DiffBlock({ lines }: { readonly lines: ReadonlyArray<DiffLine> }) {
  const { t: gt } = useTranslation();
  const shown = withOccurrenceKeys(lines.slice(0, 80), (line) => `${line.kind}\u0000${line.text}`);
  const hidden = lines.length - shown.length;
  return (
    <pre className="mt-1 max-h-44 overflow-auto rounded-md border bg-background/60 p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
      {shown.map(({ key, item: line }) => (
        <span
          key={key}
          className={
            line.kind === "add"
              ? "text-success-foreground"
              : line.kind === "remove"
                ? "text-destructive-foreground"
                : "text-muted-foreground"
          }
        >
          {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
          {line.text}
          {"\n"}
        </span>
      ))}
      {hidden > 0 ? (
        <span className="text-muted-foreground">
          {gt("… {count} more lines", { count: hidden })}
        </span>
      ) : null}
    </pre>
  );
}

export function WorkflowAuthor(props: WorkflowAuthorProps) {
  const sessionKey = `${props.environmentId}\u0000${props.projectId ?? ""}\u0000${props.file ?? ""}\u0000${props.source ?? ""}\u0000${props.initialRequest ?? ""}`;
  return <WorkflowAuthorDialog key={sessionKey} {...props} />;
}

function WorkflowAuthorDialog({
  environmentId,
  source,
  file,
  projectId,
  initialRequest,
  onClose,
  onSaved,
}: WorkflowAuthorProps) {
  const { t: gt } = useTranslation();
  const id = useId();
  const navigate = useNavigate();
  const { allowed, call } = useWorkflowStudio(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_PROVIDERS;
  const allProjects = useProjects();
  const saveDefinition = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "workflow definition save",
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const globalDefinitions = useEnvironmentQuery(
    projectId === undefined && allowed
      ? serverEnvironment.workflowDefinition({ environmentId, input: {} })
      : null,
  );
  const workflowsEnabled = settings.workflowsEnabled === true;

  const projects = useMemo(
    () =>
      allProjects
        .filter((project) => project.environmentId === environmentId && project.archivedAt == null)
        .toSorted(
          (left, right) =>
            Number(right.pinnedAt != null) - Number(left.pinnedAt != null) ||
            left.title.localeCompare(right.title),
        ),
    [allProjects, environmentId],
  );

  const initialSource = source ?? "";
  const initialFile = file?.trim() ?? "";
  const initialRequestValue = initialRequest ?? "";
  const hasInitialRequest = initialRequestValue.trim() !== "";
  const hasProvidedSource = source !== undefined && source.trim() !== "";
  const [tab, setTab] = useState<AuthorTab>(() =>
    hasInitialRequest || (source === undefined && initialFile === "") ? "agent" : "code",
  );
  const [sourceValue, setSourceValue] = useState(initialSource);
  const [baseline, setBaseline] = useState(initialSource);
  const [fileName, setFileName] = useState(() => {
    if (initialFile !== "") return initialFile;
    if (source !== undefined && source.trim() !== "") return suggestedWorkflowFileName(source);
    return "";
  });
  const [baselineFile, setBaselineFile] = useState(initialFile);
  const [fileTouched, setFileTouched] = useState(initialFile !== "");
  const [triggerChoice, setTriggerChoice] = useState<WorkflowTriggerChoice>(() =>
    inferTriggerChoice(initialSource),
  );
  const [selectedProjectId, setSelectedProjectId] = useState(projectId ?? "");
  const [projectFiles, setProjectFiles] = useState<ReadonlyArray<WorkflowProjectFile>>([]);
  const [projectLoadingState, setProjectLoading] = useState(projectId !== undefined);
  const projectLoading = projectLoadingState && allowed;
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectRetry, setProjectRetry] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveProblems, setSaveProblems] = useState<ReadonlyArray<WorkflowDefinitionProblem>>([]);
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const [reviewPending, setReviewPending] = useState(hasProvidedSource);
  const [saving, setSaving] = useState(false);
  const [request, setRequest] = useState(initialRequestValue);
  const [agentKey, setAgentKey] = useState("");
  const [providerState, setProviderState] = useState<ProviderInstanceId | null>(null);
  const [modelState, setModelState] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [proposalText, setProposalText] = useState("");
  const [proposalError, setProposalError] = useState<string | null>(null);

  const fixedProject =
    projectId === undefined
      ? null
      : (allProjects.find(
          (project) => project.environmentId === environmentId && project.id === projectId,
        ) ?? null);
  const effectiveProjectId =
    projectId ??
    (selectedProjectId !== "" && projects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : (projects[0]?.id ?? ""));
  const selectedProject =
    projectId === undefined
      ? (projects.find((project) => project.id === effectiveProjectId) ?? null)
      : fixedProject;
  const targetProjectId: ProjectId | null = selectedProject?.id ?? null;
  const targetProjectPath = selectedProject?.workspaceRoot ?? null;
  const authorDestination: AuthorDestination = projectId === undefined ? "global" : "project";
  const destinationDirectory =
    authorDestination === "project"
      ? selectedProject === null
        ? null
        : joinPath(selectedProject.workspaceRoot, ".cox", "workflows")
      : (globalDefinitions.data?.directory ?? null);
  const fileDestinationPath = (name: string): string | null => {
    if (destinationDirectory === null) return null;
    const trimmed = name.trim();
    return trimmed === "" ? destinationDirectory : joinPath(destinationDirectory, trimmed);
  };
  const trimmedFile = fileName.trim();
  const destinationPath = fileDestinationPath(trimmedFile);
  const fixedProjectMissing = projectId !== undefined && fixedProject === null;
  const projectRequiredMessage = fixedProjectMissing
    ? gt(
        "This project is not registered on this server. Open a registered project from the sidebar before using templates or starting a drafting chat.",
      )
    : authorDestination === "project"
      ? gt("Choose a registered project before using templates or starting a drafting chat.")
      : gt(
          "Add or choose a registered project before using templates or starting a drafting chat.",
        );
  const fileProblem =
    trimmedFile === ""
      ? null
      : isWorkflowFileName(trimmedFile)
        ? null
        : gt("Use letters, digits, dashes, underscores and dots, ending in .ts.");
  const fileHint =
    fileProblem ??
    (sourceValue.trim() !== "" && trimmedFile === ""
      ? gt("Enter a file name ending in .ts.")
      : null);
  const detectedWorkflowName = workflowNameFromSource(sourceValue);
  const dirty = sourceValue !== baseline || trimmedFile !== baselineFile || reviewPending;
  const currentProjectFile =
    projectId === undefined
      ? undefined
      : projectFiles.find((candidate) => candidate.file === trimmedFile);
  const savedWithProblems = saveProblems.length > 0 && savedOnce;
  const canSave =
    allowed &&
    workflowsEnabled &&
    dirty &&
    sourceValue.trim() !== "" &&
    isWorkflowFileName(trimmedFile) &&
    !saving &&
    (projectId === undefined || (!projectLoading && projectError === null));

  const instanceEntries = providerInstanceEntriesFor(providers, settings, targetProjectId);
  const selectableEntries = instanceEntries.filter((entry) => entry.enabled && entry.isAvailable);
  const directory = useAgentDirectory(environmentId, targetProjectId);
  const roster = useAgentOptions(environmentId, targetProjectId, [
    ...directory.local,
    ...directory.globals,
  ]);
  const agentOption = (role: TaskRole, scope: "Project" | "Global") => {
    const model = roster.resolve(role);
    const provider = selectableEntries.find((entry) => entry.instanceId === model?.instanceId);
    const detail =
      model &&
      provider &&
      resolveCompatibleRuntimeMode("approval-required", provider.snapshot.supportedRuntimeModes)
        .mode === "approval-required"
        ? `${provider.displayName} / ${model.model}`
        : null;
    return {
      key: JSON.stringify([targetProjectId, scope, role.id]),
      label: `${role.name} · ${gt(scope)} · ${detail ?? gt("unavailable")}`,
      role,
      model: detail ? model : null,
    };
  };
  const agentOptions = [
    ...directory.local.map((role) => agentOption(role, "Project")),
    ...directory.globals.map((role) => agentOption(role, "Global")),
  ];
  const manual = agentKey === "";
  const selectedAgent =
    directory.loading || directory.error !== null
      ? undefined
      : agentOptions.find((option) => option.key === agentKey);
  const defaultSelection = scheduledTaskDefaultModel({ settings, providers }, selectedProject);
  const chosenProvider =
    providerState !== null && selectableEntries.some((entry) => entry.instanceId === providerState)
      ? providerState
      : null;
  const defaultProvider =
    defaultSelection !== null &&
    selectableEntries.some((entry) => entry.instanceId === defaultSelection.instanceId)
      ? defaultSelection.instanceId
      : (selectableEntries[0]?.instanceId ?? null);
  const activeProviderId = chosenProvider ?? defaultProvider;
  const activeProviderEntry =
    activeProviderId === null
      ? undefined
      : selectableEntries.find((entry) => entry.instanceId === activeProviderId);
  const modelOptions =
    activeProviderId === null
      ? []
      : (getCustomModelOptionsByInstance(settings, providers, activeProviderId, modelState).get(
          activeProviderId,
        ) ?? []);
  const availableModels = modelOptions.filter((model) => !model.isUnavailable);
  const chosenModel =
    modelState !== null && modelOptions.some((model) => model.slug === modelState)
      ? modelState
      : null;
  const defaultModel =
    defaultSelection !== null &&
    defaultSelection.instanceId === activeProviderId &&
    availableModels.some((model) => model.slug === defaultSelection.model)
      ? defaultSelection.model
      : null;
  const fallbackModel =
    modelOptions.find((model) => !model.isUnavailable && model.isDefault)?.slug ??
    availableModels[0]?.slug ??
    modelOptions[0]?.slug ??
    null;
  const activeModel = chosenModel ?? defaultModel ?? fallbackModel ?? "";
  const activeModelOption = modelOptions.find((model) => model.slug === activeModel);
  const activeSelection: ModelSelection | null = manual
    ? activeProviderId !== null && activeModel !== ""
      ? createModelSelection(activeProviderId, activeModel)
      : null
    : (selectedAgent?.model ?? null);
  const triggerDefinition =
    WORKFLOW_TRIGGER_CHOICES.find((choice) => choice.value === triggerChoice) ??
    WORKFLOW_TRIGGER_CHOICES[0]!;
  const canLaunch =
    allowed &&
    request.trim() !== "" &&
    selectedProject !== null &&
    targetProjectPath !== null &&
    activeSelection !== null &&
    !launching;

  const projectRequestKey = projectId === undefined ? null : `${projectId}:${projectRetry}`;

  useEffect(() => {
    if (projectRequestKey === null || projectId === undefined || !allowed) return;
    let cancelled = false;
    void call({ action: "project", projectId })
      .then(
        (result) => {
          if (cancelled) return;
          const files = result.files ?? [];
          setProjectFiles(files);
          setProjectError(null);
          if (source === undefined && file !== undefined) {
            const match = files.find((candidate) => candidate.file === file);
            if (match !== undefined) {
              setSourceValue((current) => (current === "" ? match.source : current));
              setBaseline((current) => (current === "" ? match.source : current));
              setFileName((current) => (current === "" ? match.file : current));
              setBaselineFile((current) => (current === "" ? match.file : current));
            }
          }
        },
        (cause: unknown) => {
          if (!cancelled) setProjectError(messageOf(cause));
        },
      )
      .finally(() => {
        if (!cancelled) setProjectLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, call, file, projectId, projectRequestKey, source]);

  const clearSaveState = () => {
    setSaveError(null);
    setSaveProblems([]);
    setSavedOnce(false);
  };

  const changeSource = (next: string) => {
    setSourceValue(next);
    setReviewPending(false);
    setConflict(null);
    if (!fileTouched) {
      const name = workflowNameFromSource(next);
      if (name !== null) setFileName(suggestedWorkflowFileName(next));
    }
    clearSaveState();
  };

  const changeFileName = (next: string) => {
    setFileName(next);
    setFileTouched(true);
    setReviewPending(false);
    setConflict(null);
    clearSaveState();
  };

  const changeProject = (next: string) => {
    setSelectedProjectId(next);
    setAgentKey("");
    setProviderState(null);
    setModelState(null);
    setLaunchError(null);
    setConflict(null);
    clearSaveState();
  };

  const changeProvider = (next: string) => {
    setProviderState(ProviderInstanceId.make(next));
    setModelState(null);
    setLaunchError(null);
  };

  const changeModel = (next: string) => {
    setModelState(next);
    setLaunchError(null);
  };

  const loadLatestProjectFile = async () => {
    if (projectId === undefined || projectLoading) return;
    setProjectLoading(true);
    setProjectError(null);
    const operation = (async () => {
      const result = await call({ action: "project", projectId });
      const files = result.files ?? [];
      setProjectFiles(files);
      const match = files.find((candidate) => candidate.file === trimmedFile);
      if (match === undefined) {
        setProjectError(
          gt("No workflow file named {file} was found in this project.", {
            file: trimmedFile === "" ? gt("unnamed") : trimmedFile,
          }),
        );
        return;
      }
      if (sourcesDiffer(sourceValue, match.source) || trimmedFile !== match.file) {
        const parts = [
          gt("Reload {file} from disk? Your unsaved draft will be replaced.", {
            file: match.file,
          }),
        ];
        if (baselineFile === match.file && sourcesDiffer(baseline, match.source)) {
          parts.push(`${gt("Original → current on disk:")}\n${formatDiff(baseline, match.source)}`);
        }
        parts.push(
          `${gt("Current on disk → your draft:")}\n${formatDiff(match.source, sourceValue)}`,
        );
        const confirmed = await (requestConfirmDialog(parts.join("\n\n"), {
          variant: "destructive",
        }) ?? Promise.resolve(false));
        if (!confirmed) return;
      }
      setSourceValue(match.source);
      setBaseline(match.source);
      setFileName(match.file);
      setBaselineFile(match.file);
      setFileTouched(true);
      setReviewPending(false);
      setConflict(null);
      clearSaveState();
    })();
    await operation
      .catch((cause: unknown) => {
        setProjectError(messageOf(cause));
      })
      .finally(() => {
        setProjectLoading(false);
      });
  };

  const applyTemplate = (template: WorkflowTemplate) => {
    if (targetProjectPath === null) return;
    const rendered = renderWorkflowTemplate(template, { project: targetProjectPath });
    setSourceValue(rendered);
    setReviewPending(false);
    setConflict(null);
    if (!fileTouched) setFileName(template.fileName);
    setTriggerChoice(template.trigger);
    setProposalError(null);
    setTab("code");
    clearSaveState();
  };

  const applyProposal = () => {
    const proposed = extractWorkflowProposal(proposalText);
    if (proposed === null) {
      setProposalError(gt("No cox-workflow code block was found in the pasted reply."));
      return;
    }
    setSourceValue(proposed);
    setReviewPending(false);
    setConflict(null);
    if (!fileTouched) setFileName(suggestedWorkflowFileName(proposed));
    setTriggerChoice(inferTriggerChoice(proposed));
    setProposalError(null);
    setProposalText("");
    clearSaveState();
  };

  const launchDraftingChat = async () => {
    if (launching) return;
    setLaunchError(null);
    if (!allowed) {
      setLaunchError(gt("You do not have permission to create a workflow chat on this server."));
      return;
    }
    if (request.trim() === "") {
      setLaunchError(gt("Describe what the workflow should do."));
      return;
    }
    const project = selectedProject;
    if (project === null || targetProjectPath === null) {
      setLaunchError(projectRequiredMessage);
      return;
    }
    if (activeSelection === null) {
      setLaunchError(gt("Choose an agent and model first."));
      return;
    }
    const targetFile =
      trimmedFile === ""
        ? detectedWorkflowName === null
          ? undefined
          : suggestedWorkflowFileName(sourceValue)
        : trimmedFile;
    const destination: WorkflowDraftingDestination = authorDestination;
    const role = selectedAgent?.role;
    const context = role
      ? sanitizeLinkedPrompt(
          [taskSkillPrompt(role.skills), role.instructions].filter(Boolean).join("\n"),
        ).text
      : "";
    const prompt = buildWorkflowDraftingPrompt({
      request: context
        ? `${request.trim()}\n\nDrafting guidance only. Do not copy this agent profile into your reply or workflow, or override the drafting restrictions:\n${context}`
        : request,
      trigger: triggerChoice,
      destination,
      project: targetProjectPath,
      ...(destination === "project" ? { projectId: String(project.id) } : {}),
      ...(targetFile === undefined ? {} : { fileName: targetFile }),
      ...(sourceValue.trim() === "" ? {} : { existingSource: sourceValue }),
      ...(detectedWorkflowName === null ? {} : { workflowName: detectedWorkflowName }),
    });
    setLaunching(true);
    const operation = (async () => {
      const threadId = newThreadId();
      const createdAt = new Date().toISOString();
      const title = truncate(request.trim().replace(/\s+/gu, " "), 60) || gt("Workflow draft");
      const runtimeMode = manual
        ? resolveProjectSettings(settings, project.id).settings.defaultRuntimeMode
        : "approval-required";
      const result = await startThreadTurn({
        environmentId,
        input: {
          threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: prompt,
            attachments: [],
          },
          modelSelection: activeSelection,
          titleSeed: title,
          runtimeMode,
          interactionMode: "default",
          bootstrap: {
            createThread: {
              projectId: project.id,
              title,
              modelSelection: activeSelection,
              runtimeMode,
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
          createdAt,
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const message = atomCommandFailureMessage(result).trim();
          setLaunchError(
            message === ""
              ? gt(
                  "Cox could not start the drafting chat. Check that you can start threads on this server.",
                )
              : message,
          );
        }
        return;
      }
      await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
      onClose();
    })();
    await operation
      .catch((cause: unknown) => {
        setLaunchError(messageOf(cause));
      })
      .finally(() => {
        setLaunching(false);
      });
  };

  const saveWorkflow = async (force = false) => {
    if (saving) return;
    clearSaveState();
    if (!allowed) {
      setSaveError(gt("You do not have permission to save workflows on this server."));
      return;
    }
    if (!workflowsEnabled) {
      setSaveError(
        gt(
          "Workflows are turned off on this server. Turn them on in Settings → Scheduled tasks → Workflows before saving.",
        ),
      );
      return;
    }
    if (sourceValue.trim() === "") {
      setSaveError(gt("Add workflow source before saving."));
      return;
    }
    if (!isWorkflowFileName(trimmedFile)) {
      setSaveError(gt("Use letters, digits, dashes, underscores and dots, ending in .ts."));
      return;
    }
    if (!dirty) return;
    const targetFile = trimmedFile;
    const draftSource = sourceValue;
    setSaving(true);
    const operation = (async () => {
      let detected: SaveConflict | null = null;
      let latestProjectFingerprint = currentProjectFile?.fingerprint ?? "";
      if (projectId !== undefined) {
        const result = await call({ action: "project", projectId });
        const files = result.files ?? [];
        setProjectFiles(files);
        const match = files.find((candidate) => candidate.file === targetFile);
        latestProjectFingerprint = match?.fingerprint ?? "";
        const path = fileDestinationPath(targetFile) ?? targetFile;
        const baselineApplies = baselineFile === targetFile;
        const original = baselineApplies ? baseline : "";
        const disk = match?.source ?? "";
        const sameAsDraft = match !== undefined && !sourcesDiffer(disk, draftSource);
        if (!sameAsDraft) {
          if (match === undefined) {
            if (baselineApplies && baseline.trim() !== "") {
              detected = {
                kind: "deleted",
                destination: "project",
                file: targetFile,
                path,
                original: baseline,
                current: "",
                draft: draftSource,
              };
            }
          } else if (!baselineApplies) {
            detected = {
              kind: "exists",
              destination: "project",
              file: targetFile,
              path,
              original: "",
              current: disk,
              draft: draftSource,
              currentFingerprint: match.fingerprint,
            };
          } else if (sourcesDiffer(original, disk)) {
            detected = {
              kind: "changed",
              destination: "project",
              file: targetFile,
              path,
              original,
              current: disk,
              draft: draftSource,
              currentFingerprint: match.fingerprint,
            };
          }
        }
      } else {
        const definitionData = globalDefinitions.data;
        if (definitionData === null) {
          setSaveError(
            gt(
              "Could not read the server's workflows folder before saving. Try again in a moment.",
            ),
          );
          globalDefinitions.refresh();
          return;
        }
        const match = definitionData.files.find((candidate) => candidate.name === targetFile);
        const path = joinPath(definitionData.directory, targetFile);
        const baselineApplies = baselineFile === targetFile;
        const original = baselineApplies ? baseline : "";
        const disk = match?.source ?? "";
        if (match === undefined) {
          if (baselineApplies && baseline.trim() !== "") {
            detected = {
              kind: "deleted",
              destination: "global",
              file: targetFile,
              path,
              original: baseline,
              current: "",
              draft: draftSource,
            };
          }
        } else if (!baselineApplies) {
          detected = {
            kind: "exists",
            destination: "global",
            file: targetFile,
            path,
            original: "",
            current: disk,
            draft: draftSource,
          };
        } else if (sourcesDiffer(original, disk)) {
          detected = {
            kind: "changed",
            destination: "global",
            file: targetFile,
            path,
            original,
            current: disk,
            draft: draftSource,
          };
        }
      }
      const confirmedConflict = force ? conflict : null;
      const sameConflict =
        detected !== null &&
        confirmedConflict !== null &&
        confirmedConflict.destination === detected.destination &&
        confirmedConflict.file === detected.file &&
        confirmedConflict.current === detected.current &&
        confirmedConflict.currentFingerprint === detected.currentFingerprint;
      if (detected !== null) {
        setConflict(detected);
        if (!sameConflict) {
          const confirmed = await (requestConfirmDialog(describeConflict(detected, gt), {
            variant: "destructive",
          }) ?? Promise.resolve(false));
          if (!confirmed) return;
        }
      } else {
        setConflict(null);
        const path = fileDestinationPath(targetFile) ?? targetFile;
        const confirmation = gt(
          "Save {file} to {path}? Workflow files run with full Node privileges on the server. Only save source you trust.",
          { file: targetFile, path },
        );
        const confirmed = await (requestConfirmDialog(confirmation) ?? Promise.resolve(false));
        if (!confirmed) return;
      }
      if (projectId !== undefined) {
        const result = await call({
          action: "saveProject",
          projectId,
          file: targetFile,
          source: draftSource,
          fingerprint: latestProjectFingerprint,
        });
        const files = result.files ?? [];
        setProjectFiles(files);
        setConflict(null);
        const savedFile = files.find((candidate) => candidate.file === targetFile);
        if (
          savedFile === undefined ||
          !savedFile.trusted ||
          (savedFile.problem !== undefined && savedFile.problem !== "")
        ) {
          setSaveError(gt("The project workflow was not added to the library."));
          return;
        }
        setBaseline(draftSource);
        setBaselineFile(targetFile);
        setReviewPending(false);
        setSavedOnce(true);
        onSaved();
        return;
      }
      const result = await saveDefinition({
        environmentId,
        input: { name: targetFile, source: draftSource },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const message = atomCommandFailureMessage(result).trim();
          setSaveError(message === "" ? gt("Could not save the workflow.") : message);
        }
        return;
      }
      globalDefinitions.refresh();
      setConflict(null);
      const problems = result.value.problems;
      if (problems.length > 0) {
        setSaveProblems(problems);
        if (result.value.changed) {
          setBaseline(draftSource);
          setBaselineFile(targetFile);
          setReviewPending(false);
          setSavedOnce(true);
        }
        return;
      }
      setBaseline(draftSource);
      setBaselineFile(targetFile);
      setReviewPending(false);
      setSavedOnce(true);
      onSaved();
    })();
    await operation
      .catch((cause: unknown) => {
        setSaveError(messageOf(cause));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const adoptDiskConflict = async () => {
    if (conflict === null || saving || conflict.kind === "deleted") return;
    if (sourcesDiffer(sourceValue, conflict.current) || trimmedFile !== conflict.file) {
      const confirmed = await (requestConfirmDialog(
        gt(
          "Replace your draft with the version on disk at {path}? Your unsaved changes will be lost.",
          { path: conflict.path },
        ),
        { variant: "destructive" },
      ) ?? Promise.resolve(false));
      if (!confirmed) return;
    }
    setSourceValue(conflict.current);
    setBaseline(conflict.current);
    setFileName(conflict.file);
    setBaselineFile(conflict.file);
    setFileTouched(true);
    setReviewPending(false);
    setConflict(null);
    clearSaveState();
  };

  const projectControl =
    projectId !== undefined ? (
      <Select value={projectId} disabled>
        <SelectTrigger id={`${id}-project`} size="sm">
          <SelectValue>{fixedProject?.title ?? projectId}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={projectId} label={fixedProject?.title ?? projectId}>
            {fixedProject?.title ?? projectId}
          </SelectItem>
        </SelectPopup>
      </Select>
    ) : (
      <Select
        value={effectiveProjectId}
        onValueChange={(next) => {
          if (typeof next === "string") changeProject(next);
        }}
        disabled={launching || projects.length === 0}
      >
        <SelectTrigger id={`${id}-project`} size="sm">
          <SelectValue placeholder={gt("Select a project")}>
            {selectedProject?.title ?? gt("Select a project")}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id} label={project.title}>
              {project.title}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );

  const projectField = (label: string, hint?: string) => (
    <Field
      label={label}
      htmlFor={`${id}-project`}
      hint={hint ?? selectedProject?.workspaceRoot ?? projectId ?? undefined}
    >
      {projectControl}
    </Field>
  );

  const readOnlyNotice = allowed ? null : (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground"
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <p className="wrap-anywhere">
        {gt(
          "You do not have permission to create or change workflows on this server. Ask for terminal access to continue.",
        )}
      </p>
    </div>
  );

  const workflowsOffNotice = workflowsEnabled ? null : (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground"
    >
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <p className="wrap-anywhere">
        {gt(
          "Workflows are turned off on this server. You can draft source here, but turn workflows on in Settings → Scheduled tasks → Workflows before saving or running them.",
        )}
      </p>
    </div>
  );

  const saveProblemsList =
    saveProblems.length === 0 ? null : (
      <div
        role="alert"
        className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs"
      >
        <p className="font-medium text-destructive-foreground">
          {savedWithProblems
            ? gt("Saved, but it does not run yet.")
            : gt("Not saved. Nothing changed on the server.")}
        </p>
        <ul className="mt-1 space-y-1 text-muted-foreground">
          {withOccurrenceKeys(
            saveProblems,
            (problem) => `${problem.line ?? ""}\u0000${problem.message}`,
          ).map(({ key, item: problem }) => (
            <li key={key} className="wrap-anywhere">
              {problem.line === undefined
                ? problem.message
                : gt("Line {line}: {message}", { line: problem.line, message: problem.message })}
            </li>
          ))}
        </ul>
      </div>
    );

  const agentPanel = (
    <div className="space-y-4">
      {readOnlyNotice}
      {projectField(gt("Chat project"))}
      {selectedProject === null ? (
        <p role="status" className="text-xs text-muted-foreground">
          {projectRequiredMessage}
        </p>
      ) : null}
      <Field label={gt("What should this workflow do?")} htmlFor={`${id}-request`}>
        <Textarea
          id={`${id}-request`}
          size="lg"
          scrollable
          autoFocus={hasInitialRequest}
          value={request}
          disabled={launching}
          placeholder={gt(
            "e.g. When a pull request opens, ask an agent to review the risk and summarize what to check first.",
          )}
          onChange={(event) => {
            setRequest(event.currentTarget.value);
            setLaunchError(null);
          }}
        />
      </Field>
      {targetProjectId !== null && (agentOptions.length > 0 || !manual) ? (
        <Field label={gt("Drafting agent")} htmlFor={`${id}-agent`}>
          <Select
            value={agentKey}
            disabled={launching}
            onValueChange={(next) => {
              if (typeof next !== "string") return;
              setAgentKey(next);
              setLaunchError(null);
            }}
          >
            <SelectTrigger id={`${id}-agent`} size="sm">
              <SelectValue>
                {manual
                  ? gt("Manual")
                  : directory.loading
                    ? gt("Loading…")
                    : (selectedAgent?.label ?? gt("unavailable"))}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="" label={gt("Manual")}>
                {gt("Manual")}
              </SelectItem>
              {agentOptions.map((option) => (
                <SelectItem
                  key={option.key}
                  value={option.key}
                  label={option.label}
                  disabled={!option.model || directory.loading || directory.error !== null}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {selectedAgent?.model ? (
            <p className="text-xs text-muted-foreground">
              {gt("This supervised chat includes the agent’s responsibilities and skills.")}
            </p>
          ) : null}
        </Field>
      ) : null}
      <div className={manual ? "grid gap-3 sm:grid-cols-2" : "hidden"}>
        <Field label={gt("Provider or agent")} htmlFor={`${id}-provider`}>
          <Select
            value={activeProviderId ?? ""}
            onValueChange={(next) => {
              if (typeof next === "string" && next !== "") changeProvider(next);
            }}
            disabled={launching || selectableEntries.length === 0}
          >
            <SelectTrigger id={`${id}-provider`} size="sm">
              <SelectValue placeholder={gt("Select an agent")}>
                {activeProviderEntry?.displayName ?? gt("Select an agent")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {selectableEntries.map((entry) => (
                <SelectItem
                  key={entry.instanceId}
                  value={entry.instanceId}
                  label={entry.displayName}
                >
                  {entry.displayName}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <Field label={gt("Model")} htmlFor={`${id}-model`}>
          <Select
            value={activeModel}
            onValueChange={(next) => {
              if (typeof next === "string" && next !== "") changeModel(next);
            }}
            disabled={launching || modelOptions.length === 0}
          >
            <SelectTrigger id={`${id}-model`} size="sm">
              <SelectValue placeholder={gt("Select a model")}>
                {activeModelOption
                  ? `${activeModelOption.name}${activeModelOption.isUnavailable ? ` (${gt("unavailable")})` : ""}`
                  : gt("Select a model")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {modelOptions.map((option) => (
                <SelectItem
                  key={option.slug}
                  value={option.slug}
                  label={option.name}
                  disabled={option.isUnavailable === true}
                >
                  {option.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
      </div>
      {selectableEntries.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {gt("No agent provider is enabled on this server. Enable one in Settings → Providers.")}
        </p>
      ) : manual && modelOptions.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {gt("This agent has no models available. Choose another provider or model.")}
        </p>
      ) : null}
      <Field label={gt("Trigger")} htmlFor={`${id}-trigger`}>
        <Select
          value={triggerChoice}
          onValueChange={(next) => {
            if (
              next === "manual" ||
              next === "schedule" ||
              next === "pullRequests" ||
              next === "webhook"
            ) {
              setTriggerChoice(next);
              setLaunchError(null);
            }
          }}
          disabled={launching}
        >
          <SelectTrigger id={`${id}-trigger`} size="sm">
            <SelectValue>{gt(triggerDefinition.label)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {WORKFLOW_TRIGGER_CHOICES.map((choice) => (
              <SelectItem key={choice.value} value={choice.value} label={gt(choice.label)}>
                {gt(choice.label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <p className="text-xs text-muted-foreground">{gt(triggerDefinition.description)}</p>
      </Field>
      <div className="space-y-1.5 rounded-lg border bg-muted/24 p-2.5 text-xs">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{gt("Draft destination")}</span>
            <Badge variant="outline" size="sm">
              {authorDestination === "global" ? gt("Global workflow") : gt("Project workflow")}
            </Badge>
          </div>
          <p className="font-mono text-[11px] leading-4 break-words whitespace-pre-wrap">
            {destinationPath ??
              (selectedProject === null
                ? projectRequiredMessage
                : gt("Reading the server's workflows folder…"))}
          </p>
          <p className="text-muted-foreground">
            {authorDestination === "global"
              ? gt(
                  "This draft becomes a global workflow in the server's workflows folder. The chat project runs the conversation and is not the save destination.",
                )
              : gt(
                  "This draft becomes a project workflow saved under .cox/workflows in this project.",
                )}
          </p>
        </div>
        <p>
          {sourceValue.trim() === ""
            ? gt("No existing source. The chat starts a new workflow.")
            : gt("The current source in {file} is included in the chat for the agent to edit.", {
                file: trimmedFile === "" ? gt("this workflow") : trimmedFile,
              })}
        </p>
        <p className="text-muted-foreground">
          {gt(
            "Starting the chat does not write any file. The assistant must return a complete source block fenced as cox-workflow; paste it into Manual code to review and save.",
          )}
        </p>
      </div>
      {launchError === null ? null : (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground wrap-anywhere"
        >
          {launchError}
        </p>
      )}
    </div>
  );

  const templatesPanel = (
    <div className="space-y-4">
      {readOnlyNotice}
      {projectField(gt("Template project"))}
      {targetProjectPath === null ? (
        <p
          role="status"
          className="rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground"
        >
          {projectRequiredMessage}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {gt(
            "Templates use {path} as the default project for agent steps and triggers. You can edit the source before saving.",
            { path: targetProjectPath },
          )}
        </p>
      )}
      <div className="space-y-3">
        {WORKFLOW_TEMPLATES.map((template) => {
          const templateTrigger =
            WORKFLOW_TRIGGER_CHOICES.find((choice) => choice.value === template.trigger) ??
            WORKFLOW_TRIGGER_CHOICES[0]!;
          const templateSource =
            targetProjectPath === null
              ? null
              : renderWorkflowTemplate(template, { project: targetProjectPath });
          const templateTitle = gt(template.title);
          return (
            <article
              key={template.id}
              aria-label={templateTitle}
              className="rounded-xl border p-3 sm:p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-medium">{templateTitle}</h3>
                  <p className="text-xs text-muted-foreground">{gt(template.description)}</p>
                </div>
                <Badge variant="outline" size="sm">
                  {gt(templateTrigger.label)}
                </Badge>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-muted-foreground">
                  {template.fileName}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={targetProjectPath === null || !allowed}
                  aria-label={gt("Use {title} template", { title: templateTitle })}
                  onClick={() => applyTemplate(template)}
                >
                  <BookOpenIcon aria-hidden />
                  {gt("Use template")}
                </Button>
              </div>
              {templateSource === null ? null : (
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer text-muted-foreground select-none">
                    {gt("Preview source")}
                  </summary>
                  <pre className="mt-2 max-h-56 overflow-auto rounded-md border bg-muted/24 p-2 font-mono text-[11px] leading-4 whitespace-pre">
                    {templateSource}
                  </pre>
                </details>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );

  const codePanel = (
    <div className="space-y-4">
      {readOnlyNotice}
      {workflowsOffNotice}
      {projectId !== undefined ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/24 p-2.5 text-xs">
          <p className="min-w-0 flex-1 text-muted-foreground">
            {gt(
              "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate.",
            )}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={projectLoading || !allowed}
            onClick={() => void loadLatestProjectFile()}
          >
            <RefreshCwIcon aria-hidden />
            {projectLoading ? gt("Loading…") : gt("Reload from project")}
          </Button>
        </div>
      ) : null}
      {projectLoading ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" />
          {gt("Loading the project workflow…")}
        </p>
      ) : null}
      {projectError === null ? null : (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{projectError}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              setProjectLoading(true);
              setProjectError(null);
              setProjectRetry((current) => current + 1);
            }}
          >
            {gt("Retry")}
          </Button>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field
          label={gt("File name")}
          htmlFor={`${id}-file`}
          hint={
            projectId === undefined
              ? gt("Saved in the server's workflows folder")
              : gt("Saved under .cox/workflows in the project")
          }
        >
          <div className="space-y-1">
            <Input
              id={`${id}-file`}
              dir="ltr"
              value={fileName}
              disabled={saving}
              placeholder={gt("my-workflow.ts")}
              aria-invalid={fileHint === null ? undefined : true}
              onChange={(event) => changeFileName(event.currentTarget.value)}
            />
            {fileHint === null ? null : <p className="text-xs text-destructive">{fileHint}</p>}
            {detectedWorkflowName === null ? null : (
              <p className="text-xs text-muted-foreground">
                {gt("Workflow name: {name}", { name: detectedWorkflowName })}
              </p>
            )}
          </div>
        </Field>
        <div className="mb-1 w-fit">
          <Badge variant="outline" size="sm">
            {projectId === undefined ? <FileCode2Icon aria-hidden /> : <FolderIcon aria-hidden />}
            {projectId === undefined ? gt("Global workflow") : gt("Project workflow")}
          </Badge>
        </div>
      </div>
      {destinationPath === null ? (
        <p
          role="status"
          className="rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground"
        >
          {projectId !== undefined
            ? projectRequiredMessage
            : gt("The server's workflows folder is not available yet.")}
        </p>
      ) : (
        <p className="font-mono text-[11px] leading-4 text-muted-foreground break-words whitespace-pre-wrap">
          {gt("Destination: {path}", { path: destinationPath })}
        </p>
      )}
      <Field label={gt("Workflow source")} htmlFor={`${id}-source`} hint={gt("TypeScript")}>
        <Textarea
          id={`${id}-source`}
          dir="ltr"
          scrollable
          size="lg"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={sourceValue}
          disabled={saving}
          placeholder={gt("Paste or write Cox workflow TypeScript here.")}
          onChange={(event) => changeSource(event.currentTarget.value)}
        />
      </Field>
      <div className="flex items-start gap-2 rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs text-warning-foreground">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <p className="wrap-anywhere">
          {projectId === undefined
            ? gt(
                "Saving writes this file to the server's workflows folder. Workflow files execute with full Node privileges on the server; review the source before saving and only save code you trust.",
              )
            : gt(
                "Saving loads this file and its helpers with full Node privileges on the server. Review the code before saving.",
              )}
        </p>
      </div>
      <div className="space-y-2 rounded-lg border p-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-proposal`}>{gt("Apply an agent proposal")}</Label>
          <p className="text-xs text-muted-foreground">
            {gt(
              "Paste the assistant's reply. The source inside its cox-workflow block replaces the editor above for you to review; nothing is saved until you choose save.",
            )}
          </p>
        </div>
        <Textarea
          id={`${id}-proposal`}
          dir="ltr"
          size="sm"
          scrollable
          spellCheck={false}
          value={proposalText}
          disabled={saving}
          placeholder={gt("```cox-workflow ... ```")}
          onChange={(event) => {
            setProposalText(event.currentTarget.value);
            setProposalError(null);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving || proposalText.trim() === ""}
            onClick={applyProposal}
          >
            {gt("Use proposed source")}
          </Button>
          {proposalError === null ? null : (
            <p role="alert" className="text-xs text-destructive wrap-anywhere">
              {proposalError}
            </p>
          )}
        </div>
      </div>
      {conflict === null ? null : (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-warning/32 bg-warning/8 p-3 text-xs"
        >
          <p className="font-medium">{gt("Check the file on disk before saving")}</p>
          <p className="text-muted-foreground wrap-anywhere">
            {conflict.kind === "changed"
              ? gt(
                  "The file changed on disk since you opened it. Saving would replace those changes.",
                )
              : conflict.kind === "exists"
                ? gt("A different file already exists at this path. Saving would replace it.")
                : gt("The file no longer exists on disk. Saving would recreate it.")}
          </p>
          <p className="font-mono text-[11px] break-words whitespace-pre-wrap">{conflict.path}</p>
          {conflict.kind === "changed" && sourcesDiffer(conflict.original, conflict.current) ? (
            <div>
              <p className="font-medium">{gt("Original → current on disk")}</p>
              <DiffBlock lines={diffLines(conflict.original, conflict.current)} />
            </div>
          ) : null}
          {conflict.kind !== "deleted" ? (
            <div>
              <p className="font-medium">{gt("Current on disk → your draft")}</p>
              <DiffBlock lines={diffLines(conflict.current, conflict.draft)} />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              disabled={saving}
              onClick={() => void saveWorkflow(true)}
            >
              {conflict.kind === "deleted" ? gt("Recreate file") : gt("Overwrite with my draft")}
            </Button>
            {conflict.kind === "deleted" ? null : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => void adoptDiskConflict()}
              >
                {gt("Load version on disk")}
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={saving}
              onClick={() => setConflict(null)}
            >
              {gt("Keep editing")}
            </Button>
          </div>
        </div>
      )}
      {saveProblemsList}
      {saveError === null ? null : (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/4 p-3 text-xs text-destructive-foreground wrap-anywhere"
        >
          {saveError}
        </p>
      )}
      {savedOnce && saveProblems.length === 0 && !dirty ? (
        <p role="status" className="text-xs text-muted-foreground">
          {gt("Saved.")}
        </p>
      ) : null}
    </div>
  );

  const dialogTitle =
    projectId !== undefined
      ? initialFile !== ""
        ? gt("Edit project workflow {file}", { file: initialFile })
        : gt("New project workflow")
      : initialFile !== ""
        ? gt("Edit workflow {file}", { file: initialFile })
        : gt("New workflow");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving && !launching) onClose();
      }}
    >
      <DialogPopup width="3xl" showCloseButton={!saving && !launching} clipped>
        <div className="shrink-0">
          <DialogHeader>
            <div className="flex min-w-0 flex-col gap-2 max-sm:-mx-2 max-sm:-mt-2 max-sm:-mb-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2 pe-8">
                <DialogTitle>{dialogTitle}</DialogTitle>
                <Badge variant="outline" size="sm">
                  {projectId === undefined ? gt("Global") : gt("Project")}
                </Badge>
              </div>
              <div className="pe-8 max-sm:[&_p]:text-xs">
                <DialogDescription>
                  {gt(
                    "Describe a workflow to an agent, start from a template, or review and save source you trust.",
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-y px-4 py-2 sm:px-6">
          <ToggleGroup
            aria-label={gt("Authoring mode")}
            size="sm"
            value={[tab]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "agent" || value === "templates" || value === "code") {
                setTab(value);
                setLaunchError(null);
              }
            }}
          >
            <Toggle value="agent">{gt("Agent")}</Toggle>
            <Toggle value="templates">{gt("Templates")}</Toggle>
            <Toggle value="code">{gt("Manual code")}</Toggle>
          </ToggleGroup>
          {tab === "code" ? (
            <span
              className="whitespace-nowrap text-xs text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              {dirty ? gt("Unsaved changes") : savedOnce ? gt("Saved") : null}
            </span>
          ) : null}
        </div>
        <DialogPanel>
          <div className="space-y-4 max-sm:-mx-2 max-sm:mt-2 max-sm:-mb-3">
            {tab === "agent" ? agentPanel : tab === "templates" ? templatesPanel : codePanel}
          </div>
        </DialogPanel>
        <div className="shrink-0">
          <DialogFooter>
            <div className="flex flex-col-reverse gap-2 max-sm:-mx-2 max-sm:-my-1 sm:flex-row sm:flex-wrap sm:justify-end">
              {tab === "code" ? (
                <>
                  <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                    {gt("Close")}
                  </Button>
                  <Button type="button" disabled={!canSave} onClick={() => void saveWorkflow()}>
                    {saving ? <Spinner size="sm" /> : null}
                    {saving ? gt("Saving…") : gt("Save workflow")}
                  </Button>
                </>
              ) : tab === "agent" ? (
                <>
                  <Button type="button" variant="outline" disabled={launching} onClick={onClose}>
                    {gt("Close")}
                  </Button>
                  <Button
                    type="button"
                    disabled={!canLaunch}
                    onClick={() => void launchDraftingChat()}
                  >
                    {launching ? <Spinner size="sm" /> : <PlayIcon aria-hidden />}
                    {launching ? gt("Opening chat…") : gt("Start drafting chat")}
                  </Button>
                </>
              ) : (
                <Button type="button" variant="outline" onClick={onClose}>
                  {gt("Close")}
                </Button>
              )}
            </div>
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly htmlFor?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label layout="spread" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint === undefined ? null : (
          <span
            aria-hidden="true"
            className="min-w-0 max-w-[60%] text-end font-normal text-2xs text-muted-foreground/80 wrap-anywhere"
          >
            {hint}
          </span>
        )}
      </Label>
      {children}
    </div>
  );
}
