import {
  type TurnTokenUsage,
  TurnTokenUsage as TurnTokenUsageSchema,
  type WorkflowAgentUsage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsageSchema));

export const teamBudgetAllowsNext = Effect.fn("WorkflowStepUsage.teamBudgetAllowsNext")(function* (
  runId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const turns = yield* sql<{ usage: string | null; attempts: number }>`
    SELECT json_extract(t.payload_json, '$.turnTokenUsage') AS usage, s.attempts
    FROM workflow_steps s
    LEFT JOIN orchestration_v2_projection_run_attempts a
      ON a.thread_id = s.thread_id AND a.run_id = s.turn_id
    LEFT JOIN orchestration_v2_projection_provider_turns t
      ON t.run_attempt_id = a.attempt_id AND t.thread_id = a.thread_id
    WHERE s.run_id = ${runId} AND s.kind = 'agent'
      AND (s.thread_id IS NOT NULL OR s.status = 'completed')
      AND COALESCE(json_extract(t.payload_json, '$.promptDropped'), 0) != 1
  `.pipe(Effect.orDie);
  let spent = 0;
  for (const turn of turns) {
    const usage = turn.usage && Option.getOrUndefined(decodeUsage(turn.usage));
    if (!usage || Number(turn.attempts) !== 1) return false;
    if (usage.localCommand) continue;
    if (usage.usageStatus !== "complete" || usage.hasSubagents || usage.costUsd === undefined)
      return false;
    spent += usage.costUsd;
  }
  return spent < limit;
});

const nonEmpty = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

/** A provider turn's persisted usage, read with the model that actually produced it. */
interface StepUsageRow {
  readonly step: string;
  readonly turn_model: string | null;
  readonly run_model: string | null;
  readonly usage_json: string | null;
}

interface StepUsageGroup {
  readonly step: string;
  readonly model: string;
  readonly turns: Array<TurnTokenUsage>;
}

/**
 * The real provider usage each agent step of a run produced. Steps map through their own
 * orchestration run and thread, so turns of earlier or later runs in a continued thread are
 * never counted. Steps with no persisted usage are left out.
 */
export const readWorkflowStepUsage = Effect.fn("WorkflowStepUsage.read")(function* (runId: string) {
  const sql = yield* SqlClient.SqlClient;
  const agents = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM workflow_steps
    WHERE run_id = ${runId}
      AND thread_id IS NOT NULL AND thread_id <> ''
      AND turn_id IS NOT NULL AND turn_id <> ''
    LIMIT 1
  `.pipe(Effect.orDie);
  if (agents.length === 0) return [] as ReadonlyArray<WorkflowAgentUsage>;
  const rows = yield* sql<StepUsageRow>`
    SELECT
      s.name AS step,
      json_extract(t.payload_json, '$.model') AS turn_model,
      json_extract(r.payload_json, '$.modelSelection.model') AS run_model,
      json_extract(t.payload_json, '$.turnTokenUsage') AS usage_json
    FROM workflow_steps s
    JOIN orchestration_v2_projection_run_attempts a
      ON a.thread_id = s.thread_id AND a.run_id = s.turn_id
    JOIN orchestration_v2_projection_provider_turns t
      ON t.run_attempt_id = a.attempt_id AND t.thread_id = s.thread_id
    LEFT JOIN orchestration_v2_projection_runs r
      ON r.thread_id = s.thread_id AND r.run_id = a.run_id
    WHERE s.run_id = ${runId}
      AND s.thread_id IS NOT NULL AND s.thread_id <> ''
      AND s.turn_id IS NOT NULL AND s.turn_id <> ''
      AND json_type(t.payload_json, '$.turnTokenUsage') = 'object'
      AND COALESCE(json_extract(t.payload_json, '$.promptDropped'), 0) != 1
      AND COALESCE(json_extract(t.payload_json, '$.turnTokenUsage.localCommand'), 0) != 1
    ORDER BY s.started_at ASC, s.rowid ASC, a.attempt_ordinal ASC, t.ordinal ASC
  `.pipe(Effect.orDie);

  const groups = new Map<string, Map<string, StepUsageGroup>>();
  for (const row of rows) {
    if (row.usage_json === null) continue;
    const usage = Option.getOrUndefined(decodeUsage(row.usage_json));
    if (usage === undefined) continue;
    const model =
      nonEmpty(usage.models?.length === 1 ? usage.models[0] : undefined) ??
      nonEmpty(row.turn_model) ??
      nonEmpty(row.run_model);
    if (model === undefined) continue;
    let byModel = groups.get(row.step);
    if (byModel === undefined) {
      byModel = new Map();
      groups.set(row.step, byModel);
    }
    let group = byModel.get(model);
    if (group === undefined) {
      group = { step: row.step, model, turns: [] };
      byModel.set(model, group);
    }
    group.turns.push(usage);
  }
  return Array.from(groups.values()).flatMap((byModel) => Array.from(byModel.values()));
});
