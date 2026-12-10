import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  readableSearchText,
  recreateMessageSearchTriggers,
} from "../../orchestration-v2/messageSearchIndex.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_messages ADD COLUMN search_text TEXT`;
  yield* recreateMessageSearchTriggers(sql);
  let after = 0;
  for (;;) {
    const rows = yield* sql<{ rowid: number; text: string }>`
      SELECT rowid, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE rowid > ${after} AND streaming = 0 AND json_valid(payload_json)
        AND json_type(payload_json, '$.text') = 'text' AND instr(payload_json, '[') > 0
      ORDER BY rowid LIMIT 100`;
    if (rows.length === 0) return;
    for (const row of rows) {
      const searchText = readableSearchText(row.text);
      if (searchText !== null)
        yield* sql`UPDATE orchestration_v2_projection_messages SET search_text = ${searchText} WHERE rowid = ${row.rowid}`;
    }
    after = rows[rows.length - 1]!.rowid;
  }
});
