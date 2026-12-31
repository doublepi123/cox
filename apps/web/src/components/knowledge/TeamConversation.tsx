import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type TaskTeamInput,
  type TeamProfile,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { teamBrief } from "../chat/teamChat.logic";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { useAgentOptions } from "./AgentDirectory";
import { TeamConversationHistory } from "./TeamConversationHistory";
import { TeamConversationProposal } from "./TeamConversationProposal";
import { proposeDeliveries, statusQuestion, teamEntries } from "./teamConversation";
import { submitConversation, type Confirmed, type Proposal } from "./teamConversationDispatch";
import { buildTeamRun } from "./teamDispatch";
import { useTeamWorkflowChoice } from "./TeamWorkflowChoice";
import { refreshTaskSnapshot, useProjectKnowledge } from "./useProjectKnowledge";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  team: TeamProfile;
  onTask: (id: string) => void;
};

export function TeamConversation(props: Props) {
  return (
    <Conversation
      key={JSON.stringify([props.environmentId, props.projectId, props.team.id])}
      {...props}
    />
  );
}

function Conversation({ environmentId, projectId, team, onTask }: Props) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const { data, saving, canWrite, error, loading, refresh, mutate } = useProjectKnowledge(
    environmentId,
    projectId,
    true,
  );
  const { allowed, call } = useWorkflowStudio(environmentId);
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWorktree = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const roles = [...(data?.taskRoles ?? []), ...(data?.globalTaskRoles ?? [])];
  const roster = useAgentOptions(environmentId, projectId, roles);
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState("");
  const [follow, setFollow] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [confirmed, setConfirmed] = useState<Confirmed | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const lock = useRef(false);
  const noteId = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const target = data && teamEntries(data, team.id).find((entry) => entry.id === follow);
  const progress = !follow && statusQuestion(prompt);
  const disabled = !data || !canWrite || busy || saving;
  const blocked = !enabled
    ? t("Workflows are off")
    : !allowed || !operate
      ? t("You do not have permission to run workflows on this server.")
      : "";
  const runs: TaskTeamInput[] = [];
  let problem = blocked;
  if (proposal && !problem) {
    try {
      for (const item of proposal.sequential ? proposal.items.slice(0, 1) : proposal.items) {
        const text = item.body.trim();
        const request =
          proposal.kind === "consult"
            ? `${zh ? "仅提供建议，不要实施或修改文件。" : "Advice only. Do not implement changes or edit files."}\n${text}`
            : text;
        const brief = teamBrief(
          request,
          proposal.reference,
          t("Selected history (reference only)"),
        );
        if (brief.length > 128000 || !brief) {
          problem = t("Shorten the content to 128,000 characters or fewer.");
          break;
        }
        runs.push(
          buildTeamRun({
            profile: team,
            projectId,
            roles,
            resolve: roster.resolveForDispatch,
            taskId: proposal.taskId ?? item.id,
            title: proposal.kind === "consult" ? text.slice(0, 240).trim() : item.title.trim(),
            brief,
          }),
        );
      }
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : t("Unavailable");
    }
  }
  const preview = confirmed?.runs[0] ?? runs[0];
  const workflowChoice = useTeamWorkflowChoice(
    proposal &&
      proposal.kind !== "consult" &&
      proposal.items.length === 1 &&
      preview?.lead?.runtimeMode === "full-access" &&
      preview.maxCostUsd === undefined
      ? {
          environmentId,
          projectId,
          teamId: team.id,
          title: preview.title,
          brief: preview.brief,
          target: preview.taskId,
        }
      : null,
    busy || !!confirmed,
  );
  const participants = preview
    ? [...(preview.lead ? [preview.lead] : []), ...preview.participants]
    : [];
  if (!canWorktree && participants.some((member) => member.worktree))
    problem = zh
      ? "创建工作树需要版本控制写入权限。"
      : "Worktrees require source control write access.";
  if (proposal?.kind === "follow" && target?.task?.attachments?.length)
    problem = zh
      ? "请从任务详情核对附件后再启动。"
      : "Open task details to review attachments before starting.";
  const invalid = proposal?.items.some(
    (item) => !item.title.trim() || !item.body.trim() || item.body.length > 16000,
  );
  const prepare = (consult: boolean) => {
    if (disabled || !prompt.trim() || (follow && !target)) return;
    const parsed = proposeDeliveries(prompt);
    const single = consult || target;
    setFailure("");
    setProposal({
      kind: consult ? "consult" : target ? "follow" : "deliver",
      acceptance: true,
      sequential: !single && parsed.sequential,
      reference,
      ...(target && !consult ? { taskId: target.id } : {}),
      items: single
        ? [
            {
              id: randomUUID(),
              title: target?.title ?? prompt.trim().slice(0, 240),
              body: prompt.trim(),
              priority: "normal",
            },
          ]
        : parsed.items.map((item) => ({ ...item, id: randomUUID() })),
    });
  };
  const reset = () => {
    setProposal(null);
    setConfirmed(null);
    setPrompt("");
    setReference("");
    setFollow("");
    noteId.current = "";
  };
  const send = async (start: boolean) => {
    if (
      lock.current ||
      disabled ||
      !data ||
      invalid ||
      (start && (problem || workflowChoice.incomplete)) ||
      (!proposal && !prompt.trim())
    )
      return;
    lock.current = true;
    setBusy(true);
    setFailure("");
    const perform = async () => {
      if (!proposal) {
        if (!noteId.current) noteId.current = randomUUID();
        await mutate({
          type: "teamMessage",
          message: { id: noteId.current, teamId: team.id, kind: "note", text: prompt.trim() },
        });
      } else {
        const attempt = confirmed ?? {
          proposal,
          teamId: team.id,
          runs: start ? runs : [],
          ...(start && workflowChoice.order ? { workflowStart: workflowChoice.order } : {}),
        };
        setConfirmed(attempt);
        await submitConversation(
          attempt,
          {
            refresh: () => refreshTaskSnapshot(environmentId, projectId),
            mutate,
            call,
          },
          zh,
        );
      }
      reset();
    };
    await perform()
      .catch((cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : t("Could not start the workflow."));
      })
      .finally(() => {
        refresh();
        setBusy(false);
        lock.current = false;
      });
  };
  return (
    <section
      className="mx-auto flex min-h-0 w-full max-w-4xl min-w-0 flex-1 flex-col gap-2 px-3 py-2 text-sm sm:px-5 sm:py-4"
      aria-label={zh ? "团队对话" : "Team conversation"}
    >
      {loading && <p>{t("Loading...")}</p>}
      {data && !proposal && (
        <TeamConversationHistory
          environmentId={environmentId}
          projectId={projectId}
          teamId={team.id}
          data={data}
          onTask={onTask}
          disabled={disabled}
          onQuote={(text) => {
            setReference((previous) => [previous, text].filter(Boolean).join("\n\n"));
            input.current?.focus();
          }}
          onFollow={(entry) => {
            setFollow(entry.id);
            const original = entry.body || entry.title;
            if (!entry.task?.runs?.length && !prompt && original.length <= 16000) {
              setPrompt(original);
            } else {
              setReference(original);
            }
            input.current?.focus();
          }}
        />
      )}
      {proposal ? (
        <div className="-mx-2 grid min-h-0 min-w-0 flex-1 content-start gap-3 overflow-x-hidden overflow-y-auto px-3 py-2">
          <TeamConversationProposal
            proposal={proposal}
            update={setProposal}
            disabled={busy || !!confirmed}
          />
          {workflowChoice.control}
          <div className="grid min-w-0 gap-1 border-t pt-2 text-xs text-muted-foreground wrap-anywhere">
            <strong>
              {team.name} · {zh ? "每次运行调用上限" : "Max calls per run"} {team.maxSteps}
              {team.maxCostUsd !== undefined && ` · $${team.maxCostUsd}`}
            </strong>
            {participants.map((person) => (
              <p key={person.id}>
                {person.name} · {roster.providerLabel(person.model.instanceId)} /{" "}
                {person.model.model}
                {" · "}
                {proposal.kind === "consult"
                  ? zh
                    ? "只读咨询"
                    : "Read-only consultation"
                  : t(runtimeModeConfig[person.runtimeMode].label)}{" "}
                · {person.worktree ? t("New worktree") : t("Current checkout")}
              </p>
            ))}
            <p>
              {proposal.kind === "consult"
                ? zh
                  ? "咨询可能产生费用。仅提供建议，不修改文件。"
                  : "Consultations may incur costs. Advice only, no file edits."
                : zh
                  ? "运行可能产生费用。仅发送上方内容。"
                  : "Runs may incur costs. Only the content above is sent."}{" "}
              {proposal.kind !== "consult" && team.leadId
                ? t(
                    "Team leads review risky proposals within the call budget. Members keep their permissions.",
                  )
                : t(
                    "Routine work stays within each member’s permissions. Actions requiring extra approval are skipped.",
                  )}
            </p>
            {problem && <p role="alert">{problem}</p>}
          </div>
        </div>
      ) : (
        data &&
        canWrite && (
          <div className="grid min-w-0 gap-2 border-t pt-2">
            {follow && (
              <div className="flex items-center gap-2">
                <span className="truncate">{target?.title ?? t("Task unavailable")}</span>
                <Button
                  variant="ghost"
                  size="sm-touch"
                  disabled={busy}
                  onClick={() => {
                    setFollow("");
                    setReference("");
                  }}
                >
                  {t("Cancel")}
                </Button>
              </div>
            )}
            {reference && (
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs text-muted-foreground">
                  {t("Selected history (reference only)")} · {reference}
                </span>
                <Button
                  variant="ghost"
                  size="sm-touch"
                  disabled={busy}
                  onClick={() => setReference("")}
                >
                  {zh ? "清除" : "Clear"}
                </Button>
              </div>
            )}
            <Textarea
              ref={input}
              rows={3}
              scrollable
              value={prompt}
              maxLength={16000}
              disabled={busy}
              aria-label={zh ? "发给团队" : "Message team"}
              placeholder={
                zh
                  ? "说说要做的事，或问「昨天交给你的几个任务怎么样了？」"
                  : "Describe one or more tasks, or ask how yesterday’s tasks are going…"
              }
              onChange={(event) => {
                noteId.current = "";
                setPrompt(event.target.value);
              }}
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              {!follow && !progress && (
                <Button
                  size="sm-touch"
                  variant="ghost"
                  disabled={disabled || !prompt.trim()}
                  onClick={() => void send(false)}
                >
                  {zh ? "仅留言" : "Post note"}
                </Button>
              )}
              {!follow && (
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={disabled || !prompt.trim()}
                  onClick={() => prepare(true)}
                >
                  {zh ? "咨询" : "Ask for advice"}
                </Button>
              )}
              <Button
                size="sm-touch"
                disabled={disabled || !prompt.trim() || (!!follow && !target)}
                onClick={() => (progress ? void send(false) : prepare(false))}
              >
                {progress
                  ? zh
                    ? "查看进度"
                    : "Check progress"
                  : follow
                    ? zh
                      ? "预览追问"
                      : "Review follow-up"
                    : zh
                      ? "预览任务"
                      : "Preview tasks"}
              </Button>
            </div>
          </div>
        )
      )}
      {data && !canWrite && <p>{t("Project knowledge is read-only")}</p>}
      {(failure || error) && (
        <div className="flex items-center gap-2">
          <p role="alert" className="min-w-0 text-destructive-foreground wrap-anywhere">
            {failure || error}
          </p>
          <Button size="sm-touch" variant="ghost" onClick={refresh}>
            {zh ? "刷新" : "Refresh"}
          </Button>
        </div>
      )}
      {proposal && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-2">
          <Button
            size="sm-touch"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setFailure("");
              if (confirmed) reset();
              else setProposal(null);
            }}
          >
            {confirmed ? t("Close") : t("Back")}
          </Button>
          {!confirmed && proposal.kind === "deliver" && (
            <Button
              size="sm-touch"
              variant="outline"
              disabled={disabled || invalid}
              onClick={() => void send(false)}
            >
              {zh ? "仅保存任务" : "Save without running"}
            </Button>
          )}
          <Button
            size="sm-touch"
            disabled={
              disabled ||
              invalid ||
              workflowChoice.incomplete ||
              (!!problem && (!confirmed || !!confirmed.runs.length))
            }
            onClick={() => void send(confirmed ? confirmed.runs.length > 0 : true)}
          >
            {busy
              ? t("Loading...")
              : confirmed
                ? zh
                  ? "重试未完成部分"
                  : "Retry unfinished steps"
                : proposal.kind === "consult"
                  ? zh
                    ? "确认咨询"
                    : "Confirm consultation"
                  : proposal.sequential && proposal.items.length > 1
                    ? zh
                      ? "确认并启动首项"
                      : "Confirm and start first"
                    : zh
                      ? "确认并启动"
                      : "Confirm and start"}
          </Button>
        </div>
      )}
    </section>
  );
}
