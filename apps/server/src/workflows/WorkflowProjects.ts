// @effect-diagnostics nodeBuiltinImport:off - project workflow mappings align paths and inspect live files.
import * as path from "node:path";

import {
  ProjectId,
  WorkflowRequestError,
  type Project,
  type WorkflowDefinitionFiles,
  type WorkflowProjectFile,
  type WorkflowStudioInput,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectService from "../project/ProjectService.ts";
import {
  inspectProjectWorkflow,
  inspectProjectWorkflowState,
  isProjectWorkflowFile,
  listProjectWorkflowFiles,
  managedWorkflowFileName,
  MAX_PROJECT_WORKFLOW_BYTES,
  prepareProjectSnapshot,
  ProjectWorkflowError,
  projectSnapshotMatches,
  projectSnapshotSources,
  readProjectWorkflowTree,
  removeProjectSnapshot,
  writeProjectWorkflowSource,
  type ProjectWorkflowListing,
  type ProjectWorkflowTree,
} from "./ProjectWorkflowSnapshot.ts";
import type * as WorkflowRuntime from "./WorkflowRuntime.ts";

export type ProjectActionInput = Extract<
  WorkflowStudioInput,
  { readonly action: "project" | "saveProject" | "trust" }
>;

type DefinitionsService = WorkflowRuntime.WorkflowDefinitions["Service"];
type ProjectServiceShape = ProjectService.ProjectService["Service"];

interface MappingRow {
  readonly project_id: string;
  readonly file: string;
  readonly root: string;
  readonly fingerprint: string;
  readonly managed: string;
}

interface Invalidation {
  readonly stillActive: boolean;
}

const mutationLock = Semaphore.makeUnsafe(1);

const definitionsTag = Effect.promise(() => import("./WorkflowRuntime.ts")).pipe(
  Effect.flatMap((runtime) => runtime.WorkflowDefinitions),
);

const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : String(error);

const fail = (message: string) => Effect.fail(new WorkflowRequestError({ message }));

const fromPromise = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new WorkflowRequestError({ message: `${operation}: ${messageOf(error)}` }),
  });

const sqlFailure =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (error) =>
          new WorkflowRequestError({
            message: `Could not ${operation}: ${messageOf(error)}`,
          }),
      ),
    );

const mappingRows = (sql: SqlClient.SqlClient, projectId?: string) =>
  (projectId === undefined
    ? sql<MappingRow>`
        SELECT project_id, file, root, fingerprint, managed
        FROM workflow_project_files
        ORDER BY project_id, file
      `
    : sql<MappingRow>`
        SELECT project_id, file, root, fingerprint, managed
        FROM workflow_project_files
        WHERE project_id = ${projectId}
        ORDER BY file
      `
  ).pipe(sqlFailure("read project workflow mappings"));

const mappingRow = (sql: SqlClient.SqlClient, projectId: string, file: string) =>
  sql<MappingRow>`
    SELECT project_id, file, root, fingerprint, managed
    FROM workflow_project_files
    WHERE project_id = ${projectId} AND file = ${file}
  `.pipe(sqlFailure("read a project workflow mapping"));

const upsertMapping = (
  sql: SqlClient.SqlClient,
  row: {
    readonly projectId: string;
    readonly file: string;
    readonly root: string;
    readonly fingerprint: string;
    readonly managed: string;
  },
) =>
  sql`
    INSERT INTO workflow_project_files (project_id, file, root, fingerprint, managed)
    VALUES (
      ${row.projectId}, ${row.file}, ${row.root}, ${row.fingerprint}, ${row.managed}
    )
    ON CONFLICT(project_id, file) DO UPDATE SET
      root = excluded.root,
      fingerprint = excluded.fingerprint,
      managed = excluded.managed
  `.pipe(sqlFailure("record a project workflow mapping"));

const workflowNamesOfFile = (file: { readonly workflows: ReadonlyArray<string> }) =>
  file.workflows.flatMap((tag) => {
    const at = tag.lastIndexOf("@");
    return at > 0 ? [tag.slice(0, at)] : [];
  });

