import {
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type TaskTeamInput,
  type ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { useAgentOptions } from "../knowledge/AgentDirectory";
import { taskSelect } from "../knowledge/AgentOptions";
import {
  HandoffDetails,
  HandoffRepair,
  HandoffScope,
  StoreReference,
} from "../knowledge/HandoffControls";
import { createHandoffDraft } from "../knowledge/handoffDraft";
import { openDelivery } from "../knowledge/teamConversation";
import { manualTeam } from "../knowledge/taskTeamRecipes.logic";
import { buildTeamRun } from "../knowledge/teamDispatch";
import { TaskOwnership, ownershipIssue, type Responsibility } from "../knowledge/TaskOwnership";
import { useTeamWorkflowChoice } from "../knowledge/TeamWorkflowChoice";
import {
  linkTaskRun,
  refreshTaskSnapshot,
  useProjectKnowledge,
} from "../knowledge/useProjectKnowledge";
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
import { Textarea } from "../ui/textarea";
import type { WorkflowStudio } from "../workflows/useWorkflowStudio";
import { runtimeModeConfig } from "./runtimeModeConfig";
import type { TeamDraft } from "./TeamChat";
import { handoffTeam, teamBrief, teamMention, teamRequest } from "./teamChat.logic";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId: ThreadId;
  planning: boolean;
  draft: TeamDraft;
  pinned: string;
  call: WorkflowStudio["call"];
  onStarted: (target: string) => void;
  onClose: () => void;
};

const useRecipient = createHandoffDraft<{ choice: string }>();
const useChatDraft = createHandoffDraft<{
  prompt: string;
  context: string;
  keep: boolean;
  destination: string;
  responsibility: Responsibility;
  turns: number;
  requireAcceptance: boolean;
  storeReference: boolean;
  creating: boolean;
  createdId: string;
  requestId: string;
  temporaryId: string;
  busy: boolean;
  failure: string;
  unlinked: { id: string; title: string; runId: string } | null;
  attempt: { signature: string; key: string } | null;
}>();

