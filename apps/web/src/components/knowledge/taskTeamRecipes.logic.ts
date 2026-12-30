import type {
  ModelSelection,
  TaskParticipant,
  TaskRole,
  TaskSpecialty,
  TaskTeamInput,
} from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { rankTeamModels, type TeamHistory } from "./TeamInsights.logic";

export type TeamRecipe = NonNullable<TaskTeamInput["recipe"]>;
export type TeamChoice = "auto" | TeamRecipe | "manual";
export const teamChoices = [
  "auto",
  "quick",
  "standard",
  "ui",
  "council",
  "complex",
  "manual",
] as const;

const stages = {
  quick: ["engineer"],
  standard: ["engineer", "reviewer", "qa"],
  ui: ["designer", "qa"],
  complex: ["explorer", "librarian", "oracle", "engineer", "reviewer", "qa"],
  council: [],
} as const satisfies Record<TeamRecipe, readonly TaskSpecialty[]>;

export function recommendRecipe(request: string): TeamRecipe {
  if (
    /\b(council|debate|second opinion|independent opinions|compare (?:approaches|options))\b|会审|多模型|独立意见|评议|方案对比/iu.test(
      request,
    )
  )
    return "council";
  if (
    request.length > 1200 ||
    /\b(architectural|architecture|migration|migrate|cross[- ](?:cutting|module|project)|multi[- ](?:step|service)|complex|redesign the system)\b|架构|迁移|跨模块|跨项目|多阶段|复杂|大规模/iu.test(
      request,
    )
  )
    return "complex";
  if (
    /\b(ui|ux|layout|css|design|responsive|accessibility|styling|frontend|theme)\b|界面|样式|布局|响应式|前端|配色|无障碍/iu.test(
      request,
    )
  )
    return "ui";
  if (
    /\b(typos?|spelling|rename|one[- ]line|quick fix|trivial)\b|错别字|拼写|重命名|改一行|小改动/iu.test(
      request,
    )
  )
    return "quick";
  return "standard";
}

type Roster = {
  readonly roles: readonly TaskRole[];
  readonly resolve: (role: TaskRole) => ModelSelection | null;
};

function participant(role: TaskRole, model: ModelSelection, assignment: string): TaskParticipant {
  return {
    id: role.id,
    name: role.name,
    ...(role.specialty ? { specialty: role.specialty } : {}),
    role: sanitizeLinkedPrompt(role.instructions).text,
    skills: role.skills,
    model,
    runtimeMode: role.runtimeMode,
    worktree: role.worktree,
    concurrency: role.concurrency,
    assignment: sanitizeLinkedPrompt(assignment).text,
  };
}

export type ManualTeam = {
  readonly mode: TaskTeamInput["mode"];
  readonly members: ReadonlyMap<string, string>;
  readonly leadId: string;
};

export function manualTeam(roster: Roster, { mode, members, leadId }: ManualTeam) {
  const person = (id: string, assignment: string) => {
    const role = roster.roles.find((r) => r.id === id);
    const model = role && roster.resolve(role);
    return role && model ? participant(role, model, assignment) : null;
  };
  const participants = [...members].flatMap(([id, assignment]) => person(id, assignment) ?? []);
  const lead = leadId ? person(leadId, "") : null;
  return {
    members: { mode, participants, lead },
    ready: participants.length > 0 && members.size === participants.length && (!leadId || !!lead),
  };
}

export function staffRecipe(recipe: TeamRecipe, roster: Roster, history: TeamHistory) {
  const council = recipe === "council";
  const mode: TaskTeamInput["mode"] = council ? "parallel" : "sequence";
  const candidates = roster.roles.flatMap((role) => {
    if (!role.specialty || role.worktree || (council && role.runtimeMode !== "approval-required"))
      return [];
    const primary = roster.resolve(role);
    if (!primary && role.model === null) return [];
    const models = primary ? [primary] : [];
    for (const model of role.fallbacks ?? []) {
      if (models.some((m) => m.instanceId === model.instanceId && m.model === model.model))
        continue;
      if (roster.resolve({ ...role, model })) models.push(model);
    }
    const [model, ...fallbacks] = models;
    if (!model) return [];
    const member: TaskParticipant = {
      ...participant(role, model, ""),
      ...(fallbacks.length ? { fallbacks } : {}),
    };
    return [role.model === null ? member : rankTeamModels(member, history)];
  });
  const bySpecialty = (specialty: TaskSpecialty) =>
    candidates.find((r) => r.specialty === specialty);
  const lead = recipe === "quick" ? null : (bySpecialty("orchestrator") ?? null);
  const missing: TaskSpecialty[] = [];
  if (recipe !== "quick" && !lead) missing.push("orchestrator");
  const participants: TaskParticipant[] = [];
  if (council) {
    const models = new Set<string>();
    for (const member of candidates) {
      const name = member.model.model.split("/").at(-1)?.trim().toLowerCase();
      if (!name || member.id === lead?.id || models.has(name)) continue;
      models.add(name);
      const { fallbacks: _fallbacks, ...voter } = member;
      participants.push(voter);
      if (participants.length === 8) break;
    }
  } else {
    for (const specialty of stages[recipe]) {
      const member = bySpecialty(specialty);
      if (member) participants.push(member);
      else if (specialty !== "librarian") missing.push(specialty);
    }
  }
  const needsOpinions = council && participants.length < 2;
  return {
    members: { recipe, mode, participants, lead },
    missing,
    needsOpinions,
    ready: !missing.length && !needsOpinions,
  };
}

export type TeamLimits = {
  readonly maxSteps: string;
  readonly parallelism: string;
  readonly maxCostUsd: string;
  readonly badCost?: boolean;
};

export const initialLimits: TeamLimits = { maxSteps: "16", parallelism: "2", maxCostUsd: "" };

export function recipeLimits(draft: TeamLimits, required: number) {
  const maxSteps = Number(draft.maxSteps);
  const parallelism = Number(draft.parallelism);
  const maxCostUsd = draft.maxCostUsd === "" ? undefined : Number(draft.maxCostUsd);
  const stepsInvalid =
    !Number.isInteger(maxSteps) || maxSteps < Math.max(1, required) || maxSteps > 24;
  const parallelInvalid = !Number.isInteger(parallelism) || parallelism < 1 || parallelism > 4;
  const costInvalid =
    draft.badCost === true ||
    (maxCostUsd !== undefined && !(maxCostUsd >= 0.01 && maxCostUsd <= 1000));
  return {
    limits: { maxSteps, parallelism, ...(maxCostUsd !== undefined ? { maxCostUsd } : {}) },
    stepsInvalid,
    parallelInvalid,
    costInvalid,
    valid: !stepsInvalid && !parallelInvalid && !costInvalid,
  };
}
