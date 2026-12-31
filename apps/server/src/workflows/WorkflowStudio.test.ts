import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as WorkflowStudio from "./WorkflowStudio.ts";
import * as WorkflowStudioStore from "./WorkflowStudioStore.ts";
import * as Workflows from "./Workflows.ts";

const entry: WorkflowStudioEntry = {
  name: "release",
  version: 2,
  file: "release.ts",
  fingerprint: "fp-1",
  schema: { type: "object" },
  description: "Ship the release",
  phases: ["build", "publish"],
  triggers: ["every 1h"],
  enabled: false,
};

interface StudioStackOptions {
  readonly entries: Array<WorkflowStudioEntry>;
  readonly catalog?: Effect.Effect<
    ReadonlyArray<WorkflowStudioEntry>,
    Workflows.WorkflowInputError
  >;
  readonly off?: boolean;
  readonly threads?: Readonly<Record<string, "active" | "deleted">>;
  readonly started?: Array<unknown>;
}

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

const stack = (filename: string, options: StudioStackOptions) => {
  const database = NodeSqliteClient.layer({ filename });
  const storage = Layer.effectDiscard(runMigrations()).pipe(Layer.provideMerge(database));
  const started = options.started ?? [];
  const threads = options.threads ?? {};
  const workflows = Layer.succeed(
    Workflows.Workflows,
    options.off === true
      ? Workflows.off
      : Workflows.Workflows.of({
          ...Workflows.disabled,
          catalog: options.catalog ?? Effect.succeed(options.entries),
          start: (workflow, input, startOptions) =>
            Effect.sync(() => {
              started.push({ workflow, input, options: startOptions });
              return { runId: "studio-run" };
            }),
        }),
  );
  const projections = Layer.effect(
    ProjectionStore.ProjectionStoreV2,
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* seedThreads(store, threads);
      return store;
    }),
  ).pipe(Layer.provide(ProjectionStore.layer));
  const projects = Layer.succeed(
    ProjectService.ProjectService,
    ProjectService.ProjectService.of({
      create: () => Effect.die("Project creation is not used by the workflow studio test."),
      bootstrap: () => Effect.die("Project bootstrap is not used by the workflow studio test."),
      update: () => Effect.die("Project update is not used by the workflow studio test."),
      delete: () => Effect.die("Project deletion is not used by the workflow studio test."),
      getById: () => Effect.succeedNone,
      getByWorkspaceRoot: () => Effect.succeedNone,
      workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
      snapshot: Effect.die("Project snapshot is not used by the workflow studio test."),
      listPage: () => Effect.die("Project listing is not used by the workflow studio test."),
      getShell: () => Effect.die("Project shell is not used by the workflow studio test."),
      listShells: () => Effect.die("Project shells are not used by the workflow studio test."),
      topologyRevision: Effect.succeed(0),
    }),
  );
  const files = new Map<string, string>();
  const definitions = Layer.succeed(
    WorkflowRuntime.WorkflowDefinitions,
    WorkflowRuntime.WorkflowDefinitions.of({
      read: Effect.sync(() => ({
        directory: "/in-memory-workflows",
        single: false,
        files: [...files].map(([name, source]) => ({
          name,
          source,
          workflows: [],
          problems: [],
        })),
        problems: [],
        revision: 0,
        problem: null,
      })),
      save: (name, source) =>
        Effect.sync(() => {
          files.set(name, source);
          return { changed: true, problems: [] };
        }),
      remove: (name) => Effect.sync(() => ({ changed: files.delete(name), problems: [] })),
    }),
  );
  return Layer.mergeAll(workflows, projections, projects, definitions).pipe(
    Layer.provideMerge(Layer.mergeAll(storage, NodeCrypto.layer)),
  );
};

const databaseFile = () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cox-studio-" });
    return path.join(directory, "state.sqlite");
  });

