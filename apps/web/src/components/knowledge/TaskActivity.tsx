import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadCanSteer } from "@t3tools/client-runtime/state/thread-workflows";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  isProviderNativeSubagentThread,
  type KnowledgeEntry,
  getProviderAttachmentLimitError,
  type TaskAttachment,
  type TaskExecution,
  type ThreadId,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { createModelSelection } from "@t3tools/shared/model";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { useTranslation } from "~/i18n";
import { cn, newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { requestConfirmDialog } from "~/confirmDialog";
import { TaskAttachmentList } from "./TaskAttachmentControls";
import { useTaskFiles, useTaskFileLoader } from "./useTaskFiles";
import { releaseTaskUploads, taskExecutionFiles } from "./taskFileTransfer";
import { useThreadShell, useThreadProjection } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { TaskRoles, useTaskRoster } from "./TaskRoles";
import { useTaskBill } from "./TaskUsage";
import { taskUsageBudgetState } from "./taskUsage.logic";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { linkKnowledgeExecution, refreshTaskSnapshot } from "./useProjectKnowledge";
import { TaskCollaboration } from "./TaskCollaboration";
import { SaveTaskResult } from "./SaveTaskResult";
import { useTaskText } from "./taskViewState";
import { TaskTeamRuns } from "./TaskTeamRuns";
import { ownedDelivery, ownershipIssue, TaskOwnership, type Responsibility } from "./TaskOwnership";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import type { TaskActivityStatus } from "./useTaskActivity";

type Props = {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  open: (id: ThreadId, messageId?: string) => void;
};
const select =
  "h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";
const statuses = {
  preparing: "Preparing",
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  waiting: "Waiting",
  failed: "Failed",
  completed: "Completed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  rolled_back: "Interrupted",
} as const;

export function useTaskReply(
  { environmentId, projectId }: Pick<KnowledgeSectionProps, "environmentId" | "projectId">,
  turn: TaskExecution | undefined,
) {
  const ref = turn ? scopeThreadRef(environmentId, turn.threadId) : null;
  const shell = useThreadShell(ref);
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const available = allowed && shell?.projectId === projectId && !shell.deletedAt;
  const detail = useThreadProjection(available ? ref : null)?.projection;
  const run =
    turn && detail?.thread.projectId === projectId
      ? detail.runs.findLast((r) => r.userMessageId === turn.messageId)
      : null;
  const item =
    run && turn
      ? detail?.visibleTurnItems.findLast(
          (row) =>
            row.sourceThreadId === turn.threadId &&
            row.item.runId === run.id &&
            row.item.type === "assistant_message" &&
            row.item.text.trim(),
        )?.item
      : null;
  const answer =
    item?.type === "assistant_message"
      ? item
      : run
        ? detail?.messages.findLast(
            (m) => m.runId === run.id && m.role === "assistant" && m.text.trim(),
          )
        : null;
  return { answer, run, shell: available ? shell : null };
}

function Turn({
  section,
  todo,
  turn,
  open,
  reply,
  attach,
  attached,
  files,
}: Props & {
  turn: TaskExecution;
  reply: () => void;
  attach: (text: string) => void;
  attached: boolean;
  files: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { answer, run, shell } = useTaskReply(section, turn);
  return (
    <article className="grid min-w-0 gap-1 py-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <strong className="min-w-0 truncate font-medium">
          {turn.request?.agent ?? shell?.title ?? t("This thread is unavailable.")}
        </strong>
        <span className="text-xs text-muted-foreground">
          {run ? t(statuses[run.status]) : t("Unknown")}
        </span>
        {turn.at && (
          <time className="text-xs text-muted-foreground" dateTime={turn.at}>
            {new Date(turn.at).toLocaleString()}
          </time>
        )}
      </div>
      {turn.request && (
        <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {turn.request.text}
        </p>
      )}
      {files}
      {answer && (
        <p className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{answer.text}</p>
      )}
      {shell && (
        <div className="flex flex-wrap gap-3">
          <Button
            size="sm-touch"
            variant="ghost"
            onClick={() => open(turn.threadId, turn.messageId)}
          >
            {t("Open thread")}
          </Button>
          {section.canWrite && !shell.archivedAt && (
            <Button size="sm-touch" variant="outline" onClick={reply}>
              {t("Reply")}
            </Button>
          )}
          {answer && !answer.streaming && (
            <SaveTaskResult
              section={section}
              task={todo}
              text={answer.text}
              source={{
                threadId: turn.threadId,
                messageId: "messageId" in answer ? answer.messageId : answer.id,
              }}
            />
          )}
          {answer && !answer.streaming && section.canWrite && (
            <label className="flex min-h-10 items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={attached}
                onChange={() => attach(answer.text.slice(0, 8000))}
              />
              {t("Include in handoff")}
            </label>
          )}
        </div>
      )}
    </article>
  );
}

export function TaskActivity({
  section,
  todo,
  open,
  details,
  executions,
  activity,
  openRun,
  reworkRef,
}: Props & {
  details: ReadonlyMap<string, WorkflowRunDetail>;
  executions: readonly TaskExecution[];
  activity: ReadonlyMap<string, TaskActivityStatus>;
  openRun: (id: string) => void;
  reworkRef: Ref<(reason: string) => void>;
}) {
  const { environmentId, projectId, canWrite, data, mutate } = section;
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const roster = useTaskRoster(section);
  const { project, agents, preferred, roles } = roster;
  const { breakdown } = useTaskBill({
    environmentId,
    projectId,
    executions,
  });
  const [handoff, setHandoff] = useState(new Map<string, string>());
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWorktree = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const studio = useWorkflowStudio(environmentId);
  const workflows = useWorkflowEnvironmentIds().includes(environmentId);
  const [responsibility, setResponsibility] = useState<Responsibility>("once");
  const [turns, setTurns] = useState(6);
  const attempt = useRef<{ key: string; signature: string } | null>(null);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [text, setText] = useTaskText(
    JSON.stringify(["message", environmentId, projectId, todo.id]),
  );
  const [target, setTarget] = useState("");
  const [model, setModel] = useState("");
  const [reply, setReply] = useState<ThreadId | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<
    | { readonly kind: "recorded" }
    | {
        readonly kind: "sent";
        readonly label: string;
        readonly threadId: ThreadId;
        readonly messageId: string;
        readonly linked: boolean;
      }
    | { readonly kind: "workflow"; readonly runId: string }
    | null
  >(null);
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const files = useTaskFiles(section, busy || section.saving || !canWrite);
  const load = useTaskFileLoader(section, todo.id);
  const message = text.trim() || files.items[0]?.name || "";
  const remove = async (file: TaskAttachment) => {
    if (
      !canWrite ||
      busy ||
      section.saving ||
      !(await requestConfirmDialog(t("Remove {name}?", { name: file.name })))
    )
      return;
    setBusy(true);
    setError("");
    try {
      await mutate(
        { type: "task", action: "removeAttachment", id: todo.id, attachmentId: file.id },
        data.revision,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not update task."));
    }
    setBusy(false);
  };
  const activityFiles = (items?: readonly TaskAttachment[]) =>
    items?.length ? (
      <TaskAttachmentList
        items={items}
        load={load}
        disabled={busy || section.saving}
        remove={
          canWrite
            ? (item) => {
                if (!(item instanceof File)) void remove(item);
              }
            : undefined
        }
      />
    ) : null;
  const lock = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const thread = useThreadShell(reply && canRead ? scopeThreadRef(environmentId, reply) : null);
  const agent = agents.find((a) => a.instanceId === target);
  const role = roles.find((r) => `role:${r.id}` === target);
  const follow = !!role && responsibility === "follow";
  const consult = !!role && responsibility === "consult";
  const issue = !role
    ? ""
    : ownershipIssue(role, todo, zh) ||
      (!workflows
        ? t("Workflows are off")
        : !studio.allowed
          ? t("You do not have permission to run workflows on this server.")
          : files.items.length
            ? zh
              ? "请先将新附件保存到任务，再交给负责人。"
              : "Save new attachments to the task before dispatching."
            : "");
  const models = agent ? roster.modelsFor(agent.instanceId) : [];
  const budget = todo.task?.budget?.softTokenLimit ?? role?.budget ?? null;
  const used = breakdown.total.tokens;
  const slug =
    model ||
    models.find(
      (m) => preferred && preferred.instanceId === agent?.instanceId && m.slug === preferred.model,
    )?.slug ||
    models.find((m) => m.isDefault)?.slug ||
    models[0]?.slug;
  const selection = role
    ? roster.resolve(role)
    : reply
      ? thread?.modelSelection
      : agent && slug && models.some((m) => m.slug === slug)
        ? createModelSelection(agent.instanceId, slug)
        : null;
  const label = reply ? thread?.title : (role?.name ?? agent?.displayName);
  const note = !target && !reply;
  const queued = Boolean(reply && thread?.runtime?.activeRunId);
  const live = useThreadProjection(queued && reply ? scopeThreadRef(environmentId, reply) : null);
  const steer = live && threadCanSteer(live.projection, false);
  const [delivery, setDelivery] = useState<"queue" | "steer" | "restart">("queue");
  const unavailable =
    reply &&
    (!thread ||
      thread.projectId !== projectId ||
      thread.archivedAt ||
      thread.deletedAt ||
      isProviderNativeSubagentThread(thread.source) ||
      thread.hasPendingUserInput ||
      thread.hasPendingApprovals);
  const blocked =
    todo.done ||
    todo.task?.archivedAt ||
    todo.task?.submittedAt ||
    knowledgeTodoBlocked(todo, data.entries);
  const disabled =
    busy ||
    section.saving ||
    !canWrite ||
    !online ||
    !message ||
    Boolean(role && (!responsibility || (role.worktree && !canWorktree))) ||
    Boolean(follow && issue) ||
    (!note &&
      (!project ||
        project.archivedAt ||
        !canOperate ||
        !selection ||
        unavailable ||
        blocked ||
        uncertain ||
        (queued && delivery === "steer" && !steer)));
  const context = canRead ? [...handoff.values()].join("\n\n") : "";
  const brief = sanitizeLinkedPrompt(
    [
      role ? taskSkillPrompt(role.skills) : null,
      role?.instructions,
      consult
        ? zh
          ? "只读咨询：只给建议，不实施或转派。"
          : "Read-only consultation: advice only. Do not implement or delegate."
        : t("Handle only this request. Do not close or reassign the task."),
      message,
      `${t("Task details")}: ${todo.title}`,
      todo.body,
      todo.task?.rejectReason ? `${t("Returned for changes")}: ${todo.task.rejectReason}` : null,
      context ? `${t("Selected history (reference only)")}\n${context}` : null,
    ]
      .filter(Boolean)
      .join("\n\n"),
  ).text;
  const deliveryTeam =
    follow && role && selection
      ? ownedDelivery({
          projectId,
          task: todo,
          role,
          roster,
          message,
          context,
          maxTurns: turns,
        })
      : null;
  const signature = JSON.stringify([
    responsibility,
    deliveryTeam,
    target,
    selection,
    reply,
    thread?.runtime?.activeRunId,
    thread?.runtimeMode,
    delivery,
    brief,
    files.items.map((file) => file.name),
    data.revision,
  ]);
  const choose = (id: string, threadId: ThreadId | null = null) => {
    const selectedRole = roles.find((r) => `role:${r.id}` === id);
    setResponsibility(selectedRole?.specialty === "orchestrator" ? "" : "once");
    setTurns(6);
    setTarget(id);
    setReply(threadId);
    setModel("");
    setPreview("");
    setError("");
    setDelivery("queue");
  };
  useImperativeHandle(reworkRef, () => (reason: string) => {
    setReceipt(null);
    setText((draft) => (draft.trim() ? draft : reason));
    choose("");
    requestAnimationFrame(() => editor.current?.focus());
  });

  async function deliver(attachments: readonly TaskAttachment[]) {
    const extra = attachments.length ? { attachments } : {};
    if (note) {
      await mutate(
        { type: "task", id: todo.id, action: "note", text: message, ...extra },
        data.revision,
      );
      setReceipt({ kind: "recorded" });
    } else if (deliveryTeam) {
      const keySource = JSON.stringify(deliveryTeam);
      if (attempt.current?.signature !== keySource)
        attempt.current = { signature: keySource, key: randomUUID() };
      const { runId } = await studio.call({
        action: "taskTeam",
        team: deliveryTeam,
        key: attempt.current.key,
        revision: data.revision,
      });
      if (!runId) throw new Error(t("The server did not return a new run."));
      setReceipt({ kind: "workflow", runId });
      await refreshTaskSnapshot(environmentId, projectId);
      attempt.current = null;
    } else if (selection && label) {
      const threadId = reply ?? newThreadId(),
        messageId = newMessageId(),
        createdAt = new Date().toISOString();
      const runtimeMode = consult
        ? "approval-required"
        : (thread?.runtimeMode ?? role?.runtimeMode ?? "approval-required");
      const interactionMode = consult ? "plan" : (thread?.interactionMode ?? "default");
      const title = `${label} · ${todo.title}`.slice(0, 80);
      const issue = getProviderAttachmentLimitError([
        ...(todo.task?.attachments ?? []),
        ...attachments,
      ]);
      if (issue) throw new Error(issue);
      const originals = await taskExecutionFiles(section, todo);
      const held = role
        ? await mutate(
            { type: "task", id: todo.id, action: "reserve", roleId: role.id, messageId },
            data.revision,
          )
        : null;
      const result = await start({
        environmentId,
        input: {
          threadId,
          createdAt,
          modelSelection: selection,
          runtimeMode,
          interactionMode,
          dispatchMode: queued ? delivery : "start",
          resendAfterSocketLoss: false,
          message: {
            messageId,
            role: "user",
            text: brief,
            attachments: [...originals, ...attachments],
          },
          ...(!reply
            ? {
                bootstrap: {
                  createThread: {
                    projectId,
                    title,
                    modelSelection: selection,
                    runtimeMode,
                    interactionMode,
                    branch: null,
                    worktreePath: null,
                    createdAt,
                  },
                  ...(role?.worktree && project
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
      if (!isAtomCommandOutcomeUnknown(result)) releaseTaskUploads(environmentId, originals);
      if (result._tag === "Failure") {
        if (isAtomCommandOutcomeUnknown(result)) {
          setUncertain(true);
          setError(t("Check the thread before trying again."));
        } else {
          setError(atomCommandFailureMessage(result));
          if (held)
            await mutate(
              { type: "task", id: todo.id, action: "release", messageId },
              held.revision,
            );
        }
        return;
      }
      setReceipt({ kind: "sent", label, threadId, messageId, linked: false });
      try {
        await linkKnowledgeExecution(
          { environmentId, projectId, threadId, entries: [], taskId: todo.id },
          messageId,
          {
            agent: label.slice(0, 512),
            text: message,
            ...extra,
            ...(role ? { roleId: role.id } : {}),
          },
        );
        setReceipt({ kind: "sent", label, threadId, messageId, linked: true });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
        return;
      }
    } else return;
    files.clear();
    setText("");
    setHandoff(new Map());
    choose("");
  }
  async function post() {
    if (disabled || lock.current) return;
    if (!note && preview !== signature) {
      setPreview(signature);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    setReceipt(null);
    await files
      .withUploads(deliver)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
      })
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  }
  const items = [
    ...(todo.task?.notes ?? []).map((n) => ({
      at: n.at,
      note: n.text,
      attachments: n.attachments,
    })),
    ...(todo.task?.executions ?? []).map((turn) => ({ at: turn.at ?? "", turn })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const send = (
    <Button size="sm-touch" disabled={Boolean(disabled)} onClick={() => void post()}>
      {note ? t("Post note") : preview === signature ? t("Send request") : t("Preview")}
    </Button>
  );
  return (
    <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-3">
      <TaskRoles
        roster={roster}
        section={section}
        todo={todo}
        request={(r, prompt) => {
          choose(`role:${r.id}`);
          if (prompt) setText((current) => (current.trim() ? `${current}\n${prompt}` : prompt));
          editor.current?.focus();
        }}
      />
      {canWrite && (
        <div
          {...files.dropProps}
          className={cn(
            "grid min-w-0 gap-2 rounded-xl border p-3",
            files.dragging && "ring-2 ring-primary",
          )}
        >
          <div className="grid gap-1">
            <strong className="text-sm font-medium">
              {note
                ? t("Supplement requirement")
                : `${t("Feedback")} · @${label ?? (zh ? "负责人" : "owner")}`}
            </strong>
            <p className="text-xs text-muted-foreground">
              {note
                ? t("Saved here only. No agent is notified.")
                : t("Preview first. Sending does not confirm receipt or delivery.")}
            </p>
          </div>
          <Textarea
            ref={editor}
            aria-label={t("Task message")}
            placeholder={t("Leave a note or pick @Agent for a request")}
            value={text}
            maxLength={4000}
            rows={3}
            disabled={busy}
            onChange={(e) => {
              setText(e.target.value);
              setPreview("");
              if (receipt?.kind === "recorded") setReceipt(null);
            }}
          />
          {files.list}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {files.picker}
            <select
              aria-label={t("Agent")}
              className={select}
              disabled={busy}
              value={reply ? "reply" : target}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">{t("Note only")}</option>
              {reply && (
                <option value="reply">
                  {t("Reply")} · {label}
                </option>
              )}
              {data.taskRoles?.length ? (
                <optgroup label={t("Project agents")}>
                  {data.taskRoles.map((r) => (
                    <option key={r.id} value={`role:${r.id}`}>
                      @{r.name} · {t("Project")}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {data.globalTaskRoles?.length ? (
                <optgroup label={t("Global agents")}>
                  {data.globalTaskRoles.map((r) => (
                    <option key={r.id} value={`role:${r.id}`}>
                      @{r.name} · {t("Global")}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {agents.length > 0 && (
                <optgroup label={t("One-off providers")}>
                  {agents.map((a) => (
                    <option key={a.instanceId} value={a.instanceId}>
                      @{a.displayName}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {agent && (
              <select
                aria-label={t("Model")}
                className={select}
                value={slug ?? ""}
                disabled={busy}
                onChange={(e) => setModel(e.target.value)}
              >
                {!models.length && <option>{t("No models available")}</option>}
                {models.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            {queued && (
              <select
                className={select}
                value={delivery}
                disabled={busy}
                aria-label={t("Execution mode")}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === "queue" || next === "steer" || next === "restart") setDelivery(next);
                }}
              >
                <option value="queue">{t("Run after this turn")}</option>
                {steer && <option value="steer">{t("Add to current turn")}</option>}
                <option value="restart">{t("Stop and restart")}</option>
              </select>
            )}
            {!role && <div className="ms-auto">{send}</div>}
          </div>
          {files.items.length > 0 && !note && (
            <p className="text-xs text-muted-foreground">
              {t("Files in this message are only sent with this request.")}
            </p>
          )}
          {role ? (
            <p className="text-xs text-muted-foreground">
              {roster.issueFor(role) ?? roster.modelLabel(role)}
            </p>
          ) : (
            !note &&
            !agents.length && (
              <p className="text-xs text-muted-foreground">{t("No providers available")}</p>
            )
          )}
          {role && (
            <TaskOwnership
              consult
              value={responsibility}
              onChange={(next) => {
                setResponsibility(next);
                setPreview("");
              }}
              turns={turns}
              onTurns={(n) => {
                setTurns(n);
                setPreview("");
              }}
              issue={issue}
              disabled={busy}
            />
          )}
          {!note && !follow && !consult && responsibility && (
            <p className="text-xs text-muted-foreground">
              {unavailable
                ? t("Continue in the original conversation.")
                : blocked
                  ? t("Only unfinished tasks with completed dependencies can be started.")
                  : !canOperate
                    ? t("You cannot start work in this project.")
                    : t("One request only. The primary conversation stays unchanged.")}
            </p>
          )}
          {!note && preview === signature && (
            <div className="space-y-2 border-t pt-2">
              <p className="wrap-anywhere">
                @{label} · {selection?.model} ·{" "}
                {queued
                  ? delivery === "queue"
                    ? t("Run after this turn")
                    : delivery === "steer"
                      ? t("Add to current turn")
                      : t("Stop and restart")
                  : reply
                    ? t("Reply")
                    : follow
                      ? zh
                        ? "持续负责"
                        : "Follow through"
                      : t("New thread")}{" "}
                ·{" "}
                {t(
                  runtimeModeConfig[
                    consult
                      ? "approval-required"
                      : (thread?.runtimeMode ?? role?.runtimeMode ?? "approval-required")
                  ].label,
                )}
                {role?.worktree ? ` · ${t("New worktree")}` : ""}
              </p>
              <p className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {deliveryTeam?.brief ?? brief}
              </p>
              <TaskAttachmentList items={todo.task?.attachments ?? []} load={load} />
            </div>
          )}
          {(role || (!note && preview === signature)) && (
            <div className="flex items-center justify-end gap-2">
              {preview === signature && (
                <Button
                  size="sm-touch"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setPreview("")}
                >
                  {t("Cancel")}
                </Button>
              )}
              {role && send}
            </div>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
      {receipt && (
        <div role="status" className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 text-sm">
          <p className="wrap-anywhere">
            {receipt.kind === "recorded"
              ? t("Recorded on this task. Nothing was sent.")
              : receipt.kind === "workflow"
                ? t("Workflow request sent. Check the run for its current state.")
                : receipt.linked
                  ? t("Request sent to {label}. Receipt is not confirmed.", {
                      label: receipt.label,
                    })
                  : t("Request sent to {label}. Task link is unconfirmed.", {
                      label: receipt.label,
                    })}
          </p>
          {receipt.kind === "sent" && (
            <div>
              <Button
                size="sm-touch"
                variant="ghost"
                onClick={() => open(receipt.threadId, receipt.messageId)}
              >
                {t("Open sent conversation")}
              </Button>
            </div>
          )}
          {receipt.kind === "workflow" && (
            <div>
              <Button size="sm-touch" variant="ghost" onClick={() => openRun(receipt.runId)}>
                {t("Open run")}
              </Button>
            </div>
          )}
        </div>
      )}
      <TaskTeamRuns
        section={section}
        todo={todo}
        details={details}
        openRun={openRun}
        open={open}
        activity={activity}
        usage={breakdown.total}
      />
      {context && (
        <Button size="sm-touch" variant="ghost" onClick={() => setHandoff(new Map())}>
          {t("Clear selected history")} ({handoff.size})
        </Button>
      )}
      {budget !== null && (
        <p className="text-xs text-muted-foreground">
          {used === null
            ? t("Budget: {budget} tokens. No usage recorded yet.", { budget })
            : t("Budget: {used} of {budget} tokens.", { used: String(used), budget })}
          {taskUsageBudgetState(budget, used).level === "over" && (
            <strong> {t("Over soft budget.")}</strong>
          )}
        </p>
      )}
      <TaskCollaboration
        section={section}
        todo={todo}
        roster={roster}
        message={text}
        hasMessageFiles={files.items.length > 0}
        history={context}
        details={details}
        onSent={(runId) => {
          setReceipt({ kind: "workflow", runId });
          setText("");
          setHandoff(new Map());
          choose("");
        }}
      />
      <div className="divide-y">
        {items.map((item) =>
          "turn" in item ? (
            <Turn
              key={JSON.stringify([item.turn.threadId, item.turn.messageId])}
              section={section}
              todo={todo}
              turn={item.turn}
              files={activityFiles(item.turn.request?.attachments)}
              attached={handoff.has(item.turn.messageId)}
              attach={(answer) =>
                setHandoff((current) => {
                  const next = new Map(current);
                  if (next.has(item.turn.messageId)) next.delete(item.turn.messageId);
                  else next.set(item.turn.messageId, answer);
                  return next;
                })
              }
              open={open}
              reply={() => {
                choose("", item.turn.threadId);
                editor.current?.focus();
              }}
            />
          ) : (
            <article key={`${item.at}:${item.note}`} className="grid min-w-0 gap-1 py-3">
              <p className="mb-1 text-xs text-muted-foreground">
                {t("Task note")} · {new Date(item.at).toLocaleString()}
              </p>
              <p className="whitespace-pre-wrap wrap-anywhere">{item.note}</p>
              {activityFiles(item.attachments)}
              <SaveTaskResult section={section} task={todo} text={item.note} />
            </article>
          ),
        )}
      </div>
    </div>
  );
}
