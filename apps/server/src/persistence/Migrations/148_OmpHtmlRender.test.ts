import { assert, it } from "@effect/vitest";
import { OrchestrationV2TurnItemJson } from "@t3tools/contracts";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../../attachmentStore.ts";
import { projectTurnItemForWire } from "../../orchestration-v2/WireProjection.ts";
import { runMigrations } from "../Migrations.ts";
import Migration0148 from "./148_OmpHtmlRender.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));
const threadId = "thread-1";
const updatedAt = "2026-10-06T00:00:00.000Z";
const renderCommand = `mcp-cox html_render '输入框样张 · 双选状态' 297 --html "$sample"`;
const dashedCommand = `mcp-cox html-render '输入框样张 · 双选状态' 297 --html "$sample"`;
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
const renderOutput = (id: string) =>
  `${JSON.stringify({ htmlRender: { ...reference, attachmentId: id }, message: "Shown above your reply." })}\n`;

const baseItem = {
  id: "turn-item:omp-render",
  threadId,
  runId: "run-1",
  nodeId: "node-3",
  providerThreadId: "provider-thread-1",
  providerTurnId: "provider-turn-1",
  nativeItemRef: { driver: "omp", nativeId: "tool-call-3", strength: "strong" },
  parentItemId: null,
  ordinal: 3,
  status: "completed",
  title: "bash",
  startedAt: updatedAt,
  completedAt: updatedAt,
  updatedAt,
  type: "command_execution",
  input: renderCommand,
  output: renderOutput(attachmentId),
  exitCode: 0,
};
const command = (
  id: string,
  ordinal: number,
  overrides: Partial<Omit<typeof baseItem, "id" | "ordinal" | "threadId">> = {},
): typeof baseItem => ({
  ...baseItem,
  id,
  ordinal,
  nodeId: `node-${ordinal}`,
  nativeItemRef: { ...baseItem.nativeItemRef, nativeId: `tool-call-${ordinal}` },
  ...overrides,
});

const positives = [
  command("turn-item:omp-render", 3),
  command("turn-item:omp-dashed-render", 4, { input: dashedCommand }),
];
const negatives = [
  command("turn-item:omp-ordinary", 5, { input: "printf 'ok'", output: "ok\n" }),
  command("turn-item:omp-failed-render", 6, { status: "failed", exitCode: 1 }),
  command("turn-item:pi-render", 7, { nativeItemRef: { ...baseItem.nativeItemRef, driver: "pi" } }),
  command("turn-item:omp-foreign-render", 8, {
    output: renderOutput(createAttachmentId("thread-other", "html")!),
  }),
  command("turn-item:omp-non-html-render", 9, {
    output: renderOutput(createAttachmentId(threadId, "png")!),
  }),
];
const malformed = command("turn-item:omp-malformed", 10);
const malformedPayload = '{"html_render":';

const decodeTurnItemJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);
const decodeDynamicTool = (payloadJson: string) => {
  const item = decodeTurnItemJson(payloadJson);
  if (item.type !== "dynamic_tool")
    throw new Error(`Expected a dynamic_tool turn item, received ${item.type}`);
  return item;
};

type ProjectionRow = {
  readonly turn_item_id: string;
  readonly thread_id: string;
  readonly ordinal: number;
  readonly type: string;
  readonly status: string;
  readonly inline_work_output: number;
  readonly payload_json: string;
};
type EventRow = { readonly event_id: string; readonly payload_json: string };

