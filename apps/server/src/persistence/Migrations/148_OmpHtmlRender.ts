import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { recoverOmpHtmlRender } from "../../orchestration-v2/ompHtmlRender.ts";

const pageSize = 200;

function recoveredPayloadJson(payloadJson: string): string | undefined {
  const item = JSON.parse(payloadJson) as OrchestrationV2TurnItem;
  const recovered = recoverOmpHtmlRender(item);
  return recovered === item ? undefined : JSON.stringify(recovered);
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  let afterRowid = 0;
  while (true) {
    const rows = yield* sql<{ readonly rowid: number }>`
      SELECT rowid
      FROM orchestration_v2_projection_turn_items
      WHERE rowid > ${afterRowid}
        AND type = 'command_execution'
        AND status = 'completed'
        AND instr(payload_json, 'htmlRender') > 0
        AND (instr(payload_json, 'mcp-cox') > 0 OR instr(payload_json, 'mcp__cox__') > 0)
        AND instr(payload_json, 'command_execution') > 0
        AND json_valid(payload_json)
      ORDER BY rowid
      LIMIT ${pageSize}
    `;
    for (const row of rows) {
      const [item] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE rowid = ${row.rowid}
      `;
      const payloadJson = recoveredPayloadJson(item!.payload_json);
      if (payloadJson === undefined) continue;
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET type = 'dynamic_tool', inline_work_output = 1, payload_json = ${payloadJson}
        WHERE rowid = ${row.rowid}
      `;
    }
    if (rows.length < pageSize) break;
    afterRowid = rows.at(-1)!.rowid;
  }

  let afterSequence = 0;
  while (true) {
    const rows = yield* sql<{ readonly sequence: number }>`
      SELECT sequence
      FROM orchestration_events
      WHERE sequence > ${afterSequence}
        AND application_event_version = 2 AND aggregate_kind = 'thread'
        AND event_type = 'turn-item.updated'
        AND instr(payload_json, 'htmlRender') > 0
        AND instr(payload_json, 'command_execution') > 0
        AND (instr(payload_json, 'mcp-cox') > 0 OR instr(payload_json, 'mcp__cox__') > 0)
        AND json_valid(payload_json)
      ORDER BY sequence
      LIMIT ${pageSize}
    `;
    for (const row of rows) {
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE sequence = ${row.sequence}
      `;
      const payloadJson = recoveredPayloadJson(event!.payload_json);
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