const disableTriggerNames = (sql: SqlClient.SqlClient, names: ReadonlyArray<string>) =>
  names.length === 0
    ? Effect.void
    : sql`
        UPDATE workflow_trigger_controls
        SET enabled = 0, next_at = NULL
        WHERE ${sql.in("workflow", [...new Set(names)])}
          AND (enabled != 0 OR next_at IS NOT NULL)
      `.pipe(sqlFailure("clear project workflow triggers"), Effect.asVoid);

const retireManaged = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  managed: string,
  read: WorkflowDefinitionFiles,
): Effect.Effect<Invalidation, WorkflowRequestError> =>
  Effect.gen(function* () {
    const file = read.files.find((entry) => entry.name === managed);
    if (file !== undefined) {
      yield* disableTriggerNames(sql, workflowNamesOfFile(file));
    }
    if (read.single) return { stillActive: file !== undefined };
    if (file !== undefined) {
      const removed = yield* definitions.remove(managed);
      if (!removed.changed) return { stillActive: true };
    }
    yield* fromPromise("remove a project workflow snapshot", () =>
      removeProjectSnapshot(read.directory, managed),
    );
    return { stillActive: false };
  });

const revokeRow = (sql: SqlClient.SqlClient, projectId: string, file: string) =>
  sql`
    UPDATE workflow_project_files
    SET fingerprint = ''
    WHERE project_id = ${projectId} AND file = ${file} AND fingerprint != ''
  `.pipe(sqlFailure("revoke a project workflow mapping"));

const invalidateMappingWithRead = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  row: MappingRow,
  read: WorkflowDefinitionFiles,
): Effect.Effect<Invalidation, WorkflowRequestError> =>
  revokeRow(sql, row.project_id, row.file).pipe(
    Effect.flatMap(() => retireManaged(sql, definitions, row.managed, read)),
  );

const invalidateMapping = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  row: MappingRow,
): Effect.Effect<Invalidation, WorkflowRequestError> =>
  Effect.gen(function* () {
    yield* revokeRow(sql, row.project_id, row.file);
    const read = yield* definitions.read;
    return yield* retireManaged(sql, definitions, row.managed, read);
  });

const requireProject = Effect.fn("requireProject")(function* (
  projectService: ProjectServiceShape,
  projectId: string,
) {
  if (projectId.trim() === "") return yield* fail("A project id is required.");
  const project = yield* projectService.getById(ProjectId.make(projectId)).pipe(
    Effect.mapError(
      (error) =>
        new WorkflowRequestError({
          message: `Could not read project ${projectId}: ${messageOf(error)}`,
        }),
    ),
  );
  if (Option.isNone(project)) return yield* fail(`Project ${projectId} was not found.`);
  if (project.value.deletedAt !== null) {
    return yield* fail(`Project ${projectId} was removed.`);
  }
  return project.value;
});

const toProjectFile = (
  file: ProjectWorkflowListing,
  row: MappingRow | undefined,
  root: string,
): WorkflowProjectFile => {
  const trusted =
    row !== undefined &&
    row.fingerprint !== "" &&
    row.fingerprint === file.fingerprint &&
    path.resolve(row.root) === root;
  return {
    file: file.file,
    source: file.source,
    fingerprint: file.fingerprint,
    trusted,
    ...(file.problem === undefined ? {} : { problem: file.problem }),
    dependencies: file.dependencies,
  };
};

const listFiles = (
  sql: SqlClient.SqlClient,
  projectId: string,
  project: Project,
): Effect.Effect<ReadonlyArray<WorkflowProjectFile>, WorkflowRequestError> =>
  Effect.gen(function* () {
    const root = path.resolve(project.workspaceRoot);
    const rows = yield* mappingRows(sql, projectId);
    const byFile = new Map(rows.map((row) => [row.file, row]));
    const files = yield* fromPromise("Could not list project workflows", () =>
      listProjectWorkflowFiles(project.workspaceRoot),
    );
    return files.map((file) => toProjectFile(file, byFile.get(file.file), root));
  });