it.effect(
  "team deliveries freeze only matching project workflows and flag revoked mappings for review",
  () =>
    Effect.gen(function* () {
      const file = yield* databaseFile();
      const started: unknown[] = [];
      const projectId = ProjectId.make("project-1");
      const roleId = "7ae88eca-fb84-438c-9f56-50739a06fea1";
      yield* Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO workflow_project_files(project_id,file,root,fingerprint,managed)
        VALUES (${projectId},'upstream-port.mjs','/project','','cox-project-port.mjs')`;
          const dispatch = {
            action: "taskTeam",
            key: roleId,
            revision: "rev",
            team: {
              taskId: roleId,
              projectId,
              title: "Release",
              brief: "Review delivery",
              mode: "parallel",
              lead: null,
              participants: [
                {
                  id: roleId,
                  name: "Research",
                  role: "Read",
                  assignment: "Read",
                  model: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
                  skills: [],
                  worktree: false,
                  concurrency: 1,
                  runtimeMode: "approval-required",
                },
              ],
              team: {
                id: roleId,
                name: "Engineering",
                description: "",
                isDefault: false,
                leadId: null,
                strategy: "parallel",
                parallelism: 1,
                maxSteps: 3,
                nativeParallel: false,
                members: [{ roleId, assignment: "Read", required: true }],
              },
            },
          } as const;
          yield* WorkflowStudio.workflowStudio(dispatch);
          assert.lengthOf(started, 1);
          assert.nestedPropertyVal(
            started[0],
            "input.delivery.reviewFiles[0]",
            "upstream-port.mjs",
          );
          assert.nestedPropertyVal(started[0], "input.delivery.workflows.length", 1);
          assert.nestedPropertyVal(started[0], "input.delivery.workflows[0].name", "release");
          const lead = {
            ...dispatch.team.participants[0],
            id: "5f15f631-ce9c-484d-ab3e-aa39d6065d14",
            runtimeMode: "full-access" as const,
            assignment: "",
          };
          const team = { ...dispatch.team, lead, team: { ...dispatch.team.team, leadId: lead.id } };
          const port = {
            name: "upstream-port",
            fingerprint: entry.fingerprint,
            version: entry.version,
          };
          const submit = (mode: "run" | "validate" | "publish", input: Record<string, boolean>) =>
            WorkflowStudio.workflowStudio({
              ...dispatch,
              team,
              workflowStart: { ...port, mode, input },
            });
          assert.equal(
            (yield* Effect.result(submit("validate", { validateOnly: true })))._tag,
            "Failure",
          );
          yield* sql`UPDATE workflow_project_files SET fingerprint='approved' WHERE project_id=${projectId}`;
          for (const denied of [
            submit("run", {}),
            submit("validate", { validateOnly: false }),
            submit("publish", {}),
            submit("publish", { validateOnly: false, trigger: true }),
          ]) {
            assert.equal((yield* Effect.result(denied))._tag, "Failure");
          }
          assert.lengthOf(started, 1);
          yield* submit("validate", { validateOnly: true });
          yield* submit("publish", { validateOnly: false });
          assert.nestedPropertyVal(started[1], "input.delivery.order.input.validateOnly", true);
          assert.nestedPropertyVal(started[2], "input.delivery.order.input.validateOnly", false);
        }),
        stack(file, {
          started,
          entries: [
            { ...entry, projectId },
            { ...entry, name: "other", projectId: "project-2" },
            { ...entry, name: "upstream-port", projectId, file: "upstream-port.mjs" },
            { ...entry, name: "global" },
          ],
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("every studio action refuses while workflows are off", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const started: Array<unknown> = [];
    const actions: ReadonlyArray<WorkflowStudioInput> = [
      { action: "catalog" },
      { action: "inspect", runId: "run-1" },
      { action: "search", query: "release" },
      { action: "thread", threadId: "thread-1" },
      { action: "pause", runId: "run-1" },
      { action: "recover", runId: "run-1" },
      {
        action: "start",
        workflow: "release",
        version: 2,
        key: "k",
        input: {},
        fingerprint: "fp-1",
      },
      { action: "project", projectId: "project-1" },
      {
        action: "saveProject",
        projectId: "project-1",
        file: "release.ts",
        source: "export default workflow",
        fingerprint: "fp-1",
      },
      {
        action: "trust",
        projectId: "project-1",
        file: "release.ts",
        fingerprint: "fp-1",
        enabled: true,
      },
      { action: "triggers", workflow: "release", version: 2, fingerprint: "fp-1", enabled: true },
    ];
    yield* Effect.provide(
      Effect.gen(function* () {
        for (const action of actions) {
          const result = yield* Effect.result(WorkflowStudio.workflowStudio(action));
          assert.equal(result._tag, "Failure");
          if (result._tag === "Failure") {
            assert.equal(result.failure._tag, "WorkflowRequestError");
            assert.equal(result.failure.message, Workflows.OFF);
          }
        }
        assert.deepEqual(started, []);
      }),
      stack(file, {
        entries: [entry],
        off: true,
        started,
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("starting pins the inspected version and checks the origin thread first", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const started: Array<unknown> = [];
    const threads: Record<string, "active" | "deleted"> = {
      "thread-1": "active",
      "thread-deleted": "deleted",
    };
    yield* Effect.provide(
      Effect.gen(function* () {
        const stale = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "start",
            workflow: "release",
            version: 2,
            key: "stale-key",
            input: {},
            fingerprint: "fp-old",
          }),
        );
        assert.equal(stale._tag, "Failure");
        if (stale._tag === "Failure") assert.isTrue(stale.failure.message.includes("changed"));

        const wrongVersion = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "start",
            workflow: "release",
            version: 1,
            key: "wrong-version",
            input: {},
            fingerprint: "fp-1",
          }),
        );
        assert.equal(wrongVersion._tag, "Failure");
        if (wrongVersion._tag === "Failure") {
          assert.isTrue(wrongVersion.failure.message.includes("version 1"));
        }

        const missingThread = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "start",
            workflow: "release",
            version: 2,
            key: "missing-thread",
            input: {},
            fingerprint: "fp-1",
            threadId: "thread-missing",
          }),
        );
        assert.equal(missingThread._tag, "Failure");
        if (missingThread._tag === "Failure") {
          assert.isTrue(missingThread.failure.message.includes("was not found"));
        }

        const deletedThread = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "start",
            workflow: "release",
            version: 2,
            key: "deleted-thread",
            input: {},
            fingerprint: "fp-1",
            threadId: "thread-deleted",
          }),
        );
        assert.equal(deletedThread._tag, "Failure");
        if (deletedThread._tag === "Failure") {
          assert.isTrue(deletedThread.failure.message.includes("was deleted"));
        }
        assert.deepEqual(started, []);

        const startedWithThread = yield* WorkflowStudio.workflowStudio({
          action: "start",
          workflow: "release",
          version: 2,
          key: "thread-key",
          input: { target: "main" },
          fingerprint: "fp-1",
          threadId: "thread-1",
          wake: true,
        });
        assert.deepEqual(startedWithThread, { runId: "studio-run" });
        const startedWithout = yield* WorkflowStudio.workflowStudio({
          action: "start",
          workflow: "release",
          version: 2,
          key: "plain-key",
          input: null,
          fingerprint: "fp-1",
        });
        assert.deepEqual(startedWithout, { runId: "studio-run" });
        assert.deepEqual(started, [
          {
            workflow: "release",
            input: { target: "main" },
            options: {
              idempotencyKey: "thread-key",
              version: 2,
              studio: { fingerprint: "fp-1", threadId: "thread-1", wake: true },
            },
          },
          {
            workflow: "release",
            input: null,
            options: {
              idempotencyKey: "plain-key",
              version: 2,
              studio: { fingerprint: "fp-1" },
            },
          },
        ]);
      }),
      stack(file, { entries: [entry], threads, started }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("trigger switches follow the approved content across edits and stale fingerprints", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const entries = [{ ...entry }];
    yield* Effect.provide(
      Effect.gen(function* () {
        const enabled = yield* WorkflowStudio.workflowStudio({
          action: "triggers",
          workflow: "release",
          version: 2,
          fingerprint: "fp-1",
          enabled: true,
        });
        assert.deepEqual(enabled.entries, [{ ...entry, enabled: true }]);
        let control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(control?.fingerprint, "fp-1");
        assert.equal(Number(control?.enabled), 1);
        assert.isNull(control?.next_at);
        assert.isNull(control?.last_at);

        yield* WorkflowStudioStore.saveTriggerControl({
          workflow: "release",
          fingerprint: "fp-1",
          enabled: true,
          nextAt: "2026-12-25T00:00:00.000Z",
          lastAt: "2026-12-24T00:00:00.000Z",
          outcome: "completed",
          reason: "All good",
          runId: "run-previous",
        });
        const disabled = yield* WorkflowStudio.workflowStudio({
          action: "triggers",
          workflow: "release",
          version: 2,
          fingerprint: "fp-1",
          enabled: false,
        });
        assert.isFalse(disabled.entries?.[0]?.enabled);
        control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(Number(control?.enabled), 0);
        assert.isNull(control?.next_at);
        assert.equal(control?.last_at, "2026-12-24T00:00:00.000Z");
        assert.equal(control?.outcome, "completed");
        assert.equal(control?.run_id, "run-previous");

        yield* WorkflowStudio.workflowStudio({
          action: "triggers",
          workflow: "release",
          version: 2,
          fingerprint: "fp-1",
          enabled: true,
        });
        control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(Number(control?.enabled), 1);
        assert.isNull(control?.next_at);
        assert.equal(control?.run_id, "run-previous");

        entries[0] = { ...entry, fingerprint: "fp-2" };
        const changed = yield* WorkflowStudio.workflowStudio({
          action: "triggers",
          workflow: "release",
          version: 2,
          fingerprint: "fp-2",
          enabled: true,
        });
        assert.deepEqual(changed.entries, [{ ...entry, fingerprint: "fp-2", enabled: true }]);
        control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(control?.fingerprint, "fp-2");
        assert.equal(Number(control?.enabled), 1);
        assert.isNull(control?.next_at);
        assert.isNull(control?.last_at);
        assert.isNull(control?.outcome);
        assert.isNull(control?.reason);
        assert.isNull(control?.run_id);

        const stale = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "triggers",
            workflow: "release",
            version: 2,
            fingerprint: "fp-1",
            enabled: false,
          }),
        );
        assert.equal(stale._tag, "Failure");
        if (stale._tag === "Failure") assert.isTrue(stale.failure.message.includes("changed"));
        control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(control?.fingerprint, "fp-2");
        assert.equal(Number(control?.enabled), 1);
      }),
      stack(file, { entries }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("history and project reads check the live service without building the catalog", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    let catalogReads = 0;
    const catalog = Effect.sync(() => {
      catalogReads += 1;
      return [entry] as ReadonlyArray<WorkflowStudioEntry>;
    });
    yield* Effect.provide(
      Effect.gen(function* () {
        const inspected = yield* Effect.result(
          WorkflowStudio.workflowStudio({ action: "inspect", runId: "missing-run" }),
        );
        assert.equal(inspected._tag, "Failure");
        const searched = yield* WorkflowStudio.workflowStudio({ action: "search", query: "" });
        assert.deepEqual(searched, { runs: [] });
        const thread = yield* WorkflowStudio.workflowStudio({
          action: "thread",
          threadId: "thread-1",
        });
        assert.deepEqual(thread, { runs: [] });
        const project = yield* Effect.result(
          WorkflowStudio.workflowStudio({ action: "project", projectId: "project-1" }),
        );
        assert.equal(project._tag, "Failure");
        if (project._tag === "Failure") {
          assert.equal(project.failure._tag, "WorkflowRequestError");
          assert.isTrue(project.failure.message.includes("project-1"));
        }
        assert.equal(catalogReads, 0);

        const listed = yield* WorkflowStudio.workflowStudio({ action: "catalog" });
        assert.deepEqual(listed, { entries: [entry] });
        assert.equal(catalogReads, 1);
      }),
      stack(file, { entries: [entry], catalog }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("trigger switches only change on a workflow's latest version", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const older: WorkflowStudioEntry = { ...entry, version: 1, fingerprint: "fp-v1" };
    const latest: WorkflowStudioEntry = { ...entry, version: 2, fingerprint: "fp-v2" };
    yield* Effect.provide(
      Effect.gen(function* () {
        const rejected = yield* Effect.result(
          WorkflowStudio.workflowStudio({
            action: "triggers",
            workflow: "release",
            version: 1,
            fingerprint: "fp-v1",
            enabled: true,
          }),
        );
        assert.equal(rejected._tag, "Failure");
        if (rejected._tag === "Failure") {
          assert.isTrue(rejected.failure.message.includes("latest version"));
        }
        assert.isUndefined(yield* WorkflowStudioStore.triggerControl("release"));

        const enabled = yield* WorkflowStudio.workflowStudio({
          action: "triggers",
          workflow: "release",
          version: 2,
          fingerprint: "fp-v2",
          enabled: true,
        });
        assert.deepEqual(enabled.entries, [{ ...latest, enabled: true }, older]);
        const control = yield* WorkflowStudioStore.triggerControl("release");
        assert.equal(control?.fingerprint, "fp-v2");
        assert.equal(Number(control?.enabled), 1);
      }),
      stack(file, { entries: [latest, older] }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
