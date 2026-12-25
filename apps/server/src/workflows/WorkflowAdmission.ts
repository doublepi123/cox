// Admission for a new workflow run and the diagnostics kept for the studio: whether the
// definition is still the accepted one, whether a project snapshot may run, whether automatic
// triggers are on for this content, and what a run was started from.
import type { WorkflowStudioEntry } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { MANAGED_WORKFLOW_PREFIX } from "./ProjectWorkflowSnapshot.ts";
import { jsonSchemaOf, text, type WorkflowDefinition } from "./workflow.ts";
import type { TriggerControlRow } from "./WorkflowStudioStore.ts";
import { WorkflowInputError } from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

export { MANAGED_WORKFLOW_PREFIX };

export const isManagedWorkflowFile = (name: string): boolean =>
  name.startsWith(MANAGED_WORKFLOW_PREFIX);

/** Where a new run was asked for; automatic origins are guarded by a workflow's trigger switch. */
export type WorkflowStartOrigin =
  | "manual"
  | "studio"
  | "invoke"
  | "webhook"
  | "schedule"
  | "pullRequest";

export const isAutomaticOrigin = (origin: string): boolean =>
  origin === "webhook" || origin === "schedule" || origin === "pullRequest";

export interface ProjectMappingRow {
  readonly project_id: string;
  readonly file: string;
  readonly root: string;
  readonly fingerprint: string;
  readonly managed: string;
}

export type AdmissionDenialKind = "stale" | "unapproved" | "disabled" | "unavailable";

export interface AdmissionAllowed {
  readonly allowed: true;
  readonly fingerprint: string;
  readonly projectId?: string | undefined;
}

export interface AdmissionDenied {
  readonly allowed: false;
  readonly kind: AdmissionDenialKind;
  readonly problem: string;
}

export type AdmissionDecision = AdmissionAllowed | AdmissionDenied;

/** A new run the admission guard would not let start; callers turn it into their own error. */
export class WorkflowAdmissionBlocked extends Schema.TaggedError<WorkflowAdmissionBlocked>()(
  "WorkflowAdmissionBlocked",
  {
    problem: Schema.String,
    kind: Schema.Literals(["stale", "unapproved", "disabled", "unavailable"]),
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export interface AdmissionDependencies {
  /** The project snapshot check; the server reads it from WorkflowProjects. */
  readonly projectSnapshotValid?: (
    projectId: string,
    file: string,
    fingerprint: string,
  ) => Effect.Effect<boolean, never, SqlClient.SqlClient>;
}

export interface AdmitStartInput {
  readonly definition: WorkflowDefinition;
  readonly origin: WorkflowStartOrigin | string;
  readonly studio?: { readonly fingerprint: string } | undefined;
}

export const definitionFile = (definition: WorkflowDefinition): string => definition.file ?? "";

/** What identifies the accepted content of a definition; empty for one made in code. */
export const definitionFingerprint = (definition: WorkflowDefinition): string =>
  definition.fingerprint ?? "";

/** Whether a project workflow's managed snapshot has an approved mapping installed. */
export const projectMappingReady = (
  definition: WorkflowDefinition,
  mapping: ProjectMappingRow | undefined,
): boolean =>
  mapping !== undefined &&
  mapping.managed === definitionFile(definition) &&
  mapping.fingerprint !== "";

const denied = (kind: AdmissionDenialKind, problem: string): AdmissionDenied => ({
  allowed: false,
  kind,
  problem,
});

/** What a workflow's trigger switch says for the content the definition currently holds. */
export const triggerEnabled = (
  definition: WorkflowDefinition,
  control: TriggerControlRow | undefined,
  project: boolean,
): boolean => {
  // Rows written only by trigger diagnostics carry no fingerprint and no explicit switch, so
  // global workflows they mention keep their automatic default. A row made by saving a switch
  // is pinned to the content it was saved for: a disabled switch stays disabled through edits,
  // and an enabled grant needs approval again once that content changes.
  if (control === undefined || control.fingerprint === null) return !project;
  const fingerprint = definitionFingerprint(definition);
  if (project && fingerprint === "") return false;
  if (control.fingerprint !== fingerprint) return false;
  return Number(control.enabled) === 1;
};

const defaultProjectSnapshotValid = (
  projectId: string,
  file: string,
  fingerprint: string,
): Effect.Effect<boolean, never, SqlClient.SqlClient> =>
  Effect.promise(() => import("./WorkflowProjects.ts")).pipe(
    Effect.flatMap((projects) => projects.projectSnapshotValid(projectId, file, fingerprint)),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "Could not check whether a project workflow snapshot is still approved",
        Cause.pretty(cause),
      ).pipe(Effect.as(false)),
    ),
  );

