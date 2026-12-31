import { TEAM_HANDOFF_TAG, TeamWorkflowHandoff, type TaskTeamInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { roleKind, type TeamItem } from "./TeamPlan.ts";
import { RunContext, step, stop, tags } from "./workflow.ts";

export const offerWorkflow = Effect.fnUntraced(function* (
  team: TaskTeamInput,
  name: string,
  reason: string,
) {
  const found = team.delivery?.workflows.find((item) => item.name === name);
  const file = team.delivery?.reviewFiles?.find(
    (item) => item === name || item.replace(/\.[^.]+$/u, "") === name,
  );
  if (!found && !file) return yield* stop(`Project workflow unavailable: ${name}`);
  yield* step(
    TEAM_HANDOFF_TAG,
    { returns: TeamWorkflowHandoff },
    Effect.succeed({
      name,
      ...(found ? { version: found.version, fingerprint: found.fingerprint } : { file: file! }),
      taskId: team.taskId,
      projectId: team.projectId,
      reason,
    }),
  );
  yield* tags([TEAM_HANDOFF_TAG]);
  return yield* stop(`${name}: ${reason}`);
});

export const pauseForRepair = Effect.fnUntraced(function* (name: string, reason: string) {
  const run = yield* RunContext;
  yield* step(
    name,
    { returns: Schema.Void },
    Effect.gen(function* () {
      const current = (yield* run.store.steps(run.runId)).find((row) => row.name === name);
      if (!current || Number(current.attempts) < 2) return yield* Effect.fail(reason);
    }),
  );
});

export function replacementRole(team: TaskTeamInput, item: TeamItem, roleId: string) {
  const original = team.participants.find((role) => role.id === item.roleId);
  const replacement = team.participants.find((role) => role.id === roleId);
  if (
    !original ||
    !replacement ||
    replacement.worktree !== original.worktree ||
    replacement.runtimeMode !== original.runtimeMode ||
    roleKind(replacement) !== item.kind ||
    replacement.assignment !== original.assignment ||
    team.team?.strategy !== "adaptive"
  )
    return undefined;
  return replacement;
}

export function affectedJobs(workers: readonly TeamItem[], roots: ReadonlySet<string>) {
  const selected = new Set(roots);
  for (let count = -1; count !== selected.size;) {
    count = selected.size;
    for (const item of workers)
      if (item.dependsOn.some((id) => selected.has(id))) selected.add(item.id);
  }
  const ordered: TeamItem[] = [];
  while (selected.size) {
    const item = workers.find(
      (candidate) =>
        selected.has(candidate.id) && candidate.dependsOn.every((id) => !selected.has(id)),
    );
    if (!item) return undefined;
    selected.delete(item.id);
    ordered.push(item);
  }
  return ordered;
}

export function blockerDetail(
  items: readonly TeamItem[],
  item: TeamItem,
  failure: string,
  retained: ReadonlySet<string>,
) {
  const affected = affectedJobs(items, new Set([item.id])) ?? [];
  const downstream = new Set(affected.slice(1).map((job) => job.id));
  if (item.kind !== "verify") {
    for (const check of items) if (check.kind === "verify") downstream.add(check.id);
  }
  return [
    `${item.id}: ${failure.slice(0, 600)}`,
    retained.size ? `Retained: ${[...retained].join(", ").slice(0, 300)}` : "",
    downstream.size ? `Blocked downstream: ${[...downstream].join(", ").slice(0, 300)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
