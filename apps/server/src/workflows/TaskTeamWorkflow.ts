import { TASK_TEAM_WORKFLOW, TaskTeamInput, type TaskParticipant } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RunContext, title, within, workflow, WorkflowStop } from "./workflow.ts";
import { agent, SingleAgentTurn } from "./workflowAgent.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import { managedTeam } from "./ManagedTeam.ts";
import { savedTeam } from "./SavedTeam.ts";
import { taskRoleOptions } from "./TaskRoleAgent.ts";
import { followThrough } from "./FollowThrough.ts";

const fingerprint = "cox-task-team-v1";

class TaskFiles {
  readonly projectId: TaskTeamInput["projectId"];
  readonly taskId: string;
  readonly ids: readonly string[];

  constructor(team: TaskTeamInput, ids: readonly string[]) {
    this.projectId = team.projectId;
    this.taskId = team.taskId;
    this.ids = ids;
  }
}

export type TaskFileSelection = TaskFiles;
export const isTaskFileSelection = (value: unknown): value is TaskFiles =>
  value instanceof TaskFiles;

export const taskTeamWorkflow = {
  ...workflow(
    TASK_TEAM_WORKFLOW,
    {
      version: 1,
      payload: TaskTeamInput,
      returns: Schema.String,
      resumeAfter: [],
      phases: ["Plan", "Work", "Review"],
      stepPhases: {
        plan: "Plan",
        ...Object.fromEntries(
          Array.from({ length: 24 }, (_, i) => [
            [`work-${i + 1}`, "Work"],
            [`redo-work-${i + 1}`, "Review"],
            [`owner-${i + 1}`, "Work"],
            [`verify-${i + 1}`, "Review"],
          ]).flat(),
        ),
        review: "Review",
      },
    },
    (team) =>
      Effect.gen(function* () {
        const agents = yield* WorkflowAgents;
        let roleAgents = agents;
        if (team.consultation) {
          if (
            team.recipe ||
            (team.attachmentIds?.length && !team.team) ||
            (!team.team && (team.lead || team.participants.length !== 1))
          ) {
            return yield* new WorkflowStop({ reason: "Consult one role or a saved team only." });
          }
          roleAgents = {
            ...agents,
            start: (input) => agents.start({ ...input, managedTeam: true }),
          };
        }
        if (team.attachmentIds?.length) {
          const context = yield* RunContext;
          const saved = yield* context.store.run(context.runId);
          if (
            saved?.checkpoint_fingerprint !== fingerprint ||
            saved.workflow !== TASK_TEAM_WORKFLOW
          )
            return yield* new WorkflowStop({ reason: "Start a task team from its task." });
          const taskFiles = new TaskFiles(team, team.attachmentIds);
          roleAgents = {
            ...agents,
            start: (input) => agents.start(input.thread ? input : { ...input, taskFiles }),
          };
        }
        yield* title(team.title);
        if (team.followThrough) return yield* followThrough(team, roleAgents);
        if (team.team) return yield* savedTeam(team, roleAgents);
        if (team.recipe) return yield* managedTeam(team, roleAgents);
        const run = (step: string, member: TaskParticipant, job: string, evidence: string) =>
          within(
            `task-role:${team.projectId}:${member.id}`,
            { limit: member.concurrency },
            agent(step, taskRoleOptions(team, member, { job, evidence })).pipe(
              Effect.provideService(WorkflowAgents, roleAgents),
              Effect.provideService(
                SingleAgentTurn,
                team.consultation === true || (!team.lead && team.participants.length === 1),
              ),
            ),
          );
        const plan = team.lead
          ? (yield* run(
              "plan",
              team.lead,
              `Plan the work for these roles; do not implement. ${team.participants.map((p) => `${p.name}: ${p.assignment}`).join("; ")}`,
              "",
            )).value
          : "";
        const work = (member: TaskParticipant, index: number, prior: string) =>
          Effect.map(
            run(
              `work-${index + 1}`,
              member,
              member.assignment || member.role || team.brief,
              [plan, prior].filter(Boolean).join("\n\n"),
            ),
            (result) =>
              `${member.name} (${result.thread.threadId})\n${result.value.slice(0, 8000)}`,
          );
        const results: string[] = [];
        if (team.mode === "parallel") {
          results.push(
            ...(yield* Effect.forEach(team.participants, (member, i) => work(member, i, ""), {
              concurrency: team.participants.length,
            })),
          );
        } else {
          for (const [i, member] of team.participants.entries()) {
            results.push(yield* work(member, i, results.join("\n\n")));
          }
        }
        const output = results.join("\n\n");
        return team.lead
          ? (yield* run(
              "review",
              team.lead,
              "Summarize the evidence, conflicts and remaining risks. Do not implement.",
              output,
            )).value
          : output;
      }),
  ),
  fingerprint,
};
