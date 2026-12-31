import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { summarizeTasks } from "./ProjectKnowledge.ts";
import { withTaskTitles } from "./TaskTitles.ts";

const encodeInput = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "selects only the originating generated title or a verified team's plan title without renaming tasks",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, project_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT, ordinal INTEGER, payload_json TEXT)`;
      yield* sql`CREATE TABLE workflow_runs(run_id TEXT, workflow TEXT, input_json TEXT)`;
      yield* sql`CREATE TABLE workflow_steps(run_id TEXT, name TEXT, status TEXT, result_json TEXT)`;
      const project = ProjectId.make("app");
      const threadId = ThreadId.make("execution");
      const original = "Please investigate and fix the layout problem on the task board";
      const seed = original.slice(0, 50).trimEnd() + "...";
      const entry: KnowledgeEntry = {
        id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
        kind: "todo",
        title: seed,
        body: original,
        author: "user",
        category: "",
        priority: "normal",
        done: true,
        threadId,
        source: null,
        planId: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        dependsOn: [],
        comments: [],
        personal: false,
        shared: false,
        task: { executions: [{ threadId, messageId: "initial" }] },
      };
      const team = {
        ...entry,
        id: "7ae88eca-fb84-438c-9f56-50739a06fea2",
        title: original,
        threadId: null,
        task: { runs: [{ id: "delivery", title: original, at: entry.createdAt }] },
      };
      const data: KnowledgeSnapshot = {
        revision: "r1",
        entries: [entry, team],
        pins: [],
        toolsEnabled: true,
        memoryEnabled: false,
        repositoryEnabled: false,
      };
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('execution','app','Fix task layout',NULL,'{"titleRenamed":false}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('execution',1,'{"userMessageId":"initial"}')`;
      const input = yield* encodeInput({
        projectId: project,
        taskId: team.id,
      });
      yield* sql`INSERT INTO workflow_runs VALUES ('delivery','cox-task-team',${input})`;
      yield* sql`INSERT INTO workflow_steps VALUES ('delivery','plan','completed','{"title":"Repair the task board"}')`;
      const decorated = yield* withTaskTitles(sql, project, data);
      expect(decorated.entries).toEqual(data.entries);
      expect(
        summarizeTasks(decorated).map(({ title, displayTitle }) => [title, displayTitle]),
      ).toEqual([
        [seed, "Fix task layout"],
        [original, "Repair the task board"],
      ]);
      expect(
        (yield* withTaskTitles(sql, ProjectId.make("other"), data)).taskTitles,
      ).toBeUndefined();
      for (const edited of [
        { ...entry, title: "A custom name" },
        { ...entry, task: { ...entry.task, manualTitle: true as const } },
        { ...entry, task: { executions: [{ threadId, messageId: "later" }] } },
        { ...team, id: entry.id },
      ]) {
        expect(
          (yield* withTaskTitles(sql, project, { ...data, entries: [edited] })).taskTitles,
        ).toBeUndefined();
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"titleRenamed":true}'`;
      expect(
        (yield* withTaskTitles(sql, project, { ...data, entries: [entry] })).taskTitles,
      ).toBeUndefined();
      yield* sql`UPDATE workflow_steps SET result_json = json_quote(${"Title: Fixed team task\nPlan details"})`;
      expect((yield* withTaskTitles(sql, project, data)).taskTitles).toEqual({
        [team.id]: "Fixed team task",
      });
      yield* sql`UPDATE workflow_steps SET result_json = json_quote(${"Plan details only"})`;
      expect((yield* withTaskTitles(sql, project, data)).taskTitles).toBeUndefined();
      yield* sql`INSERT INTO workflow_runs VALUES ('retry','cox-task-team',${input})`;
      yield* sql`INSERT INTO workflow_steps VALUES ('retry','plan','completed','{"title":"Test the new layout"}')`;
      const retried = {
        ...team,
        task: { runs: [...team.task.runs, { id: "retry", title: original, at: entry.createdAt }] },
      };
      expect(
        (yield* withTaskTitles(sql, project, { ...data, entries: [retried] })).taskTitles,
      ).toEqual({
        [team.id]: "Test the new layout",
      });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
