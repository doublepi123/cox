import type { TaskParticipant, TaskTeamInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const itemId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,40}$/));
const job = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(4000));
const Item = Schema.Struct({
  id: itemId,
  roleId: Schema.String,
  job,
  kind: Schema.Literals(["read", "edit", "verify"]),
  dependsOn: Schema.Array(itemId).check(Schema.isMaxLength(24)),
});
export type TeamItem = typeof Item.Type;
export const TeamPlan = Schema.Struct({
  title: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(120))),
  items: Schema.Array(Item).check(Schema.isMinLength(1), Schema.isMaxLength(24)),
});
export const TeamActionRequest = Schema.Struct({ action: job, reason: job });
export const TeamActionDecision = Schema.Struct({
  decision: Schema.Literals(["approve", "deny"]),
  reason: job,
});
export const TeamProgress = Schema.Struct({
  report: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(8000)),
  split: Schema.Array(job).check(Schema.isMaxLength(4)),
  request: Schema.optionalKey(TeamActionRequest),
});
export const repairTarget = Schema.NullOr(itemId);

export function roleKind(member: TaskParticipant): TeamItem["kind"] {
  switch (member.specialty) {
    case "reviewer":
    case "qa":
      return "verify";
    case "explorer":
    case "oracle":
    case "librarian":
    case "orchestrator":
      return "read";
    default:
      return "edit";
  }
}

export function fixedPlan(team: TaskTeamInput): TeamItem[] {
  const workers: string[] = [];
  return team.participants.map((member, i) => {
    const kind = roleKind(member);
    const id = `item-${i + 1}`;
    const dependsOn = team.team?.strategy === "sequence" && kind !== "verify" ? [...workers] : [];
    if (kind !== "verify") workers.push(id);
    return {
      id,
      roleId: member.id,
      job: member.assignment || member.role || team.brief,
      kind,
      dependsOn,
    };
  });
}

export function planProblem(team: TaskTeamInput, items: readonly TeamItem[]) {
  const seen = new Set<string>();
  for (const item of items) {
    const member = team.participants.find((role) => role.id === item.roleId);
    if (!member) return "Unauthorized team role.";
    const kind = roleKind(member);
    if (item.kind !== kind && !(kind === "edit" && item.kind === "read")) {
      return "The plan changed a role's approved access or verification duty.";
    }
    if (seen.has(item.id)) return "Duplicate team item ID.";
    seen.add(item.id);
  }
  for (const { roleId, required } of team.team?.members ?? []) {
    if (required && !items.some((item) => item.roleId === roleId)) {
      return "The plan omitted a required team member.";
    }
  }
  const resolved = new Set<string>();
  while (resolved.size < items.length) {
    const ready = items.find(
      (item) =>
        !resolved.has(item.id) &&
        item.dependsOn.every(
          (id) => resolved.has(id) && items.some((it) => it.id === id && it.kind !== "verify"),
        ),
    );
    if (!ready) return "Unknown, cyclic or non-terminal verification dependency.";
    resolved.add(ready.id);
  }
  return undefined;
}
