import type { KnowledgeEntry, TaskTeamInput, TeamWorkflowStart } from "@t3tools/contracts";
import { useTeamWorkflowChoice } from "./TeamWorkflowChoice";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { taskSelect, TeamOptions, type TaskRoster } from "./TaskRoles";
import { buildTeamRun } from "./teamDispatch";
import { RecipeFields, TaskTeamPreview } from "./TaskTeamPreview";
import type { TeamHistory } from "./TeamInsights.logic";
import {
  initialLimits,
  manualTeam,
  recipeLimits,
  recommendRecipe,
  staffRecipe,
  teamChoices,
  type ManualTeam,
  type TeamChoice,
} from "./taskTeamRecipes.logic";

const labels = {
  auto: { en: "Automatic", zh: "自动" },
  quick: { en: "Quick fix", zh: "快速处理" },
  standard: { en: "Standard", zh: "标准" },
  ui: { en: "Interface design", zh: "界面设计" },
  council: { en: "Model council", zh: "多模型会审" },
  complex: { en: "Complex task", zh: "复杂任务" },
  manual: { en: "Manual", zh: "手动" },
} satisfies Record<TeamChoice, Record<"en" | "zh", string>>;

const emptyTeam: ManualTeam = { mode: "parallel", leadId: "", members: new Map() };