layer("148_OmpHtmlRender", (it) => {
  it.effect("recovers completed grouped and dashed OMP renders in projections and events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 147 });
      const insertItem = (
        item: typeof baseItem,
        payloadJson = JSON.stringify(item),
        version = item.ordinal,
      ) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json) VALUES (${item.id}, ${item.threadId}, ${item.runId}, ${item.nodeId}, ${item.providerThreadId}, ${item.providerTurnId}, ${item.parentItemId}, ${item.ordinal}, ${item.type}, ${item.status}, ${item.updatedAt}, ${payloadJson})`;
          yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (${`event:${item.id}`}, 'thread', ${item.threadId}, ${version}, 'turn-item.updated', ${item.updatedAt}, 'provider', ${payloadJson}, '{}', 2)`;
        });
      for (const item of [...positives, ...negatives]) yield* insertItem(item);
      yield* insertItem(malformed, malformedPayload);

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 148 }), [
        [148, "OmpHtmlRender"],
      ]);
      const readRows = () =>
        sql<ProjectionRow>`SELECT turn_item_id, thread_id, ordinal, type, status, inline_work_output, payload_json FROM orchestration_v2_projection_turn_items ORDER BY ordinal`;
      const readEvents = () =>
        sql<EventRow>`SELECT event_id, payload_json FROM orchestration_events WHERE event_type = 'turn-item.updated' ORDER BY stream_version`;
      const rows = yield* readRows();
      const events = yield* readEvents();
      const rowsById = new Map(rows.map((row) => [row.turn_item_id, row]));
      const eventsById = new Map(events.map((row) => [row.event_id, row]));
      const rowFor = (id: string) => {
        assert(rowsById.has(id));
        return rowsById.get(id)!;
      };
      const eventFor = (id: string) => {
        assert(eventsById.has(`event:${id}`));
        return eventsById.get(`event:${id}`)!;
      };
      const rowFields = (row: ProjectionRow) =>
        [
          row.turn_item_id,
          row.thread_id,
          row.ordinal,
          row.type,
          row.status,
          row.inline_work_output,
        ] as const;

      for (const item of positives) {
        const { exitCode: _exitCode, input, output: _output, type: _type, ...common } = item;
        const expected = {
          ...common,
          type: "dynamic_tool",
          toolName: "mcp__cox__html_render",
          input,
          output: { htmlRender: reference },
        };
        const row = rowFor(item.id);
        assert.deepEqual(rowFields(row), [
          item.id,
          threadId,
          item.ordinal,
          "dynamic_tool",
          "completed",
          1,
        ]);
        assert.deepEqual(JSON.parse(row.payload_json), expected);
        const event = eventFor(item.id);
        assert.deepEqual(JSON.parse(event.payload_json), expected);
        const replayed = decodeDynamicTool(event.payload_json);
        assert.deepEqual(
          [
            replayed.id,
            replayed.threadId,
            replayed.ordinal,
            replayed.title,
            replayed.toolName,
            replayed.input,
            replayed.output,
          ],
          [
            item.id,
            threadId,
            item.ordinal,
            "bash",
            "mcp__cox__html_render",
            input,
            { htmlRender: reference },
          ],
        );
        assert.deepEqual(htmlRenderFromToolItem(replayed), reference);
        const wireItem = projectTurnItemForWire(replayed);
        if (wireItem.type !== "dynamic_tool")
          throw new Error(`Expected a dynamic_tool wire item, received ${wireItem.type}`);
        assert.deepEqual(wireItem.output, { htmlRender: reference });
        assert.strictEqual(wireItem.outputOmitted, true);
        assert.isFalse(JSON.stringify(wireItem).includes("Shown above your reply."));
        assert.deepEqual(htmlRenderFromToolItem(wireItem), reference);
      }

      for (const item of negatives) {
        const row = rowFor(item.id);
        assert.deepEqual(rowFields(row), [
          item.id,
          threadId,
          item.ordinal,
          "command_execution",
          item.status,
          0,
        ]);
        assert.deepEqual(JSON.parse(row.payload_json), item);
        assert.deepEqual(JSON.parse(eventFor(item.id).payload_json), item);
      }

      const malformedRow = rowFor(malformed.id);
      assert.deepEqual(rowFields(malformedRow), [
        malformed.id,
        threadId,
        malformed.ordinal,
        "command_execution",
        "completed",
        0,
      ]);
      assert.strictEqual(malformedRow.payload_json, malformedPayload);
      assert.strictEqual(eventFor(malformed.id).payload_json, malformedPayload);

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 148 }), []);
      yield* Migration0148;
      assert.deepEqual(yield* readRows(), rows);
      assert.deepEqual(yield* readEvents(), events);
    }),
  );
});