const chooseManagedName = Effect.fn("chooseManagedName")(function* (
  sql: SqlClient.SqlClient,
  read: WorkflowDefinitionFiles,
  projectId: string,
  file: string,
  fingerprint: string,
) {
  const rows = yield* mappingRows(sql);
  const taken = new Set(
    rows
      .filter((row) => row.project_id !== projectId || row.file !== file)
      .map((row) => row.managed),
  );
  for (const entry of read.files) taken.add(entry.name);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const candidate = managedWorkflowFileName(projectId, file, fingerprint, attempt);
    if (!taken.has(candidate)) return candidate;
  }
  return yield* fail("Could not choose a unique managed workflow file name.");
});

const cleanupFailedActivation = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectId: string,
  file: string,
  managed: string,
): Effect.Effect<void, WorkflowRequestError> =>
  Effect.gen(function* () {
    yield* revokeRow(sql, projectId, file);
    const read = yield* definitions.read;
    yield* retireManaged(sql, definitions, managed, read);
  });

const prepareSnapshot = (
  directory: string,
  managed: string,
  tree: ProjectWorkflowTree,
): Effect.Effect<string, WorkflowRequestError> =>
  Effect.gen(function* () {
    const prepared = yield* fromPromise("Could not prepare the project workflow snapshot", () =>
      prepareProjectSnapshot(directory, managed, tree),
    );
    return prepared.mainSource;
  });

const snapshotSources = (tree: ProjectWorkflowTree, managed: string) =>
  Effect.try({
    try: () => projectSnapshotSources(tree, managed),
    catch: (error) =>
      new WorkflowRequestError({
        message: `Could not prepare the project workflow snapshot: ${messageOf(error)}`,
      }),
  });

const snapshotMatches = (
  directory: string,
  managed: string,
  tree: ProjectWorkflowTree,
): Effect.Effect<boolean, WorkflowRequestError> =>
  Effect.tryPromise({
    try: () => projectSnapshotMatches(directory, managed, tree),
    catch: (error) =>
      new WorkflowRequestError({
        message: `Could not check the project workflow snapshot: ${messageOf(error)}`,
      }),
  });

const activationProblem = (problems: ReadonlyArray<{ readonly message: string }>) =>
  problems.length === 0
    ? "The workflow engine did not accept the project snapshot."
    : problems.map((problem) => problem.message).join("\n");

const singleFileProblem =
  "This server reads its workflows from a single file, so project workflows cannot be activated here.";

const pendingRunsProblem =
  "The previous version still has unfinished runs or could not be removed, so the new version was not activated. Try again once those runs end.";

const installationProblem = (
  read: WorkflowDefinitionFiles,
  managed: string,
  mainSource: string,
): string | undefined => {
  const entry = read.files.find((file) => file.name === managed);
  if (entry === undefined) {
    return "The workflow engine did not accept the project snapshot.";
  }
  if (entry.source !== mainSource) {
    return "The project workflow snapshot does not match the saved source.";
  }
  if (entry.problems.length > 0) {
    return entry.problems.map((problem) => problem.message).join("\n");
  }
  if (entry.workflows.length === 0) {
    return "The project workflow did not register any workflows.";
  }
  return undefined;
};

const verifyInstallation = (
  definitions: DefinitionsService,
  directory: string,
  managed: string,
  mainSource: string,
  tree: ProjectWorkflowTree,
): Effect.Effect<string | undefined, WorkflowRequestError> =>
  Effect.gen(function* () {
    const read = yield* definitions.read;
    const problem = installationProblem(read, managed, mainSource);
    if (problem !== undefined) return problem;
    const matches = yield* snapshotMatches(directory, managed, tree);
    return matches ? undefined : "The project workflow helpers did not match the snapshot.";
  });

const installSnapshot = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  input: {
    readonly projectId: string;
    readonly file: string;
    readonly root: string;
    readonly fingerprint: string;
    readonly managed: string;
    readonly directory: string;
    readonly mainSource: string;
    readonly tree: ProjectWorkflowTree;
  },
): Effect.Effect<void, WorkflowRequestError> =>
  Effect.gen(function* () {
    yield* upsertMapping(sql, {
      projectId: input.projectId,
      file: input.file,
      root: input.root,
      fingerprint: input.fingerprint,
      managed: input.managed,
    });
    const saved = yield* definitions.save(input.managed, input.mainSource);
    let problem: string | undefined;
    if (!saved.changed || saved.problems.length > 0) {
      problem = activationProblem(saved.problems);
    } else {
      problem = yield* verifyInstallation(
        definitions,
        input.directory,
        input.managed,
        input.mainSource,
        input.tree,
      );
    }
    if (problem !== undefined) {
      yield* cleanupFailedActivation(sql, definitions, input.projectId, input.file, input.managed);
      return yield* fail(problem);
    }
  });

