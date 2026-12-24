import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The Workflows studio keeps what it was told about a run, its project approvals, and what a
// person reads of it: the origin and source it was started from, where its report goes, its step
// phases and its journal.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Approved project workflows run from immutable snapshots in the Cox workflows folder. This maps
  // each approved file to the managed file that holds its snapshot.
  yield* sql`
    CREATE TABLE workflow_project_files (
      project_id TEXT NOT NULL,
      file TEXT NOT NULL,
      root TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      managed TEXT NOT NULL UNIQUE,
      PRIMARY KEY (project_id, file)
    )
  `;

  // A run started through the studio or from a thread. `origin` says where it came from; `input_json`
  // is what it was started with, kept apart from the runs list. `delivered` is whether a completed
  // run's report has been sent to `thread_id`, when `wake` opted in to one.
  yield* sql`
    CREATE TABLE workflow_studio_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      origin TEXT NOT NULL,
      input_json TEXT,
      source TEXT,
      fingerprint TEXT,
      thread_id TEXT,
      wake INTEGER NOT NULL DEFAULT 0,
      delivered INTEGER NOT NULL DEFAULT 0,
      phases_json TEXT
    )
  `;
  yield* sql`
    CREATE INDEX workflow_studio_runs_thread
    ON workflow_studio_runs (thread_id)
    WHERE thread_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX workflow_studio_runs_undelivered
    ON workflow_studio_runs (delivered)
    WHERE wake = 1 AND delivered = 0 AND thread_id IS NOT NULL
  `;

  // A person's switch for each workflow's triggers, pinned to the fingerprint they allowed.
  yield* sql`
    CREATE TABLE workflow_trigger_controls (
      workflow TEXT PRIMARY KEY NOT NULL,
      fingerprint TEXT,
      enabled INTEGER NOT NULL DEFAULT 0,
      next_at TEXT,
      last_at TEXT,
      outcome TEXT,
      reason TEXT,
      run_id TEXT
    )
  `;

  // Which phase of a workflow a run's step belongs to.
  yield* sql`
    CREATE TABLE workflow_step_phases (
      run_id TEXT NOT NULL,
      step TEXT NOT NULL,
      phase TEXT NOT NULL,
      PRIMARY KEY (run_id, step)
    )
  `;

  // What a run wrote with Cox.log, in the order it wrote it.
  yield* sql`
    CREATE TABLE workflow_run_logs (
      run_id TEXT NOT NULL,
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      message TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX workflow_run_logs_run
    ON workflow_run_logs (run_id, seq)
  `;

  const runs = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workflow_runs'
  `;
  if (runs.length > 0) {
    yield* sql`
      CREATE TRIGGER workflow_runs_studio_cleanup
      AFTER DELETE ON workflow_runs
      BEGIN
        DELETE FROM workflow_studio_runs WHERE run_id = OLD.run_id;
        DELETE FROM workflow_step_phases WHERE run_id = OLD.run_id;
        DELETE FROM workflow_run_logs WHERE run_id = OLD.run_id;
      END
    `;
  }

  const steps = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workflow_steps'
  `;
  if (steps.length > 0) {
    yield* sql`
      CREATE INDEX IF NOT EXISTS workflow_steps_thread_run
      ON workflow_steps (thread_id, run_id)
      WHERE thread_id IS NOT NULL
    `;
  }
});
