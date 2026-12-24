import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_handoffs_window_idx
    ON orchestration_v2_projection_context_handoffs(
      thread_id,
      status,
      context_handoff_id,
      CASE WHEN json_valid(payload_json) THEN json_replace(
        json_remove(payload_json, '$.history', '$.delivery.omittedItemIds', '$.delivery.runId'),
        '$.summaryText', '', '$.delivery.itemIds', json('[]')
      ) END
    )
  `;
});
