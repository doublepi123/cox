import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import WorkflowStudioMigration from "../persistence/Migrations/160_WorkflowStudio.ts";
import { every, webhook } from "./triggers.ts";
import * as WorkflowAdmission from "./WorkflowAdmission.ts";
import { type WorkflowDefinition, workflow } from "./workflow.ts";

const withDatabase = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const migrated = Layer.effectDiscard(WorkflowStudioMigration);
    return yield* Effect.provide(
      use,
      migrated.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const globalDefinition = {
  ...workflow("global-wf", { version: 1, payload: Schema.Struct({}) }, () => Effect.void),
  file: "global.ts",
  fingerprint: "fp-global",
  description: "A global workflow",
  phases: ["Prepare"],
};

const projectDefinition = {
  ...workflow("project-wf", { version: 1, payload: Schema.Struct({}) }, () => Effect.void),
  file: "cox-project-abc.ts",
  fingerprint: "fp-managed",
};

const insertControl = (workflowName: string, fingerprint: string, enabled: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO workflow_trigger_controls (workflow, fingerprint, enabled)
      VALUES (${workflowName}, ${fingerprint}, ${enabled ? 1 : 0})
      ON CONFLICT (workflow) DO UPDATE SET
        fingerprint = excluded.fingerprint,
        enabled = excluded.enabled
    `;
  });

it.effect(
  "global triggers default on, matching switches control them, and edits never re-enable a disabled trigger",
  () =>
    withDatabase(
      Effect.gen(function* () {
        const bySchedule = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isTrue(bySchedule.allowed);

        yield* insertControl("global-wf", "fp-global", false);
        const disabled = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isFalse(disabled.allowed);
        assert.equal(!disabled.allowed && disabled.kind, "disabled");
        const manual = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "manual",
        });
        assert.isTrue(manual.allowed);
        const studio = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "studio",
          studio: { fingerprint: "fp-global" },
        });
        assert.isTrue(studio.allowed);
        const stale = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "studio",
          studio: { fingerprint: "older" },
        });
        assert.isFalse(stale.allowed);
        assert.equal(!stale.allowed && stale.kind, "stale");

        // A switch saved for older content stays off; changing the workflow never re-enables it.
        yield* insertControl("global-wf", "fp-other", false);
        const changedDisabled = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isFalse(changedDisabled.allowed);
        assert.equal(!changedDisabled.allowed && changedDisabled.kind, "disabled");

        // An enabled grant for older content requires approval again on the new content.
        yield* insertControl("global-wf", "fp-other", true);
        const changedGrant = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isFalse(changedGrant.allowed);
        assert.equal(!changedGrant.allowed && changedGrant.kind, "disabled");

        yield* insertControl("global-wf", "fp-global", true);
        const enabledAgain = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isTrue(enabledAgain.allowed);

        // Diagnostics rows carry no explicit switch or fingerprint, so the default stays on.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM workflow_trigger_controls WHERE workflow = 'global-wf'`;
        yield* WorkflowAdmission.recordTriggerFire({
          workflow: "global-wf",
          outcome: "blocked",
          reason: "A blocked attempt",
          at: "2026-01-01T00:00:00.000Z",
        });
        const diagnosed = (yield* WorkflowAdmission.readTriggerControls()).get("global-wf");
        assert.isNull(diagnosed?.fingerprint);
        const automatic = yield* WorkflowAdmission.admitStart({
          definition: globalDefinition,
          origin: "schedule",
        });
        assert.isTrue(automatic.allowed);
      }),
    ),
);

