import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  AuthSourceControlWriteScope,
  clientRpcRequiredScopes,
  WS_METHODS,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type Project,
  type TaskRole,
  type WorkflowStudioEntry,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as WorkflowStudio from "./WorkflowStudio.ts";
import * as Workflows from "./Workflows.ts";
import type { WorkflowDefinition } from "./workflow.ts";

const releaseSource = (description: string) => `Cox.workflow(
  "release",
  {
    version: 2,
    payload: Schema.Struct({ target: Schema.String, dryRun: Schema.Boolean }),
    returns: Schema.Struct({
      target: Schema.String,
      dryRun: Schema.Boolean,
      approved: Schema.Boolean,
    }),
    phases: ["Prepare", "Approve"],
    stepPhases: { deploy: "Prepare", approve: "Approve" },
    description: ${JSON.stringify(description)},
  },
  (payload, run) =>
    Effect.gen(function* () {
      yield* Cox.log("start", \`Preparing \${payload.target}\`);
      const deployed = yield* Cox.step(
        "deploy",
        { returns: Schema.String, retry: { times: 0 } },
        Effect.gen(function* () {
          const tries = yield* Cox.store
            .entry(\`release/deploy-tries/\${run.id}\`, Schema.Number)
            .update((seen) => Option.getOrElse(seen, () => 0) + 1);
          if (Option.contains(tries, 1)) {
            return yield* Effect.fail("the deploy gate is locked");
          }
          return \`\${payload.target} ready\`;
        }),
      );
      yield* Cox.log("deployed", deployed);
      const answer = yield* Cox.ask("approve", {
        title: \`Approve \${payload.target}?\`,
        choices: ["yes", "no"],
      });
      if (Option.isNone(answer) || answer.value.choice !== "yes") {
        return yield* Cox.stop("the release was not approved");
      }
      yield* Cox.log("approved", \`\${deployed} approved\`);
      return { target: payload.target, dryRun: payload.dryRun, approved: true };
    }),
);
`;

const heartbeatSource = `Cox.workflow(
  "heartbeat",
  {
    version: 1,
    payload: Cox.Tick,
    returns: Schema.String,
    triggers: [Cox.every("1 hour")],
    description: "Records the time a scheduled run was due.",
  },
  (tick) => Effect.succeed(tick.scheduledAt),
);
`;

const projectHelperSource = (label: string) => `export const label = ${JSON.stringify(label)};\n`;

const projectWorkflowSource = `import { label } from "./lib/label.ts";
Cox.workflow(
  "projected",
  {
    version: 1,
    payload: Schema.Struct({}),
    returns: Schema.String,
    description: "Reports the reviewed helper value.",
  },
  () => Effect.succeed(label),
);
`;

const savedProjectWorkflowSource = (description: string) => `import { label } from "./lib/label.ts";
Cox.workflow(
  "projected",
  {
    version: 1,
    payload: Cox.Tick,
    returns: Schema.String,
    triggers: [Cox.every("1 hour")],
    description: ${JSON.stringify(description)},
  },
  () => Effect.succeed(label),
);
`;

type StudioServices =
  | Workflows.Workflows
  | WorkflowRuntime.WorkflowDefinitions
  | ProjectService.ProjectService
  | ProjectionStore.ProjectionStoreV2
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path;

interface StudioFiles {
  readonly agents?: WorkflowAgents["Service"];
  readonly globalFiles?: Readonly<Record<string, string>> | undefined;
  readonly projectFiles?: Readonly<Record<string, string>> | undefined;
  readonly threads?: Readonly<Record<string, "active" | "archived" | "deleted">> | undefined;
}

interface StudioHarness {
  readonly home: string;
  readonly globalDirectory: string;
  readonly projectRoot: string;
  readonly projectDirectory: string;
  readonly projectId: ProjectId;
}

const writeFiles = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  files: Readonly<Record<string, string>>,
) =>
  Effect.forEach(
    Object.entries(files),
    ([file, source]) => {
      const target = path.join(root, file);
      return fileSystem
        .makeDirectory(path.dirname(target), { recursive: true })
        .pipe(Effect.andThen(fileSystem.writeFileString(target, source)));
    },
    { discard: true },
  );

const seedThreads = (
  store: ProjectionStore.ProjectionStoreV2["Service"],
  threads: Readonly<Record<string, "active" | "archived" | "deleted">>,
) =>
  Effect.forEach(
    Object.entries(threads),
    ([id, state]) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(id);
        const now = DateTime.makeUnsafe("2026-12-01T00:00:00Z");
        const providerInstanceId = ProviderInstanceId.make("codex");
        const thread = {
          createdBy: "user" as const,
          creationSource: "web" as const,
          id: threadId,
          projectId: ProjectId.make("project-1"),
          title: `Thread ${id}`,
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: state === "archived" ? now : null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        yield* store.apply({
          id: EventId.make(`event:studio:${id}:created`),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: thread,
        });
        if (state === "deleted") {
          yield* store.apply({
            id: EventId.make(`event:studio:${id}:deleted`),
            type: "thread.deleted",
            threadId,
            occurredAt: now,
            payload: { ...thread, deletedAt: now },
          });
        }
      }),
    { discard: true },
  );

const projectService = (project: Project) =>
  ProjectService.ProjectService.of({
    create: () => Effect.die("Project creation is not used by the workflow studio test."),
    bootstrap: () => Effect.die("Project bootstrap is not used by the workflow studio test."),
    update: () => Effect.die("Project update is not used by the workflow studio test."),
    delete: () => Effect.die("Project deletion is not used by the workflow studio test."),
    getById: (projectId) =>
      projectId === project.id ? Effect.succeedSome(project) : Effect.succeedNone,
    getByWorkspaceRoot: (workspaceRoot) =>
      workspaceRoot === project.workspaceRoot ? Effect.succeedSome(project) : Effect.succeedNone,
    workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
    snapshot: Effect.die("Project snapshot is not used by the workflow studio test."),
    listPage: () => Effect.die("Project listing is not used by the workflow studio test."),
    getShell: () => Effect.die("Project shell is not used by the workflow studio test."),
    listShells: () => Effect.die("Project shells are not used by the workflow studio test."),
    topologyRevision: Effect.succeed(0),
  });

