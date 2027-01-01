import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  isProviderNativeSubagentThread,
  type KnowledgeEntry,
  type ProviderInstanceId,
  type TaskAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { ChevronDownIcon, SlidersHorizontalIcon, TypeIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { cn, newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { useIsCompactPhoneViewport } from "~/mobile/mobileShellBridge";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, isProviderInstancePickerReady } from "~/providerInstances";
import { readThreadShell, useProject } from "~/state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { runtimeModeLimitsTarget, useProviderRuntimeModeLimits } from "~/state/runtimeModeLimits";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
  runtimeModeConfig,
} from "../chat/runtimeModeConfig";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { knowledgePrompt, knowledgeTodoBlocked } from "./knowledgeActions.logic";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { linkKnowledgeExecution, linkTaskRun } from "./useProjectKnowledge";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { buildTeamRun } from "./teamDispatch";
import { TaskOwnership, ownedDelivery, ownershipIssue, type Responsibility } from "./TaskOwnership";
import { useTeamWorkflowChoice } from "./TeamWorkflowChoice";
import { useTaskFileLoader } from "./useTaskFiles";
import {
  TaskAttachmentList,
  TaskAttachmentPicker,
  useTaskFileDrop,
} from "./TaskAttachmentControls";
import {
  releaseTaskUploads,
  taskExecutionFiles,
  taskFileProblem,
  uploadTaskFiles,
} from "./taskFileTransfer";
import { createHandoffDraft } from "./handoffDraft";
import { HandoffDetails, HandoffRepair, HandoffScope } from "./HandoffControls";
import { TeamOptions, useTaskRoster } from "./TaskRoles";
import { AgentManager } from "./AgentManager";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";

const field = "grid min-w-0 gap-1.5 text-sm";
const select =
  "h-9 w-full min-w-0 truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";

type Props = {
  section: KnowledgeSectionProps;
  entry: KnowledgeEntry | null;
  canWorktree: boolean;
  close: () => void;
};

const useTaskDraft = createHandoffDraft<{
  title: string | null;
  body: string;
  requireAcceptance: boolean;
  requestId: string;
  saved: KnowledgeEntry | null;
  assigned: string;
  mode: string;
  responsibility: Responsibility;
  turns: number;
  files: File[];
  agent: ProviderInstanceId | null;
  model: string;
  uncertain: boolean;
  unlinked: { id: string; name: string; taskId: string } | null;
  pending: "save" | "run" | null;
  error: string;
}>();

export function TaskDispatchDialog(props: Props) {
  const { section, entry } = props;
  const scope = JSON.stringify([
    section.environmentId,
    section.projectId,
    section.composeTeam ?? section.teamId,
    section.planId,
    section.threadId,
    entry?.id,
  ]);
  return <TaskForm key={scope} scope={scope} {...props} />;
}

