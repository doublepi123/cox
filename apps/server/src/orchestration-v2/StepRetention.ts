import {
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts";
import { limitCommandOutput } from "@t3tools/provider-core/server/handoffBudget";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  readToolOutputImage,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { DEFERRED_WORK_ITEM_TYPES } from "./threadHistoryPaging.ts";

export const shownThreads = (sql: SqlClient.SqlClient) => sql`shown(thread_id) AS (
  SELECT CASE WHEN json_valid(payload_json)
    THEN json_extract(payload_json, '$.forkedFrom.threadId') END
  FROM orchestration_v2_projection_threads
  WHERE deleted_at IS NULL
    AND (CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.forkedFrom.type') END) = 'run'
  UNION
  SELECT transfer.source_thread_id
  FROM orchestration_v2_projection_context_transfers AS transfer
  JOIN orchestration_v2_projection_threads AS target
    ON target.thread_id = transfer.target_thread_id
  WHERE transfer.type = 'merge_back' AND transfer.status = 'pending'
    AND target.deleted_at IS NULL
  UNION
  SELECT CASE WHEN json_valid(fork.payload_json)
    THEN CASE WHEN json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
      THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END
    ELSE (
      SELECT transfer.source_thread_id
      FROM orchestration_v2_projection_context_transfers AS transfer
      WHERE transfer.type = 'fork' AND transfer.target_thread_id = fork.thread_id
    ) END
  FROM shown
  JOIN orchestration_v2_projection_threads AS fork ON fork.thread_id = shown.thread_id
)`;

function shorten(text: string) {
  if (text.length <= 4096) return text;
  const start = text.slice(0, 2016).replace(/[\uD800-\uDBFF]$/u, "");
  const end = text.slice(-2016).replace(/^[\uDC00-\uDFFF]/u, "");
  return `${start}\n[${text.length - start.length - end.length} characters removed]\n${end}`;
}

function shortenInput(value: unknown, depth = 0): unknown {
  if (depth > 32) return value;
  if (typeof value === "string") return shorten(value);
  if (Array.isArray(value)) return value.map((entry) => shortenInput(entry, depth + 1));
  if (typeof value !== "object" || value === null || readToolOutputImage(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, shortenInput(entry, depth + 1)]),
  );
}

const itemSchema = Schema.fromJsonString(OrchestrationV2TurnItemJson);
const decode = Schema.decodeUnknownOption(itemSchema);
const encode = Schema.encodeSync(itemSchema);

function expireOutput(payload: string) {
  const decoded = decode(payload);
  if (decoded._tag === "None") return payload;
  const item = decoded.value;
  if (item.type === "command_execution") {
    const limited = limitCommandOutput(item);
    if (limited.type !== "command_execution") return payload;
    return encode({
      ...limited,
      input: shorten(item.input),
      ...(item.exitCode === undefined && commandIndicatesFailure(item)
        ? { outputIndicatesFailure: true }
        : {}),
    });
  }
  if (item.type !== "dynamic_tool") return payload;
  return encode({
    ...item,
    input: shortenInput(item.input),
    output: compactDynamicToolOutput(item.output, item.toolName),
    outputExpired: true,
  });
}

const eventHistory = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadId: string,
  head: number,
  betweenPages: Effect.Effect<void>,
) {
  const items = new Map<string, number[] | null>();
  const nodes = new Map<string, number[] | null>();
  let cursor = 0;
  for (;;) {
    const events = yield* sql<{
      sequence: number;
      event_type: string;
      id: string;
      commanded: number;
    }>`
      SELECT sequence, event_type, CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.id') END AS id,
        command_id IS NOT NULL AS commanded
      FROM orchestration_events INDEXED BY idx_orchestration_events_agent_stream_sequence
      WHERE application_event_version = 2 AND aggregate_kind = 'thread'
        AND stream_id = ${threadId} AND sequence > ${cursor} AND sequence <= ${head}
        AND event_type IN ('turn-item.updated', 'node.updated')
      ORDER BY sequence LIMIT 50
    `.pipe(NodeSqliteClient.readOnly);
    for (const event of events) {
      const map = event.event_type === "node.updated" ? nodes : items;
      const previous = map.get(event.id);
      if (event.commanded || event.sequence === head) map.set(event.id, null);
      else if (previous === undefined) map.set(event.id, [event.sequence]);
      else previous?.push(event.sequence);
      cursor = event.sequence;
    }
    yield* betweenPages;
    if (events.length < 50) return { items, nodes };
  }
});

