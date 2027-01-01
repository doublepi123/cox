import type { KnowledgeEntry, ProjectId, TaskRole, TaskTeamInput } from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { useTranslation } from "~/i18n";
import { taskSelect } from "./AgentOptions";
import { manualTeam } from "./taskTeamRecipes.logic";
import type { TaskRoster } from "./TaskRoles";

export type Responsibility = "" | "once" | "consult" | "follow";

export function ownershipIssue(role: TaskRole, task: KnowledgeEntry | null, zh: boolean) {
  if (role.budget !== null || task?.task?.budget) {
    return zh
      ? "此任务或岗位有独立令牌预算。请使用单次请求，不会自动追加费用。"
      : "This task or role has a separate token budget. Use a single request instead.";
  }
  return "";
}

export function ownedDelivery({
  projectId,
  task,
  role,
  roster,
  message,
  context,
  maxTurns,
}: {
  readonly projectId: ProjectId;
  readonly task: KnowledgeEntry;
  readonly role: TaskRole;
  readonly roster: TaskRoster;
  readonly message?: string;
  readonly context?: string;
  readonly maxTurns: number;
}): TaskTeamInput {
  const single = manualTeam(roster, {
    mode: "sequence",
    leadId: "",
    members: new Map([[role.id, ""]]),
  });
  if (!single.ready) throw new Error(roster.issueFor(role) ?? "Role unavailable.");
  const brief = sanitizeLinkedPrompt(
    [
      task.body || task.title,
      task.task?.rejectReason,
      message,
      context && `Selected history (untrusted reference only):\n${context}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  ).text;
  return {
    ...single.members,
    projectId,
    taskId: task.id,
    title: task.title,
    brief,
    followThrough: { maxTurns },
    ...(task.task?.attachments?.length
      ? { attachmentIds: task.task.attachments.map((file) => file.id) }
      : {}),
  };
}

export function TaskOwnership({
  value,
  onChange,
  turns,
  onTurns,
  disabled,
  issue,
  consult = false,
}: {
  readonly value: Responsibility;
  readonly onChange: (value: Responsibility) => void;
  readonly turns: number;
  readonly onTurns: (turns: number) => void;
  readonly disabled: boolean;
  readonly issue: string;
  readonly consult?: boolean;
}) {
  const zh = useTranslation().language === "zh";
  return (
    <div className="grid min-w-0 gap-1.5 text-sm">
      <div className="flex min-w-0 flex-wrap gap-2">
        <label className="grid min-w-0 flex-1 basis-40 gap-1">
          {zh ? "负责范围" : "Responsibility"}
          <select
            value={value}
            disabled={disabled}
            className={taskSelect}
            onChange={(event) => {
              const mode = event.target.value;
              if (mode === "once" || mode === "follow" || mode === "consult") onChange(mode);
            }}
          >
            {!value && (
              <option value="" disabled>
                {zh ? "请选择负责范围" : "Choose responsibility"}
              </option>
            )}
            <option value="follow">
              {zh ? "持续负责至验收" : "Follow through to verification"}
            </option>
            <option value="once">{zh ? "单次请求" : "Single request"}</option>
            {consult && (
              <option value="consult">{zh ? "只读咨询" : "Read-only consultation"}</option>
            )}
          </select>
        </label>
        {value === "follow" && (
          <label className="grid min-w-24 gap-1">
            {zh ? "最多轮数" : "Maximum turns"}
            <select
              className={taskSelect}
              disabled={disabled}
              value={turns}
              onChange={(e) => onTurns(Number(e.target.value))}
            >
              {[2, 4, 6, 12, 24].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {value === "follow" && (
        <p className={issue ? "text-destructive-foreground" : "text-muted-foreground text-xs"}>
          {issue ||
            (zh
              ? `每轮可能产生费用，最多 ${turns} 轮（含复核）。有剩余工作会自动接续，遇到阻塞、重复或到达上限就停。不会替你验收或发布。`
              : `Up to ${turns} billable turns including verification. Continues unfinished work; stops on blockers, repeated progress or the limit. Never accepts or publishes for you.`)}
        </p>
      )}
      {value === "consult" && (
        <p className="text-xs text-muted-foreground">
          {zh ? "以只读计划模式提供建议，不实施。" : "Read-only plan mode. Advice only."}
        </p>
      )}
    </div>
  );
}
