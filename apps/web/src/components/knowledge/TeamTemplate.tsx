import type { EnvironmentId, TaskRole, TaskSpecialty, TeamProfile } from "@t3tools/contracts";
import {
  BookOpenIcon,
  BoxesIcon,
  CodeXmlIcon,
  ListChecksIcon,
  PanelsTopLeftIcon,
  ScanSearchIcon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { randomUUID } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { useAgentOptions } from "./AgentDirectory";
import { presetProfile } from "./AgentPresets";
import { specialistRoute } from "./AgentRouting";
import { specialistNames, specialists } from "./AgentSpecialists";
import { copy, teamQueueDefaults, type TeamGroup, type TeamScope } from "./TeamManagerData";
import { TeamReadiness } from "./TeamReadiness";

type LocalText = { readonly zh: string; readonly en: string };
type TemplateMember = {
  readonly specialty: TaskSpecialty;
  readonly assignment: LocalText;
  readonly required: boolean;
};
type Definition = {
  readonly id: "standard" | "interface" | "review" | "research" | "quality" | "large";
  readonly name: LocalText;
  readonly description: LocalText;
  readonly icon: LucideIcon;
  readonly strategy: TeamProfile["strategy"];
  readonly lead: TaskSpecialty | null;
  readonly members: readonly TemplateMember[];
  readonly parallelism: number;
};
type PlanRow = {
  readonly specialty: TaskSpecialty;
  readonly role: TaskRole;
  readonly existing: boolean;
  readonly assignment: string;
  readonly lead: boolean;
  readonly change: "added" | "assignment" | null;
};
type TemplatePlan = {
  readonly team: TeamProfile;
  readonly roles: readonly TaskRole[];
  readonly rows: readonly PlanRow[];
  readonly existingTeam: TeamProfile | null;
};

const definitions: readonly Definition[] = [
  {
    id: "standard",
    name: { zh: "研发团队", en: "Development team" },
    description: {
      zh: "开发功能、修复问题并独立复核。",
      en: "A lead coordinates engineering, review and acceptance.",
    },
    icon: CodeXmlIcon,
    strategy: "adaptive",
    lead: "orchestrator",
    members: [
      {
        specialty: "engineer",
        assignment: {
          zh: "按已授权范围实现并运行相关检查。",
          en: "Implement the authorized scope and run relevant checks.",
        },
        required: true,
      },
      {
        specialty: "reviewer",
        assignment: {
          zh: "审查差异、异常路径和回归风险。",
          en: "Review the diff, failure paths and regression risks.",
        },
        required: true,
      },
      {
        specialty: "qa",
        assignment: {
          zh: "按真实用户路径逐项验收。",
          en: "Verify acceptance through the real user path.",
        },
        required: false,
      },
    ],
    parallelism: 2,
  },
  {
    id: "interface",
    name: { zh: "前端体验组", en: "Interface workshop" },
    description: {
      zh: "设计界面、实现交互并验证不同屏幕。",
      en: "Design, engineering and QA work together under a lead.",
    },
    icon: PanelsTopLeftIcon,
    strategy: "parallel",
    lead: "orchestrator",
    members: [
      {
        specialty: "designer",
        assignment: {
          zh: "沿用设计系统完成界面并检查宽窄屏。",
          en: "Build with the design system and check both widths.",
        },
        required: true,
      },
      {
        specialty: "engineer",
        assignment: {
          zh: "完成界面逻辑与相关测试。",
          en: "Implement interface logic and focused tests.",
        },
        required: true,
      },
      {
        specialty: "qa",
        assignment: {
          zh: "检查键盘、长文本、空态与异常态。",
          en: "Check keyboard access, long text, empty and error states.",
        },
        required: true,
      },
    ],
    parallelism: 3,
  },
  {
    id: "review",
    name: { zh: "代码审查", en: "Code review" },
    description: {
      zh: "先追踪调用链，再独立检查风险。",
      en: "Trace the implementation, then review it in sequence without a lead.",
    },
    icon: ScanSearchIcon,
    strategy: "sequence",
    lead: null,
    members: [
      {
        specialty: "explorer",
        assignment: {
          zh: "追踪真实入口、调用链和最小改动面。",
          en: "Trace the entry point, call chain and smallest change surface.",
        },
        required: true,
      },
      {
        specialty: "reviewer",
        assignment: {
          zh: "核实具体缺陷并给出文件行号与修复建议。",
          en: "Confirm concrete defects with file references and remedies.",
        },
        required: true,
      },
    ],
    parallelism: 1,
  },
  {
    id: "research",
    name: { zh: "技术研究组", en: "Technical research" },
    description: {
      zh: "对照代码和上游资料，评估技术方案。",
      en: "Compare the project with upstream sources and assess options.",
    },
    icon: BookOpenIcon,
    strategy: "parallel",
    lead: "oracle",
    members: [
      {
        specialty: "explorer",
        assignment: {
          zh: "只读分析现有实现、依赖和约束。",
          en: "Trace existing code and constraints without edits.",
        },
        required: true,
      },
      {
        specialty: "librarian",
        assignment: {
          zh: "核实文档和上游差异，给出来源。",
          en: "Check upstream changes and cite source documents.",
        },
        required: true,
      },
    ],
    parallelism: 2,
  },
  {
    id: "quality",
    name: { zh: "质量保障组", en: "Quality assurance" },
    description: {
      zh: "并行核验代码和使用路径，不改动实现。",
      en: "Independently check code and user flows without changing the implementation.",
    },
    icon: ListChecksIcon,
    strategy: "parallel",
    lead: null,
    members: [
      {
        specialty: "reviewer",
        assignment: {
          zh: "对照需求检查变更，报告具体缺陷。",
          en: "Find regressions against the requested behavior.",
        },
        required: true,
      },
      {
        specialty: "qa",
        assignment: {
          zh: "独立复现并核实测试覆盖。",
          en: "Reproduce independently and verify test coverage.",
        },
        required: true,
      },
    ],
    parallelism: 2,
  },
  {
    id: "large",
    name: { zh: "跨模块研发", en: "Multi-module delivery" },
    description: {
      zh: "按依赖拆分大任务，分头调研、实施和验收。",
      en: "Break large changes into independent work and verify the result.",
    },
    icon: BoxesIcon,
    strategy: "adaptive",
    lead: "orchestrator",
    members: [
      {
        specialty: "explorer",
        assignment: {
          zh: "按模块分头排查影响范围。",
          en: "Investigate independent areas in parallel.",
        },
        required: false,
      },
      {
        specialty: "oracle",
        assignment: {
          zh: "明确公共接口和依赖顺序。",
          en: "Identify shared contracts and dependencies.",
        },
        required: false,
      },
      {
        specialty: "librarian",
        assignment: {
          zh: "检查上游行为和版本差异。",
          en: "Check upstream behavior and version differences.",
        },
        required: false,
      },
      {
        specialty: "engineer",
        assignment: {
          zh: "按依赖实施改动，核对整合后的行为。",
          en: "Implement changes in dependency order and check integration.",
        },
        required: true,
      },
      {
        specialty: "reviewer",
        assignment: { zh: "核对模块间交互与异常路径。", en: "Check integration and error paths." },
        required: true,
      },
      {
        specialty: "qa",
        assignment: {
          zh: "独立运行端到端回归。",
          en: "Run an independent end-to-end verification.",
        },
        required: true,
      },
    ],
    parallelism: 4,
  },
];

export type TeamTemplateId = Definition["id"];

export function teamTemplateId(team: TeamProfile): TeamTemplateId | undefined {
  const name = team.name.trim().toLowerCase();
  return definitions.find((definition) =>
    [definition.name.zh, definition.name.en].some((candidate) => candidate.toLowerCase() === name),
  )?.id;
}

function buildTemplatePlan(
  definition: Definition,
  group: TeamGroup,
  roster: ReturnType<typeof useAgentOptions>,
  translation: ReturnType<typeof useTranslation>,
): TemplatePlan {
  const language = translation.language;
  const roles = [...group.availableRoles];
  const added: TaskRole[] = [];
  const rows: PlanRow[] = [];
  const existingTeam = group.teams.find((team) => teamTemplateId(team) === definition.id) ?? null;
  const findRole = (
    specialty: TaskSpecialty,
    teamToFill?: Pick<TeamProfile, "leadId" | "members">,
  ) => {
    const existing = roles.find(
      (role) =>
        role.specialty === specialty &&
        (!teamToFill ||
          (teamToFill.leadId !== role.id &&
            !teamToFill.members.some((member) => member.roleId === role.id))),
    );
    if (existing) return { role: existing, existing: true };
    const profile = presetProfile(specialty, roles, translation);
    const used = new Set(roles.map((role) => role.name.trim().toLowerCase()));
    const base = specialistNames[specialty][language];
    let name: string = base;
    for (let count = 2; used.has(name.toLowerCase()); count++) name = `${base} ${count}`;
    const role: TaskRole = {
      id: randomUUID(),
      specialty,
      ...profile,
      name,
      ...specialistRoute(roster, specialty, { model: roster.newAgentModel() }),
      skills: "all",
      worktree: false,
      concurrency: specialty === "engineer" ? 2 : specialists[specialty].concurrency,
      budget: null,
    };
    roles.push(role);
    added.push(role);
    return { role, existing: false };
  };
  if (!existingTeam) {
    const lead = definition.lead ? findRole(definition.lead) : null;
    if (definition.lead && lead) {
      rows.push({
        specialty: definition.lead,
        ...lead,
        assignment: "",
        lead: true,
        change: null,
      });
    }
    for (const member of definition.members) {
      const found = findRole(member.specialty);
      rows.push({
        specialty: member.specialty,
        ...found,
        assignment: member.assignment[language],
        lead: false,
        change: null,
      });
    }
    const team: TeamProfile = {
      id: randomUUID(),
      name: definition.name[language],
      description: definition.description[language],
      leadId: lead?.role.id ?? null,
      members: definition.members.map((member) => ({
        roleId: rows.find((row) => !row.lead && row.specialty === member.specialty)?.role.id ?? "",
        assignment: member.assignment[language],
        required: member.required,
      })),
      strategy: definition.strategy,
      parallelism: definition.parallelism,
      ...teamQueueDefaults,
      maxSteps:
        definition.strategy === "adaptive"
          ? 16
          : definition.strategy === "parallel"
            ? 12
            : definition.members.length,
      nativeParallel: false,
      isDefault: group.teams.length === 0,
    };
    return { team, roles: added, rows, existingTeam: null };
  }
  let leadId = existingTeam.leadId;
  const members = existingTeam.members.map((member) => ({ ...member }));
  if (existingTeam.strategy === "adaptive" && !leadId && definition.lead) {
    const found = findRole(definition.lead, { leadId, members });
    leadId = found.role.id;
    rows.push({
      specialty: definition.lead,
      ...found,
      assignment: "",
      lead: true,
      change: "added",
    });
  }
  for (const member of definition.members) {
    const index = members.findIndex(
      (candidate) =>
        roles.find((role) => role.id === candidate.roleId)?.specialty === member.specialty,
    );
    const current = index >= 0 ? members[index] : undefined;
    if (current) {
      const role = roles.find((candidate) => candidate.id === current.roleId);
      if (role && !current.assignment.trim() && member.assignment[language].trim()) {
        const assignment = member.assignment[language];
        members[index] = { ...current, assignment };
        rows.push({
          specialty: member.specialty,
          role,
          existing: true,
          assignment,
          lead: false,
          change: "assignment",
        });
      }
      continue;
    }
    const found = findRole(member.specialty, { leadId, members });
    const assignment = member.assignment[language];
    members.push({
      roleId: found.role.id,
      assignment,
      required: member.required,
    });
    rows.push({
      specialty: member.specialty,
      ...found,
      assignment,
      lead: false,
      change: "added",
    });
  }
  const team: TeamProfile = { ...existingTeam, leadId, members };
  return { team, roles: added, rows, existingTeam };
}

export function TeamTemplateDialog({
  environmentId,
  groups,
  roster,
  workflowsEnabled,
  saving,
  revision,
  initialTemplateId,
  initialScope,
  repairTeam,
  refresh,
  close,
  save,
}: {
  readonly environmentId: EnvironmentId;
  readonly groups: readonly TeamGroup[];
  readonly roster: ReturnType<typeof useAgentOptions>;
  readonly workflowsEnabled: boolean;
  readonly saving: boolean;
  readonly revision: string;
  readonly initialTemplateId?: TeamTemplateId | undefined;
  readonly initialScope?: TeamScope | undefined;
  readonly repairTeam?: ((team: TeamProfile) => void) | undefined;
  readonly refresh?: (() => void) | undefined;
  readonly close: () => void;
  readonly save: (
    team: TeamProfile,
    scope: TeamScope,
    revision: string,
    roles?: readonly TaskRole[],
  ) => Promise<void>;
}) {
  const translation = useTranslation();
  const { t, language } = translation;
  const initialGroup =
    groups.find((group) => group.scope === initialScope) ??
    groups.find((group) => group.canWrite && group.teams.length < 32) ??
    groups[0];
  const [scope, setScope] = useState<TeamScope>(initialGroup?.scope ?? "global");
  const [selected, setSelected] = useState<TeamTemplateId | null>(initialTemplateId ?? null);
  const [previewRevision, setPreviewRevision] = useState(revision);
  const [plan, setPlan] = useState<TemplatePlan | null>(() => {
    const definition = definitions.find((item) => item.id === initialTemplateId);
    return definition && initialGroup
      ? buildTemplatePlan(definition, initialGroup, roster, translation)
      : null;
  });
  const [error, setError] = useState("");
  const say = (zh: string, en: string) => copy(language, zh, en);
  const group = groups.find((item) => item.scope === scope);
  const hasChanges = Boolean(plan && (!plan.existingTeam || plan.rows.length > 0));
  const stale = plan !== null && previewRevision !== revision;
  const requiredSteps = plan ? plan.team.members.length + (plan.team.leadId ? 2 : 0) : 0;
  const templateIssue =
    plan && plan.team.members.length > 8
      ? say(
          "模板升级会超过 8 位成员，请先调整现有分工。",
          "This upgrade would exceed 8 members. Adjust the existing assignments first.",
        )
      : plan?.existingTeam && requiredSteps > plan.existingTeam.maxSteps
        ? say(
            `此升级需要至少 ${requiredSteps} 步，但现有上限为 ${plan.existingTeam.maxSteps}。为保留已有上限，请先调整分工，本次未保存。`,
            `This upgrade needs ${requiredSteps} steps, but the existing cap is ${plan.existingTeam.maxSteps}. The cap will not be changed. Adjust assignments before syncing; nothing was saved.`,
          )
        : "";
  const choose = (definition: Definition) => {
    if (!group) return;
    setSelected(definition.id);
    setPreviewRevision(revision);
    setPlan(buildTemplatePlan(definition, group, roster, translation));
    setError("");
  };
  const recheck = () => {
    refresh?.();
    const definition = definitions.find((item) => item.id === selected);
    if (definition) choose(definition);
  };
  const submit = async () => {
    if (
      !plan ||
      stale ||
      !hasChanges ||
      templateIssue ||
      !group?.canWrite ||
      (group.teams.length >= 32 && !plan.existingTeam) ||
      saving
    )
      return;
    setError("");
    try {
      await save(plan.team, scope, previewRevision, plan.roles);
      close();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : say("无法保存团队。", "Could not save the team."),
      );
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && close()}>
      <DialogPopup width="3xl" clipped showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{say("团队模板", "Team templates")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={saving} className="grid min-w-0 gap-5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t("Scope")}</span>
              <ToggleGroup
                aria-label={t("Scope")}
                value={[scope]}
                disabled={groups.length === 1}
                onValueChange={([value]) => {
                  const next = groups.find(
                    (item) => item.scope === value && item.canWrite && item.teams.length < 32,
                  );
                  if (!next) return;
                  setScope(next.scope);
                  setPreviewRevision(revision);
                  const definition = definitions.find((item) => item.id === selected);
                  if (definition) setPlan(buildTemplatePlan(definition, next, roster, translation));
                }}
              >
                {groups.map((item) => (
                  <Toggle
                    key={item.scope}
                    value={item.scope}
                    disabled={!item.canWrite || item.teams.length >= 32}
                  >
                    {item.label}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
            <div className="grid min-w-0 gap-2 grid-cols-2 sm:grid-cols-3">
              {definitions.map((definition) => {
                const Icon = definition.icon;
                return (
                  <button
                    type="button"
                    key={definition.id}
                    aria-pressed={selected === definition.id}
                    onClick={() => choose(definition)}
                    className={`grid min-w-0 cursor-pointer content-start gap-2 rounded-xl border p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                      selected === definition.id
                        ? "border-primary/40 bg-primary/5"
                        : "bg-card hover:bg-accent/50"
                    }`}
                  >
                    <Icon className="hidden size-4 text-muted-foreground sm:block" />
                    <span className="text-sm font-medium wrap-anywhere">
                      {definition.name[language]}
                    </span>
                    <span className="text-xs text-muted-foreground wrap-anywhere">
                      {definition.description[language]}
                    </span>
                  </button>
                );
              })}
            </div>
            {plan && group && (
              <>
                <section
                  className="grid min-w-0 gap-3 rounded-xl border bg-muted/20 p-3 sm:p-4"
                  aria-label={
                    plan.existingTeam
                      ? say("升级差异", "Upgrade preview")
                      : say("创建预览", "Creation preview")
                  }
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">
                      {plan.existingTeam
                        ? say("只保存以下差异", "Save only these changes")
                        : say("创建预览", "Creation preview")}
                    </h3>
                    <Badge variant="secondary">
                      {plan.existingTeam
                        ? say("升级现有团队", "Upgrade existing team")
                        : plan.roles.length
                          ? say(
                              `将新增 ${plan.roles.length} 位成员`,
                              `${plan.roles.length} new members`,
                            )
                          : say("复用现有成员", "Existing members only")}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {plan.existingTeam
                      ? say(
                          "保留已有分工、模型、权限和高级设置；只补充缺失项和空白分工。",
                          "Existing assignments, models, permissions and advanced settings stay intact. Only missing roles and blank assignments are added.",
                        )
                      : say(
                          "同一专长优先使用已有岗位，不会覆盖原配置。",
                          "Existing roles with the same specialty keep their settings.",
                        )}
                  </p>
                  {!hasChanges && (
                    <p className="text-sm text-muted-foreground wrap-anywhere">
                      {say(
                        "没有需要写入的模板差异，现有自定义内容保持不变。",
                        "No template changes are needed. Your customizations stay unchanged.",
                      )}
                    </p>
                  )}
                  {plan.rows.length > 0 && (
                    <ol className="grid min-w-0 divide-y rounded-lg border bg-card">
                      {plan.rows.map((row) => (
                        <li
                          key={`${row.lead ? "lead" : "member"}-${row.specialty}-${row.change ?? "preview"}`}
                          className="grid min-w-0 gap-1 p-3"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="text-sm font-medium wrap-anywhere">
                              {row.role.name}
                            </span>
                            {row.lead && <Badge variant="outline">{say("负责人", "Lead")}</Badge>}
                            <Badge variant="secondary">
                              {row.change === "assignment"
                                ? say("补充空白分工", "Fill blank assignment")
                                : row.change === "added" && row.existing
                                  ? say("加入现有岗位", "Add existing role")
                                  : row.change === "added"
                                    ? say("新增岗位", "New role")
                                    : row.existing
                                      ? say("已有", "Existing")
                                      : say("新增", "New")}
                            </Badge>
                            <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
                              {roster.modelLabel(row.role)} ·{" "}
                              {t(runtimeModeConfig[row.role.runtimeMode].label)}
                            </span>
                          </div>
                          {row.assignment && (
                            <p className="text-xs text-muted-foreground wrap-anywhere">
                              {row.assignment}
                            </p>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
                <TeamReadiness
                  environmentId={environmentId}
                  team={plan.team}
                  roles={[...group.availableRoles, ...plan.roles]}
                  roster={roster}
                  workflowsEnabled={workflowsEnabled}
                  canWrite={group.canWrite}
                  repairTeam={
                    plan.existingTeam && repairTeam
                      ? () => repairTeam(plan.existingTeam as TeamProfile)
                      : undefined
                  }
                  recheck={recheck}
                  showSaveNote
                />
              </>
            )}
          </fieldset>
        </DialogPanel>
        {stale ? (
          <div className="flex flex-wrap items-center gap-2 px-6 pb-3 text-sm" role="alert">
            {say(
              "团队配置已更改，请重新核对差异。",
              "Team settings changed. Review the differences again.",
            )}
            <Button size="sm-touch" variant="outline" onClick={recheck}>
              {say("更新预览", "Update preview")}
            </Button>
          </div>
        ) : (
          (templateIssue || error) && (
            <p role="alert" className="px-6 pb-3 text-sm text-destructive-foreground wrap-anywhere">
              {templateIssue || error}
            </p>
          )
        )}
        <DialogFooter>
          <div className="grid grid-cols-2 gap-2">
            <Button size="touch" variant="outline" disabled={saving} onClick={close}>
              {t("Cancel")}
            </Button>
            <Button
              size="touch"
              disabled={
                !plan ||
                stale ||
                !hasChanges ||
                Boolean(templateIssue) ||
                saving ||
                !group?.canWrite ||
                (group.teams.length >= 32 && !plan.existingTeam)
              }
              onClick={() => void submit()}
            >
              {saving
                ? t("Saving…")
                : !hasChanges
                  ? say("没有差异", "No changes")
                  : plan?.existingTeam
                    ? say("保存差异", "Save changes")
                    : say("创建团队", "Create team")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
