import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");

it.effect("releases the gate on drain timeout and never times out a started install", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const sessionScope = yield* Scope.make();
    const requestIdleRelease = yield* Deferred.make<void>();
    const sessionClosed = yield* Deferred.make<void>();
    yield* gate.execute(INSTANCE_ID, Effect.void, {
      scope: sessionScope,
      requestIdleRelease,
      closed: sessionClosed,
    });

    const timedOut = yield* gate
      .update([INSTANCE_ID], Effect.succeed("ran"), null, {
        drainTimeout: "5 seconds",
        onTimeout: Effect.succeed("timed-out"),
      })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    const queued = yield* gate
      .execute(INSTANCE_ID, Effect.succeed("later"))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("5 seconds");
    assert.strictEqual(yield* Fiber.join(timedOut), "timed-out");
    assert.strictEqual(yield* Fiber.join(queued), "later");

    yield* Scope.close(sessionScope, yield* Effect.exit(Effect.void));
    yield* Deferred.succeed(sessionClosed, undefined);
    const install = yield* gate
      .update([INSTANCE_ID], Effect.sleep("1 minute").pipe(Effect.as("installed")), null, {
        drainTimeout: "5 seconds",
        onTimeout: Effect.succeed("timed-out"),
      })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("1 minute");
    assert.strictEqual(yield* Fiber.join(install), "installed");
  }).pipe(Effect.provide(ProviderInstallationGate.layer.pipe(Layer.provide(NodeServices.layer)))),
);
