import type { WorkflowRun } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

export interface ControlRow {
  readonly pause_requested: number | bigint;
  readonly pause_kind: "manual" | "breakpoint" | null;
  readonly pause_phase: string | null;
  readonly breakpoints_json: string;
  readonly recovered_from: string | null;
  readonly checkpoint_fingerprint: string | null;
}

const decodePhases = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)));
export const phasesOf = (row: Pick<ControlRow, "breakpoints_json">) =>
  row.breakpoints_json === "[]" ? [] : decodePhases(row.breakpoints_json);

export const controlsOf = (
  row: ControlRow & { readonly status: string },
): Partial<WorkflowRun> => ({
  ...(Number(row.pause_requested) === 1 ? { pauseRequested: true } : {}),
  ...(row.pause_kind === null ? {} : { pauseKind: row.pause_kind }),
  ...(row.pause_phase === null ? {} : { pausePhase: row.pause_phase }),
  ...(row.breakpoints_json === "[]" ? {} : { breakpoints: phasesOf(row) }),
  ...(row.recovered_from === null ? {} : { recoveredFrom: row.recovered_from }),
  ...(row.status === "cancelled" && row.checkpoint_fingerprint ? { recoverable: true } : {}),
});

export interface Boundary {
  readonly kind: "manual" | "breakpoint";
  readonly phase: string | null;
}

const readCheckpoint = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ value: Schema.optionalKey(Schema.Json) })),
);

export const checkpointQueries = (sql: SqlClient.SqlClient) => ({
  inherit: Effect.fn("WorkflowCheckpoints.inherit")(function* (source: string, target: string) {
    yield* sql`
      INSERT INTO workflow_steps (
        run_id, name, kind, status, attempts, detail, thread_id, environment_id, result_json,
        said, started_at, ended_at, checkpoint_json, inherited
      )
      SELECT ${target}, name, kind, status, 0, detail, thread_id, environment_id, result_json,
        said, started_at, ended_at, checkpoint_json, 1
      FROM workflow_steps s
      WHERE run_id = ${source} AND status = 'completed' AND checkpoint_json IS NOT NULL
        AND kind != 'queue' AND name != 'onEnd'
        AND NOT EXISTS (
          SELECT 1 FROM workflow_runs child
          WHERE child.parent_run_id = s.run_id AND s.name = child.parent_wait || '/start'
            AND NOT EXISTS (
              SELECT 1 FROM workflow_steps w WHERE w.run_id = s.run_id AND w.name = child.parent_wait
                AND w.status = 'completed' AND w.checkpoint_json IS NOT NULL
            )
        )
      ORDER BY s.rowid
    `;
    yield* sql`
      INSERT INTO workflow_step_phases (run_id, step, phase)
      SELECT ${target}, p.step, p.phase FROM workflow_step_phases p
      JOIN workflow_steps s ON s.run_id = ${target} AND s.name = p.step
      WHERE p.run_id = ${source}
    `;
  }),
  inherited: Effect.fn("WorkflowCheckpoints.inherited")(function* (runId: string, name: string) {
    const [row] = yield* sql<{
      readonly checkpoint_json: string;
      readonly thread_id: string | null;
      readonly environment_id: string | null;
    }>`
      SELECT checkpoint_json, thread_id, environment_id FROM workflow_steps
      WHERE run_id = ${runId} AND name = ${name} AND inherited = 1
    `.pipe(Effect.orDie);
    if (!row) return;
    return {
      value: readCheckpoint(row.checkpoint_json).value,
      threadId: row.thread_id,
      environment: row.environment_id,
    };
  }),
  boundary: Effect.fn("WorkflowCheckpoints.boundary")(function* (
    runId: string,
    name: string,
    phase: string | undefined,
  ): Effect.fn.Return<Boundary | "blocked" | undefined> {
    const [row] = yield* sql<{
      readonly status: string;
      readonly pause_requested: number | bigint;
      readonly breakpoints_json: string;
    }>`
      SELECT status, pause_requested, breakpoints_json FROM workflow_runs r
      WHERE run_id = ${runId} AND NOT EXISTS (
        SELECT 1 FROM workflow_steps WHERE run_id = r.run_id AND name = ${name}
      )
    `.pipe(Effect.orDie);
    if (!row) return;
    if (row.status !== "running" && row.status !== "waiting") return "blocked";
    if (phase !== undefined && phasesOf(row).includes(phase)) return { kind: "breakpoint", phase };
    if (Number(row.pause_requested) === 1) return { kind: "manual", phase: null };
  }),
});
