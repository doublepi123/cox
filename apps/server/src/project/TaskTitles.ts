import { TASK_TEAM_WORKFLOW, type KnowledgeSnapshot, type ProjectId } from "@t3tools/contracts";
import { truncate } from "@t3tools/shared/String";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const withTaskTitles = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  projectId: ProjectId,
  snapshot: KnowledgeSnapshot,
) {
  const candidates = snapshot.entries.flatMap(({ id, kind, task, title, body, threadId }) => {
    if (kind !== "todo" || !task || task.manualTitle || !body.trim()) return [];
    const firstLine = body.trim().split("\n", 1)[0]!.replace(/\s+/gu, " ").normalize("NFC");
    if (title !== body.trim() && title !== truncate(firstLine)) return [];
    const first = task.executions?.[0];
    const turn = first?.threadId === threadId ? first : undefined;
    if (!turn && !task.runs?.length) return [];
    return [
      {
        id,
        threadId: turn?.threadId,
        messageId: turn?.messageId,
        runIds: task.runs?.map((run) => run.id),
      },
    ];
  });
  if (!candidates.length) return snapshot;
  const rows = yield* sql<{ id: string; title: unknown; guidance: string | null }>`
    WITH tasks AS (
      SELECT value ->> 'id' AS id, value ->> 'threadId' AS thread_id,
             value ->> 'messageId' AS message_id, value -> 'runIds' AS run_ids
      FROM json_each(${stringify(candidates)})
    )
    SELECT tasks.id, t.title, NULL AS guidance, 0 AS position
    FROM tasks
    CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = tasks.thread_id
    CROSS JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id AND r.ordinal = 1
    WHERE t.project_id = ${projectId} AND t.deleted_at IS NULL
      AND coalesce(t.payload_json ->> 'titleRenamed', 0) = 0
      AND t.payload_json ->> 'workflowRun' IS NULL
      AND r.payload_json ->> 'userMessageId' = tasks.message_id
    UNION ALL
    SELECT tasks.id, s.result_json ->> 'title',
           CASE WHEN json_type(s.result_json) = 'text' THEN s.result_json ->> '$' END,
           ref.key + 1 AS position
    FROM tasks
    CROSS JOIN json_each(tasks.run_ids) AS ref
    CROSS JOIN workflow_runs w ON w.run_id = ref.value
    CROSS JOIN workflow_steps s ON s.run_id = w.run_id AND s.name = 'plan'
    WHERE w.workflow = ${TASK_TEAM_WORKFLOW} AND s.status = 'completed'
      AND w.input_json ->> 'projectId' = ${projectId}
      AND w.input_json ->> 'taskId' = tasks.id
      AND (json_type(s.result_json, '$.title') = 'text' OR json_type(s.result_json) = 'text')
    ORDER BY position
  `.pipe(Effect.orElseSucceed(() => []));
  const taskTitles: Record<string, string> = {};
  for (const { id, title, guidance } of rows) {
    const candidate = guidance ? /^Title: (.+)/u.exec(guidance)?.[1] : title;
    if (typeof candidate !== "string" || taskTitles[id]) continue;
    const clean = candidate.trim().replace(/\s+/gu, " ");
    if (clean && clean.length <= 240) taskTitles[id] = clean;
  }
  return Object.keys(taskTitles).length ? { ...snapshot, taskTitles } : snapshot;
});
