import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  isGrokRuntimeIdle,
  runGrokBuildAutoUpdate,
  leaseGrokRuntime,
  withGrokRuntimeActivation,
} from "./grokRuntimeLifecycle.ts";

it.effect("defers a managed update while any running Grok Build session holds a lease", () =>
  Effect.gen(function* () {
    const activation = Effect.succeed("updated");
    expect(yield* isGrokRuntimeIdle).toBe(true);
    yield* Effect.gen(function* () {
      yield* leaseGrokRuntime;
      expect(yield* isGrokRuntimeIdle).toBe(false);
      expect(yield* withGrokRuntimeActivation(activation)).toBeNull();
    }).pipe(Effect.scoped);
    expect(yield* withGrokRuntimeActivation(activation)).toBe("updated");
  }),
);

it.effect("does not leave the runtime locked on failed activation", () =>
  Effect.gen(function* () {
    yield* withGrokRuntimeActivation(Effect.fail("cannot move file")).pipe(Effect.ignore);
    expect(yield* isGrokRuntimeIdle).toBe(true);
  }),
);

it.effect("auto-updates only an idle managed runtime with a confirmed newer release", () =>
  Effect.gen(function* () {
    let checks = 0;
    let updates = 0;
    const options = {
      shouldCheck: Effect.succeed(true),
      canAutoUpdate: Effect.succeed(true),
      managedVersion: Effect.succeed("2.0.9"),
      latestVersion: Effect.sync(() => {
        checks++;
        return "2.0.10";
      }),
      start: Effect.sync(() => {
        updates++;
      }),
    };
    yield* runGrokBuildAutoUpdate({ ...options, shouldCheck: Effect.succeed(false) });
    yield* runGrokBuildAutoUpdate({ ...options, canAutoUpdate: Effect.succeed(false) });
    yield* leaseGrokRuntime.pipe(Effect.andThen(runGrokBuildAutoUpdate(options)), Effect.scoped);
    expect(checks).toBe(0);
    yield* runGrokBuildAutoUpdate({ ...options, managedVersion: Effect.succeed("2.0.10") });
    expect(updates).toBe(0);
    yield* runGrokBuildAutoUpdate(options);
    expect(updates).toBe(1);
  }),
);
