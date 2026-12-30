import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  type TaskParticipant,
  type TaskSpecialty,
  type TaskTeamInput,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { taskTeamReady } from "../project/KnowledgeAccess.ts";
import {
  readAgentDirectory,
  readKnowledge,
  writeAgentDirectory,
  writeKnowledge,
} from "../project/ProjectKnowledge.ts";
import { reviewedTeamRun, teamExperience } from "../project/TeamLessons.ts";
import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";

type Delivery = WorkflowRun & { readonly steps: readonly WorkflowStep[] };

export function teamDeliveryCase(
  run: (input: TaskTeamInput, provider: WorkflowAgents["Service"]) => Effect.Effect<Delivery>,
) {
  it.effect(
    "delivers a file correction through saved roles, independent recheck and knowledge reuse",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const file = path.join(root, "routes.txt");
        yield* fs.writeFileString(file, "/api\r\n/api\r\n/home\r\n");
        const scope = {
          projectId: ProjectId.make("routes"),
          stateDir: path.join(root, "state"),
          workspaceRoot: root,
        };
        const before = yield* Effect.promise(() => readKnowledge(scope));
        const fields = { kind: "todo", title: "Normalize routes and remove duplicates" } as const;
        const created = yield* Effect.promise(() =>
          writeKnowledge(scope, before.revision, { type: "create", fields }, "user"),
        );
        const task = created.entries.find((entry) => entry.kind === "todo");
        assert.isDefined(task);
        const roles: TaskSpecialty[] = ["orchestrator", "engineer", "reviewer", "qa"];
        const directory = yield* Effect.promise(() => readAgentDirectory(scope.stateDir));
        let revision = directory.revision;
        for (const [index, specialty] of roles.entries()) {
          const updated = yield* Effect.promise(() =>
            writeAgentDirectory(scope.stateDir, {
              revision,
              scope: "global",
              change: {
                type: "save",
                role: {
                  id: `9c7dc24c-190a-45dc-bb54-02e41b6b3c8${index}`,
                  name: specialty,
                  specialty,
                  instructions: specialty,
                  skills: "all",
                  model: { instanceId: ProviderInstanceId.make("local"), model: specialty },
                  runtimeMode: "approval-required",
                  worktree: false,
                  concurrency: 1,
                  budget: null,
                  shortcuts: [],
                },
              },
            }),
          );
          revision = updated.revision;
        }
        const data = yield* Effect.promise(() => readKnowledge(scope));
        const [lead, ...participants] = (data.globalTaskRoles ?? []).map(
          (member): TaskParticipant => {
            const {
              instructions,
              model,
              id,
              name,
              skills,
              runtimeMode,
              worktree,
              concurrency,
              specialty,
            } = member;
            if (!model || !specialty) throw new Error("Missing saved team profile");
            return {
              id,
              model,
              name,
              skills,
              runtimeMode,
              worktree,
              concurrency,
              specialty,
              role: instructions,
              assignment: "",
            };
          },
        );
        const team: TaskTeamInput = {
          recipe: "standard",
          mode: "sequence",
          lead: lead ?? null,
          participants,
          taskId: task.id,
          projectId: scope.projectId,
          title: fields.title,
          brief: file,
        };
        assert.isTrue(taskTeamReady(data, team, data.revision));
        const results = new Map<string, AgentResult>();
        const provider = WorkflowAgents.of({
          start: Effect.fnUntraced(function* (call) {
            const step = call.origin.step;
            const contents = yield* fs.readFileString(file);
            const model = call.model?.model;
            const response = { ending: "completed", detail: "", reply: contents } as const;
            if (model === "engineer") {
              const lines = contents.replaceAll("\r", "").trim().split("\n");
              const corrected = call.prompt.includes("Duplicate route detected")
                ? [...new Set(lines)]
                : lines;
              yield* fs.writeFileString(file, `${corrected.join("\n")}\n`);
              results.set(step, response);
            } else if (model === "reviewer" || model === "qa") {
              const valid =
                model === "reviewer" ? !contents.includes("\r") : contents === "/api\n/home\n";
              results.set(step, {
                ...response,
                output: {
                  verdict: valid ? "pass" : "changes",
                  evidence: valid ? `${model}: routes.txt checked` : "Duplicate route detected",
                  lesson: "Normalize line endings before deduplicating routes.",
                },
              });
            } else if (step === "plan") {
              results.set(step, { ...response, output: { plan: fields.title, specialistIds: [] } });
            } else results.set(step, response);
            return { threadId: `local-${step}`, turnId: step };
          }, Effect.orDie),
          result: Effect.fnUntraced(function* (turn) {
            const result = results.get(turn.turnId);
            if (!result) return yield* Effect.die("No local execution");
            return result;
          }),
          interrupt: Effect.fn("Delivery.interrupt")(() => Effect.succeed("ended" as const)),
        });
        const delivery = yield* run(team, provider);
        assert.equal(delivery.status, "completed", delivery.detail ?? "");
        assert.equal(yield* fs.readFileString(file), "/api\n/home\n");
        assert.isTrue(results.has("redo-work-3"));
        const linked = yield* Effect.promise(() =>
          writeKnowledge(
            scope,
            data.revision,
            {
              type: "task",
              id: team.taskId,
              action: "run",
              runId: delivery.runId,
              title: team.title,
            },
            "user",
          ),
        );
        const verified = reviewedTeamRun({ run: delivery, steps: delivery.steps, references: [] });
        yield* Effect.promise(() =>
          writeKnowledge(
            scope,
            linked.revision,
            {
              type: "update",
              id: team.taskId,
              fields: { ...fields, done: true },
            },
            "user",
            verified,
          ),
        );
        const accepted = yield* Effect.promise(() => readKnowledge(scope));
        assert.include(
          teamExperience(accepted, {
            ...team,
            taskId: "95a30272-8049-4ab3-a8cb-95327efeeab8",
            title: "Normalize routes",
          }),
          "Normalize line endings before deduplicating routes.",
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
}