export const pruneSteps = Effect.fn("StepRetention.pruneSteps")(function* (
  sql: SqlClient.SqlClient,
  betweenPages: Effect.Effect<void>,
) {
  const now = yield* DateTime.now;
  const cutoff = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
  const eligible = sql`thread.deleted_at IS NULL
    AND (CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
      ELSE 0 END)
    AND thread.thread_id NOT IN (
      WITH RECURSIVE ${shownThreads(sql)} SELECT thread_id FROM shown WHERE thread_id IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id = thread.thread_id AND status IN ${sql.in(ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES)}
    )
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_nodes
      WHERE thread_id = thread.thread_id AND status IN ('pending','starting','running','waiting')
    )`;
  const idle = sql`thread.updated_at <= CASE
    WHEN CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        OR json_type(thread.payload_json, '$.delegatedFrom') = 'object' END
    THEN ${cutoff(2)} ELSE ${cutoff(30)} END`;
  const head = sql`(SELECT COALESCE(MAX(sequence), 0)
    FROM orchestration_events INDEXED BY idx_orchestration_events_agent_stream_sequence
    WHERE application_event_version = 2 AND aggregate_kind = 'thread'
      AND stream_id = thread.thread_id)`;
  const compacted = sql`compaction.type = 'compaction' AND compaction.status = 'completed'
    AND compaction.updated_at <= ${cutoff(2)}
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE run_id = compaction.run_id AND status = 'rolled_back'
    )`;
  let deletedStepCount = 0;
  let expiredOutputCount = 0;
  let cursor = 0;
  for (;;) {
    const threads = yield* sql<{
      row_id: number;
      thread_id: string;
      updated_at: string;
      head: number;
      idle: number;
    }>`
      SELECT thread.rowid AS row_id, thread.thread_id, thread.updated_at,
        ${head} AS head, ${idle} AS idle
      FROM orchestration_v2_projection_threads AS thread
      WHERE thread.rowid > ${cursor} AND ${eligible} AND (${idle} OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items AS compaction
        WHERE compaction.thread_id = thread.thread_id AND ${compacted}
      ))
      ORDER BY thread.rowid LIMIT 100
    `.pipe(NodeSqliteClient.readOnly);
    yield* betweenPages;
    for (const thread of threads) {
      cursor = thread.row_id;
      const id = thread.thread_id;
      const filter = thread.idle
        ? sql`item.type IN ${sql.in(DEFERRED_WORK_ITEM_TYPES)}`
        : sql`item.type IN ('command_execution','dynamic_tool')
          AND octet_length(item.payload_json) > 4096 AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS compaction
            WHERE compaction.thread_id = item.thread_id AND ${compacted}
              AND compaction.provider_thread_id IS item.provider_thread_id
              AND compaction.ordinal > item.ordinal AND compaction.updated_at >= item.updated_at
          )`;
      let history: Effect.Success<ReturnType<typeof eventHistory>> | undefined;
      let after = 0;
      for (;;) {
        const rows = yield* sql<{
          row_id: number;
          turn_item_id: string;
          node_id: string | null;
          payload_json: string;
        }>`
          SELECT rowid AS row_id, turn_item_id, node_id,
            ${thread.idle ? sql`''` : sql`payload_json`} AS payload_json
          FROM orchestration_v2_projection_turn_items AS item
          WHERE thread_id = ${id} AND rowid > ${after} AND ${filter}
            AND status IN ('completed','interrupted','cancelled') AND inline_work_output = 0
            AND NOT (type = 'dynamic_tool' AND CASE WHEN json_valid(payload_json)
              THEN COALESCE(json_extract(payload_json, '$.toolName'), '') LIKE '%preview_recording_stop'
              ELSE 0 END)
          ORDER BY rowid LIMIT 10
        `.pipe(NodeSqliteClient.readOnly);
        if (!rows.length) break;
        history ??= yield* eventHistory(sql, id, thread.head, betweenPages);
        const { items, nodes } = history;
        const steps = rows.filter((row) => items.get(row.turn_item_id) !== null);
        const updates = thread.idle
          ? []
          : steps.flatMap((row) => {
              const payload = expireOutput(row.payload_json);
              return payload.length < row.payload_json.length ? [{ row, payload }] : [];
            });
        yield* betweenPages;
        const changed = yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* sql`
              SELECT 1 FROM orchestration_v2_projection_threads AS thread
              WHERE thread.thread_id = ${id} AND thread.updated_at = ${thread.updated_at}
                AND ${head} = ${thread.head} AND ${eligible}
            `;
            if (!current.length) return false;
            if (thread.idle && steps.length) {
              const ids = steps.map((step) => step.turn_item_id);
              yield* sql`DELETE FROM orchestration_v2_projection_turn_items
                WHERE thread_id = ${id} AND turn_item_id IN ${sql.in(ids)}`;
              yield* sql`DELETE FROM orchestration_v2_turn_item_positions
                WHERE thread_id = ${id} AND turn_item_id IN ${sql.in(ids)}`;
              const nodeIds = steps.flatMap(({ node_id }) =>
                node_id && nodes.get(node_id) !== null ? [node_id] : [],
              );
              const removed =
                nodeIds.length === 0
                  ? []
                  : yield* sql<{ node_id: string }>`
                DELETE FROM orchestration_v2_projection_nodes AS node
                WHERE thread_id = ${id} AND node_id IN ${sql.in(nodeIds)}
                  AND kind IN ('tool_call','reasoning')
                  AND status IN ('completed','interrupted','cancelled')
                  AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
                    WHERE node_id = node.node_id)
                  AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes AS child
                    WHERE child.thread_id = node.thread_id AND child.parent_node_id = node.node_id)
                RETURNING node_id
              `;
              const sequences = [
                ...ids.flatMap((key) => items.get(key) ?? []),
                ...removed.flatMap((node) => nodes.get(node.node_id) ?? []),
              ];
              if (sequences.length) {
                yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(sequences)}`;
              }
              deletedStepCount += steps.length;
            }
            for (const { row, payload } of updates) {
              yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = ${payload}
                WHERE thread_id = ${id} AND turn_item_id = ${row.turn_item_id}`;
              for (const sequence of items.get(row.turn_item_id) ?? []) {
                const [event] = yield* sql<{ payload_json: string }>`
                  SELECT payload_json FROM orchestration_events WHERE sequence = ${sequence}
                `;
                if (!event) continue;
                const next =
                  event.payload_json === row.payload_json
                    ? payload
                    : expireOutput(event.payload_json);
                if (next.length < event.payload_json.length) {
                  yield* sql`UPDATE orchestration_events SET payload_json = ${next}
                    WHERE sequence = ${sequence}`;
                }
              }
              expiredOutputCount++;
            }
            return true;
          }),
        );
        yield* Effect.yieldNow;
        yield* betweenPages;
        if (!changed || rows.length < 10) break;
        after = rows.at(-1)!.row_id;
      }
    }
    if (threads.length < 100) return { deletedStepCount, expiredOutputCount };
  }
});