export default function TeamDispatchDialog({
  environmentId,
  projectId,
  threadId,
  planning,
  draft,
  pinned,
  call,
  onStarted,
  onClose,
}: Props) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const canWorktree = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const { data, error, canWrite, saving, refresh, mutate } = useProjectKnowledge(
    environmentId,
    projectId,
  );
  const teams = [...(data?.teams ?? []), ...(data?.globalTeams ?? [])];
  const roles = [...(data?.taskRoles ?? []), ...(data?.globalTaskRoles ?? [])];
  const roster = useAgentOptions(environmentId, projectId, roles);
  const mention = teamMention(draft.prompt);
  const { handoff } = draft;
  const [source] = useState(() =>
    JSON.stringify([
      environmentId,
      projectId,
      threadId,
      draft.taskId,
      draft.target,
      draft.messageId,
      draft.prompt,
      draft.context,
      draft.blocked,
      mention || handoff || draft.target ? null : pinned,
    ]),
  );
  const recipient = useRecipient(source, () => ({
    choice: draft.target ?? (mention || handoff ? "" : pinned),
  }));
  const [choice, setChoice] = recipient.field("choice");
  const preferred = handoffTeam(teams, "team");
  const target =
    choice ||
    (handoff
      ? handoffTeam(teams, handoff.recipient)
      : mention?.kind !== "member" && preferred
        ? preferred
        : mention?.kind !== "team" && (mention || !teams.length) && roles.length === 1 && roles[0]
          ? `member:${roles[0].id}`
          : "");
  const form = useChatDraft(JSON.stringify([source, target]), () => ({
    prompt: mention?.body ?? draft.prompt,
    context: draft.context ?? "",
    keep: Boolean(pinned && !mention && !draft.target && !handoff),
    destination: handoff?.consult
      ? ""
      : (draft.taskId ?? (target.startsWith("member:") ? "" : "new")),
    responsibility: "",
    turns: 6,
    requireAcceptance: true,
    storeReference: true,
    creating: false,
    createdId: "",
    requestId: randomUUID(),
    temporaryId: randomUUID(),
    busy: false,
    failure: "",
    unlinked: null,
    attempt: null,
  }));
  const { requestId, temporaryId, storeReference } = form.value;
  const [prompt, setPrompt] = form.field("prompt");
  const [context, setContext] = form.field("context");
  const [keep, setKeep] = form.field("keep");
  const [destination, setDestination] = form.field("destination");
  const [responsibility, setResponsibility] = form.field("responsibility");
  const [turns, setTurns] = form.field("turns");
  const [requireAcceptance, setRequireAcceptance] = form.field("requireAcceptance");
  const [creating, setCreating] = form.field("creating");
  const [createdId, setCreatedId] = form.field("createdId");
  const [busy, setBusy] = form.field("busy");
  const [failure, setFailure] = form.field("failure");
  const [unlinked, setUnlinked] = form.field("unlinked");
  const lock = useRef(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = !planning && canWrite;
    return () => {
      active.current = false;
    };
  }, [planning, canWrite]);
  const profile = teams.find((item) => `team:${item.id}` === target);
  const member = roles.find((item) => `member:${item.id}` === target);
  const create = !!(profile || member) && destination === "new";
  const taskId = destination === "new" ? "" : destination;
  const tasks = data?.entries.filter(
    (entry) =>
      entry.kind === "todo" &&
      openDelivery(entry, data.entries) &&
      (!profile ||
        !entry.task?.ownerTeamId ||
        entry.task.ownerTeamId === profile.id ||
        entry.task.collaboratorTeamIds?.includes(profile.id)),
  );
  const task = tasks?.find((item) => item.id === taskId);
  const scopeMode = responsibility || (member?.specialty === "orchestrator" ? "" : "once");
  const follow = !!member && !!destination && scopeMode === "follow";
  const ownerIssue = member ? ownershipIssue(member, task ?? null, zh) : "";
  const attachmentIds = task?.task?.attachments?.map((file) => file.id) ?? [];
  const taskContext =
    follow && task
      ? teamBrief([task.body, task.task?.rejectReason].filter(Boolean).join("\n\n"), "", "")
      : "";
  const brief = teamBrief(prompt, context, t("Selected history (reference only)"));
  const taskBody = storeReference ? brief : teamBrief(prompt, "", "");
  const base = {
    projectId,
    taskId: task?.id ?? temporaryId,
    title: task?.title ?? brief.trim().split("\n", 1)[0]!.slice(0, 240).trim(),
    brief,
    ...(attachmentIds.length ? { attachmentIds } : {}),
  };
  let team: TaskTeamInput | null = null;
  let issue = "";
  if (profile) {
    try {
      team = buildTeamRun({ ...base, profile, roles, resolve: roster.resolveForDispatch });
    } catch (cause) {
      issue = cause instanceof Error ? cause.message : t("Unavailable");
    }
  } else if (member) {
    const single = manualTeam(roster, {
      members: new Map([[member.id, ""]]),
      mode: "sequence",
      leadId: "",
    });
    if (single.ready)
      team = {
        ...base,
        ...single.members,
        ...(follow
          ? {
              followThrough: { maxTurns: turns },
              brief: [taskContext, brief].filter(Boolean).join("\n\n"),
            }
          : {}),
      };
    else issue = roster.issueFor(member) ?? t("Unavailable");
  }
  const participants = team ? [...(team.lead ? [team.lead] : []), ...team.participants] : [];
  const workflowChoice = useTeamWorkflowChoice(
    (create || taskId) &&
      profile &&
      team?.lead?.runtimeMode === "full-access" &&
      team.maxCostUsd === undefined &&
      !planning
      ? {
          environmentId,
          projectId,
          teamId: profile.id,
          title: team.title,
          brief: team.brief,
          target: team.taskId,
        }
      : null,
    busy,
  );
  const problem =
    draft.blocked ||
    (follow && ownerIssue) ||
    (!!member &&
      !!destination &&
      !scopeMode &&
      (zh ? "请选择负责范围。" : "Choose responsibility.")) ||
    (planning && (zh ? "请先退出计划模式。" : "Leave plan mode before dispatching.")) ||
    (!canWorktree &&
      participants.some((person) => person.worktree) &&
      (zh
        ? "创建工作树需要版本控制写入权限。"
        : "Worktrees require source control write access.")) ||
    (!creating && error) ||
    (data && !canWrite && t("Project knowledge is read-only")) ||
    (data &&
      !target &&
      (teams.length || roles.length) &&
      (handoff
        ? zh
          ? `无法唯一匹配「${handoff.recipient}」，请手动选择接收方。`
          : `No unique match for “${handoff.recipient}”. Choose a recipient.`
        : zh
          ? "请选择接收方。"
          : "Choose a recipient.")) ||
    (handoff?.reference &&
      !draft.context &&
      prompt === draft.prompt &&
      (zh
        ? "没有可引用的上一条完整回复，请先补充任务内容。"
        : "No completed reply to share. Add the task details first.")) ||
    (data && taskId && !task && t("Task unavailable")) ||
    (data &&
      !teams.length &&
      !roles.length &&
      (zh ? "请先在「团队」中添加团队或岗位。" : "Add a team or role in Teams first.")) ||
    (data && target && !profile && !member && t("Unavailable")) ||
    issue ||
    ((team?.brief.length ?? brief.length) > 128000 &&
      t("Shorten the content to 128,000 characters or fewer."));
  const disabled =
    busy ||
    saving ||
    workflowChoice.incomplete ||
    !canWrite ||
    !data ||
    !team ||
    !prompt.trim() ||
    !brief ||
    !!problem;
  const submit = async () => {
    if (lock.current || !data || !canWrite || (!unlinked && disabled)) return;
    lock.current = true;
    setChoice(target);
    setBusy(true);
    setFailure("");
    const perform = async () => {
      let link = unlinked;
      if (!link && team) {
        let snapshot = data;
        if (create && (profile || member)) {
          setCreating(true);
          if (creating) snapshot = await refreshTaskSnapshot(environmentId, projectId);
          if (!active.current) return setBusy(false);
          if (!createdId && !snapshot.entries.some((e) => e.task?.requestId === requestId)) {
            snapshot = await mutate(
              {
                type: "create",
                requestId,
                requireAcceptance,
                ...(profile ? { ownerTeamId: profile.id } : member ? { ownerId: member.id } : {}),
                fields: {
                  kind: "todo",
                  title: team.title,
                  body: taskBody,
                  threadId,
                  ...(storeReference && draft.messageId && context.trim()
                    ? { source: { threadId, messageId: draft.messageId } }
                    : {}),
                },
              },
              snapshot.revision,
            );
          }
          if (!active.current) return setBusy(false);
        }
        const delivery = create
          ? snapshot.entries.find((e) => e.kind === "todo" && e.task?.requestId === requestId)
          : task;
        if (create) {
          if (!delivery) throw new Error(t("Could not update task."));
          setCreatedId(delivery.id);
          if (delivery.task?.runs?.some((run) => run.dispatchKey === requestId)) {
            form.clear();
            recipient.clear();
            onStarted(keep ? target : "");
            onClose();
            return;
          }
          if (
            !openDelivery(delivery, snapshot.entries) ||
            delivery.task?.runs?.length ||
            delivery.task?.ownerTeamId !== profile?.id ||
            delivery.task?.ownerId !== member?.id ||
            delivery.body !== taskBody ||
            delivery.title !== team.title ||
            delivery.threadId !== threadId
          )
            throw new Error(t("Task changed. Reopen it before running."));
        }
        const input = delivery ? { ...team, taskId: delivery.id, title: delivery.title } : team;
        const signature = JSON.stringify([input, workflowChoice.order]);
        const attempt =
          form.value.attempt?.signature === signature
            ? form.value.attempt
            : { signature, key: create ? requestId : randomUUID() };
        form.update({ attempt });
        const request = teamRequest(input, snapshot.revision, attempt.key, threadId, !!delivery);
        const { runId } = await call(
          request.action === "taskTeam" && workflowChoice.order
            ? { ...request, workflowStart: workflowChoice.order }
            : request,
        );
        if (!runId) throw new Error(t("The server did not return a new run."));
        if (active.current) onStarted(keep ? target : "");
        if (delivery) {
          link = { id: delivery.id, title: delivery.title, runId };
          setUnlinked(link);
          const latest = await refreshTaskSnapshot(environmentId, projectId);
          if (
            latest.entries
              .find((e) => e.id === delivery.id)
              ?.task?.runs?.some((r) => r.id === runId)
          )
            link = null;
        }
      }
      if (link) await linkTaskRun(environmentId, projectId, link.id, link.runId, link.title);
      form.clear();
      recipient.clear();
      onClose();
    };
    await perform()
      .catch((cause: unknown) => {
        setBusy(false);
        setFailure(cause instanceof Error ? cause.message : t("Could not start the workflow."));
      })
      .finally(() => {
        lock.current = false;
      });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup width="xl" clipped showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{zh ? "交给团队或成员" : "Send to a team or member"}</DialogTitle>
          <DialogDescription>
            {zh
              ? "只发送下方文字，不附带整段对话或聊天附件。运行可能产生费用。"
              : "Only the text below is shared, not the full chat or chat attachments. Runs may incur costs."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset
            disabled={busy || !!unlinked || creating}
            className="grid min-w-0 gap-3 text-sm"
          >
            <label className="grid min-w-0 gap-1.5 font-medium">
              {zh ? "接收方" : "Send to"}
              <select
                className={taskSelect}
                value={target}
                onChange={(e) => setChoice(e.target.value)}
              >
                {!profile && !member && (
                  <option value={target} disabled>
                    {handoff && !target ? (zh ? "请选择团队" : "Choose a team") : t("Unavailable")}
                  </option>
                )}
                <optgroup label={zh ? "团队" : "Teams"}>
                  {teams.map((item) => (
                    <option key={item.id} value={`team:${item.id}`}>
                      @team · {item.name} ·{" "}
                      {data?.teams?.includes(item) ? t("Project") : t("Global")}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={zh ? "成员" : "Members"}>
                  {roles.map((item) => (
                    <option key={item.id} value={`member:${item.id}`}>
                      @member · {item.name} ·{" "}
                      {data?.taskRoles?.includes(item) ? t("Project") : t("Global")}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <HandoffScope
              environmentId={environmentId}
              projectId={projectId}
              consult={!create && !taskId}
              attachments={task?.task?.attachments ?? []}
            />
            {profile || member || tasks?.length || taskId ? (
              <label className="grid min-w-0 gap-1.5">
                {zh ? "关联任务" : "Link task"}
                <select
                  className={taskSelect}
                  value={destination}
                  onChange={(e) => {
                    setDestination(e.target.value);
                    setResponsibility("");
                    setTurns(6);
                  }}
                >
                  {(profile || member) && (
                    <option value="new">
                      {zh ? "交付 · 创建新任务" : "Delivery · Create a task"}
                    </option>
                  )}
                  <option value="">{zh ? "咨询 · 不创建任务" : "Consult · No task"}</option>
                  {taskId && !task && (
                    <option value={taskId} disabled>
                      {t("Task unavailable")}
                    </option>
                  )}
                  {tasks?.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                {attachmentIds.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {zh
                      ? `同时发送任务附件：${attachmentIds.length} 个`
                      : `Includes ${attachmentIds.length} task attachments`}
                  </span>
                )}
              </label>
            ) : null}
            {member && destination && (
              <TaskOwnership
                value={scopeMode}
                onChange={setResponsibility}
                turns={turns}
                onTurns={setTurns}
                disabled={busy}
                issue={ownerIssue}
              />
            )}
            {taskContext && (
              <div className="grid min-w-0 gap-1">
                <span>{zh ? "同时发送的任务内容" : "Included task details"}</span>
                <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                  {taskContext}
                </p>
              </div>
            )}
            {create && (
              <label className="flex min-h-8 items-center gap-2">
                <input
                  type="checkbox"
                  checked={requireAcceptance}
                  onChange={(e) => setRequireAcceptance(e.target.checked)}
                />
                {zh ? "提交后由我验收" : "Require my acceptance"}
              </label>
            )}
            {!create && !taskId && team && (
              <p className="text-xs text-muted-foreground">
                {zh
                  ? "只读咨询：仅提供建议，不实施、不创建任务。"
                  : "Read-only consultation: advice only, without implementation or a task."}
              </p>
            )}
            {team && (
              <div className="grid gap-1 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground wrap-anywhere">
                {profile && (
                  <p className="font-medium text-foreground">
                    {profile.description && `${profile.description} · `}
                    {profile.strategy === "adaptive"
                      ? zh
                        ? "智能调度"
                        : "Adaptive"
                      : profile.strategy === "parallel"
                        ? t("Run in parallel")
                        : t("Hand off in order")}{" "}
                    · {zh ? "调用上限" : "Max calls"} {profile.maxSteps}
                    {profile.maxCostUsd !== undefined && ` · $${profile.maxCostUsd}`}
                  </p>
                )}
                <HandoffDetails count={participants.length}>
                  {participants.map((person) => (
                    <p key={person.id}>
                      <strong className="text-foreground">@{person.name}</strong> ·{" "}
                      {roster.providerLabel(person.model.instanceId)} / {person.model.model} ·{" "}
                      {t(
                        runtimeModeConfig[
                          create || taskId ? person.runtimeMode : "approval-required"
                        ].label,
                      )}{" "}
                      · {person.worktree ? t("New worktree") : t("Current checkout")}
                    </p>
                  ))}
                </HandoffDetails>
                {participants.length > 0 && (
                  <p className="mt-1 border-t pt-2 text-foreground">
                    {profile?.leadId && (create || taskId)
                      ? t(
                          "Team leads review risky proposals within the call budget. Members keep their permissions.",
                        )
                      : t(
                          "Routine work stays within each member’s permissions. Actions requiring extra approval are skipped.",
                        )}
                  </p>
                )}
              </div>
            )}
            <label className="grid gap-1.5 font-medium">
              {t("Task message")}
              <Textarea
                autoFocus
                rows={4}
                scrollable
                dir="auto"
                value={prompt}
                onChange={(e) => {
                  if (!choice) setChoice(target);
                  setPrompt(e.target.value);
                }}
              />
            </label>
            {draft.context && (
              <label className="grid gap-1.5 font-medium">
                {t("Selected history (reference only)")}
                <Textarea
                  aria-label={t("Selected history (reference only)")}
                  rows={4}
                  scrollable
                  dir="auto"
                  value={context}
                  onChange={(e) => {
                    if (!choice) setChoice(target);
                    setContext(e.target.value);
                  }}
                />
                {handoff && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {zh
                      ? "仅引用上一条回复，可编辑或清空。"
                      : "Last reply only. Edit or clear it before sending."}
                  </span>
                )}
              </label>
            )}
            {create && context.trim() && (
              <StoreReference
                checked={storeReference}
                onChange={(value) => form.update({ storeReference: value })}
              />
            )}
            {workflowChoice.control}
            <label className="flex min-h-11 items-center gap-2 sm:min-h-7">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              {zh
                ? "在此对话中保持选择，每次发送前确认"
                : "Keep this choice in this chat and confirm each send"}
            </label>
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {(failure || problem || workflowChoice.incomplete) && (
              <p role="alert" className="w-full text-sm text-destructive-foreground wrap-anywhere">
                {unlinked &&
                  (zh ? "运行已启动，关联任务失败。" : "Run started, but linking failed. ")}
                {!unlinked &&
                  createdId &&
                  (zh ? "任务已保存，可重试启动。" : "Task saved. Retry the launch. ")}
                {failure ||
                  problem ||
                  (zh ? "请确认或移除工作流。" : "Confirm or remove the workflow.")}
                {!failure && issue && (
                  <HandoffRepair environmentId={environmentId} workflowsOff={false} />
                )}
                {createdId && (
                  <Link
                    className="ms-2 underline"
                    to="/tasks"
                    search={{
                      env: environmentId,
                      project: projectId,
                      task: createdId,
                      space: profile?.id,
                    }}
                  >
                    {zh ? "查看任务" : "Open task"}
                  </Link>
                )}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm-touch"
              onClick={onClose}
              disabled={busy}
            >
              {unlinked || creating ? t("Close") : t("Cancel")}
            </Button>
            {(error || failure) && !unlinked && (
              <Button
                type="button"
                variant="outline"
                size="sm-touch"
                onClick={refresh}
                disabled={busy}
              >
                {zh ? "刷新" : "Refresh"}
              </Button>
            )}
            <Button
              type="button"
              size="sm-touch"
              disabled={unlinked ? busy || !canWrite : disabled}
              onClick={() => void submit()}
            >
              {busy
                ? t("Loading...")
                : unlinked
                  ? t("Retry linking only")
                  : createdId
                    ? zh
                      ? "重试启动"
                      : "Retry launch"
                    : follow
                      ? zh
                        ? "开始持续执行"
                        : "Start follow-through"
                      : create
                        ? zh
                          ? "创建并派发"
                          : "Create and dispatch"
                        : profile && !taskId
                          ? zh
                            ? "发起咨询"
                            : "Consult"
                          : zh
                            ? "确认派发"
                            : "Dispatch"}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
