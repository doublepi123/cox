import {
  TASK_TEAM_WORKFLOW,
  TaskTeamInput,
  type TeamWorkflowStart,
  type WorkflowStudioEntry,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(TaskTeamInput));
const portInput = Schema.is(Schema.Struct({ validateOnly: Schema.Boolean }));

export function orderProblem(team: TaskTeamInput, order: TeamWorkflowStart) {
  if (!team.team || !team.lead || team.consultation || team.recipe)
    return "Only a delivery with a team leader can start a project workflow.";
  if (team.maxCostUsd !== undefined)
    return "This team's cost limit cannot cover a separate workflow.";
  if (team.team.maxSteps < 2) return "The team needs one planning and one review step.";
  if (team.lead.runtimeMode !== "full-access") return "The team leader does not have full access.";
  if (order.name === TASK_TEAM_WORKFLOW) return "A team cannot dispatch itself.";
  if (order.name === "upstream-port") {
    if (
      order.mode === "run" ||
      !portInput(order.input) ||
      Object.keys(order.input).length !== 1 ||
      order.input.validateOnly !== (order.mode === "validate")
    )
      return "Choose validation only or explicitly authorize merge, push and release.";
  } else if (order.mode !== "run") return "The workflow start mode does not match.";
  return undefined;
}

export function matchesOrder(
  entry: Pick<WorkflowStudioEntry, "name" | "version" | "fingerprint">,
  order: TeamWorkflowStart,
) {
  return (
    entry.name === order.name &&
    entry.version === order.version &&
    entry.fingerprint === order.fingerprint
  );
}

export function storedOrder(input: string | null) {
  if (!input) return;
  const parsed = decode(input);
  if (Option.isNone(parsed)) return;
  const team = parsed.value;
  const order = team.delivery?.order;
  if (
    !order ||
    orderProblem(team, order) ||
    !team.delivery?.workflows.some((w) => matchesOrder(w, order))
  )
    return;
  return { order, projectId: team.projectId };
}
