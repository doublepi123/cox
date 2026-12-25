import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProjectId, type Project } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import WorkflowStudioMigration from "../persistence/Migrations/160_WorkflowStudio.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorkflowProjects from "./WorkflowProjects.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as Workflows from "./Workflows.ts";

const workflowSource = (name: string) =>
  `Cox.workflow(${JSON.stringify(name)}, { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n`;

const helperWorkflowSource = (name: string) =>
  [
    'import { helper } from "./lib/util.ts";',
    `Cox.workflow(${JSON.stringify(name)}, { version: helper, payload: Schema.Struct({}) }, () => Effect.void);`,
    "",
  ].join("\n");

const missingImportSource =
  'import { helper } from "./lib/missing.ts";\nCox.workflow("broken", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n';

const runtimeFailureSource = `${workflowSource("failing")}throw new Error("runtime load failed");\n`;

const releaseSource = `// Cox.workflow("global-one", { version: 1 }, () => Effect.void);\n${helperWorkflowSource("projected")}`;

const makeProject = (id: ProjectId, workspaceRoot: string): Project => ({
  id,
  title: "Project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

interface StackOptions {
  readonly projectFiles?: Readonly<Record<string, string>>;
  readonly globalFiles?: Readonly<Record<string, string>>;
  readonly singleGlobalFile?: string;
  readonly unfinished?: ReadonlyArray<{ readonly workflow: string; readonly version: number }>;
}

interface Harness {
  readonly home: string;
  readonly projectRoot: string;
  readonly globalDir: string;
  readonly projectId: ProjectId;
  readonly setProject: (project: Project | undefined) => void;
  readonly reads: number;
  readonly saves: ReadonlyArray<string>;
  readonly removes: ReadonlyArray<string>;
  readonly reset: () => void;
}

type StackServices =
  | SqlClient.SqlClient
  | ProjectService.ProjectService
  | WorkflowRuntime.WorkflowDefinitions;

const exists = Effect.fn("exists")(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
});

const writeFiles = Effect.fn("writeFiles")(function* (
  root: string,
  files: Readonly<Record<string, string>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [file, source] of Object.entries(files)) {
    const target = path.join(root, file);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFileString(target, source);
  }
});

const withStack = <A, E>(
  options: StackOptions,
  use: (
    harness: Harness,
  ) => Effect.Effect<A, E, StackServices | FileSystem.FileSystem | Path.Path | Scope.Scope>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectory({ prefix: "cox-project-workflows-" });
      const projectRoot = path.join(home, "project");
      const globalDir = path.join(home, "global");
      yield* fileSystem.makeDirectory(path.join(projectRoot, ".cox", "workflows"), {
        recursive: true,
      });
      yield* fileSystem.makeDirectory(globalDir, { recursive: true });
      yield* writeFiles(path.join(projectRoot, ".cox", "workflows"), options.projectFiles ?? {});
      yield* writeFiles(globalDir, options.globalFiles ?? {});
      return { home, projectRoot, globalDir };
    }),
    ({ home, projectRoot, globalDir }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const projectId = ProjectId.make("project-1");
        let current: Project | undefined = makeProject(projectId, projectRoot);
        const projects = Layer.succeed(
          ProjectService.ProjectService,
          ProjectService.ProjectService.of({
            create: () => Effect.die("unused"),
            bootstrap: () => Effect.die("unused"),
            update: () => Effect.die("unused"),
            delete: () => Effect.die("unused"),
            listPage: () => Effect.die("unused"),
            getById: () =>
              Effect.succeed(current === undefined ? Option.none<Project>() : Option.some(current)),
            getByWorkspaceRoot: () => Effect.die("unused"),
            workspaceScanDirectory: () => Effect.die("unused"),
            snapshot: Effect.die("unused"),
            getShell: () => Effect.die("unused"),
            listShells: () => Effect.die("unused"),
            topologyRevision: Effect.succeed(0),
          }),
        );
        const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
        const storage = Layer.effectDiscard(WorkflowStudioMigration).pipe(
          Layer.provideMerge(database),
        );
        const counts = { reads: 0, saves: [] as Array<string>, removes: [] as Array<string> };
        const workflows =
          options.unfinished === undefined
            ? Workflows.disabled
            : Workflows.Workflows.of({
                ...Workflows.disabled,
                unfinished: Effect.succeed(options.unfinished),
              });
        const runtime = Layer.effectContext(
          Effect.gen(function* () {
            const context = yield* WorkflowRuntime.make(
              Effect.succeed(() => Layer.succeed(Workflows.Workflows, workflows)),
              options.singleGlobalFile === undefined
                ? globalDir
                : path.join(globalDir, options.singleGlobalFile),
              Effect.succeed(false),
            );
            const definitions = Context.get(context, WorkflowRuntime.WorkflowDefinitions);
            return Context.add(
              context,
              WorkflowRuntime.WorkflowDefinitions,
              WorkflowRuntime.WorkflowDefinitions.of({
                read: definitions.read.pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      counts.reads += 1;
                    }),
                  ),
                ),
                save: (name, source) => {
                  counts.saves.push(name);
                  return definitions.save(name, source);
                },
                remove: (name) => {
                  counts.removes.push(name);
                  return definitions.remove(name);
                },
              }),
            );
          }),
        ).pipe(Layer.provideMerge(storage));
        const stack = Layer.mergeAll(runtime, projects);
        const harness: Harness = {
          home,
          projectRoot,
          globalDir,
          projectId,
          setProject: (project) => {
            current = project;
          },
          get reads() {
            return counts.reads;
          },
          get saves() {
            return counts.saves;
          },
          get removes() {
            return counts.removes;
          },
          reset: () => {
            counts.reads = 0;
            counts.saves.length = 0;
            counts.removes.length = 0;
          },
        };
        return yield* Effect.provide(use(harness), stack);
      }).pipe(Effect.scoped),
    ({ home }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(home, { recursive: true, force: true });
      }),
  ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const startPeriodicSync = Effect.gen(function* () {
  const ran = yield* Queue.unbounded<void>();
  yield* WorkflowProjects.syncProjectWorkflows.pipe(
    Effect.tap(() => Queue.offer(ran, undefined)),
    Effect.repeat(Schedule.spaced("30 seconds")),
    Effect.forkScoped,
  );
  yield* Queue.take(ran);
  return {
    next: Effect.gen(function* () {
      yield* TestClock.adjust("30 seconds");
      yield* Queue.take(ran);
    }),
  };
});

