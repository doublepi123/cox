import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  OPEN_REMOTE_DELEGATED_TASK,
  REMOTE_DELEGATED_TASK_CONDITION,
} from "../../orchestration-v2/remoteDelegatedTask.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_remote_idx
    ON orchestration_v2_projection_subagents(${OPEN_REMOTE_DELEGATED_TASK}, thread_id)
    WHERE ${REMOTE_DELEGATED_TASK_CONDITION}
  `);
});
