import type { OrchestrationV2ThreadStreamItem } from "@t3tools/contracts";
import type * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  LiveStreamBufferError,
  makeLiveStreamBudget,
  type RetainedLiveItem,
} from "./LiveStreamBudget.ts";

const COALESCE_WINDOW = Duration.millis(50);
const MAX_PENDING_UPDATES = 512;

type ThreadLiveEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;
export type ThreadLiveInput = ThreadLiveEvent | { readonly kind: "synchronized" };

function coalescibleUpdateKey(input: ThreadLiveEvent): string | null {
  const { event } = input;
  const prefix = `${event.threadId}\u0000${event.runId ?? ""}\u0000${event.type}`;
  if (event.type === "message.updated") {
    return event.payload.role === "assistant" && event.payload.streaming
      ? `${prefix}\u0000${event.payload.id}`
      : null;
  }
  if (event.type !== "turn-item.updated" || event.payload.status !== "running") return null;
  switch (event.payload.type) {
    case "assistant_message":
    case "reasoning":
      if (!event.payload.streaming) return null;
      break;
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
      break;
    default:
      return null;
  }
  return `${prefix}\u0000${event.payload.type}\u0000${event.payload.id}`;
}

// These events replace whole entities. Keep each survivor at its original
// position/sequence so a resume cursor cannot skip an unrelated earlier update.
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadLiveEvent>,
): ReadonlyArray<ThreadLiveEvent> {
  const latestUpdates = new Map<string, number>();
  const superseded = new Set<number>();
  const pendingKeys = new Map<ThreadLiveEvent["event"]["type"], string>();

  for (const [index, event] of events.entries()) {
    const key = coalescibleUpdateKey(event);
    if (key === null) {
      latestUpdates.clear();
      pendingKeys.clear();
      continue;
    }
    // Both entity families use insertion order; partial timelines also reject
    // unseen items below their watermark. Keep identity switches within each
    // family, while allowing paired message/item updates to coalesce.
    const pendingKey = pendingKeys.get(event.event.type);
    if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
    pendingKeys.set(event.event.type, key);
    const previous = latestUpdates.get(key);
    if (previous !== undefined) superseded.add(previous);
    latestUpdates.set(key, index);
  }
  return events.filter((_, index) => !superseded.has(index));
}