it.effect(
  "reviews and trusts project files as snapshots, and revokes them when content changes",
  () =>
    withStack(
      {
        projectFiles: {
          "release.ts": releaseSource,
          "lib/util.ts": "export const helper = 1;\n",
        },
        globalFiles: { "global-one.ts": workflowSource("global-one") },
      },
      (harness) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const projectId = harness.projectId;
          const sql = yield* SqlClient.SqlClient;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;

          const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
          const before = listed.files?.find((file) => file.file === "release.ts");
          assert.isDefined(before);
          assert.isFalse(before!.trusted);
          assert.equal(before!.source, releaseSource);
          assert.deepEqual(before!.dependencies, [
            { file: "lib/util.ts", source: "export const helper = 1;\n" },
          ]);

          const draft = workflowSource("draft");
          const staleNew = yield* Effect.result(
            WorkflowProjects.projectAction({
              action: "saveProject",
              projectId,
              file: "draft.ts",
              source: draft,
              fingerprint: "not-empty",
            }),
          );
          assert.equal(staleNew._tag, "Failure");
          const created = yield* WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "draft.ts",
            source: draft,
            fingerprint: "",
          });
          assert.isTrue(created.files?.find((file) => file.file === "draft.ts")!.trusted);
          const overwriteNew = yield* Effect.result(
            WorkflowProjects.projectAction({
              action: "saveProject",
              projectId,
              file: "draft.ts",
              source: workflowSource("draft-two"),
              fingerprint: "",
            }),
          );
          assert.equal(overwriteNew._tag, "Failure");

          const wrongTrust = yield* Effect.result(
            WorkflowProjects.projectAction({
              action: "trust",
              projectId,
              file: "release.ts",
              fingerprint: "wrong",
              enabled: true,
            }),
          );
          assert.equal(wrongTrust._tag, "Failure");

          const trusted = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: before!.fingerprint,
            enabled: true,
          });
          assert.isTrue(trusted.files?.find((file) => file.file === "release.ts")!.trusted);
          const rows = yield* sql<{ readonly managed: string; readonly fingerprint: string }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.equal(rows.length, 1);
          const managed = rows[0]!.managed;
          assert.isTrue(managed.startsWith("cox-project-"));
          assert.equal(rows[0]!.fingerprint, before!.fingerprint);
          const firstDefinitions = yield* definitions.read;
          assert.isTrue(firstDefinitions.files.some((file) => file.name === managed));
          assert.isTrue(firstDefinitions.files.some((file) => file.name === "global-one.ts"));
          const registered = firstDefinitions.files.find((file) => file.name === managed);
          assert.deepEqual(registered?.workflows, ["projected@1"]);
          assert.isTrue(
            yield* WorkflowProjects.projectSnapshotValid(
              projectId,
              "release.ts",
              before!.fingerprint,
            ),
          );

          yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1), ('global-one', 'definition-fp', 1)
        `;
          yield* fileSystem.writeFileString(
            path.join(harness.projectRoot, ".cox", "workflows", "lib", "util.ts"),
            "export const helper = 2;\n",
          );
          assert.isFalse(
            yield* WorkflowProjects.projectSnapshotValid(
              projectId,
              "release.ts",
              before!.fingerprint,
            ),
          );
          const revokedRow = yield* sql<{ readonly fingerprint: string }>`
          SELECT fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.equal(revokedRow[0]!.fingerprint, "");
          const trigger = yield* sql<{ readonly enabled: number | bigint }>`
          SELECT enabled FROM workflow_trigger_controls WHERE workflow IN ('projected', 'global-one')
          ORDER BY workflow
        `;
          assert.equal(Number(trigger[0]!.enabled), 1);
          assert.equal(Number(trigger[1]!.enabled), 0);
          const staleTrust = yield* Effect.result(
            WorkflowProjects.projectAction({
              action: "trust",
              projectId,
              file: "release.ts",
              fingerprint: before!.fingerprint,
              enabled: true,
            }),
          );
          assert.equal(staleTrust._tag, "Failure");

          const relisted = yield* WorkflowProjects.projectAction({ action: "project", projectId });
          const changed = relisted.files?.find((file) => file.file === "release.ts");
          assert.isDefined(changed);
          assert.notEqual(changed!.fingerprint, before!.fingerprint);
          assert.isFalse(changed!.trusted);
          const retrusted = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: changed!.fingerprint,
            enabled: true,
          });
          assert.isTrue(retrusted.files?.find((file) => file.file === "release.ts")!.trusted);
          const nextRows = yield* sql<{ readonly managed: string }>`
          SELECT managed FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          const nextManaged = nextRows[0]!.managed;
          assert.notEqual(nextManaged, managed);
          const secondDefinitions = yield* definitions.read;
          assert.isFalse(secondDefinitions.files.some((file) => file.name === managed));
          assert.isTrue(secondDefinitions.files.some((file) => file.name === nextManaged));
          const snapshotOf = (name: string) =>
            path.join(harness.globalDir, `${name.slice(0, -path.extname(name).length)}.snapshot`);
          assert.isFalse(yield* exists(snapshotOf(managed)));
          assert.isTrue(yield* exists(snapshotOf(nextManaged)));

          yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1)
          ON CONFLICT(workflow) DO UPDATE SET enabled = 1
        `;
          const revoked = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: "",
            enabled: false,
          });
          assert.isFalse(revoked.files?.find((file) => file.file === "release.ts")!.trusted);
          const thirdDefinitions = yield* definitions.read;
          assert.isFalse(thirdDefinitions.files.some((file) => file.name === nextManaged));
          const disabled = yield* sql<{ readonly enabled: number | bigint }>`
          SELECT enabled FROM workflow_trigger_controls WHERE workflow = 'projected'
        `;
          assert.equal(Number(disabled[0]!.enabled), 0);
        }),
    ),
);

