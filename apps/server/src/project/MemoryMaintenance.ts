import {
  KnowledgeError,
  type MemoryMaintenanceInput,
  type MemoryMaintenanceState,
  type ProjectId,
  type ServerSettings,
  type ModelServiceId,
  type ModelServiceProtocol,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { type KnowledgeScope, readMaintenance, writeMaintenance } from "./ProjectKnowledge.ts";
import { analyzeMemories, extractMemories } from "./memoryAnalysis.ts";
import {
  MemoryAnalysisError,
  memoryCaptureFailureMessage,
  type CaptureWarning,
  type MemoryFailureCode,
} from "./memoryAnalysisError.ts";
import {
  captureDirections,
  captureEndpoint,
  type CaptureCursor,
  type CaptureDirection,
  type StoredCapture,
} from "./capturePolicy.ts";
import { readCaptureTurns, type CaptureTurn } from "./captureTurns.ts";

const day = 86_400_000;
const active = new Set<string>();

export type CaptureFailureDetails = {
  readonly protocol?: ModelServiceProtocol;
  readonly httpStatus?: number;
  readonly reason?: "max_output_tokens" | "content_filter" | "other";
};

export type CaptureDiagnostic =
  | {
      readonly kind: "warning";
      readonly projectId: ProjectId;
      readonly direction: CaptureDirection;
      readonly code: "validation_rejected";
      readonly rejected: number;
    }
  | {
      readonly kind: "failure";
      readonly projectId: ProjectId;
      readonly direction: CaptureDirection;
      readonly code: MemoryFailureCode;
      readonly details: CaptureFailureDetails;
    };

function captureFailureDetails(error: MemoryAnalysisError): CaptureFailureDetails {
  const { protocol, httpStatus: status, reason } = error.details;
  return {
    ...(protocol !== undefined ? { protocol } : {}),
    ...(status !== undefined && Number.isInteger(status) ? { httpStatus: status } : {}),
    ...(reason === "max_output_tokens" || reason === "content_filter" || reason === "other"
      ? { reason }
      : {}),
  };
}

function sameTurnBatch(left: readonly CaptureTurn[], right: readonly CaptureTurn[]): boolean {
  return (
    left.length === right.length &&
    left.every((turn, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        turn.id === other.id &&
        turn.at === other.at &&
        turn.threadId === other.threadId &&
        turn.user === other.user &&
        turn.assistant === other.assistant &&
        turn.previous?.at === other.previous?.at &&
        turn.previous?.user === other.previous?.user &&
        turn.previous?.assistant === other.previous?.assistant &&
        turn.previous?.failed === other.previous?.failed
      );
    })
  );
}

function captureInputCurrent(
  capture: StoredCapture,
  services: ServerSettings["modelServices"],
  model: { readonly serviceId: string; readonly modelId: string },
) {
  return (
    captureEndpoint(capture.view.settings, services) === capture.endpoint &&
    services[model.serviceId as ModelServiceId]?.revision === capture.serviceRevision
  );
}

function logCaptureDiagnostic(diagnostic: CaptureDiagnostic) {
  if (diagnostic.kind === "warning")
    return Effect.logWarning(`Project memory capture rejected ${diagnostic.rejected} item(s).`, {
      projectId: diagnostic.projectId,
      direction: diagnostic.direction,
      code: diagnostic.code,
      rejected: diagnostic.rejected,
    });
  return Effect.logWarning(`Project memory capture failed: ${diagnostic.code}.`, {
    projectId: diagnostic.projectId,
    direction: diagnostic.direction,
    code: diagnostic.code,
    ...diagnostic.details,
  });
}

export function maintenanceDue(state: MemoryMaintenanceState, now: number) {
  const { schedule } = state.settings;
  if (schedule === "off" || state.running || state.suggestions.length) return false;
  const elapsed = state.lastRunAt === null ? Infinity : now - Date.parse(state.lastRunAt);
  if (state.error && elapsed < day) return false;
  if (schedule === "threshold") return state.added >= 20;
  return elapsed >= (schedule === "daily" ? day : 7 * day);
}

function maintenanceError(cause: unknown) {
  return new KnowledgeError({
    message:
      cause instanceof Error && cause.message.includes("Refresh")
        ? "Project knowledge changed. Refresh before saving."
        : "Memory maintenance is unavailable. Refresh and try again.",
  });
}

