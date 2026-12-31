import type { AgentDirectoryWrite, TaskRole, TeamProfile } from "@t3tools/contracts";
import { randomUUID } from "~/lib/utils";

export type TeamScope = AgentDirectoryWrite["scope"];
export const teamQueueDefaults = { maxActiveTasks: 2, workerLimit: 6 };
export type TeamGroup = {
  readonly scope: TeamScope;
  readonly label: string;
  readonly roles: readonly TaskRole[];
  readonly availableRoles: readonly TaskRole[];
  readonly teams: readonly TeamProfile[];
  readonly canWrite: boolean;
};

export function copy(language: string, zh: string, en: string) {
  return language === "zh" ? zh : en;
}

export function strategyLabel(strategy: TeamProfile["strategy"], language: string) {
  if (strategy === "adaptive") return copy(language, "智能调度", "Adaptive");
  if (strategy === "parallel") return copy(language, "并行", "Parallel");
  return copy(language, "顺序", "Sequence");
}

export function canAddTeam(group: TeamGroup) {
  return group.canWrite && group.teams.length < 32 && group.availableRoles.length > 0;
}

export function canAddTemplate(group: TeamGroup) {
  return group.canWrite && group.teams.length < 32;
}

export function newTeamDraft(group: TeamGroup): TeamProfile {
  const [first, second] = group.availableRoles;
  const leadId = second ? (first?.id ?? null) : null;
  const members = [{ roleId: (second ?? first)?.id ?? "", assignment: "", required: true }];
  return {
    id: randomUUID(),
    name: "",
    description: "",
    leadId,
    members,
    strategy: second ? "adaptive" : "sequence",
    parallelism: second ? 2 : 1,
    ...teamQueueDefaults,
    maxSteps: second ? 16 : 1,
    nativeParallel: false,
    isDefault: group.teams.length === 0,
  };
}

export function duplicateTeamName(team: TeamProfile, group: TeamGroup, language: string) {
  const suffix = copy(language, " 副本", " copy");
  const base = `${team.name}${suffix}`.slice(0, 60);
  const names = new Set(group.teams.map((item) => item.name.trim().toLowerCase()));
  if (!names.has(base.trim().toLowerCase())) return base;
  for (let count = 2; ; count++) {
    const ending = ` ${count}`;
    const name = `${base.slice(0, 60 - ending.length)}${ending}`;
    if (!names.has(name.trim().toLowerCase())) return name;
  }
}