const activateTree = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectId: string,
  file: string,
  root: string,
  tree: ProjectWorkflowTree,
): Effect.Effect<void, WorkflowRequestError> =>
  Effect.gen(function* () {
    const read = yield* definitions.read;
    if (read.single) return yield* fail(singleFileProblem);
    const rows = yield* mappingRow(sql, projectId, file);
    const existing = rows[0];
    if (existing !== undefined) {
      const sources = yield* snapshotSources(tree, existing.managed);
      const installed =
        installationProblem(read, existing.managed, sources.mainSource) === undefined;
      let exact = false;
      if (installed) {
        exact = yield* snapshotMatches(read.directory, existing.managed, tree);
      }
      if (exact) {
        if (existing.fingerprint === tree.fingerprint && path.resolve(existing.root) === root) {
          return;
        }
        yield* installSnapshot(sql, definitions, {
          projectId,
          file,
          root,
          fingerprint: tree.fingerprint,
          managed: existing.managed,
          directory: read.directory,
          mainSource: sources.mainSource,
          tree,
        });
        return;
      }
      const invalidated = yield* invalidateMappingWithRead(sql, definitions, existing, read);
      if (invalidated.stillActive) {
        return yield* fail(pendingRunsProblem);
      }
    }
    const refreshed = yield* definitions.read;
    if (refreshed.single) return yield* fail(singleFileProblem);
    const managed = yield* chooseManagedName(sql, refreshed, projectId, file, tree.fingerprint);
    const mainSource = yield* prepareSnapshot(refreshed.directory, managed, tree);
    yield* installSnapshot(sql, definitions, {
      projectId,
      file,
      root,
      fingerprint: tree.fingerprint,
      managed,
      directory: refreshed.directory,
      mainSource,
      tree,
    });
  });

const discardMappingAfterFailure = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectId: string,
  file: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const rows = yield* mappingRow(sql, projectId, file).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not read a project workflow mapping after a failed save", {
          projectId,
          file,
          cause: error.message,
        }).pipe(Effect.as([] as ReadonlyArray<MappingRow>)),
      ),
    );
    const row = rows[0];
    if (row === undefined) return;
    const invalidated = yield* invalidateMapping(sql, definitions, row).pipe(Effect.result);
    if (invalidated._tag === "Failure") {
      yield* Effect.logWarning("Could not revoke a project workflow mapping after a failed save", {
        projectId,
        file,
        cause: invalidated.failure.message,
      });
    }
  });

const trustAction = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectService: ProjectServiceShape,
  input: Extract<ProjectActionInput, { readonly action: "trust" }>,
): Effect.Effect<WorkflowStudioResult, WorkflowRequestError> =>
  Effect.gen(function* () {
    if (!input.enabled) {
      const fetched = yield* projectService
        .getById(ProjectId.make(input.projectId), { includeDeleted: true })
        .pipe(Effect.result);
      if (fetched._tag === "Failure") {
        return yield* fail(
          `Could not read project ${input.projectId}: ${messageOf(fetched.failure)}`,
        );
      }
      const project = fetched.success;
      const rows = yield* mappingRow(sql, input.projectId, input.file);
      const row = rows[0];
      if (row !== undefined) {
        yield* invalidateMapping(sql, definitions, row);
      } else if (Option.isNone(project) || project.value.deletedAt !== null) {
        return yield* fail(`Project ${input.projectId} was not found.`);
      }
      const files =
        Option.isSome(project) && project.value.deletedAt === null
          ? yield* listFiles(sql, input.projectId, project.value)
          : [];
      return { files };
    }
    const project = yield* requireProject(projectService, input.projectId);
    if (!isProjectWorkflowFile(input.file)) {
      return yield* fail(
        `"${input.file}" is not a workflow file name. Use letters, digits, dashes, underscores and dots, ending in .ts, .mts, .js or .mjs.`,
      );
    }
    const root = path.resolve(project.workspaceRoot);
    const tree = yield* fromPromise("Could not read the project workflow", () =>
      readProjectWorkflowTree(project.workspaceRoot, input.file),
    );
    if (input.fingerprint === "" || tree.fingerprint !== input.fingerprint) {
      return yield* fail(
        `${input.file} changed since it was loaded. Refresh the project workflows and try again.`,
      );
    }
    yield* activateTree(sql, definitions, input.projectId, input.file, root, tree);
    return { files: yield* listFiles(sql, input.projectId, project) };
  });