const readControlOnce = (
  workflow: string,
): Effect.Effect<TriggerControlRow | "failed" | undefined, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<TriggerControlRow>`
      SELECT workflow, fingerprint, enabled, next_at, last_at, outcome, reason, run_id
      FROM workflow_trigger_controls
      WHERE workflow = ${workflow}
    `;
    return rows[0];
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read a workflow's trigger switch", Cause.pretty(cause)).pipe(
        Effect.as("failed" as const),
      ),
    ),
  );

const readMappingOnce = (
  managed: string,
): Effect.Effect<ProjectMappingRow | "failed" | undefined, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<ProjectMappingRow>`
      SELECT project_id, file, root, fingerprint, managed
      FROM workflow_project_files
      WHERE managed = ${managed}
    `;
    return rows[0];
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read a project workflow's mapping", Cause.pretty(cause)).pipe(
        Effect.as("failed" as const),
      ),
    ),
  );

/**
 * Whether `definition` may start a new run from `origin`. Never fails: an admission check that
 * cannot be made refuses the start, so a broken database never opens a snapshot it could not
 * verify.
 */
export const admitStart = Effect.fnUntraced(function* (
  input: AdmitStartInput,
  dependencies: AdmissionDependencies = {},
): Effect.fn.Return<AdmissionDecision, never, SqlClient.SqlClient> {
  const definition = input.definition;
  const fingerprint = definitionFingerprint(definition);

  if (input.studio !== undefined && input.studio.fingerprint !== fingerprint) {
    return denied(
      "stale",
      `Workflow ${definition.name} at version ${definition.version} has changed since it was read. Reload it and try again.`,
    );
  }

  const file = definitionFile(definition);
  const managed = isManagedWorkflowFile(file);
  const mapping = file === "" ? undefined : yield* readMappingOnce(file);
  if (mapping === "failed") {
    return denied(
      "unavailable",
      `Could not check whether workflow ${definition.name} may start right now.`,
    );
  }

  let projectId: string | undefined;
  if (mapping !== undefined) {
    // The mapping's fingerprint is the approved project content; the managed snapshot's own
    // fingerprint may differ once its imports are pinned. The project check verifies the two.
    if (mapping.managed !== file || mapping.fingerprint === "") {
      return denied(
        "stale",
        `Workflow ${definition.name} is a project workflow whose snapshot has changed. Run it again in Projects.`,
      );
    }
    const valid = dependencies.projectSnapshotValid ?? defaultProjectSnapshotValid;
    const allowed = yield* valid(mapping.project_id, mapping.file, mapping.fingerprint).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Could not check whether a project workflow snapshot is still approved",
          Cause.pretty(cause),
        ).pipe(Effect.as(false)),
      ),
    );
    if (!allowed) {
      return denied(
        "unapproved",
        `Workflow ${definition.name} is a project workflow whose snapshot is not loaded. Run it in Projects.`,
      );
    }
    projectId = mapping.project_id;
  } else if (managed) {
    return denied(
      "unapproved",
      `Workflow ${definition.name} is a project workflow whose snapshot is not loaded. Run it in Projects.`,
    );
  }

  if (isAutomaticOrigin(input.origin)) {
    const control = yield* readControlOnce(definition.name);
    if (control === "failed") {
      return denied(
        "unavailable",
        `Could not check whether workflow ${definition.name}'s triggers are enabled.`,
      );
    }
    if (!triggerEnabled(definition, control, mapping !== undefined || managed)) {
      return denied(
        "disabled",
        mapping !== undefined || managed
          ? `Automatic triggers for workflow ${definition.name} are not enabled for this version.`
          : `Automatic triggers for workflow ${definition.name} are disabled.`,
      );
    }
  }

  return {
    allowed: true,
    fingerprint,
    ...(projectId === undefined ? {} : { projectId }),
  };
});

export const blockedError = (decision: AdmissionDenied) =>
  new WorkflowAdmissionBlocked({ problem: decision.problem, kind: decision.kind });

const reasonSecret =
  /(password|passwd|secret|token|authorization|cookie|credential|session|bearer|api[-_]?key|private[-_]?key|access[-_]?key)/i;
const headerKey = /^headers?$/i;