function ManualFields({
  roster,
  value,
  update,
}: {
  readonly roster: TaskRoster;
  readonly value: ManualTeam;
  readonly update: (team: ManualTeam) => void;
}) {
  const { t } = useTranslation();
  const { mode, members, leadId } = value;
  const change = (id: string, assignment: string | null) => {
    const next = new Map(members);
    if (assignment === null) next.delete(id);
    else next.set(id, assignment);
    update({ ...value, members: next });
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <select
          className={taskSelect}
          aria-label={t("Execution mode")}
          value={mode}
          onChange={(e) =>
            update({ ...value, mode: e.target.value === "parallel" ? "parallel" : "sequence" })
          }
        >
          <option value="parallel">{t("Run in parallel")}</option>
          <option value="sequence">{t("Hand off in order")}</option>
        </select>
        <select
          className={taskSelect}
          aria-label={t("Lead agent")}
          value={leadId}
          onChange={(e) => update({ ...value, leadId: e.target.value })}
        >
          <option value="">{t("No lead agent")}</option>
          {roster.roles.map((r) => (
            <option key={r.id} value={r.id} disabled={!roster.resolve(r) || members.has(r.id)}>
              {t("Lead agent")} · {r.name}
            </option>
          ))}
        </select>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("Select roles in order. A lead adds a planning turn and a final review.")}
      </p>
      <div className="grid min-w-0 gap-2">
        {roster.roles.map((r) => {
          const resolved = roster.resolve(r);
          const selected = members.has(r.id);
          return (
            <div className="grid min-w-0 gap-1" key={r.id}>
              <label className="flex min-h-11 items-center gap-2 wrap-anywhere sm:min-h-9">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={!selected && (!resolved || r.id === leadId || members.size >= 8)}
                  onChange={() => change(r.id, selected ? null : "")}
                />
                {selected && `${[...members.keys()].indexOf(r.id) + 1}. `}
                {r.name}
                <span className="text-sm text-muted-foreground">
                  {resolved?.model ?? t("No models available")}
                </span>
              </label>
              {selected && (
                <Textarea
                  aria-label={r.name}
                  rows={2}
                  maxLength={4000}
                  placeholder={t("Assignment for this role")}
                  value={members.get(r.id) ?? ""}
                  onChange={(e) => change(r.id, e.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

export type TaskTeamInputs = {
  readonly section: KnowledgeSectionProps;
  readonly todo: KnowledgeEntry;
  readonly roster: TaskRoster;
  readonly message: string;
  readonly hasMessageFiles: boolean;
  readonly history: string;
};

type Props = TaskTeamInputs & {
  readonly details: TeamHistory;
  readonly busy: boolean;
  readonly canRun: boolean;
  readonly start: (
    team: TaskTeamInput,
    sent: () => void,
    review: boolean,
    order?: TeamWorkflowStart,
  ) => void;
};

export function TaskTeamForm({ details, busy, canRun, start, ...inputs }: Props) {
  const { section, todo, roster, message, hasMessageFiles, history } = inputs;
  const { t, language } = useTranslation();
  const profiles = [...(section.data.teams ?? []), ...(section.data.globalTeams ?? [])];
  const [profileId, setProfileId] = useState(
    () => todo.task?.ownerTeamId ?? profiles.find((p) => p.isDefault)?.id ?? profiles[0]?.id ?? "",
  );
  const profile = profiles.find((p) => p.id === profileId);
  const [intent, setIntent] = useState<"deliver" | "consult" | "assign">(() =>
    todo.task?.ownerTeamId ? "deliver" : "consult",
  );
  const collaboration = Boolean(
    todo.task?.ownerTeamId && profile && profile.id !== todo.task.ownerTeamId,
  );
  const review = collaboration && intent === "consult";
  const [choice, choose] = useState<TeamChoice>(() =>
    roster.roles.some((r) => r.specialty) ? "auto" : "manual",
  );
  const [manual, setManual] = useState(emptyTeam);
  const [draft, setDraft] = useState(initialLimits);
  const [preview, setPreview] = useState("");
  const recommended = recommendRecipe([todo.title, todo.category, todo.body, message].join("\n"));
  const recipe = choice === "auto" ? recommended : choice;
  const plan = recipe === "manual" ? null : staffRecipe(recipe, roster, details);
  const selection = plan ?? manualTeam(roster, manual);
  const { participants, lead } = selection.members;
  const required = participants.length + (lead ? 2 : 0);
  const checks = recipeLimits(
    recipe === "council" ? draft : { ...draft, parallelism: initialLimits.parallelism },
    required,
  );
  const brief = sanitizeLinkedPrompt(
    [
      message,
      todo.body,
      todo.task?.rejectReason,
      history ? `${t("Selected history (reference only)")}\n${history}` : null,
    ]
      .filter(Boolean)
      .join("\n\n") || todo.title,
  ).text;
  const draftTeam: TaskTeamInput = {
    projectId: section.projectId,
    taskId: todo.id,
    ...(todo.task?.attachments?.length
      ? { attachmentIds: todo.task.attachments.map((file) => file.id) }
      : {}),
    title: todo.title,
    brief,
    ...selection.members,
    ...(plan ? checks.limits : {}),
  };
  const missing =
    profile &&
    [...profile.members.map((m) => m.roleId), profile.leadId].flatMap((id) => {
      if (!id) return [];
      const role = roster.roles.find((r) => r.id === id);
      if (!role) return [t("Unavailable")];
      const issue = roster.issueFor(role);
      return issue ? [`${role.name} · ${issue}`] : [];
    });
  const team =
    profile && !missing?.length
      ? buildTeamRun({
          ...draftTeam,
          profile,
          roles: roster.roles,
          resolve: roster.resolve,
        })
      : draftTeam;
  const teamReady = profileId
    ? !!profile && !missing?.length
    : selection.ready && (!plan || checks.valid);
  const workflowChoice = useTeamWorkflowChoice(
    !review &&
      profile &&
      team.lead?.runtimeMode === "full-access" &&
      teamReady &&
      profile.maxCostUsd === undefined
      ? {
          environmentId: section.environmentId,
          projectId: section.projectId,
          teamId: profile.id,
          title: team.title,
          brief: team.brief,
          target: todo.id + section.data.revision,
        }
      : null,
    busy,
  );
  const signature = JSON.stringify([team, review, section.data.revision, workflowChoice.order]);
  const expanded = signature === preview;
  const ready =
    canRun && !workflowChoice.incomplete && !hasMessageFiles && teamReady && brief.length <= 128000;
  const send = () => {
    if (!ready) return;
    if (!expanded) return setPreview(signature);
    start(
      team,
      () => {
        setPreview("");
        setManual({ ...emptyTeam, mode: manual.mode });
      },
      review,
      workflowChoice.order,
    );
  };
  return (
    <fieldset disabled={busy} className="grid min-w-0 gap-4" onChange={() => setPreview("")}>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
        {language === "zh" ? "执行团队" : "Team workflow"}
        <select
          className={`${taskSelect} flex-1 basis-48`}
          value={profileId ? `team:${profileId}` : choice}
          onChange={(e) => {
            if (e.target.value.startsWith("team:")) {
              const next = e.target.value.slice(5);
              setProfileId(next);
              setIntent(next === todo.task?.ownerTeamId ? "deliver" : "consult");
              return;
            }
            setProfileId("");
            setIntent("deliver");
            const next = teamChoices.find((item) => item === e.target.value);
            if (next) choose(next);
          }}
        >
          <TeamOptions data={section.data} />
          {profileId && !profile && (
            <option value={`team:${profileId}`} disabled>
              {t("Unavailable")}
            </option>
          )}
          <optgroup label={language === "zh" ? "临时组队" : "One-off team"}>
            {teamChoices.map((item) => (
              <option value={item} key={item}>
                {labels[item][language]}
                {item === "auto" && ` · ${labels[recommended][language]}`}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {profileId ? (
        !profile || missing?.length ? (
          <p role="alert">{missing?.join(" · ") || t("Unavailable")}</p>
        ) : null
      ) : !roster.roles.length ? (
        <p>{t("Add a role in Teams first.")}</p>
      ) : plan ? (
        <RecipeFields
          plan={plan}
          draft={draft}
          change={setDraft}
          checks={checks}
          required={required}
        />
      ) : (
        <ManualFields roster={roster} value={manual} update={setManual} />
      )}
      {profile && collaboration && (
        <div className="grid min-w-0 gap-2">
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
            {language === "zh" ? "协作方式" : "Collaboration"}
            <select
              className={`${taskSelect} flex-1 basis-48`}
              value={intent}
              onChange={(e) => setIntent(e.target.value === "assign" ? "assign" : "consult")}
            >
              <option value="consult">
                {language === "zh" ? "只读咨询" : "Consult (read-only)"}
              </option>
              <option value="assign">{language === "zh" ? "派发工作" : "Assign work"}</option>
            </select>
          </label>
          <p className="text-sm text-muted-foreground">
            {language === "zh"
              ? "主责团队和任务归属不变，运行记录仍回到这个任务。"
              : "The primary team and delivery ownership stay unchanged; results return to this task."}
          </p>
        </div>
      )}
      {profile && !collaboration && (
        <p className="text-sm text-muted-foreground">
          {language === "zh" ? "主责团队交付" : "Primary team delivery"}
        </p>
      )}
      {workflowChoice.control}
      {teamReady && (profile || plan || expanded) && (
        <TaskTeamPreview
          team={team}
          roster={roster}
          required={required}
          expanded={expanded}
          review={review}
        />
      )}
      {brief.length > 128000 && <p role="alert">{t("Shorten the request or selected history.")}</p>}
      {hasMessageFiles && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("For the whole team, save these files on the task first.")}
        </p>
      )}
      {team.attachmentIds?.length ? (
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {t("Attachments")}: {todo.task?.attachments?.map((file) => file.name).join(", ")}
        </p>
      ) : null}
      <div className="grid justify-items-start gap-2">
        {(profile ? teamReady : plan?.ready) && (
          <p className="text-sm text-muted-foreground">
            {language === "zh"
              ? "会参考本项目中已验证的相关经验。验收任务后，已验证的结论将保存为项目决策。"
              : "Relevant verified project lessons are included. Accepting a task saves verified findings as a project decision."}
          </p>
        )}
        <div className="w-40 max-w-full">
          <Button size="sm-touch" fill disabled={!ready} onClick={send}>
            {expanded
              ? collaboration && intent === "consult"
                ? language === "zh"
                  ? "开始咨询"
                  : "Start consultation"
                : t("Start team")
              : t("Preview team")}
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
