import {
  OrchestrationV2OmoHistoryError,
  type OrchestrationV2OmoHistoryInput,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DispatchModeLimit, exceededDispatchModeLimit } from "./DispatchModeLimit.ts";
import { EffectOutboxV2 } from "./EffectOutbox.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";

const fail = (message: string) => new OrchestrationV2OmoHistoryError({ message });
const isHistoryError = Schema.is(OrchestrationV2OmoHistoryError);
const isProtocolError = Schema.is(ProviderAdapterProtocolError);

export const makeOmoHistory = Effect.gen(function* () {
  const store = yield* ProjectionStoreV2;
  const sessions = yield* ProviderSessionManagerV2;
  const registry = yield* ProviderAdapterRegistryV2;
  const locks = yield* ThreadCommandExecutor;
  const policy = yield* RuntimePolicyV2;
  const sink = yield* EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const outbox = yield* EffectOutboxV2;
  const target = Effect.fn("OmoHistory.target")(function* (
    threadId: OrchestrationV2OmoHistoryInput["threadId"],
  ) {
    const records = yield* store.getThreadRecords(threadId, [
      "runs",
      "providerThreads",
      "providerSessions",
    ]);
    const { thread } = records;
    const providerThread = records.providerThreads.find(
      (p) =>
        p.id === thread.activeProviderThreadId &&
        p.appThreadId === threadId &&
        p.providerInstanceId === thread.modelSelection.instanceId &&
        (p.driver === "omo" || p.driver === "omp"),
    );
    if (
      thread.deletedAt !== null ||
      providerThread?.providerSessionId == null ||
      providerThread.nativeThreadRef?.nativeId == null
    )
      return yield* fail("This thread has no compatible session history.");
    return {
      records,
      thread,
      providerThread,
      providerSessionId: providerThread.providerSessionId,
      initialNativeThreadId: providerThread.nativeThreadRef.nativeId,
    };
  });
  return Effect.fn("OmoHistory.execute")(
    function* ({ threadId, action }: OrchestrationV2OmoHistoryInput) {
      const initial = yield* target(threadId);
      const { providerSessionId, initialNativeThreadId } = initial;
      const adapter = yield* registry.get(initial.providerThread.providerInstanceId);
      if ((yield* adapter.getCapabilities()).threads.canUseOmoHistory !== true)
        return yield* fail("This provider does not support session history.");

      const live = yield* sessions.get(providerSessionId);
      const runtime = yield* Option.match(live, {
        onSome: Effect.succeed,
        onNone: Effect.fn("OmoHistory.open")(function* () {
          const { thread, records } = initial;
          const runtimePolicy = yield* policy.resolve({
            thread,
            modelSelection: thread.modelSelection,
          });
          const existing = records.providerSessions.find((s) => s.id === providerSessionId);
          return yield* sessions.open({
            threadId,
            providerSessionId,
            initialNativeThreadId,
            runtimePolicy,
            modelSelection: thread.modelSelection,
            ...(existing === undefined ? {} : { resumeFromSession: existing }),
          });
        }),
      });
      return yield* locks.withLock(
        threadId,
        Effect.gen(function* () {
          const { thread, records, providerThread } = yield* target(threadId);
          if (
            providerThread.id !== initial.providerThread.id ||
            providerThread.providerSessionId !== providerSessionId ||
            providerThread.nativeThreadRef?.nativeId !== initialNativeThreadId
          )
            return yield* fail("[stale_leaf] The active session changed.");
          const mutates = action.type !== "export" && action.type !== "inspect";
          if (mutates && thread.archivedAt !== null)
            return yield* fail("Unarchive the thread before changing its history.");
          const limit = yield* DispatchModeLimit;
          if (
            mutates &&
            limit !== undefined &&
            exceededDispatchModeLimit(limit, thread) !== undefined
          )
            return yield* fail("This connection cannot change history in the current thread mode.");
          if (
            mutates &&
            records.runs.some((run) =>
              ["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
            )
          )
            return yield* fail("Wait for the current turn to finish before changing history.");
          if (
            mutates &&
            thread.rollbackRequestId !== undefined &&
            (yield* outbox.listByCommandId(thread.rollbackRequestId)).some(
              (row) => row.status === "running" || row.status === "pending",
            )
          )
            return yield* fail(
              "Wait for the checkpoint rollback to finish before changing history.",
            );

          if (Option.isNone(live)) {
            const runtimePolicy = yield* policy.resolve({
              thread,
              modelSelection: thread.modelSelection,
            });
            yield* runtime.resumeThread({
              threadId,
              providerThread,
              modelSelection: thread.modelSelection,
              runtimePolicy,
            });
          }
          if (
            (runtime.driver !== "omo" && runtime.driver !== "omp") ||
            runtime.instanceId !== providerThread.providerInstanceId ||
            runtime.omoHistory === undefined
          )
            return yield* fail("Session history is unavailable.");
          const throughRunOrdinal = records.runs.reduce(
            (max, run) => Math.max(max, run.ordinal),
            0,
          );
          const response = yield* runtime.omoHistory({ providerThread, throughRunOrdinal, action });
          if (
            response.result.type === "history" &&
            (response.result.outcome === "edited" || response.result.outcome === "navigated")
          ) {
            yield* sink.write({
              events: [
                {
                  id: yield* ids.allocate.event({ threadId }),
                  threadId,
                  type: "provider-thread.updated",
                  driver: providerThread.driver,
                  providerInstanceId: providerThread.providerInstanceId,
                  occurredAt: yield* DateTime.now,
                  payload: response.providerThread,
                },
              ],
            });
          }
          return response.result;
        }),
      );
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isHistoryError(cause)
            ? cause
            : fail(isProtocolError(cause) ? cause.detail : cause.message),
        ),
      ),
  );
});
