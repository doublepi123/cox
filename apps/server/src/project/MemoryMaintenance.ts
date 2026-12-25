import {
  KnowledgeError,
  type MemoryMaintenanceInput,
  type MemoryMaintenanceState,
  type ProjectId,
  type ServerSettings,
  type MemoryAgent,
  ModelServiceError,
  resolveProjectProviderInstanceEnabled,
  type ModelServiceProtocol,
} from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  resolveModelServiceSelectionTarget,
} from "@t3tools/shared/modelServices";
import type { AgentGenerate, GatewayGenerate } from "../modelServices/agentGeneration.ts";
import type { AgentFailureCode } from "../modelServices/agentGenerationError.ts";
import { makeAgentGenerate } from "../modelServices/agentTurn.ts";
import { ModelServiceGateway } from "../modelServices/ModelServiceGateway.ts";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { type KnowledgeScope, readMaintenance, writeMaintenance } from "./ProjectKnowledge.ts";
import { extractMemories, localDuplicateSuggestions } from "./memoryAnalysis.ts";
import {
  asMemoryFailure,
  MemoryAnalysisError,
  memoryCaptureFailureMessage,
  memoryFailureMessage,
  type CaptureWarning,
} from "./memoryAnalysisError.ts";
import { captureDirections, type CaptureCursor, type CaptureDirection } from "./capturePolicy.ts";
import { readCaptureTurns, type CaptureTurn } from "./captureTurns.ts";
import {
  maintenanceThreadId,
  makeMaintenanceThreads,
  type MaintenanceLaunch,
} from "./MemoryMaintenanceThread.ts";

const day = 86_400_000;
const active = new Map<string, string | null>();

export type CaptureFailureDetails = {
  readonly protocol?: ModelServiceProtocol;
  readonly httpStatus?: number;
  readonly reason?: "max_output_tokens" | "content_filter" | "other";
};

export type CaptureDiagnostic =
  | {
      readonly kind: "warning";
      readonly runId: string;
      readonly projectId: ProjectId;
      readonly direction: CaptureDirection;
      readonly code: "validation_rejected";
      readonly rejected: number;
    }
  | {
      readonly kind: "failure";
      readonly runId: string;
      readonly projectId: ProjectId;
      readonly direction: CaptureDirection;
      readonly code: AgentFailureCode;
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

export type MemoryRuntime = {
  readonly settings: () => Promise<ServerSettings>;
  readonly generate: GatewayGenerate;
  readonly context?: Context.Context<never>;
  readonly threads?: {
    readonly launch: (input: MaintenanceLaunch) => Promise<void>;
    readonly running: (runId: string) => Promise<boolean>;
  };
};

export const memoryRuntimeFor = Effect.fn("Memory.runtime")(function* (scope: KnowledgeScope) {
  const projects = yield* ProjectStoreV2;
  const serverSettings = yield* ServerSettingsService;
  const gateway = yield* ModelServiceGateway;
  const threads = yield* makeMaintenanceThreads;
  const context = yield* Effect.context<never>();
  const run = Effect.runPromiseWith(context);
  return {
    settings: async () => {
      const current = await run(projects.get(scope.projectId));
      if (
        Option.isNone(current) ||
        current.value.deletedAt !== null ||
        current.value.archivedAt !== null ||
        current.value.workspaceRoot !== scope.workspaceRoot
      )
        throw new MemoryAnalysisError("source_changed");
      return run(serverSettings.getSettings);
    },
    generate: (input) =>
      gateway.generate
        ? gateway.generate(input)
        : Effect.fail(new ModelServiceError({ status: 503, detail: "Agent runtime unavailable." })),
    context,
    threads,
  } satisfies MemoryRuntime;
});

function resolveAgent(settings: ServerSettings, projectId: ProjectId, agent: MemoryAgent) {
  const selection = agent.modelSelection;
  if (
    !resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId) ||
    !Object.hasOwn(settings.providerInstances, selection.instanceId) ||
    !settings.providerInstances[selection.instanceId]?.modelService
  )
    throw new MemoryAnalysisError("agent_unavailable");
  const target = resolveModelServiceSelectionTarget(settings, selection);
  if (
    !target ||
    !isModelServiceTargetAvailable(target) ||
    target.ref.serviceId !== agent.serviceId ||
    target.ref.modelId !== agent.modelId ||
    target.service.revision !== agent.serviceRevision
  )
    throw new MemoryAnalysisError("source_changed");
  return target.service.baseUrl;
}

