import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN pause_requested INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN pause_kind TEXT`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN pause_phase TEXT`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN breakpoints_json TEXT NOT NULL DEFAULT '[]'`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN recovered_from TEXT`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN checkpoint_fingerprint TEXT`;
  yield* sql`CREATE UNIQUE INDEX workflow_runs_recovered_from ON workflow_runs(recovered_from)
            WHERE recovered_from IS NOT NULL`;
  yield* sql`ALTER TABLE workflow_steps ADD COLUMN checkpoint_json TEXT`;
  yield* sql`ALTER TABLE workflow_steps ADD COLUMN inherited INTEGER NOT NULL DEFAULT 0`;
});
