import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    ALTER TABLE orchestration_v2_projection_turn_items
    ADD COLUMN inline_work_output INTEGER NOT NULL DEFAULT 0
  `;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE type = 'dynamic_tool' AND (
      payload_json LIKE '%htmlRender%' OR payload_json LIKE '%t3McpApp%'
      OR payload_json LIKE '%"viewedImagePath"%'
      OR payload_json LIKE '%"toolName":"%delegate_task"%'
      OR payload_json LIKE '%"toolName":"%send_to_user"%'
      OR payload_json LIKE '%sentMessage%')
  `;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_turn_item_counts (
      thread_id TEXT NOT NULL,
      run_key TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      PRIMARY KEY (thread_id, run_key)
    ) WITHOUT ROWID
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
    SELECT thread_id, COALESCE(run_id, ''), COUNT(*)
    FROM orchestration_v2_projection_turn_items
    GROUP BY thread_id, run_id
  `;
  yield* sql`
    CREATE TRIGGER orchestration_v2_turn_item_counts_insert
    AFTER INSERT ON orchestration_v2_projection_turn_items
    BEGIN
      INSERT INTO orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
      VALUES (new.thread_id, COALESCE(new.run_id, ''), 1)
      ON CONFLICT (thread_id, run_key) DO UPDATE SET item_count = item_count + 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER orchestration_v2_turn_item_counts_update
    AFTER UPDATE OF thread_id, run_id ON orchestration_v2_projection_turn_items
    WHEN old.thread_id IS NOT new.thread_id OR old.run_id IS NOT new.run_id
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_counts SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '');
      DELETE FROM orchestration_v2_projection_turn_item_counts
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '') AND item_count <= 0;
      INSERT INTO orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
      VALUES (new.thread_id, COALESCE(new.run_id, ''), 1)
      ON CONFLICT (thread_id, run_key) DO UPDATE SET item_count = item_count + 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER orchestration_v2_turn_item_counts_delete
    AFTER DELETE ON orchestration_v2_projection_turn_items
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_counts SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '');
      DELETE FROM orchestration_v2_projection_turn_item_counts
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '') AND item_count <= 0;
    END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_window_ordinal_idx
    ON orchestration_v2_projection_turn_items(
      thread_id, ordinal, turn_item_id, run_id, type, status, node_id, inline_work_output
    )
    WHERE inline_work_output >= 0
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_fold_run_idx
    ON orchestration_v2_projection_turn_items(
      run_id, ordinal, turn_item_id, thread_id, type, status, node_id, parent_item_id,
      inline_work_output,
      CASE WHEN type = 'dynamic_tool' AND json_valid(payload_json) THEN json_extract(payload_json, '$.toolName') END,
      CASE WHEN type = 'command_execution' AND json_valid(payload_json) THEN json_extract(payload_json, '$.input') = 'Preparing workspace' END
    )
    WHERE inline_work_output >= 0
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_nodes_root_idx
    ON orchestration_v2_projection_nodes(node_id, root_node_id)
    WHERE root_node_id IS NOT NULL
  `;
});
