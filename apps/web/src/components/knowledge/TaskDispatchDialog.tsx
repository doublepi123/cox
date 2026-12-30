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
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { ChevronDownIcon, SlidersHorizontalIcon, TypeIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { newMessageId, newThreadId } from "~/lib/utils";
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
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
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
import { linkKnowledgeExecution } from "./useProjectKnowledge";
import { useTaskRoster } from "./TaskRoles";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";

const field = "grid min-w-0 gap-1.5 text-sm";
const select =
  "h-9 w-full min-w-0 truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";

export function TaskDispatchDialog({
  section,
  entry,
  canWorktree,
  close,
}: {
  section: KnowledgeSectionProps;
  entry: KnowledgeEntry | null;
  canWorktree: boolean;
  close: () => void;
}) {
  const { environmentId, projectId, data, mutate } = section;
  const { t } = useTranslation();
  const compactPhone = useIsCompactPhoneViewport();
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [saved, setSaved] = useState(entry);
  const [pending, setPending] = useState<"save" | "run" | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);
  const [agent, setAgent] = useState<ProviderInstanceId | null>(null);
  const [model, setModel] = useState("");
  const roster = useTaskRoster(section);
  const owner = roster.roles.find((r) => r.id === saved?.task?.ownerId);
  const [mode, setMode] = useState(
    entry?.threadId ? "continue" : entry?.task?.ownerId ? "owner" : "local",
  );
  const role = mode === "owner" ? owner : null;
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
    (!saved && !title?.trim() && !body.trim());
  const cannotRun =
    disabled ||
    !canOperate ||
    uncertain ||
    !provider ||
    Boolean(permission?.disabledReason) ||
    (continuing ? Boolean(unavailable) : mode === "owner" ? !assignedModel : !selection) ||
    (worktree && !canWorktree);
  async function submit(run: boolean) {
    if (lock.current || disabled || (run && cannotRun) || !project) return;
    lock.current = true;
    setPending(run ? "run" : "save");
    setError("");
    let launched = false;
    const perform = async () => {
      let task = saved;
      if (!task) {
        const description = body.trim();
        const taskTitle =
          title?.trim() ||
          deriveThreadTitleSeed({
            text: description.split("\n", 1)[0] ?? description,
            attachments: [],
          });
        const next = await mutate(
          {
            type: "create",
            fields: {
              kind: "todo",
              title: taskTitle,
              body: description,
              ...(section.planId ? { planId: section.planId } : {}),
            },
          },
          data.revision,
        );
        const before = new Set(data.entries.map((e) => e.id));
        task = next.entries.find((e) => e.kind === "todo" && !before.has(e.id)) ?? null;
        if (!task) throw new Error(t("Could not update task."));
        setSaved(task);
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
        close();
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
      const held = role
        ? await mutate(
            { type: "task", id: task.id, action: "reserve", roleId: role.id, messageId },
            data.revision,
          )
        : null;
      const request = role
        ? sanitizeLinkedPrompt(
            [role.skills.map((s) => `$${s}`).join(" "), role.instructions, prompt.text]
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
          message: { messageId, role: "user", text: request, attachments: [] },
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
      section.onClose();
    };
    await perform()
      .catch((cause: unknown) => {
        if (launched) setUncertain(true);
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
      })
      .finally(() => {
        lock.current = false;
        setPending(null);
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
              <h3 className="font-medium">{saved.title}</h3>
              {saved.body && (
                <p className="max-h-36 overflow-auto whitespace-pre-wrap text-sm">{saved.body}</p>
              )}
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
              <ComposerSurface.Host className="p-2 has-[:is(input,textarea):focus]:after:border-ring/70">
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
                <div className="flex items-center justify-end gap-2">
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
                      {provider &&
                        selectedModel &&
                        ` · ${provider.displayName} / ${selectedModel.name}`}
                    </span>
                    <ChevronDownIcon
                      aria-hidden
                      className={showSettings ? "rotate-180" : undefined}
                    />
                  </Button>
                </div>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          )}
          {(saved || showSettings) && (
            <>
              <label className={field}>
                {t("Execution mode")}
                <select
                  className={select}
                  value={mode}
                  disabled={busy}
                  onChange={(e) => setMode(e.target.value)}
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
              {role ? (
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
                    {t("Agent")}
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
          {provider && permission && (
            <p className="text-xs text-muted-foreground">
              {t("Permissions: {mode}", { mode: t(permission.label) })}
              {permission.disabledReason && ` · ${t(permission.disabledReason)}`}
            </p>
          )}
          {!online ? (
            <p>{t("Offline")}</p>
          ) : !canOperate ? (
            <p>{t("You cannot start work in this project.")}</p>
          ) : (
            !continuing &&
            !selection && (
              <p className="text-sm text-muted-foreground">
                {agents.length
                  ? t("Choose an agent and model first.")
                  : t(
                      "No agent provider is enabled on this server. Enable one in Settings → Providers.",
                    )}
              </p>
            )
          )}
          {error && (
            <p role="alert" className="text-sm wrap-anywhere text-destructive">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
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
                : saved
                  ? continuing
                    ? t("Continue task")
                    : t("Start task")
                  : t("Create and run")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