it.effect(
  "saving a project workflow activates it immediately and replaces it without churning unchanged runs",
  () =>
    withStack(
      {
        projectFiles: { "lib/util.ts": "export const helper = 1;\n" },
        globalFiles: { "global-one.ts": workflowSource("global-one") },
      },
      (harness) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const projectId = harness.projectId;
          const sql = yield* SqlClient.SqlClient;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;

          const initial = yield* WorkflowProjects.projectAction({ action: "project", projectId });
          assert.deepEqual(initial.files, []);

          const source = helperWorkflowSource("projected");
          const created = yield* WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source,
            fingerprint: "",
          });
          const createdFile = created.files?.find((entry) => entry.file === "release.ts");
          assert.isDefined(createdFile);
          assert.isTrue(createdFile!.trusted);
          assert.isUndefined(createdFile!.problem);
          assert.deepEqual(createdFile!.dependencies, [
            { file: "lib/util.ts", source: "export const helper = 1;\n" },
          ]);

          const createdRows = yield* sql<{
            readonly managed: string;
            readonly fingerprint: string;
          }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.lengthOf(createdRows, 1);
          const managed = createdRows[0]!.managed;
          const fingerprint = createdRows[0]!.fingerprint;
          assert.isTrue(managed.startsWith("cox-project-"));
          assert.equal(fingerprint, createdFile!.fingerprint);
          assert.isTrue(
            yield* exists(
              path.join(
                harness.globalDir,
                `${managed.slice(0, -path.extname(managed).length)}.snapshot`,
              ),
            ),
          );
          const firstDefinitions = yield* definitions.read;
          assert.deepEqual(
            firstDefinitions.files.find((entry) => entry.name === managed)?.workflows,
            ["projected@1"],
          );
          assert.isTrue(
            yield* WorkflowProjects.projectSnapshotValid(projectId, "release.ts", fingerprint),
          );

          yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1), ('global-one', 'definition-fp', 1)
        `;
          assert.deepEqual(
            (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
            [1, 1],
          );

          harness.reset();
          const unchangedSave = yield* WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source,
            fingerprint,
          });
          assert.isTrue(unchangedSave.files?.find((entry) => entry.file === "release.ts")!.trusted);
          const unchangedTrust = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint,
            enabled: true,
          });
          assert.isTrue(
            unchangedTrust.files?.find((entry) => entry.file === "release.ts")!.trusted,
          );
          assert.deepEqual(harness.saves, []);
          assert.deepEqual(harness.removes, []);
          assert.equal(
            (yield* sql<{ readonly managed: string }>`
                SELECT managed FROM workflow_project_files
                WHERE project_id = ${projectId} AND file = 'release.ts'
              `)[0]!.managed,
            managed,
          );
          assert.deepEqual(
            (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
            [1, 1],
          );

          const replacementSource = workflowSource("projected");
          const replaced = yield* WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source: replacementSource,
            fingerprint,
          });
          const replacedFile = replaced.files?.find((entry) => entry.file === "release.ts");
          assert.isTrue(replacedFile!.trusted);
          assert.notEqual(replacedFile!.fingerprint, fingerprint);
          const replacedRows = yield* sql<{
            readonly managed: string;
            readonly fingerprint: string;
          }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.lengthOf(replacedRows, 1);
          const replacedManaged = replacedRows[0]!.managed;
          assert.equal(replacedRows[0]!.fingerprint, replacedFile!.fingerprint);
          assert.notEqual(replacedManaged, managed);
          assert.isFalse(
            yield* exists(
              path.join(
                harness.globalDir,
                `${managed.slice(0, -path.extname(managed).length)}.snapshot`,
              ),
            ),
          );
          assert.isTrue(
            yield* exists(
              path.join(
                harness.globalDir,
                `${replacedManaged.slice(0, -path.extname(replacedManaged).length)}.snapshot`,
              ),
            ),
          );
          const replacedDefinitions = yield* definitions.read;
          assert.isFalse(replacedDefinitions.files.some((entry) => entry.name === managed));
          assert.isTrue(
            replacedDefinitions.files.some(
              (entry) => entry.name === replacedManaged && entry.workflows.includes("projected@1"),
            ),
          );
          assert.deepEqual(
            (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
            [1, 0],
          );
          assert.isFalse(
            yield* WorkflowProjects.projectSnapshotValid(projectId, "release.ts", fingerprint),
          );

          const deactivated = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: "",
            enabled: false,
          });
          assert.isFalse(deactivated.files?.find((entry) => entry.file === "release.ts")!.trusted);
          assert.isFalse(
            yield* exists(
              path.join(
                harness.globalDir,
                `${replacedManaged.slice(0, -path.extname(replacedManaged).length)}.snapshot`,
              ),
            ),
          );
          assert.isFalse(
            (yield* definitions.read).files.some((entry) => entry.name === replacedManaged),
          );

          harness.reset();
          const reactivated = yield* WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source: replacementSource,
            fingerprint: replacedFile!.fingerprint,
          });
          const reactivatedFile = reactivated.files?.find((entry) => entry.file === "release.ts");
          assert.isTrue(reactivatedFile!.trusted);
          const reactivatedRows = yield* sql<{
            readonly managed: string;
            readonly fingerprint: string;
          }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.lengthOf(reactivatedRows, 1);
          const reactivatedManaged = reactivatedRows[0]!.managed;
          assert.equal(reactivatedRows[0]!.fingerprint, replacedFile!.fingerprint);
          assert.isTrue(
            yield* exists(
              path.join(
                harness.globalDir,
                `${reactivatedManaged.slice(0, -path.extname(reactivatedManaged).length)}.snapshot`,
              ),
            ),
          );
          assert.isTrue(
            (yield* definitions.read).files.some(
              (entry) =>
                entry.name === reactivatedManaged && entry.workflows.includes("projected@1"),
            ),
          );
          assert.isTrue(
            yield* WorkflowProjects.projectSnapshotValid(
              projectId,
              "release.ts",
              replacedFile!.fingerprint,
            ),
          );
          assert.deepEqual(
            (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
            [1, 0],
          );
          assert.isTrue(harness.saves.includes(reactivatedManaged));

          yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: "",
            enabled: false,
          });
          const trustedAgain = yield* WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: replacedFile!.fingerprint,
            enabled: true,
          });
          assert.isTrue(trustedAgain.files?.find((entry) => entry.file === "release.ts")!.trusted);
          const trustedRows = yield* sql<{ readonly managed: string }>`
          SELECT managed FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          const trustedManaged = trustedRows[0]!.managed;
          assert.isTrue(
            yield* exists(
              path.join(
                harness.globalDir,
                `${trustedManaged.slice(0, -path.extname(trustedManaged).length)}.snapshot`,
              ),
            ),
          );
          assert.isTrue(
            (yield* definitions.read).files.some(
              (entry) => entry.name === trustedManaged && entry.workflows.includes("projected@1"),
            ),
          );
          assert.deepEqual(
            (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
            [1, 0],
          );

          const wrongFingerprint = yield* Effect.result(
            WorkflowProjects.projectAction({
              action: "saveProject",
              projectId,
              file: "release.ts",
              source: workflowSource("other"),
              fingerprint: `${replacedFile!.fingerprint}-wrong`,
            }),
          );
          assert.equal(wrongFingerprint._tag, "Failure");
          if (wrongFingerprint._tag === "Failure") {
            assert.equal(wrongFingerprint.failure._tag, "WorkflowRequestError");
          }
          assert.equal(
            yield* fileSystem.readFileString(
              path.join(harness.projectRoot, ".cox", "workflows", "release.ts"),
            ),
            replacementSource,
          );
          const conflictRows = yield* sql<{
            readonly managed: string;
            readonly fingerprint: string;
          }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.lengthOf(conflictRows, 1);
          assert.equal(conflictRows[0]!.managed, trustedManaged);
          assert.equal(conflictRows[0]!.fingerprint, replacedFile!.fingerprint);
          assert.isTrue(
            (yield* definitions.read).files.some(
              (entry) => entry.name === trustedManaged && entry.workflows.includes("projected@1"),
            ),
          );
        }),
    ),
);

