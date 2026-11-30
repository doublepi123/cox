import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{ readonly thread_id: string; readonly deleted_at: string }>`
    SELECT thread.thread_id, thread.deleted_at
    FROM orchestration_v2_projection_threads AS thread
    JOIN projection_projects AS project ON project.project_id = thread.project_id
    JOIN effect_sql_migrations AS history ON history.name = 'ForkHistoryMembership'
    WHERE thread.deleted_at IS NOT NULL AND project.deleted_at IS NULL
      AND julianday(thread.deleted_at) < julianday(history.created_at)
      AND json_type(thread.payload_json, '$.recoverableDeletion') IS NULL
      AND thread.title <> 'Deleted thread'
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages AS message
        WHERE message.thread_id = thread.thread_id
      )
      AND EXISTS (
        SELECT 1 FROM orchestration_events
        WHERE application_event_version = 2 AND aggregate_kind = 'thread'
          AND stream_id = thread.thread_id AND event_type = 'thread.created'
          AND json_extract(payload_json, '$.title') <> 'Deleted thread'
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_effect_outbox AS effect
        WHERE effect.thread_id = thread.thread_id AND (
          effect.effect_type = 'thread-content.purge'
          OR (effect.effect_type = 'attachment.cleanup' AND effect.status IN ('pending', 'running'))
        )
      )
  `;
  for (const { thread_id, deleted_at } of candidates) {
    const events = yield* sql`
      UPDATE orchestration_events
      SET payload_json = json_set(payload_json, '$.recoverableDeletion', json('true'))
      WHERE application_event_version = 2 AND aggregate_kind = 'thread'
        AND stream_id = ${thread_id} AND event_type LIKE 'thread.%'
        AND json_extract(payload_json, '$.id') = ${thread_id}
        AND json_extract(payload_json, '$.deletedAt') = ${deleted_at}
      RETURNING sequence
    `;
    if (events.length === 0) continue;
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.recoverableDeletion', json('true'))
      WHERE thread_id = ${thread_id}
    `;
  }
});