const saveAction = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectService: ProjectServiceShape,
  input: Extract<ProjectActionInput, { readonly action: "saveProject" }>,
): Effect.Effect<WorkflowStudioResult, WorkflowRequestError> =>
  Effect.gen(function* () {
    const project = yield* requireProject(projectService, input.projectId);
    if (!isProjectWorkflowFile(input.file)) {
      return yield* fail(
        `"${input.file}" is not a workflow file name. Use letters, digits, dashes, underscores and dots, ending in .ts, .mts, .js or .mjs.`,
      );
    }
    if (Buffer.byteLength(input.source, "utf8") > MAX_PROJECT_WORKFLOW_BYTES) {
      return yield* fail(`${input.file} is larger than ${MAX_PROJECT_WORKFLOW_BYTES} bytes.`);
    }
    const read = yield* definitions.read;
    if (read.single) return yield* fail(singleFileProblem);
    const state = yield* fromPromise("Could not read the project workflow", () =>
      inspectProjectWorkflowState(project.workspaceRoot, input.file),
    );
    if (!state.exists) {
      if (input.fingerprint !== "") {
        return yield* fail(
          `${input.file} was removed or changed on disk. Refresh the project workflows and try again.`,
        );
      }
    } else {
      if (input.fingerprint === "") {
        return yield* fail(
          `${input.file} already exists. Review its current source before saving over it.`,
        );
      }
      if (state.fingerprint !== input.fingerprint) {
        return yield* fail(
          `${input.file} changed on disk since it was loaded. Refresh the project workflows and try again.`,
        );
      }
    }
    const root = path.resolve(project.workspaceRoot);
    if (!state.exists || state.source !== input.source) {
      yield* fromPromise(`Could not save ${input.file}`, () =>
        writeProjectWorkflowSource(project.workspaceRoot, input.file, input.source),
      );
      const rows = yield* mappingRow(sql, input.projectId, input.file);
      const row = rows[0];
      if (row !== undefined) {
        const invalidated = yield* invalidateMapping(sql, definitions, row);
        if (invalidated.stillActive) {
          return yield* fail(pendingRunsProblem);
        }
      }
    }
    const inspected = yield* Effect.result(
      fromPromise("Could not read the project workflow", () =>
        readProjectWorkflowTree(project.workspaceRoot, input.file),
      ),
    );
    if (inspected._tag === "Failure") {
      yield* discardMappingAfterFailure(sql, definitions, input.projectId, input.file);
      return yield* inspected.failure;
    }
    const tree = inspected.success;
    if (tree.source !== input.source) {
      yield* discardMappingAfterFailure(sql, definitions, input.projectId, input.file);
      return yield* fail(
        `${input.file} changed on disk while saving. Refresh the project workflows and try again.`,
      );
    }
    yield* activateTree(sql, definitions, input.projectId, input.file, root, tree);
    return { files: yield* listFiles(sql, input.projectId, project) };
  });

const projectFilesAction = (
  sql: SqlClient.SqlClient,
  projectService: ProjectServiceShape,
  input: Extract<ProjectActionInput, { readonly action: "project" }>,
): Effect.Effect<WorkflowStudioResult, WorkflowRequestError> =>
  Effect.gen(function* () {
    const project = yield* requireProject(projectService, input.projectId);
    return { files: yield* listFiles(sql, input.projectId, project) };
  });