it.effect(
  "project workflows fail closed without an approved mapping and require a matching trigger switch",
  () =>
    withDatabase(
      Effect.gen(function* () {
        const calls: Array<readonly [string, string, string]> = [];
        const dependencies = (valid: boolean): WorkflowAdmission.AdmissionDependencies => ({
          projectSnapshotValid: (projectId, file, fingerprint) =>
            Effect.sync(() => {
              calls.push([projectId, file, fingerprint]);
              return valid;
            }),
        });

        const missing = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "manual" },
          dependencies(true),
        );
        assert.isFalse(missing.allowed);
        assert.equal(!missing.allowed && missing.kind, "unapproved");
        assert.lengthOf(calls, 0);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO workflow_project_files (project_id, file, root, fingerprint, managed)
        VALUES ('project-1', 'release.ts', '/projects/one', 'fp-project', 'cox-project-abc.ts')
      `;
        const manual = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "manual" },
          dependencies(true),
        );
        assert.isTrue(manual.allowed);
        assert.equal(manual.allowed && manual.projectId, "project-1");
        assert.deepStrictEqual(calls.at(-1), ["project-1", "release.ts", "fp-project"]);

        // A project workflow's automatic triggers need their own switch for this definition.
        const autoOff = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "schedule" },
          dependencies(true),
        );
        assert.isFalse(autoOff.allowed);
        assert.equal(!autoOff.allowed && autoOff.kind, "disabled");

        // A diagnostics row does not grant a project workflow automatic triggers either.
        yield* WorkflowAdmission.recordTriggerFire({
          workflow: "project-wf",
          outcome: "blocked",
          reason: "Automatic triggers are disabled",
          at: "2026-01-01T00:00:00.000Z",
        });
        const diagnosed = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "schedule" },
          dependencies(true),
        );
        assert.isFalse(diagnosed.allowed);
        assert.equal(!diagnosed.allowed && diagnosed.kind, "disabled");

        yield* insertControl("project-wf", "fp-managed", true);
        const enabled = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "schedule" },
          dependencies(true),
        );
        assert.isTrue(enabled.allowed);

        yield* insertControl("project-wf", "fp-old", true);
        const mismatch = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "schedule" },
          dependencies(true),
        );
        assert.isFalse(mismatch.allowed);
        assert.equal(!mismatch.allowed && mismatch.kind, "disabled");

        yield* insertControl("project-wf", "fp-managed", true);
        const untrusted = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "manual" },
          dependencies(false),
        );
        assert.isFalse(untrusted.allowed);
        assert.equal(!untrusted.allowed && untrusted.kind, "unapproved");

        const before = calls.length;
        yield* sql`UPDATE workflow_project_files SET fingerprint = '' WHERE managed = 'cox-project-abc.ts'`;
        const revoked = yield* WorkflowAdmission.admitStart(
          { definition: projectDefinition, origin: "manual" },
          dependencies(true),
        );
        assert.isFalse(revoked.allowed);
        assert.equal(!revoked.allowed && revoked.kind, "stale");
        assert.lengthOf(calls, before);

        const otherFile = {
          ...projectDefinition,
          file: "cox-project-other.ts",
        };
        const missingExact = yield* WorkflowAdmission.admitStart(
          { definition: otherFile, origin: "manual" },
          dependencies(true),
        );
        assert.isFalse(missingExact.allowed);
        assert.equal(!missingExact.allowed && missingExact.kind, "unapproved");
      }),
    ),
);

it.effect("trigger diagnostics keep switches, update schedules and carry no raw secrets", () =>
  withDatabase(
    Effect.gen(function* () {
      yield* insertControl("diagnosed", "fp-diagnosed", true);
      yield* WorkflowAdmission.recordTriggerFire({
        workflow: "diagnosed",
        outcome: "failed",
        reason: "Authorization: Bearer SECRET password=hunter2 token=abc",
        at: "2026-01-01T00:00:00.000Z",
      });
      const afterFire = yield* WorkflowAdmission.readTriggerControls();
      const control = afterFire.get("diagnosed");
      assert.equal(control?.fingerprint, "fp-diagnosed");
      assert.equal(Number(control?.enabled), 1);
      assert.equal(control?.outcome, "failed");
      assert.isString(control?.last_at);
      assert.isNull(control?.run_id);
      assert.notMatch(control?.reason ?? "", /SECRET|hunter2|abc/);
      assert.match(control?.reason ?? "", /redacted/);

      yield* WorkflowAdmission.setTriggerNext("diagnosed", "2026-01-01T01:00:00.000Z");
      yield* WorkflowAdmission.setTriggerNext("diagnosed", "2026-01-01T01:00:00.000Z");
      const afterNext = (yield* WorkflowAdmission.readTriggerControls()).get("diagnosed");
      assert.equal(afterNext?.next_at, "2026-01-01T01:00:00.000Z");
      assert.equal(afterNext?.fingerprint, "fp-diagnosed");
      assert.equal(Number(afterNext?.enabled), 1);
      assert.equal(afterNext?.outcome, "failed");
      assert.equal(afterNext?.last_at, control?.last_at);

      yield* WorkflowAdmission.recordTriggerFire({
        workflow: "diagnosed",
        outcome: "started",
        runId: "run-1",
        nextAt: "2026-01-01T02:00:00.000Z",
        at: "2026-01-01T01:00:00.000Z",
      });
      const started = (yield* WorkflowAdmission.readTriggerControls()).get("diagnosed");
      assert.equal(started?.outcome, "started");
      assert.equal(started?.run_id, "run-1");
      assert.equal(started?.next_at, "2026-01-01T02:00:00.000Z");
      assert.deepStrictEqual(WorkflowAdmission.lastFireOf(started), {
        at: "2026-01-01T01:00:00.000Z",
        outcome: "started",
        reason: "",
        runId: "run-1",
      });
      assert.isUndefined(WorkflowAdmission.lastFireOf(undefined));

      yield* WorkflowAdmission.recordTriggerBlockedOnce({
        workflow: "polled",
        reason: "Automatic triggers for workflow polled are disabled.",
      });
      yield* WorkflowAdmission.recordTriggerBlockedOnce({
        workflow: "polled",
        reason: "Automatic triggers for workflow polled are disabled.",
      });
      const blocked = (yield* WorkflowAdmission.readTriggerControls()).get("polled");
      assert.equal(blocked?.outcome, "blocked");
      assert.match(blocked?.reason ?? "", /disabled/);
    }),
  ),
);

it.effect(
  "a studio snapshot keeps safe input and metadata, never overwrites, and automatic triggers keep none",
  () =>
    withDatabase(
      Effect.gen(function* () {
        const definition = {
          ...workflow("snap", { version: 1, payload: Schema.Struct({}) }, () => Effect.void),
          file: "snap.ts",
          fingerprint: "fp-snap",
          source: "export default Cox.workflow('snap', …);",
          phases: ["Prepare", "Ship"],
        };
        yield* WorkflowAdmission.persistRunSnapshot({
          runId: "run-studio",
          origin: "studio",
          definition,
          input: {
            keep: "yes",
            password: "hunter2",
            headers: { authorization: "Bearer SECRET" },
            nested: { token: "abc", kept: "ok" },
          },
          threadId: "thread-1",
          wake: true,
        });
        yield* WorkflowAdmission.persistRunSnapshot({
          runId: "run-studio",
          origin: "manual",
          definition,
          input: { keep: "overwrite" },
        });
        yield* WorkflowAdmission.persistRunSnapshot({
          runId: "run-hook",
          origin: "webhook",
          definition,
          input: {
            method: "POST",
            headers: { authorization: "Bearer SECRET" },
            body: "password=hunter2",
          },
        });
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          readonly run_id: string;
          readonly origin: string;
          readonly input_json: string | null;
          readonly source: string | null;
          readonly fingerprint: string | null;
          readonly thread_id: string | null;
          readonly wake: number | bigint;
          readonly delivered: number | bigint;
          readonly phases_json: string | null;
        }>`
        SELECT run_id, origin, input_json, source, fingerprint, thread_id, wake, delivered, phases_json
        FROM workflow_studio_runs ORDER BY run_id
      `;
        assert.lengthOf(rows, 2);
        const studio = rows.find((row) => row.run_id === "run-studio");
        assert.equal(studio?.origin, "studio");
        assert.equal(studio?.source, definition.source);
        assert.equal(studio?.fingerprint, "fp-snap");
        assert.equal(studio?.thread_id, "thread-1");
        assert.equal(Number(studio?.wake), 1);
        assert.equal(Number(studio?.delivered), 0);
        assert.deepStrictEqual(JSON.parse(studio!.phases_json!), ["Prepare", "Ship"]);
        assert.deepStrictEqual(JSON.parse(studio!.input_json!), {
          keep: "yes",
          nested: { kept: "ok" },
        });
        const hook = rows.find((row) => row.run_id === "run-hook");
        assert.equal(hook?.origin, "webhook");
        assert.isNull(hook?.input_json);
        assert.notMatch(JSON.stringify(hook), /SECRET|hunter2/);
      }),
    ),
);

it.effect("catalog entries carry the payload schema, triggers and optional status", () =>
  withDatabase(
    Effect.gen(function* () {
      const triggers: WorkflowDefinition["triggers"] = [
        every("5 minutes"),
        webhook("push"),
        { kind: "pullRequests", id: "prs", project: "project-1" },
      ];
      const definition = {
        ...workflow(
          "global-wf",
          { version: 1, payload: Schema.Struct({ note: Schema.String }) },
          () => Effect.void,
        ),
        triggers,
        file: "global.ts",
        fingerprint: "fp-global",
        description: "A global workflow",
        phases: ["Prepare"],
      };
      const entry = yield* WorkflowAdmission.catalogEntry(definition, {
        enabled: true,
        projectId: "project-1",
        nextAt: "2026-01-01T00:05:00.000Z",
        lastFire: { at: "2026-01-01T00:00:00.000Z", outcome: "started", reason: "", runId: "r" },
      });
      assert.deepInclude(entry, {
        name: "global-wf",
        version: 1,
        file: "global.ts",
        fingerprint: "fp-global",
        description: "A global workflow",
        phases: ["Prepare"],
        triggers: ["every 5m", "webhook push", "new pull requests in project-1"],
        enabled: true,
        projectId: "project-1",
        nextAt: "2026-01-01T00:05:00.000Z",
      });
      assert.deepInclude(entry.lastFire ?? {}, {
        at: "2026-01-01T00:00:00.000Z",
        outcome: "started",
        reason: "",
        runId: "r",
      });
      const properties =
        entry.schema !== null && typeof entry.schema === "object"
          ? Object.getOwnPropertyDescriptor(entry.schema, "properties")?.value
          : undefined;
      assert.isObject(properties);
      if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
        assert.property(properties, "note");
      }

      const plain = yield* WorkflowAdmission.catalogEntry(
        { ...workflow("plain", { version: 2, payload: Schema.Struct({}) }, () => Effect.void) },
        { enabled: false },
      );
      assert.equal(plain.file, "");
      assert.equal(plain.fingerprint, "");
      assert.equal(plain.description, "");
      assert.deepStrictEqual(plain.phases, []);
      assert.deepStrictEqual(plain.triggers, []);
      assert.isUndefined(plain.projectId);
      assert.isUndefined(plain.nextAt);
      assert.isUndefined(plain.lastFire);
    }),
  ),
);
