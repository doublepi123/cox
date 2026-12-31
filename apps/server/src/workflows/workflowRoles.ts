import { ModelSelection, TaskRole, TaskSpecialty } from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RunContext, step } from "./workflow.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";

const roster = Schema.Struct({
  projectId: Schema.String,
  workspaceRoot: Schema.String,
  revision: Schema.String,
  members: Schema.Array(
    Schema.Struct({
      specialty: TaskSpecialty,
      id: TaskRole.fields.id,
      name: TaskRole.fields.name,
      model: ModelSelection,
      runtimeMode: TaskRole.fields.runtimeMode,
      concurrency: TaskRole.fields.concurrency,
      brief: Schema.String,
    }),
  ),
});

export const agents = Effect.fn("workflow.agents")(function* (
  name: string,
  specialties: readonly TaskSpecialty[],
) {
  const { projectId, supervisedModels } = yield* RunContext;
  const { directory } = yield* WorkflowAgents;
  const selection = yield* step.try(
    name,
    { returns: roster },
    Effect.gen(function* () {
      if (!projectId || !directory) {
        return yield* new WorkflowAgentError({
          reason: "Agents require a registered project workflow.",
        });
      }
      if (!specialties.length || new Set(specialties).size !== specialties.length) {
        return yield* new WorkflowAgentError({ reason: "Expected distinct agent specialties." });
      }
      const {
        workspaceRoot,
        directory: { local, globals, revision },
      } = yield* directory(projectId);
      const members = [];
      for (const specialty of specialties) {
        const matches = local.filter((role) => role.specialty === specialty);
        const choices = matches.length
          ? matches
          : globals.filter((role) => role.specialty === specialty);
        const role = choices[0];
        if (choices.length !== 1 || !role?.model || role.worktree || role.budget !== null) {
          return yield* new WorkflowAgentError({
            reason: `Configure exactly one ${specialty} agent with a model, no extra worktree and no individual budget.`,
          });
        }
        members.push({
          specialty,
          id: role.id,
          name: role.name,
          model: role.model,
          runtimeMode: role.runtimeMode,
          concurrency: role.concurrency,
          brief: [taskSkillPrompt(role.skills), sanitizeLinkedPrompt(role.instructions).text]
            .filter(Boolean)
            .join("\n\n"),
        });
      }
      return { projectId, workspaceRoot, revision, members };
    }),
  );
  if (selection.outcome === "done" && selection.value.projectId === projectId) {
    for (const member of selection.value.members) {
      if (member.runtimeMode === "approval-required") {
        supervisedModels.set(member.model, structuredClone(member.model));
      }
    }
  }
  return selection;
});