function restrictedRun(
  scope: KnowledgeScope,
  runtime: MemoryRuntime,
  agent: MemoryAgent,
  endpoint: string | undefined,
  revision: string,
  runId: string,
) {
  const current = async () => {
    const settings = await runtime.settings();
    const latest = await readMaintenance(scope);
    if (
      latest.state.revision !== revision ||
      !latest.capture ||
      resolveAgent(settings, scope.projectId, agent) !== endpoint
    )
      throw new MemoryAnalysisError("source_changed");
    return { settings, latest };
  };
  const attributes = {
    runId,
    operation: "capture",
    projectId: scope.projectId,
    instanceId: agent.modelSelection.instanceId,
  };
  const context = runtime.context;
  const generate: AgentGenerate = async (request) => {
    if (endpoint === undefined) throw new MemoryAnalysisError("source_changed");
    const approvedEndpoint = endpoint;
    const { settings } = await current();
    const turn = (request.history?.length ?? 0) + 1;
    const turnAttributes = { ...attributes, turn };
    return makeAgentGenerate(
      agent,
      settings,
      (input) => {
        const effect = runtime
          .generate({ ...input, projectId: scope.projectId, endpoint: approvedEndpoint })
          .pipe(
            Effect.annotateLogs(turnAttributes),
            Effect.withSpan("Memory.agentTurn", { attributes: turnAttributes }),
          );
        return context === undefined ? effect : effect.pipe(Effect.provide(context));
      },
      scope.projectId,
    )(request);
  };
  return { current, generate };
}

function logCaptureDiagnostic(diagnostic: CaptureDiagnostic) {
  const attributes = {
    runId: diagnostic.runId,
    operation: "capture",
    projectId: diagnostic.projectId,
    direction: diagnostic.direction,
    code: diagnostic.code,
  };
  const log =
    diagnostic.kind === "warning"
      ? Effect.logWarning(`Project memory capture rejected ${diagnostic.rejected} item(s).`, {
          ...attributes,
          rejected: diagnostic.rejected,
        })
      : Effect.logWarning(`Project memory capture failed: ${diagnostic.code}.`, {
          ...attributes,
          ...diagnostic.details,
        });
  return log.pipe(
    Effect.annotateLogs(attributes),
    Effect.withSpan("Memory.capture", { attributes }),
  );
}

function maintenanceFailureDetails(cause: unknown) {
  if (cause instanceof MemoryAnalysisError)
    return { code: cause.code, ...captureFailureDetails(cause) };
  if (
    cause instanceof Error &&
    (cause.message === "Refresh" || cause.message.includes("Refresh before saving"))
  )
    return { code: "stale_state" as const };
  return { code: "unavailable" as const };
}

