import type { TaskTeamInput } from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { useTranslation } from "~/i18n";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Input } from "../ui/input";
import { specialists } from "./AgentSpecialists";
import type { TaskRoster } from "./TaskRoles";
import type { recipeLimits, staffRecipe, TeamLimits } from "./taskTeamRecipes.logic";

const field =
  "grid min-w-0 flex-1 basis-32 gap-1.5 text-sm font-medium tabular-nums max-sm:[&_input]:h-11";
const hint = "text-sm text-muted-foreground wrap-anywhere";
const warning = "text-sm text-warning-foreground wrap-anywhere";

export function RecipeFields({
  plan,
  draft,
  change,
  checks,
  required,
}: {
  readonly plan: ReturnType<typeof staffRecipe>;
  readonly draft: TeamLimits;
  readonly change: (limits: TeamLimits) => void;
  readonly checks: ReturnType<typeof recipeLimits>;
  readonly required: number;
}) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  if (!plan.ready) {
    const roles = plan.missing.map((role) => t(specialists[role].title)).join(zh ? "、" : ", ");
    return (
      <div role="status" className={warning}>
        {plan.members.recipe === "council"
          ? zh
            ? "会审需要一个受监督的统筹角色，以及至少两个使用不同模型的受监督角色，均须使用当前工作区。"
            : "A council needs a supervised lead and at least two supervised agents with different models in the current checkout."
          : zh
            ? `请在「团队」为以下专长配置使用当前工作区的可用岗位：${roles}。`
            : `In Teams, set up these specialties for the current checkout: ${roles}.`}
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className={field}>
          {zh ? "调用上限" : "Max calls"}
          <Input
            type="number"
            inputMode="numeric"
            min={required}
            max={24}
            required
            value={draft.maxSteps}
            aria-invalid={checks.stepsInvalid}
            onChange={(e) => change({ ...draft, maxSteps: e.target.value })}
          />
        </label>
        {plan.members.recipe === "council" && (
          <label className={field}>
            {zh ? "并发上限" : "Parallelism"}
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={4}
              required
              value={draft.parallelism}
              aria-invalid={checks.parallelInvalid}
              onChange={(e) => change({ ...draft, parallelism: e.target.value })}
            />
          </label>
        )}
        <label className={field}>
          {zh ? "费用上限（美元）" : "Cost limit (USD)"}
          <Input
            type="number"
            inputMode="decimal"
            min={0.01}
            max={1000}
            step="any"
            placeholder={t("Off")}
            value={draft.maxCostUsd}
            aria-invalid={checks.costInvalid}
            onChange={(e) =>
              change({ ...draft, maxCostUsd: e.target.value, badCost: e.target.validity.badInput })
            }
          />
        </label>
      </div>
      {checks.stepsInvalid ? (
        <p role="alert" className={warning}>
          {zh
            ? `调用上限应为 ${required} 至 24 次，含备用模型和返工。`
            : `Allow ${required} to 24 calls, including fallbacks and rework.`}
        </p>
      ) : (
        <p className={hint}>
          {zh ? "调用次数包含备用模型和返工。" : "Calls include fallbacks and rework."}
        </p>
      )}
      {checks.parallelInvalid && (
        <p role="alert" className={warning}>
          {zh ? "请输入 1 至 4 之间的整数。" : "Use a whole number from 1 to 4."}
        </p>
      )}
      {checks.costInvalid ? (
        <p role="alert" className={warning}>
          {zh ? "请输入 0.01 至 1000 美元，或留空。" : "Enter $0.01 to $1,000 or leave it blank."}
        </p>
      ) : draft.maxCostUsd !== "" ? (
        <p className={hint}>
          {zh
            ? "设置费用上限后会逐次执行。每次调用前检查费用，费用未知或已达上限时停止。"
            : "With a cost limit, calls run one at a time. Before each call, the team stops if costs are unknown or the limit is reached."}
        </p>
      ) : null}
    </div>
  );
}

export function TaskTeamPreview({
  team,
  roster,
  expanded,
  required,
  review = false,
}: {
  readonly team: TaskTeamInput;
  readonly roster: TaskRoster;
  readonly expanded: boolean;
  readonly required: number;
  readonly review?: boolean;
}) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const { lead, participants, recipe } = team;
  const modelLabel = (model: TaskTeamInput["participants"][number]["model"]) =>
    `${roster.providerLabel(model.instanceId)} / ${model.model}`;
  const assignment = (member: TaskTeamInput["participants"][number]) => {
    if (member === lead)
      return recipe ? (zh ? "规划与汇总" : "Plan and summarize") : t("Lead agent");
    if (recipe === "council") return zh ? "独立意见" : "Independent opinion";
    const specialty = member.specialty && t(specialists[member.specialty].title);
    return specialty === member.name ? "" : specialty;
  };
  return (
    <div className="grid min-w-0 gap-2 text-sm wrap-anywhere">
      <div className="flex flex-wrap justify-between gap-2">
        <strong className="tabular-nums">
          {team.team
            ? `${team.team.name} · ${zh ? `最多 ${team.maxSteps} 次调用` : `up to ${team.maxSteps} calls`}`
            : t("Planned agent turns: {count}", { count: required })}
        </strong>
        {recipe && (
          <span className="text-muted-foreground">
            {team.mode === "parallel" && team.maxCostUsd === undefined && team.parallelism !== 1
              ? t("Run in parallel")
              : t("Hand off in order")}
          </span>
        )}
      </div>
      {expanded && review && (
        <p className={hint}>
          {zh
            ? "只读评审：不会修改文件，也不会代替用户验收。"
            : "Read-only review intent: no edits and no user acceptance on your behalf."}
        </p>
      )}
      {expanded && (
        <p className="max-h-40 overflow-auto whitespace-pre-wrap select-text">{team.brief}</p>
      )}
      <ol className="grid min-w-0 gap-3">
        {[...(lead ? [lead] : []), ...participants].map((r, index) => (
          <li key={r.id} className="grid min-w-0 gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="font-medium">
                {r !== lead && `${index + (lead ? 0 : 1)}. `}
                {assignment(r)} @{r.name}
              </span>
              <span className="text-muted-foreground select-text">
                {roster.scopeFor(r.id)} · {modelLabel(r.model)}
              </span>
            </div>
            {!!r.fallbacks?.length && (
              <p className="text-muted-foreground select-text">
                {t("Fallback models")}: {r.fallbacks.map(modelLabel).join(" → ")}
              </p>
            )}
            {expanded && (
              <p className="whitespace-pre-wrap text-muted-foreground select-text">
                {[
                  `${t(runtimeModeConfig[r.runtimeMode].label)} · ${r.worktree ? t("New worktree") : t("Current checkout")}`,
                  r.skills === "all" ? t("All skills") : taskSkillPrompt(r.skills),
                  r.role,
                  r.assignment,
                ]
                  .filter(Boolean)
                  .join("\n")}
              </p>
            )}
          </li>
        ))}
      </ol>
      {team.team && (
        <p className={hint}>
          {lead && !review
            ? t(
                "Team leads review risky proposals within the call budget. Members keep their permissions.",
              )
            : t(
                "Routine work stays within each member’s permissions. Actions requiring extra approval are skipped.",
              )}
        </p>
      )}
      {expanded && (
        <p className={hint}>
          {t("Runs continue after closing. Retries can cost extra. Shared checkouts may conflict.")}
        </p>
      )}
    </div>
  );
}
