import {
  CommandId,
  MessageId,
  ThreadId,
  WorkflowRequestError,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as WorkflowStepUsage from "./WorkflowStepUsage.ts";
import { type ControlRow, controlsOf } from "./WorkflowCheckpoints.ts";
import { archiveMarkName, cacheResultPreviews, legacyResultPreviewJson } from "./WorkflowStore.ts";
import * as WorkflowsService from "./Workflows.ts";

const INSPECTION_LOGS_KEPT = 2_000;
const SEARCH_QUERY_KEPT = 200;
const SEARCH_SOURCE_READ = 200;
const SEARCH_RUNS_KEPT = 40;
const THREAD_RUNS_KEPT = 50;
const DELIVER_BATCH = 25;
const REPORT_BODY_KEPT = 8_000;

const requestError = (message: string) => new WorkflowRequestError({ message });

/** A studio run's own row, apart from the run the engine keeps. */
interface StudioRunRow {
  readonly run_id: string;
  readonly origin: string;
  readonly input_json: string | null;
  readonly source: string | null;
  readonly fingerprint: string | null;
  readonly thread_id: string | null;
  readonly wake: number | bigint;
  readonly delivered: number | bigint;
  readonly phases_json: string | null;
}

/** Where a workflow's triggers were left, and which content they were left for. */
export interface TriggerControlRow {
  readonly workflow: string;
  readonly fingerprint: string | null;
  readonly enabled: number | bigint;
  readonly next_at: string | null;
  readonly last_at: string | null;
  readonly outcome: string | null;
  readonly reason: string | null;
  readonly run_id: string | null;
}

export interface TriggerControlRecord {
  readonly workflow: string;
  readonly fingerprint: string;
  readonly enabled: boolean;
  readonly nextAt?: string | undefined;
  readonly lastAt?: string | undefined;
  readonly outcome?: string | undefined;
  readonly reason?: string | undefined;
  readonly runId?: string | undefined;
}

const parseJson = (text: string): Schema.Json | undefined => {
  try {
    return JSON.parse(text) as Schema.Json;
  } catch {
    return undefined;
  }
};

const parsePhases = (text: string | null): Array<string> => {
  if (text === null) return [];
  const parsed = parseJson(text);
  return Array.isArray(parsed)
    ? parsed.filter((entry): entry is string => typeof entry === "string")
    : [];
};

/** How a workflow's triggers are set, if they were ever set. */
export const triggerControl = Effect.fn("WorkflowStudioStore.triggerControl")(function* (
  workflow: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<TriggerControlRow>`
    SELECT workflow, fingerprint, enabled, next_at, last_at, outcome, reason, run_id
    FROM workflow_trigger_controls WHERE workflow = ${workflow}
  `.pipe(Effect.orDie);
  return rows[0];
});

/** Sets a workflow's trigger switch, pinned to the content it was allowed for. */
export const saveTriggerControl = Effect.fn("WorkflowStudioStore.saveTriggerControl")(function* (
  control: TriggerControlRecord,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO workflow_trigger_controls (
      workflow, fingerprint, enabled, next_at, last_at, outcome, reason, run_id
    ) VALUES (
      ${control.workflow}, ${control.fingerprint}, ${control.enabled ? 1 : 0},
      ${control.nextAt ?? null}, ${control.lastAt ?? null}, ${control.outcome ?? null},
      ${control.reason ?? null}, ${control.runId ?? null}
    )
    ON CONFLICT (workflow) DO UPDATE SET
      fingerprint = excluded.fingerprint,
      enabled = excluded.enabled,
      next_at = excluded.next_at,
      last_at = excluded.last_at,
      outcome = excluded.outcome,
      reason = excluded.reason,
      run_id = excluded.run_id
  `.pipe(Effect.orDie);
});

interface StudioRunListRow extends ControlRow {
  readonly run_id: string;
  readonly workflow: string;
  readonly version: number | bigint;
  readonly title: string;
  readonly status: string;
  readonly detail: string | null;
  readonly result_json: string | null;
  readonly pauses: number | bigint;
  readonly parent_run_id: string | null;
  readonly parent_wait: string | null;
  readonly tags_json: string;
  readonly subject_json: string | null;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
}

const loadRuns = Effect.fn("loadRuns")(function* (
  runIds: ReadonlyArray<string>,
  sql: SqlClient.SqlClient,
) {
  if (runIds.length === 0) return [];
  const rows = yield* sql<StudioRunListRow>`
    SELECT r.run_id, r.workflow, r.version, r.title, r.status, r.detail,
      r.pause_requested, r.pause_kind, r.pause_phase, r.breakpoints_json, r.recovered_from, r.checkpoint_fingerprint,
      CASE
        WHEN p.preview_json = ${legacyResultPreviewJson} THEN r.result_json
        ELSE COALESCE(p.preview_json, r.result_json)
      END AS result_json,
      r.pauses, r.parent_run_id, r.parent_wait, r.tags_json, r.subject_json,
      r.started_at, r.updated_at, r.ended_at
    FROM workflow_runs r
    LEFT JOIN workflow_run_result_previews p ON p.run_id = r.run_id
    WHERE ${sql.in("r.run_id", runIds)}
  `.pipe(Effect.orDie);
  const listed = yield* cacheResultPreviews(sql, rows);
  const byId = new Map(listed.map((row) => [row.run_id, row]));
  return runIds.flatMap((runId): Array<WorkflowRun> => {
    const row = byId.get(runId);
    if (row === undefined) return [];
    const parsedTags = parseJson(row.tags_json);
    const tags = Array.isArray(parsedTags)
      ? parsedTags.filter((tag): tag is string => typeof tag === "string")
      : [];
    const subject =
      row.subject_json === null
        ? undefined
        : (JSON.parse(row.subject_json) as NonNullable<WorkflowRun["subject"]>);
    const result = row.result_json === null ? undefined : parseJson(row.result_json);
    return [
      {
        ...controlsOf(row),
        runId: row.run_id,
        workflow: row.workflow,
        version: Number(row.version),
        title: row.title,
        status: row.status as WorkflowRun["status"],
        detail: row.detail,
        result: result ?? null,
        pauses: Number(row.pauses),
        retired: false,
        resumesAt: null,
        parentRunId: row.parent_run_id,
        parentStep: row.parent_wait,
        ...(tags.length === 0 ? {} : { tags }),
        ...(subject === undefined ? {} : { subject }),
        startedAt: row.started_at,
        updatedAt: row.updated_at,
        endedAt: row.ended_at,
      },
    ];
  });
});

/**
 * What was kept about one run: what it was started with, where it came from, its phases, its
 * journal, and the run itself as the engine stored it.
 */
export const readInspection = Effect.fn("WorkflowStudioStore.readInspection")(function* (
  runId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const workflows = yield* WorkflowsService.Workflows;
  yield* workflows.get(runId).pipe(
    Effect.asVoid,
    Effect.mapError((error) => requestError(error.message)),
  );
  const rows = yield* sql<StudioRunRow>`
    SELECT run_id, origin, input_json, source, fingerprint, thread_id, wake, delivered, phases_json
    FROM workflow_studio_runs WHERE run_id = ${runId}
  `.pipe(Effect.orDie);
  const studio = rows[0];
  const logs = yield* sql<{
    readonly seq: number | bigint;
    readonly at: string;
    readonly message: string;
  }>`
    SELECT seq, at, message FROM (
      SELECT seq, at, message FROM workflow_run_logs
      WHERE run_id = ${runId}
      ORDER BY seq DESC LIMIT ${INSPECTION_LOGS_KEPT}
    ) ORDER BY seq ASC
  `.pipe(Effect.orDie);
  const phases = yield* sql<{ readonly step: string; readonly phase: string }>`
    SELECT step, phase FROM workflow_step_phases
    WHERE run_id = ${runId}
    ORDER BY step
  `.pipe(Effect.orDie);
  const stepPhases: Record<string, string> = {};
  for (const entry of phases) stepPhases[entry.step] = entry.phase;
  const declared = parsePhases(studio?.phases_json ?? null);
  const input =
    studio === undefined || studio.input_json === null ? undefined : parseJson(studio.input_json);
  const agentUsage = yield* WorkflowStepUsage.readWorkflowStepUsage(runId);
  const inspection: WorkflowInspection = {
    ...(input === undefined ? {} : { input }),
    ...(studio?.source === null || studio?.source === undefined ? {} : { source: studio.source }),
    ...(studio?.fingerprint === null || studio?.fingerprint === undefined
      ? {}
      : { fingerprint: studio.fingerprint }),
    origin: studio?.origin ?? "manual",
    ...(studio?.thread_id === null || studio?.thread_id === undefined
      ? {}
      : { threadId: studio.thread_id }),
    ...(declared.length === 0 ? {} : { phases: declared }),
    ...(phases.length === 0 ? {} : { stepPhases }),
    logs: logs.map(({ at, message }) => ({ at, message })),
    ...(agentUsage.length === 0 ? {} : { agentUsage }),
  };
  return { runId, inspection } satisfies WorkflowStudioResult;
});

/**
 * Finds runs whose history mentions `query`: the run and its steps' results and errors, what its
 * agents said, its questions, its journal, and its agent threads' messages. Inputs are never
 * searched or returned.
 */
export const searchStudioRuns = Effect.fn("WorkflowStudioStore.searchStudioRuns")(function* (
  queryInput: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const query = queryInput.trim().slice(0, SEARCH_QUERY_KEPT);
  if (query === "") return { runs: [] } satisfies WorkflowStudioResult;
  const pattern = `%${query.replace(/[!%_]/g, (character) => `!${character}`)}%`;
  const rows = yield* sql<{ readonly run_id: string }>`
    WITH workflow_threads AS (
      SELECT DISTINCT thread_id FROM workflow_steps WHERE thread_id IS NOT NULL
    ),
    matching_threads AS (
      SELECT t.thread_id AS thread_id
      FROM workflow_threads t
      WHERE EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages m
        WHERE m.thread_id = t.thread_id
          AND m.streaming = 0
          AND COALESCE(
            m.search_text,
            CASE WHEN json_valid(m.payload_json)
              THEN json_extract(m.payload_json, '$.text') END
          ) LIKE ${pattern} ESCAPE '!'
      )
    ),
    matched AS (
      SELECT * FROM (
        SELECT r.run_id AS run_id, r.started_at AS started_at, r.rowid AS order_id
        FROM workflow_runs r
        WHERE r.title LIKE ${pattern} ESCAPE '!'
          OR r.workflow LIKE ${pattern} ESCAPE '!'
          OR r.detail LIKE ${pattern} ESCAPE '!'
          OR r.result_json LIKE ${pattern} ESCAPE '!'
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ${SEARCH_SOURCE_READ}
      )
      UNION
      SELECT * FROM (
        SELECT s.run_id AS run_id, r.started_at AS started_at, r.rowid AS order_id
        FROM workflow_steps s JOIN workflow_runs r ON r.run_id = s.run_id
        WHERE s.name LIKE ${pattern} ESCAPE '!'
          OR s.detail LIKE ${pattern} ESCAPE '!'
          OR s.said LIKE ${pattern} ESCAPE '!'
          OR s.result_json LIKE ${pattern} ESCAPE '!'
        GROUP BY s.run_id
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ${SEARCH_SOURCE_READ}
      )
      UNION
      SELECT * FROM (
        SELECT l.run_id AS run_id, r.started_at AS started_at, r.rowid AS order_id
        FROM workflow_run_logs l JOIN workflow_runs r ON r.run_id = l.run_id
        WHERE l.message LIKE ${pattern} ESCAPE '!'
        GROUP BY l.run_id
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ${SEARCH_SOURCE_READ}
      )
      UNION
      SELECT * FROM (
        SELECT w.run_id AS run_id, r.started_at AS started_at, r.rowid AS order_id
        FROM workflow_waits w JOIN workflow_runs r ON r.run_id = w.run_id
        WHERE w.request_json LIKE ${pattern} ESCAPE '!'
        GROUP BY w.run_id
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ${SEARCH_SOURCE_READ}
      )
      UNION
      SELECT * FROM (
        SELECT s.run_id AS run_id, r.started_at AS started_at, r.rowid AS order_id
        FROM workflow_steps s JOIN workflow_runs r ON r.run_id = s.run_id
        WHERE s.thread_id IN (SELECT thread_id FROM matching_threads)
        GROUP BY s.run_id
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ${SEARCH_SOURCE_READ}
      )
    )
    SELECT run_id FROM matched
    ORDER BY started_at DESC, order_id DESC
    LIMIT ${SEARCH_RUNS_KEPT}
  `.pipe(Effect.orDie);
  const runs = yield* loadRuns(
    rows.map((row) => row.run_id),
    sql,
  );
  return { runs } satisfies WorkflowStudioResult;
});

/** The runs a thread started or an agent step of which ran in it, newest first. */
export const threadStudioRuns = Effect.fn("WorkflowStudioStore.threadStudioRuns")(function* (
  threadId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly run_id: string }>`
    SELECT workflow_runs.run_id AS run_id
    FROM (
      SELECT s.run_id FROM workflow_studio_runs s WHERE s.thread_id = ${threadId}
      UNION
      SELECT step.run_id FROM workflow_steps step WHERE step.thread_id = ${threadId}
    ) matched
    JOIN workflow_runs ON workflow_runs.run_id = matched.run_id
    WHERE NOT EXISTS (
      SELECT 1 FROM workflow_marks m
      WHERE m.run_id = workflow_runs.run_id AND m.name = ${archiveMarkName(sql)}
    )
    ORDER BY workflow_runs.started_at DESC, workflow_runs.rowid DESC
    LIMIT ${THREAD_RUNS_KEPT}
  `.pipe(Effect.orDie);
  const runs = yield* loadRuns(
    rows.map((row) => row.run_id),
    sql,
  );
  return { runs } satisfies WorkflowStudioResult;
});

const reportBody = (result: Schema.Json | null): string => {
  if (result === null) return "The run ended without a result.";
  const text = typeof result === "string" ? result : (JSON.stringify(result, null, 2) ?? "");
  return text.length > REPORT_BODY_KEPT ? `${text.slice(0, REPORT_BODY_KEPT)}…` : text;
};

const reportText = (run: WorkflowRun) =>
  `Workflow **${run.workflow}** (${run.title}) completed.\n\n${reportBody(run.result)}\n\nRun \`${run.runId}\``;

const permanentDeliveryFailure = (cause: Cause.Cause<unknown>) =>
  cause.reasons
    .filter(Cause.isFailReason)
    .map((reason) => reason.error)
    .some((error) => {
      const tag =
        typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
      return (
        tag === "ThreadManagementThreadNotFoundError" ||
        tag === "ThreadManagementThreadArchivedError"
      );
    });

const markDelivered = Effect.fn("markDelivered")(function* (runId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE workflow_studio_runs SET delivered = 1 WHERE run_id = ${runId}`;
}, Effect.orDie);

/**
 * Tells the thread a completed run was started from how it ended, once, when that thread asked
 * to be woken. The command id is the same for a run however often delivery is retried, so a crash
 * after the message was sent but before it was recorded does not start a second turn.
 */
export const deliverStudioReports: Effect.Effect<
  void,
  never,
  SqlClient.SqlClient | WorkflowsService.Workflows | ThreadManagement.ThreadManagementService
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workflows = yield* WorkflowsService.Workflows;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const pending = yield* sql<{
    readonly run_id: string;
    readonly thread_id: string;
  }>`
    SELECT s.run_id, s.thread_id
    FROM workflow_studio_runs s JOIN workflow_runs r ON r.run_id = s.run_id
    WHERE s.wake = 1 AND s.delivered = 0 AND s.thread_id IS NOT NULL
      AND r.status = 'completed' AND r.ended_at IS NOT NULL
    ORDER BY r.ended_at, r.run_id
    LIMIT ${DELIVER_BATCH}
  `.pipe(Effect.orDie);

  for (const row of pending) {
    const deliverOne = Effect.gen(function* () {
      const detail = yield* workflows.get(row.run_id).pipe(
        Effect.catchTag("WorkflowRunNotFoundError", () => Effect.void),
        Effect.map((detail) => detail ?? undefined),
      );
      if (detail === undefined) {
        yield* markDelivered(row.run_id);
        return;
      }
      if (detail.run.status !== "completed") return;
      const threadId = ThreadId.make(row.thread_id);
      const looked = yield* threads.getThreadShell(threadId).pipe(Effect.exit);
      if (Exit.isFailure(looked)) {
        yield* Effect.logWarning(
          "Could not read the thread to deliver a workflow studio report",
          Cause.pretty(looked.cause),
        );
        return;
      }
      const shell = looked.value;
      if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
        yield* markDelivered(row.run_id);
        return;
      }
      const id = `workflow-studio-report:${row.run_id}`;
      const sent = yield* threads
        .sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text: reportText(detail.run),
          attachments: [],
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.exit);
      if (Exit.isSuccess(sent)) {
        yield* markDelivered(row.run_id);
        return;
      }
      if (permanentDeliveryFailure(sent.cause)) {
        yield* markDelivered(row.run_id);
        return;
      }
      yield* Effect.logWarning(
        "Could not deliver a workflow studio report",
        Cause.pretty(sent.cause),
      );
    });
    yield* deliverOne.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not deliver a workflow studio report", Cause.pretty(cause)),
      ),
    );
  }
});