const withStudio = <A, E>(
  options: StudioFiles,
  use: (harness: StudioHarness) => Effect.Effect<A, E, StudioServices>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cox-workflow-studio-" });
    const globalDirectory = path.join(home, "workflows");
    const projectRoot = path.join(home, "project");
    const projectDirectory = path.join(projectRoot, ".cox", "workflows");
    yield* fileSystem.makeDirectory(globalDirectory, { recursive: true });
    yield* fileSystem.makeDirectory(projectDirectory, { recursive: true });
    yield* writeFiles(fileSystem, path, globalDirectory, options.globalFiles ?? {});
    yield* writeFiles(fileSystem, path, projectDirectory, options.projectFiles ?? {});

    const projectId = ProjectId.make("project-1");
    const project: Project = {
      id: projectId,
      title: "Project",
      workspaceRoot: projectRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
    };
    const projects = Layer.succeed(ProjectService.ProjectService, projectService(project));
    const threads = options.threads ?? {};
    const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
    const storage = Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL;`;
        yield* sql`PRAGMA synchronous = NORMAL;`;
        yield* runMigrations();
      }),
    ).pipe(Layer.provideMerge(database));
    const projections = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        yield* seedThreads(store, threads);
        return store;
      }),
    ).pipe(Layer.provide(ProjectionStore.layer));
    const runtime = Layer.effectContext(
      WorkflowRuntime.make(
        Effect.succeed((definitions: ReadonlyArray<WorkflowDefinition>) =>
          WorkflowEngine.layer(WorkflowEngine.withTaskTeam(definitions)),
        ),
        globalDirectory,
        Effect.succeed(true),
      ),
    );
    const agents = Layer.succeed(
      WorkflowAgents,
      options.agents ??
        WorkflowAgents.of({
          start: (input) =>
            Effect.fail(
              new WorkflowAgentError({
                reason: `Agent step ${input.key} is not used by the workflow studio test.`,
              }),
            ),
          result: () =>
            Effect.fail(
              new WorkflowAgentError({
                reason: "Agent results are not used by the workflow studio test.",
              }),
            ),
          interrupt: () => Effect.succeed("ended"),
        }),
    );
    const stack = Layer.mergeAll(runtime, projects, projections).pipe(
      Layer.provideMerge(Layer.mergeAll(storage, NodeCrypto.layer, agents)),
    );
    const harness: StudioHarness = {
      home,
      globalDirectory,
      projectRoot,
      projectDirectory,
      projectId,
    };
    return yield* Effect.provide(use(harness), stack);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const entryNamed = (
  entries: ReadonlyArray<WorkflowStudioEntry> | undefined,
  name: string,
): WorkflowStudioEntry => {
  const entry = entries?.find((candidate) => candidate.name === name);
  assert.isDefined(entry);
  return entry!;
};

const ticking = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.forever(TestClock.adjust("1 second")));

it.effect(
  "a team follows exactly one explicitly ordered project run and reports its actual outcome",
  () => {
    const calls: string[] = [];
    const teamId = "33333333-3333-4333-8333-333333333333";
    const workerId = "11111111-1111-4111-8111-111111111111";
    const leaderId = "22222222-2222-4222-8222-222222222222";
    const profile = {
      id: teamId,
      name: "Delivery",
      leadId: leaderId,
      description: "",
      maxActiveTasks: 1,
      isDefault: false,
      nativeParallel: false,
      strategy: "adaptive" as const,
      parallelism: 1,
      maxSteps: 5,
      members: [{ roleId: workerId, assignment: "Check", required: true }],
    };
    const model = { instanceId: ProviderInstanceId.make("fixture"), model: "fixture" };
    const member = {
      id: workerId,
      name: "Worker",
      role: "Check",
      assignment: "Check",
      skills: [],
      worktree: false,
      concurrency: 1,
      model,
      runtimeMode: "full-access" as const,
    };
    const lead = { ...member, id: leaderId, name: "Lead", assignment: "" };
    return withStudio(
      {
        agents: WorkflowAgents.of({
          directory: () =>
            Effect.succeed({
              workspaceRoot: "/fixture",
              directory: {
                revision: "one",
                teams: [profile],
                globals: [],
                local: [member, lead].map((role) => ({
                  ...role,
                  instructions: role.role,
                  budget: null,
                  shortcuts: [],
                })),
              },
            }),
          start: ({ origin }) =>
            Effect.sync(() => {
              calls.push(origin.step);
              return { threadId: `leader-${origin.step}`, turnId: origin.step };
            }),
          result: ({ turnId }) =>
            Effect.succeed({
              ending: "completed",
              reply: "Leader synthesis",
              detail: "",
              ...(turnId === "plan"
                ? { output: { items: [], workflow: "projected", reason: "Project check" } }
                : {}),
            }),
          interrupt: () => Effect.succeed("ended"),
        }),
        projectFiles: {
          "projected.mjs": `Cox.workflow("projected", {
      version: 1, payload: Schema.Struct({ brief: Schema.String })
    }, (input, run) => Effect.gen(function*(){
      yield* Cox.teamAgent("inspect", {teamId:"${teamId}",roleId:"${workerId}",brief:input.brief});
      if (input.brief === "unconfirmed") return { report: "Success" };
      return { outcome: input.brief === "blocked" ? "blocked" : "success", reason: input.brief, origin: run.origin };
    }));`,
        },
      },
      ({ projectId, projectDirectory }) =>
        ticking(
          Effect.gen(function* () {
            const studio = WorkflowStudio.workflowStudio;
            const workflows = yield* Workflows.Workflows;
            const file = (yield* studio({ action: "project", projectId })).files?.[0];
            assert.isDefined(file);
            yield* studio({
              action: "trust",
              enabled: true,
              projectId,
              file: "projected.mjs",
              fingerprint: file.fingerprint,
            });
            const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "projected");
            const team = {
              projectId,
              taskId: member.id,
              title: "Check",
              brief: "Inspect",
              lead,
              participants: [member],
              mode: "parallel" as const,
              maxSteps: 5,
              parallelism: 1,
              team: profile,
            };
            const request = {
              action: "taskTeam" as const,
              team,
              key: member.id,
              revision: "one",
              workflowStart: {
                name: entry.name,
                version: entry.version,
                fingerprint: entry.fingerprint,
                input: { brief: "checked" },
                mode: "run" as const,
              },
            };
            assert.include(
              clientRpcRequiredScopes(WS_METHODS.workflowsStudio, request),
              AuthSourceControlWriteScope,
            );
            const settle = (id: string) =>
              workflows.waitFor(id, (run) => run.endedAt !== null || run.status === "paused");
            const { runId } = yield* studio(request);
            assert.isDefined(runId);
            const ended = yield* settle(runId);
            assert.equal(ended.status, "completed", ended.detail ?? "");
            assert.include(String(ended.result), "Leader synthesis");
            assert.equal((yield* studio(request)).runId, runId);
            const detail = yield* workflows.get(runId);
            assert.lengthOf(detail.children ?? [], 1);
            const launched = detail.children?.[0];
            assert.isDefined(launched);
            assert.deepInclude(launched, { parentRunId: runId, workflow: "projected" });
            assert.deepEqual(launched.result, {
              outcome: "success",
              reason: "checked",
              origin: "studio",
            });
            assert.deepEqual(
              detail.steps.find((step) => step.name === "ordered-workflow/start")?.result,
              { outcome: "done", value: launched.runId },
            );
            assert.deepEqual(calls, ["plan", "inspect", "review"]);
            const rejected = yield* studio({
              ...request,
              key: lead.id,
              workflowStart: { ...request.workflowStart, input: { brief: "blocked" } },
            });
            assert.isDefined(rejected.runId);
            const failure = yield* settle(rejected.runId);
            assert.equal(failure.status, "stopped");
            assert.include(failure.detail ?? "", "blocked");
            const bad = { ...request, key: team.team.id };
            for (const invalid of [
              { ...bad, intent: "review" as const },
              { ...bad, workflowStart: { ...bad.workflowStart, fingerprint: "expired" } },
              { ...bad, team: { ...team, projectId: ProjectId.make("wrong") } },
              {
                ...bad,
                team: { ...team, lead: { ...lead, runtimeMode: "approval-required" as const } },
              },
              { ...bad, team: { ...team, maxCostUsd: 1 } },
              {
                ...bad,
                team: { ...team, delivery: { workflows: [], order: request.workflowStart } },
              },
            ]) {
              assert.equal((yield* Effect.result(studio(invalid)))._tag, "Failure");
            }
            assert.lengthOf(
              (yield* workflows.list()).filter((r) => r.workflow === "projected"),
              2,
            );
            const unknown = {
              ...request,
              key: "55555555-5555-4555-8555-555555555555",
              workflowStart: { ...request.workflowStart, input: { brief: "unconfirmed" } },
            };
            const receipt = yield* studio(unknown);
            assert.isDefined(receipt.runId);
            const uncertain = yield* settle(receipt.runId);
            assert.equal(uncertain.status, "stopped");
            const child = (yield* workflows.get(receipt.runId)).children?.[0];
            assert.isDefined(child);
            assert.include(uncertain.detail ?? "", `${child.runId} · unconfirmed`);
            assert.equal((yield* studio(unknown)).runId, receipt.runId);
            assert.lengthOf((yield* workflows.get(receipt.runId)).children ?? [], 1);
            const missing = yield* studio({
              ...bad,
              workflowStart: { ...request.workflowStart, input: {} },
            });
            assert.isDefined(missing.runId);
            const handoff = yield* settle(missing.runId);
            assert.deepEqual(handoff.tags, ["team-handoff"]);
            assert.isUndefined((yield* workflows.get(missing.runId)).children);
            const fs = yield* FileSystem.FileSystem;
            yield* fs.writeFileString(`${projectDirectory}/projected.mjs`, "export default [];");
            const changed = yield* studio({
              ...request,
              key: "44444444-4444-4444-8444-444444444444",
            });
            assert.isDefined(changed.runId);
            const expired = yield* settle(changed.runId);
            assert.deepEqual(expired.tags, ["team-handoff"]);
            assert.isUndefined((yield* workflows.get(changed.runId)).children);
          }),
        ),
    );
  },
);

it.effect("trusted workflow resolves its project's Agents once and runs the selected role", () => {
  const role: TaskRole = {
    id: "30cc0179-e4e2-4140-97ca-cde896201666",
    name: "Review",
    specialty: "reviewer",
    model: { instanceId: ProviderInstanceId.make("fixture"), model: "project-review" },
    instructions: "Inspect the candidate.",
    skills: ["check"],
    runtimeMode: "approval-required",
    concurrency: 1,
    budget: null,
    shortcuts: [],
    worktree: false,
  };
  const reads: string[] = [];
  const starts: Parameters<WorkflowAgents["Service"]["start"]>[0][] = [];
  return withStudio(
    {
      agents: {
        directory: (projectId) =>
          Effect.sync(() => {
            reads.push(projectId);
            return {
              workspaceRoot: "/fixture",
              directory: {
                revision: "one",
                local: [role],
                globals: [{ ...role, model: null }],
              },
            };
          }),
        start: (input) =>
          Effect.sync(() => {
            starts.push(input);
            return { threadId: "review-thread", turnId: "review-turn" };
          }),
        result: () => Effect.succeed({ ending: "completed", reply: "verified", detail: "" }),
        interrupt: () => Effect.succeed("ended"),
      },
      projectFiles: {
        "roles.mjs": `Cox.workflow("roles", { version: 1, payload: Schema.Struct({}) }, () => Effect.gen(function* () {
      const selected = yield* Cox.agents("roles", ["reviewer"]);
      if (selected.outcome !== "done") return selected.reason;
      const { members: [member], projectId } = selected.value;
      const reviewed = yield* Cox.within("task-role:" + projectId + ":" + member.id, { limit: member.concurrency },
        Cox.agent.try("review", { project: projectId, model: member.model, brief: member.brief, runtimeMode: member.runtimeMode }));
      const absent = yield* Cox.agents("absent", ["engineer"]);
      return [reviewed.value, absent.outcome];
    }));`,
      },
    },
    ({ projectId }) =>
      ticking(
        Effect.gen(function* () {
          const studio = WorkflowStudio.workflowStudio;
          const listed = yield* studio({ action: "project", projectId });
          yield* studio({
            action: "trust",
            projectId,
            file: "roles.mjs",
            fingerprint: listed.files![0]!.fingerprint,
            enabled: true,
          });
          const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "roles");
          const started = yield* studio({
            action: "start",
            workflow: "roles",
            version: 1,
            key: "agents",
            input: {},
            fingerprint: entry.fingerprint,
          });
          const done = yield* (yield* Workflows.Workflows).waitFor(
            started.runId!,
            (run) => run.status === "completed",
          );
          assert.deepEqual(done.result, ["verified", "failed"]);
          assert.deepEqual(reads, [projectId, projectId]);
          assert.equal(starts.length, 1);
          assert.isTrue(starts[0]?.managedTeam);
          assert.deepEqual(starts[0]?.model, role.model);
          assert.equal(starts[0]?.project, projectId);
          assert.equal(starts[0]?.launch?.runtimeMode, role.runtimeMode);
          assert.include(starts[0]!.prompt, "$check\n\nInspect the candidate.");
        }),
      ),
  );
});

it.effect(
  "binds read-only checks to the selected role without claiming ordinary agents or foreign projects",
  () => {
    const starts: Parameters<WorkflowAgents["Service"]["start"]>[0][] = [];
    const role: TaskRole = {
      id: "ce673502-976d-4171-93ce-214e9ae81708",
      name: "Inspector",
      specialty: "explorer",
      model: { instanceId: ProviderInstanceId.make("codex"), model: "check" },
      instructions: "Inspect Git status.",
      skills: [],
      runtimeMode: "approval-required",
      concurrency: 2,
      budget: null,
      shortcuts: [],
      worktree: false,
    };
    return withStudio(
      {
        agents: {
          directory: () =>
            Effect.succeed({
              workspaceRoot: "/fixture",
              directory: { revision: "one", local: [role], globals: [] },
            }),
          start: (input) =>
            Effect.sync(() => {
              starts.push(input);
              return { threadId: input.origin.step, turnId: input.key };
            }),
          result: () => Effect.succeed({ ending: "completed", reply: "checked", detail: "" }),
          interrupt: () => Effect.succeed("ended"),
        },
        projectFiles: {
          "checks.mjs": `Cox.workflow("checks", { version: 1, payload: Schema.Struct({}) }, () => Effect.gen(function* () {
          const selected = yield* Cox.agents("roles", ["explorer"]);
          if (selected.outcome !== "done") return selected.reason;
          const { members: [member], projectId } = selected.value;
          const pool = "task-role:" + projectId + ":" + member.id;
          const input = { project: projectId, model: member.model, brief: member.brief, runtimeMode: member.runtimeMode };
          const checks = yield* Effect.all(["t3","omo"].map(name =>
            Cox.within(pool, { limit: member.concurrency }, Cox.agent.try(name, input))
          ), { concurrency: 2 });
          const ordinary = yield* Cox.agent("manual", { ...input, model: { ...member.model } });
          const other = yield* Cox.agent.try("other", { ...input, project: "another-project" });
          const override = yield* Cox.agent.try("elevated", { ...input, runtimeMode: "full-access" });
          const remote = yield* Cox.agent.try("remote", { ...input, environment: "elsewhere" });
          const isolated = yield* Cox.agent.try("isolated", { ...input, workspace: { type: "worktree" } });
          const resumed = yield* Cox.agent.try("more", { thread: checks[0].thread, brief: "Read again" });
          const direct = yield* Cox.agent("direct", { project: projectId, model: member.model, brief: "Inspect" });
          return [checks[0].value, checks[1].value, ordinary.value, other.outcome, override.outcome, remote.outcome, isolated.outcome, resumed.value, direct.value];
        }));`,
        },
      },
      ({ projectId }) =>
        ticking(
          Effect.gen(function* () {
            const studio = WorkflowStudio.workflowStudio;
            const listed = yield* studio({ action: "project", projectId });
            yield* studio({
              action: "trust",
              projectId,
              file: "checks.mjs",
              fingerprint: listed.files![0]!.fingerprint,
              enabled: true,
            });
            const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "checks");
            const started = yield* studio({
              action: "start",
              workflow: "checks",
              version: 1,
              key: "inspect",
              input: {},
              fingerprint: entry.fingerprint,
            });
            const done = yield* (yield* Workflows.Workflows).waitFor(
              started.runId!,
              (run) => run.endedAt !== null,
            );
            assert.deepEqual(done.result, [
              "checked",
              "checked",
              "checked",
              "failed",
              "failed",
              "failed",
              "failed",
              "checked",
              "checked",
            ]);
            assert.sameMembers(
              starts.map((input) => input.origin.step),
              ["t3", "omo", "manual", "more", "direct"],
            );
            const checks = starts.filter((input) => input.managedTeam);
            assert.sameMembers(
              checks.map((input) => input.origin.step),
              ["t3", "omo", "direct"],
            );
            for (const check of checks) {
              assert.equal(check.project, projectId);
              assert.equal(check.launch?.runtimeMode, "approval-required");
              assert.deepEqual(check.model, role.model);
            }
            assert.equal(starts.find((input) => input.origin.step === "more")?.thread, "t3");
          }),
        ),
    );
  },
);

it.effect("project team steps bind the saved role and stop rather than substitute a role", () => {
  const starts: Parameters<WorkflowAgents["Service"]["start"]>[0][] = [];
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "review-model" };
  const roleId = "11111111-1111-4111-8111-111111111111";
  const teamId = "22222222-2222-4222-8222-222222222222";
  let revision = 0;
  let changing = false;
  const agents = WorkflowAgents.of({
    directory: (project) => {
      assert.equal(project, "project-1");
      return Effect.succeed({
        workspaceRoot: "/project",
        directory: {
          revision: String(changing ? ++revision : revision),
          local: [],
          globals: [
            {
              id: roleId,
              name: "Reviewer",
              specialty: "reviewer",
              model,
              runtimeMode: "full-access",
              skills: ["review"],
              instructions: "Review\u200B carefully.",
              shortcuts: [],
              worktree: false,
              concurrency: 1,
              budget: null,
            },
          ],
          teams: [
            {
              id: teamId,
              name: "Shipping",
              description: "",
              isDefault: true,
              strategy: "sequence",
              leadId: null,
              members: [{ roleId, assignment: "Check risks.", required: true }],
              maxSteps: 1,
              parallelism: 1,
              nativeParallel: false,
            },
          ],
        },
      });
    },
    start: (input) => {
      starts.push(input);
      return Effect.succeed({ threadId: "thread", turnId: input.key });
    },
    result: () => Effect.succeed({ ending: "completed", detail: "", reply: "ok" }),
    interrupt: () => Effect.succeed("ended"),
  });
  return withStudio({ agents }, ({ projectId }) =>
    ticking(
      Effect.gen(function* () {
        const studio = WorkflowStudio.workflowStudio;
        const workflows = yield* Workflows.Workflows;
        yield* studio({
          action: "saveProject",
          projectId,
          file: "team-review.ts",
          fingerprint: "",
          source: `Cox.workflow("team-review", {
            version: 1,
            payload: Schema.Struct({ teamId: Cox.TeamId, specialty: Schema.String }),
            returns: Schema.String,
          }, Effect.fn(function* (payload) {
            const result = yield* Cox.teamAgent("review", { ...payload, brief: "Inspect." });
            return result.value;
          }));`,
        });
        const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "team-review");
        assert.include(JSON.stringify(entry.schema), '"title":"Saved team"');
        const launch = Effect.fnUntraced(function* (
          key: string,
          teamId: string,
          specialty: string,
        ) {
          const started = yield* studio({
            action: "start",
            workflow: entry.name,
            version: 1,
            fingerprint: entry.fingerprint,
            key,
            input: { teamId, specialty },
          });
          return yield* workflows.waitFor(started.runId!, (run) =>
            ["completed", "stopped", "paused"].includes(run.status),
          );
        });
        const done = yield* launch("good", teamId, "reviewer");
        assert.equal(done.result, "ok", done.detail ?? "");
        assert.deepInclude(starts[0]!, {
          project: projectId,
          model,
          managedTeam: true,
          launch: { runtimeMode: "approval-required", workspace: { type: "root" } },
        });
        assert.include(starts[0]!.prompt, "Review carefully.");
        assert.include(starts[0]!.prompt, "Check risks.");
        assert.include(starts[0]!.prompt, "Inspect.");
        const missing = yield* launch("missing", teamId, "qa");
        assert.equal(missing.status, "stopped");
        assert.include(missing.detail ?? "", "exactly one qa");
        const unknown = yield* launch("unknown", "missing", "reviewer");
        assert.equal(unknown.status, "stopped");
        changing = true;
        const stale = yield* launch("stale", teamId, "reviewer");
        assert.include(stale.detail ?? "", "directory changed");
        assert.lengthOf(starts, 1);
      }),
    ),
  );
});

it.effect("runTeam isolates shared scheduler steps and enforces the saved per-run limits", () => {
  const starts: Parameters<WorkflowAgents["Service"]["start"]>[0][] = [];
  const teamId = "11111111-1111-4111-8111-111111111111";
  const roleId = "22222222-2222-4222-8222-222222222222";
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "saved" };
  let nativeParallel = false;
  let allowCost = true;
  const agents = WorkflowAgents.of({
    directory: (projectId) => {
      assert.equal(projectId, "project-1");
      return Effect.succeed({
        workspaceRoot: "/project",
        directory: {
          revision: "r1",
          globals: [],
          local: [
            {
              id: roleId,
              specialty: "explorer",
              name: "Researcher",
              model,
              runtimeMode: "full-access",
              skills: [],
              instructions: "Gather facts.",
              shortcuts: [],
              worktree: true,
              concurrency: 1,
              budget: null,
            },
          ],
          teams: [
            {
              id: teamId,
              name: "Research",
              description: "",
              isDefault: false,
              strategy: "parallel",
              leadId: null,
              members: [{ roleId, assignment: "Check evidence.", required: true }],
              maxSteps: 2,
              parallelism: 2,
              maxCostUsd: 3,
              nativeParallel,
            },
          ],
        },
      });
    },
    checkTeamBudget: (_, limit) => Effect.succeed(allowCost && limit === 3),
    start: (request) => {
      starts.push(request);
      return Effect.succeed({ threadId: request.key, turnId: request.origin.step });
    },
    result: (turn) => Effect.succeed({ ending: "completed", detail: "", reply: turn.turnId }),
    interrupt: () => Effect.succeed("ended"),
  });
  return withStudio({ agents }, ({ projectId }) =>
    ticking(
      Effect.gen(function* () {
        const studio = WorkflowStudio.workflowStudio;
        const workflows = yield* Workflows.Workflows;
        yield* studio({
          action: "saveProject",
          projectId,
          file: "research.ts",
          fingerprint: "",
          source: `Cox.workflow("research", {
            version: 1,
            payload: Schema.Struct({ teamId: Cox.TeamId, extra: Schema.Boolean }),
          }, Effect.fn(function* ({ teamId, extra }) {
            yield* Cox.step("work-1", { returns: Schema.String }, Effect.succeed("fixed"));
            const a = yield* Cox.runTeam("first", { teamId, brief: "Inspect A." });
            const b = yield* Cox.runTeam("second", { teamId, brief: "Inspect B." });
            if (extra) yield* Cox.runTeam("third", { teamId, brief: "Inspect C." });
            return [a, b];
          }));`,
        });
        const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "research");
        const launch = Effect.fnUntraced(function* (key: string) {
          const started = yield* studio({
            action: "start",
            workflow: entry.name,
            version: 1,
            fingerprint: entry.fingerprint,
            key,
            input: { teamId, extra: key === "extra" },
          });
          return yield* workflows.waitFor(started.runId!, (run) =>
            ["completed", "stopped", "paused"].includes(run.status),
          );
        });
        const done = yield* launch("good");
        assert.equal(done.status, "completed", done.detail ?? "");
        assert.deepEqual(
          starts.map((call) => call.origin.step),
          ["@team:first:work-1", "@team:second:work-1"],
        );
        assert.notEqual(starts[0]!.key, starts[1]!.key);
        assert.include(starts[0]!.prompt, "Inspect A.");
        assert.include(starts[1]!.prompt, "Inspect B.");
        for (const call of starts) {
          assert.deepInclude(call, {
            project: projectId,
            model,
            managedTeam: true,
            launch: {
              runtimeMode: "approval-required",
              interactionMode: undefined,
              workspace: { type: "worktree", baseRef: "HEAD" },
            },
          });
          assert.equal(call.origin.runId, done.runId);
          assert.include(call.prompt, "Gather facts.");
          assert.include(call.prompt, "Check evidence.");
          assert.include(call.prompt, "Do not start more agents.");
        }
        assert.notInclude(JSON.stringify(done.result), "COX_TEAM_RESULT:");
        assert.include((yield* launch("extra")).detail ?? "", "step budget exhausted");
        assert.lengthOf(starts, 4);
        allowCost = false;
        assert.include((yield* launch("cost")).detail ?? "", "cost budget");
        nativeParallel = true;
        assert.include((yield* launch("native")).detail ?? "", "native parallel");
        assert.lengthOf(starts, 4);
      }),
    ),
  );
});

const portSource = (revision: string, fixed = false, version = 1) => `Cox.workflow(
  "port",
  {
    version: ${version},
    ${revision ? `checkpointRevision: ${JSON.stringify(revision)},` : ""}
    payload: Schema.Struct({ target: Schema.String }),
    stepPhases: { "run-identity": "Prepare", validate: "Check" },
  },
  ({ target }, run) => Effect.gen(function* () {
    const id = yield* Cox.step("run-identity", { returns: Schema.String }, Effect.succeed(run.id));
    const valid = yield* Cox.step("validate", { returns: Schema.Boolean }, Effect.succeed(${fixed}));
    return valid ? { id, target, origin: run.origin, source: run.recoveredFrom } : {
      status: "stopped", outcome: "blocked",
      hasSource: "recoveredFrom" in run,
      checkpoint: { revision: "port-v1", reuse: ["run-identity"] },
    };
  }),
);`;

it.effect("Studio recovers a blocked run once across an explicitly compatible source edit", () =>
  withStudio(
    { globalFiles: { "port.ts": portSource("port-v1") }, threads: { origin: "active" } },
    () =>
      ticking(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          const studio = WorkflowStudio.workflowStudio;
          const entry = entryNamed((yield* studio({ action: "catalog" })).entries, "port");
          const input = { target: "upstream" };
          const started = yield* studio({
            action: "start",
            workflow: "port",
            version: 1,
            key: "port-first",
            input,
            fingerprint: entry.fingerprint,
            threadId: "origin",
          });
          const runId = started.runId!;
          const first = yield* workflows.waitFor(runId, (run) => run.status === "completed");
          assert.isTrue(first.recoverable);
          assert.include(first.result, { hasSource: false });
          const sql = yield* SqlClient.SqlClient;
          const retained = (id: string) => sql<{ name: string }>`
            SELECT name FROM workflow_steps WHERE run_id = ${id} AND checkpoint_json IS NOT NULL
          `;
          assert.deepEqual(yield* retained(runId), [{ name: "run-identity" }]);
          const recover = studio({ action: "recover", runId });
          for (const source of [
            portSource(""),
            portSource("port-v2"),
            portSource("port-v1", true, 2),
          ]) {
            assert.deepEqual((yield* definitions.save("port.ts", source)).problems, []);
            assert.isFalse((yield* workflows.get(runId)).run.recoverable);
            yield* Effect.flip(recover);
          }
          assert.lengthOf(yield* workflows.list(), 1);
          const fixed = portSource("port-v1", true);
          assert.deepEqual((yield* definitions.save("port.ts", fixed)).problems, []);
          const next = (yield* recover).runId!;
          assert.notEqual(next, runId);
          const done = yield* workflows.waitFor(next, (run) => run.status === "completed");
          assert.equal(done.recoveredFrom, runId);
          assert.deepEqual(done.result, { id: runId, ...input, origin: "studio", source: runId });
          assert.equal((yield* recover).runId, next);
          assert.isNotTrue(done.recoverable);
          assert.deepEqual(yield* retained(next), []);
          const { inspection } = yield* studio({ action: "inspect", runId: next });
          assert.equal(inspection?.source, fixed);
          assert.equal(inspection?.threadId, "origin");
          assert.deepEqual(inspection?.input, input);
          assert.deepEqual(inspection?.stepPhases, {
            "run-identity": "Prepare",
            validate: "Check",
          });
        }),
      ),
  ),
);

interface JsonSchemaShape {
  readonly type?: string;
  readonly properties?: Readonly<Record<string, { readonly type?: string }>>;
  readonly required?: ReadonlyArray<string>;
}

it.effect(
  "the studio starts a pinned run, follows its pause and question, reads its history and rejects a changed snapshot",
  () =>
    withStudio(
      {
        globalFiles: {
          "release.ts": releaseSource("Ship a target after approval."),
        },
        threads: {
          "thread-origin": "active",
          "thread-deleted": "deleted",
          "thread-archived": "archived",
        },
      },
      () =>
        ticking(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
            const studio = WorkflowStudio.workflowStudio;

            const catalog = yield* studio({ action: "catalog" });
            const release = entryNamed(catalog.entries, "release");
            assert.equal(release.version, 2);
            assert.equal(release.file, "release.ts");
            assert.match(release.fingerprint, /^[a-f0-9]{64}$/);
            assert.equal(release.description, "Ship a target after approval.");
            assert.deepEqual(release.phases, ["Prepare", "Approve"]);
            assert.deepEqual(release.triggers, []);
            assert.isTrue(release.enabled);
            const schema = release.schema as JsonSchemaShape;
            assert.equal(schema.type, "object");
            assert.equal(schema.properties?.target?.type, "string");
            assert.equal(schema.properties?.dryRun?.type, "boolean");
            assert.includeMembers([...(schema.required ?? [])], ["target", "dryRun"]);

            const missingThread = yield* Effect.result(
              studio({
                action: "start",
                workflow: "release",
                version: 2,
                key: "release-key-missing-thread",
                input: { target: "staging-eu", dryRun: true },
                fingerprint: release.fingerprint,
                threadId: "thread-missing",
              }),
            );
            assert.equal(missingThread._tag, "Failure");
            if (missingThread._tag === "Failure") {
              assert.equal(missingThread.failure._tag, "WorkflowRequestError");
              assert.include(missingThread.failure.message, "was not found");
            }

            const deletedThread = yield* Effect.result(
              studio({
                action: "start",
                workflow: "release",
                version: 2,
                key: "release-key-deleted-thread",
                input: { target: "staging-eu", dryRun: true },
                fingerprint: release.fingerprint,
                threadId: "thread-deleted",
              }),
            );
            assert.equal(deletedThread._tag, "Failure");
            if (deletedThread._tag === "Failure") {
              assert.equal(deletedThread.failure._tag, "WorkflowRequestError");
              assert.include(deletedThread.failure.message, "was deleted");
            }

            const archivedThread = yield* Effect.result(
              studio({
                action: "start",
                workflow: "release",
                version: 2,
                key: "release-key-archived-thread",
                input: { target: "staging-eu", dryRun: true },
                fingerprint: release.fingerprint,
                threadId: "thread-archived",
              }),
            );
            assert.equal(archivedThread._tag, "Failure");
            if (archivedThread._tag === "Failure") {
              assert.equal(archivedThread.failure._tag, "WorkflowRequestError");
              assert.include(archivedThread.failure.message, "was archived");
            }

            const started = yield* studio({
              action: "start",
              workflow: "release",
              version: 2,
              key: "release-key-1",
              input: { target: "staging-eu", dryRun: true },
              fingerprint: release.fingerprint,
              threadId: "thread-origin",
            });
            const runId = started.runId;
            assert.isDefined(runId);

            const paused = yield* workflows.waitFor(runId!, (run) => run.status === "paused");
            assert.include(paused.detail ?? "", "deploy");

            const whilePaused = yield* studio({ action: "inspect", runId: runId! });
            assert.deepEqual(whilePaused.inspection?.input, {
              target: "staging-eu",
              dryRun: true,
            });
            assert.equal(whilePaused.inspection?.origin, "studio");
            assert.equal(whilePaused.inspection?.threadId, "thread-origin");
            assert.deepEqual(
              whilePaused.inspection?.logs.map((entry) => entry.message),
              ["Preparing staging-eu"],
            );

            yield* workflows.resume(runId!);
            const waiting = yield* workflows.waitFor(
              runId!,
              (run) => run.status === "waiting" && run.detail === "approve",
            );
            assert.equal(waiting.workflow, "release");
            assert.equal(waiting.version, 2);

            yield* workflows.answer(runId!, "approve", { choice: "yes" });
            const done = yield* workflows.waitFor(runId!, (run) => run.status === "completed");
            assert.deepEqual(done.result, {
              target: "staging-eu",
              dryRun: true,
              approved: true,
            });

            const inspected = yield* studio({ action: "inspect", runId: runId! });
            assert.equal(inspected.runId, runId);
            const inspection = inspected.inspection;
            assert.isDefined(inspection);
            assert.equal(inspection?.origin, "studio");
            assert.equal(inspection?.threadId, "thread-origin");
            assert.equal(inspection?.source, releaseSource("Ship a target after approval."));
            assert.equal(inspection?.fingerprint, release.fingerprint);
            assert.deepEqual(inspection?.input, { target: "staging-eu", dryRun: true });
            assert.deepEqual(inspection?.phases, ["Prepare", "Approve"]);
            assert.deepEqual(inspection?.stepPhases, {
              deploy: "Prepare",
              approve: "Approve",
            });
            assert.deepEqual(
              inspection?.logs.map((entry) => entry.message),
              ["Preparing staging-eu", "staging-eu ready", "staging-eu ready approved"],
            );
            for (const line of inspection?.logs ?? []) {
              assert.isTrue(Number.isFinite(Date.parse(line.at)));
            }

            const searched = yield* studio({
              action: "search",
              query: "staging-eu ready approved",
            });
            assert.deepEqual(
              (searched.runs ?? []).map((run) => run.runId),
              [runId!],
            );

            const threaded = yield* studio({
              action: "thread",
              threadId: "thread-origin",
            });
            assert.deepEqual(
              (threaded.runs ?? []).map((run) => run.runId),
              [runId!],
            );

            const revised = releaseSource("Ship a target after approval (revised).");
            const saved = yield* definitions.save("release.ts", revised);
            assert.isTrue(saved.changed);
            assert.deepEqual(saved.problems, []);
            const editedCatalog = yield* studio({ action: "catalog" });
            const editedRelease = entryNamed(editedCatalog.entries, "release");
            assert.equal(editedRelease.description, "Ship a target after approval (revised).");
            assert.notEqual(editedRelease.fingerprint, release.fingerprint);

            const stale = yield* Effect.result(
              studio({
                action: "start",
                workflow: "release",
                version: 2,
                key: "release-key-stale",
                input: { target: "prod", dryRun: false },
                fingerprint: release.fingerprint,
              }),
            );
            assert.equal(stale._tag, "Failure");
            if (stale._tag === "Failure") {
              assert.equal(stale.failure._tag, "WorkflowRequestError");
              assert.include(stale.failure.message, "changed since it was inspected");
            }

            const staleEngine = yield* Effect.result(
              workflows.start(
                "release",
                { target: "prod", dryRun: false },
                {
                  idempotencyKey: "release-key-stale-direct",
                  version: 2,
                  studio: { fingerprint: release.fingerprint },
                },
              ),
            );
            assert.equal(staleEngine._tag, "Failure");
            if (staleEngine._tag === "Failure") {
              assert.equal(staleEngine.failure._tag, "WorkflowInputError");
              assert.include(staleEngine.failure.message, "changed since it was read");
            }

            const releaseRuns = (yield* workflows.list()).filter(
              (run) => run.workflow === "release",
            );
            assert.deepEqual(
              releaseRuns.map((run) => run.runId),
              [runId!],
            );
          }),
        ),
    ),
);

it.effect(
  "the studio activates a trusted project snapshot and refuses it once the project changes",
  () =>
    withStudio(
      {
        projectFiles: {
          "projected.ts": projectWorkflowSource,
          "lib/label.ts": projectHelperSource("first"),
        },
      },
      (harness) =>
        ticking(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
            const studio = WorkflowStudio.workflowStudio;

            const listed = yield* studio({
              action: "project",
              projectId: harness.projectId,
            });
            const file = listed.files?.find((entry) => entry.file === "projected.ts");
            assert.isDefined(file);
            assert.isFalse(file!.trusted);
            assert.equal(file!.source, projectWorkflowSource);
            assert.deepEqual(file!.dependencies, [
              { file: "lib/label.ts", source: projectHelperSource("first") },
            ]);

            const trusted = yield* studio({
              action: "trust",
              projectId: harness.projectId,
              file: "projected.ts",
              fingerprint: file!.fingerprint,
              enabled: true,
            });
            assert.isTrue(trusted.files?.find((entry) => entry.file === "projected.ts")?.trusted);

            const catalog = yield* studio({ action: "catalog" });
            const projected = entryNamed(catalog.entries, "projected");
            assert.equal(projected.projectId, harness.projectId);
            assert.equal(projected.file, "projected.ts");
            const definitionFiles = yield* definitions.read;
            assert.isTrue(
              definitionFiles.files.some(
                (entry) =>
                  entry.name.startsWith("cox-project-") && entry.workflows.includes("projected@1"),
              ),
            );
            assert.equal(projected.description, "Reports the reviewed helper value.");
            assert.isFalse(projected.enabled);

            const started = yield* studio({
              action: "start",
              workflow: "projected",
              version: 1,
              key: "project-key-1",
              input: {},
              fingerprint: projected.fingerprint,
            });
            const runId = started.runId;
            assert.isDefined(runId);
            const done = yield* workflows.waitFor(runId!, (run) => run.status === "completed");
            assert.equal(done.result, "first");

            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* fileSystem.writeFileString(
              path.join(harness.projectDirectory, "lib", "label.ts"),
              projectHelperSource("second"),
            );

            const stale = yield* Effect.result(
              studio({
                action: "start",
                workflow: "projected",
                version: 1,
                key: "project-key-2",
                input: {},
                fingerprint: projected.fingerprint,
              }),
            );
            assert.equal(stale._tag, "Failure");
            if (stale._tag === "Failure") {
              assert.equal(stale.failure._tag, "WorkflowRequestError");
              assert.include(stale.failure.message, "not loaded");
              assert.include(stale.failure.message, "Run it in Projects");
            }

            const relisted = yield* studio({
              action: "project",
              projectId: harness.projectId,
            });
            const changed = relisted.files?.find((entry) => entry.file === "projected.ts");
            assert.isDefined(changed);
            assert.isFalse(changed!.trusted);
            assert.deepEqual(changed!.dependencies, [
              { file: "lib/label.ts", source: projectHelperSource("second") },
            ]);

            const projectRuns = (yield* workflows.list()).filter(
              (run) => run.workflow === "projected",
            );
            assert.deepEqual(
              projectRuns.map((run) => run.runId),
              [runId!],
            );
          }),
        ),
    ),
);

it.effect(
  "saving a project workflow loads it for Run with its helper and keeps automatic triggers disabled",
  () =>
    withStudio(
      {
        projectFiles: {
          "lib/label.ts": projectHelperSource("first"),
        },
      },
      (harness) =>
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const studio = WorkflowStudio.workflowStudio;

          const saved = yield* studio({
            action: "saveProject",
            projectId: harness.projectId,
            file: "projected.ts",
            source: savedProjectWorkflowSource("Reports the saved helper value."),
            fingerprint: "",
          });
          const savedFile = saved.files?.find((entry) => entry.file === "projected.ts");
          assert.isDefined(savedFile);
          assert.isTrue(savedFile!.trusted);
          assert.isUndefined(savedFile!.problem);
          assert.deepEqual(savedFile!.dependencies, [
            { file: "lib/label.ts", source: projectHelperSource("first") },
          ]);

          const catalog = yield* studio({ action: "catalog" });
          const projected = entryNamed(catalog.entries, "projected");
          assert.equal(projected.projectId, harness.projectId);
          assert.equal(projected.file, "projected.ts");
          assert.equal(projected.description, "Reports the saved helper value.");
          assert.lengthOf(projected.triggers, 1);
          assert.isFalse(projected.enabled);

          yield* workflows.sweep;
          yield* TestClock.adjust("61 minutes");
          yield* workflows.sweep;
          assert.lengthOf(
            (yield* workflows.list()).filter((run) => run.workflow === "projected"),
            0,
          );

          const first = yield* studio({
            action: "start",
            workflow: "projected",
            version: 1,
            key: "saved-project-key-1",
            input: { scheduledAt: "2026-12-25T10:00:00.000Z" },
            fingerprint: projected.fingerprint,
          });
          const firstRunId = first.runId;
          assert.isDefined(firstRunId);
          const firstDone = yield* ticking(
            workflows.waitFor(firstRunId!, (run) => run.status === "completed"),
          );
          assert.equal(firstDone.result, "first");

          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(
            path.join(harness.projectDirectory, "lib", "label.ts"),
            projectHelperSource("second"),
          );
          const relisted = yield* studio({
            action: "project",
            projectId: harness.projectId,
          });
          const editedFile = relisted.files?.find((entry) => entry.file === "projected.ts");
          assert.isDefined(editedFile);
          assert.isFalse(editedFile!.trusted);

          const updated = yield* studio({
            action: "saveProject",
            projectId: harness.projectId,
            file: "projected.ts",
            source: savedProjectWorkflowSource("Reports the updated helper value."),
            fingerprint: editedFile!.fingerprint,
          });
          assert.isTrue(updated.files?.find((entry) => entry.file === "projected.ts")?.trusted);

          const editedCatalog = yield* studio({ action: "catalog" });
          const edited = entryNamed(editedCatalog.entries, "projected");
          assert.equal(edited.description, "Reports the updated helper value.");
          assert.notEqual(edited.fingerprint, projected.fingerprint);
          assert.isFalse(edited.enabled);

          const second = yield* studio({
            action: "start",
            workflow: "projected",
            version: 1,
            key: "saved-project-key-2",
            input: { scheduledAt: "2026-12-25T11:00:00.000Z" },
            fingerprint: edited.fingerprint,
          });
          const secondRunId = second.runId;
          assert.isDefined(secondRunId);
          const secondDone = yield* ticking(
            workflows.waitFor(secondRunId!, (run) => run.status === "completed"),
          );
          assert.equal(secondDone.result, "second");

          const runs = (yield* workflows.list()).filter((run) => run.workflow === "projected");
          assert.deepEqual(runs.map((run) => run.runId).sort(), [firstRunId!, secondRunId!].sort());
        }),
    ),
);

it.effect(
  "a trigger switch blocks an automatic launch until it is enabled for the current content",
  () =>
    withStudio(
      {
        globalFiles: {
          "heartbeat.ts": heartbeatSource,
        },
      },
      () =>
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const studio = WorkflowStudio.workflowStudio;

          const initial = entryNamed((yield* studio({ action: "catalog" })).entries, "heartbeat");
          assert.isTrue(initial.enabled);
          assert.lengthOf(initial.triggers, 1);
          assert.include(initial.triggers[0] ?? "", "every");

          yield* workflows.sweep;
          const disabled = yield* studio({
            action: "triggers",
            workflow: "heartbeat",
            version: initial.version,
            fingerprint: initial.fingerprint,
            enabled: false,
          });
          assert.isFalse(entryNamed(disabled.entries, "heartbeat").enabled);
          assert.isFalse(
            entryNamed((yield* studio({ action: "catalog" })).entries, "heartbeat").enabled,
          );

          yield* TestClock.adjust("61 minutes");
          yield* workflows.sweep;
          const blocked = entryNamed((yield* studio({ action: "catalog" })).entries, "heartbeat");
          assert.equal(blocked.lastFire?.outcome, "blocked");
          assert.include(blocked.lastFire?.reason ?? "", "disabled");
          assert.lengthOf(
            (yield* workflows.list()).filter((run) => run.workflow === "heartbeat"),
            0,
          );

          const enabled = yield* studio({
            action: "triggers",
            workflow: "heartbeat",
            version: initial.version,
            fingerprint: initial.fingerprint,
            enabled: true,
          });
          assert.isTrue(entryNamed(enabled.entries, "heartbeat").enabled);

          yield* TestClock.adjust("61 minutes");
          yield* workflows.sweep;
          const launched = (yield* workflows.list()).filter((run) => run.workflow === "heartbeat");
          assert.lengthOf(launched, 1);
          const automaticRun = launched[0]!;

          yield* studio({
            action: "triggers",
            workflow: "heartbeat",
            version: initial.version,
            fingerprint: initial.fingerprint,
            enabled: false,
          });
          const done = yield* ticking(
            workflows.waitFor(automaticRun.runId, (run) => run.status === "completed"),
          );
          assert.isString(done.result);
          assert.match(done.result as string, /^\d{4}-\d{2}-\d{2}T/);

          const finalEntry = entryNamed(
            (yield* studio({ action: "catalog" })).entries,
            "heartbeat",
          );
          assert.equal(finalEntry.lastFire?.outcome, "started");
          assert.equal(finalEntry.lastFire?.runId, automaticRun.runId);
          assert.lengthOf(
            (yield* workflows.list()).filter((run) => run.workflow === "heartbeat"),
            1,
          );
        }),
    ),
);