it.effect(
  "rejects project workflow saves with invalid imports or runtime load failures and cleans them up",
  () =>
    withStack({ globalFiles: { "global-one.ts": workflowSource("global-one") } }, (harness) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const projectId = harness.projectId;
        const sql = yield* SqlClient.SqlClient;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;

        const invalid = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "missing.ts",
            source: missingImportSource,
            fingerprint: "",
          }),
        );
        assert.equal(invalid._tag, "Failure");
        if (invalid._tag === "Failure") {
          assert.equal(invalid.failure._tag, "WorkflowRequestError");
          assert.include(invalid.failure.message, "missing.ts");
        }
        assert.lengthOf(
          yield* sql<{ readonly managed: string }>`
              SELECT managed FROM workflow_project_files
              WHERE project_id = ${projectId} AND file = 'missing.ts'
            `,
          0,
        );
        assert.deepEqual(
          (yield* fileSystem.readDirectory(harness.globalDir)).filter((name) =>
            name.startsWith("cox-project-"),
          ),
          [],
        );
        assert.isFalse(
          (yield* definitions.read).files.some((entry) => entry.name.startsWith("cox-project-")),
        );

        const source = workflowSource("projected");
        const activated = yield* WorkflowProjects.projectAction({
          action: "saveProject",
          projectId,
          file: "release.ts",
          source,
          fingerprint: "",
        });
        const activatedFile = activated.files?.find((entry) => entry.file === "release.ts");
        assert.isTrue(activatedFile!.trusted);
        const activeRows = yield* sql<{ readonly managed: string; readonly fingerprint: string }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        assert.lengthOf(activeRows, 1);
        const activeManaged = activeRows[0]!.managed;

        const badReplace = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source: missingImportSource,
            fingerprint: activatedFile!.fingerprint,
          }),
        );
        assert.equal(badReplace._tag, "Failure");
        if (badReplace._tag === "Failure") {
          assert.equal(badReplace.failure._tag, "WorkflowRequestError");
        }
        const afterBadReplace = yield* sql<{
          readonly managed: string;
          readonly fingerprint: string;
        }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        assert.isTrue(afterBadReplace.every((row) => row.fingerprint === ""));
        const badListing = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        const badEntry = badListing.files?.find((entry) => entry.file === "release.ts");
        assert.isTrue(badEntry === undefined || !badEntry.trusted);
        assert.deepEqual(
          (yield* fileSystem.readDirectory(harness.globalDir)).filter((name) =>
            name.startsWith("cox-project-"),
          ),
          [],
        );
        const afterBadDefinitions = yield* definitions.read;
        assert.isFalse(afterBadDefinitions.files.some((entry) => entry.name === activeManaged));
        assert.isFalse(
          afterBadDefinitions.files.some((entry) => entry.name.startsWith("cox-project-")),
        );

        harness.reset();
        const failed = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "throws.ts",
            source: runtimeFailureSource,
            fingerprint: "",
          }),
        );
        assert.equal(failed._tag, "Failure");
        if (failed._tag === "Failure") {
          assert.equal(failed.failure._tag, "WorkflowRequestError");
          assert.include(failed.failure.message, "runtime load failed");
        }
        const failedRows = yield* sql<{ readonly fingerprint: string }>`
          SELECT fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'throws.ts'
        `;
        assert.isTrue(failedRows.every((row) => row.fingerprint === ""));
        assert.isTrue(harness.saves.some((name) => name.startsWith("cox-project-")));
        assert.deepEqual(
          (yield* fileSystem.readDirectory(harness.globalDir)).filter((name) =>
            name.startsWith("cox-project-"),
          ),
          [],
        );
        assert.isFalse(
          (yield* definitions.read).files.some((entry) => entry.name.startsWith("cox-project-")),
        );
      }),
    ),
);