const redactText = (value: string): string =>
  value
    .replace(/Bearer\s+[^\s"',;]+/gi, "Bearer [redacted]")
    .replace(
      /\b(password|passwd|secret|token|authorization|api[-_]?key)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1=[redacted]",
    )
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[redacted]@");

/** Keeps a diagnostic from carrying a token, header value or password it was handed. */
export const safeReason = (reason: unknown): string => {
  const value =
    typeof reason === "string"
      ? reason
      : reason instanceof Error
        ? reason.message
        : reason === null || reason === undefined
          ? ""
          : String(reason);
  return WorkflowStore.detailCut(redactText(value.replace(/\s+/g, " ").trim()));
};

/** Drops headers and anything that looks like a password, token or other secret. */
export const sanitizeStudioInput = (value: Schema.Json): Schema.Json => {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((entry) => sanitizeStudioInput(entry));
  const clean: Record<string, Schema.Json> = {};
  for (const [key, field] of Object.entries(value)) {
    if (headerKey.test(key) || reasonSecret.test(key)) continue;
    clean[key] = sanitizeStudioInput(field as Schema.Json);
  }
  return clean;
};

export interface RunSnapshotInput {
  readonly runId: string;
  readonly origin: WorkflowStartOrigin | string;
  readonly definition: WorkflowDefinition;
  readonly input?: Schema.Json | undefined;
  readonly threadId?: string | undefined;
  readonly wake?: boolean | undefined;
}

/**
 * Keeps what a run was started from for its inspection. A retry of the same run never rewrites
 * it, and automatic triggers keep no input: their payloads carry request headers and bodies.
 */
export const persistRunSnapshot = Effect.fn("WorkflowAdmission.persistRunSnapshot")(function* (
  snapshot: RunSnapshotInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const definition = snapshot.definition;
  const input =
    snapshot.input === undefined || isAutomaticOrigin(snapshot.origin)
      ? null
      : WorkflowStore.jsonText(sanitizeStudioInput(snapshot.input));
  const phases = definition.phases === undefined ? null : WorkflowStore.jsonText(definition.phases);
  yield* sql`
    INSERT INTO workflow_studio_runs (
      run_id, origin, input_json, source, fingerprint, thread_id, wake, delivered, phases_json
    ) VALUES (
      ${snapshot.runId}, ${snapshot.origin}, ${input}, ${definition.source ?? null},
      ${definition.fingerprint ?? null}, ${snapshot.threadId ?? null},
      ${snapshot.wake === true ? 1 : 0}, 0, ${phases}
    )
    ON CONFLICT (run_id) DO NOTHING
  `;
});

export interface TriggerFireInput {
  readonly workflow: string;
  readonly outcome: string;
  readonly reason?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly at?: string | undefined;
  readonly nextAt?: string | undefined;
}

/** Records how a trigger's last attempt went, keeping the trigger switch it was allowed for. */
export const recordTriggerFire = Effect.fn("WorkflowAdmission.recordTriggerFire")(function* (
  input: TriggerFireInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const at = input.at ?? DateTime.formatIso(yield* DateTime.now);
  const reason =
    input.reason === undefined || input.reason === null ? null : safeReason(input.reason);
  const runId = input.runId ?? null;
  if (input.nextAt === undefined) {
    yield* sql`
      INSERT INTO workflow_trigger_controls (workflow, last_at, outcome, reason, run_id)
      VALUES (${input.workflow}, ${at}, ${input.outcome}, ${reason}, ${runId})
      ON CONFLICT (workflow) DO UPDATE SET
        last_at = excluded.last_at,
        outcome = excluded.outcome,
        reason = excluded.reason,
        run_id = excluded.run_id
    `;
    return;
  }
  yield* sql`
    INSERT INTO workflow_trigger_controls (workflow, next_at, last_at, outcome, reason, run_id)
    VALUES (${input.workflow}, ${input.nextAt}, ${at}, ${input.outcome}, ${reason}, ${runId})
    ON CONFLICT (workflow) DO UPDATE SET
      next_at = excluded.next_at,
      last_at = excluded.last_at,
      outcome = excluded.outcome,
      reason = excluded.reason,
      run_id = excluded.run_id
  `;
});

/** Records a blocked attempt once for a trigger that is polled, so sweeps do not churn rows. */
export const recordTriggerBlockedOnce = Effect.fnUntraced(function* (input: {
  readonly workflow: string;
  readonly reason: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(yield* DateTime.now);
  const reason = safeReason(input.reason);
  yield* sql`
    INSERT INTO workflow_trigger_controls (workflow, last_at, outcome, reason)
    VALUES (${input.workflow}, ${at}, 'blocked', ${reason})
    ON CONFLICT (workflow) DO UPDATE SET
      last_at = excluded.last_at,
      outcome = excluded.outcome,
      reason = excluded.reason,
      run_id = NULL
    WHERE workflow_trigger_controls.outcome IS NOT excluded.outcome
      OR workflow_trigger_controls.reason IS NOT excluded.reason
      OR workflow_trigger_controls.last_at IS NULL
  `;
});

/** Keeps a workflow's next scheduled time without touching its switch or last fire. */
export const setTriggerNext = Effect.fn("WorkflowAdmission.setTriggerNext")(function* (
  workflow: string,
  nextAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO workflow_trigger_controls (workflow, next_at)
    VALUES (${workflow}, ${nextAt})
    ON CONFLICT (workflow) DO UPDATE SET next_at = excluded.next_at
    WHERE workflow_trigger_controls.next_at IS NOT excluded.next_at
  `;
});

export const readTriggerControls = Effect.fn("WorkflowAdmission.readTriggerControls")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<TriggerControlRow>`
    SELECT workflow, fingerprint, enabled, next_at, last_at, outcome, reason, run_id
    FROM workflow_trigger_controls
  `.pipe(
    Effect.mapError(
      (error) =>
        new WorkflowInputError({
          problem: `Could not read workflow trigger settings: ${text(error)}`,
        }),
    ),
  );
  return new Map(rows.map((row) => [row.workflow, row] as const));
});

export const readProjectMappings = Effect.fn("WorkflowAdmission.readProjectMappings")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<ProjectMappingRow>`
      SELECT project_id, file, root, fingerprint, managed FROM workflow_project_files
    `.pipe(
    Effect.mapError(
      (error) =>
        new WorkflowInputError({
          problem: `Could not read workflow project mappings: ${text(error)}`,
        }),
    ),
  );
  return new Map(rows.map((row) => [row.managed, row] as const));
});

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** How a trigger reads in a list, as the engine's workflow summaries also state it. */
export const triggerLabel = (trigger: WorkflowDefinition["triggers"][number]): string => {
  if (trigger.kind === "webhook") return `webhook ${trigger.name}`;
  if (trigger.kind !== "schedule") return `new pull requests in ${trigger.project}`;
  if (trigger.schedule.type === "interval") {
    return `every ${Duration.format(Duration.millis(trigger.schedule.everyMs))}`;
  }
  const days = [...new Set(trigger.schedule.weekdays)].toSorted();
  return `daily at ${trigger.schedule.timeOfDay}${
    days.length > 0 && days.length < 7
      ? ` on ${days.map((day) => WEEKDAYS[day] ?? day).join(", ")}`
      : ""
  }`;
};

export const lastFireOf = (
  control: TriggerControlRow | undefined,
): NonNullable<WorkflowStudioEntry["lastFire"]> | undefined => {
  if (control === undefined || control.last_at === null || control.outcome === null) {
    return undefined;
  }
  return {
    at: control.last_at,
    outcome: control.outcome,
    reason: control.reason ?? "",
    ...(control.run_id === null ? {} : { runId: control.run_id }),
  };
};

export interface CatalogMeta {
  readonly enabled: boolean;
  readonly file?: string | undefined;
  readonly projectId?: string | undefined;
  readonly nextAt?: string | undefined;
  readonly lastFire?: NonNullable<WorkflowStudioEntry["lastFire"]> | undefined;
}

/** One catalog entry, with the payload schema the studio renders the launcher from. */
export const catalogEntry = Effect.fn("WorkflowAdmission.catalogEntry")(function* (
  definition: WorkflowDefinition,
  meta: CatalogMeta,
) {
  const schema = yield* Effect.try({
    try: () => jsonSchemaOf(definition.payload) as Schema.Json,
    catch: (error) =>
      new WorkflowInputError({
        problem: `The payload schema of workflow ${definition.name} cannot be shown: ${text(error)}`,
      }),
  });
  const mapped = new Set(Object.values(definition.stepPhases ?? {}));
  const entry: WorkflowStudioEntry = {
    name: definition.name,
    version: definition.version,
    file: meta.file ?? definition.file ?? "",
    fingerprint: definition.fingerprint ?? "",
    schema,
    description: definition.description ?? "",
    phases: [...(definition.phases ?? [])],
    ...(mapped.size === 0
      ? {}
      : { breakpointPhases: definition.phases?.filter((phase) => mapped.has(phase)) ?? [] }),
    triggers: definition.triggers.map(triggerLabel),
    enabled: meta.enabled,
    ...(meta.projectId === undefined ? {} : { projectId: meta.projectId }),
    ...(meta.nextAt === undefined ? {} : { nextAt: meta.nextAt }),
    ...(meta.lastFire === undefined ? {} : { lastFire: meta.lastFire }),
  };
  return entry;
});
