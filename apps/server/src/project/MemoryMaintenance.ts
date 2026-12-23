import {
  KnowledgeError,
  type MemoryMaintenanceInput,
  type MemoryMaintenanceState,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as ServerConfig from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { type KnowledgeScope, readMaintenance, writeMaintenance } from "./ProjectKnowledge.ts";
import { analyzeMemories } from "./memoryAnalysis.ts";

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
      const { state, entries } = await readMaintenance(scope);
      const action = input?.action;
      if (action?.type === "read") return { ...state, running: active.has(key) };
      if (input && input.revision !== state.revision) throw new Error("Refresh");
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

export const startMemoryMaintenance = Effect.gen(function* () {
  const projects = yield* ProjectStoreV2;
  const settings = yield* ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const tick = Effect.gen(function* () {
    const rows = yield* projects.list();
    for (const row of rows) {
      if (row.deletedAt !== null || row.archivedAt !== null) continue;
      const scope = { stateDir, projectId: row.projectId, workspaceRoot: row.workspaceRoot };
      yield* maintainProject(
        scope,
        null,
        async () => {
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
        },
        yield* Clock.currentTimeMillis,
      ).pipe(Effect.catch(() => Effect.logWarning("Project memory maintenance skipped.")));
    }
  });
  yield* tick.pipe(
    Effect.catch(() => Effect.logWarning("Could not check memory schedules.")),
    Effect.repeat(Schedule.spaced("5 minutes")),
    Effect.forkScoped,
  );
});
