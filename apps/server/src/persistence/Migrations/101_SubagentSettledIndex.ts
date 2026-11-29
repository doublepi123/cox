import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Shell reads of owed delegated tasks start from settled app-owned tasks; without this index
  // the planner walks every turn item of the thread instead.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_settled_idx
    ON orchestration_v2_projection_subagents(thread_id, status, completion_delivery_state, run_id)
  `;
});
