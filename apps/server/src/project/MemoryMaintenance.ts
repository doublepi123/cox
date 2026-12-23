import {
  KnowledgeError,
  type MemoryMaintenanceInput,
  type MemoryMaintenanceState,
  type ServerSettings,
  type ModelServiceId,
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
  captureDirections,
  captureEndpoint,
  type CaptureCursor,
  type CaptureDirection,
} from "./capturePolicy.ts";
import { readCaptureTurns, type CaptureTurn } from "./captureTurns.ts";

const day = 86_400_000;
const active = new Set<string>();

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
) {
  const key = `${scope.stateDir}\0${scope.projectId}`;
  const { state, entries, capture } = await readMaintenance(scope);
  if (!capture || !capture.view.settings.model || state.suggestions.length || active.has(key))
    return;
  const model = capture.view.settings.model;
  const at = DateTime.formatIso(DateTime.makeUnsafe(now));
  active.add(key);
  try {
    for (const direction of captureDirections(capture, at)) {
      const cursor = direction === "new" ? capture.next : capture.older;
      const batch = await read(cursor, direction, capture.since);
      const last = batch.at(-1);
      if (!last) continue;
      const reserved = await writeMaintenance(scope, state.revision, {
        type: "captureReserve",
        at,
        direction,
        cursor: { at: last.at, id: last.id },
      });
      let facts = null;
      try {
        const fresh = await read(cursor, direction, capture.since);
        if (fresh.length !== batch.length || fresh.some((turn, i) => turn.id !== batch[i]?.id))
          throw new Error("Turns changed");
        const turns = fresh.map(({ previous, ...turn }) =>
          previous && (direction === "history" || previous.at >= capture.since)
            ? { ...turn, previous }
            : turn,
        );
        const current = await services();
        if (
          captureEndpoint(capture.view.settings, current) !== capture.endpoint ||
          current[model.serviceId as ModelServiceId]?.revision !== capture.serviceRevision
        )
          throw new Error("Service changed");
        if ((await readMaintenance(scope)).state.revision !== reserved.revision) return;
        facts = await extract(turns, entries, model, current);
      } catch {
        facts = null;
      }
      await writeMaintenance(scope, reserved.revision, { type: "captureResult", facts });
      return;
    }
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
        yield* Effect.tryPromise(() =>
          captureProject(
            scope,
            now,
            (cursor, direction, since) =>
              run(readCaptureTurns(row.projectId, cursor, direction, since)),
            currentServices,
          ),
        ).pipe(Effect.catch(() => Effect.logWarning("Project memory capture skipped.")));
      }
    }
  });
  yield* tick.pipe(
    Effect.catch(() => Effect.logWarning("Could not check memory schedules.")),
    Effect.repeat(Schedule.spaced("5 minutes")),
    Effect.forkScoped,
  );
});
