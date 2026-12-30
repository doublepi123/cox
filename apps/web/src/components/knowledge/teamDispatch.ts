import type {
  ModelSelection,
  ProjectId,
  TaskParticipant,
  TaskRole,
  TaskTeamInput,
  TeamProfile,
} from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";

export function buildTeamRun({
  profile,
  roles,
  resolve,
  projectId,
  taskId,
  title,
  brief,
  attachmentIds,
}: {
  profile: TeamProfile;
  roles: readonly TaskRole[];
  resolve: (role: TaskRole) => ModelSelection | null;
  projectId: ProjectId;
  taskId: string;
  title: string;
  brief: string;
  attachmentIds?: readonly string[];
}): TaskTeamInput {
  function participant(id: string, assignment: string): TaskParticipant {
    const role = roles.find((row) => row.id === id);
    const model = role && resolve(role);
    if (!role || !model) throw new Error(`Role unavailable: ${role?.name ?? id}`);
    return {
      id,
      name: role.name,
      model,
      ...(role.specialty ? { specialty: role.specialty } : {}),
      ...(role.fallbacks
        ? {
            fallbacks: role.fallbacks.filter(
              (m) => m.instanceId !== model.instanceId || m.model !== model.model,
            ),
          }
        : {}),
      role: sanitizeLinkedPrompt(role.instructions).text,
      skills: role.skills,
      runtimeMode: role.runtimeMode,
      worktree: role.worktree,
      concurrency: role.concurrency,
      assignment: sanitizeLinkedPrompt(assignment).text,
    };
  }
  return {
    projectId,
    taskId,
    title,
    brief: sanitizeLinkedPrompt(brief).text,
    ...(attachmentIds?.length ? { attachmentIds } : {}),
    team: profile,
    mode: profile.strategy === "sequence" ? "sequence" : "parallel",
    maxSteps: profile.maxSteps,
    parallelism: profile.parallelism,
    ...(profile.maxCostUsd === undefined ? {} : { maxCostUsd: profile.maxCostUsd }),
    lead: profile.leadId ? participant(profile.leadId, "") : null,
    participants: profile.members.map((m) => participant(m.roleId, m.assignment)),
  };
}