export function maintainProject(
  scope: KnowledgeScope,
  input: MemoryMaintenanceInput | null,
  services: ServerSettings["modelServices"] | (() => Promise<ServerSettings["modelServices"]>),
  now: number,
  analyze = analyzeMemories,
) {
  return Effect.tryPromise({
    try: async () => {
      const key = `${scope.stateDir}\0${scope.projectId}`;
      const { state, entries, capture } = await readMaintenance(scope);
      const action = input?.action;
      if (action?.type === "read") return { ...state, running: active.has(key) };
      if (input && input.revision !== state.revision) throw new Error("Refresh");
      if (action?.type === "capture") {
        const next = action.settings;
        const old = capture?.view.settings;
        const reduction =
          old &&
          (!next.enabled || old.enabled) &&
          (!next.history || old.history) &&
          next.dailyLimit <= old.dailyLimit &&
          old.model?.serviceId === next.model?.serviceId &&
          old.model?.modelId === next.model?.modelId;
        let endpoint = "";
        if (next.enabled || next.history) {
          if (reduction && capture) endpoint = capture.endpoint;
          else {
            const current = typeof services === "function" ? await services() : services;
            const selected = captureEndpoint(next, current);
            if (
              !selected ||
              !next.model ||
              action.serviceRevision === undefined ||
              current[next.model.serviceId as ModelServiceId]?.revision !== action.serviceRevision
            )
              throw new Error("Refresh");
            endpoint = selected;
          }
        }
        return writeMaintenance(scope, state.revision, {
          ...action,
          endpoint,
          serviceRevision:
            reduction && capture ? capture.serviceRevision : (action.serviceRevision ?? 0),
          at: DateTime.formatIso(DateTime.makeUnsafe(now)),
        });
      }
      if (active.has(key)) {
        if (action && action.type !== "run") throw new Error("Refresh");
        return { ...state, running: true };
      }
      if (action && action.type !== "run") {
        return writeMaintenance(scope, state.revision, action);
      }
      if (!input && (!entries.length || !maintenanceDue(state, now))) return state;
      if (state.suggestions.length) return state;
      active.add(key);
      const at = DateTime.formatIso(DateTime.makeUnsafe(now));
      try {
        const { revision } =
          state.settings.model && entries.length
            ? await writeMaintenance(scope, state.revision, { type: "reserve", at })
            : state;
        let suggestions;
        try {
          const current = typeof services === "function" ? await services() : services;
          suggestions = entries.length
            ? await analyze(entries, state.settings.model, current, now)
            : [];
        } catch {
          return await writeMaintenance(scope, revision, {
            type: "failure",
            at,
            error: "Memory analysis failed. Check the selected model and try again.",
          });
        }
        return await writeMaintenance(scope, revision, { type: "result", at, suggestions });
      } finally {
        active.delete(key);
      }
    },
    catch: maintenanceError,
  });
}