it.effect("refuses replacing an active project workflow while its run is unfinished", () =>
  withStack(
    {
      projectFiles: { "release.ts": workflowSource("projected") },
      globalFiles: { "global-one.ts": workflowSource("global-one") },
      unfinished: [{ workflow: "projected", version: 1 }],
    },
    (harness) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const projectId = harness.projectId;
        const sql = yield* SqlClient.SqlClient;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;

        const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        const listedFile = listed.files!.find((entry) => entry.file === "release.ts")!;
        const trusted = yield* WorkflowProjects.projectAction({
          action: "trust",
          projectId,
          file: "release.ts",
          fingerprint: listedFile.fingerprint,
          enabled: true,
        });
        assert.isTrue(trusted.files?.find((entry) => entry.file === "release.ts")!.trusted);
        const rows = yield* sql<{ readonly managed: string }>`
          SELECT managed FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        const managed = rows[0]!.managed;
        const snapshotDirectory = `${managed.slice(0, -path.extname(managed).length)}.snapshot`;
        yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1), ('global-one', 'definition-fp', 1)
        `;

        const blocked = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "release.ts",
            source: workflowSource("replacement"),
            fingerprint: listedFile.fingerprint,
          }),
        );
        assert.equal(blocked._tag, "Failure");
        if (blocked._tag === "Failure") {
          assert.equal(blocked.failure._tag, "WorkflowRequestError");
        }
        const after = yield* sql<{ readonly managed: string; readonly fingerprint: string }>`
          SELECT managed, fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        assert.isTrue(after.every((row) => row.fingerprint === ""));
        const current = yield* definitions.read;
        assert.isTrue(
          current.files.some(
            (entry) => entry.name === managed && entry.workflows.includes("projected@1"),
          ),
        );
        assert.isFalse(
          current.files.some(
            (entry) => entry.name !== managed && entry.name.startsWith("cox-project-"),
          ),
        );
        assert.isTrue(yield* exists(path.join(harness.globalDir, snapshotDirectory)));
        assert.deepEqual(
          (yield* fileSystem.readDirectory(harness.globalDir))
            .filter((name) => name.startsWith("cox-project-"))
            .toSorted(),
          [managed, snapshotDirectory].toSorted(),
        );
        assert.deepEqual(
          (yield* sql<{ readonly enabled: number | bigint }>`
                SELECT enabled FROM workflow_trigger_controls
                WHERE workflow IN ('projected', 'global-one')
                ORDER BY workflow
              `).map((row) => Number(row.enabled)),
          [1, 0],
        );
        const relisted = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        assert.isFalse(relisted.files?.find((entry) => entry.file === "release.ts")!.trusted);
      }),
  ),
);

it.effect("honours a single-file workflows override without overwriting that file", () =>
  withStack(
    {
      projectFiles: { "release.ts": workflowSource("projected") },
      globalFiles: { "only.ts": workflowSource("only") },
      singleGlobalFile: "only.ts",
    },
    (harness) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const projectId = harness.projectId;
        const defs = yield* WorkflowRuntime.WorkflowDefinitions;
        const before = yield* defs.read;
        assert.isTrue(before.single);
        const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        const file = listed.files!.find((entry) => entry.file === "release.ts")!;
        const result = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "trust",
            projectId,
            file: "release.ts",
            fingerprint: file.fingerprint,
            enabled: true,
          }),
        );
        assert.equal(result._tag, "Failure");
        const saved = yield* Effect.result(
          WorkflowProjects.projectAction({
            action: "saveProject",
            projectId,
            file: "draft.ts",
            source: workflowSource("draft"),
            fingerprint: "",
          }),
        );
        assert.equal(saved._tag, "Failure");
        if (saved._tag === "Failure") {
          assert.equal(saved.failure._tag, "WorkflowRequestError");
        }
        const after = yield* defs.read;
        assert.lengthOf(after.files, 1);
        assert.equal(
          after.files.find((entry) => entry.name === "only.ts")?.source,
          workflowSource("only"),
        );
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql`SELECT managed FROM workflow_project_files`;
        assert.equal(rows.length, 0);
        assert.deepEqual(
          (yield* fileSystem.readDirectory(harness.globalDir)).filter((name) =>
            name.startsWith("cox-project-"),
          ),
          [],
        );
      }),
  ),
);

it.effect("periodic sync disarms changed or removed projects without approving reverts", () =>
  withStack(
    {
      projectFiles: {
        "release.ts": helperWorkflowSource("projected"),
        "lib/util.ts": "export const helper = 1;\n",
      },
      globalFiles: { "global-one.ts": workflowSource("global-one") },
    },
    (harness) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const projectId = harness.projectId;
        const sql = yield* SqlClient.SqlClient;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        const file = listed.files!.find((entry) => entry.file === "release.ts")!;
        const trusted = yield* WorkflowProjects.projectAction({
          action: "trust",
          projectId,
          file: "release.ts",
          fingerprint: file.fingerprint,
          enabled: true,
        });
        assert.isTrue(trusted.files?.find((entry) => entry.file === "release.ts")!.trusted);
        yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1), ('global-one', 'definition-fp', 1)
        `;
        const managedOf = () =>
          sql<{ readonly managed: string }>`
            SELECT managed FROM workflow_project_files
            WHERE project_id = ${projectId} AND file = 'release.ts'
          `.pipe(Effect.map((rows) => rows[0]!.managed));
        const fingerprintOf = () =>
          sql<{ readonly fingerprint: string }>`
            SELECT fingerprint FROM workflow_project_files
            WHERE project_id = ${projectId} AND file = 'release.ts'
          `.pipe(Effect.map((rows) => rows[0]!.fingerprint));
        const triggerState = () =>
          sql<{ readonly workflow: string; readonly enabled: number | bigint }>`
            SELECT workflow, enabled FROM workflow_trigger_controls
            WHERE workflow IN ('projected', 'global-one')
            ORDER BY workflow
          `;
        const firstManaged = yield* managedOf();
        const periodic = yield* startPeriodicSync;

        yield* fileSystem.writeFileString(
          path.join(harness.projectRoot, ".cox", "workflows", "lib", "util.ts"),
          "export const helper = 2;\n",
        );
        yield* periodic.next;
        assert.equal(yield* fingerprintOf(), "");
        assert.isFalse(
          (yield* definitions.read).files.some((entry) => entry.name === firstManaged),
        );
        assert.deepEqual(
          (yield* triggerState()).map((row) => Number(row.enabled)),
          [1, 0],
        );

        yield* fileSystem.writeFileString(
          path.join(harness.projectRoot, ".cox", "workflows", "lib", "util.ts"),
          "export const helper = 1;\n",
        );
        yield* periodic.next;
        const reverted = yield* WorkflowProjects.projectAction({
          action: "project",
          projectId,
        });
        assert.isFalse(reverted.files?.find((entry) => entry.file === "release.ts")!.trusted);
        assert.equal(yield* fingerprintOf(), "");

        const retrusted = yield* WorkflowProjects.projectAction({
          action: "trust",
          projectId,
          file: "release.ts",
          fingerprint: file.fingerprint,
          enabled: true,
        });
        assert.isTrue(retrusted.files?.find((entry) => entry.file === "release.ts")!.trusted);
        yield* sql`
          UPDATE workflow_trigger_controls SET enabled = 1 WHERE workflow = 'projected'
        `;
        const secondManaged = yield* managedOf();

        yield* fileSystem.writeFileString(
          path.join(harness.projectRoot, ".cox", "workflows", "release.ts"),
          workflowSource("changed"),
        );
        yield* periodic.next;
        assert.equal(yield* fingerprintOf(), "");
        assert.isFalse(
          (yield* definitions.read).files.some((entry) => entry.name === secondManaged),
        );
        assert.deepEqual(
          (yield* triggerState()).map((row) => Number(row.enabled)),
          [1, 0],
        );

        yield* fileSystem.writeFileString(
          path.join(harness.projectRoot, ".cox", "workflows", "release.ts"),
          helperWorkflowSource("projected"),
        );
        yield* periodic.next;
        assert.equal(yield* fingerprintOf(), "");
        const revertedMain = yield* WorkflowProjects.projectAction({
          action: "project",
          projectId,
        });
        assert.isFalse(revertedMain.files?.find((entry) => entry.file === "release.ts")!.trusted);

        yield* WorkflowProjects.projectAction({
          action: "trust",
          projectId,
          file: "release.ts",
          fingerprint: file.fingerprint,
          enabled: true,
        });
        yield* sql`
          UPDATE workflow_trigger_controls SET enabled = 1 WHERE workflow = 'projected'
        `;
        const thirdManaged = yield* managedOf();
        harness.setProject(undefined);
        yield* periodic.next;
        assert.equal(yield* fingerprintOf(), "");
        assert.isFalse(
          (yield* definitions.read).files.some((entry) => entry.name === thirdManaged),
        );
        assert.deepEqual(
          (yield* triggerState()).map((row) => Number(row.enabled)),
          [1, 0],
        );

        harness.setProject(makeProject(projectId, harness.projectRoot));
        yield* periodic.next;
        assert.equal(yield* fingerprintOf(), "");
        const restoredProject = yield* WorkflowProjects.projectAction({
          action: "project",
          projectId,
        });
        assert.isFalse(
          restoredProject.files?.find((entry) => entry.file === "release.ts")!.trusted,
        );
      }),
  ),
);

