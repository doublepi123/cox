import type { TaskTeamInput, TeamProfile } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import { within } from "./workflow.ts";

type Capacity = Pick<TeamProfile, "id" | "maxActiveTasks" | "workerLimit">;

export function teamCapacity(projectId: string, scope: TaskTeamInput["teamScope"], team: Capacity) {
  const global = scope === "global";
  const key = global ? `global:${team.id}` : `project:${projectId}:${team.id}`;
  return {
    task: <A, E, R>(body: Effect.Effect<A, E, R>) =>
      within(`team-tasks:${key}`, { limit: team.maxActiveTasks ?? 2 }, body),
    worker: <A, E, R>(roleId: string, limit: number, body: Effect.Effect<A, E, R>) => {
      const work = within(`team-workers:${key}`, { limit: team.workerLimit ?? 6 }, body);
      return within(
        `task-role:${projectId}:${roleId}`,
        { limit },
        global ? within(`global-role:${roleId}`, { limit }, work) : work,
      );
    },
  };
}