export const makeThreadLiveEventCoalescer = Effect.fn(
  "ThreadLiveEventCoalescer.makeThreadLiveEventCoalescer",
)(function* <E = never>(options?: {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
}) {
  const coalescerScope = yield* Effect.scope;
  const budget = yield* makeLiveStreamBudget(options);
  const cleanupComplete = yield* Deferred.make<void>();
  const wakeup = yield* Queue.bounded<void, E | LiveStreamBufferError | Cause.Done>(1);
  const mutex = yield* Semaphore.make(1);
  const unsent = new Set<RetainedLiveItem<ThreadLiveInput>>();
  const latestUpdates = new Map<string, RetainedLiveItem<ThreadLiveEvent>>();
  const pendingKeys = new Map<ThreadLiveEvent["event"]["type"], string>();
  let timerFiber: Fiber.Fiber<void, never> | null = null;
  let isReady = false;
  let closed = false;
  let ended = false;
  let failure: Cause.Cause<E | LiveStreamBufferError> | undefined;

  const clearCoalescing = () => {
    latestUpdates.clear();
    pendingKeys.clear();
  };

  const cancelTimer = Effect.fn("ThreadLiveEventCoalescer.cancelTimer")(function* () {
    const fiber = timerFiber;
    if (!fiber) {
      return;
    }
    timerFiber = null;
    yield* Fiber.interrupt(fiber);
  });

  const signalReady = Effect.fn("ThreadLiveEventCoalescer.signalReady")(function* () {
    if (isReady || unsent.size === 0) {
      return;
    }
    isReady = true;
    yield* Queue.offer(wakeup, undefined);
  });

  const scheduleTimer = Effect.fn("ThreadLiveEventCoalescer.scheduleTimer")(function* () {
    if (timerFiber !== null || isReady || closed || ended) {
      return;
    }
    timerFiber = yield* Effect.forkIn(
      Effect.sleep(COALESCE_WINDOW).pipe(
        Effect.andThen(
          mutex.withPermits(1)(
            Effect.gen(function* () {
              timerFiber = null;
              if (closed || ended) {
                return;
              }
              yield* signalReady();
            }),
          ),
        ),
      ),
      coalescerScope,
    );
  });

  // Keep each source batch together so a synchronization marker cannot pass
  // events already pulled from PubSub but still being coalesced.
  const offerAll = Effect.fn("ThreadLiveEventCoalescer.offerAll")(function* (
    inputs: ReadonlyArray<ThreadLiveInput>,
  ) {
    yield* mutex.withPermits(1)(
      Effect.forEach(
        inputs,
        (input) =>
          Effect.gen(function* () {
            yield* budget.check;
            if (closed || ended) {
              return;
            }
            const key = input.kind === "event" ? coalescibleUpdateKey(input) : null;
            if (input.kind === "event" && key !== null) {
              const type = input.event.type;
              const pendingKey = pendingKeys.get(type);
              if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
              pendingKeys.set(type, key);
              const previous = latestUpdates.get(key);
              yield* budget.replace(previous ? [previous] : [], [input]).pipe(
                Effect.tap(([item]) =>
                  Effect.sync(() => {
                    if (previous) unsent.delete(previous);
                    unsent.add(item!);
                    latestUpdates.set(key, item!);
                  }),
                ),
                Effect.uninterruptible,
              );
              if (!isReady) {
                if (unsent.size >= MAX_PENDING_UPDATES) {
                  yield* cancelTimer();
                  yield* signalReady();
                } else {
                  yield* scheduleTimer();
                }
              }
              return;
            }

            if (input.kind === "event") {
              yield* budget.retain(input).pipe(
                Effect.tap((item) =>
                  Effect.sync(() => {
                    unsent.add(item);
                  }),
                ),
                Effect.uninterruptible,
              );
            } else {
              yield* budget.retain({ kind: "synchronized" as const }).pipe(
                Effect.tap((marker) =>
                  Effect.sync(() => {
                    unsent.add(marker);
                  }),
                ),
                Effect.uninterruptible,
              );
            }
            yield* cancelTimer();
            clearCoalescing();
            yield* signalReady();
          }),
        { discard: true },
      ),
    );
  });

  const close = (cause?: Cause.Cause<E | LiveStreamBufferError>) =>
    mutex.withPermits(1)(
      Effect.gen(function* () {
        if (closed) {
          return;
        }
        closed = true;
        yield* cancelTimer();
        budget.release(unsent);
        unsent.clear();
        clearCoalescing();
        isReady = false;
        if (cause) {
          failure = cause;
          yield* Queue.failCause(wakeup, cause);
        }
        yield* Queue.shutdown(wakeup);
        yield* Deferred.succeed(cleanupComplete, undefined);
      }),
    );

  const pull: Effect.Effect<
    Arr.NonEmptyReadonlyArray<RetainedLiveItem<ThreadLiveInput>>,
    E | LiveStreamBufferError | Cause.Done
  > = Queue.take(wakeup).pipe(
    Effect.andThen(
      mutex.withPermits(1)(
        Effect.gen(function* () {
          if (failure !== undefined) {
            return yield* Effect.failCause(failure);
          }
          if (unsent.size === 0) {
            return yield* Cause.done();
          }
          const items = Array.from(unsent) as Arr.NonEmptyArray<RetainedLiveItem<ThreadLiveInput>>;
          unsent.clear();
          isReady = false;
          clearCoalescing();
          return items;
        }),
      ),
    ),
  );

  yield* Effect.addFinalizer(() => close());
  yield* budget.failed.pipe(
    Effect.catchTags({ LiveStreamBufferError: (error) => close(Cause.fail(error)) }),
    Effect.forkScoped,
  );

  return {
    offer: (input: ThreadLiveInput) => offerAll([input]),
    close,
    end: mutex.withPermits(1)(
      Effect.gen(function* () {
        if (closed || ended) {
          return;
        }
        ended = true;
        yield* cancelTimer();
        yield* signalReady();
        yield* Queue.end(wakeup);
      }),
    ),
    offerAll,
    stream: budget.deliver(Stream.fromPull(Effect.succeed(pull))),
    failed: budget.failed,
    closed: Deferred.await(cleanupComplete),
    usage: budget.usage,
  } as const;
});

export const coalesceThreadLiveStream = <E, R>(source: Stream.Stream<ThreadLiveEvent, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const coalescer = yield* makeThreadLiveEventCoalescer<E>();
      yield* source.pipe(
        Stream.runForEachArray(coalescer.offerAll),
        Effect.andThen(coalescer.end),
        Effect.raceFirst(coalescer.failed),
        Effect.exit,
        Effect.flatMap((exit) =>
          Exit.isFailure(exit) ? coalescer.close(exit.cause) : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      return coalescer.stream;
    }),
  );
