import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

export interface KeyedLock<Key> {
  readonly withLock: <A, E, R>(key: Key, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly activeKeys: Effect.Effect<ReadonlyArray<Key>>;
}

interface LockEntry {
  readonly semaphore: Semaphore.Semaphore;
  readonly users: number;
}

/**
 * Not reentrant: taking a key while already holding it deadlocks.
 */
export const make = Effect.fn("KeyedLock.make")(function* <Key>(): Effect.fn.Return<
  KeyedLock<Key>
> {
  const locks = yield* Effect.sync(() => new Map<Key, LockEntry>());

  const acquire = (key: Key) =>
    Effect.flatMap(Semaphore.make(1), (candidate) =>
      Effect.sync(() => {
        const existing = locks.get(key);
        const semaphore = existing?.semaphore ?? candidate;
        locks.set(key, { semaphore, users: (existing?.users ?? 0) + 1 });
        return semaphore;
      }),
    );

  const release = (key: Key) =>
    Effect.sync(() => {
      const existing = locks.get(key);
      if (existing === undefined) return;
      if (existing.users === 1) {
        locks.delete(key);
      } else {
        locks.set(key, { ...existing, users: existing.users - 1 });
      }
    });

  return {
    withLock: (key, effect) =>
      Effect.acquireUseRelease(
        acquire(key),
        (semaphore) => semaphore.withPermit(effect),
        () => release(key),
      ),
    activeKeys: Effect.sync(() => Array.from(locks.keys())),
  } satisfies KeyedLock<Key>;
});