export async function captureProject(
  scope: KnowledgeScope,
  now: number,
  read: (
    cursor: CaptureCursor,
    direction: CaptureDirection,
    since: string,
  ) => Promise<readonly CaptureTurn[]>,
  services: () => Promise<ServerSettings["modelServices"]>,
  extract = extractMemories,
): Promise<CaptureDiagnostic | null> {
  const key = `${scope.stateDir}\0${scope.projectId}`;
  const { state, capture } = await readMaintenance(scope);
  if (!capture || !capture.view.settings.model || state.suggestions.length || active.has(key))
    return null;
  const model = capture.view.settings.model;
  const at = DateTime.formatIso(DateTime.makeUnsafe(now));
  const directions = captureDirections(capture, at);
  if (!directions.length) return null;
  active.add(key);
  try {
    for (const direction of directions) {
      const cursor = direction === "new" ? capture.next : capture.older;
      const batch = await read(cursor, direction, capture.since);
      if (!batch.length) continue;
      const reserved = await writeMaintenance(scope, state.revision, {
        type: "captureReserve",
        at,
        direction,
      });
      const revision = reserved.revision;
      let fresh: readonly CaptureTurn[] = [];
      let facts: readonly { readonly title: string; readonly body: string }[] = [];
      let rejected = 0;
      let failure: MemoryAnalysisError | null = null;
      try {
        fresh = await read(cursor, direction, capture.since);
        if (!sameTurnBatch(batch, fresh)) throw new MemoryAnalysisError("source_changed");
        const currentServices = await services();
        const latest = await readMaintenance(scope);
        if (latest.state.revision !== revision || !latest.capture) return null;
        const reservedCapture = latest.capture;
        if (!captureInputCurrent(reservedCapture, currentServices, model))
          throw new MemoryAnalysisError("source_changed");
        const turns = fresh.map(({ previous, ...turn }) =>
          previous && (direction === "history" || previous.at >= reservedCapture.since)
            ? { ...turn, previous }
            : turn,
        );
        facts = await extract(
          turns,
          latest.entries,
          model,
          currentServices,
          (warning: CaptureWarning) => {
            if (
              warning.code === "validation_rejected" &&
              Number.isInteger(warning.rejected) &&
              warning.rejected > 0
            )
              rejected += warning.rejected;
          },
        );
        if ((await readMaintenance(scope)).state.revision !== revision) return null;
        const after = await read(cursor, direction, reservedCapture.since);
        if (!sameTurnBatch(fresh, after)) throw new MemoryAnalysisError("source_changed");
        const savedServices = await services();
        if (!captureInputCurrent(reservedCapture, savedServices, model))
          throw new MemoryAnalysisError("source_changed");
        if ((await readMaintenance(scope)).state.revision !== revision) return null;
      } catch (cause) {
        failure = cause instanceof MemoryAnalysisError ? cause : new MemoryAnalysisError();
      }
      if (failure) {
        await writeMaintenance(scope, revision, {
          type: "captureFailure",
          error: memoryCaptureFailureMessage(failure),
        });
        return {
          kind: "failure",
          projectId: scope.projectId,
          direction,
          code: failure.code,
          details: captureFailureDetails(failure),
        };
      }
      const last = fresh.at(-1)!;
      await writeMaintenance(scope, revision, {
        type: "captureResult",
        at,
        direction,
        cursor: { at: last.at, id: last.id },
        facts,
      });
      return rejected > 0
        ? {
            kind: "warning",
            projectId: scope.projectId,
            direction,
            code: "validation_rejected",
            rejected,
          }
        : null;
    }
    return null;
  } finally {
    active.delete(key);
  }
}

export const startMemoryMaintenance = Effect.gen(function* () {
  const projects = yield* ProjectStoreV2;
  const settings = yield* ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>());
  const tick = Effect.gen(function* () {
    const rows = yield* projects.list();
    for (const row of rows) {
      if (row.deletedAt !== null || row.archivedAt !== null) continue;
      const scope = { stateDir, projectId: row.projectId, workspaceRoot: row.workspaceRoot };
      const currentServices = async () => {
        const latest = (await run(settings.getSettings)).modelServices;
        const current = await run(projects.get(row.projectId));
        if (
          Option.isNone(current) ||
          current.value.deletedAt !== null ||
          current.value.archivedAt !== null ||
          current.value.workspaceRoot !== scope.workspaceRoot
        )
          throw new Error("Project unavailable");
        return latest;
      };
      const now = yield* Clock.currentTimeMillis;
      const result = yield* maintainProject(scope, null, currentServices, now).pipe(
        Effect.catch(() => Effect.logWarning("Project memory maintenance skipped.")),
      );
      if (result?.capture && (result.capture.settings.enabled || result.capture.settings.history)) {
        const diagnostic = yield* Effect.tryPromise(() =>
          captureProject(
            scope,
            now,
            (cursor, direction, since) =>
              run(readCaptureTurns(row.projectId, cursor, direction, since)),
            currentServices,
          ),
        ).pipe(
          Effect.catch(() =>
            Effect.logWarning("Project memory capture skipped.").pipe(Effect.as(null)),
          ),
        );
        if (diagnostic) yield* logCaptureDiagnostic(diagnostic);
      }
    }
  });
  yield* tick.pipe(
    Effect.catch(() => Effect.logWarning("Could not check memory schedules.")),
    Effect.repeat(Schedule.spaced("5 minutes")),
    Effect.forkScoped,
  );
});
