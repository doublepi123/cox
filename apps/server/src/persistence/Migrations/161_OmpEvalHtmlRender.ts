import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { recoverOmpHtmlRender } from "../../orchestration-v2/ompHtmlRender.ts";

const pageSize = 200;

function recoveredPayloadJson(
  payloadJson: string,
  rowThreadId: string,
  rowTurnItemId?: string,
): string | undefined {
  const parsed: unknown = JSON.parse(payloadJson);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const item = parsed as OrchestrationV2TurnItem;
  if (item.type !== "dynamic_tool") return undefined;
  if (item.toolName !== "eval") return undefined;
  if (item.threadId !== rowThreadId) return undefined;
  if (rowTurnItemId !== undefined && item.id !== rowTurnItemId) return undefined;
  const recovered = recoverOmpHtmlRender(item);
  return recovered === item ? undefined : JSON.stringify(recovered);
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  let afterRowid = 0;
  while (true) {
    const rows = yield* sql<{
      readonly rowid: number;
      readonly turn_item_id: string;
      readonly thread_id: string;
      readonly payload_json: string;
    }>`
      SELECT rowid, turn_item_id, thread_id, payload_json
      FROM orchestration_v2_projection_turn_items
      WHERE rowid > ${afterRowid}
        AND type = 'dynamic_tool'
        AND status = 'completed'
        AND instr(payload_json, 'htmlRender') > 0
        AND instr(payload_json, 'eval') > 0
        AND instr(payload_json, 'omp') > 0
        AND json_valid(payload_json)
      ORDER BY rowid
      LIMIT ${pageSize}
    `;
    for (const row of rows) {
      const payloadJson = recoveredPayloadJson(row.payload_json, row.thread_id, row.turn_item_id);
      if (payloadJson === undefined) continue;
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET inline_work_output = 1, payload_json = ${payloadJson}
        WHERE rowid = ${row.rowid}
      `;
    }
    if (rows.length < pageSize) break;
    afterRowid = rows.at(-1)!.rowid;
  }

  let afterSequence = 0;
  while (true) {
    const rows = yield* sql<{
      readonly sequence: number;
      readonly stream_id: string;
      readonly payload_json: string;
    }>`
      SELECT sequence, stream_id, payload_json
      FROM orchestration_events
      WHERE sequence > ${afterSequence}
        AND application_event_version = 2 AND aggregate_kind = 'thread'
        AND event_type = 'turn-item.updated'
        AND instr(payload_json, 'htmlRender') > 0
        AND instr(payload_json, 'dynamic_tool') > 0
        AND instr(payload_json, 'eval') > 0
        AND instr(payload_json, 'omp') > 0
        AND json_valid(payload_json)
      ORDER BY sequence
      LIMIT ${pageSize}
    `;
    for (const row of rows) {
      const payloadJson = recoveredPayloadJson(row.payload_json, row.stream_id);
      if (payloadJson === undefined) continue;
      yield* sql`
        UPDATE orchestration_events
        SET payload_json = ${payloadJson}
        WHERE sequence = ${row.sequence}
      `;
    }
    if (rows.length < pageSize) break;
    afterSequence = rows.at(-1)!.sequence;
  }
});