export const projectAction = (
  input: ProjectActionInput,
): Effect.Effect<
  WorkflowStudioResult,
  WorkflowRequestError,
  SqlClient.SqlClient | ProjectService.ProjectService | WorkflowRuntime.WorkflowDefinitions
> =>
  mutationLock.withPermits(1)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projectService = yield* ProjectService.ProjectService;
      const definitions = yield* definitionsTag;
      switch (input.action) {
        case "project":
          return yield* projectFilesAction(sql, projectService, input);
        case "saveProject":
          return yield* saveAction(sql, definitions, projectService, input);
        case "trust":
          return yield* trustAction(sql, definitions, projectService, input);
      }
    }),
  );

const revokeDetected = (
  sql: SqlClient.SqlClient,
  row: Pick<MappingRow, "project_id" | "file" | "root" | "fingerprint">,
  detectedFingerprint: string,
): Effect.Effect<void, WorkflowRequestError> =>
  Effect.gen(function* () {
    const revoked = yield* sql<{ readonly managed: string }>`
      UPDATE workflow_project_files
      SET fingerprint = ''
      WHERE project_id = ${row.project_id}
        AND file = ${row.file}
        AND fingerprint = ${detectedFingerprint}
        AND fingerprint != ''
      RETURNING managed
    `.pipe(sqlFailure("revoke a project workflow mapping"));
    const managed = revoked[0]?.managed;
    if (managed === undefined) return;
    const runtime = yield* Effect.promise(() => import("./WorkflowRuntime.ts"));
    const definitions = yield* Effect.serviceOption(runtime.WorkflowDefinitions);
    if (Option.isNone(definitions)) return;
    const read = yield* definitions.value.read;
    yield* retireManaged(sql, definitions.value, managed, read);
  });

const revokeInvalid = (
  sql: SqlClient.SqlClient,
  row: MappingRow,
  fingerprint: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const revoked = yield* revokeDetected(sql, row, fingerprint).pipe(Effect.result);
    if (revoked._tag === "Failure") {
      yield* Effect.logWarning("Could not revoke a stale project workflow mapping", {
        projectId: row.project_id,
        file: row.file,
        cause: revoked.failure.message,
      });
    }
  });

export const projectSnapshotValid = (
  projectId: string,
  file: string,
  fingerprint: string,
): Effect.Effect<boolean, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    if (fingerprint === "" || !isProjectWorkflowFile(file)) return false;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<MappingRow>`
      SELECT project_id, file, root, fingerprint, managed
      FROM workflow_project_files
      WHERE project_id = ${projectId} AND file = ${file}
    `.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read a project workflow mapping", {
          projectId,
          file,
          cause: messageOf(cause),
        }).pipe(Effect.as([] as ReadonlyArray<MappingRow>)),
      ),
    );
    const row = rows[0];
    if (row === undefined || row.fingerprint === "" || row.fingerprint !== fingerprint) {
      return false;
    }
    const inspected = yield* Effect.tryPromise({
      try: () => inspectProjectWorkflow(row.root, file),
      catch: (error) =>
        error instanceof ProjectWorkflowError
          ? error
          : new WorkflowRequestError({ message: messageOf(error) }),
    }).pipe(Effect.result);
    if (inspected._tag === "Failure") {
      if (inspected.failure instanceof ProjectWorkflowError) {
        yield* revokeInvalid(sql, row, fingerprint);
      } else {
        yield* Effect.logWarning("Could not read a project workflow while checking its mapping", {
          projectId,
          file,
          cause: messageOf(inspected.failure),
        });
      }
      return false;
    }
    if (inspected.success.problem !== undefined || inspected.success.fingerprint !== fingerprint) {
      yield* revokeInvalid(sql, row, fingerprint);
      return false;
    }
    return true;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Checking whether a project workflow snapshot is still active failed", {
        projectId,
        file,
        cause: messageOf(cause),
      }).pipe(Effect.as(false)),
    ),
  );

