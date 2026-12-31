import type { EnvironmentId, ProjectId, TaskTeamInput, ThreadId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { useAgentOptions } from "../knowledge/AgentDirectory";
import { taskSelect } from "../knowledge/AgentOptions";
import { knowledgeTodoBlocked } from "../knowledge/knowledgeActions.logic";
import { manualTeam } from "../knowledge/taskTeamRecipes.logic";
import { buildTeamRun } from "../knowledge/teamDispatch";
import { linkTaskRun, useProjectKnowledge } from "../knowledge/useProjectKnowledge";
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
import { teamBrief, teamMention, teamRequest } from "./teamChat.logic";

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
  const { data, error, canWrite, saving, refresh } = useProjectKnowledge(environmentId, projectId);
  const teams = [...(data?.teams ?? []), ...(data?.globalTeams ?? [])];
  const roles = [...(data?.taskRoles ?? []), ...(data?.globalTaskRoles ?? [])];
  const roster = useAgentOptions(environmentId, projectId, roles);
  const mention = teamMention(draft.prompt);
  const [prompt, setPrompt] = useState(mention?.body ?? draft.prompt);
  const [context, setContext] = useState(draft.context ?? "");
  const [choice, setChoice] = useState(draft.target ?? (mention ? "" : pinned));
  const [keep, setKeep] = useState(Boolean(pinned && !mention && !draft.target));
  const [taskId, setTaskId] = useState(draft.taskId ?? "");
  const [temporaryId] = useState(() => randomUUID());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [unlinked, setUnlinked] = useState<{ id: string; title: string; runId: string } | null>(
    null,
  );
  const lock = useRef(false);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const preferred = teams.find((item) => item.isDefault) ?? teams[0];
  const target =
    choice ||
    (mention?.kind !== "member" && preferred
      ? `team:${preferred.id}`
      : mention?.kind !== "team" && roles[0]
        ? `member:${roles[0].id}`
        : "");
  const profile = teams.find((item) => `team:${item.id}` === target);
  const member = roles.find((item) => `member:${item.id}` === target);
  const tasks = data?.entries.filter(
    (entry) =>
      entry.kind === "todo" &&
      !entry.done &&
      !entry.task?.submittedAt &&
      !knowledgeTodoBlocked(entry, data.entries),
  );
  const task = tasks?.find((item) => item.id === taskId);
  const attachmentIds = task?.task?.attachments?.map((file) => file.id) ?? [];
  const brief = teamBrief(prompt, context, t("Selected history (reference only)"));
  const base = {
    projectId,
    taskId: task?.id ?? temporaryId,
    title: task?.title ?? brief.slice(0, 240).trim(),
    brief,
    ...(attachmentIds.length ? { attachmentIds } : {}),
  };
  let team: TaskTeamInput | null = null;
  let issue = "";
  if (profile) {
    try {
      team = buildTeamRun({ ...base, profile, roles, resolve: roster.resolve });
    } catch (cause) {
      issue = cause instanceof Error ? cause.message : t("Unavailable");
    }
  } else if (member) {
    const single = manualTeam(roster, {
      members: new Map([[member.id, ""]]),
      mode: "sequence",
      leadId: "",
    });
    if (single.ready) team = { ...base, ...single.members };
    else issue = roster.issueFor(member) ?? t("Unavailable");
  }
  const problem =
    draft.blocked ||
    (planning && (zh ? "请先退出计划模式。" : "Leave plan mode before dispatching.")) ||
    error ||
    (data && !canWrite && t("Project knowledge is read-only")) ||
    (data && taskId && !task && t("Task unavailable")) ||
    (data &&
      !teams.length &&
      !roles.length &&
      (zh ? "请先在「团队」中添加团队或岗位。" : "Add a team or role in Teams first.")) ||
    (data && target && !profile && !member && t("Unavailable")) ||
    issue ||
    (brief.length > 128000 && t("Shorten the content to 128,000 characters or fewer."));
  const disabled =
    busy || saving || !canWrite || !data || !team || !prompt.trim() || !brief || !!problem;
  const participants = team ? [...(team.lead ? [team.lead] : []), ...team.participants] : [];
  const submit = async () => {
    if (lock.current || !data || !canWrite || (!unlinked && disabled)) return;
    lock.current = true;
    setBusy(true);
    setFailure("");
    const perform = async () => {
      let link = unlinked;
      if (!link && team) {
        const signature = JSON.stringify(team);
        if (attempt.current?.signature !== signature)
          attempt.current = { signature, key: randomUUID() };
        const { runId } = await call(
          teamRequest(team, data.revision, attempt.current.key, threadId, !!task),
        );
        if (!runId) throw new Error(t("The server did not return a new run."));
        onStarted(keep ? target : "");
        if (task) {
          link = { id: task.id, title: task.title, runId };
          setUnlinked(link);
        }
      }
      if (link) await linkTaskRun(environmentId, projectId, link.id, link.runId, link.title);
      onClose();
    };
    await perform()
      .catch((cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : t("Could not start the workflow."));
      })
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup width="xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{zh ? "交给团队或成员" : "Send to a team or member"}</DialogTitle>
          <DialogDescription>
            {zh
              ? "只发送下方文字，不附带整段对话或聊天附件。运行可能产生费用。"
              : "Only the text below is shared, not the full chat or chat attachments. Runs may incur costs."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={busy || !!unlinked} className="grid min-w-0 gap-3 text-sm">
            <label className="grid min-w-0 gap-1.5 font-medium">
              {zh ? "接收方" : "Send to"}
              <select
                className={taskSelect}
                value={target}
                onChange={(e) => setChoice(e.target.value)}
              >
                {!profile && !member && (
                  <option value={target} disabled>
                    {t("Unavailable")}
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
                {participants.map((person) => (
                  <p key={person.id}>
                    <strong className="text-foreground">@{person.name}</strong> ·{" "}
                    {roster.providerLabel(person.model.instanceId)} / {person.model.model} ·{" "}
                    {t(runtimeModeConfig[person.runtimeMode].label)} ·{" "}
                    {person.worktree ? t("New worktree") : t("Current checkout")}
                  </p>
                ))}
                {participants.some((person) => person.runtimeMode === "approval-required") && (
                  <p className="mt-1 border-t pt-2 text-foreground">
                    {zh
                      ? "受监督的成员会单独请求命令审批，不继承当前对话的权限。可在「团队 → 成员 → 执行设置」中调整。"
                      : "Supervised members may request command approval separately. They use their own permissions. Edit them in Teams → Members → Run settings."}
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
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            {draft.context && (
              <label className="grid gap-1.5 font-medium">
                {t("Selected history (reference only)")}
                <Textarea
                  rows={4}
                  scrollable
                  dir="auto"
                  value={context}
                  onChange={(e) => setContext(e.target.value)}
                />
              </label>
            )}
            {tasks?.length || taskId ? (
              <label className="grid min-w-0 gap-1.5">
                {zh ? "关联任务" : "Link task"}
                <select
                  className={taskSelect}
                  value={taskId}
                  onChange={(e) => setTaskId(e.target.value)}
                >
                  <option value="">{zh ? "仅在此对话中运行" : "Run in this chat only"}</option>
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
            <label className="flex min-h-11 items-center gap-2 sm:min-h-7">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              {zh
                ? "在此对话中保持选择，每次发送前确认"
                : "Keep this choice in this chat and confirm each send"}
            </label>
          </fieldset>
          {(failure || problem) && (
            <p role="alert" className="mt-2 text-sm text-destructive-foreground wrap-anywhere">
              {unlinked &&
                (zh ? "运行已启动，关联任务失败。" : "Run started, but linking failed. ")}
              {failure || problem}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm-touch" onClick={onClose} disabled={busy}>
            {unlinked ? t("Close") : t("Cancel")}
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
                : zh
                  ? "确认派发"
                  : "Dispatch"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
