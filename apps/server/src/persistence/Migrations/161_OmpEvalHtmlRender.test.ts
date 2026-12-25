import { assert, it } from "@effect/vitest";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../../attachmentStore.ts";
import { runMigrations } from "../Migrations.ts";
import Migration0161 from "./161_OmpEvalHtmlRender.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));
const threadId = "thread-1";
const updatedAt = "2026-12-25T00:00:00.000Z";
const attachmentId = createAttachmentId(threadId, "html")!;
const reference = {
  attachmentId,
  title: "样张",
  height: 297,
  heights: [
    [320, 244],
    [375, 286],
  ] as ReadonlyArray<readonly [number, number]>,
};
const renderOutput = JSON.stringify({
  htmlRender: reference,
  message: "Shown to the reader above your reply.",
});
const baseItem = {
  id: "turn-item:omp-eval-render",
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: "eval",
  startedAt: updatedAt,
  completedAt: updatedAt,
  updatedAt,
  nativeItemRef: { driver: "omp", nativeId: "call-1", strength: "strong" },
  type: "dynamic_tool",
  toolName: "eval",
  input: {
    language: "js",
    code: "print(await cox.html_render({html: page, title: '样张', height: 297}))",
  },
  output: renderOutput,
};
const evalItem = (
  id: string,
  ordinal: number,
  overrides: Partial<Omit<typeof baseItem, "id" | "ordinal">> = {},
): typeof baseItem => ({
  ...baseItem,
  id,
  ordinal,
  nativeItemRef: { ...baseItem.nativeItemRef, nativeId: `call-${ordinal}` },
  ...overrides,
});

const { toolName: _toolName, ...shellBase } = baseItem;
const positive = evalItem("turn-item:omp-eval-render", 1);
const shell = {
  ...shellBase,
  id: "turn-item:shell-render",
  ordinal: 2,
  type: "command_execution",
  title: "bash",
  description: "eval dynamic_tool omp htmlRender",
  input: `mcp-cox html_render '样张' 297 --html "$sample"`,
  output: renderOutput,
  exitCode: 0,
};
const failed = evalItem("turn-item:omp-eval-failed", 3, { status: "failed" });
const ownerMismatch = evalItem("turn-item:omp-eval-owner-mismatch", 4);
const malformed = evalItem("turn-item:omp-eval-malformed", 5);
const malformedPayload = '{"htmlRender":';

type TestItem = Pick<
  typeof baseItem,
  | "id"
  | "threadId"
  | "runId"
  | "nodeId"
  | "providerThreadId"
  | "providerTurnId"
  | "parentItemId"
  | "ordinal"
  | "type"
  | "status"
  | "updatedAt"
>;
type ProjectionRow = {
  readonly turn_item_id: string;
  readonly thread_id: string;
  readonly type: string;
  readonly status: string;
  readonly inline_work_output: number;
  readonly payload_json: string;
};
type EventRow = { readonly event_id: string; readonly payload_json: string };

layer("161_OmpEvalHtmlRender", (it) => {
  it.effect("recovers completed OMP eval renders in projections and events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 160 });
      const insertItem = (
        item: TestItem,
        options: {
          readonly payloadJson?: string;
          readonly rowThreadId?: string;
          readonly eventStreamId?: string;
          readonly version?: number;
        } = {},
      ) =>
        Effect.gen(function* () {
          const payloadJson = options.payloadJson ?? JSON.stringify(item);
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json) VALUES (${item.id}, ${options.rowThreadId ?? item.threadId}, ${item.runId}, ${item.nodeId}, ${item.providerThreadId}, ${item.providerTurnId}, ${item.parentItemId}, ${item.ordinal}, ${item.type}, ${item.status}, ${item.updatedAt}, ${payloadJson})`;
          yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (${`event:${item.id}`}, 'thread', ${options.eventStreamId ?? item.threadId}, ${options.version ?? item.ordinal}, 'turn-item.updated', ${item.updatedAt}, 'provider', ${payloadJson}, '{}', 2)`;
        });
      for (const item of [positive, shell, failed]) yield* insertItem(item);
      yield* insertItem(ownerMismatch, {
        rowThreadId: "thread-other",
        eventStreamId: "thread-other",
      });
      yield* insertItem(malformed, { payloadJson: malformedPayload });

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 161 }), [
        [161, "OmpEvalHtmlRender"],
      ]);
      const readRows = () =>
        sql<ProjectionRow>`SELECT turn_item_id, thread_id, type, status, inline_work_output, payload_json FROM orchestration_v2_projection_turn_items ORDER BY ordinal`;
      const readEvents = () =>
        sql<EventRow>`SELECT event_id, payload_json FROM orchestration_events ORDER BY stream_version, event_id`;
      const rows = new Map((yield* readRows()).map((row) => [row.turn_item_id, row]));
      const events = new Map((yield* readEvents()).map((row) => [row.event_id, row]));

      const positiveRow = rows.get(positive.id)!;
      assert.deepEqual(
        [positiveRow.type, positiveRow.status, positiveRow.inline_work_output],
        ["dynamic_tool", "completed", 1],
      );
      const stored = JSON.parse(positiveRow.payload_json);
      assert.deepEqual(
        [stored.type, stored.toolName, stored.output],
        ["dynamic_tool", "mcp__cox__html_render", { htmlRender: reference }],
      );
      assert.deepEqual(JSON.parse(events.get(`event:${positive.id}`)!.payload_json), stored);
      assert.deepEqual(
        htmlRenderFromToolItem({ toolName: stored.toolName, output: stored.output }),
        reference,
      );

      for (const item of [shell, failed]) {
        const row = rows.get(item.id)!;
        assert.deepEqual(
          [row.type, row.status, row.inline_work_output],
          [item.type, item.status, 0],
        );
        assert.deepEqual(JSON.parse(row.payload_json), item);
        assert.deepEqual(JSON.parse(events.get(`event:${item.id}`)!.payload_json), item);
      }

      const mismatchRow = rows.get(ownerMismatch.id)!;
      assert.deepEqual(
        [mismatchRow.thread_id, mismatchRow.inline_work_output],
        ["thread-other", 0],
      );
      assert.deepEqual(JSON.parse(mismatchRow.payload_json), ownerMismatch);
      assert.deepEqual(
        JSON.parse(events.get(`event:${ownerMismatch.id}`)!.payload_json),
        ownerMismatch,
      );

      assert.strictEqual(rows.get(malformed.id)!.payload_json, malformedPayload);
      assert.strictEqual(events.get(`event:${malformed.id}`)!.payload_json, malformedPayload);

      const snapshotRows = yield* readRows();
      const snapshotEvents = yield* readEvents();
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 161 }), []);
      yield* Migration0161;
      assert.deepEqual(yield* readRows(), snapshotRows);
      assert.deepEqual(yield* readEvents(), snapshotEvents);
    }),
  );
});