function TaskForm({ section, entry, canWorktree, close, scope }: Props & { scope: string }) {
  const { environmentId, projectId, data, mutate } = section;
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const compactPhone = useIsCompactPhoneViewport();
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const initialTeam = section.composeTeam ?? section.teamId;
  const initialOwner = initialTeam && !entry ? `team:${initialTeam}` : "";
  const draft = useTaskDraft(scope, () => ({
    title: null,
    body: "",
    files: [],
    assigned: initialOwner,
    requestId: randomUUID(),
    saved: null,
    agent: null,
    model: "",
    uncertain: false,
    unlinked: null,
    pending: null,
    error: "",
    requireAcceptance: entry ? entry.task?.acceptance === "user" : true,
    responsibility: "",
    turns: 6,
    mode: entry?.task?.ownerTeamId
      ? `team:${entry.task.ownerTeamId}`
      : entry?.threadId
        ? "continue"
        : entry?.task?.ownerId
          ? "owner"
          : initialOwner || "local",
  }));
  const { requestId } = draft.value;
  const [title, setTitle] = draft.field("title");
  const [body, setBody] = draft.field("body");
  const [requireAcceptance, setRequireAcceptance] = draft.field("requireAcceptance");
  const [showSettings, setShowSettings] = useState(false);
  const saved = draft.value.saved ?? entry;
  const [pending, setPending] = draft.field("pending");
  const busy = pending !== null;
  const [files, setFiles] = draft.field("files");
  const load = useTaskFileLoader(section, saved?.id ?? "");
  const [error, setError] = draft.field("error");
  const [uncertain, setUncertain] = draft.field("uncertain");
  const lock = useRef(false);
  const [agent, setAgent] = draft.field("agent");
  const [model, setModel] = draft.field("model");
  const [fraction, setFraction] = useState<number | null>(null);
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => () => transfer.current?.abort(), []);
  const add = (items: File[]) => {
    if (busy || !canOperate) return;
    const problem =
      files.length + items.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS
        ? t("The attachment limit has been reached.")
        : items.map(taskFileProblem).find(Boolean);
    setError(problem ?? "");
    if (!problem) setFiles([...files, ...items]);
  };
  const { dropProps, dragging } = useTaskFileDrop(add, busy || !canOperate);
  const roster = useTaskRoster(section);
  const [managing, setManaging] = useState(false);
  const [assigned, setAssigned] = draft.field("assigned");
  const studio = useWorkflowStudio(environmentId);
  const workflowEnabled = useWorkflowEnvironmentIds().includes(environmentId);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const [unlinked, setUnlinked] = draft.field("unlinked");
  const ownerId = saved ? saved.task?.ownerId : assigned;
  const owner = roster.roles.find((r) => r.id === ownerId);
  const [mode, setMode] = draft.field("mode");
  const usingTeam = mode.startsWith("team:");
  const teams = [...(data.teams ?? []), ...(data.globalTeams ?? [])];
  const profile = usingTeam ? teams.find((team) => team.id === mode.slice(5)) : undefined;
  const roleIds = profile
    ? [profile.leadId, ...profile.members.map((m) => m.roleId)].filter(Boolean)
    : [];
  const teamRoles = roleIds.map((id) => roster.roles.find((candidate) => candidate.id === id));
  const workflowChoice = useTeamWorkflowChoice(
    profile &&
      profile.maxCostUsd === undefined &&
      teamRoles.some(
        (role) => role?.id === profile.leadId && role?.runtimeMode === "full-access",
      ) &&
      workflowEnabled &&
      canWorktree
      ? {
          environmentId,
          projectId,
          teamId: profile.id,
          target: saved?.id ?? requestId,
          title: saved?.title ?? (title?.trim() || body.trim().split("\n")[0] || ""),
          brief: saved
            ? [saved.body, saved.task?.rejectReason].filter(Boolean).join("\n\n") || saved.title
            : body.trim() || title?.trim() || "",
        }
      : null,
    busy,
  );
  const teamIssue = teamRoles.map((r) => (r ? roster.issueFor(r) : t("Unavailable"))).find(Boolean);
  const role = mode === "owner" ? owner : null;
  const [responsibility, setResponsibility] = draft.field("responsibility");
  const [turns, setTurns] = draft.field("turns");
  const scopeMode = responsibility || (role?.specialty === "orchestrator" ? "" : "once");
  const follow = !!role && scopeMode === "follow";
  const ownerIssue = role
    ? ownershipIssue(role, saved, zh) ||
      (!workflowEnabled
        ? t("Workflows are off")
        : !studio.allowed
          ? t("You do not have permission to run workflows on this server.")
          : "")
    : "";
  const worktree = mode === "worktree" || Boolean(role?.worktree);
  const agents = providerInstanceEntriesFor(providers, settings, projectId).filter(
    isProviderInstancePickerReady,
  );
  const preferred = scheduledTaskDefaultModel({ settings, providers }, project ?? null);
  const selected =
    agent ??
    agents.find((a) => a.instanceId === preferred?.instanceId)?.instanceId ??
    agents[0]?.instanceId;
  const models = selected
    ? (
        getCustomModelOptionsByInstance(settings, providers, selected, null).get(selected) ?? []
      ).filter((m) => !m.isUnavailable)
    : [];
  const slug =
    model ||
    models.find((m) => preferred && preferred.instanceId === selected && m.slug === preferred.model)
      ?.slug ||
    models.find((m) => m.isDefault)?.slug ||
    models[0]?.slug;
  const selectedModel = models.find((m) => m.slug === slug);
  const selection =
    selected && slug && agents.some((a) => a.instanceId === selected) && selectedModel
      ? preferred?.instanceId === selected && preferred.model === slug
        ? preferred
        : createModelSelection(selected, slug)
      : null;
  const existing = saved?.threadId
    ? readThreadShell(scopeThreadRef(environmentId, saved.threadId))
    : null;
  const continuing = mode === "continue";
  const assignedModel = role ? roster.resolve(role) : null;
  const providerId = continuing
    ? existing?.modelSelection.instanceId
    : role
      ? assignedModel?.instanceId
      : selected;
  const provider = agents.find((a) => a.instanceId === providerId);
  const limits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(
      environmentId,
      providerId,
      continuing
        ? (existing?.worktreePath ?? project?.workspaceRoot ?? null)
        : (project?.workspaceRoot ?? null),
    ),
  );
  const defaultMode = resolveProjectSettings(settings, projectId, project).settings
    .defaultRuntimeMode;
  const runtimeMode = role
    ? role.runtimeMode
    : continuing && existing
      ? existing.runtimeMode
      : resolveCompatibleRuntimeMode(defaultMode, provider?.snapshot.supportedRuntimeModes).mode;
  const [permission] = resolveRuntimeModeOptions([runtimeMode], limits);
  const unavailable =
    continuing &&
    (!existing ||
      existing.projectId !== projectId ||
      existing.archivedAt ||
      existing.deletedAt ||
      isProviderNativeSubagentThread(existing.source) ||
      existing.runtime?.activeRunId ||
      existing.hasPendingApprovals ||
      existing.hasPendingUserInput);
  const disabled =
    busy ||
    section.saving ||
    !section.canWrite ||
    !online ||
    !project ||
    Boolean(project.archivedAt) ||
    (!saved && Boolean(assigned) && !owner && !usingTeam) ||
    (!saved && files.length > 0 && !canOperate) ||
    (!saved && !title?.trim() && !body.trim() && !files.length);
  const cannotRun = usingTeam
    ? disabled ||
      workflowChoice.incomplete ||
      !profile ||
      !canOperate ||
      !workflowEnabled ||
      !studio.allowed ||
      !!teamIssue ||
      uncertain ||
      (teamRoles.some((r) => r?.worktree) && !canWorktree)
    : disabled ||
      (!!role && !scopeMode) ||
      (follow && !!ownerIssue) ||
      !canOperate ||
      uncertain ||
      !provider ||
      Boolean(permission?.disabledReason) ||
      (continuing ? Boolean(unavailable) : mode === "owner" ? !assignedModel : !selection) ||
      (worktree && !canWorktree);
  const finish = () => {
    draft.clear();
    close();
  };
  const problem = !online
    ? t("Offline")
    : !section.canWrite
      ? t("Project knowledge is read-only")
      : !canOperate
        ? t("You cannot start work in this project.")
        : usingTeam
          ? !profile
            ? zh
              ? "团队不可用，请重新选择。"
              : "Team unavailable. Choose another target."
            : !workflowEnabled
              ? t("Workflows are off")
              : !studio.allowed
                ? t("You do not have permission to run workflows on this server.")
                : teamIssue ||
                  (workflowChoice.incomplete
                    ? zh
                      ? "请确认或移除工作流。"
                      : "Confirm or remove the workflow."
                    : teamRoles.some((r) => r?.worktree) && !canWorktree
                      ? t("You don't have permission to create worktrees.")
                      : "")
          : unavailable
            ? t("This thread is unavailable.")
            : permission?.disabledReason
              ? t(permission.disabledReason)
              : !provider || (!continuing && !(role ? assignedModel : selection))
                ? agents.length
                  ? t("Choose an agent and model first.")
                  : t(
                      "No agent provider is enabled on this server. Enable one in Settings → Providers.",
                    )
                : "";
  async function submit(run: boolean) {
    if (lock.current || disabled || (run && cannotRun) || !project) return;
    lock.current = true;
    setPending(run ? "run" : "save");
    setError("");
    let launched = false;
    let finished = false;
    const perform = async () => {
      let task = saved;
      let revision = data.revision;
      if (!task) {
        const description = body.trim();
        const save = (attachments: readonly TaskAttachment[]) =>
          mutate(
            {
              type: "create",
              requestId,
              requireAcceptance,
              ...(title?.trim() ? { manualTitle: true } : {}),
              fields: {
                kind: "todo",
                title:
                  title?.trim() ||
                  (!description && attachments[0]?.name.slice(0, 240)) ||
                  deriveThreadTitleSeed({
                    text: description.split("\n", 1)[0] ?? description,
                    attachments,
                  }),
                body: description,
                ...(section.planId ? { planId: section.planId } : {}),
              },
              ...(attachments.length ? { attachments } : {}),
              ...(owner ? { ownerId: owner.id } : {}),
              ...(profile ? { ownerTeamId: profile.id } : {}),
            },
            data.revision,
          );
        const uploaded: TaskAttachment[] = [];
        const controller = new AbortController();
        transfer.current = controller;
        const next = await uploadTaskFiles(
          files,
          {
            environmentId,
            signal: controller.signal,
            progress: setFraction,
          },
          uploaded,
        )
          .then(save)
          .finally(() => {
            transfer.current = null;
            setFraction(null);
            releaseTaskUploads(environmentId, uploaded);
          });
        const before = new Set(data.entries.map((e) => e.id));
        task =
          next.entries.find((e) => e.task?.requestId === requestId) ??
          next.entries.find((e) => e.kind === "todo" && !before.has(e.id)) ??
          null;
        if (!task) throw new Error(t("Could not update task."));
        draft.update({ saved: task, files: [] });
        revision = next.revision;
      } else {
        const id = task.id;
        const live = data.entries.find((e) => e.id === id);
        if (
          !live ||
          live.updatedAt !== task.updatedAt ||
          live.done ||
          live.task?.submittedAt ||
          knowledgeTodoBlocked(live, data.entries)
        )
          throw new Error(t("Task changed. Reopen it before running."));
        task = live;
      }
      if (!run) {
        finished = true;
        finish();
        return;
      }
      if (profile || (role && follow)) {
        const taskId = task.id;
        if (requireAcceptance !== (task.task?.acceptance === "user")) {
          const updated = await mutate(
            { type: "task", id: task.id, action: "acceptance", enabled: requireAcceptance },
            revision,
          );
          revision = updated.revision;
          task = updated.entries.find((item) => item.id === taskId) ?? task;
        }
        const ownerTeamId = task.task?.ownerTeamId;
        if (
          profile &&
          ownerTeamId &&
          ownerTeamId !== profile.id &&
          !task.task?.collaboratorTeamIds?.includes(profile.id)
        ) {
          const updated = await mutate(
            {
              type: "task",
              id: task.id,
              action: "collaborators",
              teamIds: [...(task.task?.collaboratorTeamIds ?? []), profile.id],
            },
            revision,
          );
          revision = updated.revision;
          task = updated.entries.find((item) => item.id === taskId) ?? task;
        }
        const responsible = profile ?? role;
        if (!responsible) throw new Error(t("Task unavailable"));
        const team =
          "members" in responsible
            ? buildTeamRun({
                profile: responsible,
                roles: roster.roles,
                resolve: roster.resolve,
                projectId,
                taskId: task.id,
                title: task.title,
                brief:
                  [task.body, task.task?.rejectReason].filter(Boolean).join("\n\n") || task.title,
                ...(task.task?.attachments?.length
                  ? { attachmentIds: task.task.attachments.map((a) => a.id) }
                  : {}),
              })
            : ownedDelivery({ projectId, task, role: responsible, roster, maxTurns: turns });
        const signature = JSON.stringify([team, workflowChoice.order]);
        if (attempt.current?.signature !== signature)
          attempt.current = { signature, key: requestId };
        const { runId } = await studio.call({
          action: "taskTeam",
          team,
          ...(workflowChoice.order ? { workflowStart: workflowChoice.order } : {}),
          key: attempt.current.key,
          revision,
        });
        if (!runId) throw new Error(t("The server did not return a new run."));
        launched = true;
        const name = `${responsible.name} · ${task.title}`;
        setUnlinked({ id: runId, name, taskId: task.id });
        await linkTaskRun(environmentId, projectId, task.id, runId, name);
        setUnlinked(null);
        finished = true;
        finish();
        await navigate({
          to: "/tasks",
          search: { env: environmentId, project: projectId, task: task.id },
          replace: true,
        });
        return;
      }
      const thread = continuing ? existing : null;
      const modelSelection = thread?.modelSelection ?? assignedModel ?? selection;
      if (!modelSelection) throw new Error(t("Choose an agent and model first."));
      const interactionMode = thread?.interactionMode ?? (mode === "plan" ? "plan" : "default");
      const prompt = knowledgePrompt(
        task,
        interactionMode === "plan" ? "plan" : "implement",
        environmentId,
        t,
      );
      const threadId = thread?.id ?? newThreadId();
      const messageId = newMessageId();
      const createdAt = new Date().toISOString();
      const name = task.title.slice(0, 60);
      const attachments = await taskExecutionFiles(section, task);
      const held = role
        ? await mutate(
            { type: "task", id: task.id, action: "reserve", roleId: role.id, messageId },
            revision,
          )
        : null;
      const request = role
        ? sanitizeLinkedPrompt(
            [taskSkillPrompt(role.skills), role.instructions, prompt.text]
              .filter(Boolean)
              .join("\n\n"),
          ).text
        : prompt.text;
      const result = await start({
        environmentId,
        input: {
          threadId,
          modelSelection,
          runtimeMode,
          interactionMode,
          createdAt,
          dispatchMode: "start",
          resendAfterSocketLoss: false,
          message: { messageId, role: "user", text: request, attachments },
          ...(!thread
            ? {
                titleSeed: name,
                bootstrap: {
                  createThread: {
                    projectId,
                    title: name,
                    modelSelection,
                    runtimeMode,
                    interactionMode,
                    branch: null,
                    worktreePath: null,
                    createdAt,
                  },
                  ...(worktree
                    ? {
                        prepareWorktree: {
                          projectCwd: project.workspaceRoot,
                          requireWorktree: true,
                        },
                        runSetupScript: true,
                      }
                    : {}),
                },
              }
            : {}),
        },
      });
      if (!isAtomCommandOutcomeUnknown(result)) releaseTaskUploads(environmentId, attachments);
      if (result._tag === "Failure") {
        if (isAtomCommandOutcomeUnknown(result)) {
          setUncertain(true);
          setError(t("Check the thread before trying again."));
          return;
        }
        if (held)
          await mutate({ type: "task", id: task.id, action: "release", messageId }, held.revision);
        setError(atomCommandFailureMessage(result) || t("Could not start this turn."));
        return;
      }
      launched = true;
      await linkKnowledgeExecution(
        {
          environmentId,
          projectId,
          threadId,
          taskId: task.id,
          entries: [{ id: task.id, kind: "todo", threadId: task.threadId }],
        },
        messageId,
        role ? { agent: role.name, text: task.title, roleId: role.id } : undefined,
      );
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      });
      finished = true;
      draft.clear();
      section.onClose();
    };
    await perform()
      .catch((cause: unknown) => {
        if (launched) setUncertain(true);
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
      })
      .finally(() => {
        lock.current = false;
        if (!finished) setPending(null);
      });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !lock.current) close();
      }}
    >
      <DialogPopup width="md" clipped showCloseButton={!busy}>
        <DialogHeader>
          <div className="flex items-center gap-2 pe-8">
            <DialogTitle>
              {saved ? (continuing ? t("Continue task") : t("Start task")) : t("New task")}
            </DialogTitle>
            <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              {project?.title}
            </p>
          </div>
        </DialogHeader>
        <DialogPanel data-compact-phone={compactPhone ? "" : undefined}>
          {!saved && section.planId && (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {t("Plan")}:{" "}
              {data.entries.find((item) => item.kind === "plan" && item.id === section.planId)
                ?.title ?? t("Plan unavailable")}
            </p>
          )}
          {saved ? (
            <div className="space-y-1 wrap-anywhere">
              <h3 className="font-medium">{data.taskTitles?.[saved.id] ?? saved.title}</h3>
              {saved.body && (
                <p className="max-h-36 overflow-auto whitespace-pre-wrap text-sm">{saved.body}</p>
              )}
              <TaskAttachmentList items={saved.task?.attachments ?? []} load={load} />
              {saved.task?.rejectReason && (
                <p className="text-sm">
                  {t("Returned for changes")}: {saved.task.rejectReason}
                </p>
              )}
              {!entry && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("Task saved")}
                </p>
              )}
            </div>
          ) : (
            <ComposerSurface.Shell>
              <ComposerSurface.Host
                {...dropProps}
                className={cn(
                  "p-2 has-[:is(input,textarea):focus]:after:border-ring/70",
                  dragging && "ring-2 ring-primary",
                )}
              >
                {title !== null && (
                  <input
                    autoFocus
                    dir="auto"
                    aria-label={t("Title")}
                    placeholder={t("Title (optional)")}
                    className="block h-11 w-full border-b px-2 font-medium outline-none placeholder:text-placeholder focus:border-ring sm:h-9 sm:text-sm"
                    value={title}
                    maxLength={240}
                    readOnly={busy}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                )}
                <textarea
                  autoFocus
                  dir="auto"
                  aria-label={t("Description")}
                  placeholder={t("Describe the task…")}
                  className="field-sizing-content block max-h-[min(30dvh,16rem)] min-h-20 w-full resize-none overflow-y-auto px-2 py-1.5 font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) leading-relaxed wrap-anywhere outline-none placeholder:text-placeholder max-sm:text-(length:--font-size-prompt-touch)"
                  rows={3}
                  value={body}
                  readOnly={busy}
                  maxLength={128_000}
                  onChange={(e) => setBody(e.target.value)}
                />
                <TaskAttachmentList
                  items={files}
                  disabled={busy}
                  load={load}
                  remove={(item) => setFiles(files.filter((file) => file !== item))}
                />
                {fraction !== null && (
                  <div className="flex items-center gap-2">
                    <progress aria-label={t("Sending attachment")} value={fraction} max={1} />
                    <Button
                      size="sm-touch"
                      variant="ghost"
                      onClick={() => transfer.current?.abort()}
                    >
                      {t("Cancel")}
                    </Button>
                  </div>
                )}
                <div className="flex min-w-0 items-center justify-end gap-1">
                  {canOperate && <TaskAttachmentPicker add={add} disabled={busy} />}
                  {title === null && (
                    <Button
                      variant="ghost-muted"
                      size="sm-touch"
                      disabled={busy}
                      onClick={() => setTitle("")}
                    >
                      <TypeIcon aria-hidden />
                      <span className="text-sm">{t("Add title")}</span>
                    </Button>
                  )}
                  <div className="flex-1" />
                  {!usingTeam && (
                    <Button
                      variant="ghost-muted"
                      size="sm-touch"
                      shrink
                      disabled={busy}
                      aria-expanded={showSettings}
                      title={t("Run settings")}
                      onClick={() => setShowSettings(!showSettings)}
                    >
                      <SlidersHorizontalIcon aria-hidden />
                      <span className="truncate text-sm">
                        {mode === "plan"
                          ? t("Plan mode")
                          : mode === "worktree"
                            ? t("New worktree")
                            : t("Run settings")}
                        {!role &&
                          !compactPhone &&
                          provider &&
                          selectedModel &&
                          ` · ${provider.displayName} / ${selectedModel.name}`}
                      </span>
                      <ChevronDownIcon
                        aria-hidden
                        className={showSettings ? "rotate-180" : undefined}
                      />
                    </Button>
                  )}
                </div>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          )}
          {!saved && (
            <div className="grid min-w-0 gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
                  <span className="shrink-0 text-sm">{t("Task owner")}</span>
                  <select
                    className={`${select} min-w-0 flex-1 truncate`}
                    value={assigned}
                    disabled={busy}
                    onChange={(e) => {
                      setAssigned(e.target.value);
                      setResponsibility("");
                      setTurns(6);
                      setMode(
                        e.target.value.startsWith("team:")
                          ? e.target.value
                          : e.target.value
                            ? "owner"
                            : "local",
                      );
                      setShowSettings(false);
                    }}
                  >
                    <option value="">{t("Unassigned")}</option>
                    <TeamOptions data={data} />
                    {assigned && !owner && !profile && (
                      <option value={assigned} disabled>
                        {t("Unavailable")}
                      </option>
                    )}
                    {roster.roles.map((r) => (
                      <option value={r.id} key={r.id}>
                        {r.name} ·{" "}
                        {data.globalTaskRoles?.some((g) => g.id === r.id)
                          ? t("Global")
                          : t("Project")}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setManaging(true)}
                >
                  {t("Teams")}
                </Button>
              </div>
              {role && (
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  {roster.modelLabel(role)} ·{" "}
                  {roster.issueFor(role) ?? (worktree ? t("New worktree") : t("Current checkout"))}
                </p>
              )}
              {owner && !role && (
                <p className="text-xs text-muted-foreground">
                  {t("This run uses custom settings. The task owner stays assigned.")}
                </p>
              )}
            </div>
          )}
          {(!saved || usingTeam || follow) && (
            <div className="grid min-w-0 gap-1">
              <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
                <input
                  type="checkbox"
                  checked={requireAcceptance}
                  disabled={busy}
                  onChange={(e) => setRequireAcceptance(e.target.checked)}
                />
                {t("Require my acceptance")}
              </label>
              {requireAcceptance && (
                <p className="text-xs text-muted-foreground">
                  {zh
                    ? "团队验证不代替你的验收。"
                    : "Team verification does not replace your acceptance."}
                </p>
              )}
            </div>
          )}
          {managing && (
            <Dialog open onOpenChange={setManaging}>
              <DialogPopup width="lg" clipped>
                <DialogHeader>
                  <DialogTitle>{t("Teams")}</DialogTitle>
                </DialogHeader>
                <DialogPanel>
                  <AgentManager environmentId={environmentId} projectId={projectId} />
                </DialogPanel>
              </DialogPopup>
            </Dialog>
          )}
          {(saved || (showSettings && !usingTeam)) && (
            <>
              <label className={field}>
                {t("Execution mode")}
                <select
                  className={select}
                  value={mode}
                  disabled={busy}
                  onChange={(e) => {
                    setMode(e.target.value);
                    setResponsibility("");
                    setTurns(6);
                  }}
                >
                  {saved?.threadId && (
                    <option value="continue">
                      {t("Primary conversation")} ·{" "}
                      {existing?.title ?? t("This thread is unavailable.")}
                    </option>
                  )}
                  <option value="local">
                    {t("New thread")} · {t("Local checkout")}
                  </option>
                  {saved && <TeamOptions data={data} />}
                  {usingTeam && !profile && (
                    <option value={mode} disabled>
                      {t("Unavailable")}
                    </option>
                  )}
                  {owner && (
                    <option value="owner">
                      {t("Task owner")} · {owner.name}
                    </option>
                  )}
                  <option value="plan">
                    {t("New thread")} · {t("Plan mode")}
                  </option>
                  {canWorktree && <option value="worktree">{t("New worktree")}</option>}
                </select>
              </label>
              {usingTeam ? null : role ? (
                <p className="text-sm wrap-anywhere">
                  {assignedModel
                    ? `${role.name} · ${assignedModel.model} · ${worktree ? t("New worktree") : t("Current checkout")}`
                    : t("This role can be saved but cannot run with the current settings.")}
                </p>
              ) : continuing ? (
                <p className="text-sm wrap-anywhere">
                  {unavailable
                    ? t("Continue in the original conversation.")
                    : existing?.modelSelection.model}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className={field}>
                    {t("Provider")}
                    <select
                      className={select}
                      disabled={!agents.length || busy}
                      value={selected ?? ""}
                      onChange={(e) => {
                        setAgent(
                          agents.find((a) => a.instanceId === e.target.value)?.instanceId ?? null,
                        );
                        setModel("");
                      }}
                    >
                      {!agents.length && <option value="">{t("No providers available")}</option>}
                      {agents.map((a) => (
                        <option key={a.instanceId} value={a.instanceId}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={field}>
                    {t("Model")}
                    <select
                      className={select}
                      disabled={!models.length || busy}
                      value={slug ?? ""}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      {!models.length && <option value="">{t("No models available")}</option>}
                      {models.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </>
          )}
          {role && (
            <TaskOwnership
              value={scopeMode}
              onChange={setResponsibility}
              turns={turns}
              onTurns={setTurns}
              disabled={busy}
              issue={ownerIssue}
            />
          )}
          <HandoffScope
            environmentId={environmentId}
            projectId={projectId}
            consult={false}
            attachments={saved?.task?.attachments ?? files}
          />
          {usingTeam && profile && (
            <div className="grid gap-1 text-sm text-muted-foreground wrap-anywhere">
              <HandoffDetails count={teamRoles.length}>
                <p>{project?.workspaceRoot}</p>
                {teamRoles.map((r, index) => (
                  <p key={r?.id ?? index}>
                    {r
                      ? `${r.name} · ${roster.modelLabel(r)} · ${t(runtimeModeConfig[r.runtimeMode].label)} · ${r.worktree ? t("New worktree") : t("Current checkout")}`
                      : t("Unavailable")}
                  </p>
                ))}
              </HandoffDetails>
              {workflowChoice.control}
              <p>
                {profile.strategy === "adaptive"
                  ? zh
                    ? "智能调度"
                    : "Adaptive"
                  : profile.strategy === "sequence"
                    ? t("Hand off in order")
                    : t("Run in parallel")}{" "}
                · {zh ? `最多 ${profile.maxSteps} 次调用` : `Up to ${profile.maxSteps} calls`}
                {profile.maxCostUsd !== undefined && ` · $${profile.maxCostUsd}`}
              </p>
            </div>
          )}
          {!usingTeam && provider && permission && (
            <p className="text-xs text-muted-foreground">
              {t("Permissions: {mode}", { mode: t(permission.label) })}
              {permission.disabledReason && ` · ${t(permission.disabledReason)}`}
            </p>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {(error || problem) && (
              <p role="alert" className="w-full text-xs wrap-anywhere text-destructive-foreground">
                {error || problem}
                {!error &&
                  online &&
                  canOperate &&
                  (usingTeam ? !workflowEnabled || teamIssue : !provider || !selection) && (
                    <HandoffRepair
                      environmentId={environmentId}
                      workflowsOff={usingTeam && !workflowEnabled}
                    />
                  )}
              </p>
            )}
            {unlinked && !busy && (
              <Button
                variant="outline"
                onClick={async () => {
                  if (lock.current) return;
                  lock.current = true;
                  setPending("save");
                  await linkTaskRun(
                    environmentId,
                    projectId,
                    unlinked.taskId,
                    unlinked.id,
                    unlinked.name,
                  )
                    .then(finish)
                    .catch((cause: unknown) => {
                      setPending(null);
                      setError(
                        cause instanceof Error ? cause.message : t("Could not update task."),
                      );
                    })
                    .finally(() => {
                      lock.current = false;
                    });
                }}
              >
                {t("Retry linking only")}
              </Button>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                size="touch"
                disabled={saved ? busy : disabled}
                onClick={() => (saved ? close() : void submit(false))}
              >
                {saved ? t("Cancel") : pending === "save" ? t("Saving…") : t("Save only")}
              </Button>
              <Button size="touch" disabled={cannotRun} onClick={() => void submit(true)}>
                {pending === "run"
                  ? t("Starting…")
                  : follow
                    ? zh
                      ? "开始持续执行"
                      : "Start follow-through"
                    : saved
                      ? continuing
                        ? t("Continue task")
                        : t("Start task")
                      : t("Create and run")}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
