import { TaskTeamInput, type TaskParticipant } from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { checkOptions } from "./options.ts";
import { savedTeam } from "./SavedTeam.ts";
import { claim, journaled, RunContext, stop, within } from "./workflow.ts";
import { TeamStepPrefix } from "./workflowAgent.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import { teamRoster } from "./workflowTeam.ts";

const snapshot = Schema.Union([
  Schema.Struct({ input: TaskTeamInput, workspaceRoot: Schema.String, revision: Schema.String }),
  Schema.Struct({ problem: Schema.String }),
]);
const validInput = Schema.is(TaskTeamInput);
const decodeVerdict = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ accepted: Schema.NullOr(Schema.Boolean) })),
);
const marker = "\nCOX_TEAM_RESULT:";

const prepare = Effect.fnUntraced(function* (
  directory: NonNullable<WorkflowAgents["Service"]["directory"]>,
  projectId: string,
  teamId: string,
  brief: string,
) {
  const current = yield* directory(projectId);
  const { team, roster, teamScope } = yield* teamRoster(current.directory, teamId);
  if (team.nativeParallel) {
    return yield* new WorkflowAgentError({
      reason: "Disable native parallel helpers before using this team in a workflow.",
    });
  }
  const participants: TaskParticipant[] = [];
  let lead: TaskParticipant | null = null;
  for (const { role, assignment } of roster) {
    if (!role.model || role.budget !== null) {
      return yield* new WorkflowAgentError({
        reason: `${role.name} needs a saved model and no individual token budget.`,
      });
    }
    const member: TaskParticipant = {
      id: role.id,
      name: role.name,
      model: role.model,
      ...(role.fallbacks ? { fallbacks: role.fallbacks } : {}),
      ...(role.specialty ? { specialty: role.specialty } : {}),
      skills: role.skills,
      role: sanitizeLinkedPrompt(role.instructions).text,
      assignment: sanitizeLinkedPrompt(assignment).text,
      concurrency: role.concurrency,
      worktree: role.worktree,
      runtimeMode: "approval-required",
    };
    if (role.id === team.leadId) lead = member;
    else participants.push(member);
  }
  const input = {
    projectId,
    taskId: SecureRandom.uuidV4Unsafe(),
    team,
    teamScope,
    title: team.name,
    brief,
    mode: team.strategy === "sequence" ? "sequence" : "parallel",
    lead,
    participants,
    maxSteps: team.maxSteps,
    parallelism: team.parallelism,
    ...(team.maxCostUsd === undefined ? {} : { maxCostUsd: team.maxCostUsd }),
  };
  if (!validInput(input)) {
    return yield* new WorkflowAgentError({ reason: "Invalid saved team or brief." });
  }
  return { input, workspaceRoot: current.workspaceRoot, revision: current.directory.revision };
});

export const runTeam = Effect.fn("workflow.runTeam")(function* (
  name: string,
  options: { readonly teamId: string; readonly brief: string },
) {
  checkOptions(`runTeam("${name}")`, options, ["teamId", "brief"]);
  const context = yield* RunContext;
  const { projectId, runId, teamSteps, store } = context;
  const agents = yield* WorkflowAgents;
  const { directory } = agents;
  if (!projectId || !directory) return yield* stop("Saved teams require a project workflow.");
  if (yield* TeamStepPrefix) return yield* stop("Nested team calls are not supported.");
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(name)) {
    return yield* stop("Team step names require 1–80 letters, digits, hyphens or underscores.");
  }
  const { teamId, brief } = options;
  yield* claim(name);
  const bound = yield* journaled(
    context,
    name,
    `team/${name}`,
    snapshot,
    Effect.gen(function* () {
      yield* store.stepStarted(runId, name, "step");
      const result = yield* prepare(directory, projectId, teamId, brief).pipe(
        Effect.catch((error) => Effect.succeed({ problem: error.reason })),
      );
      if ("problem" in result) yield* store.stepEnded(runId, name, "failed", result.problem);
      else yield* store.stepEnded(runId, name, "completed", result.input.title);
      return result;
    }),
  ).pipe(Effect.orDie);
  if ("problem" in bound) return yield* stop(bound.problem);
  const { input, revision, workspaceRoot } = bound;
  const team = input.team;
  if (!team || team.id !== teamId || input.projectId !== projectId) {
    return yield* stop("Saved team binding does not match this workflow.");
  }
  const guarded = WorkflowAgents.of({
    ...agents,
    start: Effect.fnUntraced(function* (request) {
      const current = yield* directory(projectId);
      if (current.workspaceRoot !== workspaceRoot || current.directory.revision !== revision) {
        return yield* new WorkflowAgentError({
          reason: "Team directory changed. Start a new run.",
        });
      }
      return yield* agents.start(request);
    }),
  });
  const prefix = `@team:${name}:`;
  return yield* within(
    `workflow-team:${runId}:${teamId}`,
    { limit: 1 },
    Effect.gen(function* () {
      const previous = teamSteps.get(teamId);
      if (previous && previous.revision !== revision) return yield* stop("Team directory changed.");
      const spent = previous?.count ?? 0;
      const maxSteps = team.maxSteps - spent;
      if (maxSteps < team.members.length + (team.leadId ? 2 : 0)) {
        return yield* stop("Team step budget exhausted.");
      }
      teamSteps.set(teamId, { revision, count: team.maxSteps });
      const report = yield* savedTeam(
        { ...input, maxSteps, team: { ...team, maxSteps } },
        guarded,
      ).pipe(Effect.provideService(TeamStepPrefix, prefix));
      const used = [...context.names].filter((step) => step.startsWith(prefix)).length;
      teamSteps.set(teamId, { revision, count: spent + used });
      const at = report.lastIndexOf(marker);
      if (at < 0) return yield* stop("Missing team verdict.");
      const { accepted } = yield* decodeVerdict(report.slice(at + marker.length)).pipe(
        Effect.catch(() => stop("Invalid team verdict.")),
      );
      return { value: report.slice(0, at), accepted };
    }),
  );
});