function logMaintenanceFailure(scope: KnowledgeScope, runId: string, cause: unknown) {
  return Effect.logWarning("Project memory maintenance failed.", {
    runId,
    operation: "maintenance",
    projectId: scope.projectId,
    ...maintenanceFailureDetails(cause),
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
  runtime: MemoryRuntime,
  now: number,
) {
  return Effect.suspend(() => {
    const runId = SecureRandom.uuidV4Unsafe();
    const attributes = { runId, operation: "maintenance", projectId: scope.projectId };
    let failure: MemoryAnalysisError | undefined;
    let rejection: Error | undefined;
    return Effect.gen(function* () {
      const state = yield* Effect.tryPromise({
        try: async () => {
          const key = `${scope.stateDir}\0${scope.projectId}`;
          const { state, entries, capture, endpoint, toolsEnabled } = await readMaintenance(scope);
          const agent = state.settings.agent;
          const action = input?.action;
          const scheduled = input === null;
          const at = DateTime.formatIso(DateTime.makeUnsafe(now));
          const runningView = async (acquire: boolean) => {
            const lastRunId = state.lastRunId;
            const threads = runtime.threads;
            if (
              lastRunId !== undefined &&
              threads !== undefined &&
              (await threads.running(lastRunId))
            )
              return {
                busy: true,
                view: { ...state, running: true, threadId: maintenanceThreadId(lastRunId) },
              };
            const pendingRunId = active.get(key);
            if (pendingRunId !== undefined)
              return {
                busy: true,
                view: {
                  ...state,
                  running: true,
                  ...(pendingRunId === null ? {} : { threadId: maintenanceThreadId(pendingRunId) }),
                },
              };
            if (acquire) active.set(key, null);
            return { busy: false, view: { ...state, running: false } };
          };
          if (action?.type === "read") return (await runningView(false)).view;
          if (input && input.revision !== state.revision) throw new Error("Refresh");
          if (action?.type === "capture") {
            const next = action.settings;
            const old = capture?.view.settings;
            const reduction =
              old &&
              (!next.enabled || old.enabled) &&
              (!next.history || old.history) &&
              next.dailyLimit <= old.dailyLimit;
            if ((next.enabled || next.history) && !reduction) {
              if (
                !agent ||
                action.serviceRevision !== agent.serviceRevision ||
                resolveAgent(await runtime.settings(), scope.projectId, agent) !== endpoint
              )
                throw new Error("Refresh");
            }
            return writeMaintenance(scope, state.revision, {
              type: "capture",
              settings: next,
              at,
            });
          }
          const running = await runningView(true);
          if (running.busy) {
            if (action && action.type !== "run") throw new Error("Refresh");
            return running.view;
          }
          try {
            if (action?.type === "settings") {
              const nextSettings = action.settings;
              const nextAgent = nextSettings.agent ?? null;
              const captureActive = Boolean(
                capture && (capture.view.settings.enabled || capture.view.settings.history),
              );
              if (nextAgent === null && captureActive) throw new Error("Refresh");
              const changed = !Equal.equals(agent, nextAgent);
              const consentRequired =
                nextAgent !== null &&
                nextSettings.schedule !== "off" &&
                (state.settings.schedule === "off" || changed);
              if (consentRequired && action.allowAgentThread !== true) throw new Error("Refresh");
              const mustResolve =
                nextAgent !== null &&
                (changed ||
                  (nextSettings.schedule !== "off" && state.settings.schedule === "off") ||
                  (nextSettings.schedule !== "off" && endpoint === undefined));
              if (
                changed &&
                nextAgent !== null &&
                captureActive &&
                action.confirmCaptureTransfer !== true
              )
                throw new Error("Refresh");
              const selected =
                mustResolve && nextAgent !== null
                  ? resolveAgent(await runtime.settings(), scope.projectId, nextAgent)
                  : undefined;
              if (
                mustResolve &&
                nextAgent !== null &&
                !changed &&
                endpoint !== undefined &&
                selected !== endpoint
              )
                throw new Error("Refresh");
              const pinned = nextAgent === null ? undefined : mustResolve ? selected : endpoint;
              return writeMaintenance(scope, state.revision, {
                type: "settings",
                settings: nextSettings,
                ...(pinned === undefined ? {} : { endpoint: pinned }),
                ...(action.allowAgentThread === true ? { allowAgentThread: true } : {}),
              });
            }
            if (action && action.type !== "run") {
              return writeMaintenance(scope, state.revision, action);
            }
            if (scheduled && (!entries.length || !maintenanceDue(state, now))) return state;
            if (state.suggestions.length) return state;
            if (agent !== null && entries.length > 0) {
              if (!scheduled && action?.type === "run" && action.allowAgentThread !== true)
                throw new Error("Refresh");
              const threads = runtime.threads;
              if (!toolsEnabled || threads === undefined) throw new Error("Refresh");
              const current = await runtime.settings();
              if (endpoint === undefined) throw new Error("Refresh");
              let selected: string | undefined;
              try {
                selected = resolveAgent(current, scope.projectId, agent);
              } catch (cause) {
                if (cause instanceof MemoryAnalysisError && cause.code === "source_changed")
                  throw new Error("Refresh", { cause });
                throw cause;
              }
              if (selected === undefined || selected !== endpoint) throw new Error("Refresh");
              const reserved = await writeMaintenance(scope, state.revision, {
                type: "thread",
                at,
                runId,
              });
              active.set(key, runId);
              try {
                await threads.launch({
                  runId,
                  projectId: scope.projectId,
                  modelSelection: agent.modelSelection,
                  scheduled,
                  ids: entries.map((entry) => entry.id),
                });
              } catch (cause) {
                const analysisFailure = asMemoryFailure(cause);
                failure = analysisFailure;
                return await writeMaintenance(scope, reserved.revision, {
                  type: "failure",
                  at,
                  error: memoryFailureMessage("maintenance", analysisFailure),
                });
              }
              return {
                ...reserved,
                running: true,
                threadId: maintenanceThreadId(runId),
              };
            }
            const current = await runtime.settings();
            try {
              const suggestions = localDuplicateSuggestions(entries, current.modelServices);
              return await writeMaintenance(scope, state.revision, {
                type: "result",
                at,
                suggestions,
              });
            } catch (cause) {
              const analysisFailure = asMemoryFailure(cause);
              failure = analysisFailure;
              return await writeMaintenance(scope, state.revision, {
                type: "failure",
                at,
                error: memoryFailureMessage("maintenance", analysisFailure),
              });
            }
          } finally {
            active.delete(key);
          }
        },
        catch: (cause) => {
          rejection = cause instanceof Error ? cause : undefined;
          return maintenanceError(cause);
        },
      });
      if (failure) yield* logMaintenanceFailure(scope, runId, failure);
      return state;
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* logMaintenanceFailure(scope, runId, failure ?? rejection ?? error);
          return yield* error;
        }),
      ),
      Effect.annotateLogs(attributes),
      Effect.withSpan("Memory.maintenance", { attributes }),
    );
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
  runtime: MemoryRuntime,
  extract = extractMemories,
): Promise<CaptureDiagnostic | null> {
  const key = `${scope.stateDir}\0${scope.projectId}`;
  const { state, capture, endpoint } = await readMaintenance(scope);
  const agent = state.settings.agent;
  if (!capture || !agent || state.suggestions.length) return null;
  const at = DateTime.formatIso(DateTime.makeUnsafe(now));
  const directions = captureDirections(capture, at);
  if (!directions.length) return null;
  const lastRunId = state.lastRunId;
  const threads = runtime.threads;
  const thread =
    lastRunId !== undefined && threads !== undefined && (await threads.running(lastRunId));
  if (active.has(key) || thread) return null;
  active.set(key, null);
  try {
    for (const direction of directions) {
      const cursor = direction === "new" ? capture.next : capture.older;
      const batch = await read(cursor, direction, capture.since);
      if (!batch.length) continue;
      const runId = SecureRandom.uuidV4Unsafe();
      const reserved = await writeMaintenance(scope, state.revision, {
        type: "captureReserve",
        runId,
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
        const run = restrictedRun(scope, runtime, agent, endpoint, revision, runId);
        const generate = run.generate;
        const { settings: current, latest } = await run.current();
        if (!latest.capture) return null;
        const reservedCapture = latest.capture;
        const turns = fresh.map(({ previous, ...turn }) =>
          previous && (direction === "history" || previous.at >= reservedCapture.since)
            ? { ...turn, previous }
            : turn,
        );
        facts = await extract(
          turns,
          latest.entries,
          generate,
          current.modelServices,
          (warning: CaptureWarning) => {
            if (
              warning.code === "validation_rejected" &&
              Number.isInteger(warning.rejected) &&
              warning.rejected > 0
            )
              rejected += warning.rejected;
          },
        );
        const after = await read(cursor, direction, reservedCapture.since);
        if (!sameTurnBatch(fresh, after)) throw new MemoryAnalysisError("source_changed");
        await run.current();
      } catch (cause) {
        const latest = await readMaintenance(scope);
        if (latest.state.revision !== revision || !latest.capture) return null;
        failure = asMemoryFailure(cause);
      }
      if (failure) {
        await writeMaintenance(scope, revision, {
          type: "captureFailure",
          error: memoryCaptureFailureMessage(failure),
        });
        return {
          kind: "failure",
          runId,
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
            runId,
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
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>());
  const tick = Effect.gen(function* () {
    const rows = yield* projects.list();
    for (const row of rows) {
      if (row.deletedAt !== null || row.archivedAt !== null) continue;
      const scope = { stateDir, projectId: row.projectId, workspaceRoot: row.workspaceRoot };
      const runtime = yield* memoryRuntimeFor(scope);
      const now = yield* Clock.currentTimeMillis;
      const result = yield* maintainProject(scope, null, runtime, now).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Project memory maintenance skipped.", {
            operation: "maintenance",
            projectId: row.projectId,
            ...maintenanceFailureDetails(cause),
          }),
        ),
      );
      if (
        result &&
        !result.running &&
        result.capture &&
        (result.capture.settings.enabled || result.capture.settings.history)
      ) {
        const diagnostic = yield* Effect.tryPromise({
          try: () =>
            captureProject(
              scope,
              now,
              (cursor, direction, since) =>
                run(readCaptureTurns(row.projectId, cursor, direction, since)),
              runtime,
            ),
          catch: (cause) => maintenanceError(cause),
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Project memory capture skipped.", {
              operation: "capture",
              projectId: row.projectId,
              ...maintenanceFailureDetails(cause),
            }).pipe(Effect.as(null)),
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
