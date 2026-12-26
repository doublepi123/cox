import type { ProviderSessionId, OrchestrationV2ProviderTurn } from "@t3tools/contracts";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderRetryTurnItem } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { RecoveryProgress } from "./recovery.ts";

type RecoveryTurn = Pick<ProviderAdapterV2TurnInput, "threadId" | "runId" | "rootNodeId"> & {
  readonly providerThread: Pick<ProviderAdapterV2TurnInput["providerThread"], "id" | "driver">;
};

interface RecoveryEntry {
  readonly input: RecoveryTurn;
  readonly emit: (event: ProviderAdapterV2Event) => Effect.Effect<void>;
  turn: OrchestrationV2ProviderTurn | undefined;
  ordinal: number;
  active: boolean;
  latest: RecoveryProgress | undefined;
  started: DateTime.Utc | undefined;
  readonly requests: Map<string, RecoveryProgress>;
}

export function makeRecoveryTracker() {
  const sessions = new Map<
    ProviderSessionId,
    { cancelled: boolean; entry: RecoveryEntry | undefined }
  >();
  const sessionFor = (sessionId: ProviderSessionId) => {
    let session = sessions.get(sessionId);
    if (!session) {
      session = { cancelled: false, entry: undefined };
      sessions.set(sessionId, session);
    }
    return session;
  };
  const flush = Effect.fnUntraced(function* (entry: RecoveryEntry) {
    const progress = entry.latest;
    if (!entry.active || !progress || !entry.turn) return;
    const now = yield* DateTime.now;
    entry.started ??= now;
    const { input } = entry;
    const channel = progress.channel;
    const message =
      channel && (progress.phase === "retrying" || progress.phase === "recovered")
        ? `${channel.from} (HTTP ${channel.status}) → ${channel.to}`
        : progress.phase === "waiting"
          ? "Waiting for the model service to respond."
          : progress.phase === "hedging"
            ? "The model service is slow; a backup request is running."
            : progress.phase === "responded"
              ? "The model service responded."
              : progress.phase === "recovered"
                ? "The model service recovered."
                : progress.phase === "failed"
                  ? progress.reason === "recovery_budget_exhausted"
                    ? "The model service recovery budget was exhausted."
                    : progress.reason === "recovery_attempts_exhausted"
                      ? "The model service recovery attempt limit was reached."
                      : "The model service request failed; recovery has stopped."
                  : progress.phase === "cancelled"
                    ? "Model service recovery was stopped."
                    : "The model service is temporarily unavailable; retrying.";
    yield* entry.emit({
      type: "turn_item.updated",
      driver: input.providerThread.driver,
      turnItem: makeProviderRetryTurnItem({
        driver: input.providerThread.driver,
        threadId: input.threadId,
        runId: input.runId,
        nodeId: input.rootNodeId,
        providerThreadId: input.providerThread.id,
        providerTurnId: entry.turn.id,
        itemOrdinal: entry.ordinal,
        failure: {
          class: "provider_error",
          message,
          code:
            channel && (progress.phase === "retrying" || progress.phase === "recovered")
              ? "cox_model_service_failover"
              : `cox_model_service_${progress.reason ?? progress.phase}`,
          retryable: progress.phase !== "failed",
        },
        retry: {
          attempt: Math.max(1, progress.attempt),
          maxAttempts: progress.maxAttempts,
          retryDelayMs: progress.delayMs,
        },
        status:
          progress.phase === "responded" || progress.phase === "recovered"
            ? "completed"
            : progress.phase === "failed"
              ? "failed"
              : progress.phase === "cancelled"
                ? "cancelled"
                : "running",
        startedAt: entry.started,
        updatedAt: now,
      }),
    });
  });
  return {
    begin: (
      sessionId: ProviderSessionId,
      input: RecoveryTurn,
      emit: (event: ProviderAdapterV2Event) => Effect.Effect<void>,
    ) =>
      Effect.sync(() => {
        let session = sessionFor(sessionId);
        if (session.entry) session.entry.active = false;
        if (session.cancelled) {
          session = { cancelled: false, entry: undefined };
          sessions.set(sessionId, session);
        }
        session.entry = {
          input: {
            threadId: input.threadId,
            runId: input.runId,
            rootNodeId: input.rootNodeId,
            providerThread: { id: input.providerThread.id, driver: input.providerThread.driver },
          },
          emit,
          turn: undefined,
          ordinal: 0,
          active: true,
          latest: undefined,
          started: undefined,
          requests: new Map(),
        };
      }),
    observe: Effect.fnUntraced(function* (
      sessionId: ProviderSessionId,
      event: ProviderAdapterV2Event,
    ) {
      const entry = sessions.get(sessionId)?.entry;
      if (!entry?.active) return;
      if (
        event.type === "provider_turn.updated" &&
        event.providerTurn.providerThreadId === entry.input.providerThread.id &&
        event.providerTurn.nodeId === entry.input.rootNodeId
      ) {
        entry.turn = event.providerTurn;
        yield* flush(entry);
      }
      if (
        event.type === "turn_item.updated" &&
        event.turnItem.providerTurnId === entry.turn?.id &&
        entry.started === undefined &&
        !event.turnItem.id.includes("terminal-failure")
      )
        entry.ordinal = Math.max(entry.ordinal, event.turnItem.ordinal + 1);
      if (
        event.type === "turn.terminal" &&
        event.providerThreadId === entry.input.providerThread.id &&
        event.providerTurnId === entry.turn?.id
      ) {
        entry.active = false;
      }
    }),
    cancel: (sessionId: ProviderSessionId) =>
      Effect.sync(() => {
        sessionFor(sessionId).cancelled = true;
      }),
    close: (sessionId: ProviderSessionId) =>
      Effect.sync(() => {
        const session = sessions.get(sessionId);
        if (session) {
          session.cancelled = true;
          if (session.entry) session.entry.active = false;
        }
        sessions.delete(sessionId);
      }),
    request: (sessionId: ProviderSessionId | undefined, requestId: string) => {
      const session = sessionId ? sessionFor(sessionId) : undefined;
      const entry = session?.entry;
      return {
        context: entry
          ? {
              threadId: entry.input.threadId,
              runId: entry.input.runId,
              providerTurnId: entry.turn?.id,
            }
          : undefined,
        cancelled: Effect.sync(() => session?.cancelled === true),
        progress: (progress: RecoveryProgress) =>
          entry?.active
            ? Effect.suspend(() => {
                entry.requests.set(requestId, progress);
                entry.latest =
                  [...entry.requests.values()].find(
                    (value) => value.phase === "retrying" || value.phase === "hedging",
                  ) ?? progress;
                return flush(entry);
              })
            : Effect.void,
      };
    },
  };
}
