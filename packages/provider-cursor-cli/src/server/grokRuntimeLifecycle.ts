import * as Effect from "effect/Effect";
import { compareGrokBuildVersions } from "./grokBuildArtifacts.ts";

// One managed Grok Build runtime is shared by every provider instance on the host.
let liveRuntimes = 0;
let activating = false;

const reserveRuntime: Effect.Effect<void> = Effect.suspend(() => {
  if (activating) return Effect.sleep("25 millis").pipe(Effect.andThen(reserveRuntime));
  liveRuntimes++;
  return Effect.void;
});

export const leaseGrokRuntime = Effect.acquireRelease(reserveRuntime, () =>
  Effect.sync(() => {
    liveRuntimes--;
  }),
);

export const isGrokRuntimeIdle = Effect.sync(() => liveRuntimes === 0 && !activating);

export function withGrokRuntimeActivation<A, E, R>(activate: Effect.Effect<A, E, R>) {
  return Effect.suspend<A | null, E, R>(() => {
    if (liveRuntimes !== 0 || activating) return Effect.succeed(null);
    activating = true;
    return activate.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          activating = false;
        }),
      ),
    );
  });
}

export const runGrokBuildAutoUpdate = Effect.fn("runGrokBuildAutoUpdate")(function* <E>(input: {
  readonly shouldCheck: Effect.Effect<boolean>;
  readonly canAutoUpdate: Effect.Effect<boolean>;
  readonly managedVersion: Effect.Effect<string | undefined>;
  readonly latestVersion: Effect.Effect<string | null>;
  readonly start: Effect.Effect<unknown, E>;
}) {
  if (!(yield* input.shouldCheck) || !(yield* isGrokRuntimeIdle)) return;
  if (!(yield* input.canAutoUpdate)) return;
  const current = yield* input.managedVersion;
  if (!current) return;
  const latest = yield* input.latestVersion;
  if (latest && compareGrokBuildVersions(current, latest) < 0 && (yield* isGrokRuntimeIdle)) {
    yield* input.start;
  }
});
