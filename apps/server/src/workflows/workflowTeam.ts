import type { AgentDirectory, TaskSpecialty } from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { checkOptions } from "./options.ts";
import { teamCapacity } from "./TeamCapacity.ts";
import { RunContext, step, stop, within } from "./workflow.ts";
import { agent, type AgentOptions, SingleAgentTurn } from "./workflowAgent.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";

export const TeamId = Schema.String.check(Schema.isPattern(/\S/)).annotate({ title: "Saved team" });

type Selection = { readonly teamId: string } & (
  | { readonly roleId: string; readonly specialty?: never }
  | { readonly specialty: TaskSpecialty; readonly roleId?: never }
);

const refused = (reason: string) => new WorkflowAgentError({ reason });

export const teamRoster = Effect.fnUntraced(function* (directory: AgentDirectory, teamId: string) {
  const local = (directory.teams ?? []).filter((team) => team.id === teamId);
  const global = (directory.globalTeams ?? []).filter((team) => team.id === teamId);
  const team = local[0] ?? global[0];
  if (!team || local.length + global.length !== 1) {
    return yield* refused(`Unknown or ambiguous saved team: ${teamId}.`);
  }
  const roles = local.length ? [...directory.local, ...directory.globals] : directory.globals;
  const members = team.leadId
    ? [...team.members, { roleId: team.leadId, assignment: "" }]
    : team.members;
  const roster = [];
  for (const member of members) {
    const candidates = roles.filter((role) => role.id === member.roleId);
    const role = candidates[0];
    if (!role || candidates.length !== 1) {
      return yield* refused(`Missing or ambiguous role ${member.roleId} in ${team.name}.`);
    }
    roster.push({ role, assignment: member.assignment });
  }
  return { team, roster, teamScope: local.length ? ("project" as const) : ("global" as const) };
});

export const resolveTeamRole = Effect.fnUntraced(function* (
  directory: AgentDirectory,
  { teamId, roleId, specialty }: Selection,
) {
  const { team, roster, teamScope } = yield* teamRoster(directory, teamId);
  const matches = roster.filter(({ role }) =>
    roleId !== undefined ? role.id === roleId : role.specialty === specialty,
  );
  const match = matches[0];
  if (!match || matches.length !== 1) {
    return yield* refused(`Expected exactly one ${roleId ?? specialty} in ${team.name}.`);
  }
  const { role, assignment } = match;
  if (!role.model || role.worktree || role.budget !== null) {
    return yield* refused(
      `${role.name} needs a model, no extra worktree and no individual budget.`,
    );
  }
  return { role, model: role.model, assignment, team, teamScope };
});

const binding = Schema.Struct({
  revision: Schema.String,
  workspaceRoot: Schema.String,
  roleId: Schema.String,
  concurrency: Schema.Number,
  parallelism: Schema.Number,
  maxSteps: Schema.Number,
  teamScope: Schema.optionalKey(Schema.Literals(["project", "global"])),
  maxActiveTasks: Schema.optionalKey(Schema.Number),
  workerLimit: Schema.optionalKey(Schema.Number),
});

export const teamAgent = Effect.fn("workflow.teamAgent")(function* <A = string, I = string>(
  name: string,
  options: Selection & Pick<AgentOptions<A, I>, "brief" | "returns" | "timeout">,
) {
  checkOptions(`teamAgent("${name}")`, options, [
    "teamId",
    "roleId",
    "specialty",
    "brief",
    "returns",
    "timeout",
  ]);
  const { projectId, runId, teamSteps } = yield* RunContext;
  const agents = yield* WorkflowAgents;
  const { directory } = agents;
  if (!projectId || !directory) return yield* stop("Saved teams require a project workflow.");
  const { teamId, roleId, specialty, brief, returns, timeout } = options;
  if ((roleId === undefined) === (specialty === undefined)) {
    return yield* stop("Specify exactly one roleId or specialty.");
  }
  const selection: Selection = roleId === undefined ? { teamId, specialty } : { teamId, roleId };
  const bound = yield* step.try(
    `${name}:team`,
    { returns: binding },
    Effect.gen(function* () {
      const current = yield* directory(projectId);
      const { role, team, teamScope } = yield* resolveTeamRole(current.directory, selection);
      return {
        revision: current.directory.revision,
        workspaceRoot: current.workspaceRoot,
        roleId: role.id,
        concurrency: role.concurrency,
        parallelism: team.strategy === "sequence" || team.maxCostUsd ? 1 : team.parallelism,
        maxSteps: team.maxSteps,
        teamScope,
        maxActiveTasks: team.maxActiveTasks ?? 2,
        workerLimit: team.workerLimit ?? 6,
      };
    }),
  );
  if (bound.outcome === "failed") return yield* stop(bound.reason);
  const plan = bound.value;
  const previous = teamSteps.get(teamId);
  if (previous && previous.revision !== plan.revision)
    return yield* stop("Team directory changed.");
  const count = (previous?.count ?? 0) + 1;
  if (count > plan.maxSteps) return yield* stop("Team step budget exhausted.");
  teamSteps.set(teamId, { revision: plan.revision, count });
  const guarded = WorkflowAgents.of({
    ...agents,
    start: Effect.fnUntraced(function* (input) {
      const current = yield* directory(projectId);
      if (
        current.workspaceRoot !== plan.workspaceRoot ||
        current.directory.revision !== plan.revision
      ) {
        return yield* refused("Team directory changed. Start a new run.");
      }
      const { role, model, assignment, team } = yield* resolveTeamRole(
        current.directory,
        selection,
      );
      if (role.id !== plan.roleId) return yield* refused("Team role changed.");
      if (
        team.maxCostUsd !== undefined &&
        (!agents.checkTeamBudget || !(yield* agents.checkTeamBudget(runId, team.maxCostUsd)))
      ) {
        return yield* refused("Team cost budget unavailable or exhausted.");
      }
      return yield* agents.start({
        ...input,
        managedTeam: true,
        project: projectId,
        model,
        launch: { runtimeMode: "approval-required", workspace: { type: "root" } },
        title: `${role.name} · ${name}`.slice(0, 100),
        prompt: [
          taskSkillPrompt(role.skills),
          sanitizeLinkedPrompt(role.instructions).text,
          sanitizeLinkedPrompt(assignment).text,
          input.prompt,
          "Do not start additional agents.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      });
    }),
  });
  const capacity = teamCapacity(projectId, plan.teamScope, { ...plan, id: teamId });
  const work = agent
    .try<A, I>(name, {
      brief,
      ...(returns === undefined ? {} : { returns }),
      ...(timeout === undefined ? {} : { timeout }),
    })
    .pipe(
      Effect.provideService(WorkflowAgents, guarded),
      Effect.provideService(SingleAgentTurn, true),
    );
  const result = yield* within(
    `workflow-team:${runId}:${teamId}`,
    { limit: plan.parallelism },
    capacity.task(capacity.worker(plan.roleId, plan.concurrency, work)),
  );
  if (result.outcome === "failed") return yield* stop(result.reason);
  return { value: result.value, thread: result.thread };
});