const syncRow = (
  sql: SqlClient.SqlClient,
  definitions: DefinitionsService,
  projectService: ProjectServiceShape,
  definitionsRead: WorkflowDefinitionFiles,
  row: MappingRow,
): Effect.Effect<void, WorkflowRequestError> =>
  Effect.gen(function* () {
    const current = definitionsRead.files.find((entry) => entry.name === row.managed);
    if (row.fingerprint === "") {
      if (current === undefined) return;
      yield* retireManaged(sql, definitions, row.managed, definitionsRead);
      return;
    }
    if (row.project_id.trim() === "") {
      yield* invalidateMappingWithRead(sql, definitions, row, definitionsRead);
      return;
    }
    const fetched = yield* projectService
      .getById(ProjectId.make(row.project_id), { includeDeleted: true })
      .pipe(Effect.result);
    if (fetched._tag === "Failure") {
      yield* Effect.logWarning("Could not read a project workflow's project", {
        projectId: row.project_id,
        file: row.file,
        cause: messageOf(fetched.failure),
      });
      return;
    }
    const project = fetched.success;
    if (
      Option.isNone(project) ||
      project.value.deletedAt !== null ||
      path.resolve(project.value.workspaceRoot) !== path.resolve(row.root)
    ) {
      yield* invalidateMappingWithRead(sql, definitions, row, definitionsRead);
      return;
    }
    const inspected = yield* Effect.tryPromise({
      try: () => readProjectWorkflowTree(project.value.workspaceRoot, row.file),
      catch: (error) =>
        error instanceof ProjectWorkflowError
          ? error
          : new WorkflowRequestError({ message: messageOf(error) }),
    }).pipe(Effect.result);
    if (inspected._tag === "Failure") {
      if (!(inspected.failure instanceof ProjectWorkflowError)) {
        yield* Effect.logWarning("Could not read a project workflow while checking its mapping", {
          projectId: row.project_id,
          file: row.file,
          cause: messageOf(inspected.failure),
        });
        return;
      }
      yield* invalidateMappingWithRead(sql, definitions, row, definitionsRead);
      return;
    }
    if (inspected.success.fingerprint !== row.fingerprint) {
      yield* invalidateMappingWithRead(sql, definitions, row, definitionsRead);
      return;
    }
    if (definitionsRead.single) return;
    if (current !== undefined) {
      const sources = yield* snapshotSources(inspected.success, row.managed);
      const matches = yield* snapshotMatches(
        definitionsRead.directory,
        row.managed,
        inspected.success,
      );
      if (current.source === sources.mainSource && matches) return;
      yield* invalidateMappingWithRead(sql, definitions, row, definitionsRead);
      return;
    }
    const mainSource = yield* prepareSnapshot(
      definitionsRead.directory,
      row.managed,
      inspected.success,
    );
    const saved = yield* definitions.save(row.managed, mainSource);
    if (!saved.changed || saved.problems.length > 0) {
      yield* cleanupFailedActivation(sql, definitions, row.project_id, row.file, row.managed);
    }
  });

export const syncProjectWorkflows: Effect.Effect<
  void,
  never,
  SqlClient.SqlClient | WorkflowRuntime.WorkflowDefinitions | ProjectService.ProjectService
> = mutationLock
  .withPermits(1)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const definitions = yield* definitionsTag;
      const projectService = yield* ProjectService.ProjectService;
      const rows = yield* sql<MappingRow>`
      SELECT project_id, file, root, fingerprint, managed
      FROM workflow_project_files
      ORDER BY project_id, file
    `.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not read project workflow mappings", {
            cause: messageOf(cause),
          }).pipe(Effect.as([] as ReadonlyArray<MappingRow>)),
        ),
      );
      if (rows.length === 0) return;
      const definitionsRead = yield* definitions.read;
      if (
        definitionsRead.problems.some((problem) =>
          problem.message.startsWith("Workflows are off on this server"),
        )
      ) {
        return;
      }
      for (const row of rows) {
        yield* syncRow(sql, definitions, projectService, definitionsRead, row).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not reconcile a project workflow mapping", {
              projectId: row.project_id,
              file: row.file,
              cause: error.message,
            }),
          ),
        );
      }
    }),
  )
  .pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Syncing project workflows failed", { cause: messageOf(cause) }),
    ),
  );