it.effect(
  "periodic sync finishes revoking stale grants once and leaves settled rows untouched",
  () =>
    withStack(
      {
        projectFiles: {
          "release.ts": workflowSource("projected"),
          "other.ts": workflowSource("other"),
        },
        globalFiles: { "global-one.ts": workflowSource("global-one") },
      },
      (harness) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const projectId = harness.projectId;
          const sql = yield* SqlClient.SqlClient;
          for (const file of ["release.ts", "other.ts"]) {
            const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
            const entry = listed.files!.find((candidate) => candidate.file === file)!;
            const trusted = yield* WorkflowProjects.projectAction({
              action: "trust",
              projectId,
              file,
              fingerprint: entry.fingerprint,
              enabled: true,
            });
            assert.isTrue(trusted.files?.find((candidate) => candidate.file === file)!.trusted);
          }
          const rows = yield* sql<{ readonly file: string; readonly managed: string }>`
          SELECT file, managed FROM workflow_project_files
          WHERE project_id = ${projectId}
          ORDER BY file
        `;
          const managedRelease = rows.find((row) => row.file === "release.ts")!.managed;
          yield* sql`
          UPDATE workflow_project_files SET fingerprint = ''
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1), ('global-one', 'definition-fp', 1)
        `;
          yield* sql`
          CREATE TABLE sync_audit (source TEXT, action TEXT)
        `;
          yield* sql`
          CREATE TRIGGER project_files_update AFTER UPDATE ON workflow_project_files
          BEGIN INSERT INTO sync_audit VALUES ('project_files', 'update'); END
        `;
          yield* sql`
          CREATE TRIGGER trigger_controls_update AFTER UPDATE ON workflow_trigger_controls
          BEGIN INSERT INTO sync_audit VALUES ('trigger_controls', 'update'); END
        `;
          const snapshotDirectory = path.join(
            harness.globalDir,
            `${managedRelease.slice(0, -path.extname(managedRelease).length)}.snapshot`,
          );
          assert.isTrue(yield* exists(snapshotDirectory));

          harness.reset();
          const periodic = yield* startPeriodicSync;
          assert.equal(harness.reads, 1);
          assert.deepEqual(harness.saves, []);
          assert.deepEqual(harness.removes, [managedRelease]);
          assert.isFalse(yield* exists(snapshotDirectory));
          const auditFirst = yield* sql<{ readonly source: string }>`
          SELECT source FROM sync_audit ORDER BY rowid
        `;
          assert.deepEqual(
            auditFirst.map((row) => row.source),
            ["trigger_controls"],
          );
          const controlsFirst = yield* sql<{
            readonly workflow: string;
            readonly enabled: number | bigint;
          }>`
          SELECT workflow, enabled FROM workflow_trigger_controls
          WHERE workflow IN ('projected', 'global-one')
          ORDER BY workflow
        `;
          assert.deepEqual(
            controlsFirst.map((row) => Number(row.enabled)),
            [1, 0],
          );
          const staleFingerprint = yield* sql<{ readonly fingerprint: string }>`
          SELECT fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
          assert.equal(staleFingerprint[0]!.fingerprint, "");

          yield* sql`DELETE FROM sync_audit`;
          harness.reset();
          yield* periodic.next;
          assert.equal(harness.reads, 1);
          assert.deepEqual(harness.saves, []);
          assert.deepEqual(harness.removes, []);
          const auditSecond = yield* sql<{ readonly source: string }>`
          SELECT source FROM sync_audit
        `;
          assert.lengthOf(auditSecond, 0);
          assert.isFalse(yield* exists(snapshotDirectory));
        }),
    ),
);

it.effect("periodic sync revokes a managed snapshot changed on disk without overwriting it", () =>
  withStack(
    {
      projectFiles: { "release.ts": workflowSource("projected") },
      globalFiles: { "global-one.ts": workflowSource("global-one") },
    },
    (harness) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const projectId = harness.projectId;
        const sql = yield* SqlClient.SqlClient;
        const listed = yield* WorkflowProjects.projectAction({ action: "project", projectId });
        const file = listed.files!.find((entry) => entry.file === "release.ts")!;
        yield* WorkflowProjects.projectAction({
          action: "trust",
          projectId,
          file: "release.ts",
          fingerprint: file.fingerprint,
          enabled: true,
        });
        const rows = yield* sql<{ readonly managed: string }>`
          SELECT managed FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        const managed = rows[0]!.managed;
        const managedPath = path.join(harness.globalDir, managed);
        const altered = `${workflowSource("projected")}// changed on disk\n`;
        yield* fileSystem.writeFileString(managedPath, altered);
        yield* sql`
          INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
          VALUES ('projected', 'definition-fp', 1)
        `;
        harness.reset();
        yield* startPeriodicSync;
        assert.equal(harness.reads, 1);
        assert.deepEqual(harness.saves, []);
        assert.deepEqual(harness.removes, [managed]);
        assert.isFalse(yield* exists(managedPath));
        const row = yield* sql<{ readonly fingerprint: string }>`
          SELECT fingerprint FROM workflow_project_files
          WHERE project_id = ${projectId} AND file = 'release.ts'
        `;
        assert.equal(row[0]!.fingerprint, "");
        const control = yield* sql<{ readonly enabled: number | bigint }>`
          SELECT enabled FROM workflow_trigger_controls WHERE workflow = 'projected'
        `;
        assert.equal(Number(control[0]!.enabled), 0);
      }),
  ),
);
